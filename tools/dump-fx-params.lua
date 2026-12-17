-- dump-fx-params.lua
-- Spike for Issue #1: dump the automatable parameter surface of every FX on every track.
-- Prints to the Reaper console AND writes to <Reaper resource dir>/dearvr-param-dump.txt
--
-- How to run:
--   Reaper -> Actions -> Show action list -> New action... -> Load ReaScript -> select this file
--   -> Run. Then open the console (or the txt file) and paste the dearVR PRO 2 section into
--   docs/dearvr-param-surface.md.
--
-- What we need from the dearVR PRO 2 entries:
--   * exact parameter NAMES and INDICES for X, Y, Z (Cartesian mode)
--   * whether it exposes Cartesian XYZ or polar (azimuth/elevation/distance)
--   * UNITS (meters vs normalized) and RANGE (min..max) of each parameter
--   * coordinate handedness / up-axis convention (you may need the plugin GUI for this)

reaper.ClearConsole()

local out = {}
local function log(s)
  out[#out + 1] = s
  reaper.ShowConsoleMsg(s .. "\n")
end

local function fmt(v)
  if type(v) ~= "number" then return tostring(v) end
  return string.format("%.6f", v)
end

local ntr = reaper.CountTracks(0)
log("=== dearVR parameter surface dump ===")
log("tracks=" .. ntr)

if ntr == 0 then
  log("(no tracks in project)")
end

for ti = 0, ntr - 1 do
  local tr = reaper.GetTrack(0, ti)
  local _, trackname = reaper.GetTrackName(tr, "")
  local nfx = reaper.TrackFX_GetCount(tr)

  for fi = 0, nfx - 1 do
    local _, fxname = reaper.TrackFX_GetFXName(tr, fi, "")
    local npar = reaper.TrackFX_GetNumParams(tr, fi)

    log(string.format("[track %d] %q  |  FX %d/%d: %q  (%d params)",
      ti, trackname, fi, nfx - 1, fxname, npar))

    for pi = 0, npar - 1 do
      local _, pname = reaper.TrackFX_GetParamName(tr, fi, pi, "")
      local val, minv, maxv = reaper.TrackFX_GetParam(tr, fi, pi, 0, 0)
      local norm = reaper.TrackFX_GetParamNormalized(tr, fi, pi)
      log(string.format("    param %3d  %-28s  val=%-14s norm=%.5f  [%s .. %s]",
        pi, pname, fmt(val), norm, fmt(minv), fmt(maxv)))
    end
  end
end

-- Write to Reaper resource dir so it is easy to open/forward.
local path = reaper.GetResourcePath() .. "/dearvr-param-dump.txt"
local f = io.open(path, "w")
if f then
  for _, s in ipairs(out) do
    f:write(s .. "\n")
  end
  f:close()
  reaper.ShowConsoleMsg("\nWrote " .. path .. "\n")
else
  reaper.ShowConsoleMsg("\nCould not write " .. path .. " (permissions?) — copy from this console.\n")
end
