// Before/after comparison of the sharpening filter. Works as a page of the extension and as a plain web page.
(async () => {
  'use strict';
  const api = globalThis.browser ?? globalThis.chrome;
  const ext = !!(api && api.i18n && api.storage);
  const EN = { pvTitle: 'Compare sharpness', pvOriginal: 'Original', pvOwn: '+ Your screenshot', pvSample: 'Sample', pvStrength: 'Strength', sharpness: 'Sharpness', pvFull: 'Full picture', pvCenter: 'Center', pvLeft: 'Left', pvRight: 'Right', pvCloseup: 'Close-up', pvPicture: 'Picture $1',
    pvHint: 'Drag the line. Drop or paste your own fullscreen screenshot – it stays on your computer. Turn the filter off before taking it.' };
  const T = (k, a) => (ext && api.i18n.getMessage(k, a === undefined ? undefined : String(a))) || (EN[k] || k).replace('$1', a);
  const $ = (q) => document.querySelector(q);
  const w = $('#w'), line = w.querySelector('input'), S = $('#s'), blur = $('feGaussianBlur'), mix = $('feComposite');

  // View: [name, x, y, width of the section (share of the picture)]
  const sections = () => [[T('pvFull'), 0, 0, 1], [T('pvCenter'), .36, .36, .28], [T('pvLeft'), .08, .36, .28], [T('pvRight'), .64, .36, .28]];
  const pics = [{ name: T('pvSample'), src: 'sample.webp', views: [[T('pvCloseup'), .55, .38, .24], [T('pvFull'), 0, 0, 1]] }];
  const SCREEN = 2560;            // CSS pixels a fullscreen picture is wide
  let p = 0, v = 0;

  const put = (x) => { x = Math.max(0, Math.min(100, x)); w.style.setProperty('--x', x + '%'); line.value = x; };
  const move = (e) => { const b = w.getBoundingClientRect(); put(((e.clientX - b.left) / b.width) * 100); };
  w.addEventListener('pointerdown', (e) => { w.setPointerCapture(e.pointerId); move(e); line.focus({ focusVisible: false }); e.preventDefault(); });
  w.addEventListener('pointermove', (e) => { if (w.hasPointerCapture(e.pointerId)) move(e); });
  line.addEventListener('input', () => put(+line.value));

  // Same unsharp mask as in content.js, scaled to the size shown here
  function sharp() {
    const a = S.value / 100, z = pics[p].views[v][3];
    blur.setAttribute('stdDeviation', w.clientWidth / z / SCREEN);
    mix.setAttribute('k2', 1 + a); mix.setAttribute('k3', -a);
    $('output').textContent = S.value + ' %';
    $('#t').textContent = T('sharpness') + ' ' + S.value + ' %';
    if (ext) $('#use').textContent = T('pvUse');
  }
  function buttons(box, names, on, cb) {
    box.replaceChildren(...names.map((n, i) => {
      const b = document.createElement('button');
      b.textContent = n; b.setAttribute('aria-pressed', i === on); b.onclick = () => cb(i);
      return b;
    }));
  }
  function show() {
    const pic = pics[p], [, x, y, z] = pic.views[v];
    for (const i of w.querySelectorAll('img')) {
      if (i.getAttribute('src') !== pic.src) i.src = pic.src;
      i.style.width = 100 / z + '%'; i.style.left = (-x / z) * 100 + '%'; i.style.top = (-y / z) * 100 + '%';
    }
    buttons($('#pics'), [...pics.map((q) => q.name), T('pvOwn')], p, (i) => { if (i === pics.length) return $('#file').click(); p = i; v = 0; show(); });
    buttons($('#views'), pic.views.map((q) => q[0]), v, (i) => { v = i; show(); });
    sharp();
  }
  function add(f) {
    if (!f || !f.type.startsWith('image/')) return;
    pics.push({ name: T('pvPicture', pics.length + 1), src: URL.createObjectURL(f), views: sections() });
    p = pics.length - 1; v = 0; show();
  }
  S.addEventListener('input', sharp);
  new ResizeObserver(sharp).observe(w);
  $('#file').onchange = (e) => { add(e.target.files[0]); e.target.value = ''; };
  addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('drop'); });
  addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('drop'); });
  addEventListener('drop', (e) => { e.preventDefault(); document.body.classList.remove('drop'); add(e.dataTransfer.files[0]); });
  addEventListener('paste', (e) => add([...e.clipboardData.files][0]));

  document.title = T('pvTitle'); $('#o').textContent = T('pvOriginal'); $('#sl').textContent = T('pvStrength'); $('#hint').textContent = T('pvHint');
  line.setAttribute('aria-label', T('pvTitle'));
  if (ext) {
    document.documentElement.lang = api.i18n.getUILanguage();
    const cfg = (await api.storage.local.get('cfg')).cfg;
    if (cfg && cfg.rev) S.value = cfg.sharpness;
    $('#use').hidden = false;
    $('#use').onclick = async () => {
      const now = (await api.storage.local.get('cfg')).cfg || {};
      await api.storage.local.set({ cfg: { ...now, rev: 2, sharpness: +S.value } });
      $('#use').textContent = T('pvUsed');
    };
  }
  show();
})();
