# dearVR PRO 2 Scene Coordinator

A real-time **3D monitor and scene-coordination tool** for [dearVR PRO 2](https://www.dear-reality.com/)
instances across a Reaper session.

It started as a **read-only** monitor (see every dearVR object as a colored, width-scaled sphere in a
shared 3D scene), and now adds **scene coordination**: a virtual **listener** that tracks a character
(or a group centroid), and a **bake** step that writes each object's dearVR automation so the scene
stays spatially coherent as the listener/characters move.

```
Reaper (dearVR × N + Listener track + SceneCoordinator VST)
   └─ bridge (Lua ReaScript) ──writes state JSON──► Relay (Node) ──WebSocket──► Viewer (three.js, browser)
        ▲                                           │  • world-space scene model
        └────────── command JSON (bake) ◄───────────┘  • computes bake point lists
```

- **X = left/right, Y = up/down, Z = front/back** (negative X = left). Positions are normalized 0–1
  (center = 0.5), matching dearVR's parameter values directly.
- **Ball size = Stereo Width**.
- **The transform** (see `spec-scene-coordination.md`): `dearVR_i = R_listener⁻¹ · (world_i − P_listener)`.

---

## Installation & Setup

This gets you from a clean machine to a fully operational tool: relay running, viewer open, VST
installed, bridge running in Reaper, and a Listener track present.

### Prerequisites

- **Windows 10/11** (the tool is currently Windows-first).
- **Node.js 18+** (20 LTS recommended) — used by the relay and launcher.
- **Reaper** (6/7) with **dearVR PRO 2** (VST3) installed.
- **Git** (optional, to clone).
- **JUCE toolchain** (only if you need to *rebuild* the VST — see step 3).

### 1. Get the code

Two repositories are involved:

```bash
git clone <dearvr2-cartesian-viewer-repo>          # this repo (viewer + relay + bridge)
git clone <audio-plugin-coder-repo>                # sibling repo (builds the VST)
```

They should sit side by side (e.g. `Repos/dearvr2-cartesian-viewer` and `Repos/audio-plugin-coder`).

### 2. Install the relay dependencies

```bash
cd dearvr2-cartesian-viewer/relay
npm install
```

This installs `osc` and `ws` — the only two Node dependencies.

### 3. Build & install the SceneCoordinator VST

The companion VST is **SceneCoordinator** (a JUCE plugin built with the `audio-plugin-coder`
framework). It is a **control-only, audio-passthrough** plugin that holds the tracking essentials —
**Track Mode** (Off/Single/Group), **Anchor** (which object), and **Offset X/Y/Z** — as plain scalar
parameters, so the tracking config is stored **inside the `.rpp`**.

From the `audio-plugin-coder` repo:

```bash
cd ../audio-plugin-coder
node bin/apc.js build SceneCoordinator
# or, on Windows (PowerShell):
powershell -File scripts/build-and-install.ps1 -PluginName SceneCoordinator
```

This builds and installs the VST3 to:

```
C:\Program Files\Common Files\VST3\SceneCoordinator.vst3
```

> If `apc.config.json` overrides `vst3_install_dir`, the plugin lands there instead — check
> `node bin/apc.js paths --json`. The plugin already exists in `plugins/SceneCoordinator/`; rebuild
> only if you changed its source.

### 4. Launch the relay + viewer

```bash
cd dearvr2-cartesian-viewer
node launch.js          # or double-click launch.bat
```

The launcher starts the relay (if not already running) and opens **http://127.0.0.1:8001/** in your
browser. The relay watches the bridge's state file, serves the viewer, and hosts the WebSocket on
port **8001** (OSC ingest on **8000**, unused by the file bridge).

**Optional — native always-on-top window** (immune to browser background-tab throttling; handy when
the viewer sits behind Reaper):

```bash
cd native && npm install   # once (downloads Electron)
npm start                  # or double-click launch-native.bat
```

> ⚠️ Electron is pinned to **v33** (compatible with Node 22). Do **not** run
> `npm audit fix --force` — it jumps Electron to a major version needing a newer Node and a broken
> installer. The reported "vulnerabilities" are in Electron's download tooling, not the shipped
> window.

### 5. Set up Reaper

In your project:

1. **Add dearVR PRO 2** to each track that is a spatial object (one instance per track).
2. **Add the Listener track** — insert a new track, add a **dearVR PRO 2** instance to it, and name
   the track **`Listener`** (any name containing "listener", case-insensitive). This track is the
   virtual listener: its dearVR X/Y/Z is `P_listener`, and it is excluded from the object list.
3. **Add the SceneCoordinator VST** on its own dedicated track (it does nothing to audio; it is a
   config carrier). Set **Track Mode / Anchor / Offset** here if you want the tracking to live in the
   project — see the note below.
4. **Run the bridge** — *Actions → Show action list → New action… → Load ReaScript* → pick
   `bridge/dearvr-monitor-bridge.lua` → **Run**. It prints its state-file path to the ReaScript
   console and starts polling ~10 Hz using only Reaper's built-in `io` (no LuaSocket).
5. **Load the write-back script** the same way — pick `bridge/dearvr-writeback.lua` and add it as an
   action. You will **run it once per bake** to commit (step 6 in the usage guide).

Stop the bridge: *Actions → Show action list → ReaScript: Close all running ReaScripts*.

> **VST wiring status:** the SceneCoordinator VST is built, installed, and stores its parameters in
> the `.rpp`. Wiring the bridge to *read* those parameters (and write back to them) is the next
> integration step — **today, tracking is driven from the viewer's Listener panel** and persisted to
> `relay/scene.json`. Treat the VST as the authoritative *store* of the config; the viewer is the
> live *remote* until that wiring lands.

### 6. Verify it works

- The viewer shows a sphere per dearVR object; the **Listener** marker (wireframe sphere + cone) is
  at the origin in *Listener* view.
- Move a dearVR object's X/Y/Z in Reaper → the sphere moves in the viewer.
- The bridge console line `dearVR monitor: bridge running -> C:\...\dearvr-monitor\state.json` should
  match the relay's `file source watching …` line. If they differ, start the relay with
  `node launch.js --file "<bridge path>"` (or pass `--file` to `relay/src/index.js`).

---

## Usage & Implementation Guide

### A. Read-only monitoring

This is the original mode and always available — the viewer *shows* positions without writing.

- **Drag** (left) = yaw · **middle-drag** = full orbit · **wheel** = zoom.
- **Preset buttons** = front / top / side / isometric / reset.
- **Legend checkbox** = show/hide an object (persisted per project).
- **Hover a ball** = X/Y/Z + distance-from-listener readout.
- **Stale/offline**: an object greys out ~1.5 s after it stops reporting; the whole bridge is flagged
  offline ~3 s after its last write.
- **Playhead**: the status bar shows `playing 2:30` / `stopped 1:05` and follows the Reaper playhead.

### B. Scene coordination

#### 1. Object modes (how each object behaves)

Stored per object in the scene model. Only `scene-fixed` is exposed in the UI today (it is the
default); the others are implemented in the bake engine.

| Mode | `world_i(t)` | Bake behavior |
| --- | --- | --- |
| **scene-fixed** *(default)* | constant (pinned) | dearVR automation **generated** to keep it world-fixed |
| **fluid, preserve-world-path** | its existing Reaper automation | re-baked (inverse listener) to preserve its world path |
| **fluid, ride-listener** | its dearVR automation is left untouched | moves *with* the listener, on top of its own motion |
| **tracked anchor** | ground-truth input | baked to a constant (the offset) within the span |

**Affixing an object in space = `scene-fixed`.** Because it's the default, you don't select anything —
you place the object at its intended world position, let the tool capture it, then bake so the object
holds still while the listener moves (see the workflow below).

#### 2. Listener tracking

In the viewer's **Listener** panel:

- **Off / Single / Group** — track nothing, one anchor object, or the centroid of a group.
- **Anchor** — the object (or group members) the listener follows.
- **Offset X/Y/Z** — where the listener sits relative to the anchor.

The same settings map to the **SceneCoordinator VST** parameters (`Track Mode`, `Anchor`,
`Offset X/Y/Z`), so they can be stored in the `.rpp`.

#### 3. World vs. Listener view

- **World view** *(default)* — objects stay fixed at their world positions; the **listener moves**
  to `anchor + offset`, facing the anchor. This is the intuitive "listener walks through the scene".
- **Listener view** — the DearVR-native view (listener pinned at origin, objects around it). Use it to
  verify what the bake actually wrote to the tracks.

#### 4. Preview → Apply → Commit

1. **Preview** is automatic (dry-run): the viewer re-renders the scene for the current tracking
   config — nothing is written.
2. **Apply to Reaper** — writes a `bake` command to the command file (still no Reaper changes yet).
3. **Commit** — in Reaper, run **`dearvr-writeback.lua`**. It:
   - refuses unless transport is **stopped**,
   - forces **Cartesian** mode (Coordinate System param 0 = 0) on each instance,
   - validates each track GUID + FX + X/Y/Z param names,
   - writes all envelope points as a **single undoable step** (Ctrl-Z reverts the whole bake).

#### 5. Drift detection & re-import

The scene model captures each object's world position and fingerprints the automation. If the current
dearVR positions no longer match the captured world (you hand-edited automation), the tool warns on
**Apply** and you can **re-import** to re-capture world paths from the current automation.

#### 6. Scene reset (multi-scene compositions)

**"New Scene"** returns the tool to a neutral "receive" state: tracking → Off, world positions
re-captured, preview cleared, listener back at center. It is tool-side only — it does **not** un-bake
the previous scene's automation (revert via Reaper undo) and does **not** touch the transport.

#### 7. Motion trails & playhead

Each object leaves a motion trail that **ages in real time**: opacity fades from 0.8 at the head to 0
over 7 s, with a glowing head on the last 2 s. Rewinding or scrubbing (playhead jump) **unwinds** the
trails so they reflect the correct positions at the new time.

### C. Persistence files

| File | Purpose |
| --- | --- |
| `relay/config.json` | per-project display overrides (hidden objects, color, axis convention) |
| `relay/scene.json` | the **world-space scene model** — object modes, world paths, listener tracking config |
| `<tmp>/dearvr-monitor/state.json` | bridge → relay live state (positions, transport, playhead) |
| `<tmp>/dearvr-monitor/command.json` | relay → bridge commands (bake), atomic + monotonic id |

`<tmp>` = `%TEMP%` on Windows (both the bridge and relay default there, so they match).

### D. Current limitations (honest status)

- **Static bake**: the bake currently emits a single position per object at `t=0` (a pinned snapshot
  for the listener's current position). Full **time-varying** bake across the listener's motion span is
  the next major piece of work.
- **Per-object mode UI**: only `scene-fixed` is reachable today; the `fluid-*` / `tracked-anchor`
  modes are implemented in the engine but not yet exposed in the viewer.
- **VST ↔ bridge wiring**: the VST stores config but is not yet read/written by the bridge (see the
  note in setup step 5).
- **Listener-track write side**: the bridge *reads* the Listener track but does not yet write the
  derived path into it during tracking.

---

## Repo layout

| Path | Purpose |
| --- | --- |
| `bridge/` | Reaper Lua bridge (`dearvr-monitor-bridge.lua` discover/poll/write, `dearvr-writeback.lua` bake-apply, `json.lua`) |
| `relay/` | Node relay (file/OSC in → WebSocket + static out) + the three.js viewer in `relay/public/` |
| `relay/src/bake-engine.js` | the single transform implementation (`bake`, `previewFromPositions`, `toListener`, `detectTeleport`) |
| `relay/src/scene-model.js` | persistent world-space model + object modes + drift fingerprints |
| `relay/src/command-channel.js` | relay → bridge command file (atomic + monotonic id) |
| `native/` | Electron always-on-top window wrapping the viewer |
| `docs/` | `transport-protocol.md`, `dearvr-param-surface.md`, `reaper-write-spike.md` |
| `spec-dearvr-object-monitor.md` | the v1 read-only monitor design spec (decisions log) |
| `spec-scene-coordination.md` | the scene-coordination design spec (decisions D1–D39) |
| `launch.js` / `launch.bat` | one-command launcher |
| `launch-native.bat` | one-command native-window launcher |

The **SceneCoordinator VST** source lives in the sibling `audio-plugin-coder` repo at
`plugins/SceneCoordinator/`.

## Troubleshooting

- **"LuaSocket not available"** — the bridge does *not* need LuaSocket; it writes a file. That message
  is from an old version — re-load the script.
- **No objects appear** — check the bridge's printed state-file path vs. the relay's `file source
  watching …` line. If they differ, start the relay with `--file "<bridge path>"`.
- **Objects mirror left/right** — the axis convention is X-right/Y-up/Z-front; the viewer uses it
  directly (adjustable per project in `relay/config.json`).
- **Write-back says "transport must be stopped"** — stop playback before committing a bake.
- **Write-back says "unexpected param names"** — a non-dearVR FX is at the expected index, or the
  plugin's X/Y/Z parameters aren't at indices 4/5/6. Only dearVR PRO 2 instances are baked.
