"use client";

import { useEffect, useState } from "react";

const EPOCH = new Date(0);

/**
 * Provides a live 1-second clock strictly on the client so Next.js 16
 * Cache Components prerendering never evaluates `new Date()` during SSR.
 */
export function useNowTick(intervalMs = 1000): Date {
  const [now, setNow] = useState<Date>(EPOCH);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) setNow(new Date());
    });
    const id = setInterval(() => {
      setNow(new Date());
    }, intervalMs);

    return () => {
      active = false;
      clearInterval(id);
    };
  }, [intervalMs]);

  return now;
}
