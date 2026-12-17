# Transport Protocol — dearVR Object Monitor (Issue #2)

Wire contract shared by the Reaper bridge, the Node relay, and the three.js viewer.

## 1. Topology

```
Reaper bridge (Lua) ──OSC/UDP──► Relay (Node) ──WebSocket──► Viewer (browser)
```

- **Bridge → Relay:** OSC 1.0 over UDP, `127.0.0.1`.
- **Relay → Viewer:** JSON messages over WebSocket, plus a full-state snapshot on connect.

## 2. Ports (localhost only)

| Role | Transport | Port |
| --- | --- | --- |
| OSC ingest (bridge → relay) | UDP | 8000 |
| HTTP static (viewer assets) | TCP | 8001 |
| WebSocket (relay → viewer) | TCP | 8001 (same origin, `/ws`) |

Ports are configurable via relay CLI flags / config; the viewer reads them from the relay.

## 3. Units & coordinate convention

- **Position values are normalized 0–1 floats**, matching the plugin's VST3 parameter values
  directly (see `docs/dearvr-param-surface.md`). The bridge sends what it reads; no scaling.
- **Origin/center = 0.5** on each axis.
- **Default convention:** X = left/right (0 left, 1 right), Y = up (0 down, 1 up), Z = front/back
  (0 back, 1 front), right-handed. The viewer maps normalized → display meters using a per-project
  scale + axis override, so any handedness/up-axis mismatch is correctable without code changes.
- The bridge sends the raw plugin value for X/Y/Z **and** the `Coordinate System` mode flag.

## 4. OSC message schema

All numeric payloads are 32-bit floats unless noted.

### Position (per object)

```
/obj/<stableId>/x   <float 0..1>
/obj/<stableId>/y   <float 0..1>
/obj/<stableId>/z   <float 0..1>
/obj/<stableId>/seq <int>          # monotonic per-object sequence number
/obj/<stableId>/alive <int 0|1>    # 1 = valid this tick, 0 = not reporting
```

- `stableId` is the Reaper **track GUID** (stable across track reordering/renaming), NOT the
  track name. The relay maps `stableId` → display label via the per-project config.
- A bridge that cannot resolve an object sends `/obj/<stableId>/alive 0` — it **never** sends a
  synthesized `0.0` for x/y/z to mean "missing".

### Bridge liveness & transport state

```
/bridge/heartbeat   <float epoch-seconds>   # low-rate, e.g. every 500 ms
/bridge/transport   <int>                   # 0=stopped, 1=playing, 2=scrubbing
/bridge/objects     <int>                   # number of objects this bridge tracks
```

### Object map (startup / on change)

```
/objmap/<stableId>/label  <string>   # display label (defaults to track name)
/objmap/<stableId>/mode   <int>      # Coordinate System flag (0=Cartesian, 1=polar)
```

## 5. WebSocket message schema (relay → viewer)

JSON. Field names camelCase.

### Snapshot (sent on every connect)

```json
{
  "type": "snapshot",
  "objects": {
    "<stableId>": { "label": "Syd", "color": "#ff00aa", "hidden": false,
                    "x": 0.505, "y": 0.5, "z": 0.56, "stale": false }
  },
  "bridge": { "online": true, "lastMessageAgeMs": 12, "transport": 1 }
}
```

### Update (streamed)

```json
{ "type": "update", "id": "<stableId>", "x": 0.505, "y": 0.5, "z": 0.56, "seq": 42 }
{ "type": "alive", "id": "<stableId>", "alive": 0 }
{ "type": "bridge", "online": true, "transport": 1 }
{ "type": "overrides", "id": "<stableId>", "label": "Syd", "color": "#ff00aa", "hidden": false }
```

## 6. Ordering, staleness & sanitization

- The relay keeps the **highest `seq` seen per object** and drops any message whose `seq` is older
  (unordered UDP protection).
- An object is marked `stale` when no message with `alive=1` (or no heartbeat) arrives within a
  timeout (default 1.5 s); the viewer renders it greyed at last position.
- The bridge is marked `offline` when `/bridge/heartbeat` stops (default 3 s).
- The relay **rejects** non-finite floats (NaN/±Inf) and clamps out-of-range values before
  forwarding; the viewer additionally guards with `Number.isFinite`.

## 7. Backpressure

The relay keeps a **bounded, drop-oldest** queue per WebSocket client and **coalesces** position
updates to latest-per-object per flush, so a lagging browser cannot grow memory or lag playback.

## 8. Versioning

`/bridge/version <string>` (e.g. `"0.1.0"`) is sent once at startup. The relay logs and forwards
it; future schema changes bump this and the relay can warn on mismatch.
