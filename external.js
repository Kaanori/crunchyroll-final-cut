// Skip times from the two community databases AniSkip and Anime Skip.
// Only asked when Crunchyroll and the shared times lack the opening or the ending. The answers are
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
        return { id, title: title.trim(), date: Date.parse(j.datePublished) || 0, number: +j.episodeNumber || 0, slug: (String(j['@id'] || j.url).match(/\/watch\/[^/]+\/([^/?#]+)/) || [])[1] || '' };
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
      if (d <= 1.6 * DAY && (!best || d < best.d)) best = { d, mal: m.idMal, anilist: m.id, name: m.title.romaji, number: n.episode };
    }
    if (best) { delete best.d; return best; }
    // No schedule (older shows): the only TV series of that name whose run contains the date
    const day = (x) => (x?.year ? Date.UTC(x.year, (x.month || 1) - 1, x.day || 1) : 0);
    const run = fits.filter((m) => m.format === 'TV' && info.date >= day(m.startDate) - 2 * DAY && info.date <= (day(m.endDate) || Infinity) + 2 * DAY);
    if (run.length !== 1 || !info.number || (run[0].episodes && info.number > run[0].episodes)) return null;
    return { mal: run[0].idMal, anilist: run[0].id, name: run[0].title.romaji, number: info.number };
  }

  async function findAnime(series, info) {
    const key = 'al:' + series;
    let hit = await get(key);
    if (!hit || Date.now() - hit.at > 7 * DAY) {
      const query = 'query($s:String){Page(perPage:12){media(search:$s,type:ANIME){id idMal format episodes startDate{year month day} endDate{year month day} title{romaji english} synonyms airingSchedule(perPage:50){nodes{episode airingAt}}}}}';
      const r = await fetch('https://graphql.anilist.co', { method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, variables: { s: info.title } }) });
      if (!r.ok) throw new Error('AniList ' + r.status);
      hit = { at: Date.now(), media: (await r.json()).data.Page.media };
      await set(key, hit);
    }
    return pickAnime(hit.media, info);
  }

  // ---------------- The two databases ----------------
  // "mixed" sections contain story under the song, so they are left out on purpose.
  const ANISKIP = { op: 'intro', ed: 'credits', recap: 'recap' };
  function fromAniSkip(json) {
    const times = {};
    let length = 0;
    for (const r of json?.results || []) {
      const t = ANISKIP[r.skipType];
      if (!t || times[t] || !(r.interval?.endTime - r.interval?.startTime >= 5)) continue;
      times[t] = { start: r.interval.startTime, end: r.interval.endTime };
      length = r.episodeLength || length;
    }
    return Object.keys(times).length ? { times, length } : null;
  }
  async function aniSkip(mal, number) {
    const r = await fetch(`https://api.aniskip.com/v2/skip-times/${mal}/${number}?types[]=op&types[]=ed&types[]=recap&episodeLength=0`, { credentials: 'omit' });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('AniSkip ' + r.status);
    return fromAniSkip(await r.json());
  }

  const ANIMESKIP = { Intro: 'intro', 'New Intro': 'intro', Credits: 'credits', 'New Credits': 'credits', Recap: 'recap', Preview: 'preview' };
  // Anime Skip stores points; a section lasts until the next point
  function fromAnimeSkip(ep) {
    const list = [...(ep?.timestamps || [])].sort((a, b) => a.at - b.at), times = {};
    list.forEach((s, i) => {
      const t = ANIMESKIP[s.type?.name], end = list[i + 1]?.at ?? ep.baseDuration ?? 99999;
      if (t && !times[t] && end - s.at >= 5) times[t] = { start: s.at, end };
    });
    return Object.keys(times).length ? { times, length: ep.baseDuration || 0 } : null;
  }
  function pickEpisode(episodes, info, anime) {
    const slug = (u) => (String(u).match(/crunchyroll\.com\/(?:[a-z-]+\/)?watch\/[^/]+\/([^/?#]+)/i) || [])[1];
    return episodes.find((e) => e.urls?.some((u) => u.url.includes('/' + info.id + '/')))
      || (info.slug && episodes.find((e) => e.urls?.some((u) => slug(u.url) === info.slug)))
      || episodes.find((e) => +e.absoluteNumber === info.number || (+e.number === anime.number && (!e.season || +e.season === 1) && anime.number === info.number)) || null;
  }
  async function animeSkip(clientId, anime, info) {
    const ask = async (query, variables) => {
      const r = await fetch('https://api.anime-skip.com/graphql', { method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json', 'X-Client-ID': clientId }, body: JSON.stringify({ query, variables }) });
      if (!r.ok) throw new Error('Anime Skip ' + r.status);
      return (await r.json()).data || {};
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
    return fromAnimeSkip(pickEpisode(hit.episodes, info, anime));
  }

  // ---------------- Does it fit this video? ----------------
  // Other releases can be cut differently. Compare with Crunchyroll's own times and shift if needed.
  // -> shift in seconds, or null when it cannot be trusted
  function fit(found, site, dur, proven) {
    const diffs = ['intro', 'credits'].filter((t) => found.times[t] && site[t]).map((t) => site[t].start - found.times[t].start);
    if (diffs.length) {
      if (Math.max(...diffs) - Math.min(...diffs) > 3 || Math.abs(diffs[0]) > 120) return null;
      return Math.abs(diffs[0]) < 0.5 ? 0 : diffs[0];
    }
    if (proven || (found.length && Math.abs(found.length - dur) <= 3)) return 0;
    return null;
  }

  // Both sources agree -> take AniSkip's exact interval; only one knows it -> take that; they disagree -> neither
  function merge(a, b) {
    const out = {};
    for (const t of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) {
      const x = a?.[t], y = b?.[t];
      if (x && y && Math.abs(x.start - y.start) > 6) continue;
      out[t] = x || y;
    }
    return out;
  }

  // Checks another episode of the series whose times Crunchyroll knows
  async function prove(series, anime, info) {
    const key = 'fit:' + anime.mal, known = await get(key);
    if (known !== undefined) return known;
    const stats = (await get('stat:' + series)) || {}, names = ((await get('eps:' + series)) || {}).episodes || {};
    let ok = false, tried = 0;
    for (const [id, [start]] of Object.entries(stats)) {
      const n = +(String(names[id]).match(/^E(\d+)\s*[-–]/i) || [])[1], number = anime.number + n - info.number;
      if (!n || id === info.id || number < 1 || tried >= 3) continue;
      tried++;
      const f = await aniSkip(anime.mal, number);
      if (f?.times.intro) { ok = Math.abs(f.times.intro.start - start) <= 4; break; }
    }
    if (tried) await set(key, ok);
    return ok;
  }

  const running = new Map();
  // site: times already known, info: see pageInfo
  function load(series, info, site, dur) {
    if (!info || !info.title || !(dur > 0)) return Promise.resolve({});
    if (!running.has(info.id)) running.set(info.id, run(series, info, site, dur).finally(() => running.delete(info.id)));
    return running.get(info.id);
  }
  async function run(series, info, site, dur) {
    const key = 'ext:' + info.id, clientId = (await get('animeSkipId')) || '';
    const hit = await get(key);
    if (hit && hit.client === !!clientId && Date.now() - hit.at < (Object.keys(hit.times).length ? 14 : 1) * DAY) return hit.times;
    try {
      const anime = await findAnime(series, info);
      if (!anime) { await set(key, { at: Date.now(), client: !!clientId, times: {} }); return {}; }
      let failed = false;
      const safe = (p) => p.catch((e) => { failed = true; console.debug('[Final Cut]', String(e.message || e)); return null; });
      const [a, b] = await Promise.all([safe(aniSkip(anime.mal, anime.number)), clientId ? safe(animeSkip(clientId, anime, info)) : null]);
      const usable = async (f) => {
        if (!f) return null;
        let shift = fit(f, site, dur, false);
        if (shift === null && !site.intro && !site.credits && await safe(prove(series, anime, info))) shift = fit(f, site, dur, true);
        return shift === null ? null : Object.fromEntries(Object.entries(f.times).map(([t, s]) => [t, { start: Math.max(0, s.start + shift), end: s.end >= 99999 ? s.end : s.end + shift }]));
      };
      const times = merge(await usable(a), await usable(b));
      if (!failed || Object.keys(times).length) await set(key, { at: Date.now(), client: !!clientId, times });
      return times;
    } catch (e) { console.debug('[Final Cut]', String(e.message || e)); return hit ? hit.times : {}; }
  }

  root.FCExternal = { load, pageInfo, pickAnime, fromAniSkip, fromAnimeSkip, pickEpisode, fit, merge };
})(globalThis);
