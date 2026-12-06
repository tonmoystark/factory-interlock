import { isAllRedPhase, isClearancePhase } from "./invariants";
import type {
  ActiveVehicle,
  Direction,
  DirectionScore,
  JunctionSnapshot,
  SchedulerDecision,
  SignalPhase,
  VehicleType,
} from "./types";

export const VEHICLE_PRIORITY_WEIGHTS: Readonly<Record<VehicleType, number>> = {
  EMERGENCY: 1000,
  TRUCK: 30,
  FORKLIFT: 20,
  EMPLOYEE_VEHICLE: 10,
};

export const QUEUE_WEIGHT_PER_VEHICLE = 10;
export const WAIT_WEIGHT_PER_SECOND = 0.5;
export const STARVATION_THRESHOLD_SECONDS = 45;
export const STARVATION_BONUS = 50;
export const HYSTERESIS_MARGIN = 15;

export interface EvaluateOptions {
  /**
   * Set to true only after the mandatory 2-second ALL_RED clearance timer
   * completes so NS_ALL_RED / EW_ALL_RED can grant the next GREEN phase.
   */
  readyToGrantFromAllRed?: boolean;
}

/**
 * Deterministic scoring formula:
 * Score(d) = (Q_d * 10) + P_d + (W_d * 0.5) + S_d
 *
 * Wait time W_d is measured from the oldest currently waiting vehicle's arrivedAt
 * in direction d (0 when Q_d = 0), preventing idle corridors from triggering
 * immediate starvation on first arrival.
 */
export function scoreDirection(
  direction: Direction,
  activeVehicles: readonly ActiveVehicle[],
  now: Date
): DirectionScore {
  const waiting = activeVehicles.filter((v) => v.direction === direction);
  const queueSize = waiting.length;

  if (queueSize === 0) {
    return {
      direction,
      queueSize: 0,
      maxPriorityWeight: 0,
      waitSeconds: 0,
      starvationBonus: 0,
      total: 0,
    };
  }

  let maxPriorityWeight = 0;
  let oldestArrivedMs = Infinity;

  for (const vehicle of waiting) {
    const weight = VEHICLE_PRIORITY_WEIGHTS[vehicle.vehicleType];
    if (weight > maxPriorityWeight) {
      maxPriorityWeight = weight;
    }
    const arrivedMs = vehicle.arrivedAt.getTime();
    if (arrivedMs < oldestArrivedMs) {
      oldestArrivedMs = arrivedMs;
    }
  }

  const waitSeconds = Math.max(0, (now.getTime() - oldestArrivedMs) / 1000);
  const starvationBonus =
    waitSeconds >= STARVATION_THRESHOLD_SECONDS ? STARVATION_BONUS : 0;

  const total =
    queueSize * QUEUE_WEIGHT_PER_VEHICLE +
    maxPriorityWeight +
    waitSeconds * WAIT_WEIGHT_PER_SECOND +
    starvationBonus;

  return {
    direction,
    queueSize,
    maxPriorityWeight,
    waitSeconds,
    starvationBonus,
    total,
  };
}

/**
 * Resolves emergency direction using FIFO fairness:
 * - If an active EMERGENCY vehicle remains in the current emergencyDirection, hold it
 *   so opposing emergencies do not thrash mid-crossing.
 * - Otherwise serve the direction of the earliest-arriving active EMERGENCY vehicle.
 */
export function resolveActiveEmergencyDirection(
  snapshot: JunctionSnapshot
): Direction | null {
  const activeEmergencies = snapshot.activeVehicles.filter(
    (v) => v.vehicleType === "EMERGENCY"
  );

  if (activeEmergencies.length === 0) {
    return snapshot.mode === "EMERGENCY" ? snapshot.emergencyDirection : null;
  }

  if (
    snapshot.emergencyDirection &&
    activeEmergencies.some((v) => v.direction === snapshot.emergencyDirection)
  ) {
    return snapshot.emergencyDirection;
  }

  const earliest = [...activeEmergencies].sort(
    (a, b) => a.arrivedAt.getTime() - b.arrivedAt.getTime()
  )[0];

  return earliest ? earliest.direction : null;
}

function getActiveGreenDirection(phase: SignalPhase): Direction | null {
  if (phase === "NS_GREEN") return "NORTH_SOUTH";
  if (phase === "EW_GREEN") return "EAST_WEST";
  return null;
}

function opposingDirection(direction: Direction): Direction {
  return direction === "NORTH_SOUTH" ? "EAST_WEST" : "NORTH_SOUTH";
}

function routeTowardDirection(
  currentPhase: SignalPhase,
  targetDirection: Direction,
  reason: string,
  extra?: {
    manualExpired?: boolean;
    scores?: Record<Direction, DirectionScore>;
  }
): SchedulerDecision {
  const activeGreen = getActiveGreenDirection(currentPhase);

  if (activeGreen === targetDirection) {
    return {
      action: "HOLD",
      targetDirection,
      reason: `${reason}_ALREADY_GREEN`,
      ...extra,
    };
  }

  if (activeGreen && activeGreen !== targetDirection) {
    return {
      action: "START_CLEARANCE",
      clearDirection: activeGreen,
      targetDirection,
      reason,
      ...extra,
    };
  }

  if (isAllRedPhase(currentPhase)) {
    return {
      action: "GRANT_GREEN",
      targetDirection,
      reason,
      ...extra,
    };
  }

  return {
    action: "HOLD",
    targetDirection: null,
    reason: "CLEARANCE_IN_PROGRESS",
    ...extra,
  };
}

