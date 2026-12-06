# Frontend Product Requirements Document (PRD)

**Project:** Factory Floor Traffic & Bay Interlock System — Operator Console  
**Stack:** Next.js 16 (App Router) • React 19 • TypeScript • Tailwind CSS v4 • `shadcn/ui` (`base-vega` / `@base-ui/react`) • `lucide-react` • Server-Sent Events (SSE)

---

## 1. Purpose & Design Direction

The Operator Console is a real-time industrial Human-Machine Interface (HMI) for monitoring and controlling factory corridor intersections (`JUNCTION_A` initially, dynamically extensible to `JUNCTION_B–D` and beyond).

### Design Principles
- **Control-Room Clarity Over Decoration:** High-contrast neutral surface with strict semantic safety color coding:
  - **Emerald (`GREEN`)**: Active right-of-way / healthy `ONLINE` state.
  - **Amber (`YELLOW`)**: Mandatory 5s clearance warning / `DELAYED_ACK` caution.
  - **Rose / Red (`RED`)**: Stopped corridor, `EMERGENCY` preemption, `DEGRADED` fail-safe, or `OFFLINE` controller.
  - **Blue (`MANUAL`)**: Operator manual override active.
- **Zero Hardcoded Junctions:** All junctions are fetched dynamically from `GET /api/junctions`. Switching junctions seamlessly rebinds the SSE stream, controls, and audit log.
- **Intent-Only Interaction:** Operators trigger domain events (`VEHICLE_ARRIVED`, `VEHICLE_CLEARED`) and commands (`MANUAL_GREEN_REQUEST`, `RETURN_TO_AUTOMATIC`, `RESET_DEGRADED`) — never raw signal color writes.
- **Desired vs. Actual Transparency:** Both `desired` (commanded by Domain Engine) and `actual` (confirmed by physical PLC) signal heads are always rendered side-by-side, with an explicit **DIVERGENCE** indicator whenever `desired !== actual`.
- **Shared Domain Logic:** Live deterministic phase scores (`Q`, `P`, `W`, `S`, total) and clearance guards are computed on the client by importing `scoreDirection` and `isClearancePhase` directly from `@/packages/domain/src`, visually demonstrating framework-agnostic domain separation.

---

## 2. Core Functional Requirements

### 2.1 Live Intersection & Telemetry View
1. **4-Way Visual Intersection Schematic:**
   - Displays `NORTH_SOUTH` and `EAST_WEST` corridors intersecting at a central bay box.
   - Each corridor renders **two distinct signal heads**:
     - **Desired Signal** (`desiredNsSignal` / `desiredEwSignal`) — commanded state.
     - **Actual Signal** (`actualNsSignal` / `actualEwSignal`) — PLC-confirmed physical state.
   - Highlights any `desired !== actual` mismatch with a clear divergence callout banner on the schematic.
   - Shows live clearance phase progress during `NS_YELLOW` / `EW_YELLOW` (`5s` countdown) and `NS_ALL_RED` / `EW_ALL_RED` (`2s` countdown) derived from `phaseStartedAt`.
2. **Operational Telemetry Strip:**
   - **Active Mode Badge:** `AUTOMATIC`, `MANUAL` (with live TTL remaining countdown), `EMERGENCY` (with active emergency corridor), or `DEGRADED` (with `degradedReason`).
   - **Current FSM Phase:** Exact persisted `SignalPhase` (`ALL_RED_IDLE`, `NS_GREEN`, `NS_YELLOW`, `NS_ALL_RED`, `EW_GREEN`, `EW_YELLOW`, `EW_ALL_RED`, `FAIL_SAFE_RED`).
   - **Controller Health:** `ONLINE`, `OFFLINE`, or `TIMEOUT`, active `simulatorMode` (`AUTO_ACK`, `DELAYED_ACK`, `NACK`, `OFFLINE`), and `pendingCommandId` badge when awaiting ACK.
   - **Concurrency Metadata:** Monotonic OCC `version` counter and SSE connection badge (`LIVE` / `RECONNECTING` / `OFFLINE`).
3. **Corridor Queues & Live Deterministic Scoring:**
   - Displays `nsQueueCount` and `ewQueueCount` alongside each waiting vehicle from `vehicleStates` (`vehicleId`, `vehicleType`, wait duration, and a 1-click **Clear** button emitting `VEHICLE_CLEARED` with `lastSequenceNo + 1`).
   - Displays real-time deterministic scoring breakdown per corridor (`Q × 10`, `P`, `W × 0.5`, `S` starvation bonus `+50` at `W >= 45s`, and `+15` hysteresis indicator) updated every second using `@/packages/domain/src`.
