# Relay — dearVR Object Monitor

Local relay: **OSC/UDP in → WebSocket + static HTTP out**, serving the browser viewer.

## Run

```bash
cd relay
npm install
npm start                 # relay only (defaults below)
npm run mock              # in a 2nd terminal: fake OSC positions for testing
```

Open http://127.0.0.1:8001/ to see the smoke-test page.

## Flags

| Flag | Default | Meaning |
| --- | --- | --- |
| `--osc-port` | 8000 | UDP port the bridge sends OSC to |
| `--http-port` | 8001 | HTTP static + WebSocket port |
| `--config` | `relay/config.json` | per-project override/config file |
| `--public` | `relay/public` | static assets directory |

## Protocol

See `../docs/transport-protocol.md`. Position messages are bundled per object:

```
/obj/<stableId>   <float x> <float y> <float z> <int seq> <int alive>
/bridge/heartbeat <float epoch-seconds>
/bridge/transport <int 0|1|2>
/bridge/version   <string>
/objmap/<stableId> <string label> <int mode>
```

## What it does

- Maintains authoritative object state (position, staleness, sequence ordering).
- Emits a full **snapshot** on every WebSocket connect, then coalesced `update`s (~30 Hz).
- Drops out-of-order messages by `seq`; rejects non-finite/out-of-range values.
- Marks objects `stale` after 1.5 s without a report; marks the bridge offline after 3 s without
  a heartbeat.
- Per-project config (`config.json`) stores label/color/hidden overrides, keyed by `stableId`;
  persisted only on explicit save (WebSocket `{type:"saveConfig"}`).
- Path-confined static serving (rejects `..` traversal).
