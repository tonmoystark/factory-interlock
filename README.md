# Factory Floor Traffic & Bay Interlock System

An event-driven, fault-tolerant **Factory Logistics & Bay Interlock System** built with **Next.js 16 (App Router)**, a **framework-agnostic TypeScript Domain Engine** (`@marianmeres/fsm`), **Inngest** durable workflows, **PostgreSQL + Prisma 7** (`@prisma/adapter-pg`), **Server-Sent Events (SSE)**, and a **`shadcn/ui`** Operator Console.

---

## Quick Start

### Prerequisites
- Node.js 20+ (tested on Node 22.13)
- PostgreSQL database (local or hosted such as Neon / Prisma Postgres)

### 1. Install Dependencies & Configure Environment
```bash
npm install
```

Create `.env` in the project root:
```env
DATABASE_URL="postgresql://USER:PASSWORD@HOST:5432/DATABASE?sslmode=require"
INNGEST_DEV=1
```

### 2. Apply Migrations, Generate Prisma Client & Seed `JUNCTION_A`
```bash
npx prisma migrate dev
npx prisma generate
npx prisma db seed
```

### 3. Run the Application (Two Terminals)
```bash
# Terminal 1: Next.js App + REST/SSE APIs (http://localhost:3000)
npm run dev

# Terminal 2: Inngest Dev Server (http://localhost:8288)
npm run inngest:dev
```

Open **http://localhost:3000** for the Operator Console, or **http://localhost:8288** to inspect durable Inngest workflow steps and timers in real time.

### 4. Run Tests & Verification
```bash
# Pure domain unit tests (zero DB, HTTP, or Next.js dependencies)
npm run test:domain

# Full live end-to-end backend verification (requires dev + inngest:dev running)
npx tsx scripts/verify-backend.ts

# Lint, TypeScript check, and production build
npm run lint
npx tsc --noEmit
npm run build
```

### API Collection & Docs
- **Postman Collection (v2.1):** `docs/api/factory-interlock.postman_collection.json`
- **REST Client (`.http`):** `docs/api/requests.http`

| Endpoint | Method | Purpose |
|---|---|---|
| `/api/junctions` | `GET` / `POST` | List all junctions / dynamically create a junction (e.g., `JUNCTION_B`) |
| `/api/junctions/:id` | `GET` | Single-junction live snapshot (accepts CUID `id` or `code`) + recent PLC commands |
| `/api/junctions/:id/stream` | `GET` | Real-time SSE (`event: state_update`) stream |
| `/api/telemetry/events` | `POST` | Idempotent, out-of-order-safe `VEHICLE_ARRIVED` / `VEHICLE_CLEARED` ingestion |
| `/api/junctions/:id/commands` | `POST` | Intent-only operator commands (`MANUAL_GREEN_REQUEST`, `RETURN_TO_AUTOMATIC`, `RESET_DEGRADED`) |
| `/api/controller/ack` | `POST` | Simulate PLC modes (`AUTO_ACK`, `DELAYED_ACK`, `NACK`, `OFFLINE`) or send direct PLC `ACK`/`NACK` |
| `/api/junctions/:id/history` | `GET` | Filterable immutable `AuditLog` (`?eventType=&direction=&mode=&limit=`) |

---

## 1. Architecture & Concurrency Strategy

