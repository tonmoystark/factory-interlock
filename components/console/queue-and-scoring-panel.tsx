"use client";

import { CheckCircle2Icon, FlameIcon, Loader2Icon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { JunctionDTO, VehiclePresenceDTO } from "@/lib/frontend-types";
import { cn } from "@/lib/utils";
import {
  HYSTERESIS_MARGIN,
  scoreDirection,
  STARVATION_THRESHOLD_SECONDS,
  type ActiveVehicle,
  type Direction,
} from "@/packages/domain/src";
import { SignalDot, VehicleTypeBadge } from "./signal-badge";

interface QueueAndScoringPanelProps {
  junction: JunctionDTO;
  now: Date;
  onClearVehicle: (vehicle: VehiclePresenceDTO) => Promise<void>;
  clearingVehicleId: string | null;
  disabled: boolean;
}

export function QueueAndScoringPanel({
  junction,
  now,
  onClearVehicle,
  clearingVehicleId,
  disabled,
}: QueueAndScoringPanelProps) {
  const activeVehicles: ActiveVehicle[] = junction.vehicleStates
    .filter((v) => v.isPresent)
    .map((v) => ({
      vehicleId: v.vehicleId,
      vehicleType: v.vehicleType,
      direction: v.direction,
      arrivedAt: new Date(v.arrivedAt ?? v.updatedAt),
    }));

  const nsScore = scoreDirection("NORTH_SOUTH", activeVehicles, now);
  const ewScore = scoreDirection("EAST_WEST", activeVehicles, now);

  const corridors: Array<{
    direction: Direction;
    title: string;
    score: typeof nsScore;
    signal: JunctionDTO["actualNsSignal"];
    vehicles: VehiclePresenceDTO[];
    isCurrentGreen: boolean;
  }> = [
    {
      direction: "NORTH_SOUTH",
      title: "North–South Corridor",
      score: nsScore,
      signal: junction.actualNsSignal,
      vehicles: junction.vehicleStates.filter(
        (v) => v.isPresent && v.direction === "NORTH_SOUTH"
      ),
      isCurrentGreen: junction.currentPhase === "NS_GREEN",
    },
    {
      direction: "EAST_WEST",
      title: "East–West Corridor",
      score: ewScore,
      signal: junction.actualEwSignal,
      vehicles: junction.vehicleStates.filter(
        (v) => v.isPresent && v.direction === "EAST_WEST"
      ),
      isCurrentGreen: junction.currentPhase === "EW_GREEN",
    },
  ];

  return (
    <Card className="border-neutral-200 bg-white shadow-xs">
      <CardHeader className="border-b border-neutral-100 pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base">
              Corridor Queues & Live Deterministic Scoring
            </CardTitle>
            <CardDescription className="font-mono text-xs">
              Score(d) = (Q × 10) + P + (W × 0.5) + S (Starvation +50 at ≥
              {STARVATION_THRESHOLD_SECONDS}s · Hysteresis +{HYSTERESIS_MARGIN})
            </CardDescription>
          </div>
          <Badge variant="outline" className="font-mono text-[11px]">
            packages/domain live
          </Badge>
        </div>
      </CardHeader>

      <CardContent className="grid grid-cols-1 gap-4 pt-4 md:grid-cols-2">
        {corridors.map((c) => {
          const starved = c.score.starvationBonus > 0;
          return (
            <div
              key={c.direction}
              className={cn(
                "flex flex-col gap-3 rounded-xl border p-3.5",
                starved
                  ? "border-amber-300 bg-amber-50/40"
                  : "border-neutral-200 bg-neutral-50/50"
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <SignalDot color={c.signal} size="sm" />
                  <h3 className="text-sm font-semibold text-neutral-900">
                    {c.title}
                  </h3>
                </div>
                <div className="flex items-center gap-1.5">
                  {c.isCurrentGreen && c.score.queueSize > 0 && (
                    <Badge
                      variant="outline"
                      className="border-emerald-200 bg-emerald-50 font-mono text-[10px] text-emerald-800"
                    >
                      +{HYSTERESIS_MARGIN} HOLD
                    </Badge>
                  )}
                  {starved && (
                    <Badge className="gap-1 bg-amber-600 font-mono text-[10px] text-white">
                      <FlameIcon className="size-3" />
                      STARVED +50
                    </Badge>
                  )}
                  <span className="font-mono text-sm font-bold tabular-nums text-neutral-950">
                    {c.score.total.toFixed(1)}
                  </span>
                </div>
              </div>

              {/* Scoring Breakdown */}
              <div className="grid grid-cols-4 gap-1.5 rounded-lg border border-neutral-200/80 bg-white p-2 text-center font-mono">
                <div>
                  <div className="text-[10px] text-neutral-400">Q×10</div>
                  <div className="text-xs font-semibold tabular-nums">
                    {c.score.queueSize * 10}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-neutral-400">P max</div>
                  <div className="text-xs font-semibold tabular-nums">
                    {c.score.maxPriorityWeight}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-neutral-400">W×0.5</div>
                  <div className="text-xs font-semibold tabular-nums">
                    {(c.score.waitSeconds * 0.5).toFixed(1)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-neutral-400">S boost</div>
                  <div
                    className={cn(
                      "text-xs font-semibold tabular-nums",
                      starved ? "text-amber-700" : "text-neutral-700"
                    )}
                  >
                    +{c.score.starvationBonus}
                  </div>
                </div>
              </div>

              {/* Waiting Vehicles List */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs text-neutral-500">
                  <span>Active Vehicles ({c.vehicles.length})</span>
                  {c.score.queueSize > 0 && (
                    <span className="font-mono text-[11px] tabular-nums">
                      Oldest wait: {Math.floor(c.score.waitSeconds)}s
                    </span>
                  )}
                </div>

                {c.vehicles.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-neutral-200 bg-white/70 px-3 py-4 text-center font-mono text-xs text-neutral-400">
                    No vehicles waiting
                  </div>
                ) : (
                  <div className="max-h-44 space-y-1.5 overflow-y-auto pr-0.5">
                    {c.vehicles.map((v) => {
                      const waitSec = Math.max(
                        0,
                        Math.floor(
                          (now.getTime() -
                            new Date(v.arrivedAt ?? v.updatedAt).getTime()) /
                            1000
                        )
                      );
                      const isClearing = clearingVehicleId === v.vehicleId;

                      return (
                        <div
                          key={v.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <VehicleTypeBadge type={v.vehicleType} />
                            <span className="truncate font-mono text-xs font-medium text-neutral-900">
                              {v.vehicleId}
                            </span>
                            <span className="font-mono text-[11px] tabular-nums text-neutral-400">
                              {waitSec}s · seq {v.lastSequenceNo}
                            </span>
                          </div>
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={disabled || isClearing}
                            onClick={() => void onClearVehicle(v)}
                            className="shrink-0"
                          >
                            {isClearing ? (
                              <Loader2Icon className="size-3 animate-spin" />
                            ) : (
                              <CheckCircle2Icon className="size-3" />
                            )}
                            Clear
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
