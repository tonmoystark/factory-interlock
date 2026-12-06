import { describe, expect, it } from "vitest";
import {
  assertNoConflictingGreens,
  assertValidTransition,
  clearanceAllRedAction,
  clearanceYellowAction,
  evaluateNextAction,
  grantGreenAction,
  HYSTERESIS_MARGIN,
  isClearancePhase,
  phaseToSignals,
  SafetyInvariantError,
  scoreDirection,
  STARVATION_BONUS,
  transitionPhase,
  type ActiveVehicle,
  type JunctionSnapshot,
} from "../src";

const BASE_TIME = new Date("2026-12-06T12:00:00.000Z");

function makeSnapshot(
  overrides: Partial<JunctionSnapshot> = {}
): JunctionSnapshot {
  const activeVehicles = overrides.activeVehicles ?? [];
  return {
    id: "junc_a",
    code: "JUNCTION_A",
    mode: "AUTOMATIC",
    currentPhase: "ALL_RED_IDLE",
    phaseStartedAt: BASE_TIME,
    desiredSignals: { ns: "RED", ew: "RED" },
    actualSignals: { ns: "RED", ew: "RED" },
    nsQueueCount: activeVehicles.filter((v) => v.direction === "NORTH_SOUTH")
      .length,
    ewQueueCount: activeVehicles.filter((v) => v.direction === "EAST_WEST")
      .length,
    nsLastGreenAt: BASE_TIME,
    ewLastGreenAt: BASE_TIME,
    targetDirection: null,
    emergencyDirection: null,
    manualDirection: null,
    manualExpiresAt: null,
    controllerStatus: "ONLINE",
    activeVehicles,
    ...overrides,
  };
}

function makeVehicle(
  overrides: Partial<ActiveVehicle> & {
    vehicleId: string;
    direction: ActiveVehicle["direction"];
  }
): ActiveVehicle {
  return {
    vehicleType: "FORKLIFT",
    arrivedAt: BASE_TIME,
    ...overrides,
  };
}

describe("Hard Safety Invariants", () => {
  it("rejects conflicting GREEN+GREEN and YELLOW+GREEN pairs", () => {
    expect(() =>
      assertNoConflictingGreens({ ns: "GREEN", ew: "GREEN" })
    ).toThrow(SafetyInvariantError);
    expect(() =>
      assertNoConflictingGreens({ ns: "YELLOW", ew: "GREEN" })
    ).toThrow(SafetyInvariantError);
    expect(() =>
      assertNoConflictingGreens({ ns: "GREEN", ew: "YELLOW" })
    ).toThrow(SafetyInvariantError);
    expect(() =>
      assertNoConflictingGreens({ ns: "YELLOW", ew: "YELLOW" })
    ).toThrow(SafetyInvariantError);
  });

  it("permits all safe steady-state signal pairs", () => {
    expect(() =>
      assertNoConflictingGreens({ ns: "GREEN", ew: "RED" })
    ).not.toThrow();
    expect(() =>
      assertNoConflictingGreens({ ns: "RED", ew: "GREEN" })
    ).not.toThrow();
    expect(() =>
      assertNoConflictingGreens({ ns: "YELLOW", ew: "RED" })
    ).not.toThrow();
    expect(() =>
      assertNoConflictingGreens({ ns: "RED", ew: "YELLOW" })
    ).not.toThrow();
    expect(() =>
      assertNoConflictingGreens({ ns: "RED", ew: "RED" })
    ).not.toThrow();
  });

  it("forbids direct GREEN -> GREEN and skipped ALL_RED transitions", () => {
    expect(() => assertValidTransition("NS_GREEN", "EW_GREEN")).toThrow(
      SafetyInvariantError
    );
    expect(() => assertValidTransition("EW_GREEN", "NS_GREEN")).toThrow(
      SafetyInvariantError
    );
    expect(() => assertValidTransition("NS_YELLOW", "EW_GREEN")).toThrow(
      SafetyInvariantError
    );
    expect(() => assertValidTransition("EW_YELLOW", "NS_GREEN")).toThrow(
      SafetyInvariantError
    );
  });
});

