# Backend Product Requirements Document (PRD)

**Project:** Factory Floor Traffic & Bay Interlock System (CSI Smart Tech Assessment)

**Architecture:** Next.js (App Router) + TypeScript Domain Engine (`@marianmeres/fsm`) + Inngest + PostgreSQL (Prisma) + SSE

## 1. System Overview & Architectural Boundaries

The backend manages corridor right-of-way across factory floor intersections (`Junction A` initially, dynamically extensible to `Junction B–D`). Safety invariants, deterministic scheduling, and fault tolerance take priority over raw throughput.

### 1.1 Strict Layer Separation

1. **Transport Layer (`src/app/api/**`)**

   * Next.js Route Handlers validate HTTP payloads (Zod), enforce idempotency, persist initial intents/events via Prisma, and emit events to Inngest.

   * **Rule:** Zero state machine transitions or blocking `sleep()` calls occur inside HTTP request handlers.

2. **Domain Engine (`src/domain/**`)**

   * Pure, framework-agnostic TypeScript module powered by `@marianmeres/fsm`.

   * Has **zero** imports from `next`, `prisma`, or `inngest`, allowing standalone unit testing of all transitions and safety invariants.

3. **Orchestration & Async Timer Layer (`src/inngest/**`)**

   * Durable execution engine managing multi-step clearance timers (`5s YELLOW`, `2s ALL_RED`), controller ACK timeouts, and per-junction concurrency serialization.

4. **Persistence Layer (`prisma/schema.prisma`)**

   * PostgreSQL database storing junction state, vehicle presence, idempotent telemetry logs, controller commands, and an immutable audit trail.

5. **Controller Simulation Adapter (`src/controller/**`)**

   * In-process module simulating physical PLC signal controllers (`ACK`, `NACK`, `OFFLINE`, delayed `ACK`, and configurable auto-ACK behavior).

6. **Real-Time Broadcast Layer (`src/lib/event-bus.ts` + SSE Route)**

   * Pushes state snapshots to connected Operator Consoles via Server-Sent Events (`GET /api/junctions/[id]/stream`).

## 2. Hard Safety Invariants (Non-Negotiable)

Every domain transition and database commit must pass `assertSafetyInvariants(state)` prior to persistence:

1. **No Conflicting Greens:** `NORTH_SOUTH` and `EAST_WEST` can **never** hold `GREEN` (or `YELLOW` + `GREEN`) simultaneously in either `desired` or `actual` state.

   * Valid steady pairs: `(GREEN, RED)`, `(RED, GREEN)`, `(YELLOW, RED)`, `(RED, YELLOW)`, `(RED, RED)`.

2. **Mandatory Clearance Sequence:** Switching active right-of-way from one corridor to another must strictly execute:

$$
\text{GREEN} \rightarrow \text{YELLOW (5s)} \rightarrow \text{ALL\_RED (2s)} \rightarrow \text{GREEN}
$$

* Direct `GREEN → GREEN` transitions are strictly forbidden.

3. **Intent-Only API:** External clients and operators submit intents (`MANUAL_GREEN_REQUEST`, `RETURN_TO_AUTOMATIC`, `VEHICLE_ARRIVED`), never raw signal colors.

4. **Desired vs. Actual State Divergence (`DEGRADED` / `FAIL_SAFE`):**

   * `desired_*_signal` represents the state commanded by the Domain Engine.

   * `actual_*_signal` updates **only** upon receiving a valid `ACK` from the Controller Adapter.

   * If the controller responds with `NACK`, reports `OFFLINE`, or fails to `ACK` within the timeout window (e.g., `3s`), the junction immediately enters `DEGRADED` mode, commands `ALL_RED`, and blocks non-recovery green transitions.

## 3. State Machine Design (`@marianmeres/fsm`)

### 3.1 Signal Phase States

Each junction's signal lifecycle is modeled as a finite state machine:

* `ALL_RED_IDLE`: Both directions `RED`; ready to evaluate next phase.

* `NS_GREEN`: `NORTH_SOUTH = GREEN`, `EAST_WEST = RED`.

* `NS_YELLOW`: `NORTH_SOUTH = YELLOW`, `EAST_WEST = RED` (5-second mandatory clearance).

* `NS_ALL_RED`: `NORTH_SOUTH = RED`, `EAST_WEST = RED` (2-second mandatory clearance before `EW_GREEN`).

* `EW_GREEN`: `NORTH_SOUTH = RED`, `EAST_WEST = GREEN`.

* `EW_YELLOW`: `NORTH_SOUTH = RED`, `EAST_WEST = YELLOW` (5-second mandatory clearance).

