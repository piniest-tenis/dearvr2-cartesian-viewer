-- dearVR Object Monitor — Reaper bridge (Issue #4)
-- Discovers dearVR PRO 2 instances, polls X/Y/Z (params 4/5/6), and writes a JSON state file
-- that the relay watches. Uses only Reaper's built-in `io` (no LuaSocket).
--
-- Load:  Actions -> Show action list -> New action -> Load ReaScript -> this file -> Run.
-- Stop:  Actions -> Show action list -> "ReaScript: Close all running ReaScripts"
--         (the relay flags the bridge offline ~3 s later).
--
-- Performance: reads + writes run on Reaper's UI thread, so the file is written only when the
-- scene actually changes (plus a low-rate heartbeat so the relay knows the bridge is alive).

local X_PARAM, Y_PARAM, Z_PARAM, MODE_PARAM = 4, 5, 6, 0
local WIDTH_PARAM = 31           -- Stereo Width
local TICK_SEC = 0.1             -- ~10 Hz read/poll rate (tunable)
local RESCAN_SEC = 2.0           -- re-discover instances every 2 s
local HEARTBEAT_SEC = 0.5        -- min write interval when nothing changed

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

reaper.RecursiveCreateDirectory(FILE_DIR, 0)   -- once, not per tick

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
  return string.format("%.4f", n or 0)
end

------------------------------------------------------------------ discovery
local instances = {}               -- { track, fx, id, label, json }
local listener = nil               -- { track, fx, id, label } (the "Listener" marker track)

local function discover()
  local found = {}
  local found_listener = nil
  local n = reaper.CountTracks(0)
  for i = 0, n - 1 do
    local tr = reaper.GetTrack(0, i)
    local nfx = reaper.TrackFX_GetCount(tr)
    for fx = 0, nfx - 1 do
      local _, fxname = reaper.TrackFX_GetFXName(tr, fx, "")
      if fxname and fxname:lower():find("dearvr") then
        local _, label = reaper.GetTrackName(tr, "")
        local guid = reaper.GetTrackGUID(tr)
        local id = guid:gsub("[{}]", "")
        if label and label:lower():find("listener") then
          -- the listener marker track (excluded from the objects list)
          found_listener = { track = tr, fx = fx, id = id, label = label }
        else
          if label == "" then label = "[Track " .. (i + 1) .. "]" end
          found[#found + 1] = { track = tr, fx = fx, id = id, label = label }
        end
      end
    end
  end
  listener = found_listener
  -- disambiguate duplicate labels
  local counts, seen = {}, {}
  for _, inst in ipairs(found) do counts[inst.label] = (counts[inst.label] or 0) + 1 end
  for _, inst in ipairs(found) do
    if counts[inst.label] > 1 then
      seen[inst.label] = (seen[inst.label] or 0) + 1
      inst.label = inst.label .. " #" .. seen[inst.label]
    end
    -- precompute the static JSON prefix (label/id change only on rescan)
    inst.json = '{"id":"' .. inst.id .. '","label":"' .. json_escape(inst.label) .. '","mode":'
  end
  return found
end

------------------------------------------------------------------ write (direct; the relay tolerates a brief partial read)
local function write_body(body)
  local f = io.open(FILE_PATH, "w")
  if not f then return end
  f:write(body)
  f:close()
end

------------------------------------------------------------------ main loop
local last_rescan, last_tick, last_write = -9, -9, -9
local last_body = nil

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

    local parts = { '{"version":"0.1.0","transport":' .. transport .. ',"playhead":' .. fmt(reaper.GetPlayPosition()) .. ',"objects":[' }
    local first = true
    for _, inst in ipairs(instances) do
      local valid = reaper.ValidatePtr2(0, inst.track, "MediaTrack*")
      local alive = valid and 1 or 0
      local x, y, z, mode, w = 0.5, 0.5, 0.5, 0, 0.13
      if valid then
        x = reaper.TrackFX_GetParamNormalized(inst.track, inst.fx, X_PARAM) or 0.5
        y = reaper.TrackFX_GetParamNormalized(inst.track, inst.fx, Y_PARAM) or 0.5
        z = reaper.TrackFX_GetParamNormalized(inst.track, inst.fx, Z_PARAM) or 0.5
        mode = reaper.TrackFX_GetParamNormalized(inst.track, inst.fx, MODE_PARAM) or 0
        w = reaper.TrackFX_GetParamNormalized(inst.track, inst.fx, WIDTH_PARAM) or 0.13
      end
      if not first then parts[#parts + 1] = "," end
      first = false
      parts[#parts + 1] = inst.json .. mode .. ',"x":' .. fmt(x) .. ',"y":' .. fmt(y) ..
        ',"z":' .. fmt(z) .. ',"width":' .. fmt(w) .. ',"alive":' .. alive .. '}'
    end
    parts[#parts + 1] = ']'
    if listener and reaper.ValidatePtr2(0, listener.track, "MediaTrack*") then
      local lx = reaper.TrackFX_GetParamNormalized(listener.track, listener.fx, X_PARAM) or 0.5
      local ly = reaper.TrackFX_GetParamNormalized(listener.track, listener.fx, Y_PARAM) or 0.5
      local lz = reaper.TrackFX_GetParamNormalized(listener.track, listener.fx, Z_PARAM) or 0.5
      parts[#parts + 1] = ',"listener":{"id":"' .. listener.id .. '","label":"' ..
        json_escape(listener.label or "Listener") .. '","x":' .. fmt(lx) .. ',"y":' .. fmt(ly) ..
        ',"z":' .. fmt(lz) .. '}'
    end
    parts[#parts + 1] = '}'
    local body = table.concat(parts)

    -- Write on change, or at least every HEARTBEAT_SEC so the relay knows we're alive.
    if body ~= last_body or (now - last_write) >= HEARTBEAT_SEC then
      last_body = body
      last_write = now
      write_body(body)
    end
  end

  reaper.defer(tick)
end

reaper.defer(tick)
