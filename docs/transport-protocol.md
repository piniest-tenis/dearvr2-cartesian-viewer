# Transport Protocol — dearVR Object Monitor (Issue #2)

Wire contract shared by the bridge, the relay, and the viewer. Two bridge→relay transports are
supported; the **file transport** is what the Reaper bridge uses (LuaSocket is not bundled with
Reaper). **OSC/UDP** is the alternative ingest (future Ableton bridge, or if LuaSocket is
available).

```
Reaper bridge (Lua) ──JSON state file──► Relay (Node) ──WebSocket──► Viewer (browser)
  (alt) bridge (OSC) ──OSC/UDP──────────►
```

## 1. Ports (localhost only)

| Role | Transport | Port |
| --- | --- | --- |
| File source (bridge → relay) | filesystem | n/a (a watched file) |
| OSC ingest (bridge → relay) | UDP | 8000 |
| HTTP static (viewer assets) | TCP | 8001 |
| WebSocket (relay → viewer) | TCP | 8001 (same origin, `/ws`) |

## 2. File transport (Reaper bridge)

The bridge writes `<os tmp>/dearvr-monitor/state.json` **directly** (no rename — the relay skips
a brief partial read and retries) at ~10–20 Hz. The relay polls it every ~33 ms, reads on mtime
change.

```json
{
  "version": "0.1.0",
  "transport": 1,
  "objects": [
    { "id": "<trackGUID>", "label": "Syd", "mode": 0,
      "x": 0.505, "y": 0.5, "z": 0.56, "width": 0.13, "alive": 1 }
  ]
}
```

- `id` = track GUID (braces stripped). `label` = track name (disambiguated). `mode` = Coordinate
  System flag. `x/y/z` normalized 0–1. `width` = Stereo Width 0–1 (drives ball size). `alive` 0/1.
  (No `seq` — the file is an atomic snapshot.)
- The relay treats a fresh file write as the bridge heartbeat; an object absent from the file is
  marked stale.
- Paths may differ between the bridge (Reaper) and relay (Node) `os.tmpdir()` on some setups —
  pass `--file` to the relay to match what the bridge prints.

## 3. OSC transport (alternative)

Same data, as OSC 1.0 over UDP:

```
/obj/<stableId>       <float x> <float y> <float z> <int seq> <int alive>
/objmap/<stableId>    <string label> <int mode>
/bridge/heartbeat     <float epoch-seconds>
/bridge/transport     <int 0|1|2>
/bridge/version       <string>
/bridge/objects       <int>
```

`stableId` has OSC-reserved `{}` stripped. `alive=0` is sent (never a synthesized `0.0` position)
when an object stops reporting.

## 4. Units & coordinate convention

- **Position values are normalized 0–1**, matching the plugin's VST3 parameter values directly
  (see `docs/dearvr-param-surface.md`). Center/origin = 0.5 per axis.
- **Default convention:** X right, Y up, Z front, right-handed; a per-project axis override
  corrects any handedness/up-axis mismatch.

## 5. WebSocket message schema (relay → viewer)

JSON. Field names camelCase.

### Snapshot (sent on every connect)

```json
{
  "type": "snapshot",
  "objects": {
    "<stableId>": { "label": "Syd", "color": "#ff00aa", "hidden": false, "mode": 0,
                    "x": 0.505, "y": 0.5, "z": 0.56, "width": 0.13, "stale": false }
  },
  "bridge": { "online": true, "lastMessageAgeMs": 12, "transport": 1 }
}
```

### Streamed updates

```json
{ "type": "update", "id": "<stableId>", "x": 0.505, "y": 0.5, "z": 0.56, "width": 0.13, "stale": false }
{ "type": "object", "id": "<stableId>", "label": "Syd", "color": "#ff00aa", "hidden": false }
{ "type": "bridge", "online": true, "transport": 1 }
```

`update` = position/staleness; `object` = metadata (label/color/hidden) changed.

### Viewer → relay

```json
{ "type": "setOverride", "id": "<stableId>", "label": "Renamed", "color": "#fff", "hidden": false }
{ "type": "saveConfig" }
```

## 6. Reverse command channel (relay → bridge)

The relay writes a single JSON command file (`<tmp>/dearvr-monitor/command.json`) **atomically**
(tmp + rename); the bridge polls it and processes only commands whose `commandId` is greater than
the last one it handled (replay/out-of-order protection, D21).

```json
{ "commandId": 7, "type": "bake", "payload": { "objects": { "<stableId>": [[x,y,z], ...] } }, "ts": 1734451200000 }
{ "commandId": 8, "type": "set-scene-config", "payload": { "json": "{\"<stableId>\":{\"status\":\"tracked-single\",\"offset\":{...}}}" }, "ts": 1734451200000 }
{ "commandId": 9, "type": "re-import", "payload": {} }
```

- `bake` — apply per-object point lists to the X/Y/Z envelopes (bridge write-back).
- `set-scene-config` — write the scene config (per-object status + offset, as a JSON string) into the
  SceneCoordinator VST's `vst_chunk` state.
- `re-import` — re-read current Reaper automation into the scene model.

## 7. Ordering, staleness & sanitization

- Relay keeps the highest `seq` per object; drops older (unordered transport protection).
- Object marked `stale` after 1.5 s without a report; greyed at last position.
- Bridge marked `offline` after 3 s without a heartbeat (OSC) or a fresh file write (file).
- Relay **rejects** non-finite (NaN/±Inf) and clamps out-of-range values before forwarding; the
  viewer additionally guards with `Number.isFinite`.

## 8. Backpressure

The relay keeps a **bounded, drop-oldest** queue per WebSocket client and **coalesces** position
updates to latest-per-object per flush (~30 Hz), so a lagging browser cannot grow memory or lag
playback.

## 9. Versioning

The bridge reports `version` (file `"version"` field or `/bridge/version`). The relay logs and
forwards it; future schema changes bump it and the relay can warn on mismatch.
