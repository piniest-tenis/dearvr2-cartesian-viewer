#!/usr/bin/env bash
# Creates the build-order issues for the dearVR Object Monitor.
# Requires: gh CLI installed and authenticated (`gh auth login`).
# Run from the repo root. Idempotent for labels; re-run guards against duplicate titles.
set -euo pipefail

# Override to the Windows gh from WSL (e.g. GH_BIN=gh.exe) or a custom path.
GH_BIN="${GH_BIN:-gh}"

repo_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_dir"

# --- Labels (ignore "already exists") ---
"$GH_BIN" label create v1        --color 0e8a16 2>/dev/null || true
"$GH_BIN" label create spike     --color d73a4a 2>/dev/null || true
"$GH_BIN" label create spec      --color 0075ca 2>/dev/null || true
"$GH_BIN" label create relay     --color fbca04 2>/dev/null || true
"$GH_BIN" label create bridge    --color 1d76db 2>/dev/null || true
"$GH_BIN" label create viewer    --color 5319e7 2>/dev/null || true
"$GH_BIN" label create ops       --color bfdadc 2>/dev/null || true
"$GH_BIN" label create hardening --color 7057ff 2>/dev/null || true
"$GH_BIN" label create later     --color c5def5 2>/dev/null || true
"$GH_BIN" label create deferred  --color e4e669 2>/dev/null || true

# Guard: skip creating an issue whose title already exists.
exists() { "$GH_BIN" issue list --search "\"$1\" in:title" --limit 1 --json number | grep -q 'number' && echo y || echo n; }

create() {
  local title="$1"; shift
  local labels="$1"; shift
  local body="$1"
  if [ "$(exists "$title")" = "y" ]; then
    echo "SKIP (already exists): $title"
    return 0
  fi
  "$GH_BIN" issue create --title "$title" --label "$labels" --body "$body"
}

create "Verify dearVR PRO 2 parameter surface (spike)" "v1,spike" "$(cat <<'EOF'
Gates everything else. Against a real dearVR PRO 2 instance in Reaper, determine and record:

- The exact automatable parameter **names** and **indices** for X, Y, Z (Cartesian mode).
- Whether the plugin exposes **Cartesian XYZ** or only **polar (azimuth/elevation/distance)**.
- **Units** (meters vs normalized 0-1) and **range** of each parameter.
- Coordinate **handedness / up-axis** convention.

If polar-only, the bridge converts polar->Cartesian locally (spec §9, D28).
Record findings in docs/dearvr-param-surface.md.
EOF
)"

create "Transport protocol spec" "v1,spec" "$(cat <<'EOF'
Write the wire contract the bridge, relay, and viewer share (spec §5):

- OSC addressing /obj/<stableId>/{x,y,z,alive}, /bridge/heartbeat, /bridge/transport.
- Units pinned to meters; convention X right / Y up / Z forward / right-handed.
- Per-object monotonic sequence numbers (relay drops out-of-order).
- Full-state snapshot message for WebSocket (re)connect.
- Sanitization contract (reject non-finite, clamp range).

Deliverable: docs/transport-protocol.md.
EOF
)"

create "Node.js relay" "v1,relay" "$(cat <<'EOF'
Local relay (spec §4, §5, §8, §12): OSC/UDP in, WebSocket out, static HTTP serve on 127.0.0.1.

- Parse namespaced OSC; validate/sanitize (NaN/inf, range) per protocol.
- Per-object staleness timers; bridge heartbeat tracking -> source-offline flag.
- Full state snapshot on every WebSocket connect; bounded drop-oldest per-client queue.
- Per-project JSON config store (labels/colors/hidden/axis override) - override-wins, keyed by stable ID, persisted on explicit save.
- Logging: per-object message counts, last-seen, resolution/rejection results.
- package-lock.json committed; minimal deps (osc, ws, audited static middleware).
EOF
)"

create "Reaper Lua bridge" "v1,bridge" "$(cat <<'EOF'
Lua ReaScript (reaper.defer loop) that discovers dearVR instances, polls, and sends OSC (spec §4, §6, §8, §12).

- Discover dearVR instances (debounced re-enumeration; stable identity cache by track GUID; re-validate on mismatch).
- Poll TrackFX_GetParam for X/Y/Z; non-blocking LuaSocket settimeout(0); bounded per-frame work with yields to Reaper.
- Send /obj/<stableId>/... with sequence numbers + alive flag + heartbeat + transport state.
- Empty/duplicate track-name disambiguation (Guitar L #2, [Track 3]).
- LuaSocket: bundle known-good build + setup script + detect-at-startup error.
EOF
)"

create "three.js viewer" "v1,viewer" "$(cat <<'EOF'
Browser viewer (spec §7): scene, markers, labels, presets, trails, readout, legend.

- Grid + origin/listener marker; object labels; object list/legend.
- Preset views (top/front/side/iso - may pitch); manual orbit = yaw/zoom only.
- Motion trails (fading path history); coordinate readout (X/Y/Z + distance to origin).
- Stale/greyed rendering for missing objects; source-offline banner; per-bridge last-update.
- Guard all position assignments with Number.isFinite; pooled marker geometries.
- Auto-reconnect with backoff + overlay; consume full-state snapshot.
EOF
)"

create "Launcher + LuaSocket setup" "v1,ops" "$(cat <<'EOF'
Single-command launcher (spec §12): start relay -> open viewer -> show connection-status panel (bridge seen? last message age? WS clients?). Include LuaSocket install script for Reaper on Windows.
EOF
)"

create "Hardening pass" "v1,hardening" "$(cat <<'EOF'
Close out robustness items (spec §8, §13): heartbeat, snapshot/reconnect, sanitization, logging, sequence ordering, and edge-case tests (kill relay, kill bridge, insert/delete tracks, feed NaN/out-of-range). Benchmark TrackFX_GetParam at 32 instances to set the safe poll rate.
EOF
)"

create "Native always-on-top window (later)" "later" "$(cat <<'EOF'
Wrap the existing three.js viewer in an always-on-top native window (Tauri/Electron) to remove browser background-tab throttling (spec §7, D16). Same code; drop-in upgrade.
EOF
)"

create "Ableton bridge (deferred)" "deferred" "$(cat <<'EOF'
Only pursue if a side-channel materializes (spec §17, D17): Live's LOM exposes only manually-configured params, so auto-discovery is impossible. If pursued, manual mapping only, or investigate dearVR's own OSC output.
EOF
)"

echo "Done."
