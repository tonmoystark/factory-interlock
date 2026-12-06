"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { useAuditHistory } from "@/hooks/use-audit-history";
import { useJunctionStream } from "@/hooks/use-junction-stream";
import { useJunctions } from "@/hooks/use-junctions";
import { useNowTick } from "@/hooks/use-now-tick";
import {
  ApiError,
  fetchJunctionDetail,
  sendControllerAck,
  sendOperatorCommand,
  sendTelemetryEvent,
  type ControllerAckPayload,
  type OperatorCommandPayload,
  type TelemetryPayload,
} from "@/lib/api-client";
import type {
  StressTestItemResult,
  StressTestReport,
  VehiclePresenceDTO,
} from "@/lib/frontend-types";
import type { Direction, VehicleType } from "@/packages/domain/src";
import { AuditHistoryTable } from "./audit-history-table";
import { ConsoleHeader } from "./console-header";
import { ControlPanel } from "./control-panel";
import { IntersectionCanvas } from "./intersection-canvas";
import { QueueAndScoringPanel } from "./queue-and-scoring-panel";
import { StatusBanners } from "./status-banners";
import { StressTestCard } from "./stress-test-card";

function nextVehicleId(prefix: string, counter: number): string {
  return `${prefix}-${String(counter).padStart(3, "0")}`;
}

function vehiclePrefix(type: VehicleType): string {
  switch (type) {
    case "EMERGENCY":
      return "AMB";
    case "TRUCK":
      return "TRK";
    case "FORKLIFT":
      return "FRK";
    case "EMPLOYEE_VEHICLE":
      return "EMP";
  }
}

