# Slice Video Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A "Save slice video…" dialog that records the slices along z, y or x as an MP4 for talks and email, with
the caption, scale bar and a 3-D locator burned in, back-and-forth looping, holds on key slices and an optional ZIP
of the frames.

**Architecture:** Pure logic (frame plan, frame size, locator geometry, part extent, bookmark holds, file names,
video type) in a new UMD module `app/vb_slicevideo.js`, tested with `node --test`. The page side lives in a new App
module `app/vb_slicevideorail.js`: dialog, preview, a streaming render-and-record loop, and the ZIP. Frames reuse the
"Save slice (PNG)" drawing, which `ct_views.js` exposes as a canvas instead of only a PNG.

**Tech Stack:** Static JS (UMD modules, no build step), `node --test`, Canvas 2D, `MediaRecorder` on a
`captureStream(0)` canvas, `zipFiles` from `app/ct_export.js`.

**Spec:** `docs/plans/2026-12-14-slice-video-design.md` (approved by Matt 2026-12-14). Read it first.

## Global Constraints
- No new dependency. A vendored encoder or muxer only after Task 2's gate fails and Matt says yes.
- MP4 where the browser records it (`video/mp4;codecs=avc1`, then `video/mp4`), else WebM with the note
  "Saved as WebM; PowerPoint on Windows may not play it."
- Sizes: Talk fits 1920 × 1080 at 8 Mb/s; Email fits 1280 × 720 at 2.5 Mb/s; Full keeps the loaded resolution at
  12 Mb/s. Never upscale. Width and height even.
- Saved length within 5 % of frames ÷ fps.
- No lab data in code, tests or docs; tests and checks use the synthetic scans (`VBSynthetic`). No image files in the
  repo (`tests/hygiene.test.js`).
- American English. Red-green TDD for every pure function: write the test, watch it fail, then implement.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Nothing is pushed; Matt reviews first.
- Run tests per file on macOS with `perl -e 'alarm shift; exec @ARGV' 300 node --test --test-reporter=tap <file>`
  (there is no `timeout` command).

## Review Focus
1. Step > 1 with a hold on a skipped slice: the hold moves to the nearest shown slice (Task 1 test).
2. A one-slice range, or first == last, with back-and-forth on: one frame, no duplicate (Task 1 test).
3. No model yet, or an empty part mask: "Use part extent" is disabled or says "No part found", never a guessed
   range (Task 1 test for the empty mask; Task 4 browser check for the disabled button).
4. Cancel, or opening another scan, while recording: the recorder stops, no file is saved, and the dialog resets
   (Task 4 browser check).
5. Odd slice sizes and very large slices: even frame sizes and no upscaling (Task 1 test). Thousands of frames
   stream without holding them in memory (Task 4 check on a long synthetic stack).

---

### Task 1: Pure logic, `vb_slicevideo.js`

**Files:**
- Create: `app/vb_slicevideo.js` (UMD like `app/vb_orient.js`: `module.exports` in Node, `root.VBSliceVideo` in the
  page)
- Test: `tests/slicevideo.test.js`

**Interfaces (Produces):**
- `PRESETS = { talk: { box: [1920, 1080], bitrate: 8e6 }, email: { box: [1280, 720], bitrate: 2.5e6 }, full: { box: null, bitrate: 12e6 } }`
- `framePlan({ first, last, step = 1, holds = [], holdSeconds = 2, fps = 24, pingPong = false }) -> { frames: [{ slice, repeats }], count, seconds }`
- `frameSize({ width, height, preset }) -> { width, height, scale }`. Inputs are the full-resolution frame (slice plus
  footer).
- `estimateBytes({ seconds, preset }) -> number`
- `locator({ axis, slice, depth, dims }) -> { edges: [[x1, y1, x2, y2] × 12], quad: [[x, y] × 4] }`, in unit
  coordinates (0 to 1, aspect kept)
- `partExtent({ mask, dims, bin, axis, depth }) -> { first, last } | null`
- `bookmarkHolds({ bookmarks, axis, binFactor, toGrid }) -> [{ name, slice, preferred }]`
- `frameName({ scan, plane, axis, slice, index, total }) -> string`
- `pickVideoType(isSupported) -> { mime, ext, warn } | null`

