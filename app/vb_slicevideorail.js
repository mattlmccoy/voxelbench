/* Save slice video: a dialog that plays through the slices of the main view along one axis and records them to a video
   (and, if asked, a ZIP of the same frames as PNGs). Frames are drawn one at a time with App.sliceCanvas, so a long stack
   never sits in memory; the pure planning (which slices, how long, file names) is in vb_slicevideo.js. */
(function (App) {
  'use strict';
  const { state, $, on } = App;
  const V = window.VBSliceVideo, CT = window.CT, E = window.CTExport;
  const AXIS = { XY: 'z', XZ: 'y', YZ: 'x' }, PLANE = { z: 'XY', y: 'XZ', x: 'YZ' };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let holds = [], modelToken = -1, job = null, previewRun = 0;
  const say = (t) => { $('svNote').textContent = t; };

  const depthOf = (axis) => CT.planeShape(PLANE[axis], state.dims).depth;
  /** The dialog's settings, clamped to the loaded scan, and the frame plan they make. */
  function read() {
    const axis = $('svAxis').value, depth = depthOf(axis), scan = state.folder;
    const int = (id, lo, hi, dflt) => { const v = Math.round(Number($(id).value)); return Number.isFinite(v) && $(id).value !== '' ? Math.min(hi, Math.max(lo, v)) : dflt; };
    const first = int('svFirst', 0, depth - 1, 0), last = int('svLast', first, depth - 1, depth - 1), step = int('svStep', 1, depth, 1), fps = int('svFps', 1, 60, 24);
    const hv = Number($('svHoldSecs').value), holdSeconds = Number.isFinite(hv) && $('svHoldSecs').value !== '' ? Math.min(10, Math.max(0.5, hv)) : 2;
    const s = { axis, plane: PLANE[axis], depth, scan, first, last, fps, holdSeconds, preset: $('svPreset').value, pingPong: $('svPing').checked, locator: $('svLocator').checked, zip: $('svZip').checked };
    s.plan = V.framePlan({ first, last, step, fps, holdSeconds, pingPong: s.pingPong, holds: holds.filter((h) => h.on).map((h) => h.slice) });
    return s;
  }
  const frameCanvas = (s, slice) => App.sliceCanvas(s.plane, slice, { locator: s.locator ? V.locator({ axis: s.axis, slice, depth: s.depth, dims: state.dims }) : null });

  function renderHolds(s) {
    const box = $('svHolds'), focused = [...box.querySelectorAll('input')].indexOf(document.activeElement);
    box.textContent = '';
    $('svHoldHead').hidden = !holds.length;
    const shown = s.plan.frames.map((f) => f.slice);
    holds.forEach((h) => {
      const out = h.slice < s.first || h.slice > s.last, used = out ? h.slice : shown.reduce((b, v) => (Math.abs(v - h.slice) < Math.abs(b - h.slice) ? v : b), shown[0]), label = document.createElement('label'), cb = document.createElement('input');
      cb.type = 'checkbox'; cb.checked = h.on && !h.outside; cb.disabled = h.outside; cb.addEventListener('change', () => { h.on = cb.checked; refresh(); });
      label.className = out ? 'off' : '';
      label.title = h.outside ? 'This bookmark is past the slices loaded, so it is not used' : out ? 'Outside the range, so it is not used' : used !== h.slice ? `Bookmarked at slice ${h.slice}` : '';
      label.append(cb, h.outside ? `${h.name}, slice ${h.slice} (not loaded)` : `${h.name}, slice ${used}`);
      box.append(label);
    });
    if (focused >= 0) box.querySelectorAll('input')[focused]?.focus(); // the list is redrawn, so keep keyboard focus in place
  }
  function refresh() {
    if (!state.dims) return;
    const s = read(), { count, seconds } = s.plan;
    renderHolds(s);
    const mb = V.estimateBytes({ seconds, frames: count, preset: s.preset }) / 1e6;
    $('svLine').textContent = `${seconds.toFixed(1)} s · ${count} video frames · up to about ${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
    $('svGo').disabled = !!job;
    play();
  }
  function syncExtent() {
    const ok = modelToken === state.loadToken;
    $('svExtent').disabled = !ok || !!job;
    $('svExtent').title = ok ? 'Narrow the range to the slices the part touches' : 'Waiting for the part model; it is built when a scan opens';
  }

  // ---------- preview ----------
  /** One pass through the video, then it rests on the last frame; a settings change or a click on it plays it again. */
  async function play() {
    const run = ++previewRun;
    if (!$('sliceVideoDialog').open || job) return;
    const p = $('svPreview'), g = p.getContext('2d'), s = read();
    for (const f of s.plan.frames) {
      if (run !== previewRun) return;
      try {
        const c = frameCanvas(s, f.slice);
        p.width = 320; p.height = Math.round(c.height * 320 / c.width);
        g.drawImage(c, 0, 0, p.width, p.height);
      } catch (e) { say(`Preview stopped: ${e.message}`); return; }
      await sleep(f.repeats * 1000 / s.fps);
    }
  }

  // ---------- record ----------
  /** The frames as one video, drawn while the recorder is paused and shown for repeats / fps (the method the Task 2 gate proved). */
  async function record(s, type, token) {
    const frames = s.plan.frames, n = frames.length, first = frameCanvas(s, frames[0].slice);
    const { width, height } = V.frameSize({ width: first.width, height: first.height, preset: s.preset });
    const c = document.createElement('canvas'); c.width = width; c.height = height;
    const g = c.getContext('2d'), stream = c.captureStream(0), track = stream.getVideoTracks()[0], chunks = [];
    const rec = new MediaRecorder(stream, { mimeType: type.mime, videoBitsPerSecond: V.PRESETS[s.preset].bitrate });
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    let failure = null;
    const stopped = new Promise((r) => { rec.onstop = r; });
    rec.onerror = (e) => { failure = (e.error && e.error.message) || 'the recorder failed'; };
    try {
      rec.start(); rec.pause();
      let due = 0, played = 0; // ms owed vs. spent resumed, so each sleep's overshoot is taken off the next
      for (let i = 0; i < n && alive(token) && !failure; i++) {
        if (document.hidden) { stop('the tab went to the background; keep it in front while it records'); break; }
        say(`Drawing image ${i + 1} of ${n}`);
        g.drawImage(i ? frameCanvas(s, frames[i].slice) : first, 0, 0, width, height);
        due += frames[i].repeats * 1000 / s.fps;
        const t = performance.now();
        rec.resume(); if (track.requestFrame) track.requestFrame(); await sleep(V.nextSleep(due, played)); rec.pause();
        played += performance.now() - t;
      }
    } finally {
      if (rec.state !== 'inactive') { if (rec.state === 'paused') rec.resume(); rec.stop(); await stopped; }
      stream.getTracks().forEach((t) => t.stop());
    }
    if (failure) throw new Error(`The recorder failed (${failure}); the video was not saved.`);
    if (!alive(token)) return null;
    const blob = new Blob(chunks, { type: type.mime.split(';')[0] });
    if (!blob.size) throw new Error('The browser recorded nothing; the video was not saved.');
    return blob;
  }
  /** Ends the save, keeping the first reason given. */
  function stop(why) { if (!job.cancel) { job.cancel = true; job.why = why; } }
  /** True while the save should go on; a changed scan or a Cancel ends it. */
  function alive(token) {
    if (state.loadToken !== token) stop('the scan changed');
    return !job.cancel;
  }
  /** The frames as PNGs, one at a time, for zipFiles; each planned frame once, however long it is held. */
  async function* pngs(s, token) {
    const frames = s.plan.frames, n = frames.length;
    for (let i = 0; i < n && alive(token); i++) {
      say(`ZIP: image ${i + 1} of ${n}`);
      const blob = await new Promise((r) => frameCanvas(s, frames[i].slice).toBlob(r, 'image/png'));
      yield { name: V.frameName({ scan: s.scan, plane: s.plane, axis: s.axis, slice: frames[i].slice, index: i + 1, total: n }), bytes: new Uint8Array(await blob.arrayBuffer()) };
    }
  }
  async function put(name, blob) {
    const how = await window.VBStore.saveBlob(state.downloads, name, blob);
    return how === 'declined' ? 'Save canceled.' : how === 'link' ? `Download started: ${name}.` : `Saved ${name}.`;
  }

  async function save() {
    if (job) return;
    const type = window.MediaRecorder && V.pickVideoType((t) => MediaRecorder.isTypeSupported(t));
    if (!type) { say('This browser cannot record video.'); return; }
    const s = read(), token = state.loadToken, base = { scan: s.scan, plane: s.plane, axis: s.axis, first: s.first, last: s.last };
    job = { cancel: false, why: null, token };
    previewRun++; setBusy(true); $('svHint').hidden = false;
    try {
      const video = await record(s, type, token);
      const notes = [];
      if (video) notes.push(await put(V.videoName({ ...base, ext: type.ext }), video));
      if (video && type.warn) notes.push(type.warn);
      if (video && s.zip && notes[0] !== 'Save canceled.') {
        const zip = await E.zipFiles(pngs(s, token));
        notes.push(alive(token) ? await put(V.videoName({ ...base, ext: 'zip' }), zip) : `ZIP not saved: ${job.why}.`);
      }
      say(video ? notes.join(' ') : `Nothing was saved: ${job.why}.`);
    } catch (e) {
      say(`Could not save: ${e.message}`);
    } finally {
      job = null; setBusy(false); $('svHint').hidden = true;
      if ($('sliceVideoDialog').open) refresh();
    }
  }
  function setBusy(on_) {
    for (const el of $('sliceVideoDialog').querySelectorAll('input, select, #svAddHold, #svGo')) el.disabled = on_;
    syncExtent();
  }
  function cancel() {
    if (job) { stop('you pressed Cancel'); return; }
    $('sliceVideoDialog').close();
  }

  // ---------- dialog ----------
  function open() {
    if (!state.dims || !state.folder) return;
    const dlg = $('sliceVideoDialog');
    $('svAxis').value = AXIS[state.main] || 'z';
    resetRange();
    say('');
    syncExtent();
    dlg.showModal();
    refresh();
  }
  /** The whole axis, and the bookmarks on it as holds (an axis change starts these over). */
  function resetRange() {
    const axis = $('svAxis').value, depth = depthOf(axis);
    $('svFirst').value = 0; $('svLast').value = depth - 1;
    holds = V.bookmarkHolds({ bookmarks: App.sampleNow().bookmarks || [], axis, binFactor: state.binFactor, depth, toGrid: CT.toGrid })
      .map((h) => ({ name: h.name, slice: h.slice, outside: h.outside, on: !h.outside }));
  }
  async function useExtent() {
    const s = read(), token = state.loadToken;
    say('Finding the part…');
    try {
      const r = await App.callWorker('partMask', App.bodyArgs());
      if (token !== state.loadToken || $('svAxis').value !== s.axis) return;
      const e = V.partExtent({ mask: r.mask, dims: r.dims, bin: r.bin, axis: s.axis, depth: s.depth });
      if (!e) { say('No part found.'); return; }
      $('svFirst').value = e.first; $('svLast').value = e.last; say(`Part runs from slice ${e.first} to ${e.last}.`);
      refresh();
    } catch (err) { say(err.message); }
  }

  on('modelChanged', () => { modelToken = state.loadToken; syncExtent(); });
  on('loaded', () => { if ($('sliceVideoDialog').open) $('sliceVideoDialog').close(); });
  on('start', () => {
    const dlg = $('sliceVideoDialog');
    $('saveSliceVideo').addEventListener('click', open);
    $('svGo').addEventListener('click', save);
    $('svCancel').addEventListener('click', cancel);
    $('svExtent').addEventListener('click', useExtent);
    $('svPreview').addEventListener('click', play);
    $('svAddHold').addEventListener('click', () => {
      const s = read(), slice = CT.planeOf(s.plane, state.cursor).slice;
      if (!holds.some((h) => h.slice === slice)) holds.push({ name: 'Current', slice, outside: false, on: true });
      refresh();
    });
    $('svAxis').addEventListener('change', () => { resetRange(); refresh(); });
    dlg.addEventListener('input', (e) => { if (e.target.id !== 'svAxis') refresh(); });
    dlg.addEventListener('close', () => { previewRun++; if (job) stop(state.loadToken !== job.token ? 'the scan changed' : 'the dialog was closed'); });
  });
  App.sliceVideo = { open, cancel };
}(window.CTApp));
