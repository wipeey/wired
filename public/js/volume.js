// WIRED — master volume (0–100), shared by every sound on every page, remembered per browser.
// WVol.get() → 0..1 · WVol.set(0..100) · WVol.mix('ambient'|'sfx') → 0..1 · WVol.setMix(name, 0..100) · WVol.on(fn) · WVol.mount(el) draws [speaker][slider] into el.
window.WVol = (() => {
  const KEY = 'wired.vol';
  // older versions only had an on/off switch
  if (localStorage.getItem(KEY) === null) localStorage.setItem(KEY, localStorage.getItem('wired.mute') === '1' ? '0' : '70');
  let vol = Math.max(0, Math.min(100, +localStorage.getItem(KEY) || 0));
  let before = vol || 70; // what the speaker button restores
  const subs = new Set();
  // channels under the master: 'ambient' (the background music) and 'sfx' (interface sounds), 0–100, 100 by default
  const MIX = 'wired.mix.';
  const mix = n => Math.max(0, Math.min(100, +(localStorage.getItem(MIX + n) ?? 100))) / 100;
  function setMix(n, v) {
    localStorage.setItem(MIX + n, String(Math.max(0, Math.min(100, Math.round(+v)))));
    subs.forEach(fn => fn(vol / 100));
  }

  function set(v) {
    vol = Math.max(0, Math.min(100, Math.round(+v)));
    if (vol > 0) before = vol;
    localStorage.setItem(KEY, String(vol));
    subs.forEach(fn => fn(vol / 100));
    document.querySelectorAll('.vol').forEach(paint);
  }
  // other tabs follow
  addEventListener('storage', e => { if (e.key === KEY) set(e.newValue); else if (e.key?.startsWith(MIX)) subs.forEach(fn => fn(vol / 100)); });

  function paint(box) {
    const icon = box.querySelector('.vol-ico');
    icon.replaceChildren(WIcon.make(vol === 0 ? 'speakeroff' : 'speaker'));
    icon.title = icon.ariaLabel = vol === 0 ? 'sound off — click to restore' : 'sound on — click to silence';
    box.querySelector('input').value = vol;
    box.querySelector('.vol-val').textContent = vol === 0 ? 'off' : String(vol).padStart(2, '0');
  }

  function mount(el) {
    el.classList.add('vol');
    const icon = Object.assign(document.createElement('button'), { className: 'ib vol-ico', type: 'button' });
    const range = Object.assign(document.createElement('input'), { type: 'range', min: 0, max: 100, step: 1 });
    range.ariaLabel = 'volume';
    const val = Object.assign(document.createElement('span'), { className: 'vol-val' });
    el.replaceChildren(icon, range, val);
    icon.addEventListener('click', () => set(vol === 0 ? before : 0));
    range.addEventListener('input', () => set(range.value));
    paint(el);
  }

  const api = { get: () => vol / 100, set, mix, setMix, on: fn => (subs.add(fn), () => subs.delete(fn)), mount };
  document.addEventListener('DOMContentLoaded', () => document.querySelectorAll('[data-volume]').forEach(mount));
  return api;
})();
