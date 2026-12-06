import type {
  ControllerStatus,
  Direction,
  JunctionMode,
  SignalColor,
  SignalPhase,
  SimulatorMode,
  VehicleType,
} from "@/packages/domain/src";

export interface VehiclePresenceDTO {
  id: string;
  junctionId: string;
  vehicleId: string;
  vehicleType: VehicleType;
  direction: Direction;
  isPresent: boolean;
  lastSequenceNo: number;
  arrivedAt: string | null;
  clearedAt: string | null;
  updatedAt: string;
}

export interface JunctionDTO {
  id: string;
  code: string;
  name: string;
  mode: JunctionMode;
  currentPhase: SignalPhase;
  phaseStartedAt: string;
  desiredNsSignal: SignalColor;
  desiredEwSignal: SignalColor;
  actualNsSignal: SignalColor;
  actualEwSignal: SignalColor;
  nsQueueCount: number;
  ewQueueCount: number;
  nsLastGreenAt: string;
  ewLastGreenAt: string;
  targetDirection: Direction | null;
  emergencyDirection: Direction | null;
  manualDirection: Direction | null;
  manualExpiresAt: string | null;
  controllerStatus: ControllerStatus;
  simulatorMode: SimulatorMode;
  simulatorDelayMs: number;
  pendingCommandId: string | null;
  degradedReason: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  vehicleStates: VehiclePresenceDTO[];
}

export interface ControllerCommandDTO {
  id: string;
  junctionId: string;
  desiredNsSignal: SignalColor;
  desiredEwSignal: SignalColor;
  actualNsSignal: SignalColor | null;
  actualEwSignal: SignalColor | null;
  status: "PENDING" | "ACK" | "NACK" | "TIMEOUT";
  reason: string;
  dispatchedAt: string;
  respondedAt: string | null;
}

export interface AuditLogDTO {
  id: string;
  junctionId: string;
  eventType: string;
  direction: Direction | null;
  mode: JunctionMode;
  desiredState: { ns: SignalColor; ew: SignalColor };
  actualState: { ns: SignalColor; ew: SignalColor };
  reason: string;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export interface AuditHistoryFilters {
  eventType: string;
  direction: string;
  mode: string;
  limit: number;
}

export interface StressTestItemResult {
  label: string;
  endpoint: string;
  status: number;
  ok: boolean;
  detail: string;
  durationMs: number;
}

export interface StressTestReport {
  ranAt: string;
  beforeVersion: number;
  afterVersion: number | null;
  totalDurationMs: number;
  has5xx: boolean;
  items: StressTestItemResult[];
}
