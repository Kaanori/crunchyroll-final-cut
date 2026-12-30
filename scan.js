// Listens to episodes without skip times, fast and silent, and compares them with detect.js.
// Started by the button in series.html, runs in a tab on the anime's page. The sound is only measured,
// never stored; the picture is not used.
(async () => {
  'use strict';
  if (window !== window.top) return;
  const api = globalThis.browser ?? globalThis.chrome;
  const D = globalThis.FCDetect;
  const get = async (k) => (await api.storage.local.get(k))[k];
  const job = await get('job').catch(() => null);
  if (!job || Date.now() - job.at > 180000 || !location.pathname.includes('/series/' + job.series)) return;

  const T = (key, arg) => api.i18n.getMessage(key, arg === undefined ? undefined : [].concat(arg).map(String)) || key;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const log = (...a) => console.debug('[Final Cut]', ...a);
  const SPEED = 8;

  const host = document.createElement('div');
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>
    .bg{position:fixed;inset:0;background:rgba(8,9,11,.86);display:grid;place-items:center;font:15px/1.5 system-ui,sans-serif;color:#f2f3f5}
    .card{width:460px;max-width:calc(100vw - 32px);background:#16181d;border-radius:12px;padding:24px;box-shadow:0 12px 40px rgba(0,0,0,.5)}
    h2{margin:0 0 6px;font-size:19px}p{margin:0 0 16px;color:#b4b8c0}
    progress{width:100%;height:8px;accent-color:#ff9a4d;margin-bottom:12px}
    button{background:#2d3138;color:#fff;border:0;border-radius:7px;padding:10px 16px;font:inherit;cursor:pointer;margin-right:8px}
    .main{background:#ff9a4d;color:#1a1005;font-weight:600}
    button:focus-visible{outline:2px solid #ffb074;outline-offset:2px}[hidden]{display:none}
    iframe{position:fixed;right:0;bottom:0;width:480px;height:270px;opacity:0;pointer-events:none;border:0}
  </style><div class="bg"><div class="card" role="dialog" aria-live="polite"><h2></h2><p></p><progress hidden max="1" value="0"></progress><div><button class="main" id="go"></button><button id="no"></button></div></div></div>`;
  const $ = (s) => root.querySelector(s), text = (t) => { $('p').textContent = t; };
  while (!document.body) await sleep(50);
  const attach = () => { if (!host.isConnected) document.documentElement.append(host); };
  attach();
  const keep = setInterval(attach, 500);           // the page may rebuild itself while loading
  let cancelled = false;
  const close = () => { cancelled = true; clearInterval(keep); host.remove(); };
  $('h2').textContent = T('detectTitle', job.title);
  text(T('detectIntro', [job.items.length, Math.max(1, Math.round(job.items.length * (job.items.some((i) => i.intro && i.credits) ? 1.8 : 1.1)))]));
  $('#go').textContent = T('detectStart'); $('#no').textContent = T('cancel');
  $('#no').onclick = () => { api.storage.local.remove('job'); close(); };

  async function until(ok, ms, why) {
    const end = Date.now() + ms;
    for (let x; !cancelled; await sleep(100)) { try { x = ok(); } catch { x = null; } if (x) return x; if (Date.now() > end) throw new Error(why); }
    throw new Error('cancelled');
  }

  // Plays the wanted parts of an episode in a hidden player and measures the frequency bands
  async function listen(item, onProgress) {
    const f = document.createElement('iframe');
    f.name = 'finalcut-scan';                       // page.js: lowest quality, no watch progress
    f.allow = 'autoplay; encrypted-media';
    f.src = '/watch/' + item.id;
    root.append(f);
    let ctx = null;
    try {
      const v = await until(() => {
        const w = f.contentWindow;
        if (!w.location.pathname.includes('/watch/' + item.id)) return null;
        const x = w.document.querySelector('#player-container video, .bitmovinplayer-container video, video');
        if (x && !x.dataset.fcQuiet) { x.dataset.fcQuiet = '1'; x.muted = true; }   // nothing is heard before the sound is rerouted
        if (x && x.paused) x.play().catch(() => {});
        return x && x.duration >= 120 && x.readyState >= 2 ? x : null;
      }, 60000, 'no video');
      const Ctx = f.contentWindow.AudioContext;
      ctx = new Ctx();
      ctx.resume();
      await until(() => ctx.state === 'running', 5000, 'sound blocked');
      const an = ctx.createAnalyser(), tap = ctx.createScriptProcessor(1024, 1, 1);
      an.fftSize = 2048; an.smoothingTimeConstant = 0;
      ctx.createMediaElementSource(v).connect(an); an.connect(tap); tap.connect(ctx.destination);   // the tap outputs silence
      v.muted = false;
      if (v.volume < 0.05) v.volume = 0.5;
      const N = an.frequencyBinCount, bins = new Float32Array(N);
      const edge = Array.from({ length: D.BANDS + 1 }, (_, i) => Math.round(8 * Math.pow(N * 0.9 / 8, i / D.BANDS)));
      let rec = null, last = -1;
      tap.onaudioprocess = () => {
        const t = v.currentTime;
        if (!rec || v.seeking || v.paused || v.readyState < 3 || t === last || t < range[0] || t > range[1]) return;
        last = t;
        an.getFloatFrequencyData(bins);
        const s = Math.floor(t / D.BIN), r = rec[s] || (rec[s] = { n: 0, x: new Array(D.BANDS).fill(0) });
        r.n++;
        for (let i = 0; i < D.BANDS; i++) {
          let sum = 0, n = 0;
          for (let k = edge[i]; k < Math.max(edge[i] + 1, edge[i + 1]); k++) { sum += Math.max(-100, bins[k]); n++; }
          r.x[i] += sum / n;
        }
      };
      const parts = D.parts(v.duration), want = ['intro', 'credits'].filter((k) => item[k]), out = {};
      // Through Crunchyroll's own player (page.js): moving the video itself can block it for over a minute
      const seek = async (t) => {
        f.contentDocument.dispatchEvent(new CustomEvent('finalcut-seek', { detail: String(t) }));
        for (let i = 0; i < 30 && Math.abs(v.currentTime - t) > 20; i++) await sleep(100);
        if (Math.abs(v.currentTime - t) > 20) v.currentTime = t;
      };
      let range = [0, 0];
      const play = async (from, to, into, tell) => {
        range = [from - 2, to + 2];
        rec = null; v.playbackRate = 1; await seek(from);
        await until(() => { if (v.paused) v.play().catch(() => {}); return !v.seeking && v.readyState >= 3 && Math.abs(v.currentTime - from) <= 20; }, 45000, 'seek');
        rec = into;
        let pos = v.currentTime, moved = Date.now(), kicked = false;
        while (v.currentTime < to && !v.ended) {
          if (cancelled) throw new Error('cancelled');
          if (v.preservesPitch) v.preservesPitch = false;
          if (v.playbackRate !== SPEED) v.playbackRate = SPEED;
          if (v.muted) v.muted = false;
          if (v.paused) v.play().catch(() => {});
          if (v.currentTime > pos + 0.2) { pos = v.currentTime; moved = Date.now(); kicked = false; }
          if (Date.now() - moved > 6000 && !kicked) { kicked = true; await seek(pos + 0.5); }
          if (Date.now() - moved > 30000) throw new Error('stalled');
          tell?.(v.currentTime);
          await sleep(100);
        }
        rec = null;
      };
      for (const [i, k] of want.entries()) {
        const [from, to] = parts[k], mine = {};
        await play(from, to, mine, (t) => onProgress((i + Math.max(0, t - from) / (to - from)) / want.length));
        // Hiccups leave holes: listen to those again
        for (let round = 0; round < 2; round++) {
          const holes = [];
          for (let s = Math.ceil(from / D.BIN), a = s; s <= to / D.BIN; s++) if (mine[s]) { if (s - a >= 6) holes.push([a, s]); a = s + 1; }
          holes.sort((x, y) => y[1] - y[0] - (x[1] - x[0]));
          for (const [a, b] of holes.slice(0, 8)) await play(Math.max(0, a * D.BIN - 1), b * D.BIN, mine);
        }
        const n = D.normalise(Object.fromEntries(Object.entries(mine).map(([s, r]) => [s, r.x.map((x) => x / r.n)])));
        if (n.rows.filter(Boolean).length * D.BIN < (to - from) * 0.3) throw new Error('no sound');
        out[k] = n;
      }
      v.pause();
      return out;
    } finally { try { await ctx?.close(); } catch { /* already closed */ } f.remove(); }
  }

  const heard = new Map(), pairs = new Map(), result = {};
  async function compare() {
    for (const kind of ['intro', 'credits']) for (const id of job.targets[kind]) {
      if (!heard.get(id)?.[kind]) continue;
      const at = job.items.findIndex((i) => i.id === id);
      const others = job.items.map((i, n) => ({ i, d: Math.abs(n - at) })).filter(({ i }) => i.id !== id && heard.get(i.id)?.[kind]).sort((a, b) => a.d - b.d).slice(0, 8);
      const list = [];
      for (const { i } of others) {
        const key = [kind, id, i.id].join();
        if (!pairs.has(key)) { pairs.set(key, D.match(heard.get(id)[kind], heard.get(i.id)[kind], kind === 'intro' ? 30 : 25)); await sleep(0); }
        const m = pairs.get(key);
        list.push(m && { ...m, known: i.known?.[kind] });
      }
      const seg = D.decide(list);
      if (!seg || JSON.stringify(result[id]?.[kind]) === JSON.stringify(seg)) continue;
      result[id] = { ...result[id], [kind]: seg };
      await api.storage.local.set({ ['det:' + id]: { ...((await get('det:' + id)) || {}), ...result[id] } });
      log('detected', id, kind, JSON.stringify(seg));
    }
  }

  $('#go').onclick = async () => {
    await api.storage.local.remove('job');
    $('#go').hidden = true;
    const bar = $('progress'); bar.hidden = false;
    let row = 0, failed = 0, why = '';
    for (const [n, item] of job.items.entries()) {
      if (cancelled) return;
      text(T('detectWorking', [n + 1, job.items.length, item.name]));
      try {
        heard.set(item.id, await listen(item, (p) => { bar.value = (n + p) / job.items.length; }));
        row = 0;
        await compare();
      } catch (e) {
        if (cancelled) return;
        why = String(e.message || e); failed++; log('listening failed:', item.id, why);
        if (++row >= 3) break;                      // three in a row: something is wrong in general
      }
      await sleep(800);                             // let Crunchyroll close the stream
    }
    if (cancelled) return;
    const all = new Set([...job.targets.intro, ...job.targets.credits]);
    bar.value = 1;
    $('h2').textContent = T('detectDone');
    text(T('detectResult', [Object.keys(result).length, all.size]) + (failed ? ' ' + T('detectFailed', [failed, why]) : ''));
    $('#no').textContent = T('close');
    $('#no').onclick = () => { close(); window.close(); };
  };
})();
