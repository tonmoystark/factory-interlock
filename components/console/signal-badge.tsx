"use client";

import { Badge } from "@/components/ui/badge";
import type { StreamConnectionStatus } from "@/hooks/use-junction-stream";
import { cn } from "@/lib/utils";
import type {
  ControllerStatus,
  JunctionMode,
  SignalColor,
  VehicleType,
} from "@/packages/domain/src";

export function SignalDot({
  color,
  size = "md",
}: {
  color: SignalColor;
  size?: "sm" | "md" | "lg";
}) {
  const sizeClass =
    size === "sm" ? "size-2.5" : size === "lg" ? "size-5" : "size-3.5";
  const colorClass =
    color === "GREEN"
      ? "bg-emerald-500 ring-emerald-500/30"
      : color === "YELLOW"
        ? "bg-amber-400 ring-amber-400/35"
        : "bg-rose-500 ring-rose-500/30";

  return (
    <span
      className={cn("inline-block shrink-0 rounded-full ring-2", sizeClass, colorClass)}
      aria-label={color}
    />
  );
}

export function SignalPill({
  color,
  label,
}: {
  color: SignalColor;
  label?: string;
}) {
  const tone =
    color === "GREEN"
      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
      : color === "YELLOW"
        ? "border-amber-200 bg-amber-50 text-amber-800"
        : "border-rose-200 bg-rose-50 text-rose-800";

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-xs font-medium",
        tone
      )}
    >
      <SignalDot color={color} size="sm" />
      {label ? `${label}: ${color}` : color}
    </span>
  );
}

export function ModeBadge({ mode }: { mode: JunctionMode }) {
  const styles: Record<JunctionMode, string> = {
    AUTOMATIC: "border-emerald-200 bg-emerald-50 text-emerald-800",
    MANUAL: "border-blue-200 bg-blue-50 text-blue-800",
    EMERGENCY: "border-rose-300 bg-rose-600 text-white",
    DEGRADED: "border-amber-300 bg-amber-600 text-white",
  };

  return (
    <Badge
      variant="outline"
      className={cn("font-mono text-xs font-semibold tracking-tight", styles[mode])}
    >
      {mode}
    </Badge>
  );
}

export function ControllerBadge({ status }: { status: ControllerStatus }) {
  const styles: Record<ControllerStatus, string> = {
    ONLINE: "border-emerald-200 bg-emerald-50 text-emerald-800",
    OFFLINE: "border-rose-200 bg-rose-50 text-rose-800",
    TIMEOUT: "border-amber-200 bg-amber-50 text-amber-800",
  };

  return (
    <Badge
      variant="outline"
      className={cn("font-mono text-xs font-medium", styles[status])}
    >
      PLC: {status}
    </Badge>
  );
}

export function ConnectionBadge({
  status,
}: {
  status: StreamConnectionStatus;
}) {
  const config: Record<
    StreamConnectionStatus,
    { label: string; dot: string; badge: string }
  > = {
    LIVE: {
      label: "SSE LIVE",
      dot: "bg-emerald-500",
      badge: "border-emerald-200 bg-emerald-50 text-emerald-800",
    },
    CONNECTING: {
      label: "CONNECTING",
      dot: "bg-neutral-400",
      badge: "border-neutral-200 bg-neutral-100 text-neutral-700",
    },
    RECONNECTING: {
      label: "RECONNECTING",
      dot: "bg-amber-500",
      badge: "border-amber-200 bg-amber-50 text-amber-800",
    },
    OFFLINE: {
      label: "STREAM OFFLINE",
      dot: "bg-rose-500",
      badge: "border-rose-200 bg-rose-50 text-rose-800",
    },
  };

  const c = config[status];
  return (
    <Badge
      variant="outline"
      className={cn("gap-1.5 font-mono text-[11px] font-medium", c.badge)}
    >
      <span className={cn("size-2 rounded-full", c.dot)} />
      {c.label}
    </Badge>
  );
}

export function VehicleTypeBadge({ type }: { type: VehicleType }) {
  const map: Record<VehicleType, { label: string; cls: string }> = {
    EMERGENCY: {
      label: "EMERGENCY",
      cls: "border-rose-300 bg-rose-600 text-white",
    },
    TRUCK: {
      label: "TRUCK",
      cls: "border-slate-300 bg-slate-100 text-slate-800",
    },
    FORKLIFT: {
      label: "FORKLIFT",
      cls: "border-amber-200 bg-amber-50 text-amber-900",
    },
    EMPLOYEE_VEHICLE: {
      label: "EMPLOYEE",
      cls: "border-neutral-200 bg-neutral-100 text-neutral-700",
    },
  };

  const item = map[type];
  return (
    <Badge
      variant="outline"
      className={cn("font-mono text-[10px] font-semibold", item.cls)}
    >
      {item.label}
    </Badge>
  );
}
