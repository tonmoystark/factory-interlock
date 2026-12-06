import { EventEmitter } from "node:events";

type JunctionUpdateListener = (payload: unknown) => void;

const globalForBus = globalThis as unknown as {
  junctionBus?: EventEmitter;
};

function getBus(): EventEmitter {
  if (!globalForBus.junctionBus) {
    const emitter = new EventEmitter();
    emitter.setMaxListeners(100);
    globalForBus.junctionBus = emitter;
  }
  return globalForBus.junctionBus;
}

export function publishJunctionUpdate(
  junctionId: string,
  payload: unknown,
  junctionCode?: string
): void {
  const bus = getBus();
  bus.emit(`junction:${junctionId}`, payload);
  if (junctionCode && junctionCode !== junctionId) {
    bus.emit(`junction:${junctionCode}`, payload);
  }
}

export function subscribeJunctionUpdates(
  junctionIdOrCode: string,
  listener: JunctionUpdateListener
): () => void {
  const bus = getBus();
  const channel = `junction:${junctionIdOrCode}`;
  bus.on(channel, listener);
  return () => {
    bus.off(channel, listener);
  };
}
