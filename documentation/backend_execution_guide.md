# Backend Execution Guide: Factory Floor Traffic & Bay Interlock System

**Target Timeframe:** ~3.5–4 Hours (leaving 1.5–2 Hours for Frontend Dashboard + README/API Docs)  
**Stack:** Next.js 16 (App Router) • TypeScript • `@marianmeres/fsm` • Inngest • PostgreSQL + Prisma 7.10.1 (`@prisma/adapter-pg`) • Zod • SSE

---

## Repository Layout (Matches Existing Workspace)

> **Important:** This workspace uses root `app/`, `lib/`, and `packages/domain/` (no `src/` directory). `@/*` maps to `./*` in `tsconfig.json`.

```text
prisma/
  schema.prisma              # Prisma 7 schema (SignalPhase, SimulatorMode, OCC version, etc.)
  seed.ts                    # Seeds JUNCTION_A in ALL_RED_IDLE / AUTOMATIC
prisma7.config.ts            # Prisma 7 CLI config (datasource URL + seed command)
instrumentation.ts           # Next.js 16 native startup crash-recovery hook
packages/
  domain/
    src/                     # Pure TypeScript Domain Engine (ZERO next/prisma/inngest imports)
      types.ts
      invariants.ts
      fsm.ts
      scheduler.ts
      index.ts
    tests/
      domain.test.ts         # Standalone Vitest unit tests
lib/
  generated/prisma/          # Generated Prisma 7 client output
  prisma.ts                  # Prisma 7 + PrismaPg singleton
  junction-lookup.ts         # Resolves junction by id OR code ("JUNCTION_A")
  concurrency.ts             # Transactional OCC retry helper
  event-bus.ts               # globalThis EventEmitter bridge for SSE
  controller-ack.ts          # Shared ACK / NACK / divergence handler
  inngest/
    client.ts                # Typed Inngest client & event schemas
    functions/
      junction-engine.ts     # Per-junction serialized clearance & scheduling workflow
      plc-simulator.ts       # Simulated PLC worker (AUTO_ACK, DELAYED_ACK, NACK, OFFLINE)
      timers.ts              # Manual TTL expiration & 45s starvation wake-ups
app/
  api/
    inngest/route.ts
    telemetry/events/route.ts
    controller/ack/route.ts
    junctions/
      route.ts               # GET list, POST create
      [id]/
        route.ts             # GET single junction
        commands/route.ts    # POST MANUAL_GREEN_REQUEST / RETURN_TO_AUTOMATIC / RESET_DEGRADED
        history/route.ts     # GET filterable immutable AuditLog
        stream/route.ts      # GET SSE live snapshot stream
```

---

## Phase 0: Remaining Dependencies, Environment & Migration (15 mins)

> **Already Installed:** `prisma@7.10.1`, `@prisma/client@7.10.1`, `@prisma/adapter-pg@7.10.1`, `pg`, `@types/pg`, `dotenv`, `tsx`.

### 0.1 Install Remaining Backend Packages
```bash
npm install @marianmeres/fsm inngest zod
npm install -D vitest
```

### 0.2 Configure Environment (`.env`)
```env
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/factory_interlock?schema=public"
INNGEST_DEV=1
```
> **Inngest Dev Gotcha:** Do **not** set placeholder `INNGEST_EVENT_KEY="local"` / `INNGEST_SIGNING_KEY="local"` without `INNGEST_DEV=1` — the SDK can mistake them for cloud credentials. `INNGEST_DEV=1` guarantees local Dev Server routing.

### 0.3 Migrate, Generate Client & Seed `JUNCTION_A`
1. `prisma7.config.ts` already points `migrations.seed` to `"tsx prisma/seed.ts"` (Prisma 7 uses `prisma7.config.ts`, not `package.json#prisma.seed`).
2. Create `prisma/seed.ts` (importing `PrismaClient` from `../lib/generated/prisma/client` with `PrismaPg`) to upsert **Junction A** (`code: "JUNCTION_A"`, `name: "Junction A - Main Bay"`) in safe `ALL_RED_IDLE` / `AUTOMATIC` state.
3. Run migration, client generation, and seed:
   ```bash
   npx prisma migrate dev --name init_interlock_schema
   npx prisma generate
   npx prisma db seed
   ```

### 0.4 Local Dev & Test Scripts (`package.json`)
```json
{
  "scripts": {
    "dev": "next dev",
    "inngest:dev": "npx inngest-cli@latest dev -u http://localhost:3000/api/inngest",
    "test:domain": "vitest run packages/domain"
  }
}
```
> **Verification Checkpoint:** `npm run dev` and `npm run inngest:dev` start cleanly, and `JUNCTION_A` exists in PostgreSQL with `currentPhase = ALL_RED_IDLE`, `desiredNsSignal = RED`, `desiredEwSignal = RED`.

---

## Phase 1: Pure TypeScript Domain Engine (`packages/domain/src/`) (45 mins)

