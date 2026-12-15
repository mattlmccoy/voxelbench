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
test('locator: labels x, y and z sit outside the box outline, apart from each other', () => {
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const hull = (ps) => { // monotone chain, counterclockwise
    const q = [...ps].sort((a, b) => a[0] - b[0] || a[1] - b[1]), lo = [], hi = [];
    for (const p of q) { while (lo.length > 1 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
    for (const p of q.reverse()) { while (hi.length > 1 && cross(hi[hi.length - 2], hi[hi.length - 1], p) <= 0) hi.pop(); hi.push(p); }
    return lo.slice(0, -1).concat(hi.slice(0, -1));
  };
  const segDist = (p, a, b) => { const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / ((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2))); return Math.hypot(p[0] - a[0] - t * (b[0] - a[0]), p[1] - a[1] - t * (b[1] - a[1])); };
  for (const dims of [{ nx: 40, ny: 30, nz: 20 }, { nx: 160, ny: 160, nz: 160 }, { nx: 100, ny: 60, nz: 240 }]) {
    const loc = SV.locator({ axis: 'y', slice: 3, depth: dims.ny, dims });
    assert.deepEqual(loc.labels.map((l) => l.text), ['x', 'y', 'z']);
    const h = hull(loc.edges.flatMap(([x1, y1, x2, y2]) => [[x1, y1], [x2, y2]]));
    for (const { text, at } of loc.labels) {
      const inside = h.every((p, i) => cross(p, h[(i + 1) % h.length], at) >= 0);
      const gap = Math.min(...h.map((p, i) => segDist(at, p, h[(i + 1) % h.length])));
      assert.ok(!inside && gap > 0.05, `${text} label outside the outline for ${JSON.stringify(dims)} (gap ${gap.toFixed(3)})`);
    }
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) assert.ok(Math.hypot(loc.labels[i].at[0] - loc.labels[j].at[0], loc.labels[i].at[1] - loc.labels[j].at[1]) > 0.2);
  }
});
test('part extent: mask voxels on a 2x binned grid map to loaded slices', () => {
  const dims = { nx: 4, ny: 5, nz: 6 }, mask = new Uint8Array(4 * 5 * 6);
  for (const z of [2, 3]) mask[(z * 5 + 1) * 4 + 1] = 1;
  assert.deepEqual(SV.partExtent({ mask, dims, bin: 2, axis: 'z', depth: 12 }), { first: 4, last: 7 });
  assert.equal(SV.partExtent({ mask: new Uint8Array(4 * 5 * 6), dims, bin: 2, axis: 'z', depth: 12 }), null);
});
test('bookmark holds: rescaled with CT.toGrid, matching plane first', () => {
  const bookmarks = [{ name: 'a', main: 'XZ', cursor: { x: 10, y: 20, z: 100 }, bin_factor: 2 }, { name: 'b', main: 'XY', cursor: { x: 10, y: 21, z: 101 }, bin_factor: 1 }];
  assert.deepEqual(SV.bookmarkHolds({ bookmarks, axis: 'z', binFactor: 1, depth: 300, toGrid: CT.toGrid }), [{ name: 'b', slice: 101, preferred: true, outside: false }, { name: 'a', slice: 201, preferred: false, outside: false }]);
  assert.deepEqual(SV.bookmarkHolds({ bookmarks, axis: 'z', binFactor: 2, toGrid: CT.toGrid }).map((h) => h.slice), [50, 100]);
});
test('bookmark holds: a bookmark past the loaded slices is marked outside, not moved', () => {
  const bookmarks = [{ name: 'deep', main: 'XY', cursor: { x: 1, y: 1, z: 180 }, bin_factor: 1 }, { name: 'top', main: 'XY', cursor: { x: 1, y: 1, z: 0 }, bin_factor: 1 }];
  assert.deepEqual(SV.bookmarkHolds({ bookmarks, axis: 'z', binFactor: 1, depth: 150, toGrid: CT.toGrid }).map((h) => [h.slice, h.outside]), [[180, true], [0, false]]);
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
