export type JunctionMode = "AUTOMATIC" | "MANUAL" | "EMERGENCY" | "DEGRADED";

export type Direction = "NORTH_SOUTH" | "EAST_WEST";

export type SignalColor = "RED" | "YELLOW" | "GREEN";

export type SignalPhase =
  | "ALL_RED_IDLE"
  | "NS_GREEN"
  | "NS_YELLOW"
  | "NS_ALL_RED"
  | "EW_GREEN"
  | "EW_YELLOW"
  | "EW_ALL_RED"
  | "FAIL_SAFE_RED";

export type VehicleType =
  | "EMERGENCY"
  | "TRUCK"
  | "FORKLIFT"
  | "EMPLOYEE_VEHICLE";

export type ControllerStatus = "ONLINE" | "OFFLINE" | "TIMEOUT";

export type SimulatorMode = "AUTO_ACK" | "DELAYED_ACK" | "NACK" | "OFFLINE";

export type FsmAction =
  | "GRANT_NS"
  | "GRANT_EW"
  | "CLEAR_NS_YELLOW"
  | "CLEAR_NS_ALL_RED"
  | "CLEAR_EW_YELLOW"
  | "CLEAR_EW_ALL_RED"
  | "RETURN_IDLE"
  | "TRIGGER_FAIL_SAFE"
  | "RECOVER_IDLE";

export interface SignalPair {
  ns: SignalColor;
  ew: SignalColor;
}

export interface ActiveVehicle {
  vehicleId: string;
  vehicleType: VehicleType;
  direction: Direction;
  arrivedAt: Date;
}

export interface JunctionSnapshot {
  id: string;
  code: string;
  mode: JunctionMode;
  currentPhase: SignalPhase;
  phaseStartedAt: Date;
  desiredSignals: SignalPair;
  actualSignals: SignalPair;
  nsQueueCount: number;
  ewQueueCount: number;
  nsLastGreenAt: Date;
  ewLastGreenAt: Date;
  targetDirection: Direction | null;
  emergencyDirection: Direction | null;
  manualDirection: Direction | null;
  manualExpiresAt: Date | null;
  controllerStatus: ControllerStatus;
  activeVehicles: ActiveVehicle[];
}

export interface DirectionScore {
  direction: Direction;
  queueSize: number;
  maxPriorityWeight: number;
  waitSeconds: number;
  starvationBonus: number;
  total: number;
}

export type SchedulerDecision =
  | {
      action: "HOLD";
      targetDirection: Direction | null;
      reason: string;
      manualExpired?: boolean;
      scores?: Record<Direction, DirectionScore>;
    }
  | {
      action: "ENTER_FAIL_SAFE";
      targetDirection: null;
      reason: string;
    }
  | {
      action: "START_CLEARANCE";
      clearDirection: Direction;
      targetDirection: Direction;
      reason: string;
      manualExpired?: boolean;
      scores?: Record<Direction, DirectionScore>;
    }
  | {
      action: "GRANT_GREEN";
      targetDirection: Direction;
      reason: string;
      manualExpired?: boolean;
      scores?: Record<Direction, DirectionScore>;
    };
