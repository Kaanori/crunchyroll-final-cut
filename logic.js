// Pure logic without DOM. Used by content.js, popup.js and preview.js.
(function (root) {
  'use strict';

  const TYPES = ['recap', 'prolog', 'intro', 'credits', 'preview'];
  const EXTRAS = ['branding', 'titleCard', 'transition', 'filler'];
  const MIXED = { intro: 'mixedIntro', credits: 'mixedCredits' };

  const DEFAULTS = {
    enabled: true,
    showFirst: true,      // first episode: show recap and opening
    recap: true,
    prolog: true,         // fixed prologue before the opening
    intro: true,
    credits: true,
    preview: true,
    autoNext: true,
    sharpness: 200,       // sharpness in percent, 0 = off
    rev: 2,               // revision of the defaults
    maxQuality: true,     // pin the highest resolution
    preload: true,        // seamless: preload the next entry point in a second player
    community: true,      // use shared times from the GitHub repository
    external: true,       // ask AniSkip / Anime Skip when times are missing
    branding: true,       // extra sections, only known to Anime Skip
    titleCard: false,
    transition: false,
    filler: false,
    mixedIntro: false,    // opening or ending with story underneath
    mixedCredits: false,
    template: true,       // use the series template when Crunchyroll has no times
    fadeMs: 350,
    sceneMin: 40,         // anything after the ending from this length on is a scene, not a preview
    introPad: 0,          // seconds: + = enter later
    creditsPad: 0         // seconds: + = cut later
  };

  // Load saved settings. Older revisions get the new sharpness once.
  function config(saved) {
    const c = { ...DEFAULTS, ...(saved || {}) };
    if (saved && !saved.rev) c.sharpness = DEFAULTS.sharpness;
    delete c.sharp;
    return c;
  }

  const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);

  function valid(type, s, dur) {
    if (!s) return null;
    const start = num(s.start), end0 = num(s.end);
    if (start === null || end0 === null) return null;
    const end = Math.min(end0, dur);
    if (start < 0 || end - start < 2) return null;
    // Reject obviously wrong data
    if ((type === 'intro' || type === 'recap' || type === 'prolog') && start > dur * 0.6) return null;
    if ((type === 'credits' || type === 'preview') && start < dur * 0.5) return null;
    return { start, end };
  }

  // Template: recap/opening count from the start, ending/preview from the END.
  // That way the ending fits even if an episode is longer or shorter.
  // The prologue only applies to episodes whose opening ends at the same position.
  function toTemplate(type, s, dur, introEnd) {
    if (type === 'prolog') return { start: s.start, end: s.end, introEnd: introEnd ?? null };
    return type === 'credits' || type === 'preview'
      ? { fromEnd: true, start: dur - s.start, end: dur - s.end }
      : { start: s.start, end: s.end };
  }
  function fromTemplate(t, dur) {
    if (!t) return null;
    return t.fromEnd ? { start: dur - t.start, end: dur - t.end } : { start: t.start, end: t.end };
  }

  // Priority: set by hand > shared > Crunchyroll > AniSkip/Anime Skip > series template > series pattern
  // Pattern of a series: if the opening starts at the same second in many episodes,
  // the same prologue plays before it each time. stats = { episodeId: [openingStart, openingEnd] }
  function findPattern(stats) {
    const all = Object.values(stats || {});
    let best = null;
    for (const [s, e] of all) {
      if (s < 8 || s > 75) continue;
      const n = all.filter(([a, b]) => Math.abs(a - s) <= 1 && Math.abs(b - e) <= 1).length;
      if (!best || n > best.n) best = { n, end: e };
    }
    return best && best.n >= Math.max(4, all.length * 0.2) ? best : null;
  }

  function resolve({ manual, shared, site, external, externalFirst, detected, template, pattern, dur, cfg }) {
    const out = {};
    const intro = valid('intro', site && site.intro, dur);
    for (const type of TYPES) {
      let seg = null, source = 'none';
      if (manual && type in manual) {
        seg = manual[type] ? valid(type, manual[type], dur) : null;
        source = 'manual';
      } else if (shared && type in shared && (shared[type] === null || valid(type, shared[type], dur))) {
        seg = shared[type] ? valid(type, shared[type], dur) : null;
        source = 'shared';
      } else {
        seg = valid(type, site && site[type], dur);
        const mixed = external && !external[type] && cfg[MIXED[type]] && external.extras?.find((x) => x.kind === MIXED[type]);
        const found = external && (external[type] || mixed);
        const ext = cfg.external && found ? valid(type, found, dur) : null;
        if (seg) source = 'site';
        if (ext && (!seg || externalFirst)) { seg = ext; source = found.db || 'external'; }
        else if (seg) { /* Crunchyroll */ }
        else if (detected && (seg = valid(type, detected[type], dur))) source = 'detected';
        else if (cfg.template && template && template[type]) {
          const t = template[type];
          if (type !== 'prolog' || t.introEnd == null || (intro && Math.abs(intro.end - t.introEnd) <= 1.5)) seg = valid(type, fromTemplate(t, dur), dur);
          if (seg) source = 'template';
        }
        if (!seg && type === 'prolog' && pattern && intro && Math.abs(intro.end - pattern.end) <= 1) {
          seg = valid(type, { start: 0, end: intro.start }, dur);
          if (seg) source = 'pattern';
        }
      }
      if (seg && source !== 'manual') {
        if (type === 'intro') seg.end = Math.max(seg.start + 1, seg.end + cfg.introPad);
        if (type === 'credits') seg.start = Math.max(0, Math.min(seg.end - 1, seg.start + cfg.creditsPad));
      }
      out[type] = { seg, source };
    }
    // Studio logos, title cards and so on; there can be several of each. Nothing from the ending on.
    const last = Math.min(dur - 5, out.credits.seg ? out.credits.seg.start - 1 : dur);
    out.extras = ((cfg.external && external?.extras) || []).filter((x) => EXTRAS.includes(x.kind) && x.start >= 0 && x.end - x.start >= 1.5 && x.end <= last + 1.5);
    return out;
  }

  // What is skipped at the start or in the middle
  function headSegments(res, cfg, isFirst) {
    // In the first episode only times set by hand apply
    const list = ['recap', 'prolog', 'intro']
      .filter((t) => cfg[t] && res[t].seg && (!(isFirst && cfg.showFirst) || res[t].source === 'manual'))
      .map((t) => ({ type: t, ...res[t].seg }))
      .concat(isFirst && cfg.showFirst ? [] : (res.extras || []).filter((x) => cfg[x.kind]).map((x) => ({ type: x.kind + '@' + Math.round(x.start), start: x.start, end: x.end })))
      .sort((a, b) => a.start - b.start);
    // Merge adjacent sections into one jump
    const merged = [];
    for (const s of list) {
      const last = merged[merged.length - 1];
      if (last && s.start - last.end < 3) {
        last.end = Math.max(last.end, s.end);
        last.type += '+' + s.type;
      } else merged.push({ ...s });
    }
    return merged;
  }

  // Entry point of the episode: 0, or after whatever sits right at the start
  function startPoint(head) {
    return head.length && head[0].start < 3 ? head[0].end : 0;
  }

  // End of the episode: when to switch, and whether the ending is only skipped
  // because another scene follows.
  function tailPlan(res, cfg, dur, hasNext) {
    if (!hasNext || !cfg.autoNext) return { jump: null, outAt: null };
    const c = cfg.credits ? res.credits.seg : null;
    const p = cfg.preview ? res.preview.seg : null;
    let outAt = dur - 0.6;
    const previewIsEnd = p && dur - p.end < cfg.sceneMin;
    if (previewIsEnd) outAt = p.start;
    if (!c) return { jump: null, outAt };
    const rest = outAt - c.end;
    const min = previewIsEnd ? 8 : cfg.sceneMin;
    if (rest < min) return { jump: null, outAt: Math.min(c.start, outAt) };
    return { jump: { type: 'credits', ...c }, outAt };
  }

  function parseSite(json) {
    const out = {};
    if (!json || typeof json !== 'object') return out;
    for (const t of TYPES) {
      const s = json[t];
      if (s && num(s.start) !== null && num(s.end) !== null) out[t] = { start: s.start, end: s.end };
    }
    return out;
  }

  function fmt(sec) {
    if (num(sec) === null) return '';
    const t = Math.round(Math.max(0, sec) * 10);
    const m = Math.floor(t / 600), s = (t % 600) / 10;
    return m + ':' + (s < 10 ? '0' : '') + (Number.isInteger(s) ? s : s.toFixed(1));
  }
  function parse(txt) {
    const m = String(txt).trim().replace(',', '.').match(/^(?:(?:(\d+):)?(\d+):)?(\d+(?:\.\d+)?)$/);
    return m ? (+(m[1] || 0)) * 3600 + (+(m[2] || 0)) * 60 + +m[3] : null;
  }

  // "0:46-1:27" -> times, "off" or "-" -> null (do not skip), "" -> '' (automatic), invalid -> undefined
  function parseRange(txt, type) {
    const s = String(txt).trim().toLowerCase();
    if (s === '') return '';
    if (['-', '–', 'off', 'aus', 'none'].includes(s)) return null;
    const m = s.match(/^([\d:.,]*)\s*[-–]\s*([\d:.,]*)$/);
    if (!m) return undefined;
    const tail = type === 'credits' || type === 'preview';
    const start = m[1] ? parse(m[1]) : tail ? null : 0;
    const end = m[2] ? parse(m[2]) : tail ? 99999 : null;     // open end: until the video ends
    return start === null || end === null || end - start < 2 ? undefined : { start, end };
  }
  const fmtRange = (s) => (s ? fmt(s.start) + '-' + (s.end >= 99999 ? '' : fmt(s.end)) : '');

  root.FC = { parseRange, fmtRange, TYPES, EXTRAS, MIXED, DEFAULTS, config, valid, toTemplate, fromTemplate, resolve, headSegments, startPoint, tailPlan, findPattern, parseSite, fmt, parse };
})(globalThis);
