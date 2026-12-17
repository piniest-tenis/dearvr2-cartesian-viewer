# Bridge — Reaper (Lua ReaScript)

Discovers dearVR PRO 2 instances across tracks, polls X/Y/Z (parameters 4/5/6, normalized 0–1),
and streams OSC to the relay over UDP.

## Run

1. Start the relay first: `cd relay && npm start`.
2. In Reaper, open a project with at least one dearVR PRO 2 on a track.
3. **Actions → Show action list → New action… → Load ReaScript** → pick
   `bridge/dearvr-monitor-bridge.lua` → **Run**.
4. Open http://127.0.0.1:8001/ to see objects streaming.

## Stop

**Actions → Show action list → ReaScript: Close all running ReaScripts.** The relay flags the
bridge offline ~3 s later (heartbeat timeout).

## What it sends

```
/obj/<trackGUID>      <x> <y> <z> <seq> <alive>   # 30 Hz, normalized 0-1
/objmap/<trackGUID>   <trackName> <mode>          # on (re)discovery, every 2 s
/bridge/heartbeat     <epoch>                     # every 0.5 s
/bridge/objects       <count>
/bridge/transport     <0|1>                       # only on change
/bridge/version       <string>                    # once at startup
```

- `stableId` = the Reaper **track GUID** with OSC-reserved `{}` braces stripped (stable across
  track reordering/renaming).
- `alive=0` is sent when a cached track pointer goes stale; the relay then greys the object.
- Empty/duplicate track names are disambiguated (`[Track 3]`, `Guitar L #2`).

## LuaSocket

Recent Reaper ships LuaSocket, so `require("socket")` normally works. If it fails, the script
prints an error to the console — install a LuaSocket build matching Reaper's Lua (5.3+) into
Reaper's UserPlugins/Lua path.
