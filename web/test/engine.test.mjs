// Run: node --test web/test/
// Same Phase 1 gate as the Python suite: 1 s/d, 0.1 ms, 5 degrees.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../engine.js";

const SR = 48000;

function render(src, seconds) {
  const out = new Float64Array(Math.floor(seconds * SR));
  for (let i = 0; i < out.length; i += 4096) {
    const n = Math.min(4096, out.length - i);
    out.set(src.next(n), i);
  }
  return out;
}

const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: got ${a}, want ${b} +/- ${tol}`);

const CASES = [
  [18000, 0, 0, 250, 50],
  [21600, -12, 0.8, 230, 52],
  [28800, 7.5, 0.6, 270, 52],
  [28800, -25, 1.5, 190, 53],
  [36000, 4, 0.3, 280, 49],
];

for (const [bph, rate, be, amp, la] of CASES) {
  test(`recovers ${bph} A/h ${rate} s/d ${be} ms ${amp} deg`, () => {
    const src = new E.SynthSource(SR, { bph, rate, beatErrorMs: be, amplitude: amp, liftAngle: la, seed: bph });
    const r = E.analyzeSignal(render(src, 30), SR, { liftAngle: la });
    assert.equal(r.bph, bph);
    near(r.rate, rate, 1, "rate");
    near(r.beatErrorMs, be, 0.1, "beat error");
    near(r.amplitude, amp, 5, "amplitude");
  });
}

test("noisy signal stays within the gate", () => {
  const src = new E.SynthSource(SR, { rate: 5, beatErrorMs: 0.4, amplitude: 260, noise: 0.08, seed: 7 });
  const r = E.analyzeSignal(render(src, 40), SR);
  near(r.rate, 5, 1, "rate");
  near(r.beatErrorMs, 0.4, 0.1, "beat error");
  near(r.amplitude, 260, 5, "amplitude");
});

test("uncalibrated card is wrong, quartz calibration fixes it", () => {
  const clockPpm = 80;
  const w = render(new E.SynthSource(SR, { rate: 2, beatErrorMs: 0.2, clockPpm }), 30);
  const raw = E.analyzeSignal(w, SR);
  assert.ok(Math.abs(raw.rate - 2) > 5, `uncalibrated rate ${raw.rate} should be off`);
  const ref = render(new E.SynthSource(SR, { kind: "quartz", clockPpm, referenceOffsetSd: 0.25 }), 640);
  const cal = E.calibrateSignal(ref, SR, "quartz", 0.25);
  assert.ok(cal.valid, `calibration should be valid: ${JSON.stringify(cal)}`);
  near(cal.ppm, -80 / (1 + 80e-6), 0.3, "ppm");
  const fixed = E.analyzeSignal(w, SR, { ppm: cal.ppm });
  near(fixed.rate, 2, 0.2, "calibrated rate");
});

test("short quartz run is not valid", () => {
  const ref = render(new E.SynthSource(SR, { kind: "quartz", clockPpm: 30 }), 80);
  const cal = E.calibrateSignal(ref, SR, "quartz");
  assert.equal(cal.valid, false);
});

test("GPS PPS calibration", () => {
  const clockPpm = -45;
  const pps = render(new E.SynthSource(SR, { kind: "pps", clockPpm, noise: 0.005 }), 90);
  const cal = E.calibrateSignal(pps, SR, "pps");
  assert.ok(cal.valid);
  near(cal.ppm, 45, 0.5, "ppm");
  const w = render(new E.SynthSource(SR, { rate: 12, clockPpm }), 30);
  near(E.analyzeSignal(w, SR, { ppm: cal.ppm }).rate, 12, 0.2, "rate");
});

test("auto-detects common beat rates", () => {
  for (const bph of [18000, 19800, 21600, 25200, 28800, 36000]) {
    const x = render(new E.SynthSource(SR, { bph, beatErrorMs: 0.5 }), 12);
    assert.equal(E.detectBph(x, SR), bph);
  }
});

test("WAV parser round trip (16-bit stereo)", () => {
  const frames = 1000, buf = new ArrayBuffer(44 + frames * 4), v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF"); v.setUint32(4, 36 + frames * 4, true); w(8, "WAVE"); w(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
  v.setUint32(24, 44100, true); v.setUint32(28, 44100 * 4, true); v.setUint16(32, 4, true);
  v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, frames * 4, true);
  for (let i = 0; i < frames; i++) { v.setInt16(44 + i * 4, 16384, true); v.setInt16(46 + i * 4, -16384, true); }
  const p = E.parseWav(buf);
  assert.equal(p.sr, 44100);
  assert.equal(p.channels.length, 2);
  near(p.channels[0][5], 0.5, 1e-9, "ch0");
  near(p.channels[1][5], -0.5, 1e-9, "ch1");
});

function dropSamples(x, everyS, dropS) {
  // Remove dropS of audio every everyS seconds, like a glitching USB card.
  const out = [];
  const every = Math.round(everyS * SR), drop = Math.round(dropS * SR);
  for (let i = 0; i < x.length; i += every + drop) out.push(x.subarray(i, Math.min(x.length, i + every)));
  const y = new Float64Array(out.reduce((a, c) => a + c.length, 0));
  let p = 0;
  for (const c of out) { y.set(c, p); p += c.length; }
  return y;
}

test("audio dropouts do not corrupt the watch reading", () => {
  const x = render(new E.SynthSource(SR, { rate: 7.5, beatErrorMs: 0.6, amplitude: 270, seed: 11 }), 40);
  const glitched = dropSamples(x, 7.3, 0.0213);
  const r = E.analyzeSignal(glitched, SR);
  assert.ok(r.tracker.dropouts >= 3, `dropouts seen: ${r.tracker.dropouts}`);
  near(r.rate, 7.5, 1, "rate");
  near(r.beatErrorMs, 0.6, 0.1, "beat error");
  near(r.amplitude, 270, 5, "amplitude");
});

test("audio dropouts do not corrupt calibration", () => {
  const ref = render(new E.SynthSource(SR, { kind: "pps", clockPpm: 60, noise: 0.005 }), 100);
  const glitched = dropSamples(ref, 19.1, 0.0029);
  const cal = E.calibrateSignal(glitched, SR, "pps");
  assert.ok(cal.segments >= 4, `segments ${cal.segments}`);
  assert.ok(cal.valid, JSON.stringify(cal));
  near(cal.ppm, -60 / (1 + 60e-6), 0.5, "ppm");
});

function clockRun({ cardPpm, seconds, jumpAt = null, dropEvery = null, seed = 3 }) {
  // Simulate the worklet: a block every 2048 frames, stamped with a delayed wall clock.
  let s = seed;
  const rand = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const tr = new E.ClockTracker(SR);
  const fps = SR * (1 + cardPpm * 1e-6);
  let frame = 0, lost = 0;
  for (let t = 0; t < seconds; t += 2048 / fps) {
    frame += 2048;
    if (dropEvery && Math.floor(t / dropEvery) !== Math.floor((t - 2048 / fps) / dropEvery)) lost += 128 * 3;
    const delay = 0.003 + -Math.log(1 - rand()) * 0.006 + (rand() < 0.02 ? 0.08 : 0);
    let wall = t + delay;
    if (jumpAt !== null && t > jumpAt) wall += 0.2; // network time correction
    tr.add(frame - lost, wall * 1000);
  }
  return tr;
}

test("device clock calibration recovers the sound card error", () => {
  const tr = clockRun({ cardPpm: 47, seconds: 1900 });
  const cal = E.evaluateClockCalibration(tr);
  assert.ok(cal.valid, JSON.stringify({ ...cal, chunkPpm: cal.chunkPpm }));
  near(cal.ppm, -47 / (1 + 47e-6), 0.2, "ppm");
});

test("device clock calibration survives a network time jump and dropouts", () => {
  const tr = clockRun({ cardPpm: -30, seconds: 1900, jumpAt: 700, dropEvery: 300 });
  const cal = E.evaluateClockCalibration(tr);
  assert.ok(cal.segments >= 5, `segments ${cal.segments}`);
  assert.ok(cal.valid, JSON.stringify(cal));
  near(cal.ppm, 30 / (1 - 30e-6), 0.2, "ppm");
});

test("device clock calibration is not valid before 30 minutes", () => {
  const cal = E.evaluateClockCalibration(clockRun({ cardPpm: 20, seconds: 600 }));
  assert.equal(cal.valid, false);
});

// Quartz reference pulses as tracker items, with an extra slowly wandering error
// (room temperature): extraPpm(k) for pulse k. Jitter is the tick timing noise.
function quartzPulses(seconds, cardPpm, extraPpm, jitter = 40e-6, seed = 9) {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5);
  const out = [];
  let t = 0;
  for (let k = 0; k < seconds; k++) {
    t += 1 + (cardPpm + extraPpm(k)) * 1e-6;
    out.push({ time: t + rnd() * 2 * jitter, index: k, seg: 0 });
  }
  return out;
}

test("a wandering reference no longer stalls calibration forever", () => {
  // A warm-up drift of 1.5 ppm over the first 40 minutes: the old whole-run check
  // never passed. Judged on the recent stretch, it finishes once the bench settles.
  // Persistent drift plus a soft tick: the whole-run check only got worse with time.
  const drift = (k) => 2 * k / 3600; // 2 ppm per hour, never stops
  let done = null, at = 0;
  for (let sec = 120; sec <= E.maxCalSeconds("quartz") && !done; sec += 10) {
    const ev = E.evaluateCalibration(quartzPulses(sec, 40, drift, 250e-6), SR, "quartz");
    if (ev.valid) { done = ev; at = sec; }
  }
  assert.ok(done, "should finish before the time limit");
  // The result tracks the reference as it is now, not an average of the whole run.
  const now = 40 + drift(at);
  near(done.ppm, -now / (1 + now * 1e-6), 0.6, "ppm");
});

test("a noisy pickup settles under the relaxed limit", () => {
  // Soft quartz tick, 400 us timing noise: too rough for 0.5 ppm in a 15 minute stretch.
  let done = null;
  for (let sec = 120; sec <= E.maxCalSeconds("quartz") && !done; sec += 10) {
    const ev = E.evaluateCalibration(quartzPulses(sec, -25, () => 0, 400e-6), SR, "quartz");
    if (ev.valid) done = ev;
  }
  assert.ok(done, "should finish before the time limit");
  near(done.ppm, 25 / (1 - 25e-6), 0.5, "ppm");
});

test("an unusable reference stops at the time limit instead of running for days", () => {
  // Wildly unstable: 10 ppm swings every few minutes.
  const wild = (k) => 10 * Math.sin(k / 200);
  const max = E.maxCalSeconds("quartz");
  const early = E.evaluateCalibration(quartzPulses(max - 60, 0, wild), SR, "quartz");
  assert.equal(early.valid, false);
  assert.equal(early.timedOut, false);
  const late = E.evaluateCalibration(quartzPulses(max + 5, 0, wild), SR, "quartz");
  assert.equal(late.valid, false);
  assert.equal(late.timedOut, true);
});

test("no pulses at all also times out", () => {
  const ev = E.evaluateCalibration([], SR, "quartz", 0, null, { elapsed: E.maxCalSeconds("quartz") + 1 });
  assert.equal(ev.timedOut, true);
});

test("device clock calibration finishes after an early clock slew", () => {
  // The OS slews its clock by 4 ppm for the first 20 minutes (a network time fix).
  let s = 5;
  const rand = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const tr = new E.ClockTracker(SR);
  const fps = SR * (1 + 35e-6);
  let frame = 0, wall = 0, done = null, lastCheck = 0;
  for (let t = 0; t < E.maxCalSeconds("clock") && !done; t += 2048 / fps) {
    frame += 2048;
    wall += (2048 / fps) * (1 + (t < 1200 ? 4e-6 : 0));
    tr.add(frame, (wall + 0.003 + -Math.log(1 - rand()) * 0.006) * 1000);
    if (t - lastCheck >= 60) {
      lastCheck = t;
      const ev = E.evaluateClockCalibration(tr);
      if (ev.valid) done = ev;
    }
  }
  assert.ok(done, "should finish before the time limit");
  // Some of the slew can still be in the judged stretch: within 1 ppm (0.09 s/d) is fine here.
  near(done.ppm, -35 / (1 + 35e-6), 1, "ppm");
});

test("wobbly quartz tick: leading edge timing, no false dropouts", () => {
  // 1.5 ms of tick wobble and a sub-peak that changes height: what a real
  // quartz watch on a pickup sounds like. The old 1 ms jump rule saw dropouts
  // everywhere and never settled.
  const clockPpm = 37;
  const src = new E.SynthSource(SR, { kind: "quartz", clockPpm, tickJitterMs: 1.5, noise: 0.01, seed: 11 });
  const tr = new E.PulseTracker(SR);
  for (let t = 0; t < 240; t++) tr.push(src.next(SR));
  assert.ok(tr.dropouts <= 1, `false dropouts: ${tr.dropouts}`);
  assert.ok(tr.jitterMs < 5, `measured wobble ${tr.jitterMs} ms`);
  const ev = E.evaluateCalibration(tr.pulses, SR, "quartz", 0, 200);
  assert.equal(ev.segments, 1);
  // Four minutes of a wobbly tick only pins the correction to a couple of ppm,
  // and the run knows it: the answer sits within 3 of its own standard errors.
  near(ev.ppm, -clockPpm / (1 + clockPpm * 1e-6), 3 * ev.sePpm, "ppm after 4 minutes");
  assert.equal(ev.stable, false, "too uncertain to call steady yet");
});

test("wobbly quartz tick settles within the time limit and is accurate", () => {
  // 0.7 ms of gaussian timing noise on the pulses, twice what the bench pickup measured.
  function wobbly(seconds, cardPpm, seed, dropAt = [], jit = 0.0007) {
    let s = seed;
    const g = () => { let u, v, r; do { u = (s = (s * 1103515245 + 12345) % 2147483648) / 1073741824 - 1;
      v = (s = (s * 1103515245 + 12345) % 2147483648) / 1073741824 - 1; r = u * u + v * v; } while (r >= 1 || r === 0);
      return u * Math.sqrt(-2 * Math.log(r) / r); };
    const out = []; let shift = 0;
    for (let k = 0; k < seconds; k++) {
      if (dropAt.includes(k)) shift -= 0.0029; // a hidden 3 ms audio dropout
      out.push({ time: k * (1 + cardPpm * 1e-6) + shift + g() * jit, index: k, seg: 0 });
    }
    return out;
  }
  for (const [cardPpm, seed, drops, jit] of [[37, 5, [], 0.0007], [-52, 6, [], 0.0007], [12, 7, [100, 220], 0.00035]]) {
    let done = null;
    for (let sec = 120; sec <= E.maxCalSeconds("quartz") && !done; sec += 10) {
      const ev = E.evaluateCalibration(wobbly(sec, cardPpm, seed, drops, jit), SR, "quartz");
      if (ev.valid) done = ev;
    }
    assert.ok(done, `card ${cardPpm} ppm should settle before the time limit`);
    // within 1 ppm is under 0.09 s/d
    near(done.ppm, -cardPpm / (1 + cardPpm * 1e-6), 1, `card ${cardPpm} ppm`);
  }
});

test("a good quartz pickup calibrates in about 3 minutes", () => {
  // 0.35 ms of tick wobble, what the bench pickup measured on a real quartz watch.
  const src = new E.SynthSource(SR, { kind: "quartz", clockPpm: -4.6, tickJitterMs: 0.35, noise: 0.01, seed: 21 });
  const tr = new E.PulseTracker(SR);
  let done = null, t = 0;
  for (; t < 400 && !done; t++) {
    tr.push(src.next(SR));
    if (t >= 100 && t % 10 === 0) {
      const ev = E.evaluateCalibration(tr.pulses, SR, "quartz", 0, null, { elapsed: t });
      if (ev.valid) done = ev;
    }
  }
  assert.ok(done, "should finish within about 6 minutes");
  assert.ok(t <= 300, `took ${t} s`);
  near(done.ppm, 4.6 / (1 - 4.6e-6), 1, "ppm");
});

test("a hopeless pickup stops at 5 minutes with a reason", () => {
  // 1.5 ms wobble: too rough to pin the correction down in 5 minutes.
  let s = 3;
  const g = () => { let u, v, r; do { u = (s = (s * 1103515245 + 12345) % 2147483648) / 1073741824 - 1;
    v = (s = (s * 1103515245 + 12345) % 2147483648) / 1073741824 - 1; r = u * u + v * v; } while (r >= 1 || r === 0);
    return u * Math.sqrt(-2 * Math.log(r) / r); };
  const items = [];
  for (let k = 0; k < 330; k++) items.push({ time: k * (1 + 20e-6) + g() * 0.004, index: k, seg: 0 });
  assert.equal(E.maxCalSeconds("quartz"), 300);
  const ev = E.evaluateCalibration(items, SR, "quartz", 0, null, { elapsed: 301 });
  assert.equal(ev.valid, false);
  assert.equal(ev.timedOut, true);
  assert.ok(Number.isFinite(ev.ppm) && Number.isFinite(ev.sePpm), "still reports its best reading");
});

test("calibrations last 90 days", () => assert.equal(E.CAL_MAX_AGE_DAYS, 90));