### Strict Architectural Separation
1. **Domain Engine (`packages/domain/src/`):** Pure, framework-agnostic TypeScript module powered by `@marianmeres/fsm`. It has **zero** imports from `next`, `prisma`, `pg`, or `inngest`. All safety invariants, FSM transitions, and deterministic phase scoring execute and unit-test independently via `npm run test:domain`, and are even imported directly into the React console to display live phase scores.
2. **Transport Layer (`app/api/`):** Next.js Route Handlers validate inputs with Zod, enforce idempotency and out-of-order rules, persist intents/facts transactionally via Prisma, and dispatch events to Inngest. **Zero** state machine transitions or blocking `sleep()` calls happen inside HTTP handlers.
3. **Orchestration & Async Timer Layer (`lib/inngest/`):** Inngest manages non-blocking multi-step clearance timers (`5s YELLOW`, `2s ALL_RED`), controller ACK timeouts, manual TTL expiration (`junction/manual.expire`), and 45-second starvation wake-ups (`junction/starvation.check`).
4. **Persistence Layer (`prisma/schema.prisma`, `lib/prisma.ts`):** PostgreSQL via Prisma 7 (`@prisma/adapter-pg` + pooled `pg.Pool`) persists `Junction`, `VehiclePresence`, `TelemetryEvent`, `ControllerCommand`, and immutable `AuditLog` records across restarts.
5. **Controller Simulation Adapter (`lib/inngest/functions/plc-simulator.ts`, `lib/controller-ack.ts`):** Decoupled simulated PLC worker reacting to `controller/command.dispatched`, reading persisted `simulatorMode` & `simulatorDelayMs` from PostgreSQL, and emitting `controller/ack.received`.
6. **Real-Time Broadcast Layer (`lib/event-bus.ts`, `app/api/junctions/[id]/stream/route.ts`):** Publishes committed state updates over Server-Sent Events (`event: state_update`) with a 1.5-second database heartbeat fallback across worker boundaries.

### Three-Tier Concurrency & Race-Condition Prevention
Events arriving milliseconds apart (e.g., the 1-click **Concurrent Stress Test**) are serialized safely without blocking independent junctions:
1. **In-Process Per-Junction Mutex (`lib/concurrency.ts`):** A lightweight per-junction promise chain on `globalThis` serializes burst HTTP mutations targeting the same junction inside the Node.js process, eliminating wasted remote DB retry storms while allowing `JUNCTION_A` and `JUNCTION_B` to execute in parallel.
2. **Transactional Optimistic Concurrency Control (PostgreSQL CAS):** Every mutation wraps all reads, side-table writes (`VehiclePresence`, `TelemetryEvent`, `ControllerCommand`, `AuditLog`), pre-commit safety invariant checks (`assertNoConflictingGreens`, `assertValidTransition`), and a version-checked `tx.junction.updateMany({ where: { id, version }, data: { ..., version: { increment: 1 } } })` inside `prisma.$transaction`. If `count === 0`, `OptimisticLockError` rolls back the entire transaction and retries with bounded jitter (up to 10 attempts), ensuring multi-process distributed consistency.
3. **Per-Junction Workflow Serialization (Inngest):** `junctionStateMachine` configures `concurrency: { limit: 1, key: "event.data.junctionId" }`, guaranteeing only one clearance sequence runs per junction at any moment.

### Telemetry Idempotency & Out-of-Order Resolution
- **Deduplication:** `TelemetryEvent.eventId` carries a PostgreSQL `@unique` constraint. Duplicates are detected inside the transaction (and concurrent `P2002` races are caught gracefully), returning `200 OK` (`status: "duplicate_ignored"`, `idempotent: true`) without mutating queues.
- **Out-of-Order `sequence_no` Safety:** `VehiclePresence` tracks `(junctionId, vehicleId, lastSequenceNo, isPresent, vehicleType, direction, arrivedAt)`. If `VEHICLE_CLEARED (seq: 2)` arrives before `VEHICLE_ARRIVED (seq: 1)`, the arrival is logged with `applied: false` and ignored. Queue counts (`nsQueueCount`, `ewQueueCount`) are recalculated authoritatively from active `VehiclePresence` rows inside the transaction, making negative queues or cross-vehicle decrement corruption mathematically impossible.

---

## 2. Scheduling & State Machine