* `EW_ALL_RED`: `NORTH_SOUTH = RED`, `EAST_WEST = RED` (2-second mandatory clearance before `NS_GREEN`).

* `FAIL_SAFE_RED`: Both directions `RED` due to `DEGRADED` controller state.

### 3.2 Operating Modes & Arbitration Rules

| Mode | Priority | Behavior & Transition Policy | 
| ----- | ----- | ----- | 
| **`DEGRADED`** | 1 (Highest) | Overrides all modes. Forces `desired = ALL_RED`. Requires controller `ONLINE` health recovery/reset to exit. | 
| **`EMERGENCY`** | 2 | Preempts `AUTOMATIC` and `MANUAL`. If opposite corridor is `GREEN`, immediately triggers `YELLOW (5s) → ALL_RED (2s) → GREEN` for `emergencyDirection`. Holds `GREEN` until all `EMERGENCY` vehicles in that corridor emit `VEHICLE_CLEARED`. | 
| **`MANUAL`** | 3 | Triggered by `MANUAL_GREEN_REQUEST`. Safely clears active green (`YELLOW → ALL_RED`) if switching directions, then holds requested green until `RETURN_TO_AUTOMATIC` or `manualExpiresAt` (default: `60s` TTL). Rejects conflicting manual requests while a clearance transition is in progress (`409 Conflict`). | 
| **`AUTOMATIC`** | 4 (Default) | Evaluates deterministic phase scoring whenever vehicles are queued and switches phases via mandatory clearance sequence. | 

## 4. Deterministic Phase Scoring Formula

When in `AUTOMATIC` mode and deciding whether to hold the current green or switch to the opposing direction $d \in \{\text{NORTH\_SOUTH}, \text{EAST\_WEST}\}$:

$$
\text{Score}(d) = (Q_d \times 10) + P_d + (W_d \times 0.5) + S_d
$$

* $Q_d$ **(Queue Size):** Number of active vehicles waiting in direction $d$ (`nsQueueCount` or `ewQueueCount`).

* $P_d$ **(Max Vehicle Priority Weight):** Highest priority weight among currently waiting vehicles in direction $d$:

  * `EMERGENCY`: `1000`

  * `TRUCK`: `30`

  * `FORKLIFT`: `20`

  * `EMPLOYEE_VEHICLE`: `10`

  * Empty queue: `0`

* $W_d$ **(Wait Time):** Elapsed seconds since direction $d$ last held `GREEN` (`now - lastGreenAt`).

* $S_d$ **(Starvation Protection):** `+50` bonus points if $Q_d > 0$ and $W_d \ge 45\text{ seconds}$.

**Switch Threshold:** To prevent rapid oscillation ("green flickering"), if a direction currently holds `GREEN` and still has queued vehicles ($Q_{\text{current}} > 0$), the opposing direction must exceed $\text{Score}(\text{current})$ by a hysteresis margin of `+15` points (unless $S_{\text{opposing}}$ starvation protection is active or $Q_{\text{current}} = 0$).

## 5. Concurrency & Out-of-Order Event Strategy

### 5.1 Two-Tier Concurrency Control

1. **HTTP / Database Layer (Optimistic Concurrency Control):**

   * `Junction` includes a monotonic `version` integer.

   * All state mutations execute inside a compare-and-swap retry helper (`updateMany({ where: { id, version } })`) with bounded exponential jitter (up to 5 retries), ensuring burst requests (e.g., the 1-click Concurrent Stress Test) never suffer lost updates.

2. **Orchestration Layer (Inngest Per-Junction Serialization):**

   * Transition workflows configure `concurrency: { limit: 1, key: 'event.data.junctionId' }`.

   * Multi-step clearance timers (`5s` + `2s`) for `Junction A` are strictly serialized without blocking `Junction B`.

   * If an `EMERGENCY` arrives mid-clearance (during `YELLOW` or `ALL_RED`), the API atomically sets `mode = EMERGENCY` and `emergencyDirection` on the `Junction` row; when the active Inngest workflow finishes `ALL_RED`, it reads the fresh row and routes `GREEN` directly to the emergency corridor.

### 5.2 Idempotent & Out-of-Order Telemetry (`VehiclePresence`)

* **Deduplication:** `TelemetryEvent.eventId` has a PostgreSQL `@unique` constraint. Duplicate submissions catch `P2002` and return `200 OK` (`idempotent: true`) without mutating queues.

