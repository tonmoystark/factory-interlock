import { JunctionNotFoundError, updateJunctionWithRetry } from "@/lib/concurrency";
import {
  CommandNotFoundError,
  handleControllerAck,
  transitionJunctionToFailSafe,
} from "@/lib/controller-ack";
import { controllerCommandDispatchedEvent } from "@/lib/inngest/client";
import { safeInngestSend } from "@/lib/inngest/send";
import { findJunctionByIdOrCode } from "@/lib/junction-lookup";
import { prisma } from "@/lib/prisma";
import { SafetyInvariantError, transitionPhase } from "@/packages/domain/src";
import { z } from "zod";

const signalColorSchema = z.enum(["RED", "YELLOW", "GREEN"]);

const simulatorConfigSchema = z.object({
  junction_id: z.string().trim().min(1),
  simulator_mode: z.enum(["AUTO_ACK", "DELAYED_ACK", "NACK", "OFFLINE"]),
  delay_ms: z.number().int().min(50).max(30_000).optional(),
});

const directAckSchema = z.object({
  junction_id: z.string().trim().min(1),
  command_id: z.string().trim().min(1).optional(),
  status: z.enum(["ACK", "NACK", "OFFLINE", "DELAYED_ACK"]),
  actual_ns_signal: signalColorSchema.optional(),
  actual_ew_signal: signalColorSchema.optional(),
  delay_ms: z.number().int().min(50).max(30_000).optional(),
  reason: z.string().trim().min(1).optional(),
});

const controllerAckRequestSchema = z.union([
  simulatorConfigSchema,
  directAckSchema,
]);

