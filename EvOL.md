# EvOL — Mcc Review Notes

Review of the deployed app at `mcc/` (Mic Control Center, **beta68**, site snapshot dated 2026-12-24),
run locally at `http://127.0.0.1:8791` in headless Chrome with a fake microphone
(`--use-fake-ui-for-media-stream --use-fake-device-for-media-stream`), driven via DOM/gesture clicks.
Reviewed 2026-12-30. No files were changed during the review.

## Verified working

- Boots clean: no page errors, no `window.__errs` entries, no TODO/FIXME markers in `mcc/js`,
  `mcc/css` or `mcc/index.html`. All `getElementById` targets exist; CSS/fonts/WASM are local.
- Launch → engine `running` at 48 kHz; 7 chain modules (`input`, `comp`, `filters`, `eq`,
  `deesser`, `sat`, `reverb`), 7 worklets, and the 3 WASM kernels (`deesser`,
  `predictive_compressor`, `sat_curve`) all instantiate.
- Record: 4…1 countdown, live clock, take card with `save WAV`; contour worker renders the
  `dual` contour (12 events, ~160 ms).
- Duck Tape: rolling ambient capture produces a clip (7.2 s) with its play/save card.
- Master calibration wizard: 10 s capture → analysis → "Your starting setup" summary.
- Script library (.txt), script selection, teleprompter preview and drawer.
- Take exports, setup JSON download.

## Defect found — mic launch race (audio silently dead)

On repeat visits (mic permission already granted), roughly 2 in 3 launches (4 of 6 measured)
left the app with **no microphone attached**. Toast shown:

> Mic failed: Failed to construct 'AudioWorkletNode': AudioWorkletNode cannot be created:
> The node name 'predictive-compressor' is not defined in AudioWorkletGlobalScope.

The UI still reported "live · 48 kHz · gate armed", but takes recorded nothing, the level
meter stayed at −180 dBFS and the Duck Tape stayed empty. A reload usually clears it.

**Cause:** `btn-launch` fires two async calls concurrently:
`engine.start({deferMic:true})` and `engine.connectMic()`. When `getUserMedia` resolves
before `_boot()` finishes `addModule()`/`createModules()`, `connectMic()` throws inside
`rebuildChain()` (the worklets are not registered yet). `_boot()` then completes and
overwrites `this.micSrc = null` (it always did `this.micSrc = i`, and `i` is null in
deferred-mic boot). The Start Studio fallback cannot recover because `connectMic()`
returns early while `this.micStream` exists.

**Fix (applied on `fix/mic-launch-race`):**

- `js/engine.js`: store the boot promise in `start()` (`_bootP`) and make `connectMic()`
  `await` it before touching the graph; after boot, reuse an existing `micStream` if the
  source is missing instead of early-returning; `_boot()` no longer clears `micSrc` unless it
  is actually setting one.
- No `main.js` change needed: `connectMic()` now queues behind the boot.

## Defect found — PDF / DOCX / ODT script import is advertised but broken

The Teleprompter drop zone reads **"drop .txt .pdf .docx .odt"** and the file input accepts
those types, but `library.js` requires `pdfjsLib` and `JSZip`, which are **not loaded anywhere**
in the deployment. Observed:

- `doc.pdf` → `could not read "doc.pdf" — pdf.js not loaded`
- `doc.docx` → `could not read "doc.docx" — JSZip not loaded`

Only `.txt`, `.md` and `.xml` work. Either vendor `pdf.js` + `JSZip` and load them, or trim the
accept list and the drop-zone copy. (Left as-is for now — not fixed on the bug branch.)

## Minor leftovers (harmless)

- `Organisms.buildWpm` and `Organisms.buildInputStrip` are defined but never called.
- `js/agent.js` (`?agent` harness) is dormant unless the query param is present.
- The deployed `mcc/` copy is beta68; the workbench branch carries newer beta73 code with the
  same launch race (same `main.js`/`engine.js` pattern there).

## Not tested

- Real microphone audio quality / gain path, speaker feedback cut.
- Real mobile browsers (iOS Safari, Android Chrome).
