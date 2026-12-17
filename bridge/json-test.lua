-- json-test.lua — verify json.lua (JSON parser for the relay command file).
-- Run in Reaper: Actions -> Show action list -> New action -> Load ReaScript -> this file -> Run.
-- Expected console output: "json.lua: ALL PASS"

local src = debug.getinfo(1, "S").source
local path = src:match("^@(.*)$") or src
-- Strip the filename (everything after the last separator), keeping the
-- directory WITH its trailing \ or /.
local dir = path:gsub("[^/\\]+$", "")
local json = dofile(dir .. "json.lua")

local failures = 0
local function check(name, cond)
  if not cond then
    failures = failures + 1
    reaper.ShowConsoleMsg("FAIL: " .. name .. "\n")
  end
end

-- command-file shape: object + nested array + guid key + numbers
local t = json.parse('{"commandId":2,"type":"bake","payload":{"objects":{"{guid1}":[[0.5,0.5,0.5],[0.6,0.5,0.5]]}}}')
check("commandId", t.commandId == 2)
check("type", t.type == "bake")
check("nested row 1", t.payload.objects["{guid1}"][1][1] == 0.5)
check("nested row 2", t.payload.objects["{guid1}"][2][1] == 0.6)

-- scalars
local a = json.parse('[1, 2.5, -3, "hi", true, null]')
check("int", a[1] == 1)
check("float", a[2] == 2.5)
check("negative", a[3] == -3)
check("string", a[4] == "hi")
check("bool", a[5] == true)
check("null", a[6] == nil)

-- exponent + string escape
local b = json.parse('{"e":1e-7,"s":"a\\"b"}')
check("exponent", b.e > 0 and b.e < 0.00001)
check("string escape", b.s == 'a"b')

if failures == 0 then
  reaper.ShowConsoleMsg("json.lua: ALL PASS\n")
else
  reaper.ShowConsoleMsg("json.lua: " .. failures .. " FAILED\n")
end
