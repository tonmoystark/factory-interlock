# Frontend Execution Guide: Factory Floor Operator Console

**Stack:** Next.js 16.5 (App Router + Cache Components) • React 19.3 • TypeScript • Tailwind CSS v4 • `shadcn/ui` (`base-vega` / `@base-ui/react`) • `lucide-react` • `date-fns` • SSE

---

## Workspace Conventions & Installed Setup

- **Component Style:** `shadcn/ui` is configured with `"style": "base-vega"` (`@base-ui/react`), not Radix UI. Check component props when composing triggers (Base UI uses `render` instead of `asChild`).
- **Toast System:** Use `Toaster` and `toast` exported from `@/components/ui/toast` (`@base-ui/react/toast`) — already installed, no extra toast package needed.
- **No Extra State Libraries Needed:** Live state is driven by `EventSource` SSE + clean React hooks (`useJunctions`, `useJunctionStream`, `useAuditHistory`).
- **Shared Domain Engine:** Import `scoreDirection`, `isClearancePhase`, `HYSTERESIS_MARGIN`, and `STARVATION_THRESHOLD_SECONDS` directly from `@/packages/domain/src` for live scoring and clearance guards.
- **Next.js 16 Cache Components:** Keep `app/page.tsx` rendering the client `OperatorConsole` component cleanly without exporting forbidden `dynamic` route segment configs.

### Planned File Structure

```text
lib/
  frontend-types.ts                      # Serialized JSON DTOs matching backend API responses
  api-client.ts                          # Typed fetch wrappers with structured ApiError handling
hooks/
  use-junctions.ts                       # Fetches junction list + createJunction mutation
  use-junction-stream.ts                 # EventSource SSE subscription + reconnect/offline state
  use-audit-history.ts                   # Server-filtered AuditLog fetcher synced to SSE version
  use-now-tick.ts                        # 1s interval tick for live wait times, scores & countdowns
components/
  console/
    signal-badge.tsx                     # Reusable semantic signal light & mode/status badges
    console-header.tsx                   # App header, junction switcher, SSE status, + New Junction
    create-junction-dialog.tsx           # Modal form calling POST /api/junctions
    status-banners.tsx                   # Offline, DEGRADED divergence, and API error Alert banners
    intersection-canvas.tsx              # 4-way visual schematic (desired vs actual + countdown)
    queue-and-scoring-panel.tsx          # Active vehicle queues w/ 1-click Clear + live score breakdown
    control-panel.tsx                    # Telemetry simulator, manual overrides, PLC simulator controls
    stress-test-card.tsx                 # 1-click 5-event Concurrent Stress Test + inline result report
    audit-history-table.tsx              # Filterable immutable AuditLog table
    operator-console.tsx                 # Root client orchestrator combining all console panels
app/
  layout.tsx                             # Title, metadata, fonts, and global <Toaster />
  page.tsx                               # Renders <OperatorConsole />
```

---

## Phase 1: Typed Frontend DTOs & API Client (`lib/`)

### 1.1 `lib/frontend-types.ts`
Define exact JSON-serialized shapes matching the backend route responses:
- `VehiclePresenceDTO`: `{ id, junctionId, vehicleId, vehicleType, direction, isPresent, lastSequenceNo, arrivedAt: string | null, clearedAt: string | null, updatedAt: string }`
- `JunctionDTO`: All fields returned by `GET /api/junctions`, `GET /api/junctions/[id]`, and SSE `state_update`, including `vehicleStates: VehiclePresenceDTO[]`.
- `ControllerCommandDTO`: `{ id, junctionId, desiredNsSignal, desiredEwSignal, actualNsSignal, actualEwSignal, status, reason, dispatchedAt, respondedAt }`.
- `AuditLogDTO`: `{ id, junctionId, eventType, direction, mode, desiredState: { ns, ew }, actualState: { ns, ew }, reason, metadata, createdAt }`.
- `StressTestItemResult`: `{ label, endpoint, status, ok, detail, durationMs }`.

