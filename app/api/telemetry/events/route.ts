import { Prisma } from "@/lib/generated/prisma/client";
import { JunctionNotFoundError, updateJunctionWithRetry } from "@/lib/concurrency";
import {
  junctionEvaluateEvent,
  junctionStarvationCheckEvent,
} from "@/lib/inngest/client";
import { safeInngestSend } from "@/lib/inngest/send";
import { findJunctionWithActiveVehicles } from "@/lib/junction-lookup";
import { prisma } from "@/lib/prisma";
import {
  SafetyInvariantError,
  STARVATION_THRESHOLD_SECONDS,
} from "@/packages/domain/src";
import { z } from "zod";

const telemetryEventSchema = z.object({
  event_id: z.string().trim().min(1, "event_id is required"),
  junction_id: z.string().trim().min(1, "junction_id is required"),
  event_type: z.enum(["VEHICLE_ARRIVED", "VEHICLE_CLEARED"]),
  vehicle_id: z.string().trim().min(1, "vehicle_id is required"),
  vehicle_type: z.enum(["EMERGENCY", "TRUCK", "FORKLIFT", "EMPLOYEE_VEHICLE"]),
  direction: z.enum(["NORTH_SOUTH", "EAST_WEST"]),
  sequence_no: z.number().int().nonnegative(),
  timestamp: z
    .string()
    .refine((val) => !Number.isNaN(Date.parse(val)), "Invalid ISO timestamp"),
});

