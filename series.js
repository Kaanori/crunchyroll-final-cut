(async () => {
  'use strict';
  const api = globalThis.browser ?? globalThis.chrome;
  const FC = globalThis.FC, S = globalThis.FCShared, X = globalThis.FCExternal;
  const T = (key, arg) => api.i18n.getMessage(key, arg === undefined ? undefined : [].concat(arg).map(String)) || key;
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

  const ids = X.sortEpisodes(list);
  if (!ids.length) { $('help').textContent = T('noEpisodes'); document.querySelector('.wrap').hidden = true; return; }

  const manual = new Map(), site = new Map(), external = new Map(), extras = new Map(), found = new Map();
  for (const id of ids) manual.set(id, (await get('ep:' + id)) || {});
  for (const id of ids) found.set(id, (await get('det:' + id)) || {});
  const cfg = FC.config(await get('cfg'));
  let choice = (await get('src:' + series)) || null, count = {}, ranking = X.order(choice, null);
  let shared = await S.load(series);

  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  $('head').append(el('th', { textContent: '' }), el('th', { textContent: T('episode') }), ...FC.TYPES.map((t) => el('th', { textContent: T(t) })), el('th', { textContent: T('more') }));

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
  bulk.append(el('td'));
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
      tr.append(el('td', {}, f, el('div', { className: 'cmp' })));
    }
    const more = el('td', { className: 'more' });
    fields.set(id + 'more', more);
    tr.append(more);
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
  // Without times set by hand; undefined = nobody knows
  function automatic(id, t, ext) {
    const s = shared[id] && t in shared[id] ? shared[id][t] : choice && ext[t] ? ext[t] : site.get(id)?.[t] ?? ext[t];
    return s === undefined && found.get(id)[t] ? { ...found.get(id)[t], detected: true } : s;
  }
  function paint(id) {
    const m = manual.get(id), by = external.get(id) || {}, ext = X.merge(by, ranking);
    fields.get(id + 'more')?.replaceChildren(...X.mergeExtras(extras.get(id), ranking).map((x) => el('div', { textContent: `${T(x.kind)} ${FC.fmtRange(x)}`, title: X.NAMES[x.db] + (cfg[x.kind] ? '' : ': ' + T('off')), className: cfg[x.kind] ? '' : 'off' })));
    for (const t of FC.TYPES) {
      const f = fields.get(id + t);
      if (!f) continue;
      const mine = t in m, auto = automatic(id, t, ext);
      if (document.activeElement !== f || !f.classList.contains('bad')) f.value = mine ? FC.fmtRange(m[t]) || T('off') : '';
      f.classList.toggle('mine', mine);
      f.classList.remove('bad');
      f.placeholder = auto ? FC.fmtRange(auto) : auto === null ? T('off') : '–';
      f.title = mine ? T('srcManual') : shared[id] && t in shared[id] ? T('srcShared') : auto ? auto.detected ? T('srcDetected') : auto.db ? X.NAMES[auto.db] : T('srcSite') : T('srcNone');
      // The same section in every source; a click takes that one over
      const all = [['site', site.get(id)?.[t]], ...X.DBS.map((d) => [d, by[d]?.[t]])].filter(([, s]) => s);
      const box = f.parentElement.querySelector('.cmp');
      box.replaceChildren(...(all.some(([d]) => d !== 'site') ? all : []).map(([d, s]) => {
        const used = mine ? m[t] : auto;
        const b = el('button', { type: 'button', className: used && Math.abs(used.start - s.start) < 0.05 && Math.abs(used.end - s.end) < 0.05 ? 'on' : '', textContent: (X.NAMES[d] || 'Crunchyroll') + ' ' + FC.fmtRange(s), title: T('takeOver') });
        b.onclick = async () => { await store(id, t, { start: s.start, end: s.end, ...(X.NAMES[d] ? { from: d } : {}) }); say(T('savedFor', list.episodes[id])); };
        return b;
      }));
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

  // AniSkip and Anime Skip: all episodes at once, to compare and to choose one for this anime
  async function compare() {
    const clientId = await get('animeSkipId');
    $('bar').hidden = false;
    $('srcLabel').textContent = T('chooseSource'); $('cmpLabel').textContent = T('compare');
    $('cmp').onchange = () => document.body.classList.toggle('nocmp', !$('cmp').checked);
    const options = () => {
      ranking = X.order(choice, count);
      $('src').replaceChildren(
        el('option', { value: '', textContent: T('autoSource', X.NAMES[X.order(null, count)[0]]) }),
        ...X.DBS.map((d) => el('option', { value: d, textContent: `${X.NAMES[d]} – ${T('coverage', [count[d] || 0, ids.length])}` })));
      $('src').value = choice || '';
      ids.forEach(paint);
    };
    $('src').onchange = async () => {
      choice = $('src').value || null;
      await api.storage.local.set({ ['src:' + series]: choice });
      options();
      say(T('sourceSaved', $('src').selectedOptions[0].textContent));
    };
    options();
    let done = 0;
    await X.pool(ids, async (id) => {
      const { by, extras: ex } = await X.load(series, X.listInfo(list, id), site.get(id) || {}, 0);
      external.set(id, by); extras.set(id, ex);
      for (const d of X.DBS) if (by[d]) count[d] = (count[d] || 0) + 1;
      $('state').textContent = T('comparing', [++done, ids.length]);
      paint(id);
    });
    options();
    const bad = X.DBS.filter((d) => X.problems[d]).map((d) => T('sourceFailed', X.NAMES[d]));
    if (!clientId) bad.push(T('noClientId'));
    $('state').textContent = bad.join(' ') || (ids.every((id) => list.meta?.[id]?.date) ? '' : T('openSeriesAgain'));
  }
  if (cfg.external) await compare();

  // Openings and endings nobody knows: find them by their sound (scan.js, in a tab on Crunchyroll)
  const missing = (t) => ids.filter((id) => checks.get(id).checked && !(t in manual.get(id)) && automatic(id, t, X.merge(external.get(id) || {}, ranking)) === undefined);
  function offer() {
    const n = new Set([...missing('intro'), ...missing('credits')]).size;
    $('detect').hidden = !n;
    $('detect').textContent = T('detect', n);
  }
  $('detect').onclick = async () => {
    if (ids.length < 2) return say(T('detectNeedsTwo'));
    const targets = { intro: missing('intro'), credits: missing('credits') }, listen = { intro: new Set(), credits: new Set() };
    for (const t of ['intro', 'credits']) {
      if (!targets[t].length) continue;
      for (const id of targets[t]) listen[t].add(id);
      // Few gaps: neighbouring episodes to compare with, best those whose times are known
      const near = ids.filter((id) => !listen[t].has(id)).map((id) => ({ id, d: Math.min(...targets[t].map((x) => Math.abs(ids.indexOf(x) - ids.indexOf(id)))) })).sort((a, b) => a.d - b.d);
      while (near.length && listen[t].size < 4) listen[t].add(near.shift().id);
    }
    const known = (id, t) => { const s = manual.get(id)[t] || automatic(id, t, X.merge(external.get(id) || {}, ranking)); return s && !s.detected ? { start: s.start, end: s.end } : null; };
    const items = ids.filter((id) => listen.intro.has(id) || listen.credits.has(id)).map((id) => ({ id, name: list.episodes[id], intro: listen.intro.has(id), credits: listen.credits.has(id), known: { intro: known(id, 'intro'), credits: known(id, 'credits') } }));
    await api.storage.local.set({ job: { at: Date.now(), series, title: list.title, items, targets } });
    window.open('https://www.crunchyroll.com/series/' + series, '_blank', 'noopener');
    say(T('detectOpened'));
  };
  api.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local') return;
    for (const [k, c] of Object.entries(ch)) if (k.startsWith('det:') && found.has(k.slice(4))) { found.set(k.slice(4), c.newValue || {}); paint(k.slice(4)); offer(); }
  });
  $('rows').addEventListener('change', () => setTimeout(offer, 200));
  offer();

  $('reload').onclick = async () => {
    await api.storage.local.remove('shared:' + series);
    shared = await S.load(series);
    ids.forEach(paint);
    say(T('sharedLoaded', Object.keys(shared).length));
  };
  $('share').onclick = async () => {
    const mine = {};
    // Times taken over from another database stay private: it has no licence for passing them on
    for (const id of ids) { const own = Object.entries(manual.get(id)).filter(([, s]) => !s?.from); if (own.length) mine[id] = Object.fromEntries(own); }
    if (!Object.keys(mine).length) return say(T('noTimes'));
    const s = S.submission(series, list.title, mine);
    if (s.copy) { try { await navigator.clipboard.writeText(s.text); say(T('copied')); } catch { return say(T('copyFailed')); } }
    window.open(s.url, '_blank', 'noopener');
  };
})();
