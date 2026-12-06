export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }

  // Avoid running crash recovery side effects during `next build`
  if (process.env.NEXT_PHASE === "phase-production-build") {
    return;
  }

  try {
    const [{ prisma }, { transitionJunctionToFailSafe }, { junctionEvaluateEvent }, { safeInngestSend }] =
      await Promise.all([
        import("@/lib/prisma"),
        import("@/lib/controller-ack"),
        import("@/lib/inngest/client"),
        import("@/lib/inngest/send"),
      ]);

    const now = Date.now();
    const staleCommandCutoff = new Date(now - 5_000);
    const stalePhaseCutoff = new Date(now - 10_000);

    // 1. Reconcile any junction left mid-transition or with a stale unacknowledged command
    const suspectJunctions = await prisma.junction.findMany({
      where: {
        OR: [
          { pendingCommandId: { not: null } },
          {
            currentPhase: {
              in: ["NS_YELLOW", "NS_ALL_RED", "EW_YELLOW", "EW_ALL_RED"],
            },
          },
        ],
      },
    });

    for (const junction of suspectJunctions) {
      const hasStaleCommand =
        junction.pendingCommandId !== null &&
        junction.updatedAt < staleCommandCutoff;
      const hasStaleClearance =
        (junction.currentPhase === "NS_YELLOW" ||
          junction.currentPhase === "NS_ALL_RED" ||
          junction.currentPhase === "EW_YELLOW" ||
          junction.currentPhase === "EW_ALL_RED") &&
        junction.phaseStartedAt < stalePhaseCutoff;

      if (hasStaleCommand || hasStaleClearance) {
        console.warn(
          `[crash-recovery] Transitioning stale junction ${junction.code} (${junction.currentPhase}) to DEGRADED FAIL_SAFE_RED`
        );
        await transitionJunctionToFailSafe(junction.id, {
          commandId: junction.pendingCommandId ?? undefined,
          controllerStatus: "TIMEOUT",
          degradedReason: "CRASH_RECOVERY_STALE_TRANSITION",
          auditEventType: "CRASH_RECOVERY_FAIL_SAFE",
          auditReason: `Startup reconciliation detected stale ${junction.currentPhase} / unacknowledged command (${junction.pendingCommandId ?? "none"}); forced safe ALL_RED`,
        });
      }
    }

    // 2. Resume scheduling for healthy junctions with waiting queues
    const activeQueuedJunctions = await prisma.junction.findMany({
      where: {
        mode: { in: ["AUTOMATIC", "EMERGENCY", "MANUAL"] },
        controllerStatus: "ONLINE",
        OR: [{ nsQueueCount: { gt: 0 } }, { ewQueueCount: { gt: 0 } }],
      },
      select: { id: true, code: true },
    });

    for (const junction of activeQueuedJunctions) {
      await safeInngestSend(
        junctionEvaluateEvent.create({
          junctionId: junction.id,
          trigger: "STARTUP_CRASH_RECOVERY",
        })
      );
    }
  } catch (err) {
    console.error("[crash-recovery] Startup reconciliation failed:", err);
  }
}