describe("Junction FSM (@marianmeres/fsm)", () => {
  it("executes mandatory GREEN -> YELLOW -> ALL_RED -> GREEN clearance sequence", () => {
    const t1 = transitionPhase("ALL_RED_IDLE", grantGreenAction("NORTH_SOUTH"));
    expect(t1.to).toBe("NS_GREEN");
    expect(t1.signals).toEqual({ ns: "GREEN", ew: "RED" });

    const t2 = transitionPhase(t1.to, clearanceYellowAction("NORTH_SOUTH"));
    expect(t2.to).toBe("NS_YELLOW");
    expect(t2.signals).toEqual({ ns: "YELLOW", ew: "RED" });

    const t3 = transitionPhase(t2.to, clearanceAllRedAction("NORTH_SOUTH"));
    expect(t3.to).toBe("NS_ALL_RED");
    expect(t3.signals).toEqual({ ns: "RED", ew: "RED" });

    const t4 = transitionPhase(t3.to, grantGreenAction("EAST_WEST"));
    expect(t4.to).toBe("EW_GREEN");
    expect(t4.signals).toEqual({ ns: "RED", ew: "GREEN" });
  });

  it("blocks direct NS_GREEN -> EW_GREEN action via FSM", () => {
    expect(() => transitionPhase("NS_GREEN", "GRANT_EW")).toThrow(
      SafetyInvariantError
    );
    expect(() => transitionPhase("EW_GREEN", "GRANT_NS")).toThrow(
      SafetyInvariantError
    );
  });

  it("allows mid-clearance emergency reversal from NS_ALL_RED back to NS_GREEN", () => {
    const result = transitionPhase("NS_ALL_RED", "GRANT_NS");
    expect(result.to).toBe("NS_GREEN");
    expect(result.signals).toEqual(phaseToSignals("NS_GREEN"));
  });

  it("allows returning cleanly to ALL_RED_IDLE if queues empty during ALL_RED clearance", () => {
    const nsIdle = transitionPhase("NS_ALL_RED", "RETURN_IDLE");
    expect(nsIdle.to).toBe("ALL_RED_IDLE");
    expect(nsIdle.signals).toEqual({ ns: "RED", ew: "RED" });

    const ewIdle = transitionPhase("EW_ALL_RED", "RETURN_IDLE");
    expect(ewIdle.to).toBe("ALL_RED_IDLE");
  });

  it("supports emergency fail-safe from any state and explicit recovery to ALL_RED_IDLE", () => {
    const failed = transitionPhase("NS_GREEN", "TRIGGER_FAIL_SAFE");
    expect(failed.to).toBe("FAIL_SAFE_RED");
    expect(failed.signals).toEqual({ ns: "RED", ew: "RED" });

    expect(() => transitionPhase("FAIL_SAFE_RED", "GRANT_NS")).toThrow(
      SafetyInvariantError
    );

    const recovered = transitionPhase("FAIL_SAFE_RED", "RECOVER_IDLE");
    expect(recovered.to).toBe("ALL_RED_IDLE");
  });
});