**Golden Rule:** Zero imports from `next`, `prisma`, `pg`, or `inngest` inside `packages/domain/`.

### 1.1 `packages/domain/src/types.ts`
Define strict domain types mirroring the Prisma enums (`JunctionMode`, `Direction`, `SignalColor`, `SignalPhase`, `VehicleType`, `ControllerStatus`, `SimulatorMode`) plus:
- `SignalPair`: `{ ns: SignalColor; ew: SignalColor }`
- `ActiveVehicle`: `{ vehicleId: string; vehicleType: VehicleType; direction: Direction; arrivedAt: Date }`
- `JunctionSnapshot`: Plain object containing `id`, `code`, `mode`, `currentPhase`, `phaseStartedAt`, `desiredSignals`, `actualSignals`, `nsQueueCount`, `ewQueueCount`, `nsLastGreenAt`, `ewLastGreenAt`, `targetDirection`, `emergencyDirection`, `manualDirection`, `manualExpiresAt`, `controllerStatus`, and `activeVehicles: ActiveVehicle[]`.

### 1.2 `packages/domain/src/invariants.ts` (Hard Safety Guards)
Implement pure validation helpers called before **every** state mutation:
- `SafetyInvariantError` (custom Error subclass).
- `phaseToSignals(phase: SignalPhase): SignalPair`: Deterministic mapping from persisted `currentPhase` to `{ ns, ew }` (eliminates ambiguous state reconstruction).
- `isClearancePhase(phase: SignalPhase): boolean`: Returns `true` for `'NS_YELLOW' | 'NS_ALL_RED' | 'EW_YELLOW' | 'EW_ALL_RED'`.
- `assertNoConflictingGreens(signals: SignalPair)`:
  - Throws `SafetyInvariantError` if `(signals.ns === 'GREEN' || signals.ns === 'YELLOW') && (signals.ew === 'GREEN' || signals.ew === 'YELLOW')`.
- `assertValidTransition(from: SignalPhase, to: SignalPhase)`:
  - Blocks direct `NS_GREEN -> EW_GREEN` or `EW_GREEN -> NS_GREEN`.
  - Enforces `GREEN -> YELLOW -> ALL_RED -> GREEN` (or `* -> FAIL_SAFE_RED` for emergency fault shutdown, and `FAIL_SAFE_RED -> ALL_RED_IDLE` for explicit recovery).

### 1.3 `packages/domain/src/fsm.ts` (`@marianmeres/fsm` Wrapper)
Create `createJunctionFsm(initialPhase: SignalPhase)` using `@marianmeres/fsm`:
- **States:** `ALL_RED_IDLE`, `NS_GREEN`, `NS_YELLOW`, `NS_ALL_RED`, `EW_GREEN`, `EW_YELLOW`, `EW_ALL_RED`, `FAIL_SAFE_RED`.
- **Transitions:**
  - `GRANT_NS`: `ALL_RED_IDLE | NS_ALL_RED | EW_ALL_RED -> NS_GREEN`
  - `GRANT_EW`: `ALL_RED_IDLE | NS_ALL_RED | EW_ALL_RED -> EW_GREEN`
  - `CLEAR_NS_YELLOW`: `NS_GREEN -> NS_YELLOW`
  - `CLEAR_NS_ALL_RED`: `NS_YELLOW -> NS_ALL_RED`
  - `CLEAR_EW_YELLOW`: `EW_GREEN -> EW_YELLOW`
  - `CLEAR_EW_ALL_RED`: `EW_YELLOW -> EW_ALL_RED`
  - `TRIGGER_FAIL_SAFE`: `* -> FAIL_SAFE_RED`
  - `RECOVER_IDLE`: `FAIL_SAFE_RED -> ALL_RED_IDLE`
  - *(Allowing `GRANT_NS` from `NS_ALL_RED` and `GRANT_EW` from `EW_ALL_RED` ensures an `EMERGENCY` arriving mid-clearance for the direction that was just clearing can safely take `GREEN` after the 2s `ALL_RED` buffer.)*
- Expose `transitionPhase(currentPhase, action)` which executes the FSM transition, maps the resulting phase via `phaseToSignals`, and runs `assertValidTransition` + `assertNoConflictingGreens`.

