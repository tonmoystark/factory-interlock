import { prisma } from "@/lib/prisma";
import {
  inngest,
  junctionEvaluateEvent,
  junctionManualExpireEvent,
  junctionStarvationCheckEvent,
} from "@/lib/inngest/client";

/**
 * Triggered at `manualExpiresAt` (via Inngest event `ts`) so MANUAL overrides
 * automatically expire back to AUTOMATIC even when no new telemetry arrives.
 */
export const manualExpiryWorker = inngest.createFunction(
  {
    id: "junction-manual-expiry-worker",
    triggers: [junctionManualExpireEvent],
    retries: 2,
  },
  async ({ event, step }) => {
    const { junctionId } = event.data;

    const shouldEvaluate = await step.run("check-manual-expired", async () => {
      const junction = await prisma.junction.findUnique({
        where: { id: junctionId },
        select: {
          mode: true,
          manualExpiresAt: true,
          controllerStatus: true,
        },
      });

      if (!junction || junction.mode !== "MANUAL") return false;
      if (!junction.manualExpiresAt) return false;
      return Date.now() + 500 >= junction.manualExpiresAt.getTime();
    });

    if (shouldEvaluate) {
      await step.sendEvent(
        "trigger-manual-expiry-evaluate",
        junctionEvaluateEvent.create({
          junctionId,
          trigger: "MANUAL_TTL_EXPIRED",
        })
      );
    }

    return { junctionId, triggered: shouldEvaluate };
  }
);

/**
 * Triggered when an opposing waiting corridor reaches the 45-second starvation
 * threshold (via Inngest event `ts`) so starvation protection fires even if
 * traffic telemetry goes quiet.
 */
export const starvationCheckWorker = inngest.createFunction(
  {
    id: "junction-starvation-check-worker",
    triggers: [junctionStarvationCheckEvent],
    retries: 2,
  },
  async ({ event, step }) => {
    const { junctionId, direction } = event.data;

    const shouldEvaluate = await step.run("check-starvation-still-active", async () => {
      const junction = await prisma.junction.findUnique({
        where: { id: junctionId },
        select: {
          mode: true,
          currentPhase: true,
          controllerStatus: true,
          nsQueueCount: true,
          ewQueueCount: true,
        },
      });

      if (
        !junction ||
        junction.mode !== "AUTOMATIC" ||
        junction.controllerStatus !== "ONLINE"
      ) {
        return false;
      }

      const isAlreadyGreen =
        (direction === "NORTH_SOUTH" && junction.currentPhase === "NS_GREEN") ||
        (direction === "EAST_WEST" && junction.currentPhase === "EW_GREEN");
      if (isAlreadyGreen) return false;

      const queueCount =
        direction === "NORTH_SOUTH"
          ? junction.nsQueueCount
          : junction.ewQueueCount;
      return queueCount > 0;
    });

    if (shouldEvaluate) {
      await step.sendEvent(
        "trigger-starvation-evaluate",
        junctionEvaluateEvent.create({
          junctionId,
          trigger: "STARVATION_THRESHOLD_REACHED",
        })
      );
    }

    return { junctionId, direction, triggered: shouldEvaluate };
  }
);
