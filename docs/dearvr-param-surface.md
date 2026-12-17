# dearVR PRO 2 — Parameter Surface (Issue #1)

Fill this in after running `tools/dump-fx-params.lua` in Reaper with at least one dearVR PRO 2
instance in Cartesian mode on a track.

## 1. Plugin identity

- **Plugin name as reported by Reaper:** ``
- **Format:** (VST / VST3 / AU / AAX)
- **Plugin version:** ``
- **Host/OS:** (e.g. Reaper 7.x on Windows 11)

## 2. Position parameters

Paste the `param N  <name>  val=... [min .. max]` lines for the position-related parameters only.

| Index | Parameter name (exact) | Current value | Min | Max | Interpretation |
| --- | --- | --- | --- | --- | --- |
|       |                        |               |     |     |                |
|       |                        |               |     |     |                |
|       |                        |               |     |     |                |

## 3. Mode

- [ ] Cartesian — exposes **X, Y, Z** as separate parameters (list them above).
- [ ] Polar — exposes **azimuth / elevation / distance** instead (list them above).

## 4. Units & range

- **X:** units `___`, range `___ .. ___`
- **Y:** units `___`, range `___ .. ___`
- **Z:** units `___`, range `___ .. ___`

Is the range **meters** or **normalized (0–1)**? `___`

## 5. Coordinate convention

- **Up axis:** (X / Y / Z) — which parameter corresponds to "up"?
- **Forward axis:** (X / Y / Z) — which corresponds to "in front of the listener"?
- **Handedness:** (left / right)

## 6. Notes / surprises

- (e.g. parameters hidden until the plugin processes audio; NaN before first event; extra params)
