// Checks shared times from an issue and merges them into data/series/<series>.json.
// The issue text is untrusted: it is only parsed as JSON and reduced to known fields and numbers.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const TYPES = ['recap', 'prolog', 'intro', 'credits', 'preview'];
const ID = /^G[0-9A-Z]{6,14}$/;

export function parse(body) {
  const block = String(body || '').match(/```json\s*([\s\S]*?)```/);
  if (!block) throw new Error('No JSON block found.');
  if (block[1].length > 60000) throw new Error('Too much data.');
  const input = JSON.parse(block[1]);
  if (!ID.test(input.series || '')) throw new Error('Invalid series ID.');
  const episodes = {};
  for (const [id, times] of Object.entries(input.episodes || {})) {
    if (!ID.test(id)) throw new Error('Invalid episode ID.');
    const e = {};
    for (const [t, v] of Object.entries(times || {})) {
      if (!TYPES.includes(t)) throw new Error('Unknown section type.');
      if (v !== null && !(Array.isArray(v) && v.length === 2 && v.every((n) => Number.isFinite(n) && n >= 0 && n <= 99999) && v[1] - v[0] >= 2)) throw new Error(`Invalid times for ${id}/${t}.`);
      e[t] = v === null ? null : v.map((n) => Math.round(n * 10) / 10);
    }
    if (Object.keys(e).length) episodes[id] = e;
  }
  const n = Object.keys(episodes).length;
  if (!n || n > 2000) throw new Error('No usable episodes.');
  const title = String(input.title || '').replace(/[^\p{L}\p{N} .,:!?'&()\-–]/gu, '').slice(0, 100);
  return { series: input.series, title, episodes };
}

export function merge(old, add) {
  const episodes = { ...(old?.episodes || {}) };
  for (const [id, e] of Object.entries(add.episodes)) episodes[id] = { ...episodes[id], ...e };
  return { title: old?.title || add.title, episodes: Object.fromEntries(Object.entries(episodes).sort(([a], [b]) => (a < b ? -1 : 1))) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = (k, v) => fs.appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`);
  try {
    const { issue } = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
    const add = parse(issue.body);
    const file = `data/series/${add.series}.json`;
    const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    fs.mkdirSync('data/series', { recursive: true });
    fs.writeFileSync(file, JSON.stringify(merge(old, add), null, 2) + '\n');
    out('ok', 'true'); out('message', `Checked: ${Object.keys(add.episodes).length} episode(s) for ${add.series}.`);
  } catch (e) {
    out('ok', 'false'); out('message', `Could not read the times: ${String(e.message).replace(/[\r\n]+/g, ' ').slice(0, 200)}`);
  }
}
