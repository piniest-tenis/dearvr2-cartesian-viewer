# dearVR PRO 2 — Parameter Surface (Issue #1) — VERIFIED

Verified 2026-12-16 by running `tools/dump-fx-params.lua` against a real instance.

## 1. Plugin identity

- **Plugin name as reported by Reaper:** `VST3: dearVR PRO 2 (Dear Reality) (2->16ch)`
- **Format:** VST3
- **Channel config:** 2 in → 16 ch out
- **Host/OS:** Reaper on Windows 11
- **Total parameters:** 39

## 2. Position parameters (the ones we care about)

| Index | Parameter name | Meaning |
| --- | --- | --- |
| 0 | Coordinate System | mode toggle (0 = Cartesian, 1 = polar — to confirm) |
| 1 | Azimuth | polar azimuth (0–1) |
| 2 | Elevation | polar elevation (0–1) |
| 3 | Distance | polar distance (0–1) |
| **4** | **X** | **Cartesian X (0–1 normalized)** |
| **5** | **Y** | **Cartesian Y (0–1 normalized)** |
| **6** | **Z** | **Cartesian Z (0–1 normalized)** |

Sample values from the dump (object placed slightly off-center):
`X=0.505, Y=0.500, Z=0.560`, with `Azimuth=0.5, Elevation=0.5, Distance=0.097`.

## 3. Mode

- [x] **Cartesian** — exposes X/Y/Z at indices 4/5/6.
- [x] **Polar also exposed** — Azimuth/Elevation/Distance at indices 1/2/3, kept in sync.

**Conclusion:** both coordinate systems are always present and synchronized, so the bridge can
read X/Y/Z unconditionally. No polar→Cartesian conversion is required. This resolves spec risk
D28 (the "Cartesian-only" assumption holds regardless of the plugin's active mode).

## 4. Units & range

- **All parameters are normalized 0–1** (`TrackFX_GetParam` reports `[0.000000 .. 1.000000]` for
  every parameter). The `norm` column equals the `val` column exactly.
- **Center/origin ≈ 0.5** per axis (Y = 0.500 when the object is at horizon height).
- The plugin's internal meters are NOT exposed; the bridge transports normalized 0–1 and the
  viewer maps to display space. **Spec correction:** D25 "pin to meters" → "pin to normalized 0–1".

## 5. Coordinate convention

- **Up axis:** Y (param 5) — 0.5 = horizon; confirmed by `Elevation=0.5 ⇔ Y=0.5`.
- **Left/right:** X (param 4) — 0.5 = center.
- **Front/back:** Z (param 6) — 0.5 = center; **direction to confirm** via GUI (does Z↑ mean
  "toward listener" or "away"?).
- **Handedness:** to confirm via GUI. Default assumed: X right, Y up, Z forward, right-handed.

## 6. Notes / surprises

- Only 39 params — the huge 716-param plugin in the dump was Pro-Q 4, not dearVR.
- Position params sit at low, stable indices (4/5/6) — very unlikely to shift between versions.
- There are two `Bypass` params (28 and 35) and a `Wet` (37) / `Delta` (38) tail — ignore for
  position.
- `Coordinate System` (param 0) is worth also reading so the viewer can indicate the active mode.
