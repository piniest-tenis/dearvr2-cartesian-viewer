# Relay — dearVR Object Monitor

Local relay: **file/OSC in → WebSocket + static HTTP out**, serving the browser viewer.

## Run

```bash
cd relay
npm install
npm start                 # watches the bridge state file (default path) + listens for OSC
npm run mock-file         # 2nd terminal: fake bridge file output for testing
npm run mock              # 2nd terminal: fake OSC positions (alternative transport)
```

Open http://127.0.0.1:8001/ to see the 3D viewer (grid + origin, labeled markers, preset views,
motion trails, hover readout, legend).

## Flags

| Flag | Default | Meaning |
| --- | --- | --- |
| `--file` | `<os tmp>/dearvr-monitor/state.json` | JSON state file written by the Reaper bridge |
| `--osc-port` | 8000 | UDP port for OSC ingest (alternative transport) |
| `--http-port` | 8001 | HTTP static + WebSocket port |
| `--config` | `relay/config.json` | per-project override/config file |
| `--public` | `relay/public` | static assets directory |

## Protocol

See `../docs/transport-protocol.md`. The Reaper bridge writes a JSON state file (default);
OSC/UDP is the alternative ingest. Position values are normalized 0–1.

## What it does

- **File source:** polls the bridge's state file every ~33 ms (mtime-gated), feeds object
  positions/labels/modes into the same state as OSC.
- Maintains authoritative object state (position, staleness, sequence ordering).
- Emits a full **snapshot** on every WebSocket connect, then coalesced `update`s (~30 Hz).
- Drops out-of-order messages by `seq`; rejects non-finite/out-of-range values.
- Marks objects `stale` after 1.5 s without a report; marks the bridge offline after 3 s.
- Per-project config (`config.json`) stores label/color/hidden overrides keyed by `stableId`;
  **override-wins** over the bridge's track-name label; persisted only on explicit save.
- Path-confined static serving (rejects `..` traversal).

## Test scripts

- `tools/mock-file-writer.js` — writes a fake state file at ~20 Hz.
- `tools/mock-sender.js` — sends fake OSC positions at ~20 Hz.
- `tools/ws-probe.js` — connects, prints snapshot + a few updates.
- `tools/e2e-test.js` — asserts label-override precedence (requires a running relay).
