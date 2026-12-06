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

    const config = await step.run("load-simulator-config", async () => {
      const junction = await prisma.junction.findUnique({
        where: { id: junctionId },
        select: {
          simulatorMode: true,
          simulatorDelayMs: true,
          controllerStatus: true,
        },
      });
      return junction;
    });

    if (!config) {
      return { status: "JUNCTION_NOT_FOUND" };
    }

    if (
      config.simulatorMode === "OFFLINE" ||
      config.controllerStatus === "OFFLINE"
    ) {
      return {
        status: "OFFLINE_DROPPED",
        commandId,
      };
    }

    if (config.simulatorMode === "NACK") {
      return step.run("send-simulated-nack", async () => {
        // Brief simulated PLC wire latency ensures waitForEvent is active
        await delay(150);
        const res = await handleControllerAck({
          junctionIdOrCode: junctionId,
          commandId,
          status: "NACK",
          reason: "Simulated PLC rejected command (NACK mode)",
        });
        return { status: res.outcome, commandId };
      });
    }

    if (config.simulatorMode === "DELAYED_ACK") {
      const sleepMs = Math.max(3500, config.simulatorDelayMs);
      await step.sleep("simulated-delayed-ack-wait", sleepMs);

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

    // Default: AUTO_ACK
    const ackDelayMs = Math.max(150, config.simulatorDelayMs);
    if (ackDelayMs >= 1000) {
      await step.sleep("simulated-ack-wait", ackDelayMs);
    }

    return step.run("send-simulated-ack", async () => {
      if (ackDelayMs < 1000) {
        await delay(ackDelayMs);
      }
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
);
