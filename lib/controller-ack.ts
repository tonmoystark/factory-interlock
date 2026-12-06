import {
  assertNoConflictingGreens,
  transitionPhase,
  type ControllerStatus,
  type SignalColor,
} from "@/packages/domain/src";
import { updateJunctionWithRetry } from "./concurrency";
import { controllerAckReceivedEvent, inngest } from "./inngest/client";
import type { JunctionWithVehicles } from "./junction-lookup";

export class CommandNotFoundError extends Error {
  constructor(commandId: string) {
    super(`Controller command not found: ${commandId}`);
    this.name = "CommandNotFoundError";
  }
}

export interface HandleControllerAckInput {
  junctionIdOrCode: string;
  commandId: string;
  status: "ACK" | "NACK";
  actualNsSignal?: SignalColor;
  actualEwSignal?: SignalColor;
  reason?: string;
  emitInngestEvent?: boolean;
}

export interface HandleControllerAckResult {
  junction: JunctionWithVehicles;
  outcome:
    | "ACK_APPLIED"
    | "LATE_ACK_RECORDED"
    | "SIGNAL_MISMATCH_DEGRADED"
    | "NACK_DEGRADED"
    | "ALREADY_FINALIZED";
}

export async function handleControllerAck(
  input: HandleControllerAckInput
): Promise<HandleControllerAckResult> {
  const { junction, result } = await updateJunctionWithRetry<{
    outcome: HandleControllerAckResult["outcome"];
    notifyStatus: "ACK" | "NACK" | null;
  }>(
    input.junctionIdOrCode,
    async (tx, current) => {
      const command = await tx.controllerCommand.findFirst({
        where: {
          id: input.commandId,
          junctionId: current.id,
        },
      });

      if (!command) {
        throw new CommandNotFoundError(input.commandId);
      }

      if (command.status === "ACK" || command.status === "NACK") {
        return {
          skipUpdate: true,
          result: {
            outcome: "ALREADY_FINALIZED" as const,
            notifyStatus: null as "ACK" | "NACK" | null,
          },
        };
      }

      const now = new Date();

      // Late ACK arriving after command already timed out: record physical state
      // without silently clearing DEGRADED mode.
      if (command.status === "TIMEOUT" && input.status === "ACK") {
        const actualNs = input.actualNsSignal ?? command.desiredNsSignal;
        const actualEw = input.actualEwSignal ?? command.desiredEwSignal;
        assertNoConflictingGreens({ ns: actualNs, ew: actualEw });

        await tx.controllerCommand.update({
          where: { id: command.id },
          data: {
            actualNsSignal: actualNs,
            actualEwSignal: actualEw,
            respondedAt: now,
          },
        });

        await tx.auditLog.create({
          data: {
            junctionId: current.id,
            eventType: "LATE_CONTROLLER_ACK",
            direction: current.targetDirection,
            mode: current.mode,
            desiredState: {
              ns: current.desiredNsSignal,
              ew: current.desiredEwSignal,
            },
            actualState: { ns: actualNs, ew: actualEw },
            reason:
              "Controller ACK arrived after timeout; physical state updated while remaining DEGRADED",
            metadata: { commandId: command.id },
          },
        });

        return {
          updates: {
            actualNsSignal: actualNs,
            actualEwSignal: actualEw,
          },
          result: {
            outcome: "LATE_ACK_RECORDED" as const,
            notifyStatus: null as "ACK" | "NACK" | null,
          },
        };
      }

      if (input.status === "ACK") {
        const actualNs = input.actualNsSignal ?? command.desiredNsSignal;
        const actualEw = input.actualEwSignal ?? command.desiredEwSignal;
        assertNoConflictingGreens({ ns: actualNs, ew: actualEw });

        const matchesDesired =
          actualNs === command.desiredNsSignal &&
          actualEw === command.desiredEwSignal;

        await tx.controllerCommand.update({
          where: { id: command.id },
          data: {
            status: "ACK",
            actualNsSignal: actualNs,
            actualEwSignal: actualEw,
            respondedAt: now,
          },
        });

        if (!matchesDesired) {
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
              actualState: { ns: actualNs, ew: actualEw },
              reason: `Controller ACK signal mismatch: commanded (${command.desiredNsSignal}, ${command.desiredEwSignal}), reported (${actualNs}, ${actualEw})`,
              metadata: { commandId: command.id },
            },
          });

          return {
            updates: {
              mode: "DEGRADED",
              currentPhase: failSafe.to,
              phaseStartedAt: now,
              desiredNsSignal: failSafe.signals.ns,
              desiredEwSignal: failSafe.signals.ew,
              actualNsSignal: actualNs,
              actualEwSignal: actualEw,
              pendingCommandId:
                current.pendingCommandId === command.id
                  ? null
                  : current.pendingCommandId,
              degradedReason: "SIGNAL_MISMATCH",
            },
            result: {
              outcome: "SIGNAL_MISMATCH_DEGRADED" as const,
              notifyStatus: "NACK" as const,
            },
          };
        }

        const alreadyDegraded = current.mode === "DEGRADED";

        await tx.auditLog.create({
          data: {
            junctionId: current.id,
            eventType: alreadyDegraded
              ? "LATE_CONTROLLER_ACK"
              : "CONTROLLER_ACK",
            direction: current.targetDirection,
            mode: current.mode,
            desiredState: {
              ns: current.desiredNsSignal,
              ew: current.desiredEwSignal,
            },
            actualState: { ns: actualNs, ew: actualEw },
            reason: alreadyDegraded
              ? "Controller ACK received while junction already in DEGRADED mode"
              : `Controller confirmed (${actualNs}, ${actualEw}) for command ${command.id}`,
            metadata: { commandId: command.id },
          },
        });

        return {
          updates: {
            actualNsSignal: actualNs,
            actualEwSignal: actualEw,
            pendingCommandId:
              current.pendingCommandId === command.id
                ? null
                : current.pendingCommandId,
          },
          result: {
            outcome: alreadyDegraded
              ? ("LATE_ACK_RECORDED" as const)
              : ("ACK_APPLIED" as const),
            notifyStatus: "ACK" as const,
          },
        };
      }

      // status === "NACK"
      const failSafe = transitionPhase(
        current.currentPhase,
        "TRIGGER_FAIL_SAFE"
      );

      await tx.controllerCommand.update({
        where: { id: command.id },
        data: {
          status: "NACK",
          actualNsSignal: input.actualNsSignal ?? current.actualNsSignal,
          actualEwSignal: input.actualEwSignal ?? current.actualEwSignal,
          respondedAt: now,
        },
      });

      const reason =
        input.reason ??
        `Controller rejected command ${command.id} with NACK; entering DEGRADED fail-safe`;

      await tx.auditLog.create({
        data: {
          junctionId: current.id,
          eventType: "FAIL_SAFE_TRIGGERED",
          direction: current.targetDirection,
          mode: "DEGRADED",
          desiredState: { ns: failSafe.signals.ns, ew: failSafe.signals.ew },
          actualState: {
            ns: current.actualNsSignal,
            ew: current.actualEwSignal,
          },
          reason,
          metadata: { commandId: command.id },
        },
      });

      return {
        updates: {
          mode: "DEGRADED",
          currentPhase: failSafe.to,
          phaseStartedAt: now,
          desiredNsSignal: failSafe.signals.ns,
          desiredEwSignal: failSafe.signals.ew,
          pendingCommandId:
            current.pendingCommandId === command.id
              ? null
              : current.pendingCommandId,
          degradedReason: "CONTROLLER_NACK",
        },
        result: {
          outcome: "NACK_DEGRADED" as const,
          notifyStatus: "NACK" as const,
        },
      };
    }
  );

  if (input.emitInngestEvent !== false && result.notifyStatus) {
    await inngest.send(
      controllerAckReceivedEvent.create({
        junctionId: junction.id,
        commandId: input.commandId,
        status: result.notifyStatus,
      })
    );
  }

  return { junction, outcome: result.outcome };
}

