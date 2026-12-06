import type {
  Direction,
  SignalColor,
  SimulatorMode,
  VehicleType,
} from "@/packages/domain/src";
import type {
  AuditLogDTO,
  ControllerCommandDTO,
  JunctionDTO,
} from "./frontend-types";

export class ApiError extends Error {
  public readonly status: number;
  public readonly details?: unknown;

  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
  }
}

async function requestJson<T>(
  input: string,
  init?: RequestInit
): Promise<{ status: number; data: T }> {
  let res: Response;
  try {
    res = await fetch(input, {
      cache: "no-store",
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
  } catch (err) {
    throw new ApiError(
      0,
      err instanceof Error
        ? `Backend unreachable: ${err.message}`
        : "Backend unreachable"
    );
  }

  let body: unknown = null;
  const text = await res.text();
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = { error: text };
    }
  }

  if (!res.ok) {
    const errObj =
      typeof body === "object" && body !== null
        ? (body as { error?: string; details?: unknown })
        : {};
    throw new ApiError(
      res.status,
      errObj.error ?? `Request failed (${res.status})`,
      errObj.details
    );
  }

  return { status: res.status, data: body as T };
}

export async function fetchJunctions(): Promise<JunctionDTO[]> {
  const { data } = await requestJson<{ junctions: JunctionDTO[] }>(
    "/api/junctions"
  );
  return data.junctions;
}

export async function createJunction(payload: {
  code: string;
  name: string;
}): Promise<JunctionDTO> {
  const { data } = await requestJson<{ junction: JunctionDTO }>(
    "/api/junctions",
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
  return data.junction;
}

export async function fetchJunctionDetail(idOrCode: string): Promise<{
  junction: JunctionDTO;
  recentCommands: ControllerCommandDTO[];
}> {
  const { data } = await requestJson<{
    junction: JunctionDTO;
    recentCommands: ControllerCommandDTO[];
  }>(`/api/junctions/${encodeURIComponent(idOrCode)}`);
  return data;
}

export interface TelemetryPayload {
  event_id: string;
  junction_id: string;
  event_type: "VEHICLE_ARRIVED" | "VEHICLE_CLEARED";
  vehicle_id: string;
  vehicle_type: VehicleType;
  direction: Direction;
  sequence_no: number;
  timestamp: string;
}

export async function sendTelemetryEvent(payload: TelemetryPayload): Promise<{
  httpStatus: number;
  status: string;
  idempotent: boolean;
  junction: JunctionDTO;
}> {
  const { status, data } = await requestJson<{
    status: string;
    idempotent: boolean;
    junction: JunctionDTO;
  }>("/api/telemetry/events", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return { httpStatus: status, ...data };
}

export type OperatorCommandPayload =
  | {
      command: "MANUAL_GREEN_REQUEST";
      direction: Direction;
      operator_id?: string;
      ttl_seconds?: number;
    }
  | {
      command: "RETURN_TO_AUTOMATIC";
      operator_id?: string;
    }
  | {
      command: "RESET_DEGRADED";
      operator_id?: string;
    };

export async function sendOperatorCommand(
  idOrCode: string,
  payload: OperatorCommandPayload
): Promise<{
  httpStatus: number;
  status: string;
  message: string;
  junction: JunctionDTO;
}> {
  const { status, data } = await requestJson<{
    status: string;
    message: string;
    junction: JunctionDTO;
  }>(`/api/junctions/${encodeURIComponent(idOrCode)}/commands`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return { httpStatus: status, ...data };
}

export type ControllerAckPayload =
  | {
      junction_id: string;
      simulator_mode: SimulatorMode;
      delay_ms?: number;
    }
  | {
      junction_id: string;
      command_id?: string;
      status: "ACK" | "NACK" | "OFFLINE" | "DELAYED_ACK";
      actual_ns_signal?: SignalColor;
      actual_ew_signal?: SignalColor;
      delay_ms?: number;
      reason?: string;
    };

export async function sendControllerAck(payload: ControllerAckPayload): Promise<{
  httpStatus: number;
  status: string;
  junction: JunctionDTO;
}> {
  const { status, data } = await requestJson<{
    status: string;
    junction: JunctionDTO;
  }>("/api/controller/ack", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return { httpStatus: status, ...data };
}

export async function fetchAuditHistory(
  idOrCode: string,
  filters: {
    eventType?: string;
    direction?: string;
    mode?: string;
    limit?: number;
  }
): Promise<{
  junctionId: string;
  junctionCode: string;
  count: number;
  logs: AuditLogDTO[];
}> {
  const params = new URLSearchParams();
  if (filters.eventType && filters.eventType !== "ALL") {
    params.set("eventType", filters.eventType);
  }
  if (filters.direction && filters.direction !== "ALL") {
    params.set("direction", filters.direction);
  }
  if (filters.mode && filters.mode !== "ALL") {
    params.set("mode", filters.mode);
  }
  if (filters.limit) {
    params.set("limit", String(filters.limit));
  }

  const query = params.toString();
  const url = `/api/junctions/${encodeURIComponent(idOrCode)}/history${
    query ? `?${query}` : ""
  }`;
  const { data } = await requestJson<{
    junctionId: string;
    junctionCode: string;
    count: number;
    logs: AuditLogDTO[];
  }>(url);
  return data;
}
