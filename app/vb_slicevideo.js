/* Save slice video, the pure logic: which slices make the frames, how big the frames are, the small 3-D locator drawn
   in each frame, the part's extent along the slice axis, bookmark holds, file names, and the video container. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.VBSliceVideo = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const PRESETS = {
    talk: { box: [1920, 1080], bitrate: 8e6 },
    email: { box: [1280, 720], bitrate: 2.5e6 },
    full: { box: null, bitrate: 12e6 },
  };
  const PLANE = { z: 'XY', y: 'XZ', x: 'YZ' };
  const even = (v) => 2 * Math.floor(Math.round(v) / 2); // video encoders need even sides

  /** The frames to play: slices first, first + step, … (last added if the step skips it), each with its repeat count. */
  function framePlan({ first, last, step = 1, holds = [], holdSeconds = 2, fps = 24, pingPong = false }) {
    const shown = [];
    for (let s = first; s <= last; s += step) shown.push(s);
    if (shown[shown.length - 1] !== last) shown.push(last);
    const held = new Set();
    for (const h of holds) {
      if (h < first || h > last) continue;
      let best = shown[0];
      for (const s of shown) if (Math.abs(s - h) < Math.abs(best - h)) best = s; // strict <, so a tie keeps the lower
      held.add(best);
    }
    const hold = Math.max(1, Math.round(holdSeconds * fps));
    const frames = shown.map((slice) => ({ slice, repeats: held.has(slice) ? hold : 1 }));
    if (pingPong) for (let i = shown.length - 2; i >= 1; i--) frames.push({ slice: shown[i], repeats: 1 });
    const count = frames.reduce((n, f) => n + f.repeats, 0);
    return { frames, count, seconds: count / fps };
  }

  /** How long to sleep so the video keeps its length: the time owed so far (due) minus the time already spent resumed (played), both ms. */
  const nextSleep = (due, played) => Math.max(0, due - played);

  /** The video frame size for a preset, from the full-resolution frame (slice plus footer): never upscaled, even sides. */
  function frameSize({ width, height, preset }) {
    const box = PRESETS[preset].box;
    const scale = box ? Math.min(1, box[0] / width, box[1] / height) : 1;
    return { width: even(width * scale), height: even(height * scale), scale };
  }

  /** Upper estimate of the file size in bytes: the preset's bitrate over the playing time, or over frames / 30 when
      that is longer, since the browser's encoder budgets each frame as if the video ran at 30 fps. */
  const estimateBytes = ({ seconds, frames, preset }) => Math.max(seconds, frames / 30) * PRESETS[preset].bitrate / 8;

  /** The scan's box drawn at an angle, the slice's quad inside it, and x, y, z labels just outside it, in unit
      coordinates (aspect kept; labels may sit just outside 0..1). The first file (z = 0) is at the top, like the XY slider. */
  function locator({ axis, slice, depth, dims }) {
    const n = [dims.nx, dims.ny, dims.nz];
    const P = ([x, y, z]) => [(x - y) * Math.sqrt(3) / 2, (x + y) / 2 + z];
    const corners = [];
    for (let i = 0; i < 8; i++) corners.push([0, 1, 2].map((k) => (i >> k & 1) * n[k]));
    const pts = corners.map(P);
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs), y0 = Math.min(...ys), size = Math.max(Math.max(...xs) - x0, Math.max(...ys) - y0);
    const U = (p) => [(p[0] - x0) / size, (p[1] - y0) / size];
    const edges = [], along = [];
    for (let i = 0; i < 8; i++) for (let k = 0; k < 3; k++) if (!(i >> k & 1)) { const [a, b] = [U(pts[i]), U(pts[i | 1 << k])]; edges.push([a[0], a[1], b[0], b[1]]); along.push(k); }
    const k = 'xyz'.indexOf(axis), at = depth > 1 ? slice / (depth - 1) * n[k] : n[k] / 2;
    const quad = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => {
      const c = [0, 0, 0], free = [0, 1, 2].filter((j) => j !== k);
      c[k] = at; c[free[0]] = u * n[free[0]]; c[free[1]] = v * n[free[1]];
      return U(P(c));
    });
    // Each axis is labeled just outside the middle of its edge farthest from the drawing's center, so no label sits on the box.
    // shortcut: on a box past about 10:1 two labels can crowd each other; separate them if such scans turn up.
    const cu = U(pts.reduce((t, p) => [t[0] + p[0] / 8, t[1] + p[1] / 8], [0, 0]));
    const labels = [0, 1, 2].map((j) => {
      const mids = edges.filter((_, e) => along[e] === j).map(([x1, y1, x2, y2]) => [(x1 + x2) / 2, (y1 + y2) / 2]);
      const m = mids.reduce((b, q) => (Math.hypot(q[0] - cu[0], q[1] - cu[1]) > Math.hypot(b[0] - cu[0], b[1] - cu[1]) ? q : b));
      const d = Math.hypot(m[0] - cu[0], m[1] - cu[1]) || 1;
      return { text: 'xyz'[j], at: [m[0] + 0.12 * (m[0] - cu[0]) / d, m[1] + 0.12 * (m[1] - cu[1]) / d] };
    });
    return { edges, quad, labels };
  }

  /** The first and last loaded slice along axis that the part's mask (binned grid, factor bin) touches, or null if empty. */
  function partExtent({ mask, dims, bin, axis, depth }) {
    const { nx, ny, nz } = dims;
    let lo = Infinity, hi = -Infinity;
    for (let z = 0, i = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++, i++) {
      if (!mask[i]) continue;
      const v = axis === 'z' ? z : axis === 'y' ? y : x;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (lo > hi) return null;
    return { first: lo * bin, last: Math.min(depth - 1, (hi + 1) * bin - 1) };
  }

  /** Bookmarks as hold slices on the loaded grid (toGrid is CT.toGrid), each marked outside if past the depth loaded
      slices; those drawn on this axis's plane come first. */
  function bookmarkHolds({ bookmarks, axis, binFactor, depth, toGrid }) {
    const holds = bookmarks.map((b) => {
      const slice = toGrid({ bin_factor: b.bin_factor, voxels: [b.cursor] }, binFactor).voxels[0][axis];
      return { name: b.name, slice, preferred: b.main === PLANE[axis], outside: slice < 0 || slice >= depth };
    });
    return holds.sort((a, b) => b.preferred - a.preferred); // stable, so each group keeps its order
  }

  /** A PNG name that sorts in playing order: frame number first, zero-padded to the digits of total. */
  const frameName = ({ scan, plane, axis, slice, index, total }) => `${scan}_${String(index).padStart(String(total).length, '0')}_${plane}_${axis}${slice}.png`;

  /** The saved file name: scan, plane, axis and the slice range played. */
  const videoName = ({ scan, plane, axis, first, last, ext }) => `${scan}_${plane}_${axis}${first}-${last}.${ext}`;

  /** The best container the browser can record (isSupported is MediaRecorder.isTypeSupported), or null. */
  function pickVideoType(isSupported) {
    for (const mime of ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm']) {
      if (!isSupported(mime)) continue;
      return mime.startsWith('video/mp4') ? { mime, ext: 'mp4', warn: null } : { mime, ext: 'webm', warn: 'Saved as WebM; PowerPoint on Windows may not play it.' };
    }
    return null;
  }

  return { PRESETS, framePlan, nextSleep, frameSize, estimateBytes, locator, partExtent, bookmarkHolds, frameName, videoName, pickVideoType };
}));