type TelemetryResult = {
  status: "processed" | "duplicate_ignored" | "stale_ignored";
  scheduleStarvationAtMs: number | null;
};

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

  const parsed = telemetryEventSchema.safeParse(rawBody);
  if (!parsed.success) {
    return Response.json(
      {
        error: "Malformed telemetry payload",
        details: z.flattenError(parsed.error),
      },
      { status: 400 }
    );
  }

  const payload = parsed.data;
  const eventTimestamp = new Date(payload.timestamp);

  try {
    const { junction, result } =
      await updateJunctionWithRetry<TelemetryResult>(
        payload.junction_id,
        async (tx, current) => {
          // 1. Idempotency check by event_id
          const existingEvent = await tx.telemetryEvent.findUnique({
            where: { eventId: payload.event_id },
            select: { id: true },
          });

          if (existingEvent) {
            return {
              skipUpdate: true,
              result: {
                status: "duplicate_ignored",
                scheduleStarvationAtMs: null,
              },
            };
          }

          // 2. Out-of-order sequence_no guard via VehiclePresence
          const presence = await tx.vehiclePresence.findUnique({
            where: {
              junctionId_vehicleId: {
                junctionId: current.id,
                vehicleId: payload.vehicle_id,
              },
            },
          });

          if (presence && payload.sequence_no <= presence.lastSequenceNo) {
            await tx.telemetryEvent.create({
              data: {
                eventId: payload.event_id,
                junctionId: current.id,
                eventType: payload.event_type,
                vehicleId: payload.vehicle_id,
                vehicleType: payload.vehicle_type,
                direction: payload.direction,
                sequenceNo: payload.sequence_no,
                timestamp: eventTimestamp,
                applied: false,
              },
            });

            await tx.auditLog.create({
              data: {
                junctionId: current.id,
                eventType: "TELEMETRY_STALE_IGNORED",
                direction: payload.direction,
                mode: current.mode,
                desiredState: {
                  ns: current.desiredNsSignal,
                  ew: current.desiredEwSignal,
                },
                actualState: {
                  ns: current.actualNsSignal,
                  ew: current.actualEwSignal,
                },
                reason: `Ignored stale ${payload.event_type} for ${payload.vehicle_id} (seq ${payload.sequence_no} <= ${presence.lastSequenceNo})`,
                metadata: {
                  eventId: payload.event_id,
                  vehicleId: payload.vehicle_id,
                  sequenceNo: payload.sequence_no,
                  lastSequenceNo: presence.lastSequenceNo,
                },
              },
            });

            return {
              skipUpdate: true,
              result: {
                status: "stale_ignored",
                scheduleStarvationAtMs: null,
              },
            };
          }

          const wasQueueEmpty =
            payload.direction === "NORTH_SOUTH"
              ? current.nsQueueCount === 0
              : current.ewQueueCount === 0;

          // 3. Upsert authoritative VehiclePresence state
          if (payload.event_type === "VEHICLE_ARRIVED") {
            await tx.vehiclePresence.upsert({
              where: {
                junctionId_vehicleId: {
                  junctionId: current.id,
                  vehicleId: payload.vehicle_id,
                },
              },
              create: {
                junctionId: current.id,
                vehicleId: payload.vehicle_id,
                vehicleType: payload.vehicle_type,
                direction: payload.direction,
                isPresent: true,
                lastSequenceNo: payload.sequence_no,
                arrivedAt: eventTimestamp,
                clearedAt: null,
              },
              update: {
                vehicleType: payload.vehicle_type,
                direction: payload.direction,
                isPresent: true,
                lastSequenceNo: payload.sequence_no,
                arrivedAt: presence?.isPresent
                  ? (presence.arrivedAt ?? eventTimestamp)
                  : eventTimestamp,
                clearedAt: null,
              },
            });
          } else {
            await tx.vehiclePresence.upsert({
              where: {
                junctionId_vehicleId: {
                  junctionId: current.id,
                  vehicleId: payload.vehicle_id,
                },
              },
              create: {
                junctionId: current.id,
                vehicleId: payload.vehicle_id,
                vehicleType: payload.vehicle_type,
                direction: payload.direction,
                isPresent: false,
                lastSequenceNo: payload.sequence_no,
                arrivedAt: null,
                clearedAt: eventTimestamp,
              },
              update: {
                vehicleType: payload.vehicle_type,
                direction: payload.direction,
                isPresent: false,
                lastSequenceNo: payload.sequence_no,
                clearedAt: eventTimestamp,
              },
            });
          }

          // 4. Recount active queues authoritatively from VehiclePresence (never < 0, zero drift)
          const activeVehicles = await tx.vehiclePresence.findMany({
            where: { junctionId: current.id, isPresent: true },
            orderBy: { arrivedAt: "asc" },
          });

          const nsQueueCount = activeVehicles.filter(
            (v) => v.direction === "NORTH_SOUTH"
          ).length;
          const ewQueueCount = activeVehicles.filter(
            (v) => v.direction === "EAST_WEST"
          ).length;

          // 5. FIFO Emergency preemption arbitration
          const now = new Date();
          const activeEmergencies = activeVehicles.filter(
            (v) => v.vehicleType === "EMERGENCY"
          );

          let nextMode = current.mode;
          let nextEmergencyDirection = current.emergencyDirection;

          if (current.mode !== "DEGRADED") {
            if (activeEmergencies.length > 0) {
              const keepCurrentEmergency =
                current.emergencyDirection !== null &&
                activeEmergencies.some(
                  (v) => v.direction === current.emergencyDirection
                );

              nextEmergencyDirection = keepCurrentEmergency
                ? current.emergencyDirection
                : activeEmergencies[0].direction;
              nextMode = "EMERGENCY";
            } else {
              nextEmergencyDirection = null;
              if (current.mode === "EMERGENCY") {
                const manualStillValid =
                  current.manualDirection !== null &&
                  (current.manualExpiresAt === null ||
                    current.manualExpiresAt.getTime() > now.getTime());
                nextMode = manualStillValid ? "MANUAL" : "AUTOMATIC";
              }
            }
          }

          // 6. Record immutable TelemetryEvent and AuditLog
          await tx.telemetryEvent.create({
            data: {
              eventId: payload.event_id,
              junctionId: current.id,
              eventType: payload.event_type,
              vehicleId: payload.vehicle_id,
              vehicleType: payload.vehicle_type,
              direction: payload.direction,
              sequenceNo: payload.sequence_no,
              timestamp: eventTimestamp,
              applied: true,
            },
          });

          const isEmergencyArrival =
            payload.event_type === "VEHICLE_ARRIVED" &&
            payload.vehicle_type === "EMERGENCY";

          await tx.auditLog.create({
            data: {
              junctionId: current.id,
              eventType: isEmergencyArrival
                ? "EMERGENCY_PREEMPT"
                : "TELEMETRY_INGESTED",
              direction: payload.direction,
              mode: nextMode,
              desiredState: {
                ns: current.desiredNsSignal,
                ew: current.desiredEwSignal,
              },
              actualState: {
                ns: current.actualNsSignal,
                ew: current.actualEwSignal,
              },
              reason: `${payload.event_type}: ${payload.vehicle_type} (${payload.vehicle_id}) on ${payload.direction} [seq=${payload.sequence_no}]`,
              metadata: {
                eventId: payload.event_id,
                vehicleId: payload.vehicle_id,
                vehicleType: payload.vehicle_type,
                sequenceNo: payload.sequence_no,
                nsQueueCount,
                ewQueueCount,
              },
            },
          });

          const isRedCorridor =
            (payload.direction === "NORTH_SOUTH" &&
              current.desiredNsSignal === "RED") ||
            (payload.direction === "EAST_WEST" &&
              current.desiredEwSignal === "RED");

          const scheduleStarvationAtMs =
            payload.event_type === "VEHICLE_ARRIVED" &&
            wasQueueEmpty &&
            isRedCorridor &&
            nextMode === "AUTOMATIC"
              ? Math.max(
                  Date.now() + 1000,
                  eventTimestamp.getTime() + STARVATION_THRESHOLD_SECONDS * 1000
                )
              : null;

          return {
            updates: {
              nsQueueCount,
              ewQueueCount,
              mode: nextMode,
              emergencyDirection: nextEmergencyDirection,
            },
            result: {
              status: "processed",
              scheduleStarvationAtMs,
            },
          };
        }
      );

    if (result.status === "processed") {
      await safeInngestSend(
        junctionEvaluateEvent.create({
          junctionId: junction.id,
          trigger: `${payload.event_type}:${payload.vehicle_type}`,
        })
      );

      if (result.scheduleStarvationAtMs !== null) {
        await safeInngestSend(
          junctionStarvationCheckEvent.create(
            {
              junctionId: junction.id,
              direction: payload.direction,
            },
            { ts: result.scheduleStarvationAtMs }
          )
        );
      }
    }

    return Response.json(
      {
        status: result.status,
        idempotent: result.status === "duplicate_ignored",
        junction,
      },
      { status: 200 }
    );
  } catch (err) {
    // Handle concurrent duplicate event_id insert race cleanly
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002"
    ) {
      const junction = await findJunctionWithActiveVehicles(
        prisma,
        payload.junction_id
      );
      return Response.json(
        {
          status: "duplicate_ignored",
          idempotent: true,
          junction,
        },
        { status: 200 }
      );
    }

    if (err instanceof JunctionNotFoundError) {
      return Response.json({ error: err.message }, { status: 404 });
    }

    if (err instanceof SafetyInvariantError) {
      return Response.json(
        { error: err.message, code: err.code },
        { status: 409 }
      );
    }

    console.error("[POST /api/telemetry/events] Unexpected error:", err);
    return Response.json(
      { error: "Failed to process telemetry event" },
      { status: 500 }
    );
  }
}
