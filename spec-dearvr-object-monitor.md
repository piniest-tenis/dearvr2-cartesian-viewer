# dearVR Object Monitor — Specification

- **Status:** Draft (interview complete, red-team pass complete)
- **Date:** 2026-12-16
- **Baseline:** Greenfield — no codebase baseline (`capturedAtCommit: null`)
- **Input:** Free-text requirement (verbal)

---

## 1. Overview / Problem Statement

A producer mixes spatial audio with multiple **dearVR PRO 2** instances (Dear Reality's 3D
spatializer), one per DAW track. Each instance places its source at an XYZ position via its own
graphical pad. To see the whole scene, the producer currently has to open every plugin's pad
individually — there is no single view of where everything is.

**This tool provides one shared, real-time 3D view of every dearVR object's position**, driven
directly by the XYZ parameters of each instance. It is a **read-only monitor**: it displays object
positions; it does not move objects, write automation, or record trajectories.

Primary target: **Reaper**. Ableton Live is deferred (see §10, §17).

---

## 2. Goals & Non-Goals

### Goals

- Read the XYZ position of each dearVR PRO 2 instance on individual tracks, in real time during
  playback.
- Render all objects in a single shared 3D scene with a static listener at the origin.
- Auto-discover instances, label them from track names, and allow per-project overrides
  (rename / recolor / hide).
- Support **9–32 objects** without degrading the DAW's responsiveness.
- Run on **Windows** first, with the architecture kept portable to macOS/Linux.

### Non-Goals (v1)

- **No write-back / control** — the tool never moves objects or sets parameters.
- **No trajectory recording** — motion trails are visual-only; positions are not persisted as data.
- **No head-tracked listener** — the listener is static at the origin.
- **No Ableton bridge in v1** — deferred (§17). Reaper-only.
- **No polar-mode conversion** in the common path — instances are assumed to be in Cartesian
  (XYZ) mode; a fallback is specified in §9.

---

## 3. Users & Context

- **Single user**, solo studio mixing. Latency tolerance is soft; stability and non-disruption of
  the DAW matter more than microsecond accuracy.
- The viewer is inherently a secondary surface to the DAW window.

---

## 4. Architecture

Three cooperating processes, with a **per-DAW bridge → local relay → browser viewer** topology.
The viewer is DAW-agnostic; only the bridge is DAW-specific.

```
┌─────────────────────────────┐     JSON state file     ┌──────────────────────────┐
│  Reaper (host)              │      (temp file)        │  Relay (Node.js)         │
│                             │ ──────────────────────► │  - file/OSC in            │
│  dearVR PRO 2  × N tracks   │                          │  - normalize/sanitize     │
│      │                      │                          │  - staleness tracking     │
│      ▼                      │                          │  - per-project config     │
│  Bridge (Lua ReaScript)     │                          │  - HTTP static serve      │
│  - discover instances       │                          │  - WebSocket out          │
│  - poll TrackFX_GetParam    │                          └────────────┬─────────────┘
│  - write JSON state file    │                                       │ WebSocket
└─────────────────────────────┘                                       ▼
                                                          ┌──────────────────────────┐
                                                          │  Viewer (three.js)       │
                                                          │  browser tab / later     │
                                                          │  native window           │
                                                          └──────────────────────────┘
```

- **Reaper bridge** — a Lua ReaScript (`reaper.defer` loop) that discovers dearVR instances,
  polls `TrackFX_GetParam` for X/Y/Z, and writes a JSON state file (no LuaSocket required —
  Reaper does not bundle it).
- **Relay** — a local Node.js process. Watches the bridge's JSON state file (and/or OSC/UDP) in,
  WebSocket out, serves the static viewer over HTTP on `127.0.0.1`. Holds last-known positions,
  staleness timers, and per-project config.
- **Viewer** — a three.js app in a browser tab (later, an always-on-top native window running the
  same code).

The relay hop exists because browsers cannot receive raw UDP. The Reaper bridge ships positions
via a JSON state file (LuaSocket is unavailable); OSC/UDP remains an alternative ingest for
future bridges (e.g. Ableton).

---

## 5. Data Flow & Transport Protocol

> **Transport:** the Reaper bridge ships positions via a **JSON state file** the relay watches
> (LuaSocket is not bundled with Reaper). OSC/UDP is the alternative ingest. Full contract:
> `docs/transport-protocol.md`.

### Addressing / object identity

Every object has a **stable ID** derived from the Reaper track GUID (not the mutable track name).
Positions are namespaced per object:

