"use client";

import {
  AlertTriangleIcon,
  ArrowLeftRightIcon,
  ArrowUpDownIcon,
  ClockIcon,
  CpuIcon,
  SirenIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import type { JunctionDTO, VehiclePresenceDTO } from "@/lib/frontend-types";
import { cn } from "@/lib/utils";
import { isClearancePhase, type SignalColor } from "@/packages/domain/src";
import { ControllerBadge, ModeBadge } from "./signal-badge";

interface IntersectionCanvasProps {
  junction: JunctionDTO;
  now: Date;
}

function TrafficHousing({
  title,
  active,
  diverged = false,
}: {
  title: string;
  active: SignalColor;
  diverged?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center gap-1.5 rounded-lg border px-2.5 py-2",
        diverged
          ? "border-amber-400 bg-amber-50/80"
          : "border-neutral-200 bg-white"
      )}
    >
      <span className="font-mono text-[10px] font-semibold tracking-wider text-neutral-500 uppercase">
        {title}
      </span>
      <div className="flex items-center gap-1.5 rounded-md bg-neutral-900 px-2 py-1.5">
        <span
          className={cn(
            "size-3.5 rounded-full transition-opacity",
            active === "RED"
              ? "bg-rose-500 opacity-100 ring-2 ring-rose-400/50"
              : "bg-rose-950 opacity-35"
          )}
          title="RED"
        />
        <span
          className={cn(
            "size-3.5 rounded-full transition-opacity",
            active === "YELLOW"
              ? "bg-amber-400 opacity-100 ring-2 ring-amber-300/60"
              : "bg-amber-950 opacity-35"
          )}
          title="YELLOW"
        />
        <span
          className={cn(
            "size-3.5 rounded-full transition-opacity",
            active === "GREEN"
              ? "bg-emerald-400 opacity-100 ring-2 ring-emerald-300/60"
              : "bg-emerald-950 opacity-35"
          )}
          title="GREEN"
        />
      </div>
      <span
        className={cn(
          "font-mono text-[11px] font-semibold",
          active === "GREEN"
            ? "text-emerald-700"
            : active === "YELLOW"
              ? "text-amber-700"
              : "text-rose-700"
        )}
      >
        {active}
      </span>
    </div>
  );
}

