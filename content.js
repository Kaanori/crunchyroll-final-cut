(() => {
  'use strict';
  const api = globalThis.browser ?? globalThis.chrome;
  const FC = globalThis.FC;
  const T = (key, arg) => api.i18n.getMessage(key, arg === undefined ? undefined : String(arg)) || key;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const log = (...a) => console.debug('[Final Cut]', ...a);

  // ---- If Crunchyroll changes its page, only these selectors need updating ----
  const SEL = {
    video: ['#player-container video', '.bitmovinplayer-container video', '[data-testid="player-container"] video', 'video'],
    box: '#player-container, .bitmovinplayer-container, [data-testid="player-container"]',
    nextButton: ['button[data-testid="next-episode-button"]', '[data-testid="next-episode-button"]'],
    nextLink: ['[data-t="next-episode"] a[href*="/watch/"]', '[data-testid="next-episode"] a[href*="/watch/"]'],
    series: ['.current-media-header a[href*="/series/"]', '[class*="current-media-header"] a[href*="/series/"]', '.erc-current-media-info a[href*="/series/"]']
  };
  const MIN_DUR = 120;          // ignore shorter videos (trailers, ads)
  const COVER_MAX_MS = 20000;   // the curtain is lifted after this at the latest

  let cfg = { ...FC.DEFAULTS };
  let ep = null;                // current episode
  let busy = false;             // a jump or switch is in progress
  let video = null;             // always the video of the visible player
  let ownSeekUntil = 0;
  let pendingAuto = null;       // { from, at } after an automatic switch

  // A "deck" is a player: main = the normal page, otherwise an embedded second player.
  const PRELOAD_S = 60;         // how early the next entry point is preloaded
  const mkDeck = (frame = null, box = null) => ({
    frame, box, video: null, lastMediaAt: 0, hooked: null, standby: false, quietUntil: 0,
    get win() { return frame ? frame.contentWindow : window; },
    get doc() { return frame ? frame.contentDocument : document; }
  });
  const main = mkDeck();
  let deck = main;
  let standby = null;           // the prepared next entry point
  let failures = 0, preloadOff = false;
  let topId = null;             // episode in the address bar (stays at the one opened first)
  let lastInput = 0, lastT = 0;

  const first = (list, d = deck) => { for (const s of list) { const e = d.doc?.querySelector(s); if (e) return e; } return null; };
  const pathId = (path) => (path.match(/\/watch\/([^/?#]+)/) || [])[1] || null;
  const watchId = (path = deck.win.location.pathname) => pathId(path);
  const seriesId = () => ((first(SEL.series)?.getAttribute('href') || '').match(/\/series\/([^/?#]+)/) || [])[1] || null;
  const nextId = () => {
    const id = watchId(first(SEL.nextLink)?.getAttribute('href') || '');
    return id && id !== watchId() ? id : null;
  };
  const nextTarget = () => first(SEL.nextButton) || (nextId() ? first(SEL.nextLink) : null);

  // ---------------- Storage ----------------
  const get = async (k) => (await api.storage.local.get(k))[k];
  const set = (k, v) => api.storage.local.set({ [k]: v });
  const ses = {
    get(k) { try { return JSON.parse(sessionStorage.getItem('finalcut.' + k)); } catch { return null; } },
    set(k, v) { try { sessionStorage.setItem('finalcut.' + k, JSON.stringify(v)); } catch { /* ignore */ } }
  };

  // ---------------- Skip times from Crunchyroll ----------------
  const siteCache = new Map();
  function siteTimes(id) {
    if (!siteCache.has(id)) {
      const p = (async () => {
        for (let i = 0; i < 2; i++) {
          try {
            const r = await fetch(`https://static.crunchyroll.com/skip-events/production/${encodeURIComponent(id)}.json`, { credentials: 'omit' });
            return r.ok ? FC.parseSite(await r.json()) : {};
          } catch { if (!i) await sleep(1500); }
        }
        siteCache.delete(id);   // network error: try again later
        return {};
      })();
      siteCache.set(id, p);
    }
    return siteCache.get(id);
  }

  // ---------------- Episode ----------------
  const manuals = new Map();    // times set by hand per episode, shared by all players
  const stats = new Map();      // opening times per series
  async function learn(series, id, site) {
    if (!series || !site?.intro) return;
    if (!stats.has(series)) stats.set(series, (await get('stat:' + series)) || {});
    const st = stats.get(series);
    if (st[id]) return;
    st[id] = [site.intro.start, site.intro.end];
    set('stat:' + series, st).catch(() => {});
  }
  // Community databases: asked when a time is missing or one of them was chosen for this anime
  const choices = new Map();    // series -> 'aniskip' | 'animeskip' | null
  const X = globalThis.FCExternal;
  let hasClientId = false;
  get('animeSkipId').then((v) => { hasClientId = !!v; });
  function askExternal(e, d, compare) {
    const none = e.externalReady || Promise.resolve();
    if (!cfg.external || !e.loaded || !e.series || !(d.video?.duration >= MIN_DUR)) return none;
    if (!choices.has(e.series)) { const s = e.series; return get('src:' + s).then((c) => { choices.set(s, c || null); }); }
    const choice = choices.get(e.series);
    if (e.asked && e.choice === choice && !(compare && !e.by)) return none;
    e.choice = choice;
    const known = { ...e.site, ...(sharedTimes(e.series, e.id) || {}), ...(e.manual || {}) };
    const extras = hasClientId && FC.EXTRAS.some((k) => cfg[k]);
    if (!choice && !compare && !extras && 'intro' in known && 'credits' in known) { e.asked = true; return none; }
    const info = X.pageInfo(d.doc, e.id);
    if (!info) return none;                      // the page has not caught up yet, try again later
    e.asked = true;
    e.externalReady = (async () => {
      const found = await X.load(e.series, info, e.site, d.video.duration);
      e.by = found.by; e.extras = found.extras;
      e.external = await X.choose(found, info, choice);
      log('community times:', e.id, JSON.stringify(e.external));
      if (ep === e) renderPanel();
    })();
    return e.externalReady;
  }

  // On a series page: look up the times of the listed episodes (each only once)
  const shared = new Map();     // shared times per series, see community.js
  const sharedFor = (series) => {
    if (!series || !cfg.community) return Promise.resolve();
    if (!shared.has(series)) shared.set(series, globalThis.FCShared.load(series).then((d) => { shared.set(series, d); renderPanel(); }));
    return Promise.resolve(shared.get(series));
  };
  const sharedTimes = (series, id) => (cfg.community && shared.get(series)?.[id]) || null;

  // Remember which episodes a series has, so they can all be edited in advance (series.html)
  let listedAt = 0;
  // The card of an episode shows its broadcast date, written the way of the page's language
  function cardDate(a, id) {
    for (let c = a, i = 0; c && i < 9; c = c.parentElement, i++) {
      if ([...c.querySelectorAll('a[href*="/watch/"]')].some((x) => pathId(x.getAttribute('href')) !== id)) return 0;
      const m = [...c.querySelectorAll('*')].filter((x) => !x.children.length).map((x) => x.textContent.trim().match(/^(\d{1,2})([./-])(\d{1,2})\2(\d{4})$/)).find(Boolean);
      if (!m) continue;
      const us = m[2] === '/' && !/^\/[a-z]{2}(-[a-z0-9]+)?\//i.test(location.pathname);
      const [d, mo] = us ? [+m[3], +m[1]] : [+m[1], +m[3]];
      return mo <= 12 ? Date.UTC(+m[4], mo - 1, d) : 0;
    }
    return 0;
  }
  async function listEpisodes(series) {
    if (performance.now() - listedAt < 2000) return;
    listedAt = performance.now();
    const found = {}, meta = {};
    const season = +(document.querySelector('[class*="seasons-select"]')?.textContent.match(/\d+/) || [])[0] || 0;
    for (const a of document.querySelectorAll('a[href*="/watch/"]')) {
      const id = pathId(a.getAttribute('href')), text = (a.getAttribute('title') || a.textContent || '').trim();
      if (!globalThis.FCShared.isId(id || '') || !/^(S\d+\s*)?E[\d.]+\s*[-–]/i.test(text)) continue;
      if (text.length > (found[id] || '').length) found[id] = text.slice(0, 120);
      meta[id] = { slug: (a.pathname.match(/\/watch\/[^/]+\/([^/]+)/) || [])[1] || '', date: cardDate(a, id) || meta[id]?.date || 0, season };
    }
    const old = (await get('eps:' + series)) || { title: '', episodes: {} };
    if (Object.entries(found).every(([id, t]) => old.episodes[id] === t && JSON.stringify(old.meta?.[id]) === JSON.stringify(meta[id]))) return;
    await set('eps:' + series, { title: document.querySelector('h1')?.textContent.trim() || old.title, episodes: { ...old.episodes, ...found }, meta: { ...old.meta, ...meta } });
  }
  let harvesting = false;
  async function harvest() {
    const series = (location.pathname.match(/\/series\/([^/?#]+)/) || [])[1];
    if (!series || harvesting) return;
    listEpisodes(series).catch(() => {});
    harvesting = true;
    try {
      if (!stats.has(series)) stats.set(series, (await get('stat:' + series)) || {});
      const ids = [...new Set([...document.querySelectorAll('a[href*="/watch/"]')].map((a) => pathId(a.getAttribute('href'))))]
        .filter((id) => id && /^G[0-9A-Z]+$/.test(id) && !siteCache.has(id) && !stats.get(series)[id]).slice(0, 60);
      for (const id of ids) { if (!location.pathname.includes(series)) break; await learn(series, id, await siteTimes(id)); await sleep(60); }
    } finally { harvesting = false; }
  }

  function makeEpisode(id) {
    const e = { id, since: performance.now(), site: {}, get manual() { return manuals.get(id) || null; }, template: null, series: null, loaded: false, done: new Set(), advanced: false, played: 0 };
    e.ready = Promise.all([siteTimes(id), get('ep:' + id), get('det:' + id)]).then(([site, manual, detected]) => {
      e.detected = detected || null;
      if (manual) manuals.set(id, manual);
      e.site = site; e.loaded = true;
      log('episode', id, 'times:', JSON.stringify(site), 'manual:', JSON.stringify(e.manual));
      if (ep === e) renderPanel();
    });
    return e;
  }
  function openEpisode(id) { ep = makeEpisode(id); renderPanel(); }

  // Remember the series; the first opened episode counts as "episode 1" of the final cut
  function trackSeries() {
    const s = seriesId();
    if (s && s !== ep.series) {
      ep.series = s;
      const e = ep;
      sharedFor(s);
      get('sr:' + s).then((t) => { e.template = t || null; renderPanel(); });
    }
    if (ep.series && ep.loaded && !ep.learned) { ep.learned = true; const e = ep; learn(e.series, e.id, e.site).then(renderPanel); }
    askExternal(ep, deck);
    const run = ses.get('run');
    if (!run || (s && run.series && run.series !== s)) ses.set('run', { series: s, first: ep.id });
    else if (s && !run.series) ses.set('run', { ...run, series: s });
  }
  const isFirst = () => ses.get('run')?.first === ep.id;

  function plan(e = ep, dur = video.duration, firstEp = isFirst()) {
    const res = FC.resolve({ manual: e.manual, shared: sharedTimes(e.series || ep?.series, e.id), site: e.site, external: e.external, externalFirst: !!e.choice, detected: e.detected, template: e.template, pattern: FC.findPattern(stats.get(e.series || ep?.series)), dur, cfg });
    return { res, head: FC.headSegments(res, cfg, firstEp), tail: FC.tailPlan(res, cfg, dur, !!nextTarget()) };
  }

  // After a switch the address often changes before the new video has loaded.
  function mediaFresh() {
    if (!video || !(video.duration >= MIN_DUR)) return false;
    const now = performance.now();
    if (pendingAuto) return deck.lastMediaAt > pendingAuto.at || now - ep.since > 8000;
    return deck.lastMediaAt > ep.since - 1500 || now - ep.since > 8000;
  }

  // ---------------- Overlay (top layer, so it is visible in fullscreen too) ----------------
  function layer(css) {
    const el = document.createElement('div');
    el.setAttribute('popover', 'manual');
    el.dataset.finalcut = '';
    el.style.cssText = 'all:initial;position:fixed;margin:0;padding:0;border:0;z-index:2147483647;' + css;
    return el;
  }
  function raise(el) {
    if (!document.body) return;
    if (!el.isConnected) document.body.append(el);
    try { if (el.matches(':popover-open')) el.hidePopover(); el.showPopover(); } catch { el.style.display = 'block'; }
  }
  function lower(el) {
    try { el.hidePopover(); } catch { /* already closed */ }
    el.remove();
  }

  const curtain = layer('background:#000;opacity:0;cursor:none;');
  curtain.addEventListener('click', () => { if (curtain.dataset.shown) reveal(true); });
  let curtainTimer = 0;
  let savedVolume = null;

  // Everything that should look like the player sits exactly on top of the page's player
  function mainBox() { return document.querySelector('#player-container') || main.video?.closest(SEL.box) || main.video; }
  function placeOver(el) {
    const r = document.fullscreenElement ? null : mainBox()?.getBoundingClientRect();
    const s = el.style;
    if (r && r.width > 50) { s.left = r.left + 'px'; s.top = r.top + 'px'; s.width = r.width + 'px'; s.height = r.height + 'px'; }
    else if (document.fullscreenElement || !s.width) { s.left = s.top = '0'; s.width = '100vw'; s.height = '100vh'; }
  }
  const placeCurtain = () => placeOver(curtain);

  // Hide our own volume changes from the player so it does not save them
  function setVolume(v, d = deck) {
    if (!d.video) return;
    d.quietUntil = performance.now() + 300;
    d.video.volume = Math.max(0, Math.min(1, v));
  }
  async function ramp(to, ms, d = deck) {
    const from = d.video ? d.video.volume : 0, steps = Math.max(1, Math.round(ms / 20));
    for (let i = 1; i <= steps; i++) { setVolume(from + (to - from) * (i / steps), d); if (i < steps) await sleep(ms / steps); }
  }

  async function cover(ms = cfg.fadeMs) {
    if (savedVolume === null && video) savedVolume = video.volume;
    placeCurtain();
    curtain.style.transition = 'none'; curtain.style.opacity = '0';
    raise(curtain);
    curtain.dataset.shown = '1';
    void curtain.offsetWidth;
    curtain.style.transition = `opacity ${ms}ms linear`;
    curtain.style.opacity = '1';
    clearTimeout(curtainTimer);
    curtainTimer = setTimeout(() => reveal(true), COVER_MAX_MS);
    await Promise.all([sleep(ms), ramp(0, ms)]);
  }
  async function reveal(force) {
    if (!curtain.dataset.shown) return;
    delete curtain.dataset.shown;
    clearTimeout(curtainTimer);
    const ms = force ? 120 : cfg.fadeMs;
    curtain.style.transition = `opacity ${ms}ms linear`;
    curtain.style.opacity = '0';
    const vol = savedVolume; savedVolume = null;
    await Promise.all([sleep(ms), vol === null ? null : ramp(vol, ms)]);
    if (!curtain.dataset.shown) lower(curtain);
  }
  window.addEventListener('pagehide', () => { if (savedVolume !== null) setVolume(savedVolume); });

  const toastEl = layer('left:50%;top:32px;transform:translateX(-50%);background:#16181d;color:#fff;font:500 15px/1.4 system-ui,sans-serif;padding:10px 16px;border-radius:8px;');
  let toastTimer = 0;
  function toast(txt) {
    toastEl.textContent = txt; raise(toastEl);
    clearTimeout(toastTimer); toastTimer = setTimeout(() => lower(toastEl), 2600);
  }

  // ---------------- Jumping ----------------
  // The player sometimes jumps back: check the target and set it again if needed.
  async function seekAndPlay(target, e, hold = 0, limit = 10000) {
    const t0 = performance.now();
    let tries = 0, last = -1, runs = 0;
    const apply = () => { tries++; ownSeekUntil = performance.now() + 1200; video.currentTime = target; };
    if (Math.abs(video.currentTime - target) > 0.4) apply();
    while (performance.now() - t0 < limit) {
      await sleep(60);
      if (ep !== e || !video) return false;
      placeCurtain();
      if (curtain.dataset.shown) { if (video.volume > 0) setVolume(0); } else return true;   // lifted by hand
      ownSeekUntil = performance.now() + 1200;
      const t = video.currentTime;
      if (video.seeking || video.readyState < 3) continue;
      if ((t < target - 1.5 || t > target + 8) && tries < 5) { apply(); continue; }
      if (video.paused) { video.play().catch(() => {}); continue; }
      if (last >= 0 && t > last) { runs ||= performance.now(); if (performance.now() - runs >= hold) return true; }   // the picture is really moving
      last = t;
    }
    return false;
  }

  async function jump(seg) {
    if (busy) return;
    busy = true;
    const e = ep;
    try {
      for (const t of seg.type.split('+')) e.done.add(t);
      log('skipping', seg.type, FC.fmt(seg.start), '→', FC.fmt(seg.end));
      await cover();
      if (ep === e) await seekAndPlay(Math.min(seg.end, video.duration - 1), e);
    } finally { await reveal(); busy = false; }
  }

  async function advance() {
    if (busy || ep.advanced) return;
    busy = true;
    const e = ep;
    e.advanced = true;
    const wasFull = !!document.fullscreenElement;
    try {
      const nid = nextId();
      if (nid) siteTimes(nid);
      await cover();
      const target = nextTarget();
      if (!target || ep !== e) return;
      pendingAuto = { from: e.id, at: performance.now() };
      ses.set('auto', { from: e.id, at: Date.now() });
      log('switching to the next episode');
      target.click();
      video?.pause();
      // No reaction: use the link below the player or the address directly
      for (let i = 0; i < 50 && watchId() === e.id; i++) {
        await sleep(100);
        if (i === 25 && watchId() === e.id) first(SEL.nextLink)?.click();
      }
      if (watchId() === e.id) {
        if (nid) { deck.win.location.assign('/watch/' + nid); if (deck === main) await sleep(5000); else { await sleep(1500); checkRoute(); await settle(); } }
        else { pendingAuto = null; ses.set('auto', null); video?.play().catch(() => {}); }
        return;
      }
      checkRoute();
      await settle();
      if (wasFull && !document.fullscreenElement) toast(T('fullscreenLost'));
    } finally { await reveal(); busy = false; }
  }

  // Prepare the new episode behind the curtain and show it once it is playing
  async function settle() {
    const e = ep, t0 = performance.now();
    while (performance.now() - t0 < 15000) {
      checkVideo();
      placeCurtain();
      if (video && curtain.dataset.shown && video.volume > 0) setVolume(0);
      if (ep !== e) break;
      if (mediaFresh()) break;
      await sleep(60);
    }
    await Promise.race([e.ready, sleep(3000)]);
    if (ep === e && video && mediaFresh()) {
      trackSeries();
      const { head } = plan();
      const at = FC.startPoint(head);
      if (at > 0) for (const t of head[0].type.split('+')) e.done.add(t);
      log('entering at', FC.fmt(at));
      await seekAndPlay(at, e, 500);
      e.guardUntil = performance.now() + 8000;   // Crunchyroll sometimes jumps to the saved position late
      lastT = video.currentTime;
    }
    pendingAuto = null;
    ses.set('auto', null);
  }

  // ---------------- Watching ----------------
  function onSeeking() {
    const now = performance.now();
    if (now < ownSeekUntil || busy || !ep) return;
    if (now < (ep.guardUntil || 0) && now - lastInput > 1500 && Math.abs(video.currentTime - lastT) > 5) {
      ownSeekUntil = now + 600; video.currentTime = lastT; return;
    }
    if (ep.played < 2 || !mediaFresh()) return;
    // Seeked into a section by hand: the user wants to see it
    const t = video.currentTime, { res, tail } = plan();
    for (const type of FC.TYPES) {
      const s = res[type].seg;
      if (s && t >= s.start - 0.5 && t < s.end) ep.done.add(type);
      else if (s && t < s.start - 0.5) ep.done.delete(type);   // seeked before it: skip it again
    }
    for (const x of res.extras) { const k = x.kind + '@' + Math.round(x.start); if (t >= x.start - 0.5 && t < x.end) ep.done.add(k); else if (t < x.start - 0.5) ep.done.delete(k); }
    if (tail.outAt !== null && t >= tail.outAt - 0.5) ep.done.add('out'); else ep.done.delete('out');
  }

  // Catches a player's events before the player sees them
  function hook(d) {
    const doc = d.doc, win = d.win;
    if (!doc || d.hooked === doc) return;
    d.hooked = doc;
    const hush = (e) => { if (d.standby && e.target?.tagName === 'VIDEO' && !e.target.muted) e.target.muted = true; };
    for (const ev of ['loadstart', 'loadedmetadata', 'play', 'playing', 'volumechange']) win.addEventListener(ev, hush, true);
    win.addEventListener('volumechange', (e) => { if (d.standby || performance.now() < d.quietUntil) e.stopImmediatePropagation(); }, true);
    win.addEventListener('loadedmetadata', (e) => { if (e.target === d.video || e.target === first(SEL.video, d)) d.lastMediaAt = performance.now(); }, true);
    win.addEventListener('timeupdate', (e) => { if (d === deck && e.target === video) tick(); }, true);
    win.addEventListener('seeking', (e) => { if (d === deck && e.target === video) onSeeking(); }, true);
    win.addEventListener('error', (e) => { if (d === deck && e.target === video && standby && !standby.ready) stopPreload(); }, true);
    win.addEventListener('keydown', (e) => { if (e.isTrusted) lastInput = performance.now(); onKey(e, d); }, true);
    win.addEventListener('pointerdown', (e) => { if (e.isTrusted) lastInput = performance.now(); }, true);
    win.addEventListener('pointermove', (e) => { if (d.frame && e.isTrusted && (e.movementX || e.movementY)) doc.documentElement.removeAttribute('data-fc-quiet'); }, true);
  }
  // ---------------- Sharpening filter ----------------
  // Unsharp mask as an SVG filter: applied by the browser while displaying, the picture is never read.
  function sharpen(d) {
    const doc = d.doc;
    if (!doc?.body || !doc.head) return;
    const a = cfg.enabled ? cfg.sharpness / 100 : 0;
    const old = doc.getElementById('fc-sharp');
    if (a === 0) { if (old) { old.remove(); doc.getElementById('fc-sharp-css')?.remove(); } return; }
    if (old?.dataset.a === String(a)) return;
    old?.remove();
    const box = doc.createElement('div');
    box.id = 'fc-sharp'; box.dataset.a = a;
    box.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none';
    box.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" aria-hidden="true"><filter id="fc-sharp-f" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">
      <feGaussianBlur in="SourceGraphic" stdDeviation="1" result="b"/><feComposite in="SourceGraphic" in2="b" operator="arithmetic" k1="0" k2="${1 + a}" k3="${-a}" k4="0"/></filter></svg>`;
    doc.body.append(box);
    if (!doc.getElementById('fc-sharp-css')) {
      const st = doc.createElement('style');
      st.id = 'fc-sharp-css';
      st.textContent = '#player-container video{filter:url(#fc-sharp-f)!important;clip-path:inset(1px)}';
      doc.head.append(st);
    }
  }
  function findVideo(d) {
    hook(d);
    sharpen(d);
    const v = d.doc ? first(SEL.video, d) : null;
    if (v !== d.video) { d.video = v; if (v?.readyState >= 1) d.lastMediaAt = performance.now(); }
    if (d.frame) styleFrame(d);
    if (d === deck) video = d.video;
  }
  const checkVideo = () => findVideo(deck);
  function checkRoute() {
    // The user navigated on the page itself: remove the second player
    const top = pathId(location.pathname);
    if (deck !== main && top !== topId) { const old = deck; deck = main; dropStandby(); discard(old); findVideo(main); if (main.video) main.video.muted = !!old.wasMuted; }
    topId = top;
    const id = watchId();
    if (!id) { ep = null; dropStandby(); closePanel(); return; }
    if (ep?.id !== id) openEpisode(id);
  }

  // ---------------- Second player ----------------
  const FRAME_CSS = `html,body{overflow:hidden!important;background:#000!important}
    [data-fc-anc]{transform:none!important;filter:none!important;perspective:none!important;contain:none!important;will-change:auto!important;container-type:normal!important;z-index:auto!important;opacity:1!important;overflow:visible!important}
    [data-fc-box]{position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;max-width:none!important;max-height:none!important;margin:0!important;z-index:2147483000!important;background:#000!important}
    html[data-fc-quiet] [data-fc-box] :is(button,input,svg,[role=slider],[role=button],[data-testid*="controls"],[class*="controls"],[data-testid^="top-gradient"],[data-testid="ratings-advisories-overlay"]){opacity:0!important;transition:none!important}`;
  function unmark(doc) { for (const e of doc.querySelectorAll('[data-fc-box],[data-fc-anc]')) { e.removeAttribute('data-fc-box'); e.removeAttribute('data-fc-anc'); } }
  function styleFrame(d) {
    const doc = d.doc;
    if (!doc?.head) return;
    if (!doc.getElementById('fc-style')) { const st = doc.createElement('style'); st.id = 'fc-style'; st.textContent = FRAME_CSS; doc.head.append(st); }
    const box = doc.querySelector('#player-container') || d.video?.closest(SEL.box) || d.video;
    if (!box || box.hasAttribute('data-fc-box')) return;
    unmark(doc);
    box.setAttribute('data-fc-box', '');
    for (let e = box.parentElement; e && e !== doc.documentElement; e = e.parentElement) e.setAttribute('data-fc-anc', '');
  }
  // Page in fullscreen (see page.js): the page's player fills the screen
  let filled = false;
  function fillMain() {
    const on = document.fullscreenElement === document.documentElement;
    if (on) { filled = true; styleFrame(main); }
    else if (filled) { filled = false; document.getElementById('fc-style')?.remove(); unmark(document); }
  }

  function discard(d) {
    if (!d?.frame) return;
    d.standby = true;
    try { if (d.video) { d.video.muted = true; d.video.pause(); } } catch { /* already gone */ }
    lower(d.box);
  }
  function dropStandby() { const s = standby; standby = null; if (s) discard(s.deck); }
  function stopPreload() {
    preloadOff = true; dropStandby();
    toast(T('preloadOff'));
  }

  // cut: { at, kind:'jump'|'advance', id, url, seg }
  function prepare(cut) {
    const box = layer('opacity:0;pointer-events:none;background:#000;overflow:hidden;');
    const frame = document.createElement('iframe');
    frame.allow = 'autoplay; fullscreen; encrypted-media; picture-in-picture';
    frame.setAttribute('allowfullscreen', '');
    frame.tabIndex = -1;
    frame.style.cssText = 'all:initial;pointer-events:inherit;display:block;width:100%;height:100%;border:0;background:#000;';
    frame.src = cut.url;
    box.append(frame);
    const d = mkDeck(frame, box);
    d.standby = true;
    const s = standby = { key: cut.key, deck: d, ep: makeEpisode(cut.id), target: cut.kind === 'jump' ? cut.seg.end : null, cut, born: performance.now(), steadySince: 0, ready: false };
    placeOver(box); raise(box);
    log('preloading:', cut.kind, cut.id, cut.seg ? FC.fmt(cut.seg.end) : '');
    let lastSeek = -1e9, lastPlay = -1e9, seeks = 0;
    (async () => {
      await s.ep.ready;
      while (standby === s) {
        await sleep(s.ready ? 100 : 40);
        const now = performance.now();
        if (standby !== s || busy) continue;
        if (!s.ready && now - s.born > 45000) { failures++; log('preloading failed'); if (failures >= 2) stopPreload(); else dropStandby(); return; }
        let v;
        try { if (!d.doc || !pathId(d.win.location.pathname)) { hook(d); continue; } findVideo(d); v = d.video; } catch { continue; }
        if (!v) continue;
        if (!v.muted) v.muted = true;
        if (!(v.duration >= MIN_DUR)) { if (v.paused && now - lastPlay > 1500) { lastPlay = now; v.play().catch(() => {}); } continue; }
        if (s.target === null) {
          s.ep.series = ep.series; s.ep.template = ep.template;
          if (!s.ep.asked && now - s.born < 12000) { askExternal(s.ep, d); if (!s.ep.asked) continue; }
          if (s.ep.externalReady) await Promise.race([s.ep.externalReady, sleep(5000)]);
          const { head } = plan(s.ep, v.duration, false);
          s.target = FC.startPoint(head);
          if (s.target > 0) for (const t of head[0].type.split('+')) s.ep.done.add(t);
        }
        // The position may be changed late (saved progress): keep correcting it until the cut
        if (Math.abs(v.currentTime - s.target) > 0.2) {
          s.steadySince = 0; s.ready = false;
          if (!v.seeking && now - lastSeek > 500 && seeks < 25) { lastSeek = now; seeks++; if (!v.paused) v.pause(); v.currentTime = s.target; }
          continue;
        }
        if (v.seeking) continue;
        if (v.readyState < 3) { if (v.paused && now - lastPlay > 2500) { lastPlay = now; v.play().catch(() => {}); } continue; }
        if (!v.paused) { v.pause(); continue; }
        s.steadySince ||= now;
        if (!s.ready && now - s.steadySince > 1000) { s.ready = true; failures = 0; log('ready at', FC.fmt(s.target)); }
      }
    })();
  }

  // The actual cut: the new player starts, then both are swapped within one frame.
  async function hardCut(s) {
    if (busy) return;
    busy = true;
    let swapped = false;
    const old = deck, ov = video, nd = s.deck, nv = nd.video;
    try {
      const vol = ov.volume, muted = ov.muted;
      nv.playbackRate = ov.playbackRate;
      nd.doc.documentElement.setAttribute('data-fc-quiet', '');
      const from = nv.currentTime;
      const running = new Promise((res) => {
        const t0 = performance.now();
        (function look() {
          if (nv.currentTime > from + 0.06 && !nv.paused) return res(true);
          if (performance.now() - t0 > 900) return res(false);
          requestAnimationFrame(look);
        })();
      });
      nv.play().catch(() => {});
      if (!(await running) || standby !== s) { s.ready = false; return; }

      const oldTime = ov.currentTime;
      nd.standby = false; nd.quietUntil = performance.now() + 400;
      nv.volume = 0; nv.muted = muted;
      placeOver(nd.box);
      nd.box.style.opacity = '1'; nd.box.style.pointerEvents = 'auto';
      if (old.frame) old.box.style.pointerEvents = 'none';
      standby = null; swapped = true;
      old.wasMuted = muted; nd.wasMuted = muted;
      const oldEp = ep;
      deck = nd; video = nv; ep = s.ep; ep.since = performance.now(); nd.lastMediaAt = ep.since; ep.played = 0;
      if (s.cut.kind === 'jump') { ep.done = new Set(oldEp.done); for (const t of s.cut.seg.type.split('+')) ep.done.add(t); }
      ep.guardUntil = performance.now() + 8000; lastT = nv.currentTime; lastTick = performance.now();
      log('cut:', s.cut.kind, 'old', oldTime.toFixed(2), 'new', nv.currentTime.toFixed(2));
      await Promise.all([ramp(vol, 80, nd), ramp(0, 80, old)]);
      ov.pause(); ov.muted = true; setVolume(vol, old);
      if (nv.paused) nv.play().catch(() => toast(T('clickToPlay')));
      discard(old);
      nd.win.focus();
      if (panelOpen) { raise(panel); renderPanel(); }
      setTimeout(() => { try { nd.doc.documentElement.removeAttribute('data-fc-quiet'); } catch { /* gone */ } }, 5000);
    } catch (err) { log('cut failed', err); if (!swapped) dropStandby(); }
    finally { busy = false; }
  }

  // Next upcoming cut from position t
  function upcoming(t, head, tail) {
    const list = [];
    const here = deck.win.location.pathname;
    for (const s of head) if (s.start >= t - 0.3 && !s.type.split('+').some((x) => ep.done.has(x))) list.push({ at: s.start, kind: 'jump', id: ep.id, url: here, seg: s });
    if (tail.jump && !ep.done.has('credits') && tail.jump.start >= t - 0.3) list.push({ at: tail.jump.start, kind: 'jump', id: ep.id, url: here, seg: tail.jump });
    if (tail.outAt !== null && nextId()) {
      const at = ep.done.has('out') ? video.duration - 0.6 : tail.outAt;
      if (at >= t - 0.3) list.push({ at, kind: 'advance', id: nextId(), url: new URL(first(SEL.nextLink).getAttribute('href'), location.href).pathname });
    }
    list.sort((a, b) => a.at - b.at);
    const c = list[0];
    if (c) c.key = [c.kind, c.id, c.seg ? c.seg.end : '', cfg.recap, cfg.prolog, cfg.intro, cfg.introPad, c.kind === 'advance' ? JSON.stringify(manuals.get(c.id) || 0) + !!FC.findPattern(stats.get(ep.series)) : ''].join('|');
    return c;
  }
  let cutTimer = 0;

  let lastTick = 0;
  function tick() {
    if (!cfg.enabled || busy || !ep?.loaded || !video || !mediaFresh()) return;
    trackSeries();
    const now = performance.now();
    if (video.paused || video.seeking) { lastTick = now; return; }
    ep.played += Math.min(0.5, (now - lastTick) / 1000); lastTick = now;
    lastT = video.currentTime;

    const t = video.currentTime, lead = (cfg.fadeMs / 1000) * video.playbackRate;
    const { head, tail } = plan();
    // A finished episode was opened: start over instead of switching right away
    if (!ep.opened) {
      if (ep.played > 3 || lastInput > ep.since + 300) ep.opened = true;   // already playing or being operated
      else if (deck === main) {
        const last = tail.jump ? tail.jump.start : tail.outAt;
        if (last !== null && t >= last - lead - 1) { ep.opened = true; ownSeekUntil = now + 1500; video.currentTime = 0; toast(T('startOver')); return; }
      }
    }

    // Seamless way: preload in time and swap frame-accurately
    if (cfg.preload && !preloadOff) {
      const c = upcoming(t, head, tail);
      if (standby && (!c || c.key !== standby.key || c.at - t > PRELOAD_S + 5)) dropStandby();
      if (c && !standby && c.at - t < PRELOAD_S && c.at - t > 3) prepare(c);
      if (standby?.ready && c) {
        const wait = (c.at - t) / video.playbackRate - 0.09;   // measured start-up time of the real player
        clearTimeout(cutTimer);
        if (wait <= 0) return void hardCut(standby);
        if (wait < 1) { const s = standby; cutTimer = setTimeout(() => { if (standby === s && s.ready && !video.paused && !video.seeking && Math.abs(video.currentTime - c.at) < 0.4) hardCut(s); }, wait * 1000); }
        if (c.at - t < 1) return;    // the curtain must not interfere here
      }
    } else if (standby) dropStandby();

    const within = (s) => t >= s.start - lead && t < s.end - 1;
    for (const s of head) if (!s.type.split('+').some((x) => ep.done.has(x)) && within(s)) return void jump(s);
    if (tail.jump && !ep.done.has('credits') && within(tail.jump)) return void jump(tail.jump);
    if (tail.outAt === null) return;
    const out = ep.done.has('out') ? video.duration - 0.6 : tail.outAt;
    if (t >= out - lead) return void advance();
    if (t > out - 60) { const n = nextId(); if (n) siteTimes(n); }   // fetch the next episode's times in advance
  }

  // ---------------- Edit window ----------------
  const LABEL = Object.fromEntries(FC.TYPES.map((t) => [t, T(t)]));
  const SOURCE = { manual: T('srcManual'), shared: T('srcShared'), site: T('srcSite'), aniskip: 'AniSkip', animeskip: 'Anime Skip', detected: T('srcDetected'), template: T('srcTemplate'), pattern: T('srcPattern'), none: T('srcNone') };
  const panel = layer('right:16px;top:16px;background:transparent;');
  const root = panel.attachShadow({ mode: 'open' });
  let panelOpen = false;
  for (const ev of ['keydown', 'keyup', 'keypress', 'click', 'dblclick', 'mousedown', 'pointerdown', 'wheel']) panel.addEventListener(ev, (e) => e.stopPropagation());

  root.innerHTML = `<style>
    *{box-sizing:border-box}
    .p{width:400px;max-width:calc(100vw - 32px);background:#16181d;color:#f2f3f5;font:14px/1.4 system-ui,sans-serif;border-radius:10px;padding:16px;box-shadow:0 8px 30px rgba(0,0,0,.5)}
    header{display:flex;justify-content:space-between;align-items:center;margin-bottom:4px}
    h2{font-size:16px;font-weight:600;margin:0}
    p{margin:0 0 12px;color:#b4b8c0;font-size:13px}
    .row{padding:10px 0;border-top:1px solid #2d3138}
    .top{display:flex;justify-content:space-between;margin-bottom:6px}
    .top b{font-weight:600}.top span{color:#b4b8c0;font-size:13px}
    .f{display:flex;gap:6px;align-items:center}
    input{width:66px;background:#0d0f12;color:#fff;border:1px solid #454b55;border-radius:6px;padding:6px;font:inherit;font-variant-numeric:tabular-nums}
    input.bad{border-color:#ff7b6b}
    button{background:#2d3138;color:#fff;border:0;border-radius:6px;padding:7px 9px;font:inherit;font-size:13px;cursor:pointer}
    button:hover{background:#3b414b}
    button:focus-visible,input:focus-visible{outline:2px solid #ff9a4d;outline-offset:1px}
    .cmp{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}.cmp button{font-size:12px;padding:4px 7px;font-variant-numeric:tabular-nums}
    select{margin-left:auto;background:#0d0f12;color:#fff;border:1px solid #454b55;border-radius:6px;padding:6px;font:inherit}
    .p{max-height:calc(100vh - 32px);overflow-y:auto}
    .del{margin-left:auto}
    footer{display:flex;flex-wrap:wrap;gap:8px;padding-top:12px;border-top:1px solid #2d3138}
    .main{background:#ff9a4d;color:#1a1005;font-weight:600}.main:hover{background:#ffb074}
  </style><div class="p" role="dialog" aria-label="${T('editTimes')}"></div>`;

  function renderPanel() {
    if (!panelOpen || !ep) return;
    if (root.querySelector('.row[data-dirty]')) return;   // the user is typing
    const box = root.querySelector('.p');
    if (!video || !(video.duration > 0)) { box.innerHTML = `<p>${T('waiting')}</p>`; setTimeout(renderPanel, 500); return; }
    const { res } = plan();
    askExternal(ep, deck, true);
    box.innerHTML = `<header><h2>${T('times', episodeName() || T('thisEpisode'))}</h2><button data-a="close">${T('close')}</button></header>
      <p>${T('nowHint')}</p>` +
      FC.TYPES.map((t) => {
        const { seg, source } = res[t];
        const src = source === 'manual' && !seg ? T('srcOff') : SOURCE[source];
        return `<div class="row" data-t="${t}"><div class="top"><b>${LABEL[t]}</b><span>${src}</span></div><div class="f">
          <input data-k="start" aria-label="${LABEL[t]}: ${T('start')}" placeholder="0:00" value="${seg ? FC.fmt(seg.start) : ''}"><button data-a="now" data-k="start">${T('now')}</button>
          <input data-k="end" aria-label="${LABEL[t]}: ${T('end')}" placeholder="0:00" value="${seg ? FC.fmt(seg.end) : ''}"><button data-a="now" data-k="end">${T('now')}</button>
          <button class="del" data-a="off">${T('dontSkip')}</button></div>${compareRow(t)}</div>`;
      }).join('') +
      (cfg.external && ep.series ? `<label class="row f">${T('chooseSource')}<select data-a="src"><option value="">${T('auto')}</option>${X.DBS.map((d) => `<option value="${d}"${choices.get(ep.series) === d ? ' selected' : ''}>${X.NAMES[d]}</option>`).join('')}</select></label>` : '') +
      extrasRow() +
      `<footer><button class="main" data-a="series">${T('asTemplate')}</button><button data-a="auto">${T('backToAuto')}</button></footer>`;
  }
  // The same section in every source; a click takes that one over
  function compareRow(t) {
    const all = [['site', ep.site[t]], ...X.DBS.map((d) => [d, ep.by?.[d]?.[t]])].filter(([, s]) => s);
    if (!all.some(([d]) => d !== 'site')) return '';
    return `<div class="cmp">${all.map(([d, s]) => `<button data-a="use" data-d="${d}">${SOURCE[d]} ${FC.fmtRange(s)}</button>`).join('')}</div>`;
  }
  function extrasRow() {
    const list = X.mergeExtras(ep.extras, X.order(choices.get(ep.series)));
    return list.length ? `<div class="row"><b>${T('more')}</b><p style="margin:4px 0 0">${list.map((x) => `${T(x.kind)} ${FC.fmtRange(x)}${cfg[x.kind] ? '' : ' (' + T('off') + ')'}`).join('<br>')}</p></div>` : '';
  }
  // key = the field that was just changed; it takes precedence over the other one
  async function saveRow(row, key) {
    const type = row.dataset.t, [a, b] = row.querySelectorAll('input'), dur = video.duration;
    delete row.dataset.dirty;
    let start = FC.parse(a.value), end = FC.parse(b.value);
    a.classList.toggle('bad', !!a.value && start === null);
    b.classList.toggle('bad', !!b.value && end === null);
    if ((a.value && start === null) || (b.value && end === null)) return toast(T('badTime'));
    if (start === null && end === null) return;
    const tail = type === 'credits' || type === 'preview';
    if (start !== null && end !== null && end <= start) { if (key === 'end') { start = null; a.value = ''; } else { end = null; b.value = ''; } }
    if (tail && end === null) end = dur;                       // ending without an end: until the video ends
    if (!tail && type !== 'intro' && start === null) start = 0; // recap/prologue without a start: from the beginning
    if (start === null || end === null) row.dataset.dirty = '1';   // keep the draft
    if (start === null || end === null) return toast(start === null ? T('needStart') : T('needEnd'));
    if (!FC.valid(type, { start, end }, dur)) { (tail ? a : b).classList.add('bad'); return toast(T('badRange')); }
    await saveManual({ [type]: { start, end } });
  }
  async function saveManual(part) {
    const e = ep;
    for (const t of Object.keys(part)) e.done.delete(t);
    try {
      const next = { ...((await get('ep:' + e.id)) || {}), ...part };
      manuals.set(e.id, next);
      await set('ep:' + e.id, next);
      toast(T('savedFor', episodeName() || T('thisEpisode')));
    } catch { toast(T('notSaved')); }
    renderPanel();
  }
  const episodeName = () => ((deck.doc?.querySelector('h1.title')?.textContent || '').match(/^\s*(?:E|Folge\s*)(\d+(?:\.\d+)?)/) || []).slice(1).map((n) => T('episodeN', n))[0] || '';
  root.addEventListener('input', (ev) => { const r = ev.target.closest('.row'); if (r?.dataset.t) r.dataset.dirty = '1'; });
  root.addEventListener('change', (ev) => { const r = ev.target.closest('.row'); if (ev.target.dataset.a === 'src') { if (ep?.series) set('src:' + ep.series, ev.target.value || null); } else if (r?.dataset.t) saveRow(r, ev.target.dataset.k); });
  root.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button'); if (!b || !ep) return;
    const row = b.closest('.row'), a = b.dataset.a;
    if (a === 'close') closePanel();
    else if (a === 'now') { row.querySelector(`input[data-k="${b.dataset.k}"]`).value = FC.fmt(video.currentTime); saveRow(row, b.dataset.k); }
    else if (a === 'use') { const t = row.dataset.t, d = b.dataset.d, s = d === 'site' ? ep.site[t] : ep.by[d][t]; delete row.dataset.dirty; saveManual({ [t]: { start: s.start, end: Math.min(s.end, video.duration), ...(d === 'site' ? {} : { from: d }) } }); }
    else if (a === 'off') saveManual({ [row.dataset.t]: null });
    else if (a === 'auto') { manuals.delete(ep.id); await api.storage.local.remove('ep:' + ep.id); renderPanel(); toast(T('autoActive')); }
    else if (a === 'series') {
      if (!ep.series) return toast(T('noSeries'));
      const { res } = plan(), tpl = {};
      for (const t of FC.TYPES) if (res[t].seg) tpl[t] = FC.toTemplate(t, res[t].seg, video.duration, ep.site.intro?.end);
      if (!Object.keys(tpl).length) return toast(T('noTimes'));
      ep.template = tpl; await set('sr:' + ep.series, tpl);
      toast(T('templateSaved'));
    }
  });
  function openPanel() { if (!ep) return false; panelOpen = true; root.querySelector('.p').textContent = ''; raise(panel); renderPanel(); return true; }
  function closePanel() {
    if (!panelOpen) return;
    if (ep && video) for (const r of root.querySelectorAll('.row[data-dirty]')) saveRow(r);   // entries not confirmed yet
    panelOpen = false; lower(panel);
  }

  // ---------------- Keys ----------------
  const PLAYER_KEYS = ['Space', 'KeyK', 'KeyF', 'KeyM', 'ArrowLeft', 'ArrowRight'];
  function setSharp(v) {
    cfg = { ...cfg, sharpness: Math.max(0, Math.min(300, v)) };
    sharpen(deck); toast(T('sharpness') + ': ' + (cfg.sharpness ? cfg.sharpness + ' %' : T('off')));
    set('cfg', cfg).catch(() => {});
  }
  async function onKey(e, d) {
    // Typing in the edit window must not control the player behind it
    if (panelOpen && d === main && e.target === panel && !(e.altKey && e.shiftKey)) { e.stopImmediatePropagation(); return; }
    // Focus is still on the page: pass player keys on to the visible player
    if (e.isTrusted && d === main && deck.frame && PLAYER_KEYS.includes(e.code) && !e.altKey && !e.ctrlKey && !e.metaKey
        && !e.target.closest?.('input,textarea,select,[contenteditable],[data-finalcut]')) {
      e.preventDefault(); e.stopImmediatePropagation();
      deck.win.focus();
      const el = deck.doc.activeElement || deck.doc.body;
      el.dispatchEvent(new deck.win.KeyboardEvent('keydown', { key: e.key, code: e.code, keyCode: e.keyCode, which: e.which, bubbles: true, cancelable: true, composed: true }));
      return;
    }
    if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || !ep || !video) return;
    const act = { KeyE: 'edit', KeyO: 'intro', KeyN: 'cut', KeyS: 'sharp', ArrowUp: 'more', ArrowDown: 'less' }[e.code];
    if (!act) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (act === 'more' || act === 'less') return setSharp(cfg.sharpness + (act === 'more' ? 10 : -10));
    if (e.repeat || busy) return;
    if (act === 'edit') return void (panelOpen ? closePanel() : openPanel());
    if (act === 'sharp') {
      return setSharp([50, 100, 200].find((v) => v > cfg.sharpness) || 0);
    }
    if (!(video.duration >= MIN_DUR)) return;
    const t = video.currentTime;
    if (act === 'intro') {
      const known = FC.resolve({ manual: null, site: ep.site, template: ep.template, dur: video.duration, cfg }).intro.seg;
      const seg = { start: t, end: Math.min(video.duration - 5, t + (known ? known.end - known.start : 90)) };
      if (!FC.valid('intro', seg, video.duration)) return toast(T('noIntroHere'));
      await saveManual({ intro: seg });
      jump({ type: 'intro', ...seg });
    } else {
      if (!FC.valid('credits', { start: t, end: video.duration }, video.duration)) return toast(T('cutTooEarly'));
      if (!nextTarget()) return toast(T('noNext'));
      await saveManual({ credits: { start: t, end: video.duration } });
      if (standby?.ready && standby.cut.kind === 'advance') hardCut(standby); else advance();
    }
  }

  const replace = () => { for (const d of [deck, standby?.deck]) if (d?.box) placeOver(d.box); if (curtain.dataset.shown) placeCurtain(); };
  window.addEventListener('scroll', replace, { passive: true, capture: true });
  window.addEventListener('resize', replace);
  document.addEventListener('fullscreenchange', () => {
    fillMain();
    if (deck.box) raise(deck.box);
    if (standby) raise(standby.deck.box);
    replace();
    if (curtain.dataset.shown) { placeCurtain(); raise(curtain); }
    if (panelOpen) raise(panel);
  });

  // ---------------- Start ----------------
  const applyCfg = () => document.documentElement.toggleAttribute('data-fc-max', !!(cfg.enabled && cfg.maxQuality));
  api.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && ch.animeSkipId) hasClientId = !!ch.animeSkipId.newValue;
    if (area === 'local' && ch.cfg) { cfg = FC.config(ch.cfg.newValue); sharpen(deck); applyCfg(); renderPanel(); }
    if (area === 'local') for (const [k, c] of Object.entries(ch)) if (k.startsWith('src:')) {
      choices.set(k.slice(4), c.newValue || null);
      if (ep?.series === k.slice(4)) { dropStandby(); askExternal(ep, deck); renderPanel(); }
    } else if (k.startsWith('det:')) { if (ep?.id === k.slice(4)) { ep.detected = c.newValue || null; renderPanel(); } }
    else if (k.startsWith('ep:')) { if (c.newValue) manuals.set(k.slice(3), c.newValue); else manuals.delete(k.slice(3)); }
  });
  api.runtime.onMessage.addListener((m, _s, reply) => {
    if (m?.type === 'panel') reply({ ok: openPanel() });
    if (m?.type === 'series') reply({ id: (location.pathname.match(/\/series\/([^/?#]+)/) || [])[1] || ep?.series || null });
  });

  (async () => {
    cfg = FC.config(await get('cfg'));
    while (!document.body) await sleep(20);
    checkRoute(); checkVideo();
    // If the switch reloaded the whole page: keep the curtain up
    const auto = ses.get('auto');
    if (cfg.enabled && ep && auto && auto.from !== ep.id && Date.now() - auto.at < 30000) {
      busy = true;
      pendingAuto = { from: auto.from, at: 0 };
      (async () => { try { await cover(0); await settle(); } finally { await reveal(); busy = false; } })();
    }
    setInterval(() => {
      applyCfg(); checkRoute(); checkVideo(); fillMain(); replace();
      if (deck !== main) { findVideo(main); if (main.video && !main.video.paused) { main.video.muted = true; main.video.pause(); } }
      if (!cfg.enabled && standby) dropStandby();
      if (cfg.enabled && !ep) harvest();
      tick();
    }, 250);
  })();
})();