```
/obj/<stableId>/x   <float 0-1>
/obj/<stableId>/y   <float 0-1>
/obj/<stableId>/z   <float 0-1>
/obj/<stableId>/alive  <0|1>          # presence/validity flag
/bridge/heartbeat   <timestamp>       # low-rate source liveness
/bridge/transport   <play|stop|scrub> # transport state, for paused-vs-live UI
```

- A `seq` (monotonic per-object sequence number) accompanies each position; the relay drops
  out-of-order messages.
- `alive=0` (or a missing heartbeat) is the signal for staleness — **never** synthesize a `0.0`
  coordinate to mean "absent". A legitimate value of zero is always distinguishable from "not
  reporting".

### Coordinate convention & units

- **Transport units are normalized 0–1**, matching the plugin's VST3 parameter values directly
  (verified — see `docs/dearvr-param-surface.md`). The bridge sends what it reads; the viewer maps
  0–1 to display space (center = 0.5).
- **Convention:** X right, Y up, Z forward, **right-handed** (three.js native); a per-project axis
  override corrects any handedness/up-axis mismatch.

### Sanitization & backpressure

- The relay rejects non-finite (NaN/∞) and clamps out-of-range values before forwarding over
  WebSocket; the viewer additionally guards every position assignment with `Number.isFinite`.
- The relay keeps a **bounded, drop-oldest** queue per WebSocket client (positions are ephemeral;
  coalescing to latest-state is preferred over unbounded buffering).

---

## 6. Object Model, Identity & Configuration

### Discovery

The Reaper bridge scans tracks for dearVR PRO 2 instances. Discovery is **debounced** (on project
change and every N seconds), and stable identities are cached between scans; the cache is
re-validated against the plugin name/type on each read and invalidated on mismatch, so a
track/FX insertion or deletion never causes silent cross-talk.

### Labels & overrides

- Default label = track name; default color = auto-assigned.
- Overrides (rename / recolor / hide) are keyed by **stable ID**, never by track name.
- **Empty or duplicate** track names get a stable disambiguating suffix (e.g. `Guitar L #2`,
  `[Track 3]`) so the legend stays unambiguous.
- **Precedence:** override-wins. Config is persisted only on explicit save, avoiding
  read-modify-write races during live discovery.

### Config storage

Per-project JSON config (one file per project), storing labels, colors, hidden flags, and the
axis-mapping override. Stored next to the project; portable alongside the Reaper `.rpp`.

---

## 7. Viewer / UI (three.js)

### v1 must-haves

- **Grid + origin/listener marker** (floor grid, coordinate axes, marker at origin).
- **Object labels** next to each marker.
- **Preset views** (top, front, side, isometric) — one click.
- **Motion trails** (fading path history per object).
- **Coordinate readout** — X/Y/Z and distance-to-origin for the hovered/selected object.
- **Object list/legend** — every object, its color, and current position.

### Camera

- Manual navigation is **constrained orbit: yaw + zoom only** (no free pitch), with snap-back to
  presets.
- **Preset views may pitch** to any orientation — including straight-down "Top" — even though
  manual orbit cannot.

### State handling

- Missing/offline objects render **stale/greyed** at their last known position.
- A source-offline banner and a per-bridge "last update" indicator distinguish a dead bridge from
  stationary objects.

---

## 8. Error Handling & Robustness

- **Presence vs zero:** explicit `alive` flag + timeout-based staleness (§5). A missing parameter
  is never emitted as `0.0`.
- **Non-finite values:** sanitized at the relay and guarded in the viewer (§5).
- **Bridge liveness:** low-rate heartbeat; relay flags "source offline"; viewer shows a distinct
  banner.
- **Relay restart:** on every WebSocket connect the relay pushes a **full state snapshot**
  (positions, object map, overrides, staleness); the browser auto-reconnects with exponential
  backoff and a "reconnecting…" overlay.
- **Non-blocking bridge:** LuaSocket `settimeout(0)` for non-blocking sends; bounded per-defer
  work (max N polls per tick) with yields to Reaper between batches, so the UI thread never
  stalls.
- **Logging:** the relay and bridge log per-object message counts, last-seen timestamps,
  param-resolution results (including failures), and rejected/invalid messages.

---

## 9. dearVR Parameter Surface & Polar Fallback

**Verified** (see `docs/dearvr-param-surface.md`): dearVR PRO 2 (VST3) exposes **39 parameters**
with **X/Y/Z at fixed indices 4/5/6**, normalized 0–1, and both polar (indices 1/2/3) and
Cartesian (4/5/6) always present and kept in sync.