function VehicleTokenStrip({ vehicles }: { vehicles: VehiclePresenceDTO[] }) {
  if (vehicles.length === 0) {
    return (
      <span className="font-mono text-[11px] text-neutral-400">
        Corridor clear
      </span>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-center gap-1">
      {vehicles.slice(0, 6).map((v) => {
        const short =
          v.vehicleType === "EMERGENCY"
            ? "EMG"
            : v.vehicleType === "TRUCK"
              ? "TRK"
              : v.vehicleType === "FORKLIFT"
                ? "FRK"
                : "EMP";
        const cls =
          v.vehicleType === "EMERGENCY"
            ? "border-rose-300 bg-rose-600 text-white"
            : v.vehicleType === "TRUCK"
              ? "border-slate-300 bg-slate-800 text-white"
              : v.vehicleType === "FORKLIFT"
                ? "border-amber-300 bg-amber-100 text-amber-950"
                : "border-neutral-300 bg-white text-neutral-800";

        return (
          <span
            key={v.id}
            className={cn(
              "inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold",
              cls
            )}
            title={`${v.vehicleId} (${v.vehicleType})`}
          >
            {short}
          </span>
        );
      })}
      {vehicles.length > 6 && (
        <span className="font-mono text-[10px] text-neutral-500">
          +{vehicles.length - 6}
        </span>
      )}
    </div>
  );
}

export function IntersectionCanvas({ junction, now }: IntersectionCanvasProps) {
  const nsDiverged = junction.desiredNsSignal !== junction.actualNsSignal;
  const ewDiverged = junction.desiredEwSignal !== junction.actualEwSignal;
  const anyDiverged = nsDiverged || ewDiverged;

  const nsVehicles = junction.vehicleStates.filter(
    (v) => v.isPresent && v.direction === "NORTH_SOUTH"
  );
  const ewVehicles = junction.vehicleStates.filter(
    (v) => v.isPresent && v.direction === "EAST_WEST"
  );

  const inYellow =
    junction.currentPhase === "NS_YELLOW" ||
    junction.currentPhase === "EW_YELLOW";
  const inAllRedClearance =
    junction.currentPhase === "NS_ALL_RED" ||
    junction.currentPhase === "EW_ALL_RED";
  const clearanceTotalSec = inYellow ? 5 : inAllRedClearance ? 2 : 0;
  const phaseElapsedSec = Math.max(
    0,
    (now.getTime() - new Date(junction.phaseStartedAt).getTime()) / 1000
  );
  const clearanceRemainingSec = Math.max(0, clearanceTotalSec - phaseElapsedSec);
  const clearanceProgress =
    clearanceTotalSec > 0
      ? Math.min(100, (phaseElapsedSec / clearanceTotalSec) * 100)
      : 0;

  const manualRemainingSec =
    junction.mode === "MANUAL" && junction.manualExpiresAt
      ? Math.max(
          0,
          Math.ceil(
            (new Date(junction.manualExpiresAt).getTime() - now.getTime()) /
              1000
          )
        )
      : null;

  const nsLaneTone =
    junction.actualNsSignal === "GREEN"
      ? "border-emerald-300 bg-emerald-50/70"
      : junction.actualNsSignal === "YELLOW"
        ? "border-amber-300 bg-amber-50/70"
        : "border-neutral-200 bg-neutral-100/70";

  const ewLaneTone =
    junction.actualEwSignal === "GREEN"
      ? "border-emerald-300 bg-emerald-50/70"
      : junction.actualEwSignal === "YELLOW"
        ? "border-amber-300 bg-amber-50/70"
        : "border-neutral-200 bg-neutral-100/70";

  return (
    <Card className="border-neutral-200 bg-white shadow-xs">
      <CardHeader className="border-b border-neutral-100 pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <span>{junction.name}</span>
              <span className="font-mono text-xs font-normal text-neutral-500">
                ({junction.code})
              </span>
            </CardTitle>
            <CardDescription className="mt-1">
              Live corridor interlock schematic — desired command state vs.
              PLC-confirmed physical lights.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <ModeBadge mode={junction.mode} />
            <ControllerBadge status={junction.controllerStatus} />
            <Badge
              variant="outline"
              className={cn(
                "font-mono text-xs",
                anyDiverged
                  ? "border-amber-300 bg-amber-50 text-amber-900"
                  : "border-neutral-200 bg-neutral-50 text-neutral-700"
              )}
            >
              {anyDiverged ? "DESIRED != ACTUAL" : "SIGNALS SYNCED"}
            </Badge>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4 pt-5">
        {/* 4-Way Schematic Grid */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_1.35fr_1fr]">
          {/* Left: East-West Corridor Signals & Queue */}
          <div
            className={cn(
              "flex flex-col justify-between gap-3 rounded-xl border p-3.5 transition-colors",
              ewLaneTone
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <ArrowLeftRightIcon className="size-4 text-neutral-700" />
                <span className="font-mono text-xs font-semibold text-neutral-900">
                  EAST–WEST
                </span>
              </div>
              <Badge variant="secondary" className="font-mono text-[11px]">
                Q: {junction.ewQueueCount}
              </Badge>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <TrafficHousing
                title="Desired"
                active={junction.desiredEwSignal}
                diverged={ewDiverged}
              />
              <TrafficHousing
                title="Actual"
                active={junction.actualEwSignal}
                diverged={ewDiverged}
              />
            </div>

            <div className="rounded-lg border border-dashed border-neutral-300/80 bg-white/80 px-2.5 py-2 text-center">
              <VehicleTokenStrip vehicles={ewVehicles} />
            </div>
          </div>

          {/* Center: Bay Interlock Core + North-South Corridor */}
          <div className="flex flex-col gap-3">
            {/* North-South Corridor Top Block */}
            <div
              className={cn(
                "flex flex-col gap-2.5 rounded-xl border p-3.5 transition-colors",
                nsLaneTone
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <ArrowUpDownIcon className="size-4 text-neutral-700" />
                  <span className="font-mono text-xs font-semibold text-neutral-900">
                    NORTH–SOUTH
                  </span>
                </div>
                <Badge variant="secondary" className="font-mono text-[11px]">
                  Q: {junction.nsQueueCount}
                </Badge>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <TrafficHousing
                  title="Desired"
                  active={junction.desiredNsSignal}
                  diverged={nsDiverged}
                />
                <TrafficHousing
                  title="Actual"
                  active={junction.actualNsSignal}
                  diverged={nsDiverged}
                />
              </div>

              <div className="rounded-lg border border-dashed border-neutral-300/80 bg-white/80 px-2.5 py-2 text-center">
                <VehicleTokenStrip vehicles={nsVehicles} />
              </div>
            </div>

            {/* Central Interlock Status Box */}
            <div className="rounded-xl border border-neutral-200 bg-neutral-950 p-3.5 text-neutral-50">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] text-neutral-400">
                  FSM PHASE
                </span>
                <span className="font-mono text-xs font-semibold text-white">
                  {junction.currentPhase}
                </span>
              </div>

              {isClearancePhase(junction.currentPhase) && (
                <div className="mt-2.5 space-y-1.5">
                  <div className="flex items-center justify-between font-mono text-[11px] text-amber-300">
                    <span>
                      {inYellow
                        ? "Mandatory YELLOW Clearance (5s)"
                        : "Mandatory ALL_RED Buffer (2s)"}
                    </span>
                    <span className="tabular-nums">
                      {clearanceRemainingSec.toFixed(1)}s
                    </span>
                  </div>
                  <Progress
                    value={clearanceProgress}
                    className="[&_[data-slot=progress-indicator]]:bg-amber-400 [&_[data-slot=progress-track]]:bg-neutral-800"
                  />
                </div>
              )}

              {junction.mode === "EMERGENCY" && (
                <div className="mt-2.5 flex items-center gap-2 rounded-md border border-rose-500/40 bg-rose-950/60 px-2.5 py-1.5 text-xs text-rose-200">
                  <SirenIcon className="size-4 shrink-0 text-rose-400" />
                  <span>
                    Emergency priority locked to{" "}
                    <strong className="font-mono text-white">
                      {junction.emergencyDirection ?? "ACTIVE"}
                    </strong>
                  </span>
                </div>
              )}

              {junction.mode === "MANUAL" && (
                <div className="mt-2.5 flex items-center justify-between gap-2 rounded-md border border-blue-500/40 bg-blue-950/60 px-2.5 py-1.5 text-xs text-blue-200">
                  <span className="flex items-center gap-1.5">
                    <ClockIcon className="size-3.5 text-blue-400" />
                    Manual:{" "}
                    <strong className="font-mono text-white">
                      {junction.manualDirection}
                    </strong>
                  </span>
                  {manualRemainingSec !== null && (
                    <span className="font-mono tabular-nums text-blue-100">
                      TTL {manualRemainingSec}s
                    </span>
                  )}
                </div>
              )}

              {anyDiverged && (
                <div className="mt-2.5 flex items-center gap-2 rounded-md border border-amber-500/50 bg-amber-950/60 px-2.5 py-1.5 text-xs text-amber-200">
                  <AlertTriangleIcon className="size-4 shrink-0 text-amber-400" />
                  <span>
                    PLC divergence: desired ({junction.desiredNsSignal}/
                    {junction.desiredEwSignal}) ≠ actual (
                    {junction.actualNsSignal}/{junction.actualEwSignal})
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Right: PLC & Safety Invariant Telemetry Summary */}
          <div className="flex flex-col justify-between gap-3 rounded-xl border border-neutral-200 bg-neutral-50/70 p-3.5">
            <div className="space-y-2.5">
              <div className="flex items-center gap-1.5 text-neutral-800">
                <CpuIcon className="size-4" />
                <span className="font-mono text-xs font-semibold">
                  PLC & INTERLOCK
                </span>
              </div>

              <dl className="space-y-2 text-xs">
                <div className="flex items-center justify-between border-b border-neutral-200/70 pb-1.5">
                  <dt className="text-neutral-500">Simulator Mode</dt>
                  <dd className="font-mono font-semibold text-neutral-900">
                    {junction.simulatorMode}
                  </dd>
                </div>
                <div className="flex items-center justify-between border-b border-neutral-200/70 pb-1.5">
                  <dt className="text-neutral-500">Simulated Latency</dt>
                  <dd className="font-mono tabular-nums text-neutral-900">
                    {junction.simulatorDelayMs}ms
                  </dd>
                </div>
                <div className="flex items-center justify-between border-b border-neutral-200/70 pb-1.5">
                  <dt className="text-neutral-500">OCC Version</dt>
                  <dd className="font-mono font-semibold tabular-nums text-neutral-900">
                    v{junction.version}
                  </dd>
                </div>
                <div className="flex items-center justify-between border-b border-neutral-200/70 pb-1.5">
                  <dt className="text-neutral-500">Target Corridor</dt>
                  <dd className="font-mono text-neutral-900">
                    {junction.targetDirection ?? "NONE"}
                  </dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="text-neutral-500">Pending Command</dt>
                  <dd className="font-mono text-[11px] text-neutral-900">
                    {junction.pendingCommandId
                      ? `${junction.pendingCommandId.slice(0, 10)}…`
                      : "IDLE"}
                  </dd>
                </div>
              </dl>
            </div>

            <div className="rounded-lg border border-neutral-200 bg-white px-2.5 py-2 font-mono text-[10px] leading-relaxed text-neutral-600">
              <div className="font-semibold text-neutral-900">
                HARD SAFETY INVARIANTS
              </div>
              <div>1. Never NS+EW simultaneous GREEN</div>
              <div>2. Mandatory 5s YELLOW → 2s ALL_RED</div>
              <div>3. Intent-only API · Desired ≠ Actual</div>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