### Hard Safety Invariants (`packages/domain/src/invariants.ts`)
1. **No Conflicting Greens:** `assertNoConflictingGreens` rejects any `(GREEN|YELLOW, GREEN|YELLOW)` pair in both `desired` and `actual` state prior to persistence.
2. **Mandatory Clearance Sequence:** `GREEN -> YELLOW (5s) -> ALL_RED (2s) -> GREEN`. Direct `NS_GREEN -> EW_GREEN` or `EW_GREEN -> NS_GREEN` transitions are blocked by both `@marianmeres/fsm` and `assertValidTransition`.
3. **Intent-Only API:** Clients emit telemetry events and operator commands, never raw signal colors.
4. **Desired vs. Actual Separation:** `desired*` records the commanded state; `actual*` updates strictly upon validated PLC `ACK`. Any `NACK`, `OFFLINE`, signal mismatch, or `> 6s` ACK timeout forces `DEGRADED` (`FAIL_SAFE_RED`, `desired = ALL_RED`) while preserving `actual*` so divergence is immediately visible.

### Finite State Machine (`packages/domain/src/fsm.ts`)
Persisted directly on `Junction.currentPhase` for lossless hydration:
- **States:** `ALL_RED_IDLE`, `NS_GREEN`, `NS_YELLOW`, `NS_ALL_RED`, `EW_GREEN`, `EW_YELLOW`, `EW_ALL_RED`, `FAIL_SAFE_RED`.
- **Key Transitions:**
  - `GRANT_NS`: `ALL_RED_IDLE | NS_ALL_RED | EW_ALL_RED -> NS_GREEN`
  - `GRANT_EW`: `ALL_RED_IDLE | NS_ALL_RED | EW_ALL_RED -> EW_GREEN`
  - `CLEAR_NS_YELLOW`: `NS_GREEN -> NS_YELLOW` -> `CLEAR_NS_ALL_RED`: `NS_YELLOW -> NS_ALL_RED`
  - `CLEAR_EW_YELLOW`: `EW_GREEN -> EW_YELLOW` -> `CLEAR_EW_ALL_RED`: `EW_YELLOW -> EW_ALL_RED`
  - `RETURN_IDLE`: `NS_ALL_RED | EW_ALL_RED -> ALL_RED_IDLE` (prevents `ALL_RED` deadlock if all queues clear mid-transition)
  - `TRIGGER_FAIL_SAFE`: `* -> FAIL_SAFE_RED`
  - `RECOVER_IDLE`: `FAIL_SAFE_RED -> ALL_RED_IDLE`

*(Allowing `GRANT_NS` from `NS_ALL_RED` and `GRANT_EW` from `EW_ALL_RED` enables safe mid-clearance emergency reversal after the mandatory 2-second `ALL_RED` buffer.)*

### Mode Priority & Arbitration Policies
1. **`DEGRADED` (Priority 1):** Overrides all modes. Locks `desired = ALL_RED`. Manual commands return `409 Conflict`. Exits only via explicit `RESET_DEGRADED` after the PLC controller is `ONLINE`.
2. **`EMERGENCY` (Priority 2):** Preempts both `AUTOMATIC` and `MANUAL`. If the opposing corridor is `GREEN`, immediately initiates `YELLOW (5s) -> ALL_RED (2s) -> GREEN` for the emergency corridor.
   - **Conflicting Emergencies:** Resolved via **FIFO** (earliest `arrivedAt` active `EMERGENCY` vehicle holds right-of-way until cleared; the opposing emergency is served immediately afterward).
   - **Emergency During `MANUAL`:** Immediately preempts manual control. Once all emergency vehicles clear, the junction reverts to `MANUAL` only if `manualExpiresAt` has not elapsed, otherwise `AUTOMATIC`.
3. **`MANUAL` (Priority 3):** Initiated via `MANUAL_GREEN_REQUEST` (`ttl_seconds`, default `60s`, range `5–600s`).
   - **Conflicting Operator Commands:** Rejected with `409 Conflict` if the junction is in `EMERGENCY`, `DEGRADED`, or mid-clearance (`NS_YELLOW`, `NS_ALL_RED`, `EW_YELLOW`, `EW_ALL_RED`).
   - **Expiration:** Schedules a durable Inngest `junction/manual.expire` event at `manualExpiresAt` so expired overrides automatically revert to `AUTOMATIC` even with zero incoming telemetry.
