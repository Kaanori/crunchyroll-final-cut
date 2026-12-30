const api = globalThis.browser ?? globalThis.chrome;
const T = (key, arg) => api.i18n.getMessage(key, arg) || key;
document.documentElement.lang = api.i18n.getUILanguage();
for (const e of document.querySelectorAll('[data-i18n]')) e.textContent = T(e.dataset.i18n);
for (const e of document.querySelectorAll('[data-i18n-label]')) e.setAttribute('aria-label', T(e.dataset.i18nLabel));
document.getElementById('ver').textContent = T('version', api.runtime.getManifest().version);
const D = globalThis.FC.DEFAULTS;
const inputs = [...document.querySelectorAll('[data-k]')];
(async () => {
  const cfg = globalThis.FC.config((await api.storage.local.get('cfg')).cfg);
  const showSharp = () => { document.getElementById('sv').textContent = cfg.sharpness ? cfg.sharpness + ' %' : T('off'); };
  showSharp();
  for (const i of inputs) {
    const k = i.dataset.k;
    if (i.type === 'checkbox') i.checked = cfg[k]; else i.value = cfg[k];
    i.addEventListener(i.type === 'range' ? 'input' : 'change', () => {
      if (i.type === 'checkbox') cfg[k] = i.checked;
      else if (i.type === 'range') { cfg[k] = +i.value; showSharp(); }
      else {
        const v = i.value === '' ? D[k] : Math.min(+i.max, Math.max(+i.min, +i.value));
        cfg[k] = v; i.value = v;
      }
      api.storage.local.set({ cfg });
    });
  }
})();
document.getElementById('edit').addEventListener('click', async () => {
  try {
    const [tab] = await api.tabs.query({ active: true, currentWindow: true });
    const r = await api.tabs.sendMessage(tab.id, { type: 'panel' });
    if (r?.ok) return window.close();
  } catch { /* not a Crunchyroll tab */ }
  document.getElementById('msg').textContent = T('openEpisodeFirst');
});
document.getElementById('all').addEventListener('click', async () => {
  try {
    const [tab] = await api.tabs.query({ active: true, currentWindow: true });
    const r = await api.tabs.sendMessage(tab.id, { type: 'series' });
    if (r?.id) { await api.tabs.create({ url: api.runtime.getURL('series.html?id=' + r.id) }); return window.close(); }
  } catch { /* not a Crunchyroll tab */ }
  document.getElementById('msg').textContent = T('openSeriesFirst');
});
(async () => {
  const id = document.getElementById('asid');
  id.value = (await api.storage.local.get('animeSkipId')).animeSkipId || '';
  id.addEventListener('change', () => { id.value = id.value.trim(); api.storage.local.set({ animeSkipId: id.value }); });
})();
