"use client";

import { RefreshCwIcon, ShieldCheckIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { StreamConnectionStatus } from "@/hooks/use-junction-stream";
import type { JunctionDTO } from "@/lib/frontend-types";
import { CreateJunctionDialog } from "./create-junction-dialog";
import { ConnectionBadge, ModeBadge } from "./signal-badge";

interface ConsoleHeaderProps {
  junctions: JunctionDTO[];
  selectedId: string | null;
  onSelectJunction: (id: string) => void;
  onCreateJunction: (input: {
    code: string;
    name: string;
  }) => Promise<JunctionDTO>;
  onRefresh: () => void;
  connectionStatus: StreamConnectionStatus;
  backendOffline: boolean;
  lastUpdatedAt: Date | null;
}

export function ConsoleHeader({
  junctions,
  selectedId,
  onSelectJunction,
  onCreateJunction,
  onRefresh,
  connectionStatus,
  backendOffline,
  lastUpdatedAt,
}: ConsoleHeaderProps) {
  const selected = junctions.find((j) => j.id === selectedId) ?? null;

  return (
    <header className="sticky top-0 z-30 border-b border-neutral-200 bg-white/95 backdrop-blur">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-3">
          <div className="flex size-9 items-center justify-center rounded-lg border border-neutral-200 bg-neutral-900 text-white">
            <ShieldCheckIcon className="size-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-semibold tracking-tight text-neutral-950 sm:text-base">
                Factory Bay Interlock Console
              </h1>
              <ConnectionBadge status={connectionStatus} />
            </div>
            <p className="font-mono text-[11px] text-neutral-500">
              {selected
                ? `${selected.code} · v${selected.version} · ${
                    lastUpdatedAt
                      ? `Updated ${lastUpdatedAt.toLocaleTimeString()}`
                      : "Waiting for telemetry"
                  }`
                : "Corridor Right-of-Way & PLC Safety Supervisor"}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={selectedId ?? ""}
            onValueChange={(value) => {
              if (value) onSelectJunction(value);
            }}
            disabled={junctions.length === 0}
          >
            <SelectTrigger className="w-[240px] bg-white">
              <SelectValue placeholder="Select junction...">
                {selected ? (
                  <span className="flex items-center gap-2 truncate">
                    <span className="font-mono text-xs font-semibold">
                      {selected.code}
                    </span>
                    <span className="truncate text-xs text-neutral-500">
                      {selected.name}
                    </span>
                  </span>
                ) : (
                  "Select junction..."
                )}
              </SelectValue>
            </SelectTrigger>
            <SelectContent align="end">
              {junctions.map((j) => (
                <SelectItem key={j.id} value={j.id}>
                  <div className="flex w-full items-center justify-between gap-3">
                    <div className="flex flex-col">
                      <span className="font-mono text-xs font-semibold">
                        {j.code}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {j.name}
                      </span>
                    </div>
                    <ModeBadge mode={j.mode} />
                  </div>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <CreateJunctionDialog
            onCreate={onCreateJunction}
            disabled={backendOffline}
          />

          <Button
            size="sm"
            variant="ghost"
            onClick={onRefresh}
            title="Refresh junction list and reconnect stream"
          >
            <RefreshCwIcon className="size-4" />
            <span className="sr-only sm:not-sr-only">Sync</span>
          </Button>
        </div>
      </div>
    </header>
  );
}
