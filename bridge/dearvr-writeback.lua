-- dearvr-writeback.lua
-- Applies a "bake" command (relay -> bridge command file) to the tracks' X/Y/Z
-- automation envelopes. DESTRUCTIVE — writes automation.
--
-- Run:  Actions -> Show action list -> New action -> Load ReaScript -> this file -> Run.
--        (Run on a test project first. Reaper undo reverts the whole bake.)
--
-- Safety (spec §7, D18/D19/D24/D32):
--   * gate: transport must be stopped
--   * force Cartesian (Coordinate System param 0 = 0) before writing X/Y/Z
--   * pre-validate track GUID + dearVR FX + X/Y/Z param names
--   * single undo step (Undo_BeginBlock/EndBlock), always closed on error
--   * check every InsertEnvelopePoint return value

-- ---------- paths + json ----------
local function script_dir()
  local src = debug.getinfo(1, "S").source
  local path = src:match("^@(.*)$") or src
  return path:gsub("[^/\\]+$", "")
end
local json = dofile(script_dir() .. "json.lua")

local function temp_dir()
  local ok, t = pcall(os.getenv, "TEMP")
  if ok and t and t ~= "" then return t end
  local ok2, t2 = pcall(os.getenv, "TMP")
  if ok2 and t2 and t2 ~= "" then return t2 end
  return reaper.GetResourcePath()
end

local CMD_PATH = temp_dir() .. "/dearvr-monitor/command.json"

-- ---------- discovery ----------
local function find_track_by_guid(stripped_guid)
  local n = reaper.CountTracks(0)
  for i = 0, n - 1 do
    local tr = reaper.GetTrack(0, i)
    local g = reaper.GetTrackGUID(tr)
    if g and g:gsub("[{}]", "") == stripped_guid then return tr end
  end
  return nil
end

local function find_dearvr_fx(tr)
  local nfx = reaper.TrackFX_GetCount(tr)
  for fx = 0, nfx - 1 do
    local _, name = reaper.TrackFX_GetFXName(tr, fx, "")
    if name and name:lower():find("dearvr") then return fx end
  end
  return nil
end

-- ---------- command ----------
local function read_command()
  local f = io.open(CMD_PATH, "r")
  if not f then return nil end
  local body = f:read("*a")
  f:close()
  if not body or body == "" then return nil end
  local ok, cmd = pcall(json.parse, body)
  if not ok then
    reaper.ShowConsoleMsg("dearVR writeback: command file is not valid JSON\n")
    return nil
  end
  return cmd
end

-- Reset an envelope to a constant `value` over [t0, t1].
local function reset_env_range(env, t0, t1, value)
  if not env then return end
  reaper.DeleteEnvelopePointRange(env, t0, t1)
  reaper.InsertEnvelopePoint(env, t0, value, 0, 0, false, true) -- 0 = linear
  reaper.InsertEnvelopePoint(env, t1, value, 0, 0, false, true) -- 0 = linear
  reaper.Envelope_SortPoints(env)
end

-- Zero the listener back to center (position -> 0.5, pan -> center = yaw 0,
-- width -> center = pitch 0) over the baked span, so the scene plays from origin.
local function reset_listener(info)
  if not info or not info.id then return end
  local tr = find_track_by_guid(info.id)
  if not tr then error("dearVR writeback: listener track not found (" .. tostring(info.id) .. ")") end
  local fx = find_dearvr_fx(tr)
  if not fx then error("dearVR writeback: listener dearVR FX not found") end
  local t0 = tonumber(info.t0) or 0
  local t1 = tonumber(info.t1) or t0
  if t1 <= t0 then return end
  reset_env_range(reaper.GetFXEnvelope(tr, fx, 4, true), t0, t1, 0.5)
  reset_env_range(reaper.GetFXEnvelope(tr, fx, 5, true), t0, t1, 0.5)
  reset_env_range(reaper.GetFXEnvelope(tr, fx, 6, true), t0, t1, 0.5)
  reset_env_range(reaper.GetTrackEnvelopeByName(tr, "Pan") or reaper.GetTrackEnvelope(tr, 0), t0, t1, 0) -- pan -> center (yaw 0)
  reset_env_range(reaper.GetTrackEnvelopeByName(tr, "Width") or reaper.GetTrackEnvelope(tr, 2), t0, t1, 0) -- width -> center (pitch 0)
end

