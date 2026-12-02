# Handoff Log — Soundboard PWA

**Updated:** 2026-12-02  
**Repo / Branch:** `Deepinthots/soundboard-pwa` (`main`, latest code commit `9749c22`)  
**Stack:** Static HTML/CSS/JS (GitHub Pages, no build step) + Tone.js + `@tonejs/midi`

## Current State & Implemented Features

### 1. Soundboard Core (`index.html`, `main.js`)
- Search & category filtering (`/` focuses search, `Esc` clears search), Favorites filter, Play Queue toggle, Reverse playback (with cached reversed `AudioBuffer`), Playback Speed & Volume controls, and Numpad quick-slots.
- Drag-and-drop sound chips from the board onto Numpad slots, **Studio** tracks, or **MIDI Upload** (global or per-track rows).

### 2. Studio (Multi-Track FL-Style Piano Roll)
- Split-screen layout (`body.studio-open`): soundboard shifts left with search bar above; Studio stacks per-sound piano rolls vertically on the right.
- **8 scrollable bars (64 1/8-note steps)** with `1/8`-note header subdivisions, sticky piano keys column, and synced horizontal scrolling across tracks.
- **Dual-edge note resize grips** (left & right handles) with `1/8`-note snapping; notes can be stretched up to the full clip length (`STEPS_PER_SONG = 64` or full buffer duration).
- **Transport controls:** Play / Pause / Stop; closing Studio automatically stops playback.
- **Live Keys mode:** Keyboard-mapped 2-octave playable keys with a keybind reference note shown when open.
- **Performance optimizations:**
  - `trimLeadingSilence()` hoists channel data once per buffer.
  - `getMidiSoundBuffer()` caches decoded & trimmed `AudioBuffer`s in `midiBufferCache`.
  - Pre-decoding after drag-and-drop is deferred (`setTimeout(..., 0)`) so UI stays responsive.
  - Zero-latency note click auditioning fast-path when buffer is already cached.
  - Debounced `saveStudioState()` to `localStorage`.

### 3. MIDI Upload Player
- Parses `.mid` / `.midi` files via `@tonejs/midi`.
- **Lookahead scheduler (`playMidiSong` / `stopMidi`):** Streams full-length songs in `0.9s` lookahead windows every `200ms` via `midiSchedulerTimer` (no 2,500-note cutoff).
- **Per-track sound assignment (`renderMidiTrackSounds` / `midiTrackSettings`):**
  - When a MIDI file has multiple non-empty tracks, `#midi-track-sounds` renders a row per track with an include/mute checkbox (drum channel 10 muted by default), a per-track sound `<select>`, and drag-and-drop support for sound chips.
- **Clean monophonic track playback & longer notes:**
  - `MAX_NOTE_DURATION = 1.8` seconds (bounded by clip length and gap to next note on the same track).
  - Simultaneous chord notes within `25ms` per track collapse to the highest melody note.
  - Each track auto-centers its octave around its median MIDI pitch (`0.25×`–`4×` playback rate clamp) and fades out only its own previous note (`prevStopByTrack`).

## Recent Commits
- `9749c22` — feat: allow longer MIDI notes and per-track sound assignments
- `13886cf` — fix: stream full MIDI songs via lookahead scheduler, extract lead melody, and auto-center pitch
- `cc79578` — feat: expand Studio to 8 scrollable bars (64 1/8-note steps) with sticky keys, scroll sync, and full-length note stretching
- `195f90d` — perf: zero-latency note fast-path, 1/8-note measure header, remove Studio dropdown, debounce save
- `7ceb0dc` — perf: hoist channel data in trimLeadingSilence and defer Studio pre-decode after drop
- `eb3e0d6` — fix: prevent accidental note deletion after dragging note resize handles
- `0a1fc17` — feat: upgrade Piano Roll to multi-track FL-style Studio with split-screen, 1/8-note snap, dual-edge grips, and Play/Pause/Stop

## Verification
- Syntax-checked `main.js` with `node --check main.js` (exit 0) after every edit.
- All changes are committed and pushed to `origin/main` (live on GitHub Pages).
