// Runs in the page's own context. In fullscreen, Chrome blocks the mouse for everything outside
// the fullscreen element. So instead of the single player the whole page goes fullscreen, while
// the player is told that it is the fullscreen element (its button and the F key keep working).
(() => {
  'use strict';
  let topDoc;
  try { topDoc = window.top.document; } catch { return; }      // embedded elsewhere: leave everything alone
  if (!topDoc || !location.hostname.endsWith('crunchyroll.com')) return;

  // Hidden player of scan.js: listening to an episode must not change what you have watched
  const scanning = window !== window.top && window.name === 'finalcut-scan';
  if (scanning) {
    const progress = (u, m) => /playhead/i.test(String(u?.url || u)) && String(m || u?.method || 'GET').toUpperCase() !== 'GET';
    const { fetch } = window, { open, send } = XMLHttpRequest.prototype, beacon = navigator.sendBeacon;
    window.fetch = function (u, o) { return progress(u, o?.method) ? Promise.resolve(new Response('{}', { status: 200 })) : fetch.apply(this, arguments); };
    XMLHttpRequest.prototype.open = function (m, u) { this.fcSkip = progress(u, m); return open.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function () { if (!this.fcSkip) return send.apply(this, arguments); };
    navigator.sendBeacon = function (u) { return progress(u, 'POST') || beacon.apply(this, arguments); };
  }

  const EP = Element.prototype, DP = Document.prototype;
  const request = EP.requestFullscreen, exit = DP.exitFullscreen;
  const real = Object.getOwnPropertyDescriptor(DP, 'fullscreenElement')?.get;
  if (!request || !exit || !real) return;

  const player = () => document.querySelector('#player-container') || document.querySelector('.bitmovinplayer-container');
  const isPlayer = (el) => { const p = player(); return !!p && (p === el || p.contains(el) || (el.contains(p) && el !== document.documentElement)); };
  const full = () => real.call(topDoc) === topDoc.documentElement;
  let asked = null;

  function requestFullscreen(...a) {
    if (!isPlayer(this)) return request.apply(this, a);
    asked = this;
    return request.apply(topDoc.documentElement, a);
  }
  function exitFullscreen() { return exit.call(full() ? topDoc : this); }
  function current() {
    if (this === document && full()) return (asked?.isConnected ? asked : player()) || real.call(this);
    return real.call(this);
  }
  const def = (o, k, d) => { try { Object.defineProperty(o, k, { configurable: true, ...d }); } catch { /* not configurable */ } };
  def(EP, 'requestFullscreen', { value: requestFullscreen, writable: true });
  def(DP, 'exitFullscreen', { value: exitFullscreen, writable: true });
  def(DP, 'fullscreenElement', { get: current });
  if ('webkitRequestFullscreen' in EP) {
    for (const k of ['webkitRequestFullscreen', 'webkitRequestFullScreen']) def(EP, k, { value: requestFullscreen, writable: true });
    for (const k of ['webkitExitFullscreen', 'webkitCancelFullScreen']) def(DP, k, { value: exitFullscreen, writable: true });
    for (const k of ['webkitFullscreenElement', 'webkitCurrentFullScreenElement']) def(DP, k, { get: current });
    def(DP, 'webkitIsFullScreen', { get() { return !!current.call(this); } });
  }

  if (window !== window.top) {
    const tell = () => { for (const n of ['fullscreenchange', 'webkitfullscreenchange']) document.dispatchEvent(new Event(n, { bubbles: true })); };
    topDoc.addEventListener('fullscreenchange', tell);
    window.addEventListener('pagehide', () => topDoc.removeEventListener('fullscreenchange', tell));
  }

  // ---------------- Pin the highest quality ----------------
  // Crunchyroll's "highest available" is just "auto" internally and may switch down.
  // content.js turns this on and off via <html data-fc-max> on the top page.
  function findPlayer(v) {
    for (let e = v; e && e !== document.body; e = e.parentElement) {
      const key = Object.keys(e).find((k) => k.startsWith('__reactFiber'));
      for (let f = key && e[key], i = 0; f && i < 60; f = f.return, i++) {
        const queue = [[f.stateNode?.player, 0]], seen = new Set();
        while (queue.length && seen.size < 3000) {
          const [o, depth] = queue.shift();
          if (!o || typeof o !== 'object' || seen.has(o)) continue;
          seen.add(o);
          try { if (typeof o.setVideoQuality === 'function' && typeof o.getAvailableVideoQualities === 'function') return o; } catch { /* continue */ }
          if (depth < 5) for (const k of Object.keys(o)) { try { queue.push([o[k], depth + 1]); } catch { /* continue */ } }
        }
      }
    }
    return null;
  }
  if (scanning) document.addEventListener('finalcut-seek', (e) => {
    const t = +e.detail, p = findPlayer(player()?.querySelector('video'));
    if (t >= 0) try { p?.seek(t); } catch { /* scan.js falls back to the video itself */ }
  });
  let video = null, api = null, pinned = null, tries = 0, relaxUntil = 0, stuckSince = 0;
  setInterval(() => {
    const v = player()?.querySelector('video') || null;
    if (v !== video) { video = v; api = null; pinned = null; tries = 0; stuckSince = 0; }
    if (!v || v.readyState < 1) return;
    const on = scanning || topDoc.documentElement.hasAttribute('data-fc-max');
    if (!on && !pinned) return;
    if (!api) { if (tries++ > 40) return; api = findPlayer(v); if (!api) return; }
    try {
      const now = performance.now();
      // Connection too slow: better automatic for a while than a frozen picture
      const stuck = !v.paused && !v.seeking && v.readyState < 3;
      stuckSince = stuck ? stuckSince || now : 0;
      if (pinned && stuckSince && now - stuckSince > 4000) { relaxUntil = now + 60000; stuckSince = 0; }
      if (!on || now < relaxUntil) {
        if (pinned) { api.setVideoQuality('auto'); pinned = null; }
        return;
      }
      const best = [...api.getAvailableVideoQualities()].sort((a, b) => b.height - a.height || b.bitrate - a.bitrate).at(scanning ? -1 : 0);
      if (best && api.getVideoQuality()?.id !== best.id) { api.setVideoQuality(best.id); pinned = best.id; }
    } catch { api = null; }
  }, 300);
})();
