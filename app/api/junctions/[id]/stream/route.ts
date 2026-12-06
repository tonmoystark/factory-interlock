import { subscribeJunctionUpdates } from "@/lib/event-bus";
import { findJunctionWithActiveVehicles } from "@/lib/junction-lookup";
import { prisma } from "@/lib/prisma";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const target = await findJunctionWithActiveVehicles(prisma, id);

  if (!target) {
    return Response.json(
      { error: `Junction not found: ${id}` },
      { status: 404 }
    );
  }

  const encoder = new TextEncoder();
  let closed = false;

  const stream = new ReadableStream({
    async start(controller) {
      const safeEnqueue = (payload: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(
            encoder.encode(
              `event: state_update\ndata: ${JSON.stringify(payload)}\n\n`
            )
          );
        } catch {
          closed = true;
        }
      };

      const sendSnapshot = async () => {
        if (closed) return;
        try {
          const latest = await findJunctionWithActiveVehicles(prisma, target.id);
          if (latest) {
            safeEnqueue(latest);
          }
        } catch (err) {
          console.error("[SSE] Snapshot fetch error:", err);
        }
      };

      // Emit initial snapshot immediately
      safeEnqueue(target);

      const unsubscribe = subscribeJunctionUpdates(target.id, safeEnqueue);
      const heartbeat = setInterval(sendSnapshot, 1500);

      req.signal.addEventListener("abort", () => {
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // Stream already closed
        }
      });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
