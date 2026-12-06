import { eventType, Inngest, staticSchema } from "inngest";
import type { Direction, SignalColor } from "@/packages/domain/src";

export const junctionEvaluateEvent = eventType("junction/evaluate", {
  schema: staticSchema<{
    junctionId: string;
    trigger: string;
  }>(),
});

export const controllerCommandDispatchedEvent = eventType(
  "controller/command.dispatched",
  {
    schema: staticSchema<{
      junctionId: string;
      commandId: string;
      desiredNsSignal: SignalColor;
      desiredEwSignal: SignalColor;
    }>(),
  }
);

export const controllerAckReceivedEvent = eventType(
  "controller/ack.received",
  {
    schema: staticSchema<{
      junctionId: string;
      commandId: string;
      status: "ACK" | "NACK";
    }>(),
  }
);

export const junctionManualExpireEvent = eventType("junction/manual.expire", {
  schema: staticSchema<{
    junctionId: string;
    expiresAt: string;
  }>(),
});

export const junctionStarvationCheckEvent = eventType(
  "junction/starvation.check",
  {
    schema: staticSchema<{
      junctionId: string;
      direction: Direction;
    }>(),
  }
);

export const inngest = new Inngest({
  id: "factory-interlock-system",
});
