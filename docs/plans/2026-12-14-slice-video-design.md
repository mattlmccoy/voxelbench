# Slice video (2026-12-14)

## Why
A labmate asked for a way to turn a scan into a video that steps through the slices along one direction. Matt: it
will mostly go into a talk or be sent to someone. So the file has to play anywhere a talk or an email goes (MP4,
which PowerPoint, Keynote and mail clients play), and it has to explain itself with nobody there to narrate it:
where the slice is, how big things are, what the colors mean.

## What exists (reuse, do not rewrite)
- `App.slicePng()` (`app/ct_views.js:382-409`) already draws the main slice as shown: gray or turbo
  (`sliceRgba`, `:187`), outlines (`overlayImage`, `:142`), outside of the reconstruction (`drawOutside`, `:260`),
  drawn records (`drawRecords`, `:329`), scale bar (`drawScaleBar`, `:354`), color bar, and a caption line under the
  slice with the scan, plane, axis, slice number, position in mm, grid, view and window. "Save slice (PNG)" calls it
  (`app/ct_rail.js:750`; button in `app/index.html:519`). The planes step along z (XY), y (XZ), x (YZ): `AXIS` in
  `ct_views.js:8`.
- The step-9 turntable recorder (`record()` in `app/vb_figurerail.js:324-340`): a canvas `captureStream(0)` into
  `MediaRecorder`, MP4 (`video/mp4;codecs=avc1`) where the browser records it, else WebM, 8 Mb/s, saved through
  `VBStore.saveBlob` (MP4 or WebM extension from the blob type).
- Bookmarks (`app/vb_bookmarks.js:32`): per sample, `{ name, main, cursor: {x,y,z}, bin_factor, created_at }`.
- `zipFiles(entries)` (`app/ct_export.js:172`): a ZIP of several files from an iterable of `{ name, bytes }`.
- Leveling (re-orient, `app/vb_orient.js`): a part scanned at an angle is resampled into the part's frame, so "a set
  direction" is the part's own x, y or z once leveled. Free oblique cuts are not part of this work.

## Decisions (Matt, poll 12-14)
Hold time is one setting for all holds (default 2 s), not per hold (controller ruling 9, after the final review).

1. **A video dialog**, not a one-click button and not a three-plane film. A "Save slice video…" button next to
   "Save slice (PNG)" opens a small panel:
   ```
   Save slice video
     Direction   (•) z  ( ) y  ( ) x            default: the main pane's axis
     Slices      120 ─── 860   [Use part extent]  default: every slice
     Every       1 slice                          (1, 2, 4… to shorten long stacks)
     Speed       24 fps · 31 s                    length updates as settings change
     Size        (•) Talk 1080p  ( ) Email 720p  ( ) Full
     [x] Back and forth   [x] 3-D locator   [ ] Also save frames (ZIP)
     Hold on     z 412 "cluster" 2 s  ×    [+ Current slice]   (bookmarks on this axis listed first)
     [Preview]  [Save MP4]     ~31 s · ~30 MB
   ```
2. **All four extras:**
   - **3-D locator inset:** a small drawing in the frame of where the current slice sits in the part.
   - **Back-and-forth loop:** forward then backward without repeating the end slices, so a looping slide has no
     jump.
   - **Hold on key slices:** chosen slices stay on screen for a set time (default 2 s); the scan's bookmarks are
     offered, those whose main pane matches the chosen axis first, and the current slice can be added. A bookmark's
     slice is its cursor's coordinate along the chosen axis after `CT.toGrid` puts it on the current grid, exactly
     as restoring a bookmark does (`vb_bookmarks.js:19`, `ct_core.js:147`), so a bookmark saved binned or unbinned
     lands on the right slice and the caption's mm stays true. A hold outside the slice range is listed but grayed.
   - **Frame images (ZIP):** the same frames as numbered PNGs, for people who cut their own video.