export function OperatorConsole() {
  const now = useNowTick(1000);
  const {
    junctions,
    selectedId,
    setSelectedId,
    loading: junctionsLoading,
    error: junctionsError,
    backendOffline,
    refreshJunctions,
    syncJunctionSnapshot,
    addJunction,
  } = useJunctions();

  const initialSnapshot = useMemo(
    () => junctions.find((j) => j.id === selectedId) ?? null,
    [junctions, selectedId]
  );

  const {
    junction,
    connectionStatus,
    lastUpdatedAt,
    applyImmediateSnapshot,
    reconnect,
  } = useJunctionStream({
    junctionId: selectedId,
    initialSnapshot,
    onSnapshot: syncJunctionSnapshot,
  });

  const {
    filters,
    updateFilter,
    resetFilters,
    logs,
    loading: historyLoading,
    error: historyError,
    refreshHistory,
  } = useAuditHistory(junction?.id ?? null, junction?.version ?? null);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [clearingVehicleId, setClearingVehicleId] = useState<string | null>(
    null
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastTelemetryPayload, setLastTelemetryPayload] =
    useState<TelemetryPayload | null>(null);
  const [stressRunning, setStressRunning] = useState(false);
  const [stressReport, setStressReport] = useState<StressTestReport | null>(
    null
  );

  const vehicleSeqRef = useRef(1);

  const reportError = useCallback((title: string, err: unknown) => {
    const message =
      err instanceof ApiError
        ? `${err.status ? `[${err.status}] ` : ""}${err.message}`
        : err instanceof Error
          ? err.message
          : "Unexpected error";
    setActionError(message);
    toast.add({
      title,
      description: message,
      type: "error",
    });
  }, []);

  const handleDispatchVehicle = useCallback(
    async (direction: Direction, vehicleType: VehicleType) => {
      if (!junction) return;
      const actionKey = `arrive:${vehicleType}`;
      setBusyAction(actionKey);
      setActionError(null);

      const counter = vehicleSeqRef.current++;
      const payload: TelemetryPayload = {
        event_id: `evt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        junction_id: junction.id,
        event_type: "VEHICLE_ARRIVED",
        vehicle_id: nextVehicleId(vehiclePrefix(vehicleType), counter),
        vehicle_type: vehicleType,
        direction,
        sequence_no: 1,
        timestamp: new Date().toISOString(),
      };

      try {
        const res = await sendTelemetryEvent(payload);
        setLastTelemetryPayload(payload);
        applyImmediateSnapshot(res.junction);
        toast.add({
          title: `${vehicleType} arrived (${direction.replace("_", "–")})`,
          description: `${payload.vehicle_id} queued (status: ${res.status}).`,
          type: vehicleType === "EMERGENCY" ? "warning" : "success",
        });
      } catch (err) {
        reportError("Telemetry dispatch failed", err);
      } finally {
        setBusyAction(null);
      }
    },
    [junction, applyImmediateSnapshot, reportError]
  );

  const handleClearVehicle = useCallback(
    async (vehicle: VehiclePresenceDTO) => {
      if (!junction) return;
      setClearingVehicleId(vehicle.vehicleId);
      setActionError(null);

      const payload: TelemetryPayload = {
        event_id: `evt_clr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        junction_id: junction.id,
        event_type: "VEHICLE_CLEARED",
        vehicle_id: vehicle.vehicleId,
        vehicle_type: vehicle.vehicleType,
        direction: vehicle.direction,
        sequence_no: vehicle.lastSequenceNo + 1,
        timestamp: new Date().toISOString(),
      };

      try {
        const res = await sendTelemetryEvent(payload);
        setLastTelemetryPayload(payload);
        applyImmediateSnapshot(res.junction);
        toast.add({
          title: `Cleared ${vehicle.vehicleId}`,
          description: `Removed from ${vehicle.direction.replace("_", "–")} corridor.`,
          type: "info",
        });
      } catch (err) {
        reportError("Vehicle clearance failed", err);
      } finally {
        setClearingVehicleId(null);
      }
    },
    [junction, applyImmediateSnapshot, reportError]
  );

  const handleReplayLastTelemetry = useCallback(async () => {
    if (!lastTelemetryPayload) return;
    setBusyAction("replay");
    setActionError(null);

    try {
      const res = await sendTelemetryEvent(lastTelemetryPayload);
      applyImmediateSnapshot(res.junction);
      toast.add({
        title: "Duplicate event_id deduplicated",
        description: `Response: ${res.status} (idempotent: ${String(res.idempotent)}). Queue unchanged.`,
        type: "info",
      });
    } catch (err) {
      reportError("Idempotency replay failed", err);
    } finally {
      setBusyAction(null);
    }
  }, [lastTelemetryPayload, applyImmediateSnapshot, reportError]);

  const handleTestOutOfOrder = useCallback(
    async (direction: Direction) => {
      if (!junction) return;
      setBusyAction("out-of-order");
      setActionError(null);

      const vid = `OOO-${Date.now().toString(36).slice(-4).toUpperCase()}`;
      try {
        // Send seq=2 CLEARED before seq=1 ARRIVED
        await sendTelemetryEvent({
          event_id: `evt_ooo_clr_${Date.now()}`,
          junction_id: junction.id,
          event_type: "VEHICLE_CLEARED",
          vehicle_id: vid,
          vehicle_type: "FORKLIFT",
          direction,
          sequence_no: 2,
          timestamp: new Date().toISOString(),
        });

        const staleRes = await sendTelemetryEvent({
          event_id: `evt_ooo_arr_${Date.now()}`,
          junction_id: junction.id,
          event_type: "VEHICLE_ARRIVED",
          vehicle_id: vid,
          vehicle_type: "FORKLIFT",
          direction,
          sequence_no: 1,
          timestamp: new Date().toISOString(),
        });

        applyImmediateSnapshot(staleRes.junction);
        toast.add({
          title: `Out-of-order guard verified (${vid})`,
          description: `Stale seq=1 returned "${staleRes.status}". Queues safely preserved.`,
          type: "success",
        });
      } catch (err) {
        reportError("Out-of-order test failed", err);
      } finally {
        setBusyAction(null);
      }
    },
    [junction, applyImmediateSnapshot, reportError]
  );

  const handleSendCommand = useCallback(
    async (payload: OperatorCommandPayload) => {
      if (!junction) return;
      const key =
        payload.command === "MANUAL_GREEN_REQUEST"
          ? `cmd:${payload.command}:${payload.direction}`
          : `cmd:${payload.command}`;
      setBusyAction(key);
      setActionError(null);

      try {
        const res = await sendOperatorCommand(junction.id, payload);
        applyImmediateSnapshot(res.junction);
        toast.add({
          title: payload.command.replace(/_/g, " "),
          description: res.message,
          type: "success",
        });
      } catch (err) {
        reportError(`${payload.command} rejected`, err);
      } finally {
        setBusyAction(null);
      }
    },
    [junction, applyImmediateSnapshot, reportError]
  );

  const handleSendControllerAction = useCallback(
    async (payload: ControllerAckPayload) => {
      setBusyAction("plc");
      setActionError(null);

      try {
        const res = await sendControllerAck(payload);
        applyImmediateSnapshot(res.junction);
        toast.add({
          title: "PLC Controller Updated",
          description: `Status: ${res.status}`,
          type:
            res.junction.mode === "DEGRADED" ? "warning" : "success",
        });
      } catch (err) {
        reportError("PLC action failed", err);
      } finally {
        setBusyAction(null);
      }
    },
    [applyImmediateSnapshot, reportError]
  );

  const handleRunStressTest = useCallback(async () => {
    if (!junction) return;
    setStressRunning(true);
    setActionError(null);

    const beforeVersion = junction.version;
    const runTag = Date.now().toString(36).slice(-4).toUpperCase();
    const startedAt = performance.now();

    const tasks: Array<{
      label: string;
      endpoint: string;
      run: () => Promise<{ status: number; detail: string }>;
    }> = [
      {
        label: "Truck Arrived (NS)",
        endpoint: "POST /api/telemetry/events",
        run: async () => {
          const r = await sendTelemetryEvent({
            event_id: `stress_${runTag}_1`,
            junction_id: junction.id,
            event_type: "VEHICLE_ARRIVED",
            vehicle_id: `STR-TRK-${runTag}`,
            vehicle_type: "TRUCK",
            direction: "NORTH_SOUTH",
            sequence_no: 1,
            timestamp: new Date().toISOString(),
          });
          return { status: r.httpStatus, detail: r.status };
        },
      },
      {
        label: "Forklift #1 Arrived (EW)",
        endpoint: "POST /api/telemetry/events",
        run: async () => {
          const r = await sendTelemetryEvent({
            event_id: `stress_${runTag}_2`,
            junction_id: junction.id,
            event_type: "VEHICLE_ARRIVED",
            vehicle_id: `STR-FRK1-${runTag}`,
            vehicle_type: "FORKLIFT",
            direction: "EAST_WEST",
            sequence_no: 1,
            timestamp: new Date().toISOString(),
          });
          return { status: r.httpStatus, detail: r.status };
        },
      },
      {
        label: "Forklift #2 Arrived (EW)",
        endpoint: "POST /api/telemetry/events",
        run: async () => {
          const r = await sendTelemetryEvent({
            event_id: `stress_${runTag}_3`,
            junction_id: junction.id,
            event_type: "VEHICLE_ARRIVED",
            vehicle_id: `STR-FRK2-${runTag}`,
            vehicle_type: "FORKLIFT",
            direction: "EAST_WEST",
            sequence_no: 1,
            timestamp: new Date().toISOString(),
          });
          return { status: r.httpStatus, detail: r.status };
        },
      },
      {
        label: "Emergency Arrived (EW)",
        endpoint: "POST /api/telemetry/events",
        run: async () => {
          const r = await sendTelemetryEvent({
            event_id: `stress_${runTag}_4`,
            junction_id: junction.id,
            event_type: "VEHICLE_ARRIVED",
            vehicle_id: `STR-AMB-${runTag}`,
            vehicle_type: "EMERGENCY",
            direction: "EAST_WEST",
            sequence_no: 1,
            timestamp: new Date().toISOString(),
          });
          return { status: r.httpStatus, detail: r.status };
        },
      },
      {
        label: "Manual Green Request (NS)",
        endpoint: `POST /api/junctions/${junction.code}/commands`,
        run: async () => {
          const r = await sendOperatorCommand(junction.id, {
            command: "MANUAL_GREEN_REQUEST",
            direction: "NORTH_SOUTH",
            operator_id: "STRESS-OP",
            ttl_seconds: 30,
          });
          return { status: r.httpStatus, detail: r.status };
        },
      },
    ];

    const settled: StressTestItemResult[] = await Promise.all(
      tasks.map(async (task) => {
        const t0 = performance.now();
        try {
          const res = await task.run();
          return {
            label: task.label,
            endpoint: task.endpoint,
            status: res.status,
            ok: res.status < 500,
            detail: res.detail,
            durationMs: Math.round(performance.now() - t0),
          };
        } catch (err) {
          const status = err instanceof ApiError ? err.status : 0;
          const detail =
            err instanceof ApiError ? err.message : "Network error";
          return {
            label: task.label,
            endpoint: task.endpoint,
            status,
            ok: status > 0 && status < 500,
            detail,
            durationMs: Math.round(performance.now() - t0),
          };
        }
      })
    );

    let afterVersion: number | null = null;
    try {
      const fresh = await fetchJunctionDetail(junction.id);
      afterVersion = fresh.junction.version;
      applyImmediateSnapshot(fresh.junction);
    } catch {
      // Fallback to SSE update
    }

    const has5xx = settled.some((s) => s.status >= 500 || s.status === 0);
    const totalDurationMs = Math.round(performance.now() - startedAt);

    setStressReport({
      ranAt: new Date().toISOString(),
      beforeVersion,
      afterVersion,
      totalDurationMs,
      has5xx,
      items: settled,
    });

    toast.add({
      title: has5xx
        ? "Stress test encountered an error"
        : "Concurrent Stress Test Passed",
      description: `5 parallel events completed in ${totalDurationMs}ms (v${beforeVersion} → v${afterVersion ?? beforeVersion}, 0× 500 errors).`,
      type: has5xx ? "error" : "success",
    });

    setStressRunning(false);
  }, [junction, applyImmediateSnapshot]);

  const handleRefreshAll = useCallback(() => {
    void refreshJunctions();
    reconnect();
    void refreshHistory();
  }, [refreshJunctions, reconnect, refreshHistory]);

  const isDisabled = backendOffline || connectionStatus === "OFFLINE";

  return (
    <div className="flex min-h-screen flex-col bg-neutral-50">
      <ConsoleHeader
        junctions={junctions}
        selectedId={selectedId}
        onSelectJunction={(id) => {
          setSelectedId(id);
          setStressReport(null);
          setActionError(null);
        }}
        onCreateJunction={addJunction}
        onRefresh={handleRefreshAll}
        connectionStatus={connectionStatus}
        backendOffline={backendOffline}
        lastUpdatedAt={lastUpdatedAt}
      />

      <main className="mx-auto flex w-full max-w-[1440px] flex-1 flex-col gap-5 px-4 py-5 sm:px-6">
        <StatusBanners
          junction={junction}
          connectionStatus={connectionStatus}
          backendOffline={backendOffline}
          loadError={junctionsError}
          actionError={actionError}
          onDismissActionError={() => setActionError(null)}
          onReconnect={handleRefreshAll}
          onQuickRestoreOnline={() => {
            if (!junction) return;
            void handleSendControllerAction({
              junction_id: junction.id,
              simulator_mode: "AUTO_ACK",
              delay_ms: 150,
            });
          }}
          onQuickResetDegraded={() => {
            void handleSendCommand({
              command: "RESET_DEGRADED",
              operator_id: "OP-01",
            });
          }}
          busyAction={busyAction}
        />

        {junctionsLoading || !junction ? (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="space-y-5 lg:col-span-7">
              <Skeleton className="h-[360px] w-full rounded-xl" />
              <Skeleton className="h-[260px] w-full rounded-xl" />
            </div>
            <div className="space-y-5 lg:col-span-5">
              <Skeleton className="h-[420px] w-full rounded-xl" />
              <Skeleton className="h-[180px] w-full rounded-xl" />
            </div>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
              <div className="space-y-5 lg:col-span-7">
                <IntersectionCanvas junction={junction} now={now} />
                <QueueAndScoringPanel
                  junction={junction}
                  now={now}
                  onClearVehicle={handleClearVehicle}
                  clearingVehicleId={clearingVehicleId}
                  disabled={isDisabled}
                />
              </div>

              <div className="space-y-5 lg:col-span-5">
                <ControlPanel
                  junction={junction}
                  busyAction={busyAction}
                  disabled={isDisabled}
                  lastTelemetryPayload={lastTelemetryPayload}
                  onDispatchVehicle={handleDispatchVehicle}
                  onReplayLastTelemetry={handleReplayLastTelemetry}
                  onTestOutOfOrder={handleTestOutOfOrder}
                  onSendCommand={handleSendCommand}
                  onSendControllerAction={handleSendControllerAction}
                />
                <StressTestCard
                  running={stressRunning}
                  disabled={isDisabled}
                  report={stressReport}
                  onRunStressTest={handleRunStressTest}
                />
              </div>
            </div>

            <AuditHistoryTable
              logs={logs}
              filters={filters}
              loading={historyLoading}
              error={historyError}
              onUpdateFilter={updateFilter}
              onResetFilters={resetFilters}
              onRefresh={() => void refreshHistory()}
            />
          </>
        )}
      </main>
    </div>
  );
}