* **Out-of-Order `sequence_no` Resolution:**

  * `VehiclePresence` stores `(junctionId, vehicleId, lastSequenceNo, isPresent)`.

  * If `VEHICLE_CLEARED` (`seq: 2`) arrives *before* `VEHICLE_ARRIVED` (`seq: 1`):

    * `VEHICLE_CLEARED` records `lastSequenceNo = 2, isPresent = false`, and clamps `queueCount = Math.max(0, queueCount - 1)` so queues never go negative.

    * When delayed `VEHICLE_ARRIVED` (`seq: 1`) arrives later, `1 < lastSequenceNo (2)` is detected; the raw event is logged with `applied = false`, and the queue is **not** erroneously incremented.

## 6. REST API & SSE Specification

### 6.1 `POST /api/telemetry/events`

Ingests vehicle arrival/clearance events.

* **Request Body:**

  ```
  {
    "event_id": "evt_901",
    "junction_id": "JUNCTION_A",
    "event_type": "VEHICLE_ARRIVED",
    "vehicle_id": "FORK-12",
    "vehicle_type": "FORKLIFT",
    "direction": "NORTH_SOUTH",
    "sequence_no": 1,
    "timestamp": "2026-12-06T09:15:00.000Z"
  }
  
  ```

* **Responses:**

  * `200 OK`: Event processed (or deduplicated idempotently). Triggers Inngest `junction/evaluate` if phase change or emergency preemption is needed.

  * `400 Bad Request`: Zod validation failure (malformed payload, unknown enum, negative `sequence_no`).

### 6.2 `POST /api/junctions/:id/commands`

Submits operator override intents.

* **Request Body:**

  ```
  {
    "command": "MANUAL_GREEN_REQUEST",
    "direction": "EAST_WEST",
    "operator_id": "OP-01",
    "ttl_seconds": 60
  }
  
  ```

  *(Or `{ "command": "RETURN_TO_AUTOMATIC" }`)*

* **Responses:**

  * `202 Accepted`: Intent accepted and dispatched to Inngest workflow.

  * `409 Conflict`: Rejected because junction is in `EMERGENCY` mode, `DEGRADED` mode, or mid-clearance transition.

### 6.3 `POST /api/controller/ack`

Simulates physical PLC/controller responses (and exposes simulation controls for testing delayed ACK, NACK, or OFFLINE).

* **Request Body:**

  ```
  {
    "junction_id": "JUNCTION_A",
    "command_id": "cmd_123",
    "status": "ACK",
    "actual_ns_signal": "GREEN",
    "actual_ew_signal": "RED"
  }
  
  ```

  *(Supports `status`: `"ACK" | "NACK" | "OFFLINE" | "DELAYED_ACK"`)*

* **Behavior:**

  * `ACK`: Updates `actualNsSignal` & `actualEwSignal`, marks `ControllerCommand` as `ACK`, and sends `controller/ack.received` to Inngest.

  * `NACK` / `OFFLINE`: Transitions junction to `DEGRADED`, forces `desired = ALL_RED`, and writes a `FAIL_SAFE_TRIGGERED` audit log.

### 6.4 `GET /api/junctions` & `POST /api/junctions`

* `GET /api/junctions`: Lists all configured junctions and their live state.

* `POST /api/junctions`: Dynamically creates a new junction (e.g., `code: "JUNCTION_B"`, `name: "Junction B - Loading Dock"`) initialized safely in `ALL_RED` (`AUTOMATIC`).

### 6.5 `GET /api/junctions/:id/history`

Returns paginated, filterable immutable audit logs.

* **Query Params:** `?eventType=...&direction=NORTH_SOUTH&mode=EMERGENCY&limit=50`

### 6.6 `GET /api/junctions/:id/stream` (SSE)

Server-Sent Events stream pushing JSON snapshots (`event: state_update`) whenever `Junction` state changes or via a 1-second database heartbeat fallback, ensuring zero-reload UI updates.

## 7. Crash Recovery Protocol

1. **Durable State Persistence:** Every signal phase step (`YELLOW`, `ALL_RED`, `GREEN`), queue mutation, and pending controller command is committed to PostgreSQL before advancing.

2. **Inngest Step Memoization:** If the Next.js server crashes or restarts mid-transition (e.g., 3 seconds into the 5-second `YELLOW` phase), Inngest persists step completion state externally. Upon restart, Inngest resumes from the exact uncompleted step without restarting from scratch or skipping `ALL_RED`.

3. **Startup Reconciliation Hook:** On server boot (`src/instrumentation.ts`), any junction stuck with an unacknowledged `pendingCommandId` older than the ACK timeout threshold (`> 5s`) is automatically transitioned to `DEGRADED` (`ALL_RED`) and logged to `AuditLog`, guaranteeing fail-safe startup behavior.