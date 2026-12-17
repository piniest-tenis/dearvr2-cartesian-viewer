-- json.lua — minimal JSON parser for the relay command file.
-- Returns a module with `parse(str)` -> Lua value.
-- Handles: objects, arrays, strings (with escapes), numbers (int/float/exp), true/false/null.

local M = {}

local function skip_ws(s, i)
  while i <= #s and s:find("^[ \t\r\n]", i) do i = i + 1 end
  return i
end

local function parse_string(s, i)
  i = i + 1 -- skip opening quote
  local out = {}
  while i <= #s do
    local c = s:sub(i, i)
    if c == '"' then
      return table.concat(out), i + 1
    elseif c == '\\' then
      local e = s:sub(i + 1, i + 1)
      if e == 'n' then out[#out + 1] = '\n'
      elseif e == 't' then out[#out + 1] = '\t'
      elseif e == 'r' then out[#out + 1] = '\r'
      elseif e == '"' then out[#out + 1] = '"'
      elseif e == '\\' then out[#out + 1] = '\\'
      elseif e == '/' then out[#out + 1] = '/'
      elseif e == 'u' then
        local hex = s:sub(i + 2, i + 5)
        out[#out + 1] = string.char(tonumber(hex, 16))
        i = i + 4
      else
        out[#out + 1] = e
      end
      i = i + 1
    else
      out[#out + 1] = c
    end
    i = i + 1
  end
  error("json: unterminated string")
end

local function parse_array(s, i)
  i = i + 1 -- skip '['
  local out = {}
  i = skip_ws(s, i)
  if s:sub(i, i) == ']' then return out, i + 1 end
  while true do
    local v
    v, i = parse_value(s, i)
    out[#out + 1] = v
    i = skip_ws(s, i)
    local c = s:sub(i, i)
    if c == ',' then i = i + 1
    elseif c == ']' then return out, i + 1
    else error("json: expected , or ] at " .. i) end
  end
end

local function parse_object(s, i)
  i = i + 1 -- skip '{'
  local out = {}
  i = skip_ws(s, i)
  if s:sub(i, i) == '}' then return out, i + 1 end
  while true do
    i = skip_ws(s, i)
    local key
    key, i = parse_string(s, i)
    i = skip_ws(s, i)
    if s:sub(i, i) ~= ':' then error("json: expected : at " .. i) end
    i = i + 1
    local v
    v, i = parse_value(s, i)
    out[key] = v
    i = skip_ws(s, i)
    local c = s:sub(i, i)
    if c == ',' then i = i + 1
    elseif c == '}' then return out, i + 1
    else error("json: expected , or } at " .. i) end
  end
end

function parse_value(s, i)
  i = skip_ws(s, i)
  local c = s:sub(i, i)
  if c == '"' then return parse_string(s, i)
  elseif c == '{' then return parse_object(s, i)
  elseif c == '[' then return parse_array(s, i)
  elseif c == 't' then
    if s:sub(i, i + 3) == 'true' then return true, i + 4 end
  elseif c == 'f' then
    if s:sub(i, i + 4) == 'false' then return false, i + 5 end
  elseif c == 'n' then
    if s:sub(i, i + 3) == 'null' then return nil, i + 4 end
  else
    local num = s:match("^-?%d+%.?%d*[eE]?[+-]?%d*", i)
    if num then return tonumber(num), i + #num end
  end
  error("json: invalid value at " .. i)
end

function M.parse(s)
  return parse_value(s, 1)
end

return M
