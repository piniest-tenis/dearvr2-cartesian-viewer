'use strict';

// Returns null when the value is non-finite (caller should reject), else the clamped number.
function sanitize(v, lo, hi) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  return Math.min(hi, Math.max(lo, v));
}

function sanitizeInt(v, def) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : (def === undefined ? 0 : def);
}

const HUES = [0, 30, 60, 120, 180, 210, 270, 300, 150, 330];
function autoColor(i) {
  return `hsl(${HUES[i % HUES.length]}, 70%, 55%)`;
}

module.exports = { sanitize, sanitizeInt, autoColor };
