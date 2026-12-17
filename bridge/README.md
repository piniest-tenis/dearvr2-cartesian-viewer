# Bridge — Reaper (Lua ReaScript)

Discovers dearVR PRO 2 instances across tracks, polls X/Y/Z (parameters 4/5/6, normalized 0–1),
and writes a JSON state file that the relay watches. **No external Lua modules required** — uses
only Reaper's built-in `io` (LuaSocket is NOT needed).

## Run

1. Start the relay first: `cd relay && npm start` (it watches the state file by default).
2. In Reaper, open a project with at least one dearVR PRO 2 on a track.
3. **Actions → Show action list → New action… → Load ReaScript** → pick
   `bridge/dearvr-monitor-bridge.lua` → **Run**.
4. Open http://127.0.0.1:8001/ to see objects streaming.

The bridge prints its state-file path to the Reaper console on start:

```
dearVR monitor: bridge running -> C:\Users\<you>\AppData\Local\Temp\dearvr-monitor\state.json
```

If the relay's watched path differs from what the bridge prints, point the relay at it:

```
npm start -- --file "C:\...\dearvr-monitor\state.json"
```

## Stop

**Actions → Show action list → ReaScript: Close all running ReaScripts.** The relay flags the
bridge offline ~3 s later.

## State file schema (what the bridge writes)

```json
{
  "version": "0.1.0",
  "transport": 1,
  "playhead": 12.34,
  "objects": [
    { "id": "<trackGUID>", "label": "Syd", "mode": 0,
      "x": 0.505, "y": 0.5, "z": 0.56, "width": 0.13, "alive": 1 }
  ],
  "listener": {
    "id": "<trackGUID>", "label": "Listener", "x": 0.5, "y": 0.5, "z": 0.5,
    "path": [ { "t": 0, "x": 0.5, "y": 0.5, "z": 0.5 }, { "t": 1, "x": 0.7, "y": 0.5, "z": 0.5 } ]
  },
  "sceneConfig": { "<trackGUID>": { "status": "tracked-single", "offset": { "x": 0.5, "y": 0.5, "z": 0.7 } } }
}
```

- `id` = the Reaper **track GUID** with `{}` braces stripped (stable across reordering/renaming).
- `x/y/z` normalized 0–1 (params 4/5/6); `mode` = Coordinate System (param 0).
- `alive=0` when a cached track pointer goes stale → the relay greys the object.
- `playhead` = `reaper.GetPlayPosition()` seconds (drives the viewer's transport/trail display).
- `listener` = the "Listener"-named DearVR marker track. `x/y/z` is its current position; `path` is
  its full X/Y/Z automation envelope merged to a time grid (the authored listener path the bake uses).
- `sceneConfig` = the SceneCoordinator VST's JSON config (read from its `vst_chunk` state). Keyed by
  track GUID → `{ status, offset }`. Emitted only when a SceneCoordinator VST is present and its
  state parses as JSON.
- Written **atomically** (tmp + rename) at ~10–20 Hz; empty/duplicate track names disambiguated.
- `transport` = 1 (playing) / 0 (stopped).

## Why a file instead of UDP/OSC?

Reaper does not bundle LuaSocket, and the common ReaPack package didn't expose `require("socket")`
in testing. The file transport needs zero external Lua modules, is robust, and keeps the same
relay/viewer pipeline. The relay still accepts OSC/UDP if LuaSocket is available later.
