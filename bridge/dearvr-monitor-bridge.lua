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
local CMD_PATH = FILE_DIR .. "/command.json"

reaper.RecursiveCreateDirectory(FILE_DIR, 0)   -- once, not per tick

local function script_dir()
  local src = debug.getinfo(1, "S").source
  local path = src:match("^@(.*)$") or src
  return path:gsub("[^/\\]+$", "")
end
local json = dofile(script_dir() .. "json.lua")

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

-- Read a param envelope into {t, v} points (ascending).
local function env_points(env)
  local pts = {}
  if not env then return pts end
  local n = reaper.CountEnvelopePoints(env)
  for i = 0, n - 1 do
    local ret, t, v = reaper.GetEnvelopePoint(env, i)
    if ret then pts[#pts + 1] = { t = t, v = v } end
  end
  return pts
end

local function sample_points(pts, t)
  if #pts == 0 then return 0.5 end
  if t <= pts[1].t then return pts[1].v end
  if t >= pts[#pts].t then return pts[#pts].v end
  for i = 1, #pts - 1 do
    local a, b = pts[i], pts[i + 1]
    if t >= a.t and t <= b.t then
      local f = (b.t - a.t) > 1e-9 and ((t - a.t) / (b.t - a.t)) or 0
      return a.v + (b.v - a.v) * f
    end
  end
  return pts[#pts].v
end

-- Merge a track's X/Y/Z envelopes into a time-grid path [{t,x,y,z}...].
local function read_track_path(track, fx)
  local ex = reaper.GetFXEnvelope(track, fx, X_PARAM, false)
  local ey = reaper.GetFXEnvelope(track, fx, Y_PARAM, false)
  local ez = reaper.GetFXEnvelope(track, fx, Z_PARAM, false)
  local px, py, pz = env_points(ex), env_points(ey), env_points(ez)

  local seen, times = {}, {}
  local function add_time(t)
    if not seen[t] then seen[t] = true; times[#times + 1] = t end
  end
  for _, p in ipairs(px) do add_time(p.t) end
  for _, p in ipairs(py) do add_time(p.t) end
  for _, p in ipairs(pz) do add_time(p.t) end
  table.sort(times)

  local path = {}
  for _, t in ipairs(times) do
    path[#path + 1] = { t = fmt(t), x = fmt(sample_points(px, t)), y = fmt(sample_points(py, t)), z = fmt(sample_points(pz, t)) }
  end
  if #path == 0 then
    path[#path + 1] = { t = fmt(0), x = fmt(0.5), y = fmt(0.5), z = fmt(0.5) }
  end
  return path
end

-- Listener orientation is automated on the listener track:
--   * pan   (envelope 1) -> YAW   0-1, 0.5 = center (forward)
--   * width (envelope 2) -> PITCH 0-1, 0.5 = level
-- The listener has no audio, so pan/width are free for this. Both are linear
-- (-1..+1), so normalize with (raw + 1) / 2 (unlike the logarithmic volume).
local function read_yaw_path(track)
  local env = reaper.GetTrackEnvelopeByName(track, "Pan") or reaper.GetTrackEnvelope(track, 1)
  local pts = env_points(env)
  local path = {}
  for _, p in ipairs(pts) do
    local norm = (p.v + 1.0) / 2.0  -- pan raw -1..+1 -> 0..1
    if norm < 0 then norm = 0 elseif norm > 1 then norm = 1 end
    path[#path + 1] = { t = fmt(p.t), v = fmt(norm) }
  end
  if #path == 0 then
    path[#path + 1] = { t = fmt(0), v = fmt(0.5) }
  end
  return path
end

local function read_pitch_path(track)
  local env = reaper.GetTrackEnvelopeByName(track, "Width") or reaper.GetTrackEnvelope(track, 2)
  local pts = env_points(env)
  local path = {}
  for _, p in ipairs(pts) do
    local norm = (p.v + 1.0) / 2.0  -- width raw -1..+1 -> 0..1
    if norm < 0 then norm = 0 elseif norm > 1 then norm = 1 end
    path[#path + 1] = { t = fmt(p.t), v = fmt(norm) }
  end
  if #path == 0 then
    path[#path + 1] = { t = fmt(0), v = fmt(0.5) }
  end
  return path
end

-- TEMP DEBUG: dump pan/width envelope raw values + normalized orientation paths.
local function debug_dump_listener(l)
  reaper.ShowConsoleMsg("[dearvr debug] === listener orientation ===\n")
  reaper.ShowConsoleMsg("[dearvr debug] listener track = '" .. tostring(l.label) .. "'\n")
  local pmode = reaper.GetMediaTrackInfo_Value(l.track, "I_PANMODE")
  local nchan = reaper.GetMediaTrackInfo_Value(l.track, "I_NCHAN")
  local dl = reaper.GetMediaTrackInfo_Value(l.track, "D_DUALPANL")
  local dr = reaper.GetMediaTrackInfo_Value(l.track, "D_DUALPANR")
  reaper.ShowConsoleMsg(string.format("[dearvr debug] listener I_PANMODE=%s I_NCHAN=%s DUALPANL=%s DUALPANR=%s\n",
    tostring(pmode), tostring(nchan), tostring(dl), tostring(dr)))
  for ei = 0, 6 do
    local env = reaper.GetTrackEnvelope(l.track, ei)
    if env then
      local _, envname = reaper.GetEnvelopeName(env, "")
      reaper.ShowConsoleMsg(string.format("[dearvr debug]   env[%d] = '%s'\n", ei, tostring(envname)))
    else
      reaper.ShowConsoleMsg(string.format("[dearvr debug]   env[%d] = nil\n", ei))
    end
  end
  local ntracks = reaper.CountTracks(0)
  for ti = 0, ntracks - 1 do
    local tr = reaper.GetTrack(0, ti)
    local _, tname = reaper.GetTrackName(tr, "")
    local tpan = reaper.GetMediaTrackInfo_Value(tr, "D_PAN")
    reaper.ShowConsoleMsg(string.format("[dearvr debug]   track[%d] '%s' D_PAN=%.4f\n", ti, tname, tpan or 0))
  end
  local cur_pan = reaper.GetMediaTrackInfo_Value(l.track, "D_PAN")
  reaper.ShowConsoleMsg(string.format("[dearvr debug] D_PAN (current knob) = %.4f\n", cur_pan or 0))
  local pan_env = reaper.GetTrackEnvelopeByName(l.track, "Pan") or reaper.GetTrackEnvelope(l.track, 1)
  if pan_env then
    local n = reaper.CountEnvelopePoints(pan_env)
    reaper.ShowConsoleMsg("[dearvr debug] PAN env points=" .. n .. "\n")
    for i = 0, n - 1 do
      local ret, t, v = reaper.GetEnvelopePoint(pan_env, i)
      if ret then reaper.ShowConsoleMsg(string.format("[dearvr debug]   pan t=%.3f raw=%.4f norm=%.4f\n", t, v, (v + 1.0) / 2.0)) end
    end
  else
    reaper.ShowConsoleMsg("[dearvr debug] PAN env = nil\n")
  end
  local w_env = reaper.GetTrackEnvelopeByName(l.track, "Width") or reaper.GetTrackEnvelope(l.track, 2)
  if w_env then
    local n = reaper.CountEnvelopePoints(w_env)
    reaper.ShowConsoleMsg("[dearvr debug] WIDTH env points=" .. n .. "\n")
    for i = 0, n - 1 do
      local ret, t, v = reaper.GetEnvelopePoint(w_env, i)
      if ret then reaper.ShowConsoleMsg(string.format("[dearvr debug]   width t=%.3f raw=%.4f norm=%.4f\n", t, v, (v + 1.0) / 2.0)) end
    end
  else
    reaper.ShowConsoleMsg("[dearvr debug] WIDTH env = nil\n")
  end
  reaper.ShowConsoleMsg("[dearvr debug] yawPath: ")
  for _, k in ipairs(l.yawPath or {}) do reaper.ShowConsoleMsg(string.format("(t=%s v=%s) ", tostring(k.t), tostring(k.v))) end
  reaper.ShowConsoleMsg("\n")
  reaper.ShowConsoleMsg("[dearvr debug] pitchPath: ")
  for _, k in ipairs(l.pitchPath or {}) do reaper.ShowConsoleMsg(string.format("(t=%s v=%s) ", tostring(k.t), tostring(k.v))) end
  reaper.ShowConsoleMsg("\n")
end

-- Returns 1 when the track's live meter peak exceeds -40 dBFS. Track_GetPeakInfo
-- reads the track's actual output level — its own media plus anything routed in
-- (folder children, receives/sends) — so this covers both direct items and busses.
local SPEAK_THRESHOLD = 0.01  -- -40 dBFS, linear
local function track_speaking(track)
  if not track or not reaper.ValidatePtr2(0, track, "MediaTrack*") then return 0 end
  local pL = reaper.Track_GetPeakInfo(track, 0)
  local pR = reaper.Track_GetPeakInfo(track, 1)
  local maxp = 0
  if type(pL) == "number" and pL > maxp then maxp = pL end
  if type(pR) == "number" and pR > maxp then maxp = pR end
  return (maxp > SPEAK_THRESHOLD) and 1 or 0
end

-- Track color as "#rrggbb", or nil when the track uses the default (theme) color.
local function track_color_hex(tr)
  local c = reaper.GetTrackColor(tr)
  if not c or c == 0 then return nil end
  local r, g, b = reaper.ColorFromNative(c)
  r = math.floor(r or 0); g = math.floor(g or 0); b = math.floor(b or 0)
  return string.format("#%02x%02x%02x", r, g, b)
end

------------------------------------------------------------------ discovery
local instances = {}               -- { track, fx, id, label, json }
local listener = nil               -- { track, fx, id, label, path } (the "Listener" marker track)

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
          found[#found + 1] = { track = tr, fx = fx, id = id, label = label, color = track_color_hex(tr) }
        end
      end
    end
  end
  listener = found_listener
  if listener then
    -- Read the Listener track's authored automation once per rescan.
    listener.path = read_track_path(listener.track, listener.fx)
    listener.yawPath = read_yaw_path(listener.track)
    listener.pitchPath = read_pitch_path(listener.track)
    debug_dump_listener(listener)  -- TEMP DEBUG
  end
  -- Read each object's authored automation once per rescan (its world path, used
  -- when the object is captured as "fixed").
  for _, inst in ipairs(found) do
    inst.path = read_track_path(inst.track, inst.fx)
  end
  -- disambiguate duplicate labels
  local counts, seen = {}, {}
  for _, inst in ipairs(found) do counts[inst.label] = (counts[inst.label] or 0) + 1 end
  for _, inst in ipairs(found) do
    if counts[inst.label] > 1 then
      seen[inst.label] = (seen[inst.label] or 0) + 1
      inst.label = inst.label .. " #" .. seen[inst.label]
    end
    -- precompute the static JSON prefix (label/id/color change only on rescan)
    inst.json = '{"id":"' .. inst.id .. '","label":"' .. json_escape(inst.label) .. '"'
    if inst.color then
      inst.json = inst.json .. ',"color":"' .. inst.color .. '"'
    end
    inst.json = inst.json .. ',"mode":'
  end
  return found
end

------------------------------------------------------------------ coordinator (SceneCoordinator VST)
local coordinator = nil            -- { track, fx }
local last_command_id = 0

local function find_coordinator()
  local n = reaper.CountTracks(0)
  for i = 0, n - 1 do
    local tr = reaper.GetTrack(0, i)
    local nfx = reaper.TrackFX_GetCount(tr)
    for fx = 0, nfx - 1 do
      local _, name = reaper.TrackFX_GetFXName(tr, fx, "")
      if name and name:lower():find("scenecoordinator") then
        return { track = tr, fx = fx }
      end
    end
  end
  return nil
end

-- Read the VST's JSON config (state chunk), or nil when absent/unreadable.
local function read_scene_config(c)
  if not c or not reaper.ValidatePtr2(0, c.track, "MediaTrack*") then return nil end
  local ok, chunk = reaper.TrackFX_GetNamedConfigParm(c.track, c.fx, "vst_chunk")
  if not ok or not chunk then return nil end
  local s = chunk:match("SceneCoordinatorJSON:(.*)")
  if not s then return nil end
  s = s:gsub("[%z%s]*$", "")
  if not pcall(json.parse, s) then return nil end
  return s
end

-- Write the JSON config into the VST's state chunk.
local function write_scene_config(c, s)
  if not c or not reaper.ValidatePtr2(0, c.track, "MediaTrack*") then return false end
  return reaper.TrackFX_SetNamedConfigParm(c.track, c.fx, "vst_chunk", "SceneCoordinatorJSON:" .. s)
end

-- Poll the relay's command file for set-scene-config (write side).
local function poll_command()
  local f = io.open(CMD_PATH, "r")
  if not f then return end
  local body = f:read("*a")
  f:close()
  if not body or body == "" then return end
  local ok, cmd = pcall(json.parse, body)
  if not ok or not cmd or not cmd.commandId then return end
  if cmd.commandId <= last_command_id then return end
  last_command_id = cmd.commandId
  if cmd.type == "set-scene-config" then
    local payload = cmd.payload or {}
    local s = payload.json
    if s and coordinator then
      write_scene_config(coordinator, s)
    end
  end
end

----------------------------------------------------------------- write (direct; the relay tolerates a brief partial read)
local function write_body(body)
  local f = io.open(FILE_PATH, "w")
  if not f then return end
  f:write(body)
  f:close()
end

------------------------------------------------------------------ main loop
local last_rescan, last_tick, last_write = -9, -9, -9
local last_command_poll = -9
local last_speaking_refresh = -9
local last_body = nil
local scene_config = nil          -- cached JSON (the VST's config, read on rescan)
local speaking = {}               -- id -> 1/0 (media item audible under the playhead)

reaper.ShowConsoleMsg("dearVR monitor: bridge running -> " .. FILE_PATH .. "\n")

local function tick()
  local now = reaper.time_precise()

  if now - last_tick >= TICK_SEC then
    last_tick = now

    if now - last_rescan >= RESCAN_SEC then
      last_rescan = now
      instances = discover()
      coordinator = find_coordinator()
      scene_config = read_scene_config(coordinator)
    end

    -- Apply any pending relay -> VST writes (config changes from the viewer).
    if now - last_command_poll >= HEARTBEAT_SEC then
      last_command_poll = now
      poll_command()
    end

    -- Refresh per-object "speaking" flags from each track's live meter peak
    -- (covers its own media AND anything routed in via sends / folder children).
    local playhead = reaper.GetPlayPosition()
    if now - last_speaking_refresh >= HEARTBEAT_SEC then
      last_speaking_refresh = now
      for _, inst in ipairs(instances) do
        if reaper.ValidatePtr2(0, inst.track, "MediaTrack*") then
          speaking[inst.id] = track_speaking(inst.track)
        else
          speaking[inst.id] = 0
        end
      end
    end

    local ps = reaper.GetPlayState()
    local transport = (ps == 1 or ps == 5) and 1 or 0

    local parts = { '{"version":"0.1.0","transport":' .. transport .. ',"playhead":' .. fmt(playhead) .. ',"objects":[' }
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
        ',"z":' .. fmt(z) .. ',"width":' .. fmt(w) .. ',"alive":' .. alive ..
        ',"speaking":' .. (speaking[inst.id] or 0)
      if inst.path and #inst.path > 0 then
        parts[#parts + 1] = ',"path":['
        for pi, k in ipairs(inst.path) do
          if pi > 1 then parts[#parts + 1] = ',' end
          parts[#parts + 1] = '{"t":' .. k.t .. ',"x":' .. k.x .. ',"y":' .. k.y .. ',"z":' .. k.z .. '}'
        end
        parts[#parts + 1] = ']'
      end
      parts[#parts + 1] = '}'
    end
    parts[#parts + 1] = ']'
    if listener and reaper.ValidatePtr2(0, listener.track, "MediaTrack*") then
      local lx = reaper.TrackFX_GetParamNormalized(listener.track, listener.fx, X_PARAM) or 0.5
      local ly = reaper.TrackFX_GetParamNormalized(listener.track, listener.fx, Y_PARAM) or 0.5
      local lz = reaper.TrackFX_GetParamNormalized(listener.track, listener.fx, Z_PARAM) or 0.5
      parts[#parts + 1] = ',"listener":{"id":"' .. listener.id .. '","label":"' ..
        json_escape(listener.label or "Listener") .. '","x":' .. fmt(lx) .. ',"y":' .. fmt(ly) ..
        ',"z":' .. fmt(lz)
      if listener.path and #listener.path > 0 then
        parts[#parts + 1] = ',"path":['
        for i, k in ipairs(listener.path) do
          if i > 1 then parts[#parts + 1] = ',' end
          parts[#parts + 1] = '{"t":' .. k.t .. ',"x":' .. k.x .. ',"y":' .. k.y .. ',"z":' .. k.z .. '}'
        end
        parts[#parts + 1] = ']'
      end
      if listener.yawPath and #listener.yawPath > 0 then
        parts[#parts + 1] = ',"yawPath":['
        for i, k in ipairs(listener.yawPath) do
          if i > 1 then parts[#parts + 1] = ',' end
          parts[#parts + 1] = '{"t":' .. k.t .. ',"v":' .. k.v .. '}'
        end
        parts[#parts + 1] = ']'
      end
      if listener.pitchPath and #listener.pitchPath > 0 then
        parts[#parts + 1] = ',"pitchPath":['
        for i, k in ipairs(listener.pitchPath) do
          if i > 1 then parts[#parts + 1] = ',' end
          parts[#parts + 1] = '{"t":' .. k.t .. ',"v":' .. k.v .. '}'
        end
        parts[#parts + 1] = ']'
      end
      parts[#parts + 1] = '}'
    end
    if scene_config then
      parts[#parts + 1] = ',"sceneConfig":' .. scene_config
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
