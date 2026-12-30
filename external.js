// Skip times from the two community databases AniSkip and Anime Skip.
// Asked when the opening or the ending is unknown, when one of them was chosen for an anime, and for
// the comparison in the edit windows. The answers are
// queried live and cached in the browser; nothing from either database is stored in this repository.
(function (root) {
  'use strict';
  const api = root.browser ?? root.chrome;
  const DAY = 86400000;
  const get = async (k) => (await api.storage.local.get(k))[k];
  const set = (k, v) => api.storage.local.set({ [k]: v });

  // ---------------- Which episode is this? ----------------
  // Crunchyroll's structured data holds the broadcast date, AniList the broadcast schedule.
  function pageInfo(doc, id) {
    for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const j = JSON.parse(s.textContent);
        if (j['@type'] !== 'TVEpisode' || !String(j['@id'] || j.url).includes(id)) continue;
        const title = j.partOfSeries?.name || doc.querySelector('.show-title-link')?.textContent || '';
        return { id, title: title.trim(), date: Date.parse(j.datePublished) || 0, number: +j.episodeNumber || 0, season: +j.partOfSeason?.seasonNumber || 0, slug: (String(j['@id'] || j.url).match(/\/watch\/[^/]+\/([^/?#]+)/) || [])[1] || '' };
      } catch { /* not ours */ }
    }
    return null;
  }

  const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

  // -> { mal, anilist, number } or null
  function pickAnime(media, info) {
    const want = norm(info.title);
    const fits = media.filter((m) => m.idMal && want && [m.title.romaji, m.title.english, ...(m.synonyms || [])].some((t) => norm(t).includes(want)));
    let best = null;
    for (const m of fits) for (const n of m.airingSchedule?.nodes || []) {
      const d = Math.abs(n.airingAt * 1000 - info.date);
      if (d <= 1.6 * DAY && (!best || d < best.d)) best = { d, mal: m.idMal, anilist: m.id, name: m.title.romaji, episodes: m.episodes, number: n.episode };
    }
    if (best) { delete best.d; return best; }
    // No schedule (older shows): the only TV series of that name whose run contains the date
    const day = (x) => (x?.year ? Date.UTC(x.year, (x.month || 1) - 1, x.day || 1) : 0);
    const run = fits.filter((m) => m.format === 'TV' && info.date >= day(m.startDate) - 2 * DAY && info.date <= (day(m.endDate) || Infinity) + 2 * DAY);
    if (run.length !== 1 || !info.number || info.number % 1 || (run[0].episodes && info.number > run[0].episodes)) return null;
    return { mal: run[0].idMal, anilist: run[0].id, name: run[0].title.romaji, episodes: run[0].episodes, number: info.number };
  }

  // Several episodes of a series ask at the same time: share the request, forget failures
  const memo = new Map();
  function once(key, make) {
    if (!memo.has(key)) memo.set(key, make().catch((e) => { memo.delete(key); throw e; }));
    return memo.get(key);
  }

  const findAnime = async (series, info) => pickAnime(await once('al:' + series, () => loadAnime(series, info.title)), info);
  async function loadAnime(series, title) {
    const key = 'al:' + series;
    let hit = await get(key);
    if (!hit || Date.now() - hit.at > 7 * DAY) {
      const query = 'query($s:String){Page(perPage:12){media(search:$s,type:ANIME){id idMal format episodes startDate{year month day} endDate{year month day} title{romaji english} synonyms airingSchedule(perPage:50){nodes{episode airingAt}}}}}';
      const r = await fetch('https://graphql.anilist.co', { method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, variables: { s: title } }) });
      if (!r.ok) throw new Error('AniList ' + r.status);
      hit = { at: Date.now(), media: (await r.json()).data.Page.media };
      await set(key, hit);
    }
    return hit.media;
  }

  // ---------------- The two databases ----------------
  // Everything beyond the five main sections ends up in "extras" and is only skipped if switched on.
  const ANISKIP = { op: 'intro', ed: 'credits', recap: 'recap' };
  const ANISKIP_MORE = { 'mixed-op': 'mixedIntro', 'mixed-ed': 'mixedCredits' };
  function fromAniSkip(json) {
    const times = {}, extras = [];
    let length = 0;
    for (const r of json?.results || []) {
      const t = ANISKIP[r.skipType], more = ANISKIP_MORE[r.skipType];
      if (more && r.interval?.endTime - r.interval?.startTime >= 5 && !extras.some((x) => x.kind === more)) { extras.push({ kind: more, start: r.interval.startTime, end: r.interval.endTime, len: r.episodeLength || 0 }); length = r.episodeLength || length; }
      if (!t || times[t] || !(r.interval?.endTime - r.interval?.startTime >= 5)) continue;
      times[t] = { start: r.interval.startTime, end: r.interval.endTime, len: r.episodeLength || 0 };
      length = r.episodeLength || length;
    }
    return Object.keys(times).length || extras.length ? { times, extras: onlyNew(extras, times), length } : null;
  }
  // Sorted by votes on the server, entries voted down are left out; the first one is the best rated
  const aniSkip = (mal, number) => once(`a:${mal}:${number}`, () => askAniSkip(mal, number));
  async function askAniSkip(mal, number) {
    const r = await fetch(`https://api.aniskip.com/v2/skip-times/${mal}/${number}?types[]=op&types[]=ed&types[]=recap&types[]=mixed-op&types[]=mixed-ed&episodeLength=0`, { credentials: 'omit' });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('AniSkip ' + r.status);
    return fromAniSkip(await r.json());
  }

  // A "mixed" entry next to a plain one is the same section
  const onlyNew = (extras, times) => extras.filter((x) => !(x.kind === 'mixedIntro' && times.intro) && !(x.kind === 'mixedCredits' && times.credits));

  const ANIMESKIP = { Intro: 'intro', 'New Intro': 'intro', Credits: 'credits', 'New Credits': 'credits', Recap: 'recap', Preview: 'preview' };
  const ANIMESKIP_MORE = { 'Mixed Intro': 'mixedIntro', 'Mixed Credits': 'mixedCredits', Branding: 'branding', 'Title Card': 'titleCard', Transition: 'transition', Filler: 'filler' };
  // Anime Skip stores points; a section lasts until the next point
  function fromAnimeSkip(ep) {
    const list = [...(ep?.timestamps || [])].sort((a, b) => a.at - b.at), times = {}, extras = [];
    list.forEach((s, i) => {
      const t = ANIMESKIP[s.type?.name], end = list[i + 1]?.at ?? ep.baseDuration ?? 99999;
      const more = ANIMESKIP_MORE[s.type?.name];
      if (more && end - s.at >= 1.5) extras.push({ kind: more, start: s.at, end });
      if (t && times[t] && Math.abs(times[t].end - s.at) < 0.1) times[t].end = end;      // "Credits" followed by "New Credits"
      else if (t && !times[t] && end - s.at >= 5) times[t] = { start: s.at, end };
    });
    return Object.keys(times).length || extras.length ? { times, extras: onlyNew(extras, times), length: ep.baseDuration || 0 } : null;
  }
  function pickEpisode(episodes, info, anime) {
    const slug = (u) => (String(u).match(/crunchyroll\.com\/(?:[a-z-]+\/)?watch\/[^/]+\/([^/?#]+)/i) || [])[1];
    // Some entries also carry links to other episodes. The address most of the links share is the right one.
    const main = (e) => {
      const n = {};
      for (const u of e.urls || []) { const s = slug(u.url); if (s) n[s] = (n[s] || 0) + 1; }
      return Object.entries(n).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
    };
    const list = info.slug ? episodes.filter((e) => !main(e) || main(e) === info.slug) : episodes;
    return list.find((e) => e.urls?.some((u) => u.url.includes('/' + info.id + '/')))
      || (info.slug && list.find((e) => main(e) === info.slug))
      || list.find((e) => +e.absoluteNumber === info.number || (info.season && +e.season === info.season && +e.number === info.number) || (+e.number === anime.number && (!e.season || +e.season === 1) && anime.number === info.number)) || null;
  }
  const animeSkip = async (clientId, anime, info) =>
    fromAnimeSkip(pickEpisode(await once('s:' + anime.anilist + clientId, () => loadShow(clientId, anime, info)), info, anime));
  async function loadShow(clientId, anime, info) {
    const ask = async (query, variables) => {
      const r = await fetch('https://api.anime-skip.com/graphql', { method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json', 'X-Client-ID': clientId }, body: JSON.stringify({ query, variables }) });
      if (!r.ok) throw new Error('Anime Skip ' + r.status);
      const j = await r.json();
      if (j.errors?.length) throw new Error('Anime Skip: ' + j.errors[0].message);
      return j.data || {};
    };
    const key = 'as:' + anime.anilist;
    let hit = await get(key);
    if (!hit || Date.now() - hit.at > 3 * DAY) {
      // The lookup also returns ids that merely start with this one, so the name has to fit as well
      const shows = (await ask('query($i:String!){findShowsByExternalId(service:ANILIST,serviceId:$i){id name}}', { i: String(anime.anilist) })).findShowsByExternalId || [];
      const show = shows.find((s) => norm(anime.name).includes(norm(s.name)) || norm(s.name).includes(norm(info.title)));
      const episodes = show ? (await ask('query($i:ID!){findEpisodesByShowId(showId:$i){season number absoluteNumber baseDuration timestamps{at type{name}} urls{url}}}', { i: show.id })).findEpisodesByShowId || [] : [];
      hit = { at: Date.now(), episodes: episodes.filter((e) => e.timestamps.length) };
      await set(key, hit);
    }
    return hit.episodes;
  }

  // ---------------- Does it fit this video? ----------------
  // Other releases can be cut differently, so everything is compared with Crunchyroll's own times.
  // One matching edge is enough: the databases often count the scene before the opening as part of it.
  // -> shift in seconds, or null when it is another cut
  function shiftFor(found, own) {
    const a = own.start - found.start, b = own.end - found.end;
    if (Math.abs(a) <= 2 || Math.abs(b) <= 2) return 0;      // Crunchyroll only knows whole seconds
    return Math.abs(a - b) <= 3 && Math.abs(a) <= 120 ? (a + b) / 2 : null;
  }
  // -> { times, extras } that fit this video, or null when nothing can be trusted
  function fit(found, site, dur, proven) {
    const known = ['intro', 'credits'].filter((t) => found.times[t] && site[t]).map((t) => ({ t, len: found.times[t].len ?? found.length, shift: shiftFor(found.times[t], site[t]) }));
    const shift = (t, s) => {
      const own = known.find((k) => k.t === t);
      if (own) return own.shift;
      const len = s.len ?? found.length, same = known.filter((k) => Math.abs(k.len - len) <= 1);
      if (same.length) return same.every((k) => k.shift === same[0].shift) ? same[0].shift : null;
      return proven || (len && Math.abs(len - dur) <= 3) ? 0 : null;
    };
    const move = (t, { len, ...s }) => {
      const by = shift(t, { len });
      return by === null ? null : { ...s, start: Math.max(0, s.start + by), end: s.end >= 99999 ? s.end : s.end + by };
    };
    const times = Object.fromEntries(Object.entries(found.times).map(([t, s]) => [t, move(t, s)]).filter(([, s]) => s));
    const extras = found.extras.map((x) => move(x.kind, x)).filter(Boolean);
    return Object.keys(times).length || extras.length ? { times, extras } : null;
  }

  const DBS = ['aniskip', 'animeskip'];
  const NAMES = { aniskip: 'AniSkip', animeskip: 'Anime Skip' };

  // The chosen database first, otherwise the one that knows more episodes of this anime.
  // On a tie AniSkip, because its entries are rated by users.
  function order(choice, cover) {
    if (DBS.includes(choice)) return [choice, ...DBS.filter((d) => d !== choice)];
    return (cover?.animeskip || 0) > (cover?.aniskip || 0) ? ['animeskip', 'aniskip'] : DBS;
  }
  // by = { aniskip: times, animeskip: times } -> { type: { start, end, db } }
  function merge(by, ranking) {
    const out = {};
    for (const db of [...ranking].reverse()) for (const [t, s] of Object.entries(by?.[db] || {})) out[t] = { start: s.start, end: s.end, db };
    return out;
  }
  // Each kind from the first database that has it
  function mergeExtras(extras, ranking) {
    const out = [];
    for (const db of ranking) { const have = new Set(out.map((x) => x.kind)); for (const x of extras?.[db] || []) if (!have.has(x.kind)) out.push({ ...x, db }); }
    return out.sort((a, b) => a.start - b.start);
  }
  const differ = (by) => Object.keys(by.aniskip || {}).some((t) => by.animeskip?.[t] && Math.abs(by.animeskip[t].start - by.aniskip[t].start) + Math.abs(by.animeskip[t].end - by.aniskip[t].end) > 2);

  // How many episodes of this anime does each database know? At most 26, spread over the run.
  async function coverage(anime, info, clientId) {
    const key = 'cov:' + anime.mal, hit = await get(key);
    if (hit && hit.client === !!clientId && Date.now() - hit.at < 14 * DAY) return hit;
    const total = Math.max(anime.episodes || 0, anime.number), step = Math.max(1, total / 26);
    const list = [...new Set(Array.from({ length: Math.min(26, total) }, (_, i) => Math.floor(i * step) + 1))];
    const cover = { at: Date.now(), client: !!clientId, aniskip: 0, animeskip: 0 };
    await pool(list, async (n) => {
      if (await aniSkip(anime.mal, n)) cover.aniskip++;
      if (clientId && await animeSkip(clientId, { ...anime, number: n }, { ...info, id: '-', slug: '', number: info.number + n - anime.number })) cover.animeskip++;
    });
    await set(key, cover);
    return cover;
  }
  // A few requests at a time; AniSkip allows 120 per minute
  async function pool(list, work) {
    const queue = [...list];
    await Promise.all([1, 2, 3].map(async () => { while (queue.length) { await work(queue.shift()); await new Promise((r) => setTimeout(r, 250)); } }));
  }

  // Checks another episode of the anime whose times Crunchyroll knows
  const prove = (series, anime, info) => once('p:' + anime.mal, () => runProof(series, anime, info));
  async function runProof(series, anime, info) {
    const key = 'fit:' + anime.mal, known = await get(key);
    if (known !== undefined) return known;
    const stats = (await get('stat:' + series)) || {}, list = (await get('eps:' + series)) || {};
    let ok = false, tried = 0;
    for (const [id, [start, end]] of Object.entries(stats)) {
      const other = listInfo(list, id);
      if (id === info.id || tried >= 3) continue;
      const a = other.date ? await findAnime(series, { ...other, title: info.title }) : other.number ? { mal: anime.mal, number: anime.number + other.number - info.number } : null;
      if (!a || a.mal !== anime.mal || a.number < 1) continue;
      tried++;
      const f = await aniSkip(a.mal, a.number);
      if (f?.times.intro) { ok = shiftFor(f.times.intro, { start, end }) === 0; break; }
    }
    if (tried) await set(key, ok);
    return ok;
  }

  // What the series page told us about an episode (see listEpisodes in content.js)
  function listInfo(list, id) {
    const m = list.meta?.[id] || {};
    return { id, title: list.title || '', number: +(String(list.episodes?.[id]).match(/^(?:S\d+\s*)?E([\d.]+)/i) || [])[1] || 0, date: m.date || 0, season: +(String(list.episodes?.[id]).match(/^S(\d+)/i) || [])[1] || m.season || 0, slug: m.slug || '' };
  }
  // Broadcast order. The browser's storage does not keep the order of the entries.
  function sortEpisodes(list) {
    const e = Object.keys(list.episodes).map((id) => listInfo(list, id));
    const by = e.every((x) => x.date) ? 'date' : e.every((x) => x.season) ? 'season' : null;
    return e.sort((a, b) => (by && a[by] - b[by]) || a.number - b.number || (a.id < b.id ? -1 : 1)).map((x) => x.id);
  }

  const problems = {};          // database -> last error, for the comparison
  const running = new Map();
  // site: times already known, info: see pageInfo, dur: 0 = unknown
  // -> { by: { aniskip, animeskip }, anime }, only with times that fit this video
  function load(series, info, site, dur) {
    if (!info?.title) return Promise.resolve({ by: {} });
    if (!running.has(info.id)) running.set(info.id, run(series, info, site, dur).finally(() => running.delete(info.id)));
    return running.get(info.id);
  }
  async function run(series, info, site, dur) {
    const key = 'ext:' + info.id, clientId = (await get('animeSkipId')) || '';
    const hit = await get(key);
    if (hit?.v === 2 && hit.client === !!clientId && !(hit.unsure && dur > 0) && Date.now() - hit.at < (Object.keys(hit.by).length ? 14 : 1) * DAY) return hit;
    try {
      const anime = await findAnime(series, info);
      const out = { v: 2, at: Date.now(), client: !!clientId, by: {}, extras: {}, anime };
      if (!anime) { await set(key, out); return out; }
      let failed = false;
      const safe = (p, db) => p.then((x) => { if (db) delete problems[db]; return x; }, (e) => { failed = true; if (db) problems[db] = String(e.message || e); console.debug('[Final Cut]', String(e.message || e)); return null; });
      const found = { aniskip: safe(aniSkip(anime.mal, anime.number), 'aniskip'), animeskip: clientId ? safe(animeSkip(clientId, anime, info), 'animeskip') : null };
      for (const db of DBS) {
        const f = await found[db];
        if (!f) continue;
        let good = fit(f, site, dur, false);
        if (!good && !site.intro && !site.credits && await safe(prove(series, anime, info))) good = fit(f, site, dur, true);
        if (!good) { if (!(dur > 0)) out.unsure = true; continue; }
        out.by[db] = good.times;
        out.extras[db] = good.extras;
      }
      if (!failed) await set(key, out);
      return out;
    } catch (e) { console.debug('[Final Cut]', String(e.message || e)); return hit?.by ? hit : { by: {} }; }
  }
  // The times to use. The databases are only counted when both know the episode and disagree.
  async function choose(found, info, choice) {
    let cover = null;
    if (!choice && found.anime && differ(found.by)) cover = await coverage(found.anime, info, (await get('animeSkipId')) || '').catch(() => null);
    const ranking = order(choice, cover), out = merge(found.by, ranking);
    out.extras = mergeExtras(found.extras, ranking);
    return out;
  }

  root.FCExternal = { DBS, NAMES, problems, load, choose, order, merge, mergeExtras, pool, pageInfo, listInfo, sortEpisodes, pickAnime, fromAniSkip, fromAnimeSkip, pickEpisode, fit };
})(globalThis);
