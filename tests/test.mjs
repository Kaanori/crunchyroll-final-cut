// node --test tests/test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import '../logic.js';
import '../community.js';
import { parse, merge } from '../.github/scripts/merge-times.mjs';
const { FC, FCShared } = globalThis;
const cfg = FC.DEFAULTS;

test('priority: own > shared > Crunchyroll', () => {
  const site = { intro: { start: 41, end: 131 } }, shared = { intro: { start: 40, end: 130 } };
  assert.equal(FC.resolve({ site, dur: 1430, cfg }).intro.source, 'site');
  assert.equal(FC.resolve({ site, shared, dur: 1430, cfg }).intro.seg.start, 40);
  assert.equal(FC.resolve({ site, shared, manual: { intro: null }, dur: 1430, cfg }).intro.seg, null);
  assert.equal(FC.resolve({ site, shared: { intro: null }, dur: 1430, cfg }).intro.seg, null);
});
test('ending of a template counts from the end', () => {
  const template = { credits: FC.toTemplate('credits', { start: 1300, end: 1390 }, 1420) };
  assert.equal(FC.resolve({ template, dur: 1480, cfg }).credits.seg.start, 1360);
});
test('prologue pattern', () => {
  const stats = { a: [41, 131], b: [41, 131], c: [41, 131], d: [41, 131], e: [213, 303] };
  const pattern = FC.findPattern(stats);
  const r = (s, e) => FC.headSegments(FC.resolve({ site: { intro: { start: s, end: e } }, pattern, dur: 1430, cfg }), cfg, false)[0].start;
  assert.equal(r(41, 131), 0);
  assert.equal(r(213, 303), 213);
  assert.equal(FC.findPattern({ a: [203, 293], b: [44, 134], c: [30, 120] }), null);
});
test('ranges', () => {
  assert.deepEqual(FC.parseRange('0:46-1:27', 'prolog'), { start: 46, end: 87 });
  assert.deepEqual(FC.parseRange('22:12-', 'credits'), { start: 1332, end: 99999 });
  assert.equal(FC.fmtRange({ start: 1332, end: 99999 }), '22:12-');
  assert.equal(FC.parseRange('off', 'intro'), null);
  assert.equal(FC.parseRange('', 'intro'), '');
  for (const bad of ['x', '1:30', '2:00-1:00', '5:00-']) assert.equal(FC.parseRange(bad, 'intro'), undefined);
});
test('submission round trip', () => {
  const s = FCShared.submission('G79H23Z8P', 'Test', { G4VUQVQ8W: { prolog: { start: 46, end: 87 }, recap: null } });
  const add = parse(new URL(s.url).searchParams.get('body'));
  assert.deepEqual(add.episodes, { G4VUQVQ8W: { prolog: [46, 87], recap: null } });
  assert.deepEqual(FCShared.clean(merge(null, add)).G4VUQVQ8W, { prolog: { start: 46, end: 87 }, recap: null });
});
test('bad submissions are rejected', () => {
  const b = (o) => '```json\n' + JSON.stringify(o) + '\n```';
  for (const bad of ['', '```json\n{\n```', b({ series: '../../x', episodes: {} }), b({ series: 'G79H23Z8P', episodes: { '__proto__x': {} } }),
    b({ series: 'G79H23Z8P', episodes: { G4VUQVQ8W: { intro: ['a', 2] } } }), b({ series: 'G79H23Z8P', episodes: { G4VUQVQ8W: { evil: [1, 9] } } })]) assert.throws(() => parse(bad));
});

