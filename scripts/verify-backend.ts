import assert from "node:assert/strict";

const BASE_URL = process.env.VERIFY_BASE_URL ?? "http://localhost:3000";

interface JunctionDTO {
  id: string;
  code: string;
  name: string;
  mode: "AUTOMATIC" | "MANUAL" | "EMERGENCY" | "DEGRADED";
  currentPhase: string;
  desiredNsSignal: "RED" | "YELLOW" | "GREEN";
  desiredEwSignal: "RED" | "YELLOW" | "GREEN";
  actualNsSignal: "RED" | "YELLOW" | "GREEN";
  actualEwSignal: "RED" | "YELLOW" | "GREEN";
  nsQueueCount: number;
  ewQueueCount: number;
  controllerStatus: "ONLINE" | "OFFLINE" | "TIMEOUT";
  simulatorMode: "AUTO_ACK" | "DELAYED_ACK" | "NACK" | "OFFLINE";
  pendingCommandId: string | null;
  manualDirection: "NORTH_SOUTH" | "EAST_WEST" | null;
  degradedReason: string | null;
  version: number;
}

interface AuditLogDTO {
  id: string;
  eventType: string;
  direction: string | null;
  mode: string;
  reason: string;
  createdAt: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function api<T = unknown>(
  path: string,
  init?: RequestInit
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    // plain text
  }
  return { status: res.status, data: data as T };
}

async function getJunction(idOrCode: string): Promise<JunctionDTO> {
  const { status, data } = await api<{ junction: JunctionDTO }>(
    `/api/junctions/${idOrCode}`
  );
  assert.equal(status, 200, `Expected 200 getting junction ${idOrCode}`);
  return data.junction;
}