describe("Deterministic Scoring & Scheduler Arbitration", () => {
  it("computes deterministic score and returns 0 wait time for idle corridor", () => {
    const now = new Date(BASE_TIME.getTime() + 120_000);
    const emptyScore = scoreDirection("EAST_WEST", [], now);
    expect(emptyScore.total).toBe(0);
    expect(emptyScore.waitSeconds).toBe(0);
    expect(emptyScore.starvationBonus).toBe(0);

    const vehicles = [
      makeVehicle({
        vehicleId: "TRK-1",
        vehicleType: "TRUCK",
        direction: "NORTH_SOUTH",
        arrivedAt: new Date(BASE_TIME.getTime() + 100_000), // waited 20s
      }),
      makeVehicle({
        vehicleId: "EMP-1",
        vehicleType: "EMPLOYEE_VEHICLE",
        direction: "NORTH_SOUTH",
        arrivedAt: new Date(BASE_TIME.getTime() + 110_000), // waited 10s
      }),
    ];
    // Q=2 -> 20, P=30 (TRUCK), W=20s -> 10, S=0 => 60
    const nsScore = scoreDirection("NORTH_SOUTH", vehicles, now);
    expect(nsScore.queueSize).toBe(2);
    expect(nsScore.maxPriorityWeight).toBe(30);
    expect(nsScore.waitSeconds).toBe(20);
    expect(nsScore.starvationBonus).toBe(0);
    expect(nsScore.total).toBe(60);
  });

  it("triggers starvation protection (W >= 45s) to overcome queue size & hysteresis", () => {
    const now = new Date(BASE_TIME.getTime() + 50_000);
    const snapshot = makeSnapshot({
      currentPhase: "NS_GREEN",
      desiredSignals: { ns: "GREEN", ew: "RED" },
      actualSignals: { ns: "GREEN", ew: "RED" },
      activeVehicles: [
        // 3 recent forklifts on NS (Q=3->30, P=20, W=5s->2.5 => 52.5)
        makeVehicle({
          vehicleId: "F1",
          direction: "NORTH_SOUTH",
          arrivedAt: new Date(now.getTime() - 5_000),
        }),
        makeVehicle({
          vehicleId: "F2",
          direction: "NORTH_SOUTH",
          arrivedAt: new Date(now.getTime() - 4_000),
        }),
        makeVehicle({
          vehicleId: "F3",
          direction: "NORTH_SOUTH",
          arrivedAt: new Date(now.getTime() - 3_000),
        }),
        // 1 starved employee vehicle on EW waiting 46s
        makeVehicle({
          vehicleId: "E1",
          vehicleType: "EMPLOYEE_VEHICLE",
          direction: "EAST_WEST",
          arrivedAt: new Date(now.getTime() - 46_000),
        }),
      ],
    });

    const decision = evaluateNextAction(snapshot, now);
    expect(decision.action).toBe("START_CLEARANCE");
    if (decision.action === "START_CLEARANCE") {
      expect(decision.clearDirection).toBe("NORTH_SOUTH");
      expect(decision.targetDirection).toBe("EAST_WEST");
      expect(decision.reason).toBe("STARVATION_PROTECTION_TRIGGERED");
      expect(decision.scores?.EAST_WEST.starvationBonus).toBe(STARVATION_BONUS);
    }
  });

  it("applies +15 hysteresis margin to prevent green flickering", () => {
    const now = new Date(BASE_TIME.getTime() + 10_000);
    const snapshot = makeSnapshot({
      currentPhase: "NS_GREEN",
      desiredSignals: { ns: "GREEN", ew: "RED" },
      activeVehicles: [
        // NS: 1 forklift waited 10s => 10 + 20 + 5 = 35
        makeVehicle({
          vehicleId: "F1",
          vehicleType: "FORKLIFT",
          direction: "NORTH_SOUTH",
          arrivedAt: BASE_TIME,
        }),
        // EW: 1 truck waited 10s => 10 + 30 + 5 = 45 (diff = +10 < +15 hysteresis)
        makeVehicle({
          vehicleId: "T1",
          vehicleType: "TRUCK",
          direction: "EAST_WEST",
          arrivedAt: BASE_TIME,
        }),
      ],
    });

    expect(HYSTERESIS_MARGIN).toBe(15);
    const decision = evaluateNextAction(snapshot, now);
    expect(decision.action).toBe("HOLD");
    expect(decision.reason).toBe("HOLDING_WITHIN_HYSTERESIS");
  });

  it("preempts MANUAL mode immediately when EMERGENCY arrives on opposing corridor", () => {
    const now = new Date(BASE_TIME.getTime() + 5_000);
    const snapshot = makeSnapshot({
      mode: "EMERGENCY",
      currentPhase: "NS_GREEN",
      desiredSignals: { ns: "GREEN", ew: "RED" },
      manualDirection: "NORTH_SOUTH",
      manualExpiresAt: new Date(BASE_TIME.getTime() + 60_000),
      emergencyDirection: "EAST_WEST",
      activeVehicles: [
        makeVehicle({
          vehicleId: "AMB-1",
          vehicleType: "EMERGENCY",
          direction: "EAST_WEST",
          arrivedAt: now,
        }),
      ],
    });

    const decision = evaluateNextAction(snapshot, now);
    expect(decision.action).toBe("START_CLEARANCE");
    if (decision.action === "START_CLEARANCE") {
      expect(decision.clearDirection).toBe("NORTH_SOUTH");
      expect(decision.targetDirection).toBe("EAST_WEST");
      expect(decision.reason).toBe("EMERGENCY_PREEMPTION");
    }
  });

  it("uses FIFO arbitration when EMERGENCY vehicles are present on both corridors", () => {
    const now = new Date(BASE_TIME.getTime() + 10_000);
    const snapshot = makeSnapshot({
      mode: "EMERGENCY",
      currentPhase: "NS_GREEN",
      desiredSignals: { ns: "GREEN", ew: "RED" },
      emergencyDirection: "NORTH_SOUTH",
      activeVehicles: [
        makeVehicle({
          vehicleId: "AMB-NS",
          vehicleType: "EMERGENCY",
          direction: "NORTH_SOUTH",
          arrivedAt: new Date(BASE_TIME.getTime() + 1_000),
        }),
        makeVehicle({
          vehicleId: "AMB-EW",
          vehicleType: "EMERGENCY",
          direction: "EAST_WEST",
          arrivedAt: new Date(BASE_TIME.getTime() + 5_000),
        }),
      ],
    });

    // Holds NS until AMB-NS clears instead of thrashing
    const decision = evaluateNextAction(snapshot, now);
    expect(decision.action).toBe("HOLD");
    expect(decision.targetDirection).toBe("NORTH_SOUTH");
  });

  it("expires MANUAL mode automatically once manualExpiresAt is reached", () => {
    const expiredAt = new Date(BASE_TIME.getTime() + 60_000);
    const now = new Date(BASE_TIME.getTime() + 61_000);

    const snapshot = makeSnapshot({
      mode: "MANUAL",
      currentPhase: "NS_GREEN",
      desiredSignals: { ns: "GREEN", ew: "RED" },
      manualDirection: "NORTH_SOUTH",
      manualExpiresAt: expiredAt,
      activeVehicles: [
        makeVehicle({
          vehicleId: "T-EW",
          vehicleType: "TRUCK",
          direction: "EAST_WEST",
          arrivedAt: BASE_TIME,
        }),
      ],
    });

    const decision = evaluateNextAction(snapshot, now);
    expect(decision.action).toBe("START_CLEARANCE");
    if (decision.action === "START_CLEARANCE") {
      expect(decision.manualExpired).toBe(true);
      expect(decision.targetDirection).toBe("EAST_WEST");
    }
  });

  it("holds during active clearance and grants green once readyToGrantFromAllRed is true", () => {
    const snapshot = makeSnapshot({
      mode: "EMERGENCY",
      currentPhase: "NS_ALL_RED",
      emergencyDirection: "NORTH_SOUTH",
      activeVehicles: [
        makeVehicle({
          vehicleId: "AMB-NS",
          vehicleType: "EMERGENCY",
          direction: "NORTH_SOUTH",
          arrivedAt: BASE_TIME,
        }),
      ],
    });

    expect(isClearancePhase("NS_ALL_RED")).toBe(true);
    expect(evaluateNextAction(snapshot, BASE_TIME).action).toBe("HOLD");

    const ready = evaluateNextAction(snapshot, BASE_TIME, {
      readyToGrantFromAllRed: true,
    });
    expect(ready.action).toBe("GRANT_GREEN");
    expect(ready.targetDirection).toBe("NORTH_SOUTH");
  });

  it("forces ENTER_FAIL_SAFE when controller is OFFLINE or TIMEOUT", () => {
    const snapshot = makeSnapshot({
      mode: "EMERGENCY",
      currentPhase: "NS_GREEN",
      controllerStatus: "OFFLINE",
      emergencyDirection: "NORTH_SOUTH",
    });

    const decision = evaluateNextAction(snapshot, BASE_TIME);
    expect(decision.action).toBe("ENTER_FAIL_SAFE");
  });
});
