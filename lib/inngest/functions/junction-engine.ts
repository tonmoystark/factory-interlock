import { Prisma } from "@/lib/generated/prisma/client";
import { updateJunctionWithRetry } from "@/lib/concurrency";
import { transitionJunctionToFailSafe } from "@/lib/controller-ack";
import { toJunctionSnapshot } from "@/lib/junction-lookup";
import { prisma } from "@/lib/prisma";
import {
  clearanceAllRedAction,
  clearanceYellowAction,
  evaluateNextAction,
  grantGreenAction,
  STARVATION_THRESHOLD_SECONDS,
  transitionPhase,
  type Direction,
  type SignalColor,
} from "@/packages/domain/src";
import {
  controllerAckReceivedEvent,
  controllerCommandDispatchedEvent,
  inngest,
  junctionEvaluateEvent,
  junctionStarvationCheckEvent,
} from "@/lib/inngest/client";

interface DispatchedCommand {
  commandId: string;
  desiredNsSignal: SignalColor;
  desiredEwSignal: SignalColor;
}

function toJsonMetadata(value: Record<string, unknown>): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

type InitialStepOutcome =
  | { stepType: "HOLD"; reason: string }
  | { stepType: "FAIL_SAFE"; reason: string }
  | ({
      stepType: "CLEARANCE";
      clearDirection: Direction;
      targetDirection: Direction;
    } & DispatchedCommand)
  | ({
      stepType: "GRANT_GREEN";
      grantedDirection: Direction;
    } & DispatchedCommand);

/**
 * Durable per-junction signal state machine orchestrated by Inngest.
 *
 * Concurrency is strictly serialized per junctionId (limit: 1), so Junction A
 * clearance timers never collide while Junction B–D operate independently.
 */
