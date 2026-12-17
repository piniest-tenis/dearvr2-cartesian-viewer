-- dearVR Object Monitor — Reaper bridge (Issue #4)
-- Discovers dearVR PRO 2 instances, polls X/Y/Z (params 4/5/6), and writes a JSON state file
-- that the relay watches. No external Lua modules required (uses only Reaper's built-in `io`).
--
-- Load:  Actions -> Show action list -> New action -> Load ReaScript -> this file -> Run.
-- Stop:  Actions -> Show action list -> "ReaScript: Close all running ReaScripts"
--         (the relay flags the bridge offline ~3 s later).
--
-- The exact file path is printed to the Reaper console on start; pass the same path to the
-- relay with --file if it does not match the relay's default.

local X_PARAM, Y_PARAM, Z_PARAM, MODE_PARAM = 4, 5, 6, 0
local TICK_SEC = 0.05           -- 20 Hz
local RESCAN_SEC = 2.0          -- re-discover instances every 2 s

------------------------------------------------------------------ output path
local function temp_dir()
  local ok, t = pcall(os.getenv, "TEMP")
  if ok and t and t ~= "" then return t end
  local ok2, t2 = pcall(os.getenv, "TMP")
  if ok2 and t2 and t2 ~= "" then return t2 end
  return reaper.GetResourcePath()
end

local FILE_DIR = temp_dir() .. "/dearvr-monitor"
local FILE_PATH = FILE_DIR .. "/state.json"
local TMP_PATH = FILE_DIR .. "/state.json.tmp"

------------------------------------------------------------------ JSON helpers
local function json_escape(s)
  return s:gsub('[%c\\"]', function(c)
    if c == '"' then return '\\"' end
    if c == '\\' then return '\\\\' end
    if c == '\n' then return '\\n' end
    if c == '\r' then return '\\r' end
    if c == '\t' then return '\\t' end
    return string.format('\\u%04x', string.byte(c))
  end)
end

local function fmt(n)
  return string.format("%.6f", n or 0)
end

------------------------------------------------------------------ discovery
local instances = {}               -- { track, fx, id, label }

local function discover()
  local found = {}
  local n = reaper.CountTracks(0)
  for i = 0, n - 1 do
    local tr = reaper.GetTrack(0, i)
    local nfx = reaper.TrackFX_GetCount(tr)
    for fx = 0, nfx - 1 do
      local _, fxname = reaper.TrackFX_GetFXName(tr, fx, "")
      if fxname and fxname:lower():find("dearvr") then
        local _, label = reaper.GetTrackName(tr, "")
        if label == "" then label = "[Track " .. (i + 1) .. "]" end
        local guid = reaper.GetTrackGUID(tr)
        local id = guid:gsub("[{}]", "")   -- strip braces (also keeps JSON/OSC clean)
        found[#found + 1] = { track = tr, fx = fx, id = id, label = label }
      end
    end
  end
  -- disambiguate duplicate labels
  local counts, seen = {}, {}
  for _, inst in ipairs(found) do counts[inst.label] = (counts[inst.label] or 0) + 1 end
  for _, inst in ipairs(found) do
    if counts[inst.label] > 1 then
      seen[inst.label] = (seen[inst.label] or 0) + 1
      inst.label = inst.label .. " #" .. seen[inst.label]
    end
  end
  return found
end

------------------------------------------------------------------ write state
local function write_state(objects, transport)
  reaper.RecursiveCreateDirectory(FILE_DIR, 0)

  local parts = { '{"version":"0.1.0","transport":' .. transport .. ',"objects":[' }
  for i, o in ipairs(objects) do
    if i > 1 then parts[#parts + 1] = "," end
    parts[#parts + 1] = '{"id":"' .. o.id ..
      '","label":"' .. json_escape(o.label) ..
      '","mode":' .. (o.mode or 0) ..
      ',"x":' .. fmt(o.x) .. ',"y":' .. fmt(o.y) .. ',"z":' .. fmt(o.z) ..
      ',"seq":' .. o.seq .. ',"alive":' .. o.alive .. '}'
  end
  parts[#parts + 1] = ']}'

  local f = io.open(TMP_PATH, "w")
  if f then
    f:write(table.concat(parts))
    f:close()
    pcall(os.remove, FILE_PATH)
    os.rename(TMP_PATH, FILE_PATH)
  end
end

------------------------------------------------------------------ main loop
local seq = 0
local last_rescan, last_tick = -9, -9
local last_transport = -1

reaper.RecursiveCreateDirectory(FILE_DIR, 0)
reaper.ShowConsoleMsg("dearVR monitor: bridge running -> " .. FILE_PATH .. "\n")

local function tick()
  local now = reaper.time_precise()

  if now - last_tick >= TICK_SEC then
    last_tick = now

    if now - last_rescan >= RESCAN_SEC then
      last_rescan = now
      instances = discover()
    end

    local ps = reaper.GetPlayState()
    local transport = (ps == 1 or ps == 5) and 1 or 0

    local objs = {}
    for _, inst in ipairs(instances) do
      local valid = reaper.ValidatePtr2(0, inst.track, "MediaTrack*")
      local alive = valid and 1 or 0
      local x, y, z, mode = 0.5, 0.5, 0.5, 0
      if valid then
        x = reaper.TrackFX_GetParamNormalized(inst.track, inst.fx, X_PARAM) or 0.5
        y = reaper.TrackFX_GetParamNormalized(inst.track, inst.fx, Y_PARAM) or 0.5
        z = reaper.TrackFX_GetParamNormalized(inst.track, inst.fx, Z_PARAM) or 0.5
        mode = reaper.TrackFX_GetParamNormalized(inst.track, inst.fx, MODE_PARAM) or 0
      end
      seq = seq + 1
      objs[#objs + 1] = { id = inst.id, label = inst.label, mode = mode, x = x, y = y, z = z, seq = seq, alive = alive }
    end

    write_state(objs, transport)
  end

  reaper.defer(tick)
end

reaper.defer(tick)
