# Scene Coordination (Listener & Automation Bake) — Specification

- **Status:** Draft (interview + red-team complete)
- **Date:** 2026-12-17
- **Baseline:** `7323df9` (extends `spec-dearvr-object-monitor.md`)
- **Input:** Free-text requirement

---

## 1. Overview / Problem Statement

The monitor (v1) makes every dearVR object visible in one shared 3D scene, but dearVR has a
**static listener at the origin**. To "move the listener" through a scene — walking past fixed
objects while characters move — there is no listener to move; the only way to realize it is to
rewrite every object's dearVR automation as the inverse of the listener's motion.

**This feature turns the tool into a scene coordinator:** it maintains a virtual listener (whose
path is **authored on the Listener track**), and **bakes each object's dearVR automation** so the
scene stays coherent — fixed objects stay world-fixed, dynamic objects move freely, and tracked
objects ride the listener at a fixed offset.

---

## 2. Goals & Non-Goals

### Goals

- One virtual **listener** with position + orientation over time (path authored on the Listener track).
- **Objects** = top-level dearVR instances only; nested child instances are ignored.
- Per-object **status** — fixed / dynamic / tracked-single (fixed = world-pinned, dynamic = free,
  tracked-single = bound to the listener at a fixed offset).
- **Bake** — write each object's dearVR automation as the inverse listener transform, over the
  listener's active span only.
- **Preview then commit** (single undoable Reaper step).

### Non-Goals (v1)