### 1.4 `packages/domain/src/scheduler.ts` (Deterministic Scoring & Arbitration)
Implement `evaluateNextAction(snapshot: JunctionSnapshot, now: Date)`:
1. **Guard — Mid-Clearance:** If `isClearancePhase(snapshot.currentPhase)` and `snapshot.controllerStatus === 'ONLINE'` and `snapshot.mode !== 'DEGRADED'`, return `{ action: 'HOLD', reason: 'CLEARANCE_IN_PROGRESS' }`.
2. **Priority 1 (`DEGRADED`):** If `controllerStatus !== 'ONLINE'` or `mode === 'DEGRADED'`, return `{ action: 'ENTER_FAIL_SAFE', targetDirection: null }` (or `HOLD` if already `FAIL_SAFE_RED`).
3. **Priority 2 (`EMERGENCY`):** Determine active emergency direction via **FIFO** (if `emergencyDirection` still has an active `EMERGENCY` vehicle, keep it; otherwise pick the direction of the earliest `arrivedAt` active `EMERGENCY` vehicle):
   - If opposing direction is `GREEN`, return `{ action: 'START_CLEARANCE', targetDirection: emergencyDir }`.
   - If `ALL_RED_IDLE` / `NS_ALL_RED` / `EW_ALL_RED`, return `{ action: 'GRANT_GREEN', targetDirection: emergencyDir }`.
   - If `emergencyDir` is already `GREEN`, return `{ action: 'HOLD' }`.
4. **Priority 3 (`MANUAL`):** If `mode === 'MANUAL'`:
   - If `manualExpiresAt && now >= manualExpiresAt`, flag `manualExpired: true` and fall through to `AUTOMATIC`.
   - Otherwise route toward `manualDirection` using the same clearance rules.
5. **Priority 4 (`AUTOMATIC`):** Compute scores for `NORTH_SOUTH` and `EAST_WEST`:
   $$\text{Score}(d) = (Q_d \times 10) + P_d + (W_d \times 0.5) + S_d$$
   - $Q_d$: count of active vehicles waiting in direction $d$.
   - $P_d$: max priority weight among active vehicles in direction $d$ (`EMERGENCY: 1000`, `TRUCK: 30`, `FORKLIFT: 20`, `EMPLOYEE_VEHICLE: 10`, empty: `0`).
   - $W_d$: elapsed wait seconds of the **oldest currently waiting vehicle** in direction $d$ (`Q_d > 0 ? Math.max(0, (now - minArrivedAt(d)) / 1000) : 0`). Using oldest active `arrivedAt` prevents idle corridors from triggering false starvation the instant a vehicle arrives.
   - $S_d$: `+50` if $Q_d > 0$ and $W_d \ge 45\text{s}$, else `0`.
   - **Hysteresis:** If a direction currently holds `GREEN` and $Q_{\text{current}} > 0$, require $\text{Score}(\text{opposing}) \ge \text{Score}(\text{current}) + 15$ to switch (bypassed when opposing $S_d > 0$ starvation is active or $Q_{\text{current}} = 0$). If both queues are `0`, return `{ action: 'HOLD' }`.

### 1.5 Domain Unit Tests (`packages/domain/tests/domain.test.ts`)
Write Vitest tests covering:
- Conflicting green/yellow rejection (`NS=GREEN, EW=GREEN` and `NS=YELLOW, EW=GREEN` throw `SafetyInvariantError`).
- Direct `NS_GREEN -> EW_GREEN` rejection.
- Mid-clearance emergency reversal (`NS_ALL_RED -> NS_GREEN` succeeds after clearance).
- Emergency preemption overriding `MANUAL` mode + FIFO handling when two emergencies arrive on opposing corridors.
- Manual override expiration (`now >= manualExpiresAt`) falling back to `AUTOMATIC`.
- Starvation boost (`W >= 45s`) overcoming queue size + hysteresis disadvantage, and idle corridor (`Q = 0`) producing `W = 0`.

> **Verification Checkpoint:** `npm run test:domain` passes 100% with zero DB or Next.js dependencies.

---

## Phase 2: Prisma 7 Singleton, Transactional OCC, Event Bus & Controller ACK Service (`lib/`) (40 mins)

### 2.1 `lib/prisma.ts` (Prisma 7 + `PrismaPg` Adapter)
```ts
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/lib/generated/prisma/client";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

function createPrismaClient() {
  const adapter = new PrismaPg({
    connectionString: process.env.DATABASE_URL!,
  });
  return new PrismaClient({ adapter });
}

export const prisma = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
```

### 2.2 `lib/junction-lookup.ts`
Helper `findJunctionByIdOrCode(tx, idOrCode: string)` querying `tx.junction.findFirst({ where: { OR: [{ id: idOrCode }, { code: idOrCode }] } })` so all API routes work cleanly whether called with `JUNCTION_A` or the CUID `id`.

### 2.3 `lib/concurrency.ts` (Transactional Optimistic Concurrency Control)
Implement `updateJunctionWithRetry<T>(idOrCode, mutator, maxRetries = 5)`:
1. Define a custom `OptimisticLockError`.
2. Loop `attempt = 1..maxRetries`:
   - Run `prisma.$transaction(async (tx) => { ... })`:
     1. Read latest `Junction` + active `vehicleStates` (`where: { isPresent: true }`).
     2. Execute `mutator(tx, junction)` which may also perform `VehiclePresence`, `TelemetryEvent`, `ControllerCommand`, or `AuditLog` writes inside `tx`, and returns `{ updates, result }`.
     3. Validate resulting desired/actual signals with `assertNoConflictingGreens`.
     4. Commit CAS update:
        ```ts
        const { count } = await tx.junction.updateMany({
          where: { id: junction.id, version: junction.version },
          data: { ...updates, version: { increment: 1 } },
        });
        if (count === 0) throw new OptimisticLockError();
        ```
     5. Return fresh `Junction` row + `result`.
   - If `OptimisticLockError` is caught (PostgreSQL automatically rolled back all side-table writes!), wait `10 * attempt + Math.random() * 15` ms and retry.
