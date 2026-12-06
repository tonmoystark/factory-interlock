import { JunctionNotFoundError, updateJunctionWithRetry } from "@/lib/concurrency";
import {
  junctionEvaluateEvent,
  junctionManualExpireEvent,
} from "@/lib/inngest/client";
import { safeInngestSend } from "@/lib/inngest/send";
import {
  isClearancePhase,
  SafetyInvariantError,
  transitionPhase,
} from "@/packages/domain/src";
import { z } from "zod";

class CommandConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CommandConflictError";
  }
}

const commandSchema = z.discriminatedUnion("command", [
  z.object({
    command: z.literal("MANUAL_GREEN_REQUEST"),
    direction: z.enum(["NORTH_SOUTH", "EAST_WEST"]),
    operator_id: z.string().trim().min(1).optional(),
    ttl_seconds: z.number().int().min(5).max(600).default(60),
  }),
  z.object({
    command: z.literal("RETURN_TO_AUTOMATIC"),
    operator_id: z.string().trim().min(1).optional(),
  }),
  z.object({
    command: z.literal("RESET_DEGRADED"),
    operator_id: z.string().trim().min(1).optional(),
  }),
]);

type CommandOutcome = {
  manualExpiresAt: Date | null;
  triggerEvaluate: boolean;
  message: string;
};

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return Response.json(
      { error: "Invalid JSON request body" },
      { status: 400 }
    );
  }

  const parsed = commandSchema.safeParse(rawBody);
  if (!parsed.success) {
    return Response.json(
      {
        error: "Invalid operator command payload",
        details: z.flattenError(parsed.error),
      },
      { status: 400 }
    );
  }

  const payload = parsed.data;
  const operatorId = payload.operator_id ?? "OPERATOR_CONSOLE";

  try {
    const { junction, result } = await updateJunctionWithRetry<CommandOutcome>(
      id,
      async (tx, current) => {
        const now = new Date();

        if (payload.command === "RESET_DEGRADED") {
          if (current.simulatorMode === "OFFLINE") {
            throw new CommandConflictError(
              "Controller simulator is still OFFLINE; restore controller ONLINE before resetting DEGRADED mode"
            );
          }

          if (
            current.mode !== "DEGRADED" &&
            current.currentPhase !== "FAIL_SAFE_RED"
          ) {
            return {
              skipUpdate: true,
              result: {
                manualExpiresAt: null,
                triggerEvaluate: false,
                message: "Junction is already operating normally",
              },
            };
          }

          const nextPhase =
            current.currentPhase === "FAIL_SAFE_RED"
              ? transitionPhase(current.currentPhase, "RECOVER_IDLE").to
              : current.currentPhase;

          const activeEmergencies = current.vehicleStates.filter(
            (v) => v.isPresent && v.vehicleType === "EMERGENCY"
          );
          const recoveredMode =
            activeEmergencies.length > 0 ? "EMERGENCY" : "AUTOMATIC";
          const recoveredEmergencyDir =
            activeEmergencies.length > 0
              ? activeEmergencies[0].direction
              : null;

          await tx.auditLog.create({
            data: {
              junctionId: current.id,
              eventType: "DEGRADED_RESET",
              direction: recoveredEmergencyDir,
              mode: recoveredMode,
              desiredState: { ns: "RED", ew: "RED" },
              actualState: {
                ns: current.actualNsSignal,
                ew: current.actualEwSignal,
              },
              reason: `Operator ${operatorId} cleared DEGRADED mode; transitioned ${current.currentPhase} -> ${nextPhase}`,
              metadata: { operatorId },
            },
          });

          return {
            updates: {
              mode: recoveredMode,
              currentPhase: nextPhase,
              phaseStartedAt: now,
              desiredNsSignal: "RED",
              desiredEwSignal: "RED",
              actualNsSignal: "RED",
              actualEwSignal: "RED",
              controllerStatus: "ONLINE",
              pendingCommandId: null,
              degradedReason: null,
              manualDirection: null,
              manualExpiresAt: null,
              emergencyDirection: recoveredEmergencyDir,
            },
            result: {
              manualExpiresAt: null,
              triggerEvaluate: true,
              message: "Junction recovered from DEGRADED mode to safe ALL_RED",
            },
          };
        }

        // Guard MANUAL_GREEN_REQUEST and RETURN_TO_AUTOMATIC
        if (current.mode === "EMERGENCY") {
          throw new CommandConflictError(
            "Cannot apply manual command during active EMERGENCY preemption"
          );
        }

        if (current.mode === "DEGRADED") {
          throw new CommandConflictError(
            "Junction is in DEGRADED fail-safe mode; execute RESET_DEGRADED after restoring controller health"
          );
        }

        if (isClearancePhase(current.currentPhase)) {
          throw new CommandConflictError(
            `Clearance sequence in progress (${current.currentPhase}); retry after transition completes`
          );
        }

        if (payload.command === "MANUAL_GREEN_REQUEST") {
          const manualExpiresAt = new Date(
            now.getTime() + payload.ttl_seconds * 1000
          );

          await tx.auditLog.create({
            data: {
              junctionId: current.id,
              eventType: "MANUAL_OVERRIDE",
              direction: payload.direction,
              mode: "MANUAL",
              desiredState: {
                ns: current.desiredNsSignal,
                ew: current.desiredEwSignal,
              },
              actualState: {
                ns: current.actualNsSignal,
                ew: current.actualEwSignal,
              },
              reason: `Operator ${operatorId} requested MANUAL GREEN for ${payload.direction} (TTL ${payload.ttl_seconds}s)`,
              metadata: {
                operatorId,
                ttlSeconds: payload.ttl_seconds,
                manualExpiresAt: manualExpiresAt.toISOString(),
              },
            },
          });

          return {
            updates: {
              mode: "MANUAL",
              manualDirection: payload.direction,
              manualExpiresAt,
            },
            result: {
              manualExpiresAt,
              triggerEvaluate: true,
              message: `Manual green request accepted for ${payload.direction}`,
            },
          };
        }

        // RETURN_TO_AUTOMATIC
        await tx.auditLog.create({
          data: {
            junctionId: current.id,
            eventType: "RETURN_TO_AUTOMATIC",
            direction: current.targetDirection,
            mode: "AUTOMATIC",
            desiredState: {
              ns: current.desiredNsSignal,
              ew: current.desiredEwSignal,
            },
            actualState: {
              ns: current.actualNsSignal,
              ew: current.actualEwSignal,
            },
            reason: `Operator ${operatorId} returned junction to AUTOMATIC mode`,
            metadata: { operatorId },
          },
        });

        return {
          updates: {
            mode: "AUTOMATIC",
            manualDirection: null,
            manualExpiresAt: null,
          },
          result: {
            manualExpiresAt: null,
            triggerEvaluate: true,
            message: "Returned junction to AUTOMATIC scheduling",
          },
        };
      }
    );

    if (result.triggerEvaluate) {
      await safeInngestSend(
        junctionEvaluateEvent.create({
          junctionId: junction.id,
          trigger: payload.command,
        })
      );
    }

    if (result.manualExpiresAt) {
      await safeInngestSend(
        junctionManualExpireEvent.create(
          {
            junctionId: junction.id,
            expiresAt: result.manualExpiresAt.toISOString(),
          },
          { ts: result.manualExpiresAt.getTime() }
        )
      );
    }

    return Response.json(
      {
        status: "accepted",
        message: result.message,
        junction,
      },
      { status: 202 }
    );
  } catch (err) {
    if (err instanceof JunctionNotFoundError) {
      return Response.json({ error: err.message }, { status: 404 });
    }
    if (err instanceof CommandConflictError) {
      return Response.json({ error: err.message }, { status: 409 });
    }
    if (err instanceof SafetyInvariantError) {
      return Response.json(
        { error: err.message, code: err.code },
        { status: 409 }
      );
    }

    console.error("[POST /api/junctions/[id]/commands] Unexpected error:", err);
    return Response.json(
      { error: "Failed to process operator command" },
      { status: 500 }
    );
  }
}
