'use strict';
// Save slice video, pure logic: frame plan (steps, holds, back and forth), output size, size estimate, the 3-D locator
// drawing, the part's extent along the slice axis, bookmark holds, frame file names, and the video container choice.
const test = require('node:test');
const assert = require('node:assert/strict');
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
test('estimate: 31 s at talk is 31 MB', () => assert.equal(SV.estimateBytes({ seconds: 31, frames: 744, preset: 'talk' }), 31e6));
// The browser's encoder spends bitrate/30 bits per frame however fast the video plays (a real 1004-frame scan:
// 33.6 MB at both 24 and 60 fps on Talk, 50.3 MB on Full, 10.5 MB on Email), so above 30 fps size follows frames.
test('estimate: above 30 fps the size follows the frame count', () => {
  assert.equal(SV.estimateBytes({ seconds: 1004 / 60, frames: 1004, preset: 'talk' }), (1004 / 30) * 8e6 / 8);
  assert.equal(SV.estimateBytes({ seconds: 1004 / 24, frames: 1004, preset: 'talk' }), (1004 / 24) * 8e6 / 8);
});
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
test('video type: MP4 with the avc1 codec is tried first', () => {
  assert.deepEqual(SV.pickVideoType((t) => t === 'video/mp4;codecs=avc1'), { mime: 'video/mp4;codecs=avc1', ext: 'mp4', warn: null });
});
test('output file name: scan, plane, axis and range, then the extension', () => {
  assert.equal(SV.videoName({ scan: 'demo', plane: 'XY', axis: 'z', first: 12, last: 340, ext: 'mp4' }), 'demo_XY_z12-340.mp4');
});

test('nextSleep carries overshoot forward: sleeps the time still owed, never negative', () => {
  assert.equal(SV.nextSleep(1000 / 60, 0), 1000 / 60);
  assert.ok(Math.abs(SV.nextSleep(2000 / 60, 1000 / 60 + 1.2) - (1000 / 60 - 1.2)) < 1e-9);
  assert.equal(SV.nextSleep(10, 25), 0);
});
