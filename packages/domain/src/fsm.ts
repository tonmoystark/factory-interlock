import { FSM } from "@marianmeres/fsm";
import {
  assertNoConflictingGreens,
  assertValidTransition,
  phaseToSignals,
  SafetyInvariantError,
} from "./invariants";
import type { Direction, FsmAction, SignalPair, SignalPhase } from "./types";

export interface PhaseTransitionResult {
  from: SignalPhase;
  to: SignalPhase;
  signals: SignalPair;
}

export function createJunctionFsm(
  initialPhase: SignalPhase = "ALL_RED_IDLE"
): FSM<SignalPhase, FsmAction> {
  return new FSM<SignalPhase, FsmAction>({
    initial: initialPhase,
    logger: {
      debug: () => {},
      log: () => {},
      warn: () => {},
      error: () => {},
    },
    states: {
      ALL_RED_IDLE: {
        on: {
          GRANT_NS: "NS_GREEN",
          GRANT_EW: "EW_GREEN",
          TRIGGER_FAIL_SAFE: "FAIL_SAFE_RED",
        },
      },
      NS_GREEN: {
        on: {
          CLEAR_NS_YELLOW: "NS_YELLOW",
          TRIGGER_FAIL_SAFE: "FAIL_SAFE_RED",
        },
      },
      NS_YELLOW: {
        on: {
          CLEAR_NS_ALL_RED: "NS_ALL_RED",
          TRIGGER_FAIL_SAFE: "FAIL_SAFE_RED",
        },
      },
      NS_ALL_RED: {
        on: {
          GRANT_NS: "NS_GREEN",
          GRANT_EW: "EW_GREEN",
          RETURN_IDLE: "ALL_RED_IDLE",
          TRIGGER_FAIL_SAFE: "FAIL_SAFE_RED",
        },
      },
      EW_GREEN: {
        on: {
          CLEAR_EW_YELLOW: "EW_YELLOW",
          TRIGGER_FAIL_SAFE: "FAIL_SAFE_RED",
        },
      },
      EW_YELLOW: {
        on: {
          CLEAR_EW_ALL_RED: "EW_ALL_RED",
          TRIGGER_FAIL_SAFE: "FAIL_SAFE_RED",
        },
      },
      EW_ALL_RED: {
        on: {
          GRANT_NS: "NS_GREEN",
          GRANT_EW: "EW_GREEN",
          RETURN_IDLE: "ALL_RED_IDLE",
          TRIGGER_FAIL_SAFE: "FAIL_SAFE_RED",
        },
      },
      FAIL_SAFE_RED: {
        on: {
          RECOVER_IDLE: "ALL_RED_IDLE",
          TRIGGER_FAIL_SAFE: "FAIL_SAFE_RED",
        },
      },
    },
  });
}

export function transitionPhase(
  currentPhase: SignalPhase,
  action: FsmAction
): PhaseTransitionResult {
  const fsm = createJunctionFsm(currentPhase);
  let nextPhase: SignalPhase | null = null;

  try {
    nextPhase = fsm.transition(action, undefined, false);
  } catch (err) {
    throw new SafetyInvariantError(
      "FSM_TRANSITION_REJECTED",
      err instanceof Error
        ? err.message
        : `Action ${action} is not permitted from phase ${currentPhase}`
    );
  }

  if (nextPhase === null) {
    throw new SafetyInvariantError(
      "FSM_TRANSITION_REJECTED",
      `Action ${action} is not permitted from phase ${currentPhase}`
    );
  }

  assertValidTransition(currentPhase, nextPhase);
  const signals = phaseToSignals(nextPhase);
  assertNoConflictingGreens(signals);

  return {
    from: currentPhase,
    to: nextPhase,
    signals,
  };
}

export function grantGreenAction(direction: Direction): FsmAction {
  return direction === "NORTH_SOUTH" ? "GRANT_NS" : "GRANT_EW";
}

export function clearanceYellowAction(direction: Direction): FsmAction {
  return direction === "NORTH_SOUTH" ? "CLEAR_NS_YELLOW" : "CLEAR_EW_YELLOW";
}

export function clearanceAllRedAction(direction: Direction): FsmAction {
  return direction === "NORTH_SOUTH" ? "CLEAR_NS_ALL_RED" : "CLEAR_EW_ALL_RED";
}