-- ---------- bake ----------
local function apply_bake(cmd)
  local payload = cmd.payload or {}
  local objects = payload.objects or {}
  local n = 0
  for _ in pairs(objects) do n = n + 1 end
  if n == 0 then
    reaper.ShowConsoleMsg("dearVR writeback: bake command has no objects\n")
    return false
  end

  -- Gate: transport stopped
  if reaper.GetPlayState() ~= 0 then
    reaper.ShowConsoleMsg("dearVR writeback: aborting — transport must be stopped\n")
    return false
  end

  -- Bake span: existing automation on the X/Y/Z lanes is cleared within this
  -- range before the baked points are written, so the bake REPLACES the authored
  -- world path instead of interleaving with it (which produced jumps/steps).
  local listener = payload.listener or {}
  local span_t0 = tonumber(listener.t0)
  local span_t1 = tonumber(listener.t1)

  -- Pre-validate every object (track, FX, param names), force Cartesian.
  local plan = {}
  for id, points in pairs(objects) do
    local tr = find_track_by_guid(id)
    if not tr then
      reaper.ShowConsoleMsg("dearVR writeback: track not found for " .. id .. "\n")
      return false
    end
    local fx = find_dearvr_fx(tr)
    if not fx then
      reaper.ShowConsoleMsg("dearVR writeback: dearVR FX not found on " .. id .. "\n")
      return false
    end
    local _, nx = reaper.TrackFX_GetParamName(tr, fx, 4, "")
    local _, ny = reaper.TrackFX_GetParamName(tr, fx, 5, "")
    local _, nz = reaper.TrackFX_GetParamName(tr, fx, 6, "")
    if nx ~= "X" or ny ~= "Y" or nz ~= "Z" then
      reaper.ShowConsoleMsg("dearVR writeback: unexpected param names on " .. id ..
        " (" .. tostring(nx) .. "," .. tostring(ny) .. "," .. tostring(nz) .. ")\n")
      return false
    end
    -- force Cartesian (D32)
    reaper.TrackFX_SetParamNormalized(tr, fx, 0, 0)

    local envX = reaper.GetFXEnvelope(tr, fx, 4, true)
    local envY = reaper.GetFXEnvelope(tr, fx, 5, true)
    local envZ = reaper.GetFXEnvelope(tr, fx, 6, true)
    if not envX or not envY or not envZ then
      reaper.ShowConsoleMsg("dearVR writeback: could not get envelopes for " .. id .. "\n")
      return false
    end
    plan[#plan + 1] = { id = id, envX = envX, envY = envY, envZ = envZ, points = points,
      t0 = span_t0, t1 = span_t1 }
  end

  -- Apply (single undo step; always closed even on error).
  reaper.Undo_BeginBlock()
  reaper.PreventUIRefresh(1)

  local ok = xpcall(function()
    for _, p in ipairs(plan) do
      -- Replace, don't append: clear the lane over the bake span first. Fall back
      -- to the object's own point extent when no listener span was provided.
      local t0, t1 = p.t0, p.t1
      if not t0 or not t1 then
        for _, pt in ipairs(p.points) do
          local t = tonumber(pt.t)
          if t then
            if not t0 or t < t0 then t0 = t end
            if not t1 or t > t1 then t1 = t end
          end
        end
      end
      if t0 and t1 and t1 > t0 then
        reaper.DeleteEnvelopePointRange(p.envX, t0, t1)
        reaper.DeleteEnvelopePointRange(p.envY, t0, t1)
        reaper.DeleteEnvelopePointRange(p.envZ, t0, t1)
      end
      for _, pt in ipairs(p.points) do
        local t = tonumber(pt.t)
        local x, y, z = tonumber(pt.x), tonumber(pt.y), tonumber(pt.z)
        if t and x and y and z then -- nil/JSON-null guard
          local r1 = reaper.InsertEnvelopePoint(p.envX, t, x, 0, 0, false, true) -- 0 = linear
          local r2 = reaper.InsertEnvelopePoint(p.envY, t, y, 0, 0, false, true) -- 0 = linear
          local r3 = reaper.InsertEnvelopePoint(p.envZ, t, z, 0, 0, false, true) -- 0 = linear
          if not r1 or not r2 or not r3 then
            error("InsertEnvelopePoint failed for " .. p.id .. " at t=" .. tostring(t))
          end
        end
      end
      reaper.Envelope_SortPoints(p.envX)
      reaper.Envelope_SortPoints(p.envY)
      reaper.Envelope_SortPoints(p.envZ)
    end
    if payload.listener then reset_listener(payload.listener) end
  end, function(err)
    reaper.ShowConsoleMsg("dearVR writeback: " .. tostring(err) .. "\n")
  end)

  reaper.PreventUIRefresh(-1)
  reaper.Undo_EndBlock("dearVR bake", -1)

  if ok then
    reaper.ShowConsoleMsg("dearVR writeback: baked " .. #plan .. " object(s)\n")
  else
    reaper.ShowConsoleMsg("dearVR writeback: bake FAILED — undo to revert\n")
  end
  return ok
end

-- ---------- main ----------
local cmd = read_command()
if not cmd then
  reaper.ShowConsoleMsg("dearVR writeback: no command at " .. CMD_PATH .. "\n")
  return
end

if cmd.type == "bake" then
  apply_bake(cmd)
elseif cmd.type == "set-param" then
  reaper.ShowConsoleMsg("dearVR writeback: set-param not implemented yet (coming in #18/#19)\n")
elseif cmd.type == "re-import" then
  reaper.ShowConsoleMsg("dearVR writeback: re-import not implemented yet (coming in #21)\n")
else
  reaper.ShowConsoleMsg("dearVR writeback: unknown command " .. tostring(cmd.type) .. "\n")
end