3. **After** the transaction commits, call `publishJunctionUpdate(updated.id, updated)` (and also publish by `updated.code`) on `lib/event-bus.ts`.

### 2.4 `lib/event-bus.ts` (SSE Bridge)
Global Node `EventEmitter` attached to `globalThis` (`setMaxListeners(100)`) with `publishJunctionUpdate(junctionId, payload)` and `subscribeJunctionUpdates(junctionId, listener)`.

### 2.5 `lib/controller-ack.ts` (Shared PLC ACK / Divergence Handler)
Create `handleControllerAck(input)` used by both the simulated PLC worker and `POST /api/controller/ack`:
- Inside `updateJunctionWithRetry`:
  - Look up `ControllerCommand` by `commandId`.
  - **If `status === 'ACK'`:**
    - Verify `assertNoConflictingGreens({ ns: actualNsSignal, ew: actualEwSignal })`.
    - Update `ControllerCommand` (`status: 'ACK'`, `actualNsSignal`, `actualEwSignal`, `respondedAt: new Date()`).
    - Check if actual matches command's desired signals:
      - **Match:** Update `actualNsSignal`, `actualEwSignal`. Only clear `pendingCommandId` if `junction.pendingCommandId === commandId`. If the junction already entered `DEGRADED` due to an earlier timeout (late ACK), keep `mode = 'DEGRADED'` and write `LATE_CONTROLLER_ACK` audit log instead of silently recovering.
      - **Mismatch:** Update `actual*` to reflect physical state, force `mode = 'DEGRADED'`, `currentPhase = 'FAIL_SAFE_RED'`, `desired = ALL_RED`, `degradedReason = 'SIGNAL_MISMATCH'`, clear `pendingCommandId`, write `FAIL_SAFE_TRIGGERED` audit log.
  - **If `status === 'NACK'`:**
    - Update `ControllerCommand` (`status: 'NACK'`, `respondedAt: new Date()`).
    - Force `mode = 'DEGRADED'`, `currentPhase = 'FAIL_SAFE_RED'`, `desired = ALL_RED` (leaving `actual*` untouched so desired-vs-actual divergence is visible), `degradedReason = 'CONTROLLER_NACK'`, clear `pendingCommandId`, write `FAIL_SAFE_TRIGGERED` audit log.
- After transaction commits, send `inngest.send({ name: 'controller/ack.received', data: { junctionId, commandId, status } })`.

---

## Phase 3: Durable State Orchestration with Inngest (`lib/inngest/`) (50 mins)

### 3.1 `lib/inngest/client.ts`
Initialize `new Inngest({ id: 'factory-interlock-system' })` with typed events:
- `junction/evaluate`: `{ data: { junctionId: string; trigger: string } }`
- `controller/command.dispatched`: `{ data: { junctionId: string; commandId: string; desiredNsSignal: SignalColor; desiredEwSignal: SignalColor } }`
- `controller/ack.received`: `{ data: { junctionId: string; commandId: string; status: 'ACK' | 'NACK' } }`
- `junction/manual.expire`: `{ data: { junctionId: string; expiresAt: string } }`
- `junction/starvation.check`: `{ data: { junctionId: string; direction: Direction } }`

### 3.2 `lib/inngest/functions/plc-simulator.ts` (Simulated PLC Worker)
Create `plcSimulatorWorker` listening to `controller/command.dispatched`:
1. **`step.run('load-simulator-config')`:** Read junction's persisted `simulatorMode` and `simulatorDelayMs` from PostgreSQL (survives restarts and Next.js HMR).
2. Switch on `simulatorMode`:
   - **`OFFLINE`:** Do nothing and return `{ dropped: true }` — `junctionStateMachine` will hit its 3s ACK timeout and enter `DEGRADED`.
   - **`AUTO_ACK`:** `await step.sleep('plc-wire-latency', `${Math.max(150, simulatorDelayMs)}ms`)`, then `step.run('send-ack')` -> calls `handleControllerAck({ status: 'ACK', actualNsSignal: desiredNsSignal, actualEwSignal: desiredEwSignal, ... })`.
   - **`NACK`:** `await step.sleep('plc-nack-latency', '150ms')`, then `step.run('send-nack')` -> calls `handleControllerAck({ status: 'NACK', ... })`.
   - **`DELAYED_ACK`:** `await step.sleep('plc-delayed-ack', `${Math.max(3500, simulatorDelayMs)}ms`)`, then `step.run('send-late-ack')` -> calls `handleControllerAck({ status: 'ACK', ... })` (intentionally exceeds the 3s timeout to verify `DEGRADED` + late-ACK handling).

