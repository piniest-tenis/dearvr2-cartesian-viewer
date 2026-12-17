# Reaper Write-API Spike (Issue #12) — Findings (RESOLVED)

Ran 2026-12-17 against `VST3: dearVR PRO 2` in POLAR mode (Coordinate System = 1).

## 1. GetFXEnvelope

- `create=false` returned: **nil** (no automation lane yet)
- `create=true` returned: **envelope** — `"X / dearVR PRO 2"`
- ✅ `GetFXEnvelope(track, fx, 4, true)` creates/returns the lane.

## 2. InsertEnvelopePoint + SortPoints

- `InsertEnvelopePoint` returned: **true**
- `Envelope_SortPoints` returned: **true**
- Point count went: **1 → 1** (the auto-created envelope already holds 1 point at the current
  value; inserting a duplicate at the same time/value is idempotent)

## 3. Undo block

- `Undo_BeginBlock`/`Undo_EndBlock`: **no error**
- `Undo_OnStateChangeEx`: **present, no error**

## 4. SetParamNormalized round-trip

- `SetParamNormalized` returned: **true**
- Read-back X matched the set value: **yes** (DAW-level round-trip works)
- Az/El/Dist changed after setting X: **no** (polar state did not recompute)

## 5. Manual auditory test (polar mode)

- **When in POLAR mode, Cartesian X/Y/Z automation does NOT affect the track's panning.** The
  value round-trips at the DAW level, but the plugin keeps its polar state until switched back to
  Cartesian, whereupon the panning updates.

## Conclusion

**Cartesian writes are NOT honored in polar mode.** The bake must **force Cartesian mode**
(set Coordinate System param 0 = 0) on each baked instance before writing X/Y/Z, so the automation
actually drives the panning. This confirms the red-team concern (spec D32).

## 6. Other observations

- Auto-created envelopes already carry a point at the current value; the bake should clear or
  overwrite the lane before writing the full curve (insert-in-ascending-time + `Envelope_SortPoints`).