- No parent/child transforms (nested dearVR ignored).
- No authored listener *facing* curve (facing is derived from the listener's direction of motion).
- No real-time drag-to-bake (bake is a preview-then-commit action).
- No Ableton support (Reaper only, consistent with v1).

---

## 3. Core Model

There is one virtual **listener** = the shared dearVR origin. Its state over time is
`P_listener(t)` (position) and `R_listener(t)` (orientation).

Every object has a **world-space position** `world_i(t)`. Its dearVR automation is the inverse
listener transform:

```
dearVR_i(t) = R_listener(t)⁻¹ · ( world_i(t) − P_listener(t) )
```

The tool's job: given the listener path and each object's world behavior, write each track's
dearVR automation so the scene is coherent.

### Object modes

Per-object status, assigned in the viewer (click objects to multi-select, then set their status):

| Mode | `world_i(t)` | Bake behavior |
| --- | --- | --- |
| **fixed** | its **live dearVR envelope** (authored with the listener at the origin, so dearVR == world) | dearVR GENERATED = `R⁻¹·(world_i − P)` to hold it world-fixed |
| **dynamic** *(default)* | `P + R·(dearVR_i − center)` (listener-relative) | untouched — already listener-relative |
| **tracked-single** | `P + R·offset_i` (listener-local) | dearVR = `center + offset_i` (a constant) |

- **fixed** — **world-anchored**, but NOT static: a physical object (a character walking, a ball
  thrown) that moves in the world. Its dearVR automation is authored with the listener at the origin,
  so dearVR == world. The viewer **tracks it live**; the bake rewrites it as `R⁻¹·(world − P)` so it
  holds its world position while the listener moves.
- **dynamic** — **listener-relative** (e.g. a voice in a character's head). Its dearVR automation is
  already relative to the listener and is left exactly as authored.
- **tracked-single** — the object is bound to the listener at a fixed, per-object, **listener-local**
  offset (rotates with the listener's facing). Multiple tracked singles each carry their own offset.
  Because dearVR is already listener-relative, a tracked object's automation is a constant = its offset.

---

## 4. Listener Motion

- The listener path is **authored on the Listener track** (its dearVR X/Y/Z automation). There is no
  "listener follows an object" mode — the listener is the source of motion, and objects bind to it.
- **Orientation** is authored on the listener track: **pan** = yaw (0-1, 0.5 = forward) and
  **width** = pitch (0-1, 0.5 = level). The viewer cone reflects it. Facing is not set in the viewer.
- **Group/centroid tracking is removed** — objects never drive the listener.

### Listener track

The listener path lives on a dedicated **"Listener" track** holding a dearVR instance used purely as
a position marker (its X/Y/Z = `P_listener`). The tool reads this track's automation envelope as the
listener path, so the listener is a first-class, visible, editable Reaper track. Facing is derived
(velocity) at bake time; no rotation lanes in v1.

### Edge definitions

- **Active span** = the listener path's time span (its automation envelope). Tracks are untouched
  outside it.
- **Degenerate facing** (zero velocity): fall back to holding the last facing, then world −Z.
- **Steps/discontinuities** in the listener path are rejected (warn) or clamped to a max rate.

---

## 5. The Bake

- **Time span:** the listener's active span only; tracks untouched outside it.
- **Workflow:** PREVIEW (dry-run — show the re-baked scene in the viewer without writing) →
  COMMIT (write as a single undoable Reaper step).
- **Write mechanism:** `GetFXEnvelope(track, fx, paramIndex, true)` + `InsertEnvelopePoint`, wrapped
  in `Undo_BeginBlock`/`Undo_EndBlock` + `Undo_OnStateChangeEx` (exactly one undo point).
- **Transform locus:** the **relay computes the exact point lists** (single implementation, JS);
  the Lua bridge only **applies** them via `InsertEnvelopePoint`. This keeps the preview
  (browser/relay) and the commit (Lua) bit-compatible — no dual-transform drift.
- **Precision:** bake reads use full precision (not the display-only `%.4f` bridge stream).
- **Decimation:** error-bounded — emit points only where the curve bends beyond tolerance, so point
  count scales with path complexity, not wall-clock.
- **Envelope discipline:** points inserted in ascending time, then `Envelope_SortPoints`; a step is
  two points epsilon apart. Shape is flattened to linear (documented).

---

## 6. Architecture

```
Reaper (dearVR × N + Listener track + Coordinator VST)
   └─ bridge (Lua) ◄──reads state file──┐   (existing monitor path)
        ▲                               │
        │  command file (polled)        ▼
        └── Relay (Node) ──WebSocket──► Viewer (three.js)
             • world-space scene model
             • computes bake point lists
```

### Coordinator VST (config lives in the project — param set to be updated)

A **"Scene Coordinator" VST** (JUCE, built via `audio-plugin-coder`) dropped on a dedicated track
carries the scene config so it is **authoritative in the .rpp** — the viewer is a display/remote of
it, not the source of truth. Per-object status/offsets live in the scene model for now; the path to
move them into the `.rpp` later is `SetProjExtState` or a VST state chunk.

> The current VST param set (`trackMode` none/single/group, `anchor`, `offsetX/Y/Z`) predates the
> fixed/dynamic/tracked-single model and needs updating to per-object status + offsets.

- **Reverse command channel:** a second file the relay writes and the bridge polls. Writes are
  **atomic (tmp + rename)** and carry a **monotonic command id** (bridge ignores replayed/out-of-
  order ids).
- **Scene model (source of truth):** a persistent world-space model per project. A **fixed** object's
  world path is its **live dearVR envelope** (authored with the listener at the origin) — no snapshot
  is stored, so the viewer tracks it live. Re-bake re-reads the envelope; a baked project must be
  **undone (single undo step) before re-baking** to avoid treating baked output as world.
- **Project linkage:** the model stores a project fingerprint (track-GUID set + envelope hashes) to
  detect save-as/restore-backup mismatches.
- **Project linkage:** the model stores a project fingerprint (track-GUID set + envelope hashes) to
  detect save-as/restore-backup mismatches.

---

## 7. Safety & Robustness

- **Commit:** pre-validate all (track GUID, FX index, param index) via `ValidatePtr2` + parameter
  NAME check before writing; wrap the commit in `pcall`/`xpcall` and always call `Undo_EndBlock` in
  the error path; check every `InsertEnvelopePoint` boolean and abort (restore prior state) on
  first failure.
- **Finite guards:** explicit `type(v)=='number' and v==v` checks before any transform (the `or 0.5`
  pattern is a NaN blind spot).
- **Gates:** commit is refused unless transport is **stopped** (abort if playback starts mid-bake);
  parameter names at indices 4/5/6 are verified to be X/Y/Z before any write.
- **Performance:** chunked `InsertEnvelopePoint` with `PreventUIRefresh(true)` and `reaper.defer`
  yielding between chunks, keeping the undo block around the whole commit but never freezing the UI.

---

## 8. Security Considerations

The write path inverts the read-only threat model: a spoofed commit could write automation. The
user **accepts this risk for a single-machine, localhost tool** (consistent with the v1 posture),
and it is **memorialized in a GitHub issue** to resolve before any wider release. Recommended
future hardening (recorded, not applied): in-Reaper commit confirmation, WebSocket Origin check,
authenticated command file (nonce).

---

## 9. Edge Cases

- Listener path has zero velocity at a point → facing holds the last direction, then world −Z (D42).
- Listener teleports (step in automation) → reject/warn or clamp rate.
- NaN read → rejected (finite guard).
- Track/FX deleted mid-bake → pre-validation + `pcall` abort.
- Hand-edit between bakes → no drift detection (the live envelope is authoritative); re-bake
  requires undo first.
- Tempo/timebase change → baked points are absolute-time; documented tempo-dependency (re-bake
  after tempo edits).
- Polar-mode instance → **spike-verified: Cartesian writes are NOT honored in polar mode** (the
  value round-trips at the DAW level, but panning doesn't change until switched back to Cartesian).
  The bake forces Cartesian mode (Coordinate System param 0 = 0) on each baked instance first.

## 9b. Scene Reset (multi-scene compositions)

**Problem:** a composition may hold several scenes; between them the tool must return to a neutral
"receive" state before the next scene's tracking is set.

**Concept:** a single `reset-scene` action, **tool-side only** (no Reaper writes):

1. **Status reset** → every object returns to `dynamic`, offsets reset to center `[0.5,0.5,0.5]`.
2. **Listener reset** → the tool's displayed listener returns to center (the Listener track's Reaper
   automation is NOT overwritten — the user re-authors it per scene).
3. **Fresh snapshot** + cleared preview ghosts.

**Command:** `reset-scene` (viewer → relay). **UI:** a "New Scene" button in the Listener panel.

**Non-goals:** does not un-bake the previous scene's automation (that's the user's data, reverted
via Reaper undo); does not control Reaper's transport/playhead (the tool reads it, never writes it).

## 9c. World-Space View (listener moves, objects fixed)

**Problem:** the viewer renders DearVR's listener-relative space — the listener is pinned at the
origin and the objects move around it. For a moving listener this is the wrong mental model and is
visually confusing.

**Concept:** a **World / Listener** view toggle, defaulting to **World**.

- **World view:** objects are drawn at their *world* positions (scene model, fixed); the listener
  is a moving object drawn at its authored position (the Listener track), oriented to face its
  direction of motion. The listener visibly walks through the fixed scene.
- **Listener view:** the DearVR-native view (current behavior) — listener at the origin, objects at
  their DearVR coords. Useful to verify what the bake actually wrote to the tracks.

**Data:** the relay broadcasts the scene model's world positions + the listener's world position;
the viewer toggles between the two placements. The listener marker (wireframe sphere + facing
cone) is repositioned and re-oriented in world view.

## 9d. Playhead Tracking (trail unwind)

**Problem:** the viewer doesn't track the playhead, so rewinding or scrubbing leaves stale motion
trails and doesn't reflect the correct positions at the new time.

**Concept:** the bridge sends the playhead position (seconds); the viewer tracks it and clears the
motion trails when the playhead is discontinuous (a rewind, or a forward jump > 1 s — i.e. a scrub
or seek). During continuous playback the trails accumulate normally, showing the evolution of each
object over time.

**Data:** bridge → `playhead` (seconds) in the state file; relay exposes + broadcasts it; the viewer
shows the time and unwinds trails on discontinuity.

---

## 10. Decisions Log

| ID  | Topic                   | Decision                                                                                     | Rationale                                                                 | Source    | Date       |
| --- | ----------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | --------- | ---------- |
| D1  | Core concept            | Virtual listener; bake = `dearVR_i = R⁻¹·(world_i − P)`                                       | dearVR has no listener; shared origin synthesized                         | Interview | 2026-12-17 |
| D2  | Object scope            | Top-level dearVR instances only; ignore nested children                                       | dearVR stereo input collapses cascaded children to a stereo image          | Interview | 2026-12-17 |
| D3  | Object modes            | scene-fixed / fluid-preserve-world-path / fluid-ride-listener / tracked-anchor                | Covers fixed objects + moving characters                                  | Interview | 2026-12-17 |
| D4  | Fluid flag              | Per-object flag: preserve-world-path vs ride-listener                                          | User wants per-object control                                             | Interview | 2026-12-17 |
| D5  | Listener motion         | Mostly track a character/group centroid; authored path rare                                   | User's primary workflow                                                   | Interview | 2026-12-17 |
| D6  | Offset                  | Keyframed offset (curve over time), world-space                                              | Allow drift toward/away/around the anchor                                 | Interview | 2026-12-17 |
| D7  | Facing                  | Look-at anchor (derived), never authored                                                      | Point sources have no orientation                                         | Interview | 2026-12-17 |
| D8  | Group tracking          | Centroid of tracked characters; exclude stale/muted members                                    | Follow N characters                                                       | Interview | 2026-12-17 |
| D9  | Bake span               | Listener's active span only                                                                    | Don't touch automation outside the move                                   | Interview | 2026-12-17 |
| D10 | Workflow                | Preview (dry-run) then commit (single undo step)                                              | Verisimilitude check before destructive write                              | Interview | 2026-12-17 |
| D11 | Fluid source            | Existing Reaper automation (read)                                                             | User animates characters in Reaper                                        | Interview | 2026-12-17 |
| D12 | Source of truth         | Persistent world-space scene model; a fixed object's world path = its LIVE dearVR envelope (undo before re-bake) | No snapshot — fixed objects stay live-tracked during authoring            | Interview | 2026-12-18 |
| D13 | Anchor bake             | Tracked anchor flattened to a constant (the offset) within the span                           | Listener absorbs the anchor's motion                                      | Interview | 2026-12-17 |
| D14 | Drift                   | ~~Envelope fingerprint + warn + re-import~~ — REMOVED (no snapshot to drift from)            | Obsolete with the live world-path model                                   | Interview | 2026-12-18 |
| D15 | Listener track          | Dedicated dearVR-marker track holds listener X/Y/Z                                            | Listener is first-class, visible, editable                                 | Interview | 2026-12-17 |
| D16 | Tracking toggle         | Tool-side flag; consequence materialized in the listener track                                 | Reaper has no "tracking" concept                                          | Interview | 2026-12-17 |
| D17 | Security                | Accept write-back risks (single machine); memorialize in issue                                 | Same posture as read-only; revisit for wider release                       | Red Team  | 2026-12-17 |
| D18 | Commit robustness       | `pcall` + always `Undo_EndBlock` + return checks + pre-validation                              | Mid-bake failure must not corrupt undo or leave a half-baked scene         | Red Team  | 2026-12-17 |
| D19 | Finite guards           | Explicit `type=='number' and v==v` checks in Lua                                              | `or 0.5` is a NaN blind spot                                              | Red Team  | 2026-12-17 |
| D20 | Performance             | Chunked yielding + `PreventUIRefresh` + error-bounded decimation                              | ~288k points would freeze the UI                                          | Red Team  | 2026-12-17 |
| D21 | Command channel         | Atomic tmp+rename command file + monotonic command id                                         | Truncated/forged commands                                                  | Red Team  | 2026-12-17 |
| D22 | Transform locus         | Relay computes exact point lists; bridge only applies                                          | JS preview == Lua commit (no dual transform)                               | Red Team  | 2026-12-17 |
| D23 | Precision               | Full-precision bake reads (not `%.4f`)                                                        | Avoid quantizing the world model                                          | Red Team  | 2026-12-17 |
| D24 | Gates                   | Commit gated on transport stopped; param-name verified before write                           | Live-read race; destructive index shift                                   | Red Team  | 2026-12-17 |
| D25 | Envelope order          | Ascending insert + `Envelope_SortPoints` + epsilon steps                                      | Reaper requires sorted points                                              | Red Team  | 2026-12-17 |
| D26 | Matrix                  | Orthonormal transpose inverse + epsilon clamps; degenerate-facing fallback                    | Numerical stability; look-at degeneracy                                   | Red Team  | 2026-12-17 |
| D27 | Active span def         | Union of anchor-motion + offset-keyframe spans                                               | Stationary anchor with moving offset                                       | Red Team  | 2026-12-17 |
| D28 | Polish bundle           | Sparse scene storage, `Undo_OnStateChangeEx`, project fingerprint, linear shapes              | Minor robustness polish                                                   | Red Team  | 2026-12-17 |
| D32 | Cartesian forcing       | Bake forces Cartesian mode (param 0 = 0) on each baked instance before writing X/Y/Z           | Spike-verified: Cartesian writes are not honored in polar mode             | Interview | 2026-12-17 |
| D29 | Coordinator VST         | JUCE VST holds tracking essentials (on/off, mode, anchor, offset X/Y/Z) as scalar params        | Config lives in the .rpp; can't be orphaned from the session               | Interview | 2026-12-17 |
| D30 | Config authority        | VST authoritative for tracking config; viewer is a display/remote                                | Project is the record, tool is the renderer                                | Interview | 2026-12-17 |
| D31 | Modes storage           | Per-object modes stay in the scene model for v1; ProjExtState/VST-chunk later                   | Minimal VST scope; modes are secondary and re-derivable                     | Interview | 2026-12-17 |
| D33 | Scene reset             | `reset-scene` clears tracking + re-captures world + resets listener display, tool-side          | Multi-scene compositions need a neutral "receive" state                      | Interview | 2026-12-17 |
| D34 | Scene reset scope       | Reset is tool-side only (no Reaper writes; no un-bake; no transport control)                    | Previous automation is the user's data; the tool never writes the playhead   | Interview | 2026-12-17 |
| D35 | World view default      | World-space view is default: objects at world positions, listener is a moving object            | Listener-relative rendering is the wrong mental model for a moving listener   | Interview | 2026-12-17 |
| D36 | View toggle             | World / Listener toggle; Listener view shows DearVR coords for bake verification                | Both views are useful: intuition (world) vs. verification (listener)         | Interview | 2026-12-17 |
| D37 | Playhead tracking       | Bridge sends the playhead position (seconds); relay exposes + broadcasts it                     | Trails must follow the playhead, not wall-clock                                | Interview | 2026-12-17 |
| D38 | Trail unwind            | Viewer clears motion trails on playhead discontinuity (rewind or forward jump > 1 s)             | Rewind/scrub should unwind trails to the new time                              | Interview | 2026-12-17 |
| D39 | Trail fade              | Trails age in wall-clock time: per-vertex opacity 0.8 (head) → 0 (7 s), additive glow on last 2 s  | "Unwind + evolution over time" reads best with a time-fading trail             | Interview | 2026-12-17 |
| D40 | Object statuses         | Per-object status = fixed / dynamic / tracked-single (replaces scene-fixed / fluid-* / tracked-anchor) | The listener is the source of motion; objects pin, float, or ride it            | Interview | 2026-12-17 |
| D41 | Listener motion         | Listener path is authored on the Listener track; no "listener follows an object" modes               | The listener is the camera; objects bind to it, not the reverse                | Interview | 2026-12-17 |
| D42 | Facing derivation       | Listener facing = direction of motion (velocity), degenerate → hold last → world −Z                  | No anchor to look-at; facing follows the camera path                           | Interview | 2026-12-17 |
| D43 | Tracked offset frame    | Tracked-single offset is listener-local (rotates with facing); dearVR = center + offset (constant)   | dearVR is already listener-relative, so a bound object is a constant           | Interview | 2026-12-17 |
| D44 | Group/centroid removal  | Remove group tracking + centroid entirely (no groupMembers)                                           | Multiple tracked singles carry individual offsets; centroid was a red herring  | Interview | 2026-12-17 |
| D45 | Status timeline         | Each object carries time-stamped status segments (fixed/dynamic/tracked-single); authored at the playhead | Tracking must be automatable: track for a period, break, track others          | Interview | 2026-12-18 |
| D46 | Default status          | New objects default to **dynamic** (dearVR automation is the source of truth)                           | Fixed/tracked require an explicit capture action                              | Interview | 2026-12-18 |
| D47 | Tracked offset capture  | "Tracked" auto-captures the object's current listener-relative position (its dearVR) as the offset     | Lock it where it already is, then move it with the listener                   | Interview | 2026-12-18 |
| D48 | Fixed = live world path | A fixed object's world path is its LIVE dearVR envelope; NO capture/snapshot — tracked live in the viewer | Fixed objects move in the world and must stay live-tracked while authoring | Interview | 2026-12-18 |
| D49 | Listener orientation    | Yaw is authored on the listener track's PAN envelope, pitch on its WIDTH envelope (both 0-1, 0.5 = neutral); the viewer cone reflects it | The listener is a camera: aim it via automation and see it in the viewer | Interview | 2026-12-19 |
| D50 | Re-bake safeguard       | After a bake, `project.baked` blocks a second Apply until the user undoes (Ctrl-Z) and clicks "I've undone" (`mark-unbaked`), or starts a New Scene | A live world path means a second bake without undo would read baked (listener-relative) output as world and double-transform | Interview | 2026-12-19 |
| D51 | Listener bake reset     | After baking, zero the listener's position (X/Y/Z -> 0.5), pan (-> center = yaw 0), and width (-> center = pitch 0) over the baked span | The baked objects carry the relative motion; the scene plays from origin | Interview | 2026-12-19 |
| D52 | Bake sampling + shape   | The transform R⁻¹·(w − P) is dense-sampled every 50 ms across the listener's active span, then simplified with error-bounded RDP (keep a point only where the curve deviates > ~3 cm); writeback inserts points with **linear** shape (0) | R⁻¹·(w−P) is nonlinear while the listener moves AND rotates, so keyframe-only sampling + Reaper interpolation is wrong; linear shape avoids square/hold stepping | Red Team | 2026-12-19 |
| D53 | Static object world pos | A track with no X/Y/Z automation reads its world position from the live dearVR knob (TrackFX_GetParamNormalized), never the origin 0.5/0.5/0.5 | Static ambience has no envelope; the origin fallback baked every un-automated fixed object to the origin | Red Team | 2026-12-19 |
| D54 | Bake replaces lanes     | writeback.lua deletes existing X/Y/Z automation over the bake span (DeleteEnvelopePointRange) before inserting baked points — never appends | Appending interleaves the authored world path with the baked (listener-relative) points, producing jumps and saw-waves | Red Team | 2026-12-19 |

---

## 11. Dependency Graph & Implementation Order

```
[1] Spike: Cartesian writes on polar-mode instances; InsertEnvelopePoint/GetFXEnvelope behavior
        │
        ├──────────────────────────────┐
        ▼                              ▼
[2] Scene model (relay)         [1b] Coordinator VST (APC build): tracking-essentials param set + GUI
   world-space model, object modes,     (on/off, mode, anchor, offset X/Y/Z)
   listener path, fingerprints
        │                              │
        ├──────────────┐               │
        ▼              ▼               ▼
[3] Bake engine     [4] Reverse command channel    [5] Bridge write-back (Lua): apply points via
   (relay: compute     (atomic command file + ids)     GetFXEnvelope/InsertEnvelopePoint, pcall +
    exact point lists)                                Undo_EndBlock, chunked yielding, transport gate,
                                                       param-name verify, READ Coordinator VST params
        │              │                              │
        └──────┬───────┘──────────────────────────────┘
               ▼
[6] Preview UI (viewer): tracking controls (anchor, offset, group), dry-run render
               │
               ▼
[7] Commit UX: in-viewer "apply" → relay computes → bridge writes (single undo step)
               │
               ▼
[8] Listener track support (DearVR marker) + tracking toggle freeze semantics
               │
               ▼
[9] Decimation; robustness tests (NaN, mid-bake abort, teleport)
```

**Build order rationale:** [1] de-risks the two Reaper/dearVR API assumptions. [2] is the source of
truth everything else depends on. [3] and [4] proceed in parallel. [5] is the only destructive
piece and gates on [2]. [6]–[8] are the UX. [9] is the robustness pass.