### 3.3 `lib/inngest/functions/junction-engine.ts` (Race-Proof Serialized Engine)
Create `junctionStateMachine` with **per-junction serialization**:
```ts
concurrency: { limit: 1, key: "event.data.junctionId" }
```

**Race-Proof Dispatch Helper (`dispatchAndAwaitAck`):**
Never trigger `controller/ack.received` inside the same `step.run` that creates the command. Instead, register `step.waitForEvent` in parallel with `step.sendEvent`, and double-check PostgreSQL on timeout:
```ts
const [, ackEvent] = await Promise.all([
  step.sendEvent(`dispatch-${label}`, {
    name: "controller/command.dispatched",
    data: { junctionId, commandId, desiredNsSignal, desiredEwSignal },
  }),
  step.waitForEvent(`wait-ack-${label}`, {
    event: "controller/ack.received",
    timeout: "3s",
    if: `async.data.commandId == "${commandId}"`,
  }),
]);

// Defense-in-depth: re-read DB command status before declaring TIMEOUT
const verified = await step.run(`verify-ack-${label}`, async () => {
  const cmd = await prisma.controllerCommand.findUnique({ where: { id: commandId } });
  if (cmd?.status === "ACK") return { ok: true };
  // Real timeout or NACK -> enter DEGRADED / FAIL_SAFE_RED (leaving actual* untouched)
  await transitionToFailSafe(junctionId, commandId, cmd?.status === "NACK" ? "CONTROLLER_NACK" : "CONTROLLER_ACK_TIMEOUT");
  return { ok: false };
});
```

**Workflow Steps:**
1. **`step.run('evaluate-and-start-transition')`:**
   - Inside `updateJunctionWithRetry`: load junction + active vehicles, call `evaluateNextAction(snapshot, new Date())`.
   - If `manualExpired`: reset `mode = 'AUTOMATIC'`, `manualDirection = null`, `manualExpiresAt = null`, write `MANUAL_OVERRIDE_EXPIRED` audit log.
   - If `HOLD`: return `{ stepType: 'HOLD' }`.
   - If `ENTER_FAIL_SAFE`: transition FSM to `FAIL_SAFE_RED`, set `mode = 'DEGRADED'`, `desired = ALL_RED`, write `AuditLog`, return `{ stepType: 'FAIL_SAFE' }`.
   - If `START_CLEARANCE` (e.g., `NS_GREEN -> NS_YELLOW`): transition FSM to `NS_YELLOW`, update `currentPhase`, `phaseStartedAt`, `desired*`, `targetDirection`, create `ControllerCommand(PENDING)`, set `pendingCommandId`, write `AuditLog`, return `{ stepType: 'CLEARANCE', commandId, desiredNsSignal, desiredEwSignal }`.
   - If `GRANT_GREEN`: transition FSM to target `GREEN`, update `currentPhase`, `phaseStartedAt`, `desired*`, `nsLastGreenAt` or `ewLastGreenAt`, create `ControllerCommand(PENDING)`, set `pendingCommandId`, write `AuditLog`, return `{ stepType: 'GRANT_GREEN', commandId, desiredNsSignal, desiredEwSignal }`.
2. **Await Initial ACK:** Run `dispatchAndAwaitAck(...)`. If `!verified.ok`, terminate workflow.
3. **Mandatory Clearance Sequence (if `stepType === 'CLEARANCE'`):**
   - `await step.sleep('yellow-clearance-5s', '5s')`
   - `await step.run('transition-to-all-red')`: transition FSM `YELLOW -> ALL_RED`, update `currentPhase`, `phaseStartedAt`, `desired = ALL_RED`, create `ControllerCommand(PENDING)`, write `AuditLog`.
   - Run `dispatchAndAwaitAck(...)` for `ALL_RED`. If `!verified.ok`, terminate.
   - `await step.sleep('all-red-clearance-2s', '2s')`
   - `await step.run('grant-target-green')`:
     - Re-read latest `Junction` + active vehicles inside `updateJunctionWithRetry` (captures any `EMERGENCY` that arrived mid-clearance!).
     - If `mode === 'DEGRADED'` or `controllerStatus !== 'ONLINE'`, abort and stay `FAIL_SAFE_RED`.
     - Compute final target direction (`evaluateNextAction` on the fresh `ALL_RED` snapshot).
     - Transition FSM `ALL_RED -> GREEN`, update `currentPhase`, `phaseStartedAt`, `desired*`, `nsLastGreenAt` or `ewLastGreenAt`, create `ControllerCommand(PENDING)`, write `AuditLog`.
   - Run `dispatchAndAwaitAck(...)` for `GREEN`. If `!verified.ok`, terminate.
