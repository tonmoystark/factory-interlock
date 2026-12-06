"use client";

import { useState } from "react";
import {
  CarIcon,
  CopyCheckIcon,
  CpuIcon,
  ForkliftIcon,
  HandIcon,
  Loader2Icon,
  RadioIcon,
  RotateCcwIcon,
  ShieldAlertIcon,
  SirenIcon,
  TruckIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type {
  ControllerAckPayload,
  OperatorCommandPayload,
  TelemetryPayload,
} from "@/lib/api-client";
import type { JunctionDTO } from "@/lib/frontend-types";
import { cn } from "@/lib/utils";
import {
  isClearancePhase,
  type Direction,
  type SimulatorMode,
  type VehicleType,
} from "@/packages/domain/src";

interface ControlPanelProps {
  junction: JunctionDTO;
  busyAction: string | null;
  disabled: boolean;
  lastTelemetryPayload: TelemetryPayload | null;
  onDispatchVehicle: (
    direction: Direction,
    vehicleType: VehicleType
  ) => Promise<void>;
  onReplayLastTelemetry: () => Promise<void>;
  onTestOutOfOrder: (direction: Direction) => Promise<void>;
  onSendCommand: (payload: OperatorCommandPayload) => Promise<void>;
  onSendControllerAction: (payload: ControllerAckPayload) => Promise<void>;
}

const SIMULATOR_MODES: Array<{
  mode: SimulatorMode;
  label: string;
  desc: string;
}> = [
  { mode: "AUTO_ACK", label: "AUTO ACK", desc: "Healthy ~150ms PLC ACK" },
  {
    mode: "DELAYED_ACK",
    label: "DELAYED ACK",
    desc: "Exceeds 6s timeout → DEGRADED",
  },
  { mode: "NACK", label: "NACK", desc: "PLC rejects → FAIL_SAFE" },
  { mode: "OFFLINE", label: "OFFLINE", desc: "Drops link → DEGRADED" },
];

export function ControlPanel({
  junction,
  busyAction,
  disabled,
  lastTelemetryPayload,
  onDispatchVehicle,
  onReplayLastTelemetry,
  onTestOutOfOrder,
  onSendCommand,
  onSendControllerAction,
}: ControlPanelProps) {
  const [direction, setDirection] = useState<Direction>("NORTH_SOUTH");
  const [operatorId, setOperatorId] = useState("OP-01");
  const [ttlSeconds, setTtlSeconds] = useState("60");
  const [delayMs, setDelayMs] = useState(
    String(Math.max(7500, junction.simulatorDelayMs))
  );

  const inClearance = isClearancePhase(junction.currentPhase);
  const manualBlockedReason =
    junction.mode === "EMERGENCY"
      ? "Blocked during active EMERGENCY preemption (409)."
      : junction.mode === "DEGRADED"
        ? "Blocked in DEGRADED fail-safe mode; restore PLC and reset first."
        : inClearance
          ? `Blocked while clearance (${junction.currentPhase}) is in progress.`
          : null;

  const manualDisabled =
    disabled || busyAction !== null || manualBlockedReason !== null;

  const resetDegradedDisabled =
    disabled ||
    busyAction !== null ||
    junction.mode !== "DEGRADED" ||
    junction.simulatorMode === "OFFLINE";

  const parsedTtl = Math.min(
    600,
    Math.max(5, Number.parseInt(ttlSeconds, 10) || 60)
  );
  const parsedDelay = Math.min(
    30_000,
    Math.max(50, Number.parseInt(delayMs, 10) || 7500)
  );

  return (
    <Card className="border-neutral-200 bg-white shadow-xs">
      <CardHeader className="border-b border-neutral-100 pb-3">
        <CardTitle className="text-base">
          Operator Control & Simulation Panel
        </CardTitle>
        <CardDescription>
          Submit telemetry events, manual corridor intents, and simulated PLC
          responses.
        </CardDescription>
      </CardHeader>

      <CardContent className="pt-4">
        <Tabs defaultValue="telemetry" className="gap-4">
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="telemetry" className="gap-1.5 text-xs">
              <RadioIcon className="size-3.5" />
              Telemetry
            </TabsTrigger>
            <TabsTrigger value="manual" className="gap-1.5 text-xs">
              <HandIcon className="size-3.5" />
              Manual
            </TabsTrigger>
            <TabsTrigger value="plc" className="gap-1.5 text-xs">
              <CpuIcon className="size-3.5" />
              PLC Sim
            </TabsTrigger>
          </TabsList>

          {/* TAB 1: TELEMETRY SIMULATOR */}
          <TabsContent value="telemetry" className="space-y-4">
            <div className="space-y-2">
              <Label className="text-xs text-neutral-600">
                Target Corridor
              </Label>
              <div className="grid grid-cols-2 gap-2">
                {(["NORTH_SOUTH", "EAST_WEST"] as const).map((dir) => (
                  <Button
                    key={dir}
                    type="button"
                    size="sm"
                    variant={direction === dir ? "default" : "outline"}
                    onClick={() => setDirection(dir)}
                    className="font-mono text-xs"
                  >
                    {dir === "NORTH_SOUTH" ? "NORTH–SOUTH" : "EAST–WEST"}
                  </Button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <Label className="text-xs text-neutral-600">
                Dispatch Vehicle Arrival ({direction.replace("_", "–")})
              </Label>
              <div className="grid grid-cols-2 gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={disabled || busyAction !== null}
                  onClick={() => void onDispatchVehicle(direction, "TRUCK")}
                  className="justify-start"
                >
                  {busyAction === `arrive:TRUCK` ? (
                    <Loader2Icon className="size-3.5 animate-spin" />
                  ) : (
                    <TruckIcon className="size-3.5" />
                  )}
                  Truck
                  <span className="ml-auto font-mono text-[10px] text-neutral-400">
                    P=30
                  </span>
                </Button>

                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={disabled || busyAction !== null}
                  onClick={() => void onDispatchVehicle(direction, "FORKLIFT")}
                  className="justify-start"
                >
                  {busyAction === `arrive:FORKLIFT` ? (
                    <Loader2Icon className="size-3.5 animate-spin" />
                  ) : (
                    <ForkliftIcon className="size-3.5" />
                  )}
                  Forklift
                  <span className="ml-auto font-mono text-[10px] text-neutral-400">
                    P=20
                  </span>
                </Button>

                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={disabled || busyAction !== null}
                  onClick={() =>
                    void onDispatchVehicle(direction, "EMPLOYEE_VEHICLE")
                  }
                  className="justify-start"
                >
                  {busyAction === `arrive:EMPLOYEE_VEHICLE` ? (
                    <Loader2Icon className="size-3.5 animate-spin" />
                  ) : (
                    <CarIcon className="size-3.5" />
                  )}
                  Employee
                  <span className="ml-auto font-mono text-[10px] text-neutral-400">
                    P=10
                  </span>
                </Button>

                <Button
                  type="button"
                  size="sm"
                  disabled={disabled || busyAction !== null}
                  onClick={() => void onDispatchVehicle(direction, "EMERGENCY")}
                  className="justify-start bg-rose-600 text-white hover:bg-rose-700"
                >
                  {busyAction === `arrive:EMERGENCY` ? (
                    <Loader2Icon className="size-3.5 animate-spin" />
                  ) : (
                    <SirenIcon className="size-3.5" />
                  )}
                  Emergency
                </Button>
              </div>
            </div>

            <Separator />

            {/* Quick Emergency Preemption */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-neutral-700">
                  1-Click Emergency Preemption
                </span>
                <span className="font-mono text-[10px] text-rose-600">
                  OVERRIDES MANUAL
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={disabled || busyAction !== null}
                  onClick={() =>
                    void onDispatchVehicle("NORTH_SOUTH", "EMERGENCY")
                  }
                  className="border-rose-200 text-rose-700 hover:bg-rose-50"
                >
                  <SirenIcon className="size-3.5" />
                  Emergency NS
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={disabled || busyAction !== null}
                  onClick={() =>
                    void onDispatchVehicle("EAST_WEST", "EMERGENCY")
                  }
                  className="border-rose-200 text-rose-700 hover:bg-rose-50"
                >
                  <SirenIcon className="size-3.5" />
                  Emergency EW
                </Button>
              </div>
            </div>

            <Separator />

            {/* Idempotency & Out-of-order Verification */}
            <div className="space-y-2">
              <span className="text-xs font-medium text-neutral-700">
                Telemetry Guard Tests
              </span>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={
                    disabled ||
                    busyAction !== null ||
                    lastTelemetryPayload === null
                  }
                  onClick={() => void onReplayLastTelemetry()}
                >
                  {busyAction === "replay" ? (
                    <Loader2Icon className="size-3 animate-spin" />
                  ) : (
                    <CopyCheckIcon className="size-3" />
                  )}
                  Replay Duplicate event_id
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={disabled || busyAction !== null}
                  onClick={() => void onTestOutOfOrder(direction)}
                >
                  {busyAction === "out-of-order" ? (
                    <Loader2Icon className="size-3 animate-spin" />
                  ) : (
                    <RotateCcwIcon className="size-3" />
                  )}
                  Test Out-of-Order (seq 2→1)
                </Button>
              </div>
            </div>
          </TabsContent>

          {/* TAB 2: MANUAL OVERRIDE & DEGRADED RECOVERY */}
          <TabsContent value="manual" className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="operator-id" className="text-xs">
                  Operator ID
                </Label>
                <Input
                  id="operator-id"
                  value={operatorId}
                  onChange={(e) => setOperatorId(e.target.value)}
                  className="h-8 font-mono text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="manual-ttl" className="text-xs">
                  Override TTL (sec)
                </Label>
                <Input
                  id="manual-ttl"
                  type="number"
                  min={5}
                  max={600}
                  value={ttlSeconds}
                  onChange={(e) => setTtlSeconds(e.target.value)}
                  className="h-8 font-mono text-xs"
                />
              </div>
            </div>

            {manualBlockedReason && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                {manualBlockedReason}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={manualDisabled}
                onClick={() =>
                  void onSendCommand({
                    command: "MANUAL_GREEN_REQUEST",
                    direction: "NORTH_SOUTH",
                    operator_id: operatorId.trim() || "OP-01",
                    ttl_seconds: parsedTtl,
                  })
                }
              >
                {busyAction === "cmd:MANUAL_GREEN_REQUEST:NORTH_SOUTH" && (
                  <Loader2Icon className="size-3.5 animate-spin" />
                )}
                Manual Green NS
              </Button>

              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={manualDisabled}
                onClick={() =>
                  void onSendCommand({
                    command: "MANUAL_GREEN_REQUEST",
                    direction: "EAST_WEST",
                    operator_id: operatorId.trim() || "OP-01",
                    ttl_seconds: parsedTtl,
                  })
                }
              >
                {busyAction === "cmd:MANUAL_GREEN_REQUEST:EAST_WEST" && (
                  <Loader2Icon className="size-3.5 animate-spin" />
                )}
                Manual Green EW
              </Button>
            </div>

            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={manualDisabled || junction.mode !== "MANUAL"}
              onClick={() =>
                void onSendCommand({
                  command: "RETURN_TO_AUTOMATIC",
                  operator_id: operatorId.trim() || "OP-01",
                })
              }
              className="w-full"
            >
              {busyAction === "cmd:RETURN_TO_AUTOMATIC" && (
                <Loader2Icon className="size-3.5 animate-spin" />
              )}
              Return to Automatic
            </Button>

            <Separator />

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-neutral-700">
                  Fail-Safe Recovery
                </span>
                <Badge variant="outline" className="font-mono text-[10px]">
                  {junction.mode === "DEGRADED" ? "RECOVERY REQUIRED" : "HEALTHY"}
                </Badge>
              </div>
              <Button
                type="button"
                size="sm"
                disabled={resetDegradedDisabled}
                onClick={() =>
                  void onSendCommand({
                    command: "RESET_DEGRADED",
                    operator_id: operatorId.trim() || "OP-01",
                  })
                }
                className="w-full"
              >
                {busyAction === "cmd:RESET_DEGRADED" ? (
                  <Loader2Icon className="size-3.5 animate-spin" />
                ) : (
                  <ShieldAlertIcon className="size-3.5" />
                )}
                Reset Degraded Mode
              </Button>
              {junction.mode === "DEGRADED" &&
                junction.simulatorMode === "OFFLINE" && (
                  <p className="text-[11px] text-amber-800">
                    Switch PLC Sim back to AUTO ACK before resetting degraded
                    mode.
                  </p>
                )}
            </div>
          </TabsContent>

          {/* TAB 3: PLC CONTROLLER SIMULATOR */}
          <TabsContent value="plc" className="space-y-4">
            <div className="space-y-2">
              <Label className="text-xs text-neutral-600">
                Simulated PLC Behavior (Persisted in DB)
              </Label>
              <div className="grid grid-cols-2 gap-2">
                {SIMULATOR_MODES.map((item) => {
                  const active = junction.simulatorMode === item.mode;
                  return (
                    <button
                      key={item.mode}
                      type="button"
                      disabled={disabled || busyAction !== null}
                      onClick={() =>
                        void onSendControllerAction({
                          junction_id: junction.id,
                          simulator_mode: item.mode,
                          delay_ms:
                            item.mode === "DELAYED_ACK"
                              ? parsedDelay
                              : item.mode === "AUTO_ACK"
                                ? 150
                                : undefined,
                        })
                      }
                      className={cn(
                        "flex flex-col items-start rounded-lg border p-2.5 text-left transition-colors disabled:opacity-50",
                        active
                          ? item.mode === "OFFLINE" || item.mode === "NACK"
                            ? "border-rose-400 bg-rose-50 text-rose-950"
                            : item.mode === "DELAYED_ACK"
                              ? "border-amber-400 bg-amber-50 text-amber-950"
                              : "border-emerald-400 bg-emerald-50 text-emerald-950"
                          : "border-neutral-200 bg-white hover:bg-neutral-50"
                      )}
                    >
                      <span className="font-mono text-xs font-semibold">
                        {item.label}
                      </span>
                      <span className="mt-0.5 text-[11px] text-neutral-500">
                        {item.desc}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="plc-delay-ms" className="text-xs">
                Delayed ACK Latency (ms)
              </Label>
              <Input
                id="plc-delay-ms"
                type="number"
                min={50}
                max={30000}
                value={delayMs}
                onChange={(e) => setDelayMs(e.target.value)}
                className="h-8 font-mono text-xs"
              />
            </div>

            <Separator />

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-neutral-700">
                  Direct PLC Signal Injection
                </span>
                <span className="font-mono text-[10px] text-neutral-500">
                  {junction.pendingCommandId
                    ? `CMD ${junction.pendingCommandId.slice(0, 8)}…`
                    : "No pending cmd"}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={
                    disabled ||
                    busyAction !== null ||
                    !junction.pendingCommandId
                  }
                  onClick={() =>
                    void onSendControllerAction({
                      junction_id: junction.id,
                      command_id: junction.pendingCommandId ?? undefined,
                      status: "ACK",
                      actual_ns_signal: junction.desiredNsSignal,
                      actual_ew_signal: junction.desiredEwSignal,
                    })
                  }
                >
                  Send Manual ACK
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={disabled || busyAction !== null}
                  onClick={() =>
                    void onSendControllerAction({
                      junction_id: junction.id,
                      command_id: junction.pendingCommandId ?? undefined,
                      status: "NACK",
                      reason: "Operator injected manual PLC NACK fault",
                    })
                  }
                  className="border-rose-200 text-rose-700 hover:bg-rose-50"
                >
                  Inject NACK Fault
                </Button>
              </div>
            </div>
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}
