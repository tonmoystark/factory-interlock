import type {
  Junction,
  Prisma,
  PrismaClient,
  VehiclePresence,
} from "@/lib/generated/prisma/client";
import type { JunctionSnapshot } from "@/packages/domain/src";

export type PrismaTx = PrismaClient | Prisma.TransactionClient;

export type JunctionWithVehicles = Junction & {
  vehicleStates: VehiclePresence[];
};

export async function findJunctionByIdOrCode(
  db: PrismaTx,
  idOrCode: string
): Promise<Junction | null> {
  return db.junction.findFirst({
    where: {
      OR: [{ id: idOrCode }, { code: idOrCode }],
    },
  });
}

export async function findJunctionWithActiveVehicles(
  db: PrismaTx,
  idOrCode: string
): Promise<JunctionWithVehicles | null> {
  return db.junction.findFirst({
    where: {
      OR: [{ id: idOrCode }, { code: idOrCode }],
    },
    include: {
      vehicleStates: {
        where: { isPresent: true },
        orderBy: { arrivedAt: "asc" },
      },
    },
  });
}

export function toJunctionSnapshot(
  junction: JunctionWithVehicles
): JunctionSnapshot {
  return {
    id: junction.id,
    code: junction.code,
    mode: junction.mode,
    currentPhase: junction.currentPhase,
    phaseStartedAt: junction.phaseStartedAt,
    desiredSignals: {
      ns: junction.desiredNsSignal,
      ew: junction.desiredEwSignal,
    },
    actualSignals: {
      ns: junction.actualNsSignal,
      ew: junction.actualEwSignal,
    },
    nsQueueCount: junction.nsQueueCount,
    ewQueueCount: junction.ewQueueCount,
    nsLastGreenAt: junction.nsLastGreenAt,
    ewLastGreenAt: junction.ewLastGreenAt,
    targetDirection: junction.targetDirection,
    emergencyDirection: junction.emergencyDirection,
    manualDirection: junction.manualDirection,
    manualExpiresAt: junction.manualExpiresAt,
    controllerStatus: junction.controllerStatus,
    activeVehicles: junction.vehicleStates
      .filter((v) => v.isPresent)
      .map((v) => ({
        vehicleId: v.vehicleId,
        vehicleType: v.vehicleType,
        direction: v.direction,
        arrivedAt: v.arrivedAt ?? v.updatedAt,
      })),
  };
}
