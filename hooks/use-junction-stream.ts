"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { JunctionDTO } from "@/lib/frontend-types";

export type StreamConnectionStatus =
  | "CONNECTING"
  | "LIVE"
  | "RECONNECTING"
  | "OFFLINE";

interface UseJunctionStreamOptions {
  junctionId: string | null;
  initialSnapshot?: JunctionDTO | null;
  onSnapshot?: (junction: JunctionDTO) => void;
}

interface StreamState {
  forJunctionId: string | null;
  snapshot: JunctionDTO | null;
  status: StreamConnectionStatus;
  lastUpdatedAt: Date | null;
}

export function useJunctionStream({
  junctionId,
  initialSnapshot = null,
  onSnapshot,
}: UseJunctionStreamOptions) {
  const [streamState, setStreamState] = useState<StreamState>({
    forJunctionId: null,
    snapshot: null,
    status: "OFFLINE",
    lastUpdatedAt: null,
  });
  const [reconnectNonce, setReconnectNonce] = useState(0);

  const onSnapshotRef = useRef(onSnapshot);
  useEffect(() => {
    onSnapshotRef.current = onSnapshot;
  }, [onSnapshot]);

  useEffect(() => {
    if (!junctionId) {
      return;
    }

    let errorCount = 0;
    let active = true;

    const source = new EventSource(
      `/api/junctions/${encodeURIComponent(junctionId)}/stream`
    );

    const handleStateUpdate = (event: MessageEvent<string>) => {
      if (!active) return;
      try {
        const parsed = JSON.parse(event.data) as JunctionDTO;
        errorCount = 0;
        setStreamState({
          forJunctionId: junctionId,
          snapshot: parsed,
          status: "LIVE",
          lastUpdatedAt: new Date(),
        });
        onSnapshotRef.current?.(parsed);
      } catch {
        // Ignore malformed SSE frame
      }
    };

    source.addEventListener("state_update", handleStateUpdate);

    source.onerror = () => {
      if (!active) return;
      errorCount += 1;
      setStreamState((prev) => ({
        ...prev,
        forJunctionId: junctionId,
        status: errorCount >= 3 ? "OFFLINE" : "RECONNECTING",
      }));
    };

    return () => {
      active = false;
      source.removeEventListener("state_update", handleStateUpdate);
      source.close();
    };
  }, [junctionId, reconnectNonce]);

  const applyImmediateSnapshot = useCallback((updated: JunctionDTO) => {
    setStreamState((prev) => {
      const keepPrev =
        prev.snapshot &&
        prev.snapshot.id === updated.id &&
        prev.snapshot.version > updated.version;
      return {
        forJunctionId: updated.id,
        snapshot: keepPrev ? prev.snapshot : updated,
        status: prev.forJunctionId === updated.id ? prev.status : "LIVE",
        lastUpdatedAt: new Date(),
      };
    });
    onSnapshotRef.current?.(updated);
  }, []);

  const reconnect = useCallback(() => {
    setStreamState((prev) => ({ ...prev, status: "CONNECTING" }));
    setReconnectNonce((n) => n + 1);
  }, []);

  // Derive latest snapshot without calling setState synchronously inside an effect
  const streamSnapshot =
    streamState.forJunctionId === junctionId ? streamState.snapshot : null;
  const fallbackSnapshot =
    initialSnapshot && initialSnapshot.id === junctionId
      ? initialSnapshot
      : null;

  let junction: JunctionDTO | null = null;
  if (streamSnapshot && fallbackSnapshot) {
    junction =
      streamSnapshot.version >= fallbackSnapshot.version
        ? streamSnapshot
        : fallbackSnapshot;
  } else {
    junction = streamSnapshot ?? fallbackSnapshot;
  }

  const connectionStatus: StreamConnectionStatus = !junctionId
    ? "OFFLINE"
    : streamState.forJunctionId === junctionId
      ? streamState.status
      : "CONNECTING";

  return {
    junction,
    connectionStatus,
    lastUpdatedAt:
      streamState.forJunctionId === junctionId
        ? streamState.lastUpdatedAt
        : null,
    applyImmediateSnapshot,
    reconnect,
  };
}
