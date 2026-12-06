import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL environment variable is required to run seed.");
}

const adapter = new PrismaPg({ connectionString });
const prisma = new PrismaClient({ adapter });

async function main() {
  const existing = await prisma.junction.findUnique({
    where: { code: "JUNCTION_A" },
  });

  if (existing) {
    console.log(
      `Seed skipped: ${existing.code} (${existing.id}) already exists in phase ${existing.currentPhase}.`
    );
    return;
  }

  const junctionA = await prisma.$transaction(async (tx) => {
    const created = await tx.junction.create({
      data: {
        code: "JUNCTION_A",
        name: "Junction A - Main Bay",
        mode: "AUTOMATIC",
        currentPhase: "ALL_RED_IDLE",
        desiredNsSignal: "RED",
        desiredEwSignal: "RED",
        actualNsSignal: "RED",
        actualEwSignal: "RED",
        controllerStatus: "ONLINE",
        simulatorMode: "AUTO_ACK",
        simulatorDelayMs: 150,
      },
    });

    await tx.auditLog.create({
      data: {
        junctionId: created.id,
        eventType: "JUNCTION_CREATED",
        mode: created.mode,
        desiredState: { ns: created.desiredNsSignal, ew: created.desiredEwSignal },
        actualState: { ns: created.actualNsSignal, ew: created.actualEwSignal },
        reason: "Initial seed of Junction A in safe ALL_RED_IDLE state",
      },
    });

    return created;
  });

  console.log(
    `Seeded ${junctionA.code} (${junctionA.id}) in ${junctionA.currentPhase} / ${junctionA.mode}.`
  );
}

main()
  .catch((err) => {
    console.error("Failed to seed database:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
