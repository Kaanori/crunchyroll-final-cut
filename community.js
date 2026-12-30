// Shared skip times from the GitHub repository. Read-only: only numbers are taken from the files.
(function (root) {
  'use strict';
  const api = root.browser ?? root.chrome;
  const REPO = 'Kaanori/crunchyroll-final-cut';
  const RAW = `https://raw.githubusercontent.com/${REPO}/main/data/series/`;
  const MAX_AGE = 6 * 3600 * 1000;
  const isId = (s) => /^G[0-9A-Z]{6,14}$/.test(s);

  // { "Gxxx": { "intro": [41, 131], "recap": null } }  ->  { Gxxx: { intro: { start, end }, recap: null } }
  function clean(json) {
    const out = {};
    for (const [id, times] of Object.entries((json && json.episodes) || {})) {
      if (!isId(id) || !times || typeof times !== 'object') continue;
      const e = {};
      for (const t of root.FC.TYPES) {
        const v = times[t];
        if (v === null) e[t] = null;
        else if (Array.isArray(v) && v.length === 2 && v.every((n) => Number.isFinite(n) && n >= 0 && n < 100000) && v[1] > v[0]) e[t] = { start: v[0], end: v[1] };
      }
      if (Object.keys(e).length) out[id] = e;
    }
    return out;
  }

  async function load(series) {
    if (!isId(series)) return {};
    const key = 'shared:' + series;
    const hit = (await api.storage.local.get(key))[key];
    if (hit && Date.now() - hit.at < MAX_AGE) return hit.data;
    try {
      const r = await fetch(RAW + series + '.json', { credentials: 'omit' });
      if (!r.ok && r.status !== 404) throw new Error(r.status);
      const data = r.ok ? clean(await r.json()) : {};
      await api.storage.local.set({ [key]: { at: Date.now(), data } });
      return data;
    } catch { return hit ? hit.data : {}; }
  }

  // Opens a prefilled GitHub issue; a workflow in the repository checks it and adds the times.
  function submission(series, title, episodes) {
    const body = {};
    for (const [id, times] of Object.entries(episodes)) {
      body[id] = {};
      for (const [t, s] of Object.entries(times)) body[id][t] = s ? [s.start, Math.min(s.end, 99999)] : null;
    }
    const json = JSON.stringify({ series, title, episodes: body });
    const url = (text) => `https://github.com/${REPO}/issues/new?` + new URLSearchParams({ title: `[times] ${title || series}`, body: text });
    const text = 'Skip times shared from the extension.\n\n```json\n' + json + '\n```\n';
    const full = url(text);
    return { text, url: full.length < 7500 ? full : url('Please paste the copied times here (Ctrl+V).\n'), copy: full.length >= 7500 };
  }

  root.FCShared = { load, clean, submission, isId, REPO };
})(globalThis);