import '../external.js';
const X = globalThis.FCExternal;
const nodes = (first, n) => Array.from({ length: n }, (_, i) => ({ episode: i + 1, airingAt: Date.parse(first) / 1000 + i * 604800 }));
const media = [
  { id: 151970, idMal: 52347, format: 'TV', episodes: 25, title: { romaji: 'Shangri-La Frontier' }, airingSchedule: { nodes: nodes('2023-10-01T08:00Z', 25) } },
  { id: 176508, idMal: 58572, format: 'TV', episodes: 25, title: { romaji: 'Shangri-La Frontier 2nd Season' }, airingSchedule: { nodes: nodes('2024-10-13T08:00Z', 25) } },
  { id: 1, idMal: 9, format: 'TV', episodes: 12, title: { romaji: 'Something else' }, airingSchedule: { nodes: nodes('2023-10-01T09:00Z', 12) } }];
test('episode is found by broadcast date, across seasons', () => {
  const f = (date, number) => X.pickAnime(media, { title: 'Shangri-La Frontier', date: Date.parse(date), number });
  assert.deepEqual([f('2023-12-17', 12).mal, f('2023-12-17', 12).number], [52347, 12]);
  assert.deepEqual([f('2024-10-20', 27).mal, f('2024-10-20', 27).number], [58572, 2]);
  assert.equal(f('2020-01-01', 1), null);
});
// Real answer for episode 5; Crunchyroll says 41-131 and 1332-1422
const five = X.fromAniSkip({ results: [{ interval: { startTime: 42.186, endTime: 132.143 }, skipType: 'op', episodeLength: 1604.71 }, { interval: { startTime: 1333.375, endTime: 1422.125 }, skipType: 'ed', episodeLength: 1603.94 }, { interval: { startTime: 1, endTime: 30 }, skipType: 'mixed-op' }] });
const cr = (intro, credits) => ({ ...(intro && { intro: { start: intro[0], end: intro[1] } }), ...(credits && { credits: { start: credits[0], end: credits[1] } }) });
test('times are fitted to this release', () => {
  const s = (x) => x && Object.fromEntries(Object.entries(x.times).map(([k, v]) => [k, Math.round(v.start)]));
  assert.deepEqual(s(X.fit(five, cr([41, 131], [1332, 1422]), 1431)), { intro: 42, credits: 1333 }, 'rounding only');
  assert.deepEqual(s(X.fit(five, cr([36, 126]), 1431)), { intro: 36, credits: 1327 }, 'cut differently');
  assert.deepEqual(s(X.fit(five, cr([41, 131], [1200, 1290]), 1431)), { intro: 42 }, 'only the part that fits');
  assert.equal(X.fit(five, {}, 1431), null, 'different length, nothing to compare');
  assert.deepEqual(s(X.fit(five, {}, 1604)), { intro: 42, credits: 1333 });
  assert.deepEqual(s(X.fit(five, {}, 1431, true)), { intro: 42, credits: 1333 }, 'proven by another episode');
  // Episode 4: the scene before the opening counts as opening there; Crunchyroll says 41-131
  const four = X.fromAniSkip({ results: [[0, 132, 'op'], [1274, 1363, 'ed'], [0, 131, 'mixed-op']].map(([startTime, endTime, skipType]) => ({ interval: { startTime, endTime }, skipType, episodeLength: 1431 })) });
  assert.deepEqual([s(X.fit(four, cr([41, 131], [1274, 1364]), 1431)), four.extras], [{ intro: 0, credits: 1274 }, []]);
});
test('entries with links to other episodes', () => {
  const u = (id, slug) => ({ url: `https://www.crunchyroll.com/watch/${id}/${slug}` });
  const eps = [{ number: '13', season: '1', urls: [u('GG1U2NK32', 'only-resentments'), u('G7PU41KK2', 'squish'), u('GQJUGV7W4', 'only-resentments')] }];
  assert.equal(X.pickEpisode(eps, { id: 'GX', slug: 'squish', number: 14 }, { number: 14 }), null);
  assert.equal(X.pickEpisode(eps, { id: 'GY', slug: 'only-resentments', number: 13 }, { number: 13 }), eps[0]);
  assert.equal(X.pickEpisode(eps, { id: 'GZ', slug: 'other', number: 13 }, { number: 13 }), null);
});
test('Anime Skip points become sections, episode found by address', () => {
  const eps = [{ number: '22', season: '1', baseDuration: 1520.3, timestamps: [{ at: 42, type: { name: 'Intro' } }, { at: 1, type: { name: 'Recap' } }, { at: 131, type: { name: 'Must Watch' } }, { at: 1317, type: { name: 'Credits' } }, { at: 1407, type: { name: 'Canon' } }], urls: [{ url: 'https://www.crunchyroll.com/watch/GG1U2NZ45/the-walking-air-purifier' }] }];
  const e = X.pickEpisode(eps, { id: 'GX9UQWWKD', slug: 'the-walking-air-purifier', number: 22 }, { number: 22 });
  assert.deepEqual(X.fromAnimeSkip(e).times, { recap: { start: 1, end: 42 }, intro: { start: 42, end: 131 }, credits: { start: 1317, end: 1407 } });
  assert.equal(X.pickEpisode(eps, { id: 'GXXXXXXXX', slug: 'other', number: 3 }, { number: 3 }), null);
});
test('chosen database first, otherwise the larger one', () => {
  const by = { aniskip: { intro: { start: 41, end: 131 } }, animeskip: { intro: { start: 90, end: 180 }, credits: { start: 1317, end: 1407 } } };
  assert.deepEqual(X.order(null, { aniskip: 25, animeskip: 7 }), ['aniskip', 'animeskip']);
  assert.deepEqual(X.order(null, { aniskip: 3, animeskip: 7 }), ['animeskip', 'aniskip']);
  assert.deepEqual(X.order('animeskip', { aniskip: 25 }), ['animeskip', 'aniskip']);
  const m = X.merge(by, X.order(null, {}));
  assert.deepEqual([m.intro.start, m.intro.db, m.credits.db], [41, 'aniskip', 'animeskip']);
  assert.equal(X.merge(by, X.order('animeskip')).intro.start, 90);
  const cfg = FC.config({}), base = { manual: null, shared: null, site: { intro: { start: 40, end: 130 } }, external: m, dur: 1431, cfg };
  assert.equal(FC.resolve(base).intro.source, 'site');
  assert.equal(FC.resolve(base).credits.source, 'animeskip');
  assert.equal(FC.resolve({ ...base, externalFirst: true }).intro.source, 'aniskip');
});
test('episodes are sorted', () => {
  const list = { title: 'x', episodes: { GC: 'E21 - c', GA: 'E5 - a', GB: 'E14.5 - b', GD: 'S1 E1 - d' } };
  assert.deepEqual(X.sortEpisodes(list), ['GD', 'GA', 'GB', 'GC']);
  const two = { episodes: { A: 'E1 - s2', B: 'E2 - s1', C: 'E1 - s1' }, meta: { A: { date: 30 }, B: { date: 20 }, C: { date: 10 } } };
  assert.deepEqual(X.sortEpisodes(two), ['C', 'B', 'A']);
});
test('more sections', () => {
  const f = X.fromAnimeSkip({ baseDuration: 1500, timestamps: [[0, 'Branding'], [5, 'Canon'], [60, 'Intro'], [150, 'Title Card'], [155, 'Must Watch'], [700, 'Transition'], [706, 'Canon'], [1300, 'Mixed Credits']].map(([at, name]) => ({ at, type: { name } })) });
  assert.deepEqual(f.extras.map((x) => x.kind), ['branding', 'titleCard', 'transition', 'mixedCredits']);
  const ext = { ...f.times, extras: f.extras }, run = (c) => { const cfg = FC.config(c), r = FC.resolve({ site: {}, external: ext, dur: 1500, cfg }); return [FC.headSegments(r, cfg, false).map((s) => [s.type, s.start, s.end]), !!r.credits.seg]; };
  assert.deepEqual(run({}), [[['branding@0', 0, 5], ['intro', 60, 150]], false]);
  assert.deepEqual(run({ titleCard: true, transition: true, mixedCredits: true }), [[['branding@0', 0, 5], ['intro+titleCard@150', 60, 155], ['transition@700', 700, 706]], true]);
  assert.deepEqual(run({ external: false }), [[], false]);
});

