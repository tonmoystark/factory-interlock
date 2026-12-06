import { findJunctionWithActiveVehicles } from "@/lib/junction-lookup";
import { prisma } from "@/lib/prisma";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  try {
    const junction = await findJunctionWithActiveVehicles(prisma, id);
    if (!junction) {
      return Response.json(
        { error: `Junction not found: ${id}` },
        { status: 404 }
      );
    }

    const recentCommands = await prisma.controllerCommand.findMany({
      where: { junctionId: junction.id },
      orderBy: { dispatchedAt: "desc" },
      take: 10,
    });

    return Response.json(
      { junction, recentCommands },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("[GET /api/junctions/[id]] Unexpected error:", err);
    return Response.json(
      { error: "Failed to load junction" },
      { status: 500 }
    );
  }
}
