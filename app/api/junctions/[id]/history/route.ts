import { Prisma } from "@/lib/generated/prisma/client";
import { findJunctionByIdOrCode } from "@/lib/junction-lookup";
import { prisma } from "@/lib/prisma";
import { z } from "zod";

const historyQuerySchema = z.object({
  eventType: z.string().trim().min(1).optional(),
  direction: z.enum(["NORTH_SOUTH", "EAST_WEST"]).optional(),
  mode: z.enum(["AUTOMATIC", "MANUAL", "EMERGENCY", "DEGRADED"]).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const { searchParams } = new URL(req.url);

  const parsed = historyQuerySchema.safeParse({
    eventType: searchParams.get("eventType") || undefined,
    direction: searchParams.get("direction") || undefined,
    mode: searchParams.get("mode") || undefined,
    limit: searchParams.get("limit") || undefined,
  });

  if (!parsed.success) {
    return Response.json(
      {
        error: "Invalid history filter query parameters",
        details: z.flattenError(parsed.error),
      },
      { status: 400 }
    );
  }

  try {
    const junction = await findJunctionByIdOrCode(prisma, id);
    if (!junction) {
      return Response.json(
        { error: `Junction not found: ${id}` },
        { status: 404 }
      );
    }

    const { eventType, direction, mode, limit } = parsed.data;

    const where: Prisma.AuditLogWhereInput = {
      junctionId: junction.id,
      ...(eventType ? { eventType } : {}),
      ...(direction ? { direction } : {}),
      ...(mode ? { mode } : {}),
    };

    const logs = await prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
    });

    return Response.json(
      {
        junctionId: junction.id,
        junctionCode: junction.code,
        count: logs.length,
        logs,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("[GET /api/junctions/[id]/history] Unexpected error:", err);
    return Response.json(
      { error: "Failed to load audit history" },
      { status: 500 }
    );
  }
}