4. **`AUTOMATIC` (Priority 4 — Deterministic Scoring):**

$$\text{Score}(d) = (Q_d \times 10) + P_d + (W_d \times 0.5) + S_d$$

- **$Q_d$ (Queue Size):** Active waiting vehicles in direction $d$.
- **$P_d$ (Max Vehicle Priority):** `EMERGENCY = 1000`, `TRUCK = 30`, `FORKLIFT = 20`, `EMPLOYEE_VEHICLE = 10`, empty `= 0`.
- **$W_d$ (Wait Time):** Elapsed seconds since the **oldest currently waiting vehicle's** `arrivedAt` in direction $d$ (`0` when $Q_d = 0$).
- **$S_d$ (Starvation Protection):** `+50` bonus when $Q_d > 0$ and $W_d \ge 45\text{s}$. A durable `junction/starvation.check` event is scheduled at `oldestArrivedAt + 45s` so starvation switches phases even without new arrivals.
- **Hysteresis (`+15`):** While the current `GREEN` corridor still has waiting vehicles ($Q_{\text{current}} > 0$), the opposing corridor must exceed $\text{Score}(\text{current}) + 15$ to switch (bypassed when opposing starvation $S_d > 0$ triggers or $Q_{\text{current}} = 0$).

---

## 3. Crash Recovery Protocol

1. **Write-Ahead State Persistence:** Every phase change (`YELLOW`, `ALL_RED`, `GREEN`), `phaseStartedAt` timestamp, vehicle presence update, pending `ControllerCommand`, and `AuditLog` entry is committed to PostgreSQL before advancing.
2. **Inngest Durable Step Memoization:** If the Next.js process crashes mid-clearance (e.g., 3 seconds into the 5-second `YELLOW` sleep), Inngest persists completed step outputs and timer deadlines externally. When the server restarts, Inngest resumes from the exact uncompleted step (`transition-to-all-red`) without restarting from scratch or skipping `ALL_RED`.
3. **Startup Reconciliation Hook (`instrumentation.ts`):** On Node.js server boot, Next.js executes `register()` in `instrumentation.ts`:
   - Queries any junction with a stale unacknowledged `pendingCommandId` (`updatedAt < now - 5s`) or stuck mid-clearance phase (`NS_YELLOW`, `NS_ALL_RED`, `EW_YELLOW`, `EW_ALL_RED` with `phaseStartedAt < now - 10s`).
   - Transitions affected junctions safely to `DEGRADED` (`FAIL_SAFE_RED`, `desired = ALL_RED`, `controllerStatus = TIMEOUT`) and logs `CRASH_RECOVERY_FAIL_SAFE` in `AuditLog`.
   - Re-emits `junction/evaluate` for healthy (`ONLINE`, non-`DEGRADED`) junctions with queued vehicles so normal corridor scheduling resumes automatically.

---

## 4. Assumptions / Questions / Requirement Issues

- **Direct `* -> FAIL_SAFE_RED` on Controller Fault:** Normal corridor switches strictly obey `GREEN -> YELLOW (5s) -> ALL_RED (2s) -> GREEN`. When the PLC faults (`NACK`, `OFFLINE`, `TIMEOUT`, or signal mismatch), the system commands `FAIL_SAFE_RED` (`ALL_RED`) immediately because an unresponsive controller cannot be relied upon to hold a timed yellow; `actual*` remains unchanged until confirmed so divergence stays visible.
- **Wait Time ($W_d$) Definition:** Using `now - lastGreenAt` would cause a brand-new vehicle entering an idle corridor to immediately trigger 45-second starvation. We therefore compute $W_d$ from the oldest currently present vehicle's `arrivedAt` (`0` when empty), while still persisting `nsLastGreenAt`/`ewLastGreenAt` for operational telemetry.
- **Cloud Database Latency & ACK Timeout:** When running against remote cloud PostgreSQL (e.g., Neon), multi-query transactions add network RTT. The controller ACK timeout is set to `6s` (with `DELAYED_ACK` defaulting to `7500ms`), and `junctionStateMachine` registers `step.waitForEvent` in parallel with `step.sendEvent` + a PostgreSQL status verification step to prevent false timeout races.
- **Operator Recovery Assumption (`RESET_DEGRADED`):** Requires `simulatorMode !== "OFFLINE"`, transitions `FAIL_SAFE_RED -> ALL_RED_IDLE`, and resets `actual` signals to `RED` under the assumption that plant maintenance has verified physical lights are back at safe all-red.
- **Authentication Scope:** Intentionally omitted for this internal floor prototype to avoid evaluator friction (`operator_id` is captured in command payloads and `AuditLog`). Production deployment would enforce mTLS/API keys for PLC gateways and SSO + RBAC (separating Operators from Safety Supervisors for `RESET_DEGRADED`).

