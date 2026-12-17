# dearVR Object Monitor

A read-only, real-time **3D monitor** for [dearVR PRO 2](https://www.dear-reality.com/) spatializer
instances across a Reaper session. Every dearVR object (one per track) is drawn as a colored,
width-scaled sphere in a single shared 3D scene around a static listener — so you can see your
whole spatial field at once instead of opening each plugin's XYZ pad.

```
Reaper (dearVR × N tracks)
   └─ bridge (Lua ReaScript) ──writes JSON state file──► Relay (Node) ──WebSocket──► Viewer (three.js, browser)
```

- **Read-only**: displays positions; never writes automation.
- **X = left/right, Y = up/down, Z = front/back** (negative X = left).
- Ball size = the plugin's **Stereo Width** parameter.

## Quick start

1. **Install the relay deps** (once):
   ```bash
   cd relay && npm install
   ```
2. **Run the bridge in Reaper**:
   - Actions → Show action list → New action… → Load ReaScript → `bridge/dearvr-monitor-bridge.lua` → Run.
   - The bridge prints its state-file path to the ReaScript console. It writes ~10 Hz using only
     Reaper's built-in `io` — **no LuaSocket needed**.
3. **Launch** (starts the relay and opens the viewer):
   ```bash
   node launch.js        # or double-click launch.bat
   ```
   Then open http://127.0.0.1:8001/ (the launcher does this for you).

Stop the bridge: **Actions → ReaScript: Close all running ReaScripts**.

### Native always-on-top window (optional)

Run the viewer in its own always-on-top desktop window (immune to browser background-tab
throttling — handy when the viewer sits behind Reaper):

```bash
cd native && npm install   # once (downloads Electron)
npm start                  # or double-click launch-native.bat
```

It starts the relay for you if it isn't already running. Closing the window also stops the relay
it started.

> ⚠️ Electron is pinned to **v33** (compatible with Node 22). Do **not** run
> `npm audit fix --force` — it jumps Electron to a major version that needs a newer Node and has a
> broken installer. The "vulnerabilities" npm reports are in Electron's download tooling, not the
> shipped window, and aren't remotely exploitable for a local tool.

## Viewer controls

- **Drag** (left) = horizontal yaw · **middle-drag** = full orbit around the listener · **wheel** = zoom
- **Preset buttons** = front / top / side / isometric
- **Legend checkbox** = show/hide an object (persisted per project)
- **Hover** a ball = X/Y/Z + distance readout

## Repo layout

| Path | Purpose |
| --- | --- |
| `bridge/` | Reaper Lua bridge (discovers dearVR, polls X/Y/Z + width, writes the state file) |
| `relay/` | Node relay (file/OSC in → WebSocket + static out) + the three.js viewer in `relay/public/` |
| `docs/` | `transport-protocol.md`, `dearvr-param-surface.md` |
| `spec-dearvr-object-monitor.md` | the design spec (decisions log, dependency graph) |
| `launch.js` / `launch.bat` | one-command launcher |

## Troubleshooting

- **"LuaSocket not available"** — the bridge does *not* need LuaSocket; it writes a file. If you see
  that message it's from an old version — re-load the script.
- **No objects appear** — check the bridge's printed state-file path vs. the relay's "file source
  watching …" line. If they differ, start the relay with `--file "<bridge path>"`.
- **Objects mirror left/right** — the axis convention is X-right/Y-up/Z-front; the viewer uses it
  directly. (Adjustable per project if your convention differs.)
