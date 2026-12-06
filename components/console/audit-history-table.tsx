"use client";

import { format } from "date-fns";
import { FilterXIcon, HistoryIcon, RefreshCwIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { AuditHistoryFilters, AuditLogDTO } from "@/lib/frontend-types";
import { cn } from "@/lib/utils";
import { ModeBadge, SignalDot } from "./signal-badge";

interface AuditHistoryTableProps {
  logs: AuditLogDTO[];
  filters: AuditHistoryFilters;
  loading: boolean;
  error: string | null;
  onUpdateFilter: <K extends keyof AuditHistoryFilters>(
    key: K,
    value: AuditHistoryFilters[K]
  ) => void;
  onResetFilters: () => void;
  onRefresh: () => void;
}

const EVENT_TYPE_OPTIONS = [
  "ALL",
  "PHASE_TRANSITION",
  "TELEMETRY_INGESTED",
  "TELEMETRY_STALE_IGNORED",
  "EMERGENCY_PREEMPT",
  "MANUAL_OVERRIDE",
  "MANUAL_OVERRIDE_EXPIRED",
  "RETURN_TO_AUTOMATIC",
  "CONTROLLER_ACK",
  "LATE_CONTROLLER_ACK",
  "CONTROLLER_SIMULATOR_UPDATED",
  "FAIL_SAFE_TRIGGERED",
  "DEGRADED_RESET",
  "CRASH_RECOVERY_FAIL_SAFE",
  "JUNCTION_CREATED",
];

function eventBadgeStyle(eventType: string): string {
  if (eventType.includes("FAIL_SAFE") || eventType.includes("CRASH")) {
    return "border-rose-300 bg-rose-50 text-rose-800";
  }
  if (eventType.includes("EMERGENCY")) {
    return "border-rose-300 bg-rose-600 text-white";
  }
  if (eventType === "PHASE_TRANSITION") {
    return "border-indigo-200 bg-indigo-50 text-indigo-800";
  }
  if (eventType.includes("MANUAL")) {
    return "border-blue-200 bg-blue-50 text-blue-800";
  }
  if (eventType.includes("ACK") || eventType.includes("RESET")) {
    return "border-emerald-200 bg-emerald-50 text-emerald-800";
  }
  return "border-neutral-200 bg-neutral-100 text-neutral-700";
}

export function AuditHistoryTable({
  logs,
  filters,
  loading,
  error,
  onUpdateFilter,
  onResetFilters,
  onRefresh,
}: AuditHistoryTableProps) {
  const hasActiveFilter =
    filters.eventType !== "ALL" ||
    filters.direction !== "ALL" ||
    filters.mode !== "ALL";

  return (
    <Card className="border-neutral-200 bg-white shadow-xs">
      <CardHeader className="border-b border-neutral-100 pb-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <HistoryIcon className="size-4 text-neutral-700" />
              Immutable Audit & Event History
              <Badge variant="secondary" className="font-mono text-[11px]">
                {logs.length} rows
              </Badge>
            </CardTitle>
            <CardDescription className="text-xs">
              Server-filtered PostgreSQL audit trail — auto-refreshes whenever
              junction state increments.
            </CardDescription>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={filters.eventType}
              onValueChange={(v) => {
                if (v) onUpdateFilter("eventType", v);
              }}
            >
              <SelectTrigger size="sm" className="w-[190px] bg-white font-mono text-xs">
                <SelectValue placeholder="Event type" />
              </SelectTrigger>
              <SelectContent>
                {EVENT_TYPE_OPTIONS.map((opt) => (
                  <SelectItem key={opt} value={opt} className="font-mono text-xs">
                    {opt === "ALL" ? "All Event Types" : opt}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={filters.direction}
              onValueChange={(v) => {
                if (v) onUpdateFilter("direction", v);
              }}
            >
              <SelectTrigger size="sm" className="w-[140px] bg-white font-mono text-xs">
                <SelectValue placeholder="Direction" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL" className="font-mono text-xs">
                  All Directions
                </SelectItem>
                <SelectItem value="NORTH_SOUTH" className="font-mono text-xs">
                  NORTH_SOUTH
                </SelectItem>
                <SelectItem value="EAST_WEST" className="font-mono text-xs">
                  EAST_WEST
                </SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={filters.mode}
              onValueChange={(v) => {
                if (v) onUpdateFilter("mode", v);
              }}
            >
              <SelectTrigger size="sm" className="w-[130px] bg-white font-mono text-xs">
                <SelectValue placeholder="Mode" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL" className="font-mono text-xs">
                  All Modes
                </SelectItem>
                <SelectItem value="AUTOMATIC" className="font-mono text-xs">
                  AUTOMATIC
                </SelectItem>
                <SelectItem value="MANUAL" className="font-mono text-xs">
                  MANUAL
                </SelectItem>
                <SelectItem value="EMERGENCY" className="font-mono text-xs">
                  EMERGENCY
                </SelectItem>
                <SelectItem value="DEGRADED" className="font-mono text-xs">
                  DEGRADED
                </SelectItem>
              </SelectContent>
            </Select>

            {hasActiveFilter && (
              <Button size="sm" variant="ghost" onClick={onResetFilters}>
                <FilterXIcon className="size-3.5" />
                Reset
              </Button>
            )}

            <Button
              size="sm"
              variant="outline"
              onClick={onRefresh}
              disabled={loading}
            >
              <RefreshCwIcon
                className={cn("size-3.5", loading && "animate-spin")}
              />
              Refresh
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="p-0">
        {error && (
          <div className="border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-800">
            {error}
          </div>
        )}

        <div className="max-h-[420px] overflow-auto">
          <Table>
            <TableHeader className="sticky top-0 z-10 bg-neutral-50">
              <TableRow>
                <TableHead className="w-[115px] font-mono text-[11px]">
                  TIME
                </TableHead>
                <TableHead className="w-[205px] font-mono text-[11px]">
                  EVENT TYPE
                </TableHead>
                <TableHead className="w-[105px] font-mono text-[11px]">
                  MODE
                </TableHead>
                <TableHead className="w-[115px] font-mono text-[11px]">
                  DIRECTION
                </TableHead>
                <TableHead className="w-[155px] font-mono text-[11px]">
                  DESIRED → ACTUAL
                </TableHead>
                <TableHead className="font-mono text-[11px]">REASON</TableHead>
              </TableRow>
            </TableHeader>

            <TableBody>
              {loading && logs.length === 0 ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <TableRow key={i}>
                    <TableCell colSpan={6}>
                      <Skeleton className="h-5 w-full" />
                    </TableCell>
                  </TableRow>
                ))
              ) : logs.length === 0 ? (
                <TableRow>
                  <TableCell
                    colSpan={6}
                    className="py-10 text-center text-xs text-neutral-500"
                  >
                    No audit log entries match the selected filters.
                  </TableCell>
                </TableRow>
              ) : (
                logs.map((log) => (
                  <TableRow key={log.id} className="text-xs">
                    <TableCell className="font-mono text-[11px] tabular-nums text-neutral-500">
                      {format(new Date(log.createdAt), "HH:mm:ss.SSS")}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant="outline"
                        className={cn(
                          "font-mono text-[10px] font-semibold",
                          eventBadgeStyle(log.eventType)
                        )}
                      >
                        {log.eventType}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <ModeBadge mode={log.mode} />
                    </TableCell>
                    <TableCell className="font-mono text-[11px] text-neutral-600">
                      {log.direction ?? "—"}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2 font-mono text-[10px]">
                        <span
                          className="inline-flex items-center gap-1"
                          title={`Desired NS:${log.desiredState?.ns} EW:${log.desiredState?.ew}`}
                        >
                          <SignalDot
                            color={log.desiredState?.ns ?? "RED"}
                            size="sm"
                          />
                          <SignalDot
                            color={log.desiredState?.ew ?? "RED"}
                            size="sm"
                          />
                        </span>
                        <span className="text-neutral-400">→</span>
                        <span
                          className="inline-flex items-center gap-1"
                          title={`Actual NS:${log.actualState?.ns} EW:${log.actualState?.ew}`}
                        >
                          <SignalDot
                            color={log.actualState?.ns ?? "RED"}
                            size="sm"
                          />
                          <SignalDot
                            color={log.actualState?.ew ?? "RED"}
                            size="sm"
                          />
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="max-w-[440px] whitespace-normal text-neutral-700">
                      {log.reason}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}