Rules the tests pin down (the spec leaves them open; these are the plan's calls):
- Shown slices are `first, first + step, …`, and `last` is added if the step skips it.
- A hold snaps to the nearest shown slice, the lower one on a tie. Holds outside `[first, last]` are dropped. A
  held frame gets `repeats = max(1, round(holdSeconds × fps))`.
- Back-and-forth: the forward pass, then the shown slices in reverse without either end. Holds apply on the forward
  pass only.
- `seconds = sum(repeats) / fps`; `count = sum(repeats)`.
- Locator projection: `P(x, y, z) = [(x − y)·√3/2, (x + y)/2 + z]` on the box corners `[0, n]`, then shifted and
  scaled into the unit square by the larger extent, so z = 0 (the first file) is at the top, matching the XY slider.
  The quad sits at fraction `slice / (depth − 1)` along the axis, or 0.5 when `depth` is 1.
- Frame names put the frame first so the files sort in playing order:
  `<scan>_<frame zero-padded to the digits of total>_<plane>_<axis><slice>.png`.
  The spec's order would sort by slice, which breaks the back-and-forth order.

- [ ] **Step 1: Write the failing tests in `tests/slicevideo.test.js`**
```js
const SV = require('../app/vb_slicevideo.js');
const CT = require('../app/ct_core.js');
test('frame plan: every slice, no holds', () => {
  assert.deepEqual(SV.framePlan({ first: 3, last: 6, fps: 24 }), { frames: [3, 4, 5, 6].map((slice) => ({ slice, repeats: 1 })), count: 4, seconds: 4 / 24 });
});
test('frame plan: step keeps the last slice', () => {
  assert.deepEqual(SV.framePlan({ first: 0, last: 10, step: 4 }).frames.map((f) => f.slice), [0, 4, 8, 10]);
});
test('frame plan: hold snaps to the nearest shown slice, lower on a tie, outside dropped', () => {
  const p = SV.framePlan({ first: 0, last: 8, step: 4, holds: [2, 7, 20], holdSeconds: 2, fps: 24 });
  assert.deepEqual(p.frames, [{ slice: 0, repeats: 48 }, { slice: 4, repeats: 1 }, { slice: 8, repeats: 48 }]);
  assert.equal(p.count, 97);
});
test('frame plan: back and forth skips both ends; holds only going forward', () => {
  const p = SV.framePlan({ first: 1, last: 4, holds: [2], holdSeconds: 1, fps: 10, pingPong: true });
  assert.deepEqual(p.frames, [{ slice: 1, repeats: 1 }, { slice: 2, repeats: 10 }, { slice: 3, repeats: 1 }, { slice: 4, repeats: 1 }, { slice: 3, repeats: 1 }, { slice: 2, repeats: 1 }]);
});
test('frame plan: one slice with back and forth is one frame', () => {
  assert.deepEqual(SV.framePlan({ first: 5, last: 5, pingPong: true }).frames, [{ slice: 5, repeats: 1 }]);
});
test('frame size: talk shrinks a 2000 x 2128 frame to 1080 tall, even', () => {
  assert.deepEqual(SV.frameSize({ width: 2000, height: 2128, preset: 'talk' }), { width: 1014, height: 1080, scale: 1080 / 2128 });
});
test('frame size: never upscales; full only rounds to even', () => {
  assert.deepEqual(SV.frameSize({ width: 1000, height: 1064, preset: 'talk' }), { width: 1000, height: 1064, scale: 1 });
  assert.deepEqual(SV.frameSize({ width: 999, height: 701, preset: 'full' }), { width: 998, height: 700, scale: 1 });
  assert.deepEqual(SV.frameSize({ width: 2000, height: 2128, preset: 'email' }).height, 720);
});
test('estimate: 31 s at talk is 31 MB', () => assert.equal(SV.estimateBytes({ seconds: 31, preset: 'talk' }), 31e6));
test('locator: 12 edges in the unit square; quad on the first and last faces', () => {
  const dims = { nx: 40, ny: 30, nz: 20 };
  const a = SV.locator({ axis: 'z', slice: 0, depth: 20, dims }), b = SV.locator({ axis: 'z', slice: 19, depth: 20, dims });
  assert.equal(a.edges.length, 12);
  for (const [x1, y1, x2, y2] of a.edges) for (const v of [x1, y1, x2, y2]) assert.ok(v >= -1e-9 && v <= 1 + 1e-9);
  const cy = (q) => q.reduce((s, p) => s + p[1], 0) / 4;
  assert.ok(cy(a.quad) < cy(b.quad)); // z = 0 (first file) sits above z = 19
  // The faces are nz = 20 apart; the larger extent is the width, (40 + 30)·√3/2 ≈ 60.6 (the height is 55).
  assert.ok(Math.abs(cy(b.quad) - cy(a.quad) - 20 / (35 * Math.sqrt(3))) < 1e-9);
});
test('part extent: mask voxels on a 2x binned grid map to loaded slices', () => {
  const dims = { nx: 4, ny: 5, nz: 6 }, mask = new Uint8Array(4 * 5 * 6);
  for (const z of [2, 3]) mask[(z * 5 + 1) * 4 + 1] = 1;
  assert.deepEqual(SV.partExtent({ mask, dims, bin: 2, axis: 'z', depth: 12 }), { first: 4, last: 7 });
  assert.equal(SV.partExtent({ mask: new Uint8Array(4 * 5 * 6), dims, bin: 2, axis: 'z', depth: 12 }), null);
});
test('bookmark holds: rescaled with CT.toGrid, matching plane first', () => {
  const bookmarks = [{ name: 'a', main: 'XZ', cursor: { x: 10, y: 20, z: 100 }, bin_factor: 2 }, { name: 'b', main: 'XY', cursor: { x: 10, y: 21, z: 101 }, bin_factor: 1 }];
  assert.deepEqual(SV.bookmarkHolds({ bookmarks, axis: 'z', binFactor: 1, toGrid: CT.toGrid }), [{ name: 'b', slice: 101, preferred: true }, { name: 'a', slice: 201, preferred: false }]);
  assert.deepEqual(SV.bookmarkHolds({ bookmarks, axis: 'z', binFactor: 2, toGrid: CT.toGrid }).map((h) => h.slice), [50, 100]);
});
test('frame names sort in playing order', () => {
  assert.equal(SV.frameName({ scan: 'demo', plane: 'XY', axis: 'z', slice: 412, index: 7, total: 1200 }), 'demo_0007_XY_z412.png');
});
test('video type: MP4 first, WebM with a warning, none is null', () => {
  assert.deepEqual(SV.pickVideoType((t) => t === 'video/mp4'), { mime: 'video/mp4', ext: 'mp4', warn: null });
  assert.deepEqual(SV.pickVideoType((t) => t.startsWith('video/webm')), { mime: 'video/webm;codecs=vp9', ext: 'webm', warn: 'Saved as WebM; PowerPoint on Windows may not play it.' });
  assert.equal(SV.pickVideoType(() => false), null);
});
```
The plane for an axis is `{ z: 'XY', y: 'XZ', x: 'YZ' }` (`AXIS` in `ct_views.js:8`, inverted). A bookmark is
`preferred` when its `main` is that plane.

- [ ] **Step 2: Run the tests and see them fail.** Expected: `Cannot find module '../app/vb_slicevideo.js'`. Then
  stub the exports, and every test fails on its assertion.
- [ ] **Step 3: Implement the functions above in `app/vb_slicevideo.js`.**
- [ ] **Step 4: Run the tests and see them pass.** Expected: `# fail 0`. Run `tests/hygiene.test.js` too.
- [ ] **Step 5: Commit** `feat(slicevideo): frame plan, sizes, locator, part extent, holds, names`

### Task 2: Timing spike (a gate, not shipped code)

**Files:** a throwaway page in the session scratchpad, never in the repo.

- [ ] **Step 1:** In Chrome, record 240 frames of a 1014 × 1080 canvas at 24 fps through `MediaRecorder`
  (`pickVideoType`'s MIME, 8 Mb/s). Draw each frame with an artificial 100 ms delay, so drawing is slower than one
  frame time. Try pause/resume around each draw first; if that fails, try `requestFrame()` with a paced clock.
- [ ] **Step 2:** Load the blob into a `<video>`, read `duration` (after seeking to the end if it reads `Infinity`)
  and compare it with 240 / 24 = 10 s.
- [ ] **Step 3 (gate):** Within 5 % (9.5 to 10.5 s): note the method that passed in the ledger, use it in Task 4, and
  delete the spike. Outside 5 % with both methods: **stop and report to Matt** with the numbers. The muxer path
  needs his yes.

### Task 3: Frame drawing from `ct_views.js`

**Files:**
- Modify: `app/ct_views.js:382-409` (`slicePng`)

**Interfaces:**
- Produces: `App.sliceCanvas(plane, slice, { locator = null } = {}) -> HTMLCanvasElement`. It draws the image
  `slicePng` draws today, for any plane and slice. With `locator` (a `locator()` result), the footer grows to fit a
  wireframe at its right end: box edges in the muted text color, the quad filled in the accent at 40 % alpha, and the
  axis letter. `slicePng()` becomes `sliceCanvas(state.main, currentSlice(state.main))` plus `toBlob`; its file name
  and output are unchanged.

- [ ] **Step 1 (not unit-testable, so a concrete gate instead):** before the change, open the synthetic "With a doped
  core" demo in the local build, press "Save slice (PNG)", and record the PNG's SHA-256.
- [ ] **Step 2:** Refactor, and add the `locator` option.
- [ ] **Step 3:** Save the same slice again. The SHA-256 must match Step 1. Then draw `sliceCanvas('XZ', 40, { locator })`
  in the console and read the image: the slice is uncovered and the locator sits in the footer.
- [ ] **Step 4:** Run the full suite. Commit `refactor(views): sliceCanvas for any plane, optional locator in the footer`.

### Task 4: Dialog, preview, recording, ZIP

**Files:**
- Create: `app/vb_slicevideorail.js` (App module like `app/vb_figurerail.js`)
- Modify: `app/index.html` (a "Save slice video…" button beside `#saveSlice` at line 519; a `<dialog>` in the
  `libdialog` pattern at line 74; script tags for `vb_slicevideo.js` and `vb_slicevideorail.js` after `ct_views.js`)
- Modify: `app/vb_styles.css` (dialog layout from existing tokens only)

**Interfaces:**
- Consumes: Task 1 exports; `App.sliceCanvas`; `App.callWorker('partMask', App.bodyArgs())` → `{ mask, dims, bin }`
  (as `vb_orientrail.js:37` uses it); `App.sampleNow().bookmarks`; `CT.toGrid`; `window.VBStore.saveBlob`;
  `VBExport.zipFiles` (`ct_export.js:172`).
- Produces: `App.sliceVideo = { open(), cancel() }`.

What the dialog does (spec "Decisions", item 1):
- **Defaults:** direction is the main pane's axis, range is every slice, step 1, 24 fps, Talk, back-and-forth on,
  locator on, ZIP off.
- **Live line:** length and size update on every change, from `framePlan` and `estimateBytes`.
- **"Use part extent":** calls `partMask`, then `partExtent`. Disabled with the title "Segment pores first to find
  the part" until a model exists. Writes "No part found" when the result is null.
- **Holds:** a list from `bookmarkHolds`, plus "+ Current slice". A hold outside the range shows grayed.
- **Preview:** plays in a small canvas, drawn on the fly at the chosen speed.
- **Save:** draws one frame at a time into the recorder canvas at the `frameSize` size and records it the way Task 2
  proved. A held frame is drawn once and shown for `repeats` frame times. Progress reads "Frame k of n".
  Cancel stops the recorder and saves nothing. The file is `<scan>_<plane>_<axis><first>-<last>.<ext>`, saved
  through `saveBlob` with the same "Saved …" / "Download started" / "Save canceled" notes as
  `vb_figurerail.js:320`.
- **ZIP:** when chosen, the same frames go in as PNGs (each frame once, not once per repeat) through `zipFiles`
  with an async generator, so frames are never all in memory.
- **Scan change:** if the scan's load token changes mid-record, cancel.

- [ ] **Step 1:** Build the dialog and wiring.
- [ ] **Step 2 (browser gates, run on the local build):**
  - a. On the "With a doped core" demo, save a Talk MP4 along z. It plays in Chrome, and its duration is within
    5 % of the live line's length.
  - b. Set step 4 with a hold, and turn back-and-forth on. The frame sequence in the ZIP matches `framePlan`.
  - c. Cancel at about 50 %: no file is saved, and the dialog resets.
  - d. Before segmenting, "Use part extent" is disabled with its title. After segmenting, it narrows the range.
  - e. A 1000-slice synthetic stack records without the tab's memory growing past about 1 GB (Chrome task
    manager).
  - f. No console errors. Checked at 1440 × 900 and at phone width.
- [ ] **Step 3:** Run the full suite and `node tools/check_history.js feat/slice-video`. Commit
  `feat(slicevideo): Save slice video dialog with locator, holds, back and forth and frame ZIP`.
- [ ] **Step 4:** Send Matt a saved MP4 and a screenshot of the dialog for review before any push.