export async function POST(req: Request) {
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return Response.json(
      { error: "Invalid JSON request body" },
      { status: 400 }
    );
  }

  const parsed = controllerAckRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return Response.json(
      {
        error: "Malformed controller ACK / simulator payload",
        details: z.flattenError(parsed.error),
      },
      { status: 400 }
    );
  }

  const payload = parsed.data;

  try {
    // Mode A: Persistent PLC Simulator Configuration
    if ("simulator_mode" in payload) {
      const { junction } = await updateJunctionWithRetry(
        payload.junction_id,
        async (tx, current) => {
          const now = new Date();
          const nextDelay =
            payload.delay_ms ??
            (payload.simulator_mode === "DELAYED_ACK"
              ? 4000
              : payload.simulator_mode === "AUTO_ACK"
                ? 150
                : current.simulatorDelayMs);

          if (payload.simulator_mode === "OFFLINE") {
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
                reason:
                  "Controller set to OFFLINE; junction transitioned immediately to DEGRADED FAIL_SAFE_RED",
                metadata: { simulatorMode: "OFFLINE" },
              },
            });

            return {
              updates: {
                simulatorMode: "OFFLINE",
                simulatorDelayMs: nextDelay,
                controllerStatus: "OFFLINE",
                mode: "DEGRADED",
                currentPhase: failSafe.to,
                phaseStartedAt: now,
                desiredNsSignal: failSafe.signals.ns,
                desiredEwSignal: failSafe.signals.ew,
                pendingCommandId: null,
                degradedReason: "CONTROLLER_OFFLINE",
              },
              result: null,
            };
          }

          const restoredOnline =
            current.controllerStatus === "OFFLINE"
              ? ("ONLINE" as const)
              : current.controllerStatus;

          await tx.auditLog.create({
            data: {
              junctionId: current.id,
              eventType: "CONTROLLER_SIMULATOR_UPDATED",
              direction: current.targetDirection,
              mode: current.mode,
              desiredState: {
                ns: current.desiredNsSignal,
                ew: current.desiredEwSignal,
              },
              actualState: {
                ns: current.actualNsSignal,
                ew: current.actualEwSignal,
              },
              reason: `PLC simulator mode changed to ${payload.simulator_mode} (delay ${nextDelay}ms)`,
              metadata: {
                simulatorMode: payload.simulator_mode,
                simulatorDelayMs: nextDelay,
              },
            },
          });

          return {
            updates: {
              simulatorMode: payload.simulator_mode,
              simulatorDelayMs: nextDelay,
              controllerStatus: restoredOnline,
            },
            result: null,
          };
        }
      );

      return Response.json(
        {
          status: "simulator_updated",
          simulator_mode: junction.simulatorMode,
          delay_ms: junction.simulatorDelayMs,
          junction,
        },
        { status: 200 }
      );
    }

    // Mode B: Direct PLC Command Response (ACK / NACK / OFFLINE / DELAYED_ACK)
    if (payload.status === "OFFLINE") {
      await updateJunctionWithRetry(payload.junction_id, async (_tx) => ({
        updates: { simulatorMode: "OFFLINE" },
        result: null,
      }));

      const junction = await transitionJunctionToFailSafe(payload.junction_id, {
        commandId: payload.command_id,
        controllerStatus: "OFFLINE",
        degradedReason: "CONTROLLER_OFFLINE",
        auditReason:
          payload.reason ??
          "Controller reported OFFLINE via /api/controller/ack; entering DEGRADED fail-safe",
      });

      return Response.json(
        { status: "controller_offline_degraded", junction },
        { status: 200 }
      );
    }

    if (payload.status === "DELAYED_ACK") {
      const delayMs = payload.delay_ms ?? 4000;
      const { junction } = await updateJunctionWithRetry(
        payload.junction_id,
        async (tx, current) => {
          await tx.auditLog.create({
            data: {
              junctionId: current.id,
              eventType: "CONTROLLER_SIMULATOR_UPDATED",
              direction: current.targetDirection,
              mode: current.mode,
              desiredState: {
                ns: current.desiredNsSignal,
                ew: current.desiredEwSignal,
              },
              actualState: {
                ns: current.actualNsSignal,
                ew: current.actualEwSignal,
              },
              reason: `Controller set to DELAYED_ACK (${delayMs}ms)`,
              metadata: { delayMs },
            },
          });

          return {
            updates: {
              simulatorMode: "DELAYED_ACK",
              simulatorDelayMs: delayMs,
            },
            result: null,
          };
        }
      );

      const cmdId = payload.command_id ?? junction.pendingCommandId;
      if (cmdId) {
        await safeInngestSend(
          controllerCommandDispatchedEvent.create({
            junctionId: junction.id,
            commandId: cmdId,
            desiredNsSignal:
              payload.actual_ns_signal ?? junction.desiredNsSignal,
            desiredEwSignal:
              payload.actual_ew_signal ?? junction.desiredEwSignal,
          })
        );
      }

      return Response.json(
        {
          status: "delayed_ack_configured",
          delay_ms: delayMs,
          junction,
        },
        { status: 202 }
      );
    }

    // ACK or NACK
    const existing = await findJunctionByIdOrCode(prisma, payload.junction_id);
    if (!existing) {
      return Response.json(
        { error: `Junction not found: ${payload.junction_id}` },
        { status: 404 }
      );
    }

    const targetCommandId = payload.command_id ?? existing.pendingCommandId;
    if (!targetCommandId) {
      // Allow manual NACK simulation even without a pending command
      if (payload.status === "NACK") {
        const junction = await transitionJunctionToFailSafe(existing.id, {
          degradedReason: "CONTROLLER_NACK",
          auditReason:
            payload.reason ??
            "Manual controller NACK received with no pending command; entering DEGRADED fail-safe",
        });
        return Response.json(
          { status: "NACK_DEGRADED", junction },
          { status: 200 }
        );
      }

      return Response.json(
        {
          error:
            "No command_id provided and junction has no pending controller command",
        },
        { status: 400 }
      );
    }

    const ackResult = await handleControllerAck({
      junctionIdOrCode: existing.id,
      commandId: targetCommandId,
      status: payload.status,
      actualNsSignal: payload.actual_ns_signal,
      actualEwSignal: payload.actual_ew_signal,
      reason: payload.reason,
    });

    return Response.json(
      {
        status: ackResult.outcome,
        command_id: targetCommandId,
        junction: ackResult.junction,
      },
      { status: 200 }
    );
  } catch (err) {
    if (err instanceof JunctionNotFoundError) {
      return Response.json({ error: err.message }, { status: 404 });
    }
    if (err instanceof CommandNotFoundError) {
      return Response.json({ error: err.message }, { status: 404 });
    }
    if (err instanceof SafetyInvariantError) {
      return Response.json(
        { error: err.message, code: err.code },
        { status: 409 }
      );
    }

    console.error("[POST /api/controller/ack] Unexpected error:", err);
    return Response.json(
      { error: "Failed to process controller ACK" },
      { status: 500 }
    );
  }
}