export async function transitionJunctionToFailSafe(
  junctionIdOrCode: string,
  opts: {
    commandId?: string;
    controllerStatus?: ControllerStatus;
    degradedReason: string;
    auditEventType?: string;
    auditReason: string;
  }
): Promise<JunctionWithVehicles> {
  const { junction } = await updateJunctionWithRetry(
    junctionIdOrCode,
    async (tx, current) => {
      const now = new Date();
      const failSafe = transitionPhase(
        current.currentPhase,
        "TRIGGER_FAIL_SAFE"
      );

      if (opts.commandId) {
        await tx.controllerCommand.updateMany({
          where: {
            id: opts.commandId,
            junctionId: current.id,
            status: "PENDING",
          },
          data: {
            status: "TIMEOUT",
            respondedAt: now,
          },
        });
      }

      await tx.auditLog.create({
        data: {
          junctionId: current.id,
          eventType: opts.auditEventType ?? "FAIL_SAFE_TRIGGERED",
          direction: current.targetDirection,
          mode: "DEGRADED",
          desiredState: { ns: failSafe.signals.ns, ew: failSafe.signals.ew },
          actualState: {
            ns: current.actualNsSignal,
            ew: current.actualEwSignal,
          },
          reason: opts.auditReason,
          metadata: opts.commandId ? { commandId: opts.commandId } : undefined,
        },
      });

      return {
        updates: {
          mode: "DEGRADED",
          currentPhase: failSafe.to,
          phaseStartedAt: now,
          desiredNsSignal: failSafe.signals.ns,
          desiredEwSignal: failSafe.signals.ew,
          controllerStatus: opts.controllerStatus ?? current.controllerStatus,
          pendingCommandId: null,
          degradedReason: opts.degradedReason,
        },
        result: null,
      };
    }
  );

  return junction;
}
