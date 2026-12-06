import { handleControllerAck } from "@/lib/controller-ack";
import { prisma } from "@/lib/prisma";
import {
  controllerCommandDispatchedEvent,
  inngest,
} from "@/lib/inngest/client";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Simulated physical PLC signal controller worker.
 * Reads simulatorMode and simulatorDelayMs from PostgreSQL so behavior is
 * consistent across Next.js HMR reloads and restarts.
 */
export const plcSimulatorWorker = inngest.createFunction(
  {
    id: "plc-simulator-worker",
    triggers: [controllerCommandDispatchedEvent],
    retries: 1,
  },
  async ({ event, step }) => {
    const { junctionId, commandId, desiredNsSignal, desiredEwSignal } =
      event.data;

    // Single step for fast-path modes (AUTO_ACK / NACK / OFFLINE) avoids extra
    // Inngest + remote PostgreSQL round-trips; DELAYED_ACK uses durable step.sleep.
    const fastResult = await step.run("simulate-plc-response", async () => {
      const config = await prisma.junction.findUnique({
        where: { id: junctionId },
        select: {
          simulatorMode: true,
          simulatorDelayMs: true,
          controllerStatus: true,
        },
      });

      if (!config) {
        return { mode: "NOT_FOUND" as const };
      }

      if (
        config.simulatorMode === "OFFLINE" ||
        config.controllerStatus === "OFFLINE"
      ) {
        return { mode: "OFFLINE_DROPPED" as const, commandId };
      }

      if (config.simulatorMode === "DELAYED_ACK") {
        return {
          mode: "NEEDS_DELAYED_SLEEP" as const,
          sleepMs: Math.max(7500, config.simulatorDelayMs),
        };
      }

      if (config.simulatorMode === "NACK") {
        await delay(150);
        const res = await handleControllerAck({
          junctionIdOrCode: junctionId,
          commandId,
          status: "NACK",
          reason: "Simulated PLC rejected command (NACK mode)",
        });
        return { mode: "NACK_SENT" as const, outcome: res.outcome, commandId };
      }

      // Default: AUTO_ACK
      const ackDelayMs = Math.max(150, config.simulatorDelayMs);
      if (ackDelayMs >= 1000) {
        return {
          mode: "NEEDS_DELAYED_SLEEP" as const,
          sleepMs: ackDelayMs,
        };
      }

      await delay(ackDelayMs);
      const res = await handleControllerAck({
        junctionIdOrCode: junctionId,
        commandId,
        status: "ACK",
        actualNsSignal: desiredNsSignal,
        actualEwSignal: desiredEwSignal,
      });
      return { mode: "ACK_SENT" as const, outcome: res.outcome, commandId };
    });

    if (fastResult.mode === "NEEDS_DELAYED_SLEEP") {
      await step.sleep("simulated-delayed-ack-wait", fastResult.sleepMs);

      return step.run("send-simulated-delayed-ack", async () => {
        const res = await handleControllerAck({
          junctionIdOrCode: junctionId,
          commandId,
          status: "ACK",
          actualNsSignal: desiredNsSignal,
          actualEwSignal: desiredEwSignal,
        });
        return { status: res.outcome, commandId };
      });
    }

    return fastResult;
  }
);