- **No polar fallback is needed** — the bridge always reads X/Y/Z directly, regardless of the
  plugin's active `Coordinate System` mode. This resolves the earlier "Cartesian-only" risk (D28).
- **Vendor-update resilience:** a parameter **name-alias table** keyed by plugin version, version
  detection at bridge startup, and a positional/index fallback with a user-visible warning.

---

## 10. Security Considerations

The relay is a localhost service. The following risks were identified and **explicitly accepted by
the user** as known non-goals for a single-user local tool:

1. **No WebSocket Origin check** — a malicious webpage could open `ws://127.0.0.1:<port>` and read
   positions and track names (cross-site WebSocket hijacking).
2. **Static-file path traversal** — the HTTP handler must still confine path resolution to the
   static root (a cheap, recommended hardening even if Origin checking is skipped).
3. **Unauthenticated OSC/UDP** — any local process could spoof positions.

These are documented so they are not silently dropped. Recommended (not applied, per user): add
the one-line WebSocket Origin allowlist and use path-confined static serving; these are cheap and
materially reduce the first two risks.

---

## 11. Performance & Scaling

- **Scale target:** 32 objects × 3 params = 96 parameter reads per poll.
- **Polling budget:** benchmark `TrackFX_GetParam` cost at 32 instances and choose a safe rate
  (expected ~15–20 Hz) rather than assuming 30+ Hz. Per-frame work is bounded and yielded.
- **Relay:** bounded per-client queues; drop-oldest/coalesce under backpressure.
- **Viewer:** render driven by WebSocket events; markers use pooled geometries to avoid per-frame
  allocation at 32 objects.

---

## 12. Deployment & Operations

- **OS:** Windows first; the stack (Lua ReaScript, Node, three.js) is portable to macOS/Linux.
- **LuaSocket:** not bundled with Reaper. Ship a known-good LuaSocket build plus a setup script
  that installs it to Reaper's correct Lua path; detect absence at bridge startup and surface a
  clear setup error.
- **Launcher:** a single command/script starts the relay and opens the viewer; the viewer shows a
  connection-status panel (bridge seen? last message age? WS clients?).
- **npm supply chain:** commit a `package-lock.json`, pin exact versions, and keep the dependency
  set minimal (`osc`, `ws`, static serving via a well-audited middleware).

---

## 13. Testing Strategy

- **Unit:** polar→Cartesian conversion, axis/handedness mapping, OSC encode/decode, sequence/order
  dropping, NaN/out-of-range sanitization, duplicate-name suffixing.
- **Integration (manual spike):** against a real Reaper project with N dearVR instances — verify
  parameter discovery, name resolution, and live position streaming.
- **Robustness:** kill the relay mid-stream (snapshot/reconnect), kill the bridge (source-offline
  banner), insert/delete tracks mid-session (identity cache invalidation), feed NaN/out-of-range
  (scene survives).
- **Performance:** measure Reaper UI jank vs poll rate at 32 objects; tune the rate accordingly.

---

## 14. Edge Cases

- Instance present but not yet processing audio (returns NaN before first event) → sanitized, shown
  stale until valid.
- Track removed / FX removed mid-session → identity cache invalidated; object goes stale/greyed.
- Empty or duplicate track names → disambiguating suffix.
- Relay down → bridge sends into the void; viewer/source indicator shows no relay.
- Transport paused vs stationary object → bridge `transport` state distinguishes them.
- Background/occluded browser tab → positions update in memory but rendering pauses; documented
  "keep the viewer visible" caveat (native window later removes this).
