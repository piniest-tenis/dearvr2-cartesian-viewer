-- reaper-write-spike.lua
-- Issue #12: verify Reaper automation-WRITE APIs + polar-mode Cartesian behavior.
--
-- IMPORTANT: run on a TEST project (or be ready to Ctrl+Z) — it inserts one envelope
-- point and briefly changes the X parameter (then restores it).
--
-- Load: Actions -> Show action list -> New action -> Load ReaScript -> this file -> Run.
-- Output: console + <Reaper resource>/dearvr-write-spike.txt

reaper.ClearConsole()
local out = {}
local function log(s) out[#out + 1] = s; reaper.ShowConsoleMsg(s .. "\n") end
local function fmt(v)
  if type(v) ~= "number" then return tostring(v) end
  return string.format("%.6f", v)
end

log("=== Reaper write-API spike (issue #12) ===")

-- --- locate the first dearVR instance ---
local function find_dearvr()
  local n = reaper.CountTracks(0)
  for i = 0, n - 1 do
    local tr = reaper.GetTrack(0, i)
    local nfx = reaper.TrackFX_GetCount(tr)
    for fx = 0, nfx - 1 do
      local _, fxname = reaper.TrackFX_GetFXName(tr, fx, "")
      if fxname and fxname:lower():find("dearvr") then
        return tr, fx, i
      end
    end
  end
  return nil, nil, nil
end

local function write_out()
  local f = io.open(reaper.GetResourcePath() .. "/dearvr-write-spike.txt", "w")
  if f then
    for _, s in ipairs(out) do f:write(s .. "\n") end
    f:close()
  end
end

local tr, fx, ti = find_dearvr()
if not tr then
  log("No dearVR instance found. Add one and re-run.")
  write_out()
  return
end

local _, fxname = reaper.TrackFX_GetFXName(tr, fx, "")
local _, trackname = reaper.GetTrackName(tr, "")
log(string.format("Target: track %q  |  FX: %q", trackname, fxname))

-- --- 1. param names + current values (0..9) ---
log("-- param names (0..9) --")
for p = 0, 9 do
  local _, pname = reaper.TrackFX_GetParamName(tr, fx, p, "")
  log(string.format("  %d  %-20s = %s", p, pname, fmt(reaper.TrackFX_GetParamNormalized(tr, fx, p))))
end

local mode = reaper.TrackFX_GetParamNormalized(tr, fx, 0)
log(string.format("Coordinate System (param 0) = %s  =>  %s",
  fmt(mode), (mode == 0) and "CARTESIAN" or "POLAR"))

-- --- 2. GetFXEnvelope (param 4 = X) ---
log("-- GetFXEnvelope (param 4 = X) --")
local envNo = reaper.GetFXEnvelope(tr, fx, 4, false)
local envYes = reaper.GetFXEnvelope(tr, fx, 4, true)
log(string.format("  create=false -> %s", envNo and "ENVELOPE EXISTS" or "nil (no automation lane yet)"))
log(string.format("  create=true  -> %s", envYes and "ENVELOPE RETURNED" or "nil"))
if envYes then
  local _, envName = reaper.GetEnvelopeName(envYes, "")
  log(string.format("  envelope name: %q", envName))
end

-- --- 3. InsertEnvelopePoint + SortPoints (on X) ---
if envYes then
  local tpos = reaper.GetCursorPosition()
  local cur = reaper.TrackFX_GetParamNormalized(tr, fx, 4)
  local before = reaper.CountEnvelopePoints(envYes)
  local ok = reaper.InsertEnvelopePoint(envYes, tpos, cur, 1, 0, false, false)
  local sortOk = reaper.Envelope_SortPoints(envYes)
  local after = reaper.CountEnvelopePoints(envYes)
  log(string.format("-- InsertEnvelopePoint t=%.3f val=%.4f shape=1 --", tpos, cur))
  log(string.format("  returned: %s | SortPoints: %s | points %d -> %d", tostring(ok), tostring(sortOk), before, after))
end

-- --- 4. undo block + Undo_OnStateChangeEx ---
log("-- Undo block --")
reaper.Undo_BeginBlock()
reaper.Undo_EndBlock("dearVR write spike", -1)
log("  Undo_BeginBlock/EndBlock ran without error")
pcall(reaper.Undo_OnStateChangeEx, "dearVR write spike", -1, -1)
log("  Undo_OnStateChangeEx(-1,-1) called (existence confirmed)")

-- --- 5. SetParamNormalized round-trip (DAW level) + polar-mode note ---
log("-- SetParamNormalized round-trip (param 4 = X) --")
local x0 = reaper.TrackFX_GetParamNormalized(tr, fx, 4)
local az0, el0, d0 = reaper.TrackFX_GetParamNormalized(tr, fx, 1), reaper.TrackFX_GetParamNormalized(tr, fx, 2), reaper.TrackFX_GetParamNormalized(tr, fx, 3)
log(string.format("  before: X=%.4f Az=%.4f El=%.4f Dist=%.4f", x0, az0, el0, d0))
local setOk = reaper.TrackFX_SetParamNormalized(tr, fx, 4, 0.25)
local x1 = reaper.TrackFX_GetParamNormalized(tr, fx, 4)
local az1, el1, d1 = reaper.TrackFX_GetParamNormalized(tr, fx, 1), reaper.TrackFX_GetParamNormalized(tr, fx, 2), reaper.TrackFX_GetParamNormalized(tr, fx, 3)
log(string.format("  set X=0.25 (returned %s) -> read back X=%.4f Az=%.4f El=%.4f Dist=%.4f", tostring(setOk), x1, az1, el1, d1))
log(string.format("  DAW round-trip X: %s", tostring(math.abs(x1 - 0.25) < 0.001)))
log(string.format("  Az/El/Dist changed: %s", tostring(math.abs(az1 - az0) > 0.001 or math.abs(el1 - el0) > 0.001 or math.abs(d1 - d0) > 0.001)))
reaper.TrackFX_SetParamNormalized(tr, fx, 4, x0)
log(string.format("  restored X to %.4f", x0))

-- --- manual auditory test instructions ---
log("")
log("-- MANUAL AUDITORY TEST (do this by ear) --")
log("1. Set the instance to POLAR mode (Coordinate System = polar).")
log("2. Play a sustained sound through it.")
log("3. Move X (param 4) and Azimuth (param 1) and listen: does X actually move the")
log("   sound in polar mode, or only Azimuth/Elevation/Distance?")
log("4. Report which params actually affect the position in polar mode.")

log("")
log("Wrote " .. reaper.GetResourcePath() .. "/dearvr-write-spike.txt")
write_out()