---

## 5. Implementation Status & Next Steps

### Completed
- Pure framework-agnostic Domain Engine (`packages/domain/src/`) + 16 passing Vitest unit tests (`npm run test:domain`).
- PostgreSQL persistence via Prisma 7 (`Junction`, `VehiclePresence`, `TelemetryEvent`, `ControllerCommand`, `AuditLog`) + `JUNCTION_A` seed.
- Durable Inngest orchestration (`junctionStateMachine`, `plcSimulatorWorker`, `manualExpiryWorker`, `starvationCheckWorker`) with per-junction serialization and race-proof ACK verification.
- Complete REST API + SSE stream (`app/api/**`) with Zod validation, idempotency, out-of-order safety, and filterable audit logs.
- Native Next.js 16 startup crash-recovery hook (`instrumentation.ts`).
- Automated live E2E backend verification script (`scripts/verify-backend.ts`) covering all 6 core scenarios.
- Responsive `shadcn/ui` Operator Console (`app/page.tsx`, `components/console/**`) with 4-way visual intersection (`desired` vs. `actual`), live clearance countdowns, shared-domain live scoring, telemetry/manual/PLC controls, 1-click 5-event Concurrent Stress Test, filterable Audit History, dynamic junction creation (`JUNCTION_B`), and offline/conflict error handling.
- Postman v2.1 collection & `.http` API docs (`docs/api/`).

### Next Steps (Production Hardening)
1. **MQTT Transport Adapter:** Subscribe to plant broker topics (`factory/junctions/+/telemetry`) and route payloads into the existing ingestion service without touching `packages/domain`.
2. **Multi-Instance SSE Fan-Out:** Replace in-process `EventEmitter` with Redis Pub/Sub or PostgreSQL `LISTEN/NOTIFY` for horizontal multi-replica deployments.
3. **Security & Audit Hardening:** Add mTLS/HMAC signing for PLC & telemetry gateways, plus SSO + RBAC for operator overrides and fail-safe resets.
4. **Observability & Automated UI Tests:** Export OpenTelemetry metrics (clearance duration, OCC contention count, PLC ACK p95) and add Playwright end-to-end browser tests.

---

## 6. AI / Tool Usage

An AI coding assistant (**Deepseek, Antigravity ,Google Gemini**) was used as an engineering pair throughout development for:
- Reviewing architectural plans against the assessment specification and catching subtle concurrency/state-machine edge cases (transactional OCC rollback, `step.waitForEvent` race prevention, mid-clearance emergency reversal, and `ALL_RED` empty-queue deadlock).
- Scaffolding Prisma 7 (`@prisma/adapter-pg`), Inngest v4 typed event workflows, Next.js 16 Route Handlers, `shadcn/ui` (`base-vega`) Operator Console components, and the Postman/HTTP API collection.
- Writing the 16-case Vitest domain test suite and `scripts/verify-backend.ts` live E2E verification harness, then diagnosing real runtime issues surfaced during live testing (Neon cold-start `P2028` pool timeouts, remote DB RTT vs. ACK timeout, and 7-way burst contention).

All generated code was verified via `npm run lint`, `npx tsc --noEmit`, `npm run test:domain`, `npm run build`, automated E2E API verification, and live interactive browser testing.