4. **Schedule Starvation Wake-up (if opposing corridor has waiting vehicles):**
   - If the opposing corridor has `Q_opposing > 0`, compute `starvationAt = oldestOpposingArrivedAt + 45_000ms` and emit `junction/starvation.check` with `ts: Math.max(Date.now() + 1000, starvationAt)` so starvation triggers automatically even if telemetry stops arriving.

### 3.4 `lib/inngest/functions/timers.ts`
Two lightweight functions that emit `junction/evaluate` when their scheduled `ts` arrives:
- `manualExpiryWorker` (listens to `junction/manual.expire`): verifies junction is still in `MANUAL` with `manualExpiresAt <= now`, then emits `junction/evaluate`.
- `starvationCheckWorker` (listens to `junction/starvation.check`): verifies junction is in `AUTOMATIC` with opposing vehicles waiting `>= 45s`, then emits `junction/evaluate`.

### 3.5 `app/api/inngest/route.ts`
Serve `[junctionStateMachine, plcSimulatorWorker, manualExpiryWorker, starvationCheckWorker]` via `serve({ client: inngest, functions: [...] })`.

> **Verification Checkpoint:** Sending a test `junction/evaluate` in the Inngest Dev UI (`http://localhost:8288`) executes `YELLOW (5s) -> ALL_RED (2s) -> GREEN`, ACKs via `plcSimulatorWorker` with zero timeouts, and records every step in `AuditLog`.

---

## Phase 4: Next.js REST API & SSE Route Handlers (`app/api/`) (60 mins)