### 1.2 `lib/api-client.ts`
Create a typed `ApiError` class (`status`, `message`, `details`) and clean wrappers (`cache: "no-store"`):
- `fetchJunctions(): Promise<JunctionDTO[]>` -> `GET /api/junctions`
- `createJunction(input: { code: string; name: string }): Promise<JunctionDTO>` -> `POST /api/junctions`
- `fetchJunctionDetail(idOrCode: string)` -> `GET /api/junctions/[id]`
- `sendTelemetryEvent(payload)` -> `POST /api/telemetry/events`
- `sendOperatorCommand(idOrCode: string, payload)` -> `POST /api/junctions/[id]/commands`
- `sendControllerAck(payload)` -> `POST /api/controller/ack`
- `fetchAuditHistory(idOrCode: string, filters: { eventType?: string; direction?: string; mode?: string; limit?: number })` -> `GET /api/junctions/[id]/history`

Every wrapper parses JSON errors cleanly and throws `ApiError` (preserving `400` Zod field details and `409` conflict reasons so UI banners and toasts show the exact backend message).

---

## Phase 2: Real-Time SSE & Data Hooks (`hooks/`)

### 2.1 `hooks/use-now-tick.ts`
Lightweight `useNowTick(intervalMs = 1000)` hook returning a `Date` updated once per second so live wait timers (`W_d`), deterministic scores, clearance countdowns (`5s YELLOW` / `2s ALL_RED`), and manual TTL countdowns animate smoothly without extra network traffic.

### 2.2 `hooks/use-junctions.ts`
- Loads all junctions on mount via `fetchJunctions()`.
- Exposes `{ junctions, selectedId, setSelectedId, loading, error, backendOffline, refreshJunctions, addJunction }`.
- Defaults `selectedId` to the first returned junction (never hardcoding `JUNCTION_A` in UI logic).
- Supports syncing a live SSE `JunctionDTO` snapshot back into the list so mode badges in the switcher dropdown stay current.

### 2.3 `hooks/use-junction-stream.ts`
- Opens `new EventSource(\`/api/junctions/\${encodeURIComponent(junctionId)}/stream\`)` whenever `junctionId` changes.
- Listens to `"state_update"`, parses JSON into `JunctionDTO`, and sets `connectionStatus = "LIVE"`.
- On `onerror`, transitions `connectionStatus` to `"RECONNECTING"` (and `"OFFLINE"` after repeated failures) without wiping the last known snapshot.
- Exposes `{ junction, setJunctionOptimistic, connectionStatus, lastUpdatedAt, reconnect }` so mutation responses can update UI immediately before the next SSE frame arrives.
- Always closes `EventSource` on unmount or junction switch.

### 2.4 `hooks/use-audit-history.ts`
- Manages `{ eventType, direction, mode, limit }` filter state and fetches `fetchAuditHistory(junctionId, filters)`.
- Automatically re-fetches whenever `junctionId`, any filter, or `junctionVersion` (from SSE) changes (debounced ~150ms to coalesce rapid burst updates cleanly).

---

## Phase 3: App Shell, Header, Create Dialog & Status Banners

### 3.1 `app/layout.tsx`
- Update `metadata` (`title: "Factory Interlock Console"`, `description: "Real-time Factory Floor Traffic & Bay Interlock Operator Console"`).
- Mount `<Toaster />` from `@/components/ui/toast` inside `<body>` so every panel can dispatch `toast.add(...)` feedback.

### 3.2 `components/console/signal-badge.tsx`
Shared semantic visual primitives:
- `SignalLamp` (`RED | YELLOW | GREEN`, size `sm | md | lg`) with crisp high-contrast styling.
- `ModeBadge` (`AUTOMATIC`, `MANUAL`, `EMERGENCY`, `DEGRADED`).
- `ControllerBadge` (`ONLINE`, `OFFLINE`, `TIMEOUT`).
- `ConnectionBadge` (`LIVE`, `RECONNECTING`, `OFFLINE`).

### 3.3 `components/console/console-header.tsx` & `create-junction-dialog.tsx`
- Top sticky header with:
  - System title + live `ConnectionBadge`.
  - Junction switcher (`Select` populated from `junctions` with `code`, `name`, and mode badge).
  - `+ New Junction` button triggering `CreateJunctionDialog`.
- `CreateJunctionDialog`:
  - Uses `Dialog`, `Input`, `Label`, `Button` from `@/components/ui/`.
  - Auto-uppercases `code` (e.g., `JUNCTION_B`), validates non-empty `code` and `name`, shows inline `400`/`409` backend errors, calls `POST /api/junctions`, selects the new junction, and closes on `201`.

