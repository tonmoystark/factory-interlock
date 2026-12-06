"use client";

import {
  AlertTriangleIcon,
  OctagonAlertIcon,
  RefreshCwIcon,
  WifiOffIcon,
  XIcon,
} from "lucide-react";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { StreamConnectionStatus } from "@/hooks/use-junction-stream";
import type { JunctionDTO } from "@/lib/frontend-types";

interface StatusBannersProps {
  junction: JunctionDTO | null;
  connectionStatus: StreamConnectionStatus;
  backendOffline: boolean;
  loadError: string | null;
  actionError: string | null;
  onDismissActionError: () => void;
  onReconnect: () => void;
  onQuickRestoreOnline: () => void;
  onQuickResetDegraded: () => void;
  busyAction: string | null;
}

export function StatusBanners({
  junction,
  connectionStatus,
  backendOffline,
  loadError,
  actionError,
  onDismissActionError,
  onReconnect,
  onQuickRestoreOnline,
  onQuickResetDegraded,
  busyAction,
}: StatusBannersProps) {
  const hasDivergence =
    junction !== null &&
    (junction.desiredNsSignal !== junction.actualNsSignal ||
      junction.desiredEwSignal !== junction.actualEwSignal);

  const isDegraded = junction?.mode === "DEGRADED";

  return (
    <div className="space-y-3">
      {(backendOffline || connectionStatus === "OFFLINE" || loadError) && (
        <Alert
          variant="destructive"
          className="border-rose-300 bg-rose-50 text-rose-950"
        >
          <WifiOffIcon className="size-4 text-rose-700" />
          <AlertTitle>Backend / Live Stream Unreachable</AlertTitle>
          <AlertDescription className="text-rose-900">
            {loadError ??
              "The SSE telemetry stream disconnected. Verify the Next.js server is running and reconnect."}
          </AlertDescription>
          <AlertAction>
            <Button size="sm" variant="outline" onClick={onReconnect}>
              <RefreshCwIcon className="size-3.5" />
              Reconnect
            </Button>
          </AlertAction>
        </Alert>
      )}

      {junction && isDegraded && (
        <Alert className="border-amber-300 bg-amber-50 text-amber-950">
          <OctagonAlertIcon className="size-4 text-amber-700" />
          <AlertTitle className="flex flex-wrap items-center gap-2">
            <span>DEGRADED FAIL-SAFE ACTIVE</span>
            <span className="font-mono text-xs font-normal text-amber-800">
              ({junction.degradedReason ?? "CONTROLLER_FAULT"})
            </span>
          </AlertTitle>
          <AlertDescription className="text-amber-900">
            Desired signals are locked to{" "}
            <span className="font-mono font-semibold">ALL_RED</span>
            {hasDivergence
              ? ` while physical PLC reports NS=${junction.actualNsSignal}, EW=${junction.actualEwSignal} (state divergence detected).`
              : "."}{" "}
            {junction.simulatorMode === "OFFLINE"
              ? "Restore the PLC controller ONLINE before resetting degraded mode."
              : "Controller is reachable; run Reset Degraded to resume automatic scheduling."}
          </AlertDescription>
          <AlertAction>
            {junction.simulatorMode === "OFFLINE" ? (
              <Button
                size="sm"
                variant="outline"
                disabled={busyAction !== null}
                onClick={onQuickRestoreOnline}
              >
                Restore PLC Online
              </Button>
            ) : (
              <Button
                size="sm"
                disabled={busyAction !== null}
                onClick={onQuickResetDegraded}
              >
                Reset Degraded
              </Button>
            )}
          </AlertAction>
        </Alert>
      )}

      {actionError && (
        <Alert
          variant="destructive"
          className="border-rose-200 bg-white text-rose-900"
        >
          <AlertTriangleIcon className="size-4 text-rose-600" />
          <AlertTitle>Command Rejected</AlertTitle>
          <AlertDescription className="text-rose-800">
            {actionError}
          </AlertDescription>
          <AlertAction>
            <Button
              size="icon-sm"
              variant="ghost"
              onClick={onDismissActionError}
              aria-label="Dismiss error"
            >
              <XIcon className="size-4" />
            </Button>
          </AlertAction>
        </Alert>
      )}
    </div>
  );
}
