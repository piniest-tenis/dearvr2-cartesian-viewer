-- dearVR Object Monitor — Reaper bridge (Issue #4)
-- Discovers dearVR PRO 2 instances, polls X/Y/Z (params 4/5/6), and streams OSC to the relay.
--
-- Load:  Actions -> Show action list -> New action -> Load ReaScript -> this file -> Run.
-- Stop:  Actions -> Show action list -> "ReaScript: Close all running ReaScripts"
--         (the relay flags the bridge offline ~3 s later via heartbeat timeout).
--
-- Requires LuaSocket (bundled with recent Reaper). If `require("socket")` fails, install
-- LuaSocket for Reaper's Lua and re-run.

local OSC_HOST = "127.0.0.1"
local OSC_PORT = 8000
local X_PARAM, Y_PARAM, Z_PARAM, MODE_PARAM = 4, 5, 6, 0
local TICK_SEC = 0.033          -- ~30 Hz
local RESCAN_SEC = 2.0          -- re-discover instances every 2 s
local HEARTBEAT_SEC = 0.5

------------------------------------------------------------------ OSC encoding
local function osc_pad(s)
  return s .. string.rep("\0", (4 - (#s % 4)) % 4)
end

local function osc_msg(address, args)
  local tags = ","
  local data = ""
  for _, a in ipairs(args) do
    tags = tags .. a.type
    if a.type == "f" then
      data = data .. string.pack(">f", a.value)
    elseif a.type == "i" then
      data = data .. string.pack(">i4", a.value)
    elseif a.type == "s" then
      data = data .. osc_pad(a.value)
    end
  end
  return osc_pad(address) .. osc_pad(tags) .. data
end

------------------------------------------------------------------ socket
local ok_socket, socket = pcall(require, "socket")
if not ok_socket then
  reaper.ShowConsoleMsg("dearVR monitor: LuaSocket not available for Reaper's Lua.\n")
  return
end
local udp = socket.udp()
udp:settimeout(0)                  -- non-blocking
udp:setpeername(OSC_HOST, OSC_PORT)

local function send(packet)
  udp:send(packet)                 -- fire-and-forget UDP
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
        local id = guid:gsub("[{}]", "")   -- strip OSC-reserved braces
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

local function send_objmap(inst)
  send(osc_msg("/objmap/" .. inst.id, { { type = "s", value = inst.label }, { type = "i", value = 0 } }))
end

------------------------------------------------------------------ main loop
local seq = 0
local last_rescan, last_heartbeat, last_tick = -9, -9, -9
local last_transport = -1

send(osc_msg("/bridge/version", { { type = "s", value = "0.1.0" } }))
reaper.ShowConsoleMsg("dearVR monitor: bridge running -> udp://" .. OSC_HOST .. ":" .. OSC_PORT .. "\n")

local function tick()
  local now = reaper.time_precise()

  if now - last_tick >= TICK_SEC then
    last_tick = now

    if now - last_rescan >= RESCAN_SEC then
      last_rescan = now
      instances = discover()
      for _, inst in ipairs(instances) do send_objmap(inst) end
    end

    if now - last_heartbeat >= HEARTBEAT_SEC then
      last_heartbeat = now
      send(osc_msg("/bridge/heartbeat", { { type = "f", value = now } }))
      send(osc_msg("/bridge/objects", { { type = "i", value = #instances } }))
    end

    local ps = reaper.GetPlayState()
    local transport = (ps == 1 or ps == 5) and 1 or 0
    if transport ~= last_transport then
      last_transport = transport
      send(osc_msg("/bridge/transport", { { type = "i", value = transport } }))
    end

    for _, inst in ipairs(instances) do
      local valid = reaper.ValidatePtr2(0, inst.track, "MediaTrack*")
      local alive = valid and 1 or 0
      local x, y, z = 0.5, 0.5, 0.5
      if valid then
        x = reaper.TrackFX_GetParamNormalized(inst.track, inst.fx, X_PARAM) or 0.5
        y = reaper.TrackFX_GetParamNormalized(inst.track, inst.fx, Y_PARAM) or 0.5
        z = reaper.TrackFX_GetParamNormalized(inst.track, inst.fx, Z_PARAM) or 0.5
      end
      seq = seq + 1
      send(osc_msg("/obj/" .. inst.id, {
        { type = "f", value = x },
        { type = "f", value = y },
        { type = "f", value = z },
        { type = "i", value = seq },
        { type = "i", value = alive }
      }))
    end
  end

  reaper.defer(tick)
end

reaper.defer(tick)