export const junctionStateMachine = inngest.createFunction(
  {
    id: "junction-state-machine",
    triggers: [junctionEvaluateEvent],
    concurrency: {
      limit: 1,
      key: "event.data.junctionId",
    },
    retries: 2,
  },
  async ({ event, step }) => {
    const { junctionId, trigger } = event.data;

    /**
     * Race-proof PLC dispatch + ACK wait:
     * Registers `step.waitForEvent` in parallel with `step.sendEvent`, then
     * re-checks PostgreSQL `ControllerCommand.status` before declaring TIMEOUT.
     */
    const dispatchAndAwaitAck = async (
      label: string,
      cmd: DispatchedCommand
    ): Promise<{ ok: boolean; reason?: string }> => {
      const [, ackEvent] = await Promise.all([
        step.sendEvent(
          `dispatch-plc-${label}`,
          controllerCommandDispatchedEvent.create({
            junctionId,
            commandId: cmd.commandId,
            desiredNsSignal: cmd.desiredNsSignal,
            desiredEwSignal: cmd.desiredEwSignal,
          })
        ),
        step.waitForEvent(`wait-ack-${label}`, {
          event: controllerAckReceivedEvent,
          timeout: "6s",
          if: `async.data.commandId == "${cmd.commandId}"`,
        }),
      ]);

      return step.run(`verify-ack-${label}`, async () => {
        const record = await prisma.controllerCommand.findUnique({
          where: { id: cmd.commandId },
          select: { status: true },
        });

        if (record?.status === "ACK") {
          return { ok: true };
        }

        if (record?.status === "NACK" || ackEvent?.data.status === "NACK") {
          return { ok: false, reason: "CONTROLLER_NACK" };
        }

        await transitionJunctionToFailSafe(junctionId, {
          commandId: cmd.commandId,
          controllerStatus: "TIMEOUT",
          degradedReason: "CONTROLLER_ACK_TIMEOUT",
          auditReason: `Controller ACK timed out (>6s) for command ${cmd.commandId} during ${label}`,
        });

        return { ok: false, reason: "CONTROLLER_ACK_TIMEOUT" };
      });
    };

    // Step 1: Evaluate domain scheduler and initiate transition if needed
    const initial = await step.run(
      "evaluate-and-start-transition",
      async (): Promise<InitialStepOutcome> => {
        const { result } = await updateJunctionWithRetry<InitialStepOutcome>(
          junctionId,
          async (tx, current) => {
            const now = new Date();
            const decision = evaluateNextAction(
              toJunctionSnapshot(current),
              now
            );

            const manualExpiredUpdates =
              "manualExpired" in decision && decision.manualExpired
                ? {
                    mode: "AUTOMATIC" as const,
                    manualDirection: null,
                    manualExpiresAt: null,
                  }
                : {};

            if ("manualExpired" in decision && decision.manualExpired) {
              await tx.auditLog.create({
                data: {
                  junctionId: current.id,
                  eventType: "MANUAL_OVERRIDE_EXPIRED",
                  direction: current.manualDirection,
                  mode: "AUTOMATIC",
                  desiredState: {
                    ns: current.desiredNsSignal,
                    ew: current.desiredEwSignal,
                  },
                  actualState: {
                    ns: current.actualNsSignal,
                    ew: current.actualEwSignal,
                  },
                  reason: `Manual override TTL expired; reverted to AUTOMATIC (trigger: ${trigger})`,
                },
              });
            }

            if (decision.action === "HOLD") {
              const hasManualCleanup =
                Object.keys(manualExpiredUpdates).length > 0;
              return {
                skipUpdate: !hasManualCleanup,
                updates: hasManualCleanup ? manualExpiredUpdates : undefined,
                result: { stepType: "HOLD", reason: decision.reason },
              };
            }

            if (decision.action === "ENTER_FAIL_SAFE") {
              const failSafe = transitionPhase(
                current.currentPhase,
                "TRIGGER_FAIL_SAFE"
              );

              await tx.auditLog.create({
                data: {
                  junctionId: current.id,
                  eventType: "FAIL_SAFE_TRIGGERED",
                  direction: current.targetDirection,
                  mode: "DEGRADED",
                  desiredState: {
                    ns: failSafe.signals.ns,
                    ew: failSafe.signals.ew,
                  },
                  actualState: {
                    ns: current.actualNsSignal,
                    ew: current.actualEwSignal,
                  },
                  reason: `Entered FAIL_SAFE_RED: ${decision.reason} (trigger: ${trigger})`,
                },
              });

              return {
                updates: {
                  mode: "DEGRADED",
                  currentPhase: failSafe.to,
                  phaseStartedAt: now,
                  desiredNsSignal: failSafe.signals.ns,
                  desiredEwSignal: failSafe.signals.ew,
                  pendingCommandId: null,
                  degradedReason: decision.reason,
                },
                result: { stepType: "FAIL_SAFE", reason: decision.reason },
              };
            }

            if (decision.action === "START_CLEARANCE") {
              const yellow = transitionPhase(
                current.currentPhase,
                clearanceYellowAction(decision.clearDirection)
              );

              const cmd = await tx.controllerCommand.create({
                data: {
                  junctionId: current.id,
                  desiredNsSignal: yellow.signals.ns,
                  desiredEwSignal: yellow.signals.ew,
                  status: "PENDING",
                  reason: `Start clearance YELLOW for ${decision.clearDirection} -> ${decision.targetDirection} (${decision.reason})`,
                },
              });

              await tx.auditLog.create({
                data: {
                  junctionId: current.id,
                  eventType: "PHASE_TRANSITION",
                  direction: decision.targetDirection,
                  mode:
                    manualExpiredUpdates.mode ?? current.mode,
                  desiredState: {
                    ns: yellow.signals.ns,
                    ew: yellow.signals.ew,
                  },
                  actualState: {
                    ns: current.actualNsSignal,
                    ew: current.actualEwSignal,
                  },
                  reason: `${yellow.from} -> ${yellow.to} (${decision.reason})`,
                  metadata: toJsonMetadata({
                    commandId: cmd.id,
                    trigger,
                    scores: decision.scores ?? null,
                  }),
                },
              });

              return {
                updates: {
                  ...manualExpiredUpdates,
                  currentPhase: yellow.to,
                  phaseStartedAt: now,
                  desiredNsSignal: yellow.signals.ns,
                  desiredEwSignal: yellow.signals.ew,
                  targetDirection: decision.targetDirection,
                  pendingCommandId: cmd.id,
                },
                result: {
                  stepType: "CLEARANCE",
                  clearDirection: decision.clearDirection,
                  targetDirection: decision.targetDirection,
                  commandId: cmd.id,
                  desiredNsSignal: yellow.signals.ns,
                  desiredEwSignal: yellow.signals.ew,
                },
              };
            }

            // decision.action === "GRANT_GREEN"
            const granted = transitionPhase(
              current.currentPhase,
              grantGreenAction(decision.targetDirection)
            );

            const cmd = await tx.controllerCommand.create({
              data: {
                junctionId: current.id,
                desiredNsSignal: granted.signals.ns,
                desiredEwSignal: granted.signals.ew,
                status: "PENDING",
                reason: `Grant GREEN to ${decision.targetDirection} (${decision.reason})`,
              },
            });

            await tx.auditLog.create({
              data: {
                junctionId: current.id,
                eventType: "PHASE_TRANSITION",
                direction: decision.targetDirection,
                mode: manualExpiredUpdates.mode ?? current.mode,
                desiredState: {
                  ns: granted.signals.ns,
                  ew: granted.signals.ew,
                },
                actualState: {
                  ns: current.actualNsSignal,
                  ew: current.actualEwSignal,
                },
                reason: `${granted.from} -> ${granted.to} (${decision.reason})`,
                metadata: toJsonMetadata({
                  commandId: cmd.id,
                  trigger,
                  scores: decision.scores ?? null,
                }),
              },
            });

            return {
              updates: {
                ...manualExpiredUpdates,
                currentPhase: granted.to,
                phaseStartedAt: now,
                desiredNsSignal: granted.signals.ns,
                desiredEwSignal: granted.signals.ew,
                targetDirection: decision.targetDirection,
                pendingCommandId: cmd.id,
                ...(decision.targetDirection === "NORTH_SOUTH"
                  ? { nsLastGreenAt: now }
                  : { ewLastGreenAt: now }),
              },
              result: {
                stepType: "GRANT_GREEN",
                grantedDirection: decision.targetDirection,
                commandId: cmd.id,
                desiredNsSignal: granted.signals.ns,
                desiredEwSignal: granted.signals.ew,
              },
            };
          }
        );

        return result;
      }
    );

    if (initial.stepType === "HOLD" || initial.stepType === "FAIL_SAFE") {
      return initial;
    }

    // Step 2: Dispatch initial command to PLC and wait for ACK
    const initialAck = await dispatchAndAwaitAck(
      initial.stepType === "CLEARANCE" ? "yellow" : "initial-green",
      initial
    );
    if (!initialAck.ok) {
      return { status: "DEGRADED", reason: initialAck.reason };
    }

    // Step 3: Mandatory Clearance Sequence (5s YELLOW -> ALL_RED -> 2s ALL_RED -> GREEN)
    if (initial.stepType === "CLEARANCE") {
      await step.sleep("yellow-clearance-5s", "5s");

      const allRedCmd = await step.run(
        "transition-to-all-red",
        async (): Promise<
          ({ aborted: false } & DispatchedCommand) | { aborted: true; reason: string }
        > => {
          const { result } = await updateJunctionWithRetry<
            ({ aborted: false } & DispatchedCommand) | { aborted: true; reason: string }
          >(junctionId, async (tx, current) => {
            if (
              current.mode === "DEGRADED" ||
              current.controllerStatus !== "ONLINE"
            ) {
              return {
                skipUpdate: true,
                result: { aborted: true, reason: "DEGRADED_DURING_YELLOW" },
              };
            }

            const now = new Date();
            const allRed = transitionPhase(
              current.currentPhase,
              clearanceAllRedAction(initial.clearDirection)
            );

            const cmd = await tx.controllerCommand.create({
              data: {
                junctionId: current.id,
                desiredNsSignal: allRed.signals.ns,
                desiredEwSignal: allRed.signals.ew,
                status: "PENDING",
                reason: `Mandatory 2s ALL_RED clearance after ${initial.clearDirection} YELLOW`,
              },
            });

            await tx.auditLog.create({
              data: {
                junctionId: current.id,
                eventType: "PHASE_TRANSITION",
                direction: current.targetDirection,
                mode: current.mode,
                desiredState: {
                  ns: allRed.signals.ns,
                  ew: allRed.signals.ew,
                },
                actualState: {
                  ns: current.actualNsSignal,
                  ew: current.actualEwSignal,
                },
                reason: `${allRed.from} -> ${allRed.to} (5s YELLOW elapsed)`,
                metadata: { commandId: cmd.id },
              },
            });

            return {
              updates: {
                currentPhase: allRed.to,
                phaseStartedAt: now,
                desiredNsSignal: allRed.signals.ns,
                desiredEwSignal: allRed.signals.ew,
                pendingCommandId: cmd.id,
              },
              result: {
                aborted: false,
                commandId: cmd.id,
                desiredNsSignal: allRed.signals.ns,
                desiredEwSignal: allRed.signals.ew,
              },
            };
          });

          return result;
        }
      );

      if (allRedCmd.aborted) {
        return { status: "ABORTED", reason: allRedCmd.reason };
      }

      const allRedAck = await dispatchAndAwaitAck("all-red", allRedCmd);
      if (!allRedAck.ok) {
        return { status: "DEGRADED", reason: allRedAck.reason };
      }

      await step.sleep("all-red-clearance-2s", "2s");

      // Re-read fresh DB state after 2s ALL_RED to capture any mid-clearance EMERGENCY!
      const finalGreenCmd = await step.run(
        "grant-target-green",
        async (): Promise<
          | ({ granted: true; direction: Direction } & DispatchedCommand)
          | { granted: false; reason: string }
        > => {
          const { result } = await updateJunctionWithRetry<
            | ({ granted: true; direction: Direction } & DispatchedCommand)
            | { granted: false; reason: string }
          >(junctionId, async (tx, current) => {
            const now = new Date();
            const decision = evaluateNextAction(
              toJunctionSnapshot(current),
              now,
              { readyToGrantFromAllRed: true }
            );

            if (decision.action === "ENTER_FAIL_SAFE") {
              const failSafe = transitionPhase(
                current.currentPhase,
                "TRIGGER_FAIL_SAFE"
              );
              await tx.auditLog.create({
                data: {
                  junctionId: current.id,
                  eventType: "FAIL_SAFE_TRIGGERED",
                  direction: current.targetDirection,
                  mode: "DEGRADED",
                  desiredState: {
                    ns: failSafe.signals.ns,
                    ew: failSafe.signals.ew,
                  },
                  actualState: {
                    ns: current.actualNsSignal,
                    ew: current.actualEwSignal,
                  },
                  reason: `Entered FAIL_SAFE_RED after ALL_RED: ${decision.reason}`,
                },
              });

              return {
                updates: {
                  mode: "DEGRADED",
                  currentPhase: failSafe.to,
                  phaseStartedAt: now,
                  desiredNsSignal: failSafe.signals.ns,
                  desiredEwSignal: failSafe.signals.ew,
                  pendingCommandId: null,
                  degradedReason: decision.reason,
                },
                result: { granted: false, reason: decision.reason },
              };
            }

            if (decision.action !== "GRANT_GREEN") {
              const idle = transitionPhase(current.currentPhase, "RETURN_IDLE");
              const manualCleanup =
                "manualExpired" in decision && decision.manualExpired
                  ? {
                      mode: "AUTOMATIC" as const,
                      manualDirection: null,
                      manualExpiresAt: null,
                    }
                  : {};

              await tx.auditLog.create({
                data: {
                  junctionId: current.id,
                  eventType: "PHASE_TRANSITION",
                  direction: null,
                  mode: manualCleanup.mode ?? current.mode,
                  desiredState: { ns: "RED", ew: "RED" },
                  actualState: {
                    ns: current.actualNsSignal,
                    ew: current.actualEwSignal,
                  },
                  reason: `${idle.from} -> ${idle.to} (${decision.reason})`,
                },
              });

              return {
                updates: {
                  ...manualCleanup,
                  currentPhase: idle.to,
                  phaseStartedAt: now,
                  targetDirection: null,
                },
                result: { granted: false, reason: decision.reason },
              };
            }

            const granted = transitionPhase(
              current.currentPhase,
              grantGreenAction(decision.targetDirection)
            );

            const cmd = await tx.controllerCommand.create({
              data: {
                junctionId: current.id,
                desiredNsSignal: granted.signals.ns,
                desiredEwSignal: granted.signals.ew,
                status: "PENDING",
                reason: `Grant GREEN to ${decision.targetDirection} after 2s ALL_RED (${decision.reason})`,
              },
            });

            await tx.auditLog.create({
              data: {
                junctionId: current.id,
                eventType: "PHASE_TRANSITION",
                direction: decision.targetDirection,
                mode: current.mode,
                desiredState: {
                  ns: granted.signals.ns,
                  ew: granted.signals.ew,
                },
                actualState: {
                  ns: current.actualNsSignal,
                  ew: current.actualEwSignal,
                },
                reason: `${granted.from} -> ${granted.to} (${decision.reason})`,
                metadata: toJsonMetadata({
                  commandId: cmd.id,
                  scores: decision.scores ?? null,
                }),
              },
            });

            return {
              updates: {
                currentPhase: granted.to,
                phaseStartedAt: now,
                desiredNsSignal: granted.signals.ns,
                desiredEwSignal: granted.signals.ew,
                targetDirection: decision.targetDirection,
                pendingCommandId: cmd.id,
                ...(decision.targetDirection === "NORTH_SOUTH"
                  ? { nsLastGreenAt: now }
                  : { ewLastGreenAt: now }),
              },
              result: {
                granted: true,
                direction: decision.targetDirection,
                commandId: cmd.id,
                desiredNsSignal: granted.signals.ns,
                desiredEwSignal: granted.signals.ew,
              },
            };
          });

          return result;
        }
      );

      if (!finalGreenCmd.granted) {
        return { status: "NO_GREEN_GRANTED", reason: finalGreenCmd.reason };
      }

      const greenAck = await dispatchAndAwaitAck("target-green", finalGreenCmd);
      if (!greenAck.ok) {
        return { status: "DEGRADED", reason: greenAck.reason };
      }
    }

    // Step 4: Schedule durable starvation check if opposing corridor still has waiting vehicles
    const starvationTarget = await step.run(
      "check-starvation-schedule",
      async () => {
        const latest = await prisma.junction.findUnique({
          where: { id: junctionId },
          include: {
            vehicleStates: {
              where: { isPresent: true },
              orderBy: { arrivedAt: "asc" },
            },
          },
        });

        if (
          !latest ||
          latest.mode !== "AUTOMATIC" ||
          latest.controllerStatus !== "ONLINE"
        ) {
          return null;
        }

        const opposingDir: Direction | null =
          latest.currentPhase === "NS_GREEN"
            ? "EAST_WEST"
            : latest.currentPhase === "EW_GREEN"
              ? "NORTH_SOUTH"
              : null;

        if (!opposingDir) return null;

        const oldestOpposing = latest.vehicleStates.find(
          (v) => v.direction === opposingDir
        );
        if (!oldestOpposing) return null;

        const arrivedMs = (
          oldestOpposing.arrivedAt ?? oldestOpposing.updatedAt
        ).getTime();
        const wakeAtMs = Math.max(
          Date.now() + 1000,
          arrivedMs + STARVATION_THRESHOLD_SECONDS * 1000
        );

        return { direction: opposingDir, wakeAtMs };
      }
    );

    if (starvationTarget) {
      await step.sendEvent(
        "schedule-starvation-wakeup",
        junctionStarvationCheckEvent.create(
          {
            junctionId,
            direction: starvationTarget.direction,
          },
          { ts: starvationTarget.wakeAtMs }
        )
      );
    }

    return { status: "COMPLETED", junctionId };
  }
);
