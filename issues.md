# Implementation Issues — dearVR Object Monitor

Build-order issues derived from `spec-dearvr-object-monitor.md` §16 (Dependency Graph &
Implementation Order). File these in order; 1 gates 2, and 3+4 proceed in parallel after 2.

Each issue lists: title, labels, and body.

---

## Issue 1 — Verify dearVR PRO 2 parameter surface (spike)

**Labels:** `v1`, `spike`

**Body:**

Gates everything else. Against a real dearVR PRO 2 instance in Reaper, determine and record:

- The exact automatable parameter **names** and **indices** for X, Y, Z (Cartesian mode).
- Whether the plugin exposes **Cartesian XYZ** or only **polar (azimuth/elevation/distance)**.
- **Units** (meters vs normalized 0–1) and **range** of each parameter.
- Coordinate **handedness / up-axis** convention.

If the plugin exposes polar only, the bridge must convert polar→Cartesian locally (spec §9, D28).
Record findings in `docs/dearvr-param-surface.md`.

---

## Issue 2 — Transport protocol spec

**Labels:** `v1`, `spec`

**Body:**

Write the wire contract the bridge, relay, and viewer share (spec §5):

- OSC addressing `/obj/<stableId>/{x,y,z,alive}`, `/bridge/heartbeat`, `/bridge/transport`.
- Units pinned to **meters**; convention X right / Y up / Z forward / right-handed.
- Per-object monotonic **sequence numbers** (relay drops out-of-order).
- Full-state **snapshot** message for WebSocket (re)connect.
- Sanitization contract (reject non-finite, clamp range).

Deliverable: `docs/transport-protocol.md`.

---

## Issue 3 — Node.js relay

**Labels:** `v1`, `relay`

**Body:**

Local relay (spec §4, §5, §8, §12): OSC/UDP in, WebSocket out, static HTTP serve on `127.0.0.1`.

- Parse namespaced OSC; validate/sanitize (NaN/∞, range) per protocol.
- Per-object staleness timers; bridge heartbeat tracking → source-offline flag.
- Full state snapshot on every WebSocket connect; bounded drop-oldest per-client queue.
- Per-project JSON config store (labels/colors/hidden/axis override) — override-wins, keyed by
  stable ID, persisted on explicit save.
- Logging: per-object message counts, last-seen, resolution/rejection results.
- `package-lock.json` committed; minimal deps (`osc`, `ws`, audited static middleware).

---

## Issue 4 — Reaper Lua bridge

**Labels:** `v1`, `bridge`

**Body:**

Lua ReaScript (`reaper.defer` loop) that discovers dearVR instances, polls, and sends OSC
(spec §4, §6, §8, §12).

- Discover dearVR instances (debounced re-enumeration; stable identity cache by track GUID;
  re-validate on mismatch to avoid stale-index cross-talk).
- Poll `TrackFX_GetParam` for X/Y/Z; non-blocking LuaSocket `settimeout(0)`; bounded per-frame
  work with yields to Reaper.
- Send `/obj/<stableId>/...` with sequence numbers + `alive` flag + heartbeat + transport state.
- Empty/duplicate track-name disambiguation (`Guitar L #2`, `[Track 3]`).
- LuaSocket: bundle known-good build + setup script + detect-at-startup error.

---

## Issue 5 — three.js viewer

**Labels:** `v1`, `viewer`

**Body:**

Browser viewer (spec §7): scene, markers, labels, presets, trails, readout, legend.

- Grid + origin/listener marker; object labels; object list/legend.
- Preset views (top/front/side/iso — may pitch to any orientation); manual orbit = yaw/zoom only.
- Motion trails (fading path history); coordinate readout (X/Y/Z + distance to origin).
- Stale/greyed rendering for missing objects; source-offline banner; per-bridge last-update.
- Guard all position assignments with `Number.isFinite`; pooled marker geometries.
- Auto-reconnect with backoff + "reconnecting…" overlay; consume full-state snapshot.

---

## Issue 6 — Launcher + LuaSocket setup

**Labels:** `v1`, `ops`

**Body:**

Single-command launcher (spec §12): start relay → open viewer → show connection-status panel
(bridge seen? last message age? WS clients?). Include LuaSocket install script for Reaper on
Windows.

---

## Issue 7 — Hardening pass

**Labels:** `v1`, `hardening`

**Body:**

Close out robustness items (spec §8, §13): heartbeat, snapshot/reconnect, sanitization, logging,
sequence ordering, and edge-case tests (kill relay, kill bridge, insert/delete tracks, feed
NaN/out-of-range). Benchmark `TrackFX_GetParam` at 32 instances to set the safe poll rate.

---

## Issue 8 — Native always-on-top window (later)

**Labels:** `later`

**Body:**

Wrap the existing three.js viewer in an always-on-top native window (Tauri/Electron) to remove
browser background-tab throttling (spec §7, D16). Same code; drop-in upgrade.

---

## Issue 9 — Ableton bridge (deferred)

**Labels:** `deferred`

**Body:**

Only pursue if a side-channel materializes (spec §17, D17): Live's LOM exposes only
manually-configured params, so auto-discovery is impossible. If pursued, manual mapping only, or
investigate dearVR's own OSC output.