import '../detect.js';
const D = globalThis.FCDetect;
test('the same song is found at different positions', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const sound = (sec) => Array.from({ length: sec / D.BIN }, () => Array.from({ length: D.BANDS }, () => -60 + 30 * rnd()));
  const noisy = (rows) => rows.map((r) => r.map((x) => x + 14 * (rnd() - 0.5)));
  const song = sound(90), at = [41, 0, 213.5, 81], eps = at.map((t) => { const r = sound(390); r.splice(t / D.BIN, song.length, ...noisy(song)); return D.normalise({ ...r }); });
  for (const [i, t] of at.entries()) {
    const seg = D.decide(eps.map((e, k) => (k === i ? null : D.match(eps[i], e, 30))));
    assert.ok(Math.abs(seg.start - t) <= 1 && Math.abs(seg.end - t - 90) <= 1, JSON.stringify([t, seg]));
  }
  // The other episode's known times give the exact edges
  assert.deepEqual(D.decide([{ ...D.match(eps[0], eps[3], 30), known: { start: 81, end: 171 } }]), { start: 41, end: 131, votes: 1 });
  assert.equal(D.match(D.normalise({ ...sound(390) }), D.normalise({ ...sound(390) }), 30), null, 'nothing in common');
  const quiet = () => D.normalise({ ...Array.from({ length: 800 }, () => new Array(D.BANDS).fill(-100)) });
  assert.equal(D.match(quiet(), quiet(), 30), null, 'silence is not a song');
});
test('detected times only fill gaps', () => {
  const cfg = FC.config({}), detected = { intro: { start: 41, end: 131 } };
  assert.equal(FC.resolve({ site: {}, detected, dur: 1431, cfg }).intro.source, 'detected');
  assert.equal(FC.resolve({ site: { intro: { start: 0, end: 90 } }, detected, dur: 1431, cfg }).intro.source, 'site');
});
test('detection decides between contradicting matches', () => {
  // Mob Psycho 100, episode 3: with episode 4 the sound stays the same for 20 s after the opening
  assert.deepEqual(D.decide([{ a: [41.5, 130.5], b: [62, 151], score: 0.9 }, { a: [38.5, 153.8], b: [54.5, 169.8], score: 0.85 }]), { start: 41.5, end: 130.5, votes: 2 });
  // Episode 2: a weak chance match must not hide the clear one
  assert.deepEqual(D.decide([{ a: [1130, 1250], b: [1, 2], score: 0.55 }, { a: [1329.5, 1421.3], b: [3, 4], score: 0.9 }]), { start: 1329.5, end: 1421.3, votes: 1 });
  assert.equal(D.decide([{ a: [1324, 1350.5], b: [1132.5, 1159], score: 0.64 }]), null, 'background music');
});
test('measured on Crunchyroll: Mob Psycho 100, episodes 2, 4 and 5', () => {
  const m = (...l) => D.decide(l.map(([a, b, score]) => ({ a: [a, b], b: [0, 1], score })));
  const near = (x, [a, b]) => assert.ok(Math.abs(x.start - a) <= 4.5 && Math.abs(x.end - b) <= 2, JSON.stringify([x, a, b]));
  near(m([56, 146.3, 0.913], [54.5, 169.8, 0.854], [56, 152.5, 0.759]), [57, 147]);
  near(m([42.3, 132.3, 0.706], [43.5, 134, 0.784], [42, 138.5, 0.759]), [43, 133]);
  near(m([1329.5, 1421.3, 0.9], [1333.3, 1421.3, 0.822]), [1333, 1422]);
  near(m([1343.5, 1435.3, 0.9], [1347, 1450.8, 0.679]), [1347, 1436]);
  near(m([1346.5, 1434.5, 0.822], [1346, 1449.8, 0.679]), [1342, 1436]);
});