### 4.1 `POST /api/telemetry/events` (`app/api/telemetry/events/route.ts`)
1. Validate payload with Zod (`event_id`, `junction_id`, `event_type`, `vehicle_id`, `vehicle_type`, `direction`, `sequence_no: z.number().int().nonnegative()`, `timestamp`). Return `400` on invalid input.
2. Inside transactional `updateJunctionWithRetry(payload.junction_id, ...)`:
   - Check if `TelemetryEvent.eventId` already exists -> return early with `{ duplicate: true }`.
   - Look up `VehiclePresence` for `(junction.id, vehicle_id)`.
   - **Out-of-order guard:** If `presence && sequence_no <= presence.lastSequenceNo`, insert `TelemetryEvent` with `applied: false` and return without altering `VehiclePresence` or queue counts.
   - **If `VEHICLE_ARRIVED`:**
     - Upsert `VehiclePresence` (`isPresent: true, lastSequenceNo: sequence_no, vehicleType, direction, arrivedAt: new Date(timestamp), clearedAt: null`).
   - **If `VEHICLE_CLEARED`:**
     - Upsert `VehiclePresence` (`isPresent: false, lastSequenceNo: sequence_no, vehicleType, direction, clearedAt: new Date(timestamp)`). *(Does NOT blindly decrement an unrelated vehicle's queue count!)*
   - **Authoritative Queue Recount:** Count active `VehiclePresence` (`isPresent: true`) per direction inside `tx` to set `nsQueueCount` and `ewQueueCount` — guarantees queues never drop below `0` and never drift under out-of-order events.
   - **Emergency FIFO Arbitration:**
     - Query active `EMERGENCY` vehicles ordered by `arrivedAt asc`.
     - If `mode !== 'DEGRADED'`:
       - If any active `EMERGENCY` exists: keep current `emergencyDirection` if an emergency is still present in that direction; otherwise set `emergencyDirection` to the earliest active emergency's direction and set `mode = 'EMERGENCY'`.
       - If no active `EMERGENCY` remains and `mode === 'EMERGENCY'`: clear `emergencyDirection` and revert `mode` to `manualDirection && manualExpiresAt && manualExpiresAt > now ? 'MANUAL' : 'AUTOMATIC'`.
   - Create `TelemetryEvent` (handle rare `P2002` race gracefully as `duplicate_ignored`) and write `AuditLog`.
3. After commit:
   - Emit `inngest.send({ name: 'junction/evaluate', data: { junctionId: junction.id, trigger: event_type } })`.
   - If `VEHICLE_ARRIVED` into an empty `RED` corridor, also schedule `junction/starvation.check` at `Date.now() + 45_000`.
4. Return `200 OK` with `{ status: 'processed' | 'duplicate_ignored' | 'stale_ignored', junction }`.

### 4.2 `POST /api/junctions/[id]/commands` (`app/api/junctions/[id]/commands/route.ts`)
1. Validate Zod discriminated union on `command`:
   - `MANUAL_GREEN_REQUEST`: requires `direction` (`NORTH_SOUTH | EAST_WEST`), optional `operator_id`, optional `ttl_seconds` (default `60`, min `5`, max `600`).
   - `RETURN_TO_AUTOMATIC`: clears manual override.
   - `RESET_DEGRADED`: explicit operator recovery from `DEGRADED` / `FAIL_SAFE_RED`.
2. Inside transactional `updateJunctionWithRetry`:
   - For `MANUAL_GREEN_REQUEST` / `RETURN_TO_AUTOMATIC`:
     - If `mode === 'EMERGENCY'` -> return `409 Conflict` (`"Cannot apply manual command during active EMERGENCY preemption"`).
     - If `mode === 'DEGRADED'` -> return `409 Conflict` (`"Junction is DEGRADED; run RESET_DEGRADED after restoring controller"`).
     - If `isClearancePhase(currentPhase)` (`NS_YELLOW | NS_ALL_RED | EW_YELLOW | EW_ALL_RED`) -> return `409 Conflict` (`"Clearance sequence in progress; retry after transition completes"`).
     - Apply `mode`, `manualDirection`, `manualExpiresAt`, and write `AuditLog`.
   - For `RESET_DEGRADED`:
     - If `simulatorMode === 'OFFLINE'` -> return `409 Conflict` (`"Controller is still OFFLINE; bring controller ONLINE before resetting"`).
     - Transition FSM `FAIL_SAFE_RED -> ALL_RED_IDLE`, set `mode = 'AUTOMATIC'`, `controllerStatus = 'ONLINE'`, `degradedReason = null`, `pendingCommandId = null`, write `DEGRADED_RESET` audit log.
3. Emit `junction/evaluate` (and for `MANUAL_GREEN_REQUEST`, emit `junction/manual.expire` with `ts: manualExpiresAt.getTime()`).
4. Return `202 Accepted` with updated junction.

### 4.3 `POST /api/controller/ack` (`app/api/controller/ack/route.ts`)
Use one unified Zod schema (aligns PRD and Execution Guide cleanly):
- **Mode A — Simulator Control** (`{ junction_id, simulator_mode: 'AUTO_ACK' | 'DELAYED_ACK' | 'NACK' | 'OFFLINE', delay_ms? }`):
  - Persists `simulatorMode` & `simulatorDelayMs` on `Junction` via `updateJunctionWithRetry`.
  - If `simulator_mode === 'OFFLINE'`: sets `controllerStatus = 'OFFLINE'`, transitions FSM to `FAIL_SAFE_RED`, sets `mode = 'DEGRADED'`, `desired = ALL_RED`, `degradedReason = 'CONTROLLER_OFFLINE'`, writes `FAIL_SAFE_TRIGGERED` audit log.
  - If switched back to `'AUTO_ACK'` while `controllerStatus === 'OFFLINE'`: updates `controllerStatus = 'ONLINE'` (stays `DEGRADED` until explicit `RESET_DEGRADED` so recovery is intentional and auditable!).
- **Mode B — Direct PLC Command Response** (`{ junction_id, command_id, status: 'ACK' | 'NACK' | 'OFFLINE' | 'DELAYED_ACK', actual_ns_signal?, actual_ew_signal?, delay_ms? }`):
  - `ACK` / `NACK`: calls shared `handleControllerAck(...)`.
  - `OFFLINE`: transitions junction to `DEGRADED` (`controllerStatus = 'OFFLINE'`, `desired = ALL_RED`).
  - `DELAYED_ACK`: schedules delayed `handleControllerAck` or updates `simulatorMode = 'DELAYED_ACK'` with `delay_ms`.

### 4.4 Junction Management & Audit History Routes
- `GET /api/junctions` (`app/api/junctions/route.ts`): Lists all junctions (`orderBy: { createdAt: 'asc' }`) including active `vehicleStates`.
- `POST /api/junctions` (`app/api/junctions/route.ts`): Validates `{ code, name }` with Zod, creates a junction in `ALL_RED_IDLE` / `AUTOMATIC` (handles duplicate `code` `P2002` with `409`), writes `JUNCTION_CREATED` audit log.
- `GET /api/junctions/[id]` (`app/api/junctions/[id]/route.ts`): Returns single junction (by `id` or `code`) with active `vehicleStates` and recent pending command.
- `GET /api/junctions/[id]/history` (`app/api/junctions/[id]/history/route.ts`): Queries `AuditLog` with optional `?eventType=`, `?direction=`, `?mode=`, and `?limit=` (default `100`, max `500`), ordered `createdAt: 'desc'`.

### 4.5 `GET /api/junctions/[id]/stream` (`app/api/junctions/[id]/stream/route.ts`)
```ts
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const target = await findJunctionByIdOrCode(prisma, id);
  if (!target) {
    return Response.json({ error: "Junction not found" }, { status: 404 });
  }

  const encoder = new TextEncoder();
  let closed = false;

  const stream = new ReadableStream({
    async start(controller) {
      const safeEnqueue = (payload: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(
            encoder.encode(`event: state_update\ndata: ${JSON.stringify(payload)}\n\n`)
          );
        } catch {
          closed = true;
        }
      };

      const sendSnapshot = async () => {
        if (closed) return;
        const junction = await prisma.junction.findUnique({
          where: { id: target.id },
          include: { vehicleStates: { where: { isPresent: true } } },
        });
        if (junction) safeEnqueue(junction);
      };

      await sendSnapshot();
      const unsubscribe = subscribeJunctionUpdates(target.id, safeEnqueue);
      const heartbeat = setInterval(sendSnapshot, 1500);

      req.signal.addEventListener("abort", () => {
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // Stream already closed
        }
      });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
```

---

## Phase 5: Startup Crash Recovery Hook (`instrumentation.ts`) (15 mins)

Create `instrumentation.ts` at the **project root** (native in Next.js 16 — no `next.config.ts` flag required):
- Inside `export async function register()` when `process.env.NEXT_RUNTIME === 'nodejs'`:
  1. Query any `Junction` with `pendingCommandId !== null` OR `currentPhase IN ('NS_YELLOW', 'NS_ALL_RED', 'EW_YELLOW', 'EW_ALL_RED')`.
  2. If `updatedAt < now - 5s` (or `phaseStartedAt < now - 10s`), transition safely to `DEGRADED` (`currentPhase = 'FAIL_SAFE_RED'`, `desired = ALL_RED`, `pendingCommandId = null`, `degradedReason = 'CRASH_RECOVERY_STALE_TRANSITION'`) and record `CRASH_RECOVERY_FAIL_SAFE` in `AuditLog`.
  3. For any healthy (`mode !== 'DEGRADED'`, `controllerStatus === 'ONLINE'`) junction with queued vehicles (`nsQueueCount > 0 || ewQueueCount > 0`), re-emit `junction/evaluate` so traffic resumes automatically after restart.

---

## Phase 6: Final Backend Verification Checklist

Verify all 6 scenarios via `curl` or your API collection before starting the Operator Console UI (`app/page.tsx`):
1. **Idempotency & Out-of-Order Queue Safety:** Send duplicate `event_id` twice -> second returns `duplicate_ignored`. Add `TRUCK-1` (`seq: 1`, `nsQueueCount = 1`), send out-of-order `VEHICLE_CLEARED` for `FORK-9` (`seq: 2`), then stale `VEHICLE_ARRIVED` for `FORK-9` (`seq: 1`) -> `nsQueueCount` stays `1` (never drops to `0` or corrupts `TRUCK-1`).
2. **Mandatory Clearance Timing:** Trigger arrival on `EAST_WEST` while `NORTH_SOUTH` is `GREEN` -> verify `NS_YELLOW` lasts `5s`, `NS_ALL_RED` lasts `2s`, then `EW_GREEN` activates, with every step logged in `AuditLog`.
3. **Emergency Preemption + Mid-Clearance Reversal:** Trigger `EMERGENCY` during `MANUAL` mode on the opposing corridor -> verify immediate `5s YELLOW -> 2s ALL_RED -> GREEN`. Also trigger an `EMERGENCY` on `NS` while `NS` is mid-clearance (`NS_YELLOW`) -> verify it safely completes `ALL_RED` then grants `NS_GREEN`.
4. **Fail-Safe Divergence & Recovery:** Set `simulator_mode` to `NACK`, `DELAYED_ACK` (`4000ms`), or `OFFLINE` -> verify `desired` locks to `ALL_RED`, `actual` preserves last confirmed PLC signals (visible divergence), junction enters `DEGRADED`, manual requests return `409`, and `RESET_DEGRADED` succeeds only after returning simulator to `AUTO_ACK`.
5. **Automatic Timers (Manual TTL & Starvation):** Set a `10s` manual override and send no further events -> verify automatic return to `AUTOMATIC` at `t = 10s`. Hold a vehicle waiting `>= 45s` on a `RED` corridor with no new events -> verify `junction/starvation.check` triggers a safe phase switch.
6. **Burst Concurrency:** Fire 5 simultaneous `POST /api/telemetry/events` + `POST /api/junctions/JUNCTION_A/commands` requests via `Promise.all` -> verify `version` increments cleanly with zero `500` errors, zero lost queue updates, and zero conflicting greens.

---

## Phase 7: Required Submission Deliverables (20 mins)

Before wrapping up, prepare the remaining assessment artifacts:
1. **API Collection / Docs:** Export a Postman/Bruno collection or runnable `scripts/verify-api.http` / `curl` script covering every endpoint and all 6 verification scenarios.
2. **`README.md` with all 6 mandatory sections:**
   1. Architecture & Concurrency Strategy (domain separation, transactional OCC, Inngest per-junction serialization).
   2. Scheduling & State Machine (exact scoring formula, wait time via oldest active `arrivedAt`, hysteresis, starvation, FSM transitions).
   3. Crash Recovery Protocol (Postgres persistence + Inngest step memoization + `instrumentation.ts` reconciliation).
   4. Assumptions / Questions / Requirement Issues (e.g., FIFO conflicting emergencies, direct `* -> FAIL_SAFE_RED` fault shutdown, `RESET_DEGRADED` recovery gate).
   5. Implementation Status & Next Steps.
   6. AI / Tool Usage.
