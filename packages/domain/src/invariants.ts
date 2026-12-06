import type { SignalPair, SignalPhase } from "./types";

export class SafetyInvariantError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SafetyInvariantError";
    this.code = code;
  }
}

export const PHASE_SIGNAL_MAP: Readonly<Record<SignalPhase, SignalPair>> = {
  ALL_RED_IDLE: { ns: "RED", ew: "RED" },
  NS_GREEN: { ns: "GREEN", ew: "RED" },
  NS_YELLOW: { ns: "YELLOW", ew: "RED" },
  NS_ALL_RED: { ns: "RED", ew: "RED" },
  EW_GREEN: { ns: "RED", ew: "GREEN" },
  EW_YELLOW: { ns: "RED", ew: "YELLOW" },
  EW_ALL_RED: { ns: "RED", ew: "RED" },
  FAIL_SAFE_RED: { ns: "RED", ew: "RED" },
};

/**
 * Allowed state-to-state transitions enforcing Hard Safety Invariant #2:
 * GREEN -> YELLOW -> ALL_RED -> GREEN (direct GREEN -> GREEN is forbidden).
 * Both NS_ALL_RED and EW_ALL_RED permit granting either corridor after the
 * mandatory 2-second ALL_RED clearance buffer (supports mid-clearance emergency reversal).
 * Any state may transition immediately to FAIL_SAFE_RED on controller fault/timeout.
 */
export const ALLOWED_PHASE_TRANSITIONS: Readonly<
  Record<SignalPhase, readonly SignalPhase[]>
> = {
  ALL_RED_IDLE: ["NS_GREEN", "EW_GREEN", "FAIL_SAFE_RED"],
  NS_GREEN: ["NS_YELLOW", "FAIL_SAFE_RED"],
  NS_YELLOW: ["NS_ALL_RED", "FAIL_SAFE_RED"],
  NS_ALL_RED: ["NS_GREEN", "EW_GREEN", "ALL_RED_IDLE", "FAIL_SAFE_RED"],
  EW_GREEN: ["EW_YELLOW", "FAIL_SAFE_RED"],
  EW_YELLOW: ["EW_ALL_RED", "FAIL_SAFE_RED"],
  EW_ALL_RED: ["NS_GREEN", "EW_GREEN", "ALL_RED_IDLE", "FAIL_SAFE_RED"],
  FAIL_SAFE_RED: ["ALL_RED_IDLE", "FAIL_SAFE_RED"],
};

export function phaseToSignals(phase: SignalPhase): SignalPair {
  const mapped = PHASE_SIGNAL_MAP[phase];
  return { ns: mapped.ns, ew: mapped.ew };
}

export function isClearancePhase(phase: SignalPhase): boolean {
  return (
    phase === "NS_YELLOW" ||
    phase === "NS_ALL_RED" ||
    phase === "EW_YELLOW" ||
    phase === "EW_ALL_RED"
  );
}

export function isAllRedPhase(phase: SignalPhase): boolean {
  return (
    phase === "ALL_RED_IDLE" ||
    phase === "NS_ALL_RED" ||
    phase === "EW_ALL_RED"
  );
}

/**
 * Hard Safety Invariant #1:
 * NORTH_SOUTH and EAST_WEST must never simultaneously hold GREEN or YELLOW.
 */
export function assertNoConflictingGreens(signals: SignalPair): void {
  const nsActive = signals.ns === "GREEN" || signals.ns === "YELLOW";
  const ewActive = signals.ew === "GREEN" || signals.ew === "YELLOW";

  if (nsActive && ewActive) {
    throw new SafetyInvariantError(
      "CONFLICTING_SIGNALS",
      `Safety violation: conflicting active signals (NS=${signals.ns}, EW=${signals.ew})`
    );
  }
}

/**
 * Hard Safety Invariant #2:
 * Enforces GREEN -> YELLOW -> ALL_RED -> GREEN clearance sequence.
 */
export function assertValidTransition(
  from: SignalPhase,
  to: SignalPhase
): void {
  const allowed = ALLOWED_PHASE_TRANSITIONS[from];
  if (!allowed.includes(to)) {
    throw new SafetyInvariantError(
      "INVALID_PHASE_TRANSITION",
      `Safety violation: forbidden phase transition ${from} -> ${to}`
    );
  }
}

export function assertSafetyInvariants(params: {
  desired: SignalPair;
  actual?: SignalPair;
  fromPhase?: SignalPhase;
  toPhase?: SignalPhase;
}): void {
  assertNoConflictingGreens(params.desired);
  if (params.actual) {
    assertNoConflictingGreens(params.actual);
  }
  if (params.fromPhase && params.toPhase) {
    assertValidTransition(params.fromPhase, params.toPhase);
  }
}
