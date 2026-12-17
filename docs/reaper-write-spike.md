# Reaper Write-API Spike (Issue #12) — Findings

Run `tools/reaper-write-spike.lua` in Reaper (on a test project) and record results here.

## 1. GetFXEnvelope

- `create=false` returned: (envelope exists / nil)
- `create=true` returned: (envelope / nil)
- Envelope name reported: `___`

## 2. InsertEnvelopePoint + SortPoints

- `InsertEnvelopePoint` returned: (true / false)
- `Envelope_SortPoints` returned: (true / false)
- Point count went: `___` → `___`

## 3. Undo block

- `Undo_BeginBlock`/`Undo_EndBlock`: (no error / error)
- `Undo_OnStateChangeEx`: (confirmed present / error)

## 4. SetParamNormalized round-trip

- `SetParamNormalized` returned: (true / false)
- Read-back X matched the set value: (yes / no)
- Az/El/Dist changed after setting X: (yes / no)

## 5. Manual auditory test (polar mode)

- **When the instance is in POLAR mode, which parameters actually move the sound by ear?**
  - X (param 4): (moves / does not move)
  - Y (param 5): (moves / does not move)
  - Z (param 6): (moves / does not move)
  - Azimuth (param 1): (moves / does not move)
  - Elevation (param 2): (moves / does not move)
  - Distance (param 3): (moves / does not move)

**Conclusion for the bake path:** do we need to force Cartesian mode before writing X/Y/Z,
or are Cartesian writes honored in polar mode?

## 6. Other observations

- (e.g. envelope timebase, InsertEnvelopePoint shape/tension quirks, UI freezes, etc.)
