// Finds openings and endings by sound: the same song plays in several episodes, only at another position.
// Pure functions, no browser access. Only coarse loudness values per frequency band are compared.
(function (root) {
  'use strict';
  const BIN = 0.25;             // seconds per step
  const BANDS = 20;
  const SILENT = -85;           // dB; silence would "match" everywhere

  // rows: { step: [dB per band] } -> unit vectors, each relative to the average of the episode
  function normalise(rows) {
    const steps = Object.keys(rows).map(Number);
    if (!steps.length) return { from: 0, rows: [] };
    const from = Math.min(...steps), n = Math.max(...steps) - from + 1, mean = new Float64Array(BANDS);
    const loud = steps.filter((s) => rows[s].reduce((a, b) => a + b, 0) / BANDS > SILENT);
    for (const s of loud) for (let i = 0; i < BANDS; i++) mean[i] += rows[s][i] / loud.length;
    const out = new Array(n).fill(null);
    for (const s of loud) {
      const d = rows[s].map((x, i) => x - mean[i]), mu = d.reduce((a, b) => a + b, 0) / BANDS;
      const e = Float32Array.from(d, (x) => x - mu), len = Math.hypot(...e);
      if (len > 1e-6) out[s - from] = e.map((x) => x / len);
    }
    return { from, rows: out };
  }

  // Longest common stretch of two recordings -> { a: [start, end], b: [start, end], score } in seconds
  function match(A, B, minLen) {
    // The stretch in which the similarity stays above BASE for the longest time (largest sum of the
    // surplus). Short dips inside the song do not end it, unrelated sound around it does.
    const BASE = 0.35, min = Math.round(minLen / BIN), max = Math.round(200 / BIN);
    let best = null;
    for (let shift = -(A.rows.length - min); shift <= B.rows.length - min; shift++) {
      const i0 = Math.max(0, -shift), n = Math.min(A.rows.length, B.rows.length - shift) - i0;
      let sum = 0, start = 0, heard = 0;
      for (let i = 0; i < n; i++) {
        const x = A.rows[i0 + i], y = B.rows[i0 + i + shift];
        // Silent or not measured: says nothing either way
        if (!x || !y) { sum = Math.max(0, sum - 0.03); if (!sum) { start = i + 1; heard = 0; } continue; }
        let s = 0;
        for (let k = 0; k < BANDS; k++) s += x[k] * y[k];
        sum += s - BASE; heard++;
        if (sum <= 0) { sum = 0; heard = 0; start = i + 1; continue; }
        const len = i + 1 - start, score = sum / heard + BASE;
        if (heard >= len * 0.5 && len >= min && len <= max && score >= 0.5 && (!best || sum > best.sum)) best = { a: start, b: i + 1, sum, score, shift, i0 };
      }
    }
    if (!best) return null;
    const s = (A.from + best.i0 + best.a) * BIN, e = (A.from + best.i0 + best.b) * BIN, d = (B.from - A.from + best.shift) * BIN;
    return { a: [s, e], b: [s + d, e + d], score: best.score };
  }

  const SOLO = 0.75;            // a single match has to be this clear, several may be weaker
  const overlap = ([a, b], [c, d]) => Math.max(0, Math.min(b, d) - Math.max(a, c)) / (Math.max(b, d) - Math.min(a, c));
  // With an even number the tighter value: rather skip a second too little than cut into the story
  const middle = (l, up) => { const s = [...l].sort((a, b) => a - b); return s[up ? s.length >> 1 : (s.length - 1) >> 1]; };

  // matches: [{ a, b, score, known }], known = the same section in the other episode if it is already known
  // -> { start, end, votes } or null
  function decide(matches) {
    const found = matches.filter(Boolean).map((m) => {
      const k = m.known && [m.known.start, m.known.end];
      if (!k || overlap(k, m.b) < 0.6) return { t: m.a, score: m.score, exact: false };
      const d = m.a[0] - m.b[0];
      return { t: [Math.max(0, k[0] + d), k[1] + d], score: m.score, exact: true };
    });
    let best = null;
    for (const f of found) {
      const same = found.filter((g) => overlap(f.t, g.t) >= 0.6), len = f.t[1] - f.t[0];
      if (same.length < 2 && f.score < SOLO) continue;
      if (!best || same.length > best.same.length || (same.length === best.same.length && len > best.len)) best = { same, len };
    }
    if (!best) return null;
    // The clearest matches decide about the edges
    const top = Math.max(...best.same.map((f) => f.score)) - 0.1;
    const use = best.same.some((f) => f.exact) ? best.same.filter((f) => f.exact) : best.same.filter((f) => f.score >= top);
    const r = (x) => Math.round(x * 10) / 10;
    return { start: r(middle(use.map((f) => f.t[0]), true)), end: r(middle(use.map((f) => f.t[1]), false)), votes: best.same.length };
  }

  // Which part of an episode to listen to
  const parts = (dur) => ({ intro: [0, Math.min(390, dur * 0.5)], credits: [Math.max(dur - 330, dur * 0.5), dur - 1] });

  root.FCDetect = { BIN, BANDS, normalise, match, decide, parts };
})(globalThis);