4. **Zero-Reload Real-Time Updates:**
   - Subscribes to `GET /api/junctions/[id]/stream` (`event: state_update`) via browser `EventSource`.
   - Automatically reflects phase transitions, PLC ACKs, manual TTL expirations, and concurrent stress-test mutations with zero page reloads.

---

### 2.2 Operator Control & Simulation Panel

Organized into clear tabbed or stacked control cards using `shadcn/ui`:

1. **Vehicle Telemetry Simulator (`POST /api/telemetry/events`):**
   - Form / quick-trigger buttons to dispatch `VEHICLE_ARRIVED` for `NORTH_SOUTH` or `EAST_WEST` across all 4 priorities (`EMERGENCY`, `TRUCK`, `FORKLIFT`, `EMPLOYEE_VEHICLE`).
   - Dedicated high-visibility **Emergency Preemption** quick buttons (`Dispatch Emergency NS` / `Dispatch Emergency EW`) so evaluators can test emergency preemption in one click.
   - Auto-generates unique `event_id`, readable `vehicle_id` (e.g., `TRK-104`, `FRK-208`, `EMG-01`), and `sequence_no: 1`, plus optional toggle to test **Duplicate `event_id`** or **Out-of-Order `sequence_no`** edge cases.
2. **Manual Override & Recovery Controls (`POST /api/junctions/[id]/commands`):**
   - `Request NS Green` (`MANUAL_GREEN_REQUEST`, `NORTH_SOUTH`) with configurable TTL (`5–600s`, default `60s`) and `operator_id`.
   - `Request EW Green` (`MANUAL_GREEN_REQUEST`, `EAST_WEST`).
   - `Return to Automatic` (`RETURN_TO_AUTOMATIC`).
   - `Reset Degraded Mode` (`RESET_DEGRADED`) — highlighted when junction is in `DEGRADED` mode and disabled with explanation while `simulatorMode === "OFFLINE"`.
3. **PLC Controller Simulator (`POST /api/controller/ack`):**
   - Mode selector buttons to switch persisted `simulator_mode` between `AUTO_ACK`, `DELAYED_ACK` (default `7500ms` to exceed `6s` ACK timeout), `NACK`, and `OFFLINE`.
   - Direct manual `Send ACK` / `Send NACK` buttons when a `pendingCommandId` is active (allows manual PLC confirmation testing during `DELAYED_ACK` or `OFFLINE`).
4. **1-Click "Concurrent Stress Test" Panel:**
   - Fires **5 rapid simultaneous requests** via `Promise.all` against the active junction:
     1. `VEHICLE_ARRIVED` — `TRUCK` on `NORTH_SOUTH`
     2. `VEHICLE_ARRIVED` — `FORKLIFT` on `EAST_WEST`
     3. `VEHICLE_ARRIVED` — `FORKLIFT` on `EAST_WEST`
     4. `VEHICLE_ARRIVED` — `EMERGENCY` on `EAST_WEST`
     5. `MANUAL_GREEN_REQUEST` on `NORTH_SOUTH`
   - Displays an inline result breakdown showing:
     - Every request's HTTP status (`200`, `202`, or `409 Conflict` when manual command races an emergency) and latency.
     - Verification summary confirming **0× `500` errors**, OCC `version` delta (`vN -> vM`), and **zero conflicting greens**.

---

### 2.3 Filterable Audit & Event History

- Powered by `GET /api/junctions/[id]/history` with server-side filters:
  - **Event Type** dropdown (`ALL`, `PHASE_TRANSITION`, `TELEMETRY_INGESTED`, `TELEMETRY_STALE_IGNORED`, `EMERGENCY_PREEMPT`, `MANUAL_OVERRIDE`, `MANUAL_OVERRIDE_EXPIRED`, `RETURN_TO_AUTOMATIC`, `CONTROLLER_ACK`, `LATE_CONTROLLER_ACK`, `CONTROLLER_SIMULATOR_UPDATED`, `FAIL_SAFE_TRIGGERED`, `DEGRADED_RESET`, `CRASH_RECOVERY_FAIL_SAFE`, `JUNCTION_CREATED`).
  - **Direction** filter (`ALL`, `NORTH_SOUTH`, `EAST_WEST`).
  - **Mode** filter (`ALL`, `AUTOMATIC`, `MANUAL`, `EMERGENCY`, `DEGRADED`).
  - Manual **Refresh** button + automatic re-fetch whenever the active junction's SSE `version` changes.