export function evaluateNextAction(
  snapshot: JunctionSnapshot,
  now: Date,
  options: EvaluateOptions = {}
): SchedulerDecision {
  // Priority 1: DEGRADED / Controller Fault always dominates
  if (snapshot.controllerStatus !== "ONLINE" || snapshot.mode === "DEGRADED") {
    if (
      snapshot.currentPhase === "FAIL_SAFE_RED" &&
      snapshot.mode === "DEGRADED"
    ) {
      return {
        action: "HOLD",
        targetDirection: null,
        reason: "ALREADY_IN_FAIL_SAFE",
      };
    }

    return {
      action: "ENTER_FAIL_SAFE",
      targetDirection: null,
      reason:
        snapshot.controllerStatus !== "ONLINE"
          ? `CONTROLLER_${snapshot.controllerStatus}`
          : "MODE_DEGRADED",
    };
  }

  // Guard: Do not start a new transition while a clearance sequence is actively running,
  // unless we are explicitly at the end of the 2s ALL_RED clearance window.
  const canGrantFromClearanceAllRed =
    options.readyToGrantFromAllRed === true &&
    (snapshot.currentPhase === "NS_ALL_RED" ||
      snapshot.currentPhase === "EW_ALL_RED");

  if (isClearancePhase(snapshot.currentPhase) && !canGrantFromClearanceAllRed) {
    return {
      action: "HOLD",
      targetDirection: snapshot.targetDirection,
      reason: "CLEARANCE_IN_PROGRESS",
    };
  }

  // Priority 2: EMERGENCY preemption overrides MANUAL and AUTOMATIC
  const emergencyDir = resolveActiveEmergencyDirection(snapshot);
  if (emergencyDir) {
    return routeTowardDirection(
      snapshot.currentPhase,
      emergencyDir,
      "EMERGENCY_PREEMPTION"
    );
  }

  // Priority 3: MANUAL override (with TTL auto-expiration)
  let manualExpired = false;
  if (snapshot.mode === "MANUAL") {
    const isExpired =
      snapshot.manualExpiresAt !== null &&
      now.getTime() >= snapshot.manualExpiresAt.getTime();

    if (isExpired) {
      manualExpired = true;
    } else if (snapshot.manualDirection) {
      return routeTowardDirection(
        snapshot.currentPhase,
        snapshot.manualDirection,
        "MANUAL_OVERRIDE"
      );
    }
  }

  // Priority 4: AUTOMATIC deterministic scoring
  const nsScore = scoreDirection("NORTH_SOUTH", snapshot.activeVehicles, now);
  const ewScore = scoreDirection("EAST_WEST", snapshot.activeVehicles, now);
  const scores: Record<Direction, DirectionScore> = {
    NORTH_SOUTH: nsScore,
    EAST_WEST: ewScore,
  };

  if (nsScore.queueSize === 0 && ewScore.queueSize === 0) {
    return {
      action: "HOLD",
      targetDirection: null,
      reason: "NO_WAITING_VEHICLES",
      manualExpired: manualExpired || undefined,
      scores,
    };
  }

  const activeGreen = getActiveGreenDirection(snapshot.currentPhase);

  if (activeGreen) {
    const opp = opposingDirection(activeGreen);
    const currentScore = scores[activeGreen];
    const opposingScore = scores[opp];

    if (opposingScore.queueSize === 0) {
      return {
        action: "HOLD",
        targetDirection: activeGreen,
        reason: "OPPOSING_QUEUE_EMPTY",
        manualExpired: manualExpired || undefined,
        scores,
      };
    }

    if (currentScore.queueSize === 0) {
      return {
        action: "START_CLEARANCE",
        clearDirection: activeGreen,
        targetDirection: opp,
        reason: "CURRENT_QUEUE_CLEARED",
        manualExpired: manualExpired || undefined,
        scores,
      };
    }

    if (opposingScore.starvationBonus > 0 && currentScore.starvationBonus === 0) {
      return {
        action: "START_CLEARANCE",
        clearDirection: activeGreen,
        targetDirection: opp,
        reason: "STARVATION_PROTECTION_TRIGGERED",
        manualExpired: manualExpired || undefined,
        scores,
      };
    }

    if (opposingScore.total >= currentScore.total + HYSTERESIS_MARGIN) {
      return {
        action: "START_CLEARANCE",
        clearDirection: activeGreen,
        targetDirection: opp,
        reason: "SCORE_EXCEEDED_HYSTERESIS",
        manualExpired: manualExpired || undefined,
        scores,
      };
    }

    return {
      action: "HOLD",
      targetDirection: activeGreen,
      reason: "HOLDING_WITHIN_HYSTERESIS",
      manualExpired: manualExpired || undefined,
      scores,
    };
  }

  // Currently in an ALL_RED phase: grant green to the highest-scoring waiting direction
  let winner: Direction;
  if (nsScore.queueSize > 0 && ewScore.queueSize === 0) {
    winner = "NORTH_SOUTH";
  } else if (ewScore.queueSize > 0 && nsScore.queueSize === 0) {
    winner = "EAST_WEST";
  } else {
    winner = nsScore.total >= ewScore.total ? "NORTH_SOUTH" : "EAST_WEST";
  }

  return {
    action: "GRANT_GREEN",
    targetDirection: winner,
    reason: "AUTOMATIC_HIGHEST_SCORE",
    manualExpired: manualExpired || undefined,
    scores,
  };
}
