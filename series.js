(async () => {
  'use strict';
  const api = globalThis.browser ?? globalThis.chrome;
  const FC = globalThis.FC, S = globalThis.FCShared;
  const T = (key, arg) => api.i18n.getMessage(key, arg === undefined ? undefined : String(arg)) || key;
  const $ = (id) => document.getElementById(id);
  const series = new URLSearchParams(location.search).get('id') || '';
  if (!S.isId(series)) return;
  const get = async (k) => (await api.storage.local.get(k))[k];
  const say = (t) => { $('msg').textContent = t; };

  document.documentElement.lang = api.i18n.getUILanguage();
  const list = (await get('eps:' + series)) || { title: '', episodes: {} };
  document.title = list.title || 'Final Cut';
  $('title').textContent = list.title || T('allEpisodes');
  $('help').textContent = T('seriesHelp');
  $('share').textContent = T('share'); $('reload').textContent = T('reloadShared');

  const ids = Object.keys(list.episodes);
  if (!ids.length) { $('help').textContent = T('noEpisodes'); document.querySelector('.wrap').hidden = true; return; }

  const manual = new Map(), site = new Map(), external = new Map();
  for (const id of ids) manual.set(id, (await get('ep:' + id)) || {});
  for (const id of ids) external.set(id, (await get('ext:' + id))?.times);
  let shared = await S.load(series);

  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  $('head').append(el('th', { textContent: '' }), el('th', { textContent: T('episode') }), ...FC.TYPES.map((t) => el('th', { textContent: T(t) })));

  const checks = new Map(), fields = new Map();
  const field = (label) => el('input', { type: 'text', spellcheck: false, ariaLabel: label });

  // First row: fill a column for all ticked episodes at once
  const every = el('input', { type: 'checkbox', checked: true, ariaLabel: T('selectAll') });
  every.onchange = () => { for (const c of checks.values()) c.checked = every.checked; };
  const bulk = el('tr', { className: 'all' }, el('td', {}, every), el('td', { textContent: T('setAll') }));
  for (const t of FC.TYPES) {
    const f = field(T('setAll') + ': ' + T(t));
    f.onchange = async () => {
      const v = FC.parseRange(f.value, t);
      f.classList.toggle('bad', v === undefined);
      if (v === undefined) return say(T('badRangeFormat'));
      let n = 0;
      for (const id of ids) if (checks.get(id).checked) { await store(id, t, v); n++; }
      f.value = '';
      say(T('savedCount', n));
    };
    bulk.append(el('td', {}, f));
  }
  $('rows').append(bulk);

  for (const id of ids) {
    const c = el('input', { type: 'checkbox', checked: true, ariaLabel: list.episodes[id] });
    checks.set(id, c);
    const tr = el('tr', {}, el('td', {}, c), el('td', { className: 't', textContent: list.episodes[id], title: list.episodes[id] }));
    for (const t of FC.TYPES) {
      const f = field(list.episodes[id] + ': ' + T(t));
      fields.set(id + t, f);
      f.onchange = async () => {
        const v = FC.parseRange(f.value, t);
        f.classList.toggle('bad', v === undefined);
        if (v === undefined) return say(T('badRangeFormat'));
        await store(id, t, v);
        say(T('savedFor', list.episodes[id]));
      };
      tr.append(el('td', {}, f));
    }
    $('rows').append(tr);
    paint(id);
  }

  // undefined times = automatic, null = do not skip
  async function store(id, type, v) {
    const m = { ...((await get('ep:' + id)) || {}) };
    if (v === '') delete m[type]; else m[type] = v;
    manual.set(id, m);
    if (Object.keys(m).length) await api.storage.local.set({ ['ep:' + id]: m }); else await api.storage.local.remove('ep:' + id);
    paint(id);
  }
  function paint(id) {
    const m = manual.get(id), ext = external.get(id) || {};
    for (const t of FC.TYPES) {
      const f = fields.get(id + t);
      if (!f) continue;
      const mine = t in m, auto = shared[id] && t in shared[id] ? shared[id][t] : site.get(id)?.[t] ?? ext[t];
      if (document.activeElement !== f || !f.classList.contains('bad')) f.value = mine ? FC.fmtRange(m[t]) || T('off') : '';
      f.classList.toggle('mine', mine);
      f.classList.remove('bad');
      f.placeholder = auto ? FC.fmtRange(auto) : auto === null ? T('off') : '–';
      f.title = mine ? T('srcManual') : shared[id] && t in shared[id] ? T('srcShared') : auto ? T(site.get(id)?.[t] ? 'srcSite' : 'srcExternal') : T('srcNone');
    }
  }

  // Crunchyroll's own times, a few at a time
  const queue = [...ids];
  await Promise.all([1, 2, 3, 4].map(async () => {
    for (let id; (id = queue.shift());) {
      try {
        const r = await fetch(`https://static.crunchyroll.com/skip-events/production/${id}.json`, { credentials: 'omit' });
        if (r.ok) { site.set(id, FC.parseSite(await r.json())); paint(id); }
      } catch { /* no times */ }
    }
  }));

  $('reload').onclick = async () => {
    await api.storage.local.remove('shared:' + series);
    shared = await S.load(series);
    ids.forEach(paint);
    say(T('sharedLoaded', Object.keys(shared).length));
  };
  $('share').onclick = async () => {
    const mine = {};
    for (const id of ids) if (Object.keys(manual.get(id)).length) mine[id] = manual.get(id);
    if (!Object.keys(mine).length) return say(T('noTimes'));
    const s = S.submission(series, list.title, mine);
    if (s.copy) { try { await navigator.clipboard.writeText(s.text); say(T('copied')); } catch { return say(T('copyFailed')); } }
    window.open(s.url, '_blank', 'noopener');
  };
})();
