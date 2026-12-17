#!/usr/bin/env bash
# Creates the scene-coordination implementation issues (spec-scene-coordination.md §11).
# Requires gh CLI. Run from repo root. Idempotent for labels + duplicate titles.
set -euo pipefail

repo_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_dir"
GH_BIN="${GH_BIN:-gh}"

"$GH_BIN" label create scene-coordination --color 006b75 2>/dev/null || true
"$GH_BIN" label create vst               --color 8d5bd1 2>/dev/null || true

exists() { "$GH_BIN" issue list --search "\"$1\" in:title" --limit 1 --json number | grep -q 'number' && echo y || echo n; }

create() {
  local title="$1"; local labels="$2"; local body="$3"
  if [ "$(exists "$title")" = "y" ]; then echo "SKIP (exists): $title"; return 0; fi
  "$GH_BIN" issue create --title "$title" --label "$labels" --body "$body"
}

create "Spike: Reaper write APIs + polar-mode Cartesian writes" "scene-coordination,spike" "$(cat <<'EOF'
De-risk the two Reaper/dearVR API assumptions before building (spec §11 step [1]).

- Verify `GetFXEnvelope(track, fx, paramIndex, true)` + `InsertEnvelopePoint` + `Envelope_SortPoints` + `Undo_BeginBlock/EndBlock` behavior (return values, ordering requirements, point shape).
- Spike: write Cartesian X/Y/Z (params 4/5/6) to a polar-mode dearVR instance (Coordinate System param 0 = polar) and confirm whether the plugin honors it, or whether Cartesian must be forced before bake.
- Confirm `InsertEnvelopePoint` cost (inform the D20 decimation/chunking decision).

Record findings in docs/ (reaper-write-spike.md).
EOF
)"

create "Coordinator VST: tracking-essentials params + GUI (APC)" "scene-coordination,vst" "$(cat <<'EOF'
Build the "Scene Coordinator" VST via audio-plugin-coder (JUCE 9). Spec §6, D29-D31.

- Fixed scalar params: tracking on/off (toggle), track mode (none/single/group), anchor (which object), offset X/Y/Z.
- GUI to pick the anchor (by resolved name) and set the offset.
- Params are saved in the .rpp, making tracking config authoritative in the project; the bridge reads them via TrackFX_GetParamNormalized like dearVR.

Follow the APC lifecycle (setup -> dream -> plan -> design -> impl -> test -> ship). No audio processing (a config/control-only plugin).
EOF
)"

create "Scene model (relay): world-space objects, modes, listener path, fingerprints" "scene-coordination,relay" "$(cat <<'EOF'
Implement the persistent world-space scene model (spec §6, D12, D28, D14).

- Per-object world positions as sparse keyframes; object modes (scene-fixed / fluid-preserve / fluid-ride / tracked-anchor).
- Listener path (from the Coordinator VST params + Listener track).
- Store AUTHORED world paths at first capture; never re-derive from baked Reaper automation (prevents re-bake accumulation).
- Envelope fingerprints (hash) captured at bake time; project fingerprint (track-GUID set + hashes) for save-as/restore detection.
- Per-project persistence (JSON next to the project or keyed by it).
EOF
)"

create "Bake engine (relay): compute exact point lists + decimation" "scene-coordination,relay" "$(cat <<'EOF'
Compute the bake point lists (spec §5, D20, D22, D23, D26).

- Inverse transform `dearVR_i(t) = R⁻¹·(world_i − P)` with orthonormal-transpose inverse + epsilon clamps; look-at with degenerate-facing fallback (D26).
- Error-bounded decimation (emit points only where the curve bends beyond tolerance).
- Explicit finite guards (no NaN; `v==v`).
- Output exact point lists (full precision) that the bridge applies verbatim — the relay is the SINGLE transform implementation so preview == commit.
EOF
)"

create "Reverse command channel: atomic command file + command ids" "scene-coordination,relay,bridge" "$(cat <<'EOF'
Add the relay -> bridge command channel (spec §6, D21).

- A second file the relay writes and the bridge polls.
- Atomic writes (tmp + rename) and a monotonic command id; the bridge ignores replayed/out-of-order ids.
- Command types: "bake" (point lists), "set-param" (write to Coordinator VST), "re-import", etc.
EOF
)"

create "Bridge write-back (Lua): apply points, undo-safe, chunked, gated" "scene-coordination,bridge" "$(cat <<'EOF'
Add the destructive write path to the Lua bridge (spec §5, §7, D18-D20, D24).

- Apply relay-computed point lists via GetFXEnvelope + InsertEnvelopePoint + Envelope_SortPoints (ascending time).
- pcall/xpcall with always-Undo_EndBlock on error; check every InsertEnvelopePoint boolean; pre-validate track/FX/param (ValidatePtr2 + TrackFX_GetParamName for X/Y/Z) before writing.
- Chunked yielding (PreventUIRefresh + reaper.defer) so the UI never freezes.
- Gate: refuse commit unless transport is stopped; abort if playback starts mid-bake.
- READ the Coordinator VST params (tracking config) via TrackFX_GetParamNormalized.
EOF
)"

create "Preview UI (viewer): tracking controls + dry-run render" "scene-coordination,viewer" "$(cat <<'EOF'
Add the preview/dry-run UI to the viewer (spec §5, D10).

- Tracking controls: pick anchor/group, keyframed offset, on/off (mirrors the Coordinator VST params).
- Dry-run: show the re-baked scene (world positions + listener path) WITHOUT writing to Reaper.
- Indicate the listener's active span and facing.
EOF
)"

create "Commit UX: in-viewer apply -> relay computes -> bridge writes" "scene-coordination,viewer,bridge" "$(cat <<'EOF'
Wire the commit flow (spec §5, D10, D18).

- In-viewer "apply" -> relay computes exact point lists -> relay writes the command file -> bridge polls, applies via envelopes, single undo step (Undo_BeginBlock/EndBlock + Undo_OnStateChangeEx).
- Progress/status feedback back to the viewer.
EOF
)"

create "Listener track (DearVR marker) + tracking toggle freeze" "scene-coordination,bridge" "$(cat <<'EOF'
Support the dedicated Listener track (spec §4, D15-D16).

- A dearVR instance used purely as a position marker; the bridge reads/writes its X/Y/Z as the listener path.
- When tracking is on, the bridge writes the derived path (character position or group centroid + offset) into the listener track.
- Tracking toggle: tool-side flag; turning it off freezes the listener track at its current path (editable afterward).
EOF
)"

create "Drift detection + robustness (decimation, NaN, mid-bake, teleport)" "scene-coordination,hardening" "$(cat <<'EOF'
Robustness pass (spec §7, §9, D14, D19).

- Drift detection: envelope fingerprint mismatch -> warn + explicit "re-import from Reaper" action.
- Tests: NaN in source path (reject), track/FX deleted mid-bake (abort cleanly), anchor teleport (reject/clamp), stationary anchor + moving offset (active span), tempo-change (document/re-bake).
EOF
)"

echo "Done."