### 3.4 `components/console/status-banners.tsx`
- **Backend Offline Banner** (`variant="destructive"` `Alert`): Visible when SSE is `OFFLINE` or `fetchJunctions` fails, with a **Reconnect** button.
- **Safety Divergence / Degraded Banner**: Visible whenever `mode === "DEGRADED"` or `desired !== actual`, showing `degradedReason`, `desired` vs `actual` pair, and a direct shortcut to either restore controller `AUTO_ACK` or click `RESET_DEGRADED`.
- **Dismissible Command Error Banner**: Displays the most recent rejected API command (`409 Conflict` / `400 Bad Request`) with exact backend error text.

---

## Phase 4: Live Intersection Schematic, Queues & Deterministic Scoring

### 4.1 `components/console/intersection-canvas.tsx`
Visual 4-way factory corridor schematic built with clean responsive CSS Grid / SVG:
- Top & bottom lanes represent `NORTH_SOUTH`; left & right lanes represent `EAST_WEST`.
- Each corridor renders:
  - **Desired Signal Head** (`DESIRED`) and **Actual PLC Signal Head** (`ACTUAL`) side-by-side with illuminated 3-lamp traffic housings (`RED`, `YELLOW`, `GREEN`).
  - **Divergence pill** if `desired !== actual` on that corridor.
  - Active vehicle count badge and visual vehicle tokens (`AMB`, `TRK`, `FRK`, `EMP`) queued at the stop line.
- Center bay interlock box displays:
  - Current `SignalPhase` (e.g., `NS_GREEN`, `NS_YELLOW`, `NS_ALL_RED`, `FAIL_SAFE_RED`).
  - Live clearance progress bar (`Progress` from `@/components/ui/progress`) during `YELLOW` (`5s`) and `ALL_RED` (`2s`) transitions.
  - Active `ModeBadge`, `ControllerBadge`, `version` (`vN`), and manual TTL countdown when in `MANUAL` mode.

### 4.2 `components/console/queue-and-scoring-panel.tsx`
Side-by-side `NORTH_SOUTH` and `EAST_WEST` corridor cards:
- Converts `junction.vehicleStates` into `ActiveVehicle[]` and calls `scoreDirection("NORTH_SOUTH", activeVehicles, now)` & `scoreDirection("EAST_WEST", activeVehicles, now)` from `@/packages/domain/src`.
- Renders tabular breakdown:
  - `Queue (Q × 10)`
  - `Max Priority (P)`
  - `Wait Time (W × 0.5)`
  - `Starvation (S: +50 @ ≥45s)` — highlights in amber/rose when starvation is active.
  - `Total Score` + `+15` hysteresis badge on the currently `GREEN` corridor.
- Lists each active waiting vehicle with type badge, elapsed wait seconds, `seq`, and a 1-click **Clear** button (`POST /api/telemetry/events` with `VEHICLE_CLEARED` and `sequence_no: vehicle.lastSequenceNo + 1`).

---

## Phase 5: Operator Controls, PLC Simulator & 1-Click Concurrent Stress Test

### 5.1 `components/console/control-panel.tsx`
Uses `Tabs` (`Telemetry`, `Manual Override`, `PLC Controller`) inside a clean `Card`:
1. **Telemetry Tab:**
   - Direction toggle (`NORTH_SOUTH` / `EAST_WEST`) and vehicle type buttons (`TRUCK`, `FORKLIFT`, `EMPLOYEE_VEHICLE`, `EMERGENCY`) with instant dispatch.
   - Dedicated **Emergency Preemption** quick bar (`Emergency NS` / `Emergency EW`).
   - Edge-case verification shortcuts: **Replay Last Event (`event_id` Idempotency)** and **Send Stale Out-of-Order Event (`seq: 1` after `seq: 2`)** so evaluators can prove idempotency and out-of-order safety straight from the UI.
2. **Manual Override Tab:**
   - `Operator ID` input (default `OP-01`) and `TTL (seconds)` input (default `60`).
   - `Manual Green NS`, `Manual Green EW`, `Return to Automatic`, and `Reset Degraded` buttons — properly disabled with inline guidance during `EMERGENCY`, `DEGRADED`, or `isClearancePhase(junction.currentPhase)`.
