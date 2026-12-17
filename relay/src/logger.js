'use strict';

// Minimal timestamped logger. Kept dependency-free; could later append to a file.
module.exports = function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
};