async function waitForJunction(
  idOrCode: string,
  predicate: (j: JunctionDTO) => boolean,
  timeoutMs: number,
  description: string
): Promise<JunctionDTO> {
  const deadline = Date.now() + timeoutMs;
  let last: JunctionDTO | null = null;
  while (Date.now() < deadline) {
    last = await getJunction(idOrCode);
    if (predicate(last)) return last;
    await sleep(300);
  }
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for: ${description}. Last state: ${JSON.stringify(
      last
        ? {
            mode: last.mode,
            phase: last.currentPhase,
            desired: [last.desiredNsSignal, last.desiredEwSignal],
            actual: [last.actualNsSignal, last.actualEwSignal],
            queues: [last.nsQueueCount, last.ewQueueCount],
            controllerStatus: last.controllerStatus,
            degradedReason: last.degradedReason,
          }
        : null
    )}`
  );
}

async function sendTelemetry(params: {
  event_id: string;
  junction_id: string;
  event_type: "VEHICLE_ARRIVED" | "VEHICLE_CLEARED";
  vehicle_id: string;
  vehicle_type: "EMERGENCY" | "TRUCK" | "FORKLIFT" | "EMPLOYEE_VEHICLE";
  direction: "NORTH_SOUTH" | "EAST_WEST";
  sequence_no: number;
  timestamp?: string;
}) {
  return api<{ status: string; idempotent: boolean; junction: JunctionDTO }>(
    "/api/telemetry/events",
    {
      method: "POST",
      body: JSON.stringify({
        ...params,
        timestamp: params.timestamp ?? new Date().toISOString(),
      }),
    }
  );
}

async function verifySseSnapshot(idOrCode: string): Promise<void> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`${BASE_URL}/api/junctions/${idOrCode}/stream`, {
      signal: controller.signal,
    });
    assert.equal(res.status, 200, "SSE stream should return 200");
    assert.ok(
      res.headers.get("content-type")?.includes("text/event-stream"),
      "SSE stream should have text/event-stream content-type"
    );
    const reader = res.body?.getReader();
    assert.ok(reader, "SSE stream should have readable body");
    const { value } = await reader.read();
    const chunk = new TextDecoder().decode(value);
    assert.ok(
      chunk.includes("event: state_update") && chunk.includes("data: "),
      `Expected SSE state_update event, got: ${chunk}`
    );
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

async function main() {
  const runId = Date.now().toString(36).toUpperCase();
  const code = `VERIFY_${runId}`;
  console.log(`\n=== Phase 6 Backend E2E Verification (${code}) ===\n`);

  // 0. Dynamic Junction Creation + SSE check
  const createRes = await api<{ junction: JunctionDTO }>("/api/junctions", {
    method: "POST",
    body: JSON.stringify({ code, name: `Verification Junction ${runId}` }),
  });
  assert.equal(createRes.status, 201, "POST /api/junctions should return 201");
  assert.equal(createRes.data.junction.currentPhase, "ALL_RED_IDLE");
  await verifySseSnapshot(code);
  console.log("✔ [0] Dynamic junction creation & SSE state_update stream verified");

  // 1. Malformed Payload, Idempotency & Out-of-Order Queue Safety
  const badRes = await api("/api/telemetry/events", {
    method: "POST",
    body: JSON.stringify({ event_id: "", sequence_no: -5 }),
  });
  assert.equal(badRes.status, 400, "Malformed payload must return 400");

  const evt1 = `evt_${runId}_1`;
  const arriveTruck = await sendTelemetry({
    event_id: evt1,
    junction_id: code,
    event_type: "VEHICLE_ARRIVED",
    vehicle_id: "TRUCK-1",
    vehicle_type: "TRUCK",
    direction: "NORTH_SOUTH",
    sequence_no: 1,
  });
  assert.equal(arriveTruck.status, 200);
  assert.equal(arriveTruck.data.status, "processed");
  assert.equal(arriveTruck.data.junction.nsQueueCount, 1);

  const dupTruck = await sendTelemetry({
    event_id: evt1,
    junction_id: code,
    event_type: "VEHICLE_ARRIVED",
    vehicle_id: "TRUCK-1",
    vehicle_type: "TRUCK",
    direction: "NORTH_SOUTH",
    sequence_no: 1,
  });
  assert.equal(dupTruck.status, 200);
  assert.equal(dupTruck.data.status, "duplicate_ignored");
  assert.equal(dupTruck.data.idempotent, true);

  // Out-of-order VEHICLE_CLEARED (seq 2) before VEHICLE_ARRIVED (seq 1) for FORK-9
  const oooClear = await sendTelemetry({
    event_id: `evt_${runId}_ooo_clear`,
    junction_id: code,
    event_type: "VEHICLE_CLEARED",
    vehicle_id: "FORK-9",
    vehicle_type: "FORKLIFT",
    direction: "NORTH_SOUTH",
    sequence_no: 2,
  });
  assert.equal(oooClear.status, 200);
  assert.equal(
    oooClear.data.junction.nsQueueCount,
    1,
    "Out-of-order clear for FORK-9 must NOT decrement TRUCK-1's queue count"
  );

  const staleArrive = await sendTelemetry({
    event_id: `evt_${runId}_ooo_arrive`,
    junction_id: code,
    event_type: "VEHICLE_ARRIVED",
    vehicle_id: "FORK-9",
    vehicle_type: "FORKLIFT",
    direction: "NORTH_SOUTH",
    sequence_no: 1,
  });
  assert.equal(staleArrive.status, 200);
  assert.equal(staleArrive.data.status, "stale_ignored");
  assert.equal(staleArrive.data.junction.nsQueueCount, 1);
  console.log(
    "✔ [1] Validation (400), event_id idempotency, and out-of-order sequence_no safety verified"
  );

  // Wait for NS_GREEN + PLC ACK from Inngest
  const nsGreen = await waitForJunction(
    code,
    (j) =>
      j.currentPhase === "NS_GREEN" &&
      j.desiredNsSignal === "GREEN" &&
      j.actualNsSignal === "GREEN",
    15_000,
    "NS_GREEN confirmed by PLC ACK"
  );
  assert.equal(nsGreen.actualEwSignal, "RED");

  // 2. Mandatory Clearance Sequence Timing (5s YELLOW -> 2s ALL_RED -> EW_GREEN)
  await sendTelemetry({
    event_id: `evt_${runId}_clear_t1`,
    junction_id: code,
    event_type: "VEHICLE_CLEARED",
    vehicle_id: "TRUCK-1",
    vehicle_type: "TRUCK",
    direction: "NORTH_SOUTH",
    sequence_no: 2,
  });

  const switchStart = Date.now();
  await sendTelemetry({
    event_id: `evt_${runId}_arrive_ew`,
    junction_id: code,
    event_type: "VEHICLE_ARRIVED",
    vehicle_id: "TRUCK-EW-1",
    vehicle_type: "TRUCK",
    direction: "EAST_WEST",
    sequence_no: 1,
  });

  await waitForJunction(
    code,
    (j) => j.currentPhase === "NS_YELLOW" && j.actualNsSignal === "YELLOW",
    12_000,
    "NS_YELLOW clearance started and ACKed"
  );

  const ewGreen = await waitForJunction(
    code,
    (j) =>
      j.currentPhase === "EW_GREEN" &&
      j.desiredEwSignal === "GREEN" &&
      j.actualEwSignal === "GREEN",
    25_000,
    "EW_GREEN granted and ACKed after 5s YELLOW + 2s ALL_RED"
  );
  const elapsedMs = Date.now() - switchStart;
  assert.ok(
    elapsedMs >= 6500,
    `Clearance must take >= ~7s (5s YELLOW + 2s ALL_RED), took ${elapsedMs}ms`
  );
  assert.equal(ewGreen.actualNsSignal, "RED");
  console.log(
    `✔ [2] Mandatory clearance sequence (NS_GREEN -> NS_YELLOW 5s -> NS_ALL_RED 2s -> EW_GREEN) verified in ${(elapsedMs / 1000).toFixed(1)}s`
  );

  // 3. Emergency Preemption Overriding MANUAL Mode + 409 Guard
  const manualRes = await api(`/api/junctions/${code}/commands`, {
    method: "POST",
    body: JSON.stringify({
      command: "MANUAL_GREEN_REQUEST",
      direction: "EAST_WEST",
      operator_id: "OP-VERIFY",
      ttl_seconds: 30,
    }),
  });
  assert.equal(manualRes.status, 202);

  await sendTelemetry({
    event_id: `evt_${runId}_emg_ns`,
    junction_id: code,
    event_type: "VEHICLE_ARRIVED",
    vehicle_id: "AMB-1",
    vehicle_type: "EMERGENCY",
    direction: "NORTH_SOUTH",
    sequence_no: 1,
  });

  // Conflicting manual command during EMERGENCY must be rejected with 409
  const conflictRes = await api(`/api/junctions/${code}/commands`, {
    method: "POST",
    body: JSON.stringify({
      command: "MANUAL_GREEN_REQUEST",
      direction: "EAST_WEST",
    }),
  });
  assert.equal(conflictRes.status, 409, "Manual command during EMERGENCY must return 409");

  await waitForJunction(
    code,
    (j) =>
      j.mode === "EMERGENCY" &&
      j.currentPhase === "NS_GREEN" &&
      j.actualNsSignal === "GREEN",
    25_000,
    "EMERGENCY preempted MANUAL and granted NS_GREEN"
  );

  // Clear emergency and EW truck
  await sendTelemetry({
    event_id: `evt_${runId}_emg_ns_clear`,
    junction_id: code,
    event_type: "VEHICLE_CLEARED",
    vehicle_id: "AMB-1",
    vehicle_type: "EMERGENCY",
    direction: "NORTH_SOUTH",
    sequence_no: 2,
  });
  await sendTelemetry({
    event_id: `evt_${runId}_clear_ew`,
    junction_id: code,
    event_type: "VEHICLE_CLEARED",
    vehicle_id: "TRUCK-EW-1",
    vehicle_type: "TRUCK",
    direction: "EAST_WEST",
    sequence_no: 2,
  });
  console.log(
    "✔ [3] EMERGENCY preemption over MANUAL mode & 409 conflict guard verified"
  );

  // Wait for post-emergency phase to settle (NS_GREEN, EW_GREEN, or ALL_RED_IDLE)
  let settled = await waitForJunction(
    code,
    (j) =>
      j.currentPhase === "NS_GREEN" ||
      j.currentPhase === "EW_GREEN" ||
      j.currentPhase === "ALL_RED_IDLE",
    25_000,
    "Settled steady phase before fail-safe test"
  );

  // If settled in ALL_RED_IDLE, bring up a GREEN signal first so OFFLINE visibly diverges desired vs actual
  if (settled.currentPhase === "ALL_RED_IDLE") {
    await sendTelemetry({
      event_id: `evt_${runId}_prefailsafe`,
      junction_id: code,
      event_type: "VEHICLE_ARRIVED",
      vehicle_id: "PRE-FS-1",
      vehicle_type: "FORKLIFT",
      direction: "NORTH_SOUTH",
      sequence_no: 1,
    });
    settled = await waitForJunction(
      code,
      (j) => j.currentPhase === "NS_GREEN" && j.actualNsSignal === "GREEN",
      15_000,
      "NS_GREEN active before OFFLINE fail-safe divergence test"
    );
    await sendTelemetry({
      event_id: `evt_${runId}_prefailsafe_clear`,
      junction_id: code,
      event_type: "VEHICLE_CLEARED",
      vehicle_id: "PRE-FS-1",
      vehicle_type: "FORKLIFT",
      direction: "NORTH_SOUTH",
      sequence_no: 2,
    });
  }

  // 4. Fail-Safe Divergence (OFFLINE + NACK) & Controlled Recovery
  const offlineRes = await api<{ junction: JunctionDTO }>(
    "/api/controller/ack",
    {
      method: "POST",
      body: JSON.stringify({
        junction_id: code,
        simulator_mode: "OFFLINE",
      }),
    }
  );
  assert.equal(offlineRes.status, 200);
  const degraded = offlineRes.data.junction;
  assert.equal(degraded.mode, "DEGRADED");
  assert.equal(degraded.currentPhase, "FAIL_SAFE_RED");
  assert.equal(degraded.desiredNsSignal, "RED");
  assert.equal(degraded.desiredEwSignal, "RED");
  assert.ok(
    degraded.actualNsSignal === "GREEN" || degraded.actualEwSignal === "GREEN",
    "actual signal must preserve prior confirmed GREEN to show desired-vs-actual divergence"
  );

  // RESET_DEGRADED must fail with 409 while still OFFLINE
  const badReset = await api(`/api/junctions/${code}/commands`, {
    method: "POST",
    body: JSON.stringify({ command: "RESET_DEGRADED" }),
  });
  assert.equal(badReset.status, 409, "RESET_DEGRADED while OFFLINE must return 409");

  // Restore simulator to AUTO_ACK and execute RESET_DEGRADED
  const restoreRes = await api("/api/controller/ack", {
    method: "POST",
    body: JSON.stringify({
      junction_id: code,
      simulator_mode: "AUTO_ACK",
      delay_ms: 150,
    }),
  });
  assert.equal(restoreRes.status, 200);

  const resetRes = await api<{ junction: JunctionDTO }>(
    `/api/junctions/${code}/commands`,
    {
      method: "POST",
      body: JSON.stringify({ command: "RESET_DEGRADED" }),
    }
  );
  assert.equal(resetRes.status, 202);
  assert.equal(resetRes.data.junction.mode, "AUTOMATIC");
  assert.equal(resetRes.data.junction.currentPhase, "ALL_RED_IDLE");
  console.log(
    "✔ [4] DEGRADED desired-vs-actual divergence, OFFLINE reset gate (409), and RESET_DEGRADED recovery verified"
  );

  // 5. Automatic Manual TTL Expiration Timer (zero follow-up telemetry)
  const shortManual = await api(`/api/junctions/${code}/commands`, {
    method: "POST",
    body: JSON.stringify({
      command: "MANUAL_GREEN_REQUEST",
      direction: "NORTH_SOUTH",
      ttl_seconds: 5,
    }),
  });
  assert.equal(shortManual.status, 202);

  await waitForJunction(
    code,
    (j) => j.mode === "AUTOMATIC" && j.manualDirection === null,
    20_000,
    "MANUAL override auto-expired back to AUTOMATIC without new telemetry"
  );
  console.log("✔ [5] Automatic MANUAL TTL expiration timer verified");

  // 6. Burst Concurrency Stress Test (6 simultaneous requests via Promise.all)
  const beforeBurst = await getJunction(code);
  const burstResponses = await Promise.all([
    sendTelemetry({
      event_id: `evt_${runId}_burst_1`,
      junction_id: code,
      event_type: "VEHICLE_ARRIVED",
      vehicle_id: "BURST-T1",
      vehicle_type: "TRUCK",
      direction: "NORTH_SOUTH",
      sequence_no: 1,
    }),
    sendTelemetry({
      event_id: `evt_${runId}_burst_2`,
      junction_id: code,
      event_type: "VEHICLE_ARRIVED",
      vehicle_id: "BURST-F1",
      vehicle_type: "FORKLIFT",
      direction: "EAST_WEST",
      sequence_no: 1,
    }),
    sendTelemetry({
      event_id: `evt_${runId}_burst_3`,
      junction_id: code,
      event_type: "VEHICLE_ARRIVED",
      vehicle_id: "BURST-F2",
      vehicle_type: "FORKLIFT",
      direction: "EAST_WEST",
      sequence_no: 1,
    }),
    sendTelemetry({
      event_id: `evt_${runId}_burst_4`,
      junction_id: code,
      event_type: "VEHICLE_ARRIVED",
      vehicle_id: "BURST-E1",
      vehicle_type: "EMPLOYEE_VEHICLE",
      direction: "NORTH_SOUTH",
      sequence_no: 1,
    }),
    sendTelemetry({
      event_id: `evt_${runId}_burst_emg`,
      junction_id: code,
      event_type: "VEHICLE_ARRIVED",
      vehicle_id: "BURST-AMB",
      vehicle_type: "EMERGENCY",
      direction: "EAST_WEST",
      sequence_no: 1,
    }),
    api(`/api/junctions/${code}/commands`, {
      method: "POST",
      body: JSON.stringify({
        command: "MANUAL_GREEN_REQUEST",
        direction: "NORTH_SOUTH",
      }),
    }),
  ]);

  for (const res of burstResponses) {
    assert.ok(
      res.status < 500,
      `Burst request returned 5xx error: ${res.status} ${JSON.stringify(res.data)}`
    );
  }

  const afterBurst = await getJunction(code);
  assert.equal(afterBurst.nsQueueCount, 2, "Expected 2 NS vehicles after burst");
  assert.equal(afterBurst.ewQueueCount, 3, "Expected 3 EW vehicles after burst");
  assert.ok(
    afterBurst.version > beforeBurst.version,
    "OCC version must increment cleanly under concurrent burst"
  );
  assert.ok(
    !(
      (afterBurst.desiredNsSignal === "GREEN" ||
        afterBurst.desiredNsSignal === "YELLOW") &&
      (afterBurst.desiredEwSignal === "GREEN" ||
        afterBurst.desiredEwSignal === "YELLOW")
    ),
    "Zero conflicting greens under concurrent burst"
  );

  // Verify filterable AuditLog history endpoint
  const historyRes = await api<{ count: number; logs: AuditLogDTO[] }>(
    `/api/junctions/${code}/history?eventType=PHASE_TRANSITION&limit=50`
  );
  assert.equal(historyRes.status, 200);
  assert.ok(
    historyRes.data.count >= 4,
    `Expected >= 4 PHASE_TRANSITION audit logs, got ${historyRes.data.count}`
  );
  assert.ok(
    historyRes.data.logs.every((l) => l.eventType === "PHASE_TRANSITION"),
    "History eventType filter must return only matching events"
  );

  console.log(
    `✔ [6] Burst concurrency (6 parallel requests, 0x 500s, version ${beforeBurst.version} -> ${afterBurst.version}, queues NS=${afterBurst.nsQueueCount}/EW=${afterBurst.ewQueueCount}) & filterable AuditLog (${historyRes.data.count} transitions) verified`
  );

  console.log("\n=== ALL PHASE 6 VERIFICATION CHECKS PASSED! ===\n");
}

main().catch((err) => {
  console.error("\n✖ Verification failed:", err);
  process.exit(1);
});