3. **PLC Controller Tab:**
   - 4 mode buttons (`AUTO_ACK`, `DELAYED_ACK`, `NACK`, `OFFLINE`) showing the active persisted `simulatorMode`.
   - Configurable delay input (`ms`) for `DELAYED_ACK` (default `7500ms`).
   - Manual `Send ACK` / `Send NACK` triggers for any active `pendingCommandId`.

### 5.2 `components/console/stress-test-card.tsx`
High-visibility **Concurrent Stress Test** panel:
- 1-click **Run Concurrent Stress Test (5 Rapid Events)** button:
  - Captures `beforeVersion = junction.version`.
  - Fires 5 parallel requests via `Promise.allSettled`:
    1. `TRUCK` arrived `NORTH_SOUTH`
    2. `FORKLIFT` arrived `EAST_WEST`
    3. `FORKLIFT` arrived `EAST_WEST`
    4. `EMERGENCY` arrived `EAST_WEST`
    5. `MANUAL_GREEN_REQUEST` on `NORTH_SOUTH`
  - Shows a compact results table (each event's HTTP status, outcome, and response ms) plus an invariant summary badge confirming **0× `500` errors**, **OCC version progression**, and **No Conflicting Greens**.

---

## Phase 6: Filterable Audit Log, Assembly & UI Verification

### 6.1 `components/console/audit-history-table.tsx`
- Filter bar with `Select` controls for `Event Type`, `Direction`, and `Mode`, plus a `Refresh` button and row count badge.
- Scrollable `Table` (`ScrollArea` + `Table`) displaying immutable `AuditLog` entries with formatted timestamps (`HH:mm:ss.SSS`), event badges, mode badges, `desired -> actual` signal pairs, and reasons.
- Uses `Skeleton` during initial load and `Empty` state when filters match zero logs.

### 6.2 `components/console/operator-console.tsx` & `app/page.tsx`
- Responsive 2-column desktop layout (stacking cleanly on tablet/mobile):
  - **Top:** `ConsoleHeader` + `StatusBanners`.
  - **Main Grid (Left ~7 cols):** `IntersectionCanvas` + `QueueAndScoringPanel`.
  - **Main Grid (Right ~5 cols):** `ControlPanel` + `StressTestCard`.
  - **Bottom Full Width:** `AuditHistoryTable`.
- `app/page.tsx` renders `<OperatorConsole />`.

### 6.3 Frontend Verification Checklist
Verify against running `npm run dev` + `npm run inngest:dev`:
1. **Live SSE Updates:** Trigger a vehicle arrival and watch `desired` -> `actual` signals, queues, and phase countdown update in real time with zero page reload.
2. **Clearance Sequence & Button Guards:** Trigger a corridor switch and confirm `YELLOW (5s) -> ALL_RED (2s) -> GREEN` animates cleanly while manual override buttons disable during clearance.
3. **Emergency Preemption:** Dispatch an emergency during `MANUAL` mode and confirm mode flips to `EMERGENCY` and manual controls lock out with clear feedback.
4. **Desired vs. Actual Divergence & Recovery:** Switch PLC simulator to `OFFLINE` or `NACK`, verify divergence banner appears (`desired = ALL_RED`, `actual` preserved), confirm `RESET_DEGRADED` is blocked while `OFFLINE`, then restore `AUTO_ACK` and click `RESET_DEGRADED`.
5. **1-Click Concurrent Stress Test:** Click **Run Concurrent Stress Test** and verify inline report shows 0× `500` errors, clean `version` increment, and accurate queues.
6. **Filterable Audit History:** Filter by `eventType=PHASE_TRANSITION`, `direction=EAST_WEST`, and `mode=EMERGENCY` and confirm matching rows update immediately.
7. **Dynamic Junction Creation:** Create `JUNCTION_B` via the `+ New Junction` dialog, switch between `JUNCTION_A` and `JUNCTION_B`, and verify isolated state and SSE streams.
8. **Quality Gates:** Run `npm run lint`, `npx tsc --noEmit`, `npm run test:domain`, and `npm run build` with zero errors.
