"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiError, fetchAuditHistory } from "@/lib/api-client";
import type { AuditHistoryFilters, AuditLogDTO } from "@/lib/frontend-types";

const DEFAULT_FILTERS: AuditHistoryFilters = {
  eventType: "ALL",
  direction: "ALL",
  mode: "ALL",
  limit: 100,
};

export function useAuditHistory(
  junctionId: string | null,
  junctionVersion: number | null
) {
  const [filters, setFilters] = useState<AuditHistoryFilters>(DEFAULT_FILTERS);
  const [logs, setLogs] = useState<AuditLogDTO[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const loadHistory = useCallback(async () => {
    if (!junctionId) {
      setLogs([]);
      return;
    }

    setLoading(true);
    try {
      const res = await fetchAuditHistory(junctionId, filters);
      setLogs(res.logs);
      setError(null);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Failed to load audit history"
      );
    } finally {
      setLoading(false);
    }
  }, [junctionId, filters]);

  // Coalesce rapid version increments (e.g. burst stress test) into one refresh
  useEffect(() => {
    const timer = setTimeout(() => {
      void loadHistory();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadHistory, junctionVersion]);

  const updateFilter = useCallback(
    <K extends keyof AuditHistoryFilters>(
      key: K,
      value: AuditHistoryFilters[K]
    ) => {
      setFilters((prev) => ({ ...prev, [key]: value }));
    },
    []
  );

  const resetFilters = useCallback(() => {
    setFilters(DEFAULT_FILTERS);
  }, []);

  return {
    filters,
    updateFilter,
    resetFilters,
    logs,
    loading,
    error,
    refreshHistory: loadHistory,
  };
}
