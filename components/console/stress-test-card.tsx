"use client";

import {
  CheckCircle2Icon,
  Loader2Icon,
  XCircleIcon,
  ZapIcon,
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
import type { StressTestReport } from "@/lib/frontend-types";
import { cn } from "@/lib/utils";

interface StressTestCardProps {
  running: boolean;
  disabled: boolean;
  report: StressTestReport | null;
  onRunStressTest: () => Promise<void>;
}

export function StressTestCard({
  running,
  disabled,
  report,
  onRunStressTest,
}: StressTestCardProps) {
  return (
    <Card className="border-neutral-200 bg-white shadow-xs">
      <CardHeader className="border-b border-neutral-100 pb-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-1.5 text-base">
              <ZapIcon className="size-4 text-amber-600" />
              Concurrent Stress Test
            </CardTitle>
            <CardDescription className="text-xs">
              Fires 5 simultaneous requests via{" "}
              <span className="font-mono">Promise.all</span> (Truck NS + 2×
              Forklift EW + Emergency EW + Manual NS) to prove race-condition
              safety.
            </CardDescription>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-3 pt-4">
        <Button
          type="button"
          size="sm"
          disabled={disabled || running}
          onClick={() => void onRunStressTest()}
          className="w-full"
        >
          {running ? (
            <Loader2Icon className="size-4 animate-spin" />
          ) : (
            <ZapIcon className="size-4" />
          )}
          {running
            ? "Firing 5 Parallel Events..."
            : "Run 1-Click Concurrent Stress Test"}
        </Button>

        {report && (
          <div className="space-y-2.5 rounded-lg border border-neutral-200 bg-neutral-50/70 p-3">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5">
                {report.has5xx ? (
                  <Badge className="gap-1 bg-rose-600 font-mono text-[10px] text-white">
                    <XCircleIcon className="size-3" />
                    5XX DETECTED
                  </Badge>
                ) : (
                  <Badge className="gap-1 bg-emerald-600 font-mono text-[10px] text-white">
                    <CheckCircle2Icon className="size-3" />
                    0× 500 ERRORS
                  </Badge>
                )}
                <Badge variant="outline" className="font-mono text-[10px]">
                  OCC v{report.beforeVersion} → v
                  {report.afterVersion ?? report.beforeVersion}
                </Badge>
              </div>
              <span className="font-mono text-[11px] tabular-nums text-neutral-500">
                {report.totalDurationMs}ms
              </span>
            </div>

            <div className="space-y-1">
              {report.items.map((item, idx) => (
                <div
                  key={`${item.label}-${idx}`}
                  className="flex items-center justify-between gap-2 rounded border border-neutral-200/80 bg-white px-2 py-1 text-[11px]"
                >
                  <div className="min-w-0 truncate">
                    <span className="font-medium text-neutral-900">
                      {item.label}
                    </span>
                    <span className="ml-1.5 text-neutral-500">
                      {item.detail}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5 font-mono">
                    <span className="text-[10px] tabular-nums text-neutral-400">
                      {item.durationMs}ms
                    </span>
                    <span
                      className={cn(
                        "rounded px-1.5 py-0.5 text-[10px] font-semibold",
                        item.status >= 500 || item.status === 0
                          ? "bg-rose-100 text-rose-800"
                          : item.status === 409
                            ? "bg-amber-100 text-amber-900"
                            : "bg-emerald-100 text-emerald-800"
                      )}
                    >
                      {item.status || "ERR"}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
