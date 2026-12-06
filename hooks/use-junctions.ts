"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiError, createJunction, fetchJunctions } from "@/lib/api-client";
import type { JunctionDTO } from "@/lib/frontend-types";

export function useJunctions() {
  const [junctions, setJunctions] = useState<JunctionDTO[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [backendOffline, setBackendOffline] = useState<boolean>(false);

  const applyList = useCallback((list: JunctionDTO[]) => {
    setJunctions(list);
    setError(null);
    setBackendOffline(false);
    setSelectedId((prev) => {
      if (prev && list.some((j) => j.id === prev)) return prev;
      return list[0]?.id ?? null;
    });
  }, []);

  const refreshJunctions = useCallback(async () => {
    try {
      const list = await fetchJunctions();
      applyList(list);
    } catch (err) {
      const message =
        err instanceof ApiError
          ? err.message
          : "Unable to load junctions from backend";
      setError(message);
      setBackendOffline(err instanceof ApiError && err.status === 0);
    } finally {
      setLoading(false);
    }
  }, [applyList]);

  useEffect(() => {
    let active = true;
    fetchJunctions()
      .then((list) => {
        if (!active) return;
        applyList(list);
      })
      .catch((err: unknown) => {
        if (!active) return;
        const message =
          err instanceof ApiError
            ? err.message
            : "Unable to load junctions from backend";
        setError(message);
        setBackendOffline(err instanceof ApiError && err.status === 0);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [applyList]);

  const syncJunctionSnapshot = useCallback((updated: JunctionDTO) => {
    setJunctions((prev) => {
      const exists = prev.some((j) => j.id === updated.id);
      if (!exists) return [...prev, updated];
      return prev.map((j) => (j.id === updated.id ? updated : j));
    });
  }, []);

  const addJunction = useCallback(
    async (input: { code: string; name: string }): Promise<JunctionDTO> => {
      const created = await createJunction(input);
      setJunctions((prev) => [...prev, created]);
      setSelectedId(created.id);
      setBackendOffline(false);
      setError(null);
      return created;
    },
    []
  );

  return {
    junctions,
    selectedId,
    setSelectedId,
    loading,
    error,
    backendOffline,
    refreshJunctions,
    syncJunctionSnapshot,
    addJunction,
  };
}
