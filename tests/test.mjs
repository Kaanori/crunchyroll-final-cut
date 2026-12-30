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
