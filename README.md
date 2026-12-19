# dearVR PRO 2 Scene Coordinator

A real-time **3D monitor and scene-coordination tool** for [dearVR PRO 2](https://www.dear-reality.com/)
instances across a Reaper session.

It started as a **read-only** monitor (see every dearVR object as a colored, width-scaled sphere in a
shared 3D scene), and now adds **scene coordination**: a virtual **listener** whose path you author on
a dedicated Listener track, plus a **bake** step that writes each object's dearVR automation so the
scene stays coherent as the listener moves. Each object is **fixed** (world-pinned), **dynamic**
(free), or **tracked-single** (bound to the listener at a fixed offset).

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
framework). It is a **control-only, audio-passthrough** plugin that carries the scene config as plain
scalar parameters, so it is stored **inside the `.rpp`**.

> The current VST param set (`Track Mode` Off/Single/Group, `Anchor`, `Offset X/Y/Z`) predates the
> fixed/dynamic/tracked-single model and needs updating to per-object status + offsets. See the
> "VST wiring status" note in step 5.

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
   config carrier that persists the scene config in the `.rpp`).
4. **Run the bridge** — *Actions → Show action list → New action… → Load ReaScript* → pick
   `bridge/dearvr-monitor-bridge.lua` → **Run**. It prints its state-file path to the ReaScript
   console and starts polling ~10 Hz using only Reaper's built-in `io` (no LuaSocket).
5. **Load the write-back script** the same way — pick `bridge/dearvr-writeback.lua` and add it as an
   action. You will **run it once per bake** to commit (step 6 in the usage guide).

Stop the bridge: *Actions → Show action list → ReaScript: Close all running ReaScripts*.

> **VST wiring:** the bridge reads the SceneCoordinator VST's config (via `vst_chunk`) and the relay
> applies it as the authoritative source on startup; viewer edits are written back to the VST so the
> config lives in the `.rpp`. The bridge must be running for either direction to flow.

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

#### 1. Object status (a per-object timeline)

Each object carries a **status timeline** — time-stamped segments. Click an object to select it, then
set its status **at the current playhead**:

| Status | Source of truth | Bake behavior |
| --- | --- | --- |
| **dynamic** *(default)* | its authored dearVR automation | untouched — the tool never writes it |
| **fixed** | its *world-space* motion (captured from its dearVR envelope) | dearVR = `R⁻¹·(world(t) − P)` to keep it world-coherent |
| **tracked-single** | the listener's position | dearVR = `offset` (constant, locked to the listener) |

- **dynamic** — the object's dearVR automation (listener-relative) is what it is; the tool leaves it
  alone. This is the default, so a freshly-seen object follows its existing automation.
- **fixed** — the object may move in the world. Setting "fixed" captures its dearVR envelope as its
  *world path*; the bake writes the inverse transform so it stays world-coherent as the listener moves.
- **tracked-single** — setting "tracked" **auto-captures its current listener-relative position as the
  offset** and locks it to the listener. It follows the listener until you set another status (the
  "break"); you can track different objects at different times.

Because statuses are **authored at the playhead** and the bake composes the segments into one
continuous envelope, tracking (and fixed↔dynamic transitions) is automatable by construction — set the
playhead, change the status, and the result is written as Reaper automation. The timeline persists in
`relay/scene.json` and mirrors to the SceneCoordinator VST.

#### 2. Listener motion

The listener's path is **authored on the Listener track** (its dearVR X/Y/Z automation). The tool
reads that automation as `P_listener(t)`; the listener **faces its direction of motion**. There is no
"listener follows an object" mode — objects bind to the listener, never the reverse.

#### 3. World vs. Listener view

- **World view** *(default)* — the listener marker moves along its authored path; the intuitive
  "listener walks through the scene".
- **Listener view** — the DearVR-native view (listener pinned at origin, objects around it). Use it to
  verify what the bake actually wrote to the tracks.

#### 4. Preview → Apply → Commit

1. **Preview** is automatic (dry-run): the viewer shows where each object will land after the bake —
   nothing is written.
2. **Apply to Reaper** — writes a `bake` command to the command file (still no Reaper changes yet).
3. **Commit** — in Reaper, run **`dearvr-writeback.lua`**. It:
   - refuses unless transport is **stopped**,
   - forces **Cartesian** mode (Coordinate System param 0 = 0) on each instance,
   - validates each track GUID + FX + X/Y/Z param names,
   - writes all envelope points as a **single undoable step** (Ctrl-Z reverts the whole bake).

#### 5. Fixed objects are live-tracked (no capture)

A **fixed** object is world-anchored, but **not static**: its dearVR automation (authored with the
listener at the origin) **is** its world path. The viewer tracks it live as you author it, and the
bake reads the live envelope at bake time — there is no "capture" step. Because the live envelope is
authoritative, re-bake reads the current track values; **undo (Ctrl-Z) a bake before re-baking** so
you don't treat baked (listener-relative) output as world.

The tool guards against double-baking: after a bake, **Apply** is blocked until you undo (Ctrl-Z) in
Reaper and click **"I've undone (allow re-bake)"** — or start a **New Scene**, which resets the guard.

#### 6. Scene reset (multi-scene compositions)

**"New Scene"** returns the tool to a neutral "receive" state: every object → `dynamic`, offsets reset
to center, preview cleared. It is tool-side only — it does **not** un-bake the previous scene's
automation (revert via Reaper undo) and does **not** touch the transport.

#### 7. Motion trails & playhead

Each object leaves a motion trail that **ages in real time**: opacity fades from 0.8 at the head to 0
over 7 s, with a glowing head on the last 2 s. Rewinding or scrubbing (playhead jump) **unwinds** the
trails so they reflect the correct positions at the new time.

### C. Persistence files

| File | Purpose |
| --- | --- |
| `relay/config.json` | per-project display overrides (hidden objects, color, axis convention) |
| `relay/scene.json` | the **world-space scene model** — per-object status, world paths (fixed), offsets (tracked) |
| `<tmp>/dearvr-monitor/state.json` | bridge → relay live state (positions, transport, playhead) |
| `<tmp>/dearvr-monitor/command.json` | relay → bridge commands (bake), atomic + monotonic id |

`<tmp>` = `%TEMP%` on Windows (both the bridge and relay default there, so they match).

### D. Current limitations (honest status)

- **VST apply-once semantics**: the relay applies the VST's config as authoritative *on startup*
  (cold start), then treats the viewer/scene model as authoritative for the rest of the session. The
  VST is kept in sync via write-back, but it is not continuously re-read mid-session.
- **Listener-track write side**: the bridge *reads* the Listener track's automation (the listener
  path) but does not write to it.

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
| `spec-scene-coordination.md` | the scene-coordination design spec (decisions D1–D44) |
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