- Table columns: Timestamp (tabular mono), Event Type badge, Mode badge, Direction, Desired vs. Actual signal indicators, and Reason.

---

### 2.4 Junction Management & Error Handling

1. **Junction Switcher & Dynamic Creation:**
   - Top-bar `Select` dropdown listing all junctions from `GET /api/junctions` (showing `code`, `name`, and live mode dot).
   - **+ New Junction** button opening a `Dialog` form (`code` e.g. `JUNCTION_B`, `name` e.g. `Junction B - Loading Dock`) submitting to `POST /api/junctions`, refreshing the list, and automatically switching to the newly created junction.
2. **Loading, Disabled & Conflict UX:**
   - Every action button shows an inline spinner while its request is in flight.
   - Manual override buttons disable automatically during active clearance phases (`NS_YELLOW`, `NS_ALL_RED`, `EW_YELLOW`, `EW_ALL_RED`), active `EMERGENCY`, or `DEGRADED` mode, with concise status guidance explaining why.
   - `RESET_DEGRADED` disables when `simulatorMode === "OFFLINE"` with guidance to restore controller `ONLINE` first.
   - All `400` / `409` / `500` rejections surface cleanly via both toast notifications (`@/components/ui/toast`) and a dismissible inline error `Alert` banner — never silent failures or browser alerts.
   - Persistent top-level **Backend Offline / Stream Disconnected** `Alert` banner whenever SSE disconnects or `/api/junctions` is unreachable, with a 1-click **Reconnect** button.

---

## 3. UI State & Action Guard Matrix

| Current Junction State | Manual Green / Return Auto | Reset Degraded | Vehicle Telemetry | PLC Simulator Controls |
|---|---|---|---|---|
| `AUTOMATIC` (steady) | Enabled | Disabled (healthy) | Enabled | Enabled |
| `MANUAL` (steady) | Enabled | Disabled (healthy) | Enabled | Enabled |
| Clearance (`YELLOW` / `ALL_RED`) | Disabled (`409` clearance active) | Disabled (healthy) | Enabled (arrivals/emergencies captured) | Enabled |
| `EMERGENCY` | Disabled (`409` emergency active) | Disabled (healthy) | Enabled (clear emergency to exit) | Enabled |
| `DEGRADED` (`controllerStatus = ONLINE`) | Disabled (`409` degraded) | **Enabled (Primary CTA)** | Enabled | Enabled |
| `DEGRADED` (`simulatorMode = OFFLINE`) | Disabled (`409` degraded) | Disabled (restore controller first) | Enabled | **Enabled (Restore `AUTO_ACK` CTA)** |
| Backend Unreachable | Disabled + Offline Banner | Disabled + Offline Banner | Disabled + Offline Banner | Disabled + Offline Banner |

---

## 4. Backend API Integration Contract

| Endpoint | Method | Used By | Expected Statuses |
|---|---|---|---|
| `/api/junctions` | `GET` | Junction switcher & initial load | `200`, `500` |
| `/api/junctions` | `POST` | Create Junction Dialog (`{ code, name }`) | `201`, `400`, `409` |
| `/api/junctions/[id]` | `GET` | Initial snapshot & recent commands fallback | `200`, `404` |
| `/api/junctions/[id]/stream` | `GET` (SSE) | Primary live state stream (`event: state_update`) | `200` (`text/event-stream`), `404` |
| `/api/telemetry/events` | `POST` | Vehicle Simulator, Queue Clear, Stress Test | `200`, `400`, `404` |
| `/api/junctions/[id]/commands` | `POST` | Manual Override, Return Auto, Reset Degraded, Stress Test | `202`, `400`, `404`, `409` |
| `/api/controller/ack` | `POST` | PLC Simulator mode buttons & direct ACK/NACK | `200`, `202`, `400`, `404`, `409` |
| `/api/junctions/[id]/history` | `GET` | Filterable Audit Log (`?eventType=&direction=&mode=&limit=`) | `200`, `400`, `404` |