- First position change after idle shows a slight one-frame lag (bridge ~10 Hz read + relay poll);
  logged as an investigate/fix-later item (GitHub issue #10).

---

## 15. Decisions Log

| ID  | Topic                        | Decision                                                                                     | Rationale                                                                                             | Source    | Date       |
| --- | ---------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | --------- | ---------- |
| D1  | Core job                     | Read-only monitor — see all objects in one shared 3D view                                     | Primary need is visibility, not control; avoids write-back/undo/fight semantics                        | Interview | 2026-12-16 |
| D2  | Liveness                     | Real-time, follows playback                                                                   | Scene must animate as automation moves objects                                                        | Interview | 2026-12-16 |
| D3  | Scale                        | 9–32 objects                                                                                  | Session-sized; polling stays viable but batching matters                                               | Interview | 2026-12-16 |
| D4  | Reference frame              | Static listener at origin, world frame                                                        | No head tracking; shared space is object-absolute                                                      | Interview | 2026-12-16 |
| D5  | Users/context                | Solo, studio mixing; latency soft                                                            | Stability and non-disruption of the DAW matter most                                                   | Interview | 2026-12-16 |
| D6  | Viewer home                  | Web app (three.js) in browser                                                                 | Richest 3D for least effort; DAW-agnostic                                                              | Interview | 2026-12-16 |
| D7  | Coordinate mode              | Cartesian XYZ only                                                                             | Instances run in Cartesian mode; bridge reads X/Y/Z directly                                           | Interview | 2026-12-16 |
| D8  | Object mapping               | Hybrid: auto-discover + overrides                                                              | Zero setup with manual control where needed                                                           | Interview | 2026-12-16 |
| D9  | Config scope                 | Per-project                                                                                    | Each song has its own object map                                                                       | Interview | 2026-12-16 |
| D10 | OS targets                   | Windows now, portable later                                                                   | Primary machine is Windows; stack is already portable                                                  | Interview | 2026-12-16 |
| D11 | Missing object               | Show stale/greyed at last position                                                            | Most informative; distinguishes absent from stationary                                                 | Interview | 2026-12-16 |
| D12 | v1 features / camera         | Grid+origin, labels, presets, trails, readout, legend; orbit = yaw/zoom only                  | Full mixer-oriented surface without free-orbit disorientation                                         | Interview | 2026-12-16 |
| D13 | DAW phasing                  | Reaper first; Ableton later (subsequently deferred)                                           | Reaper's ReaScript path is the clean one                                                              | Interview | 2026-12-16 |
| D14 | Security posture             | Accept all three localhost risks (Origin, path traversal, OSC spoof)                          | Single-user local tool; risks accepted and documented                                                  | Red Team  | 2026-12-16 |
| D15 | Camera pitch                 | Presets may pitch to any orientation; manual orbit stays yaw/zoom                             | Reconciles "Top" preset with yaw-only orbit                                                           | Red Team  | 2026-12-16 |
| D16 | Throttling                   | Browser tab now, always-on-top native window later (same code)                                | Native window is immune to tab throttling; defer shell dependency                                     | Red Team  | 2026-12-16 |
| D17 | Ableton scope                | Defer Ableton entirely                                                                        | LOM exposes only configured params → auto-discovery impossible; revisit if side-channel                 | Red Team  | 2026-12-16 |
| D18 | Minor findings depth         | Resolve all 10 as engineering decisions                                                        | Cheap, improve robustness; user chose full depth                                                       | Red Team  | 2026-12-16 |
| D19 | Presence vs zero             | Explicit `alive` flag + timeout staleness; never synthesize zeros                             | A missing param must not render as live-at-origin                                                      | Red Team  | 2026-12-16 |
| D20 | Non-finite values            | Sanitize at relay + `Number.isFinite` guard in viewer                                         | One NaN must not blank the scene                                                                       | Red Team  | 2026-12-16 |
| D21 | Bridge liveness              | Low-rate heartbeat + per-source offline detection                                             | Distinguish dead bridge from stationary objects                                                        | Red Team  | 2026-12-16 |
| D22 | Relay restart                | Full state snapshot on WS connect + auto-reconnect backoff                                    | Browser self-heals without manual reload; overrides survive                                            | Red Team  | 2026-12-16 |
| D23 | Polling budget               | Benchmark `TrackFX_GetParam`; safe rate ~15–20 Hz; bounded per-frame work                     | Avoid UI jank on Reaper's UI thread                                                                   | Red Team  | 2026-12-16 |
| D24 | OSC identity                 | `/obj/<stableId>/{x,y,z}` keyed by track GUID                                                  | Prevents cross-talk; identity stable across track edits                                                | Red Team  | 2026-12-16 |
| D25 | Units & convention           | Pin meters; X right / Y up / Z forward, right-handed; per-project axis override                | Prevents silent mis-scale/mirror; distance readout stays meaningful                                    | Red Team  | 2026-12-16 |
| D26 | LuaSocket                    | Bundle known-good build + setup script + detect-at-startup                                     | LuaSocket not bundled with Reaper; clear install path on Windows                                       | Red Team  | 2026-12-16 |
| D27 | dearVR param surface         | Name-alias table + version detection + index fallback                                          | Plugin updates must not silently break mapping                                                         | Red Team  | 2026-12-16 |
| D28 | Verify-first gate            | Inspect real dearVR param set before committing transport schema; bridge converts if polar     | Vendor surface is unverified; de-risks the XYZ assumption                                              | Red Team  | 2026-12-16 |
| D29 | Non-blocking bridge          | `settimeout(0)`; bounded per-iteration work; yield between batches                             | Socket I/O must never stall Reaper's UI thread                                                         | Red Team  | 2026-12-16 |
| D30 | Discovery caching            | Debounced re-enumeration + stable identity cache + re-validate on mismatch                     | Avoid N+1 and stale-index cross-talk on track edits                                                    | Red Team  | 2026-12-16 |
| D31 | Relay backpressure           | Bounded drop-oldest queue per client; coalesce to latest                                       | Lagging browser must not grow memory or lag playback                                                   | Red Team  | 2026-12-16 |
| D32 | Message ordering             | Per-object monotonic sequence; drop out-of-order                                                | Prevent stale overwrite/teleport from unordered UDP                                                     | Red Team  | 2026-12-16 |
| D33 | Duplicate/empty labels       | Stable disambiguating suffix + GUID canonical ID                                               | Legend stays unambiguous                                                                               | Red Team  | 2026-12-16 |
| D34 | Logging                      | Log per-object counts, last-seen, resolution results, rejected messages                        | Root-cause "object 5 isn't moving"                                                                     | Red Team  | 2026-12-16 |
| D35 | Override precedence          | Override-wins, keyed by GUID, persist on explicit save                                         | Avoids stale-override misapplication and read-modify-write races                                       | Red Team  | 2026-12-16 |
| D36 | npm supply chain             | `package-lock.json`, exact pinning, minimal deps                                               | Reduce supply-chain exposure in a persistent local process                                             | Red Team  | 2026-12-16 |
| D37 | Transport state              | Bridge sends play/stop/scrub state                                                             | Distinguish paused transport from stationary objects                                                    | Red Team  | 2026-12-16 |
| D38 | Units (corrected)            | Normalized 0–1, not meters; X/Y/Z at fixed indices 4/5/6                                       | Verified via FX dump — plugin exposes only normalized params (corrects D25)                             | Interview | 2026-12-16 |
| D39 | Polar risk resolved          | Both coordinate systems always exposed & synced; bridge reads X/Y/Z unconditionally            | Dump shows polar (1/2/3) and Cartesian (4/5/6) both present — no conversion needed (resolves D28)        | Interview | 2026-12-16 |
| D40 | Bridge transport            | Reaper bridge writes a JSON state file (relay watches it); OSC retained as alternative         | LuaSocket not bundled with Reaper; Mavriq's ReaPack package did not expose require("socket")              | Interview | 2026-12-16 |
| D41 | Hide/show objects           | Legend checkbox toggles a per-object `hidden` override (persisted via saveConfig)              | User can't disable tracks in Reaper, so FX persist; needs to focus a subset in the view                  | Interview | 2026-12-16 |
| D42 | Ball size = Stereo Width    | Marker radius scales with dearVR's Stereo Width param (index 31)                                | Visualizes a sound's "bigness" spatially                                                               | Interview | 2026-12-16 |
| D43 | Orbit camera                | Middle-mouse drag = full orbit (yaw+pitch) around origin; left-drag stays yaw/zoom              | User wants to reposition the camera relative to the listener                                            | Interview | 2026-12-16 |

---

## 16. Dependency Graph & Implementation Order

```
[1] Verify-first spike (dearVR param names/units/range/handedness)
        │
        ▼
[2] Transport protocol spec (OSC addresses, units, seq, heartbeat)
        │
        ├──────────────┐
        ▼              ▼
[3] Relay (Node)   [4] Reaper bridge (Lua)
   - OSC in          - discover + poll + OSC send
   - WS out          - LuaSocket setup/bundling
   - static serve    - non-blocking, bounded work
   - config store
        │              │
        └──────┬───────┘
               ▼
        [5] Viewer (three.js)
            - scene, markers, labels, presets, trails, readout, legend
               │
               ▼
        [6] Launcher + LuaSocket setup script
               │
               ▼
        [7] Hardening pass (heartbeat, snapshot, sanitization, logging, sequencing)
               │
               ▼
        [8] (later) Native always-on-top window — same viewer code
               │
               ▼
        [9] (deferred) Ableton bridge — only if a side-channel materializes
```

**Build order rationale:** [1] gates the transport contract ([2]) because the XYZ assumption is
unverified. [3] and [4] proceed in parallel once [2] is fixed. [5] depends on both. [6]–[7] turn
the prototype into a shippable tool. [8] and [9] are out-of-scope for v1 but the seams are left
open (DAW-agnostic viewer; bridge-per-DAW pattern).
