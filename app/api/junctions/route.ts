import { Prisma } from "@/lib/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { z } from "zod";

const createJunctionSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2, "code must be at least 2 characters")
    .max(64)
    .regex(
      /^[A-Z0-9_-]+$/,
      "code must contain only uppercase letters, digits, underscores, or hyphens (e.g. JUNCTION_B)"
    ),
  name: z.string().trim().min(2, "name is required").max(120),
});

export async function GET() {
  try {
    const junctions = await prisma.junction.findMany({
      orderBy: { createdAt: "asc" },
      include: {
        vehicleStates: {
          where: { isPresent: true },
          orderBy: { arrivedAt: "asc" },
        },
      },
    });

    return Response.json(
      { junctions },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("[GET /api/junctions] Unexpected error:", err);
    return Response.json(
      { error: "Failed to load junctions" },
      { status: 500 }
    );
  }
}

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

  const normalized =
    typeof rawBody === "object" &&
    rawBody !== null &&
    "code" in rawBody &&
    typeof (rawBody as { code: unknown }).code === "string"
      ? {
          ...(rawBody as Record<string, unknown>),
          code: (rawBody as { code: string }).code.trim().toUpperCase(),
        }
      : rawBody;

  const parsed = createJunctionSchema.safeParse(normalized);
  if (!parsed.success) {
    return Response.json(
      {
        error: "Invalid junction payload",
        details: z.flattenError(parsed.error),
      },
      { status: 400 }
    );
  }

  const { code, name } = parsed.data;

  try {
    const junction = await prisma.$transaction(async (tx) => {
      const created = await tx.junction.create({
        data: {
          code,
          name,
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
        include: {
          vehicleStates: { where: { isPresent: true } },
        },
      });

      await tx.auditLog.create({
        data: {
          junctionId: created.id,
          eventType: "JUNCTION_CREATED",
          mode: created.mode,
          desiredState: {
            ns: created.desiredNsSignal,
            ew: created.desiredEwSignal,
          },
          actualState: {
            ns: created.actualNsSignal,
            ew: created.actualEwSignal,
          },
          reason: `Dynamically created junction ${created.code} (${created.name}) in safe ALL_RED_IDLE state`,
        },
      });

      return created;
    },
    { maxWait: 15_000, timeout: 20_000 }
  );

    return Response.json({ junction }, { status: 201 });
  } catch (err) {
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002"
    ) {
      return Response.json(
        { error: `Junction with code "${code}" already exists` },
        { status: 409 }
      );
    }

    console.error("[POST /api/junctions] Unexpected error:", err);
    return Response.json(
      { error: "Failed to create junction" },
      { status: 500 }
    );
  }
}