## Frames
Each frame is the "Save slice (PNG)" image of that slice, in the current view, window, overlays and records, so
the video looks like the tool. The caption's slice number and mm position change every frame. The 3-D locator sits
at the right end of the footer, which grows to fit it, so it covers none of the slice (same rule as the caption
and color bar).

**Locator (my call):** an isometric wireframe of the scan box (or the part box when known) with the current slice
plane as a filled quad in the accent color, plus the axis letters. It is cheap and needs no classification pass.
The step-9 renders would look better but cost a full figure build; only offer that later if asked.

**Sizes (my call):** Talk fits the frame within 1920 × 1080; Email within 1280 × 720 at a lower bit rate (about
2.5 Mb/s, so a 30 s clip is about 10 MB); Full keeps the loaded resolution. Width and height are rounded down to
even numbers (the encoders need it, as the turntable already does). Text scales with the frame, as `slicePng`
already does with `k`.

## Timing
The frames must play at exactly the chosen speed even when a large slice takes longer than one frame time to draw,
and a long stack must not be held in memory (900 frames at 1080p is about 4 GB as bitmaps). So frames are drawn
and recorded one at a time. The plan has to pick a way to keep video time independent of drawing time (for
example pausing the recorder while a frame draws, or encoding with explicit timestamps) and prove it: a saved
video's duration is within 5 % of frames ÷ fps. The turntable's real-time loop is fine for its 120 small frames
and is not good enough here.

**Order (my call, after the builder check):** spike `MediaRecorder` alone first (pause while a frame draws, or
`requestFrame` on a paced clock) and measure the saved file's duration in Chrome. Only if it misses the 5 % gate,
propose WebCodecs `VideoEncoder` plus a small vendored MIT MP4 muxer to Matt before adding it; with that path the
WebM fallback is dropped and the dialog says the browser cannot make video.

## Units of logic to test first (TDD)
- **Frame plan:** from range, step, holds, back-and-forth and fps, the ordered list of `{ slice, repeats }` and the
  total length. Holds land on the nearest slice actually shown when step > 1. Back-and-forth does not repeat the end
  slices.
- **Frame size:** from the slice shape, footer and preset, the frame width, height and text scale (even numbers,
  within the preset box, Full untouched).
- **Locator geometry:** the projected box edges and slice quad for a given axis, slice and box.
- **Frame file names** in the ZIP: `<scan>_<plane>_<axis><slice>_<frame>.png`, zero-padded so they sort.
All tests use the synthetic scans; no lab data in code, tests or docs.

## Goals / non-goals / anti-goals
- Goal: a talk-ready MP4 of one direction in under a minute of the user's time, with the caption, scale bar and
  locator burned in.
- Non-goals: free oblique cuts (leveling covers the common case), three planes side by side, audio, editing.
- Anti-goals: a video that misstates position or scale (the caption's mm and the bar must match the frame); a
  silent fallback (if the browser cannot record MP4, say "Saved as WebM; PowerPoint on Windows may not play it" and
  still save); freezing the page during a long render (show progress, allow Cancel).

## Constraints
- Static app, no new dependencies unless the timing proof needs one; if it does, name it in the plan first.
- MP4 recording works in current Chrome and Edge (the library's browsers); other browsers fall back to WebM.
- Matt reviews before any push; push only `release:main` after `node tools/check_history.js release`.
- American English; no lab data.

## Left to the builder
- Where "Use part extent" gets the part's bounds: the sample mask lives in the worker, not page state (`ct_app.js`
  keeps only pores and runs). Ask the worker for the mask's bounds on the chosen axis; if there is no model yet,
  disable the button with a tooltip saying why. Do not guess bounds from gray values in the page.
- Preview: plays in the dialog at a small size and the chosen speed, drawn on the fly; it does not have to match the
  saved file's timing exactly.
- Layout and copy details of the dialog within the Lab skin's existing styles.
