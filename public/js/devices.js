// WIRED — audio / video devices the person picked in Settings (kept per browser).
// WDevices.pref('mic'|'out'|'cam') → deviceId or '' (the system default) · WDevices.set(kind, id) tells the call about it
window.WDevices = (() => {
  const key = k => `wired.dev.${k}`;
  const pref = k => localStorage.getItem(key(k)) || '';
  function set(k, id) {
    if (id) localStorage.setItem(key(k), id); else localStorage.removeItem(key(k));
    dispatchEvent(new CustomEvent('wired:devices', { detail: { kind: k } }));
  }
  // a chosen device that has since been unplugged must not break the call: callers retry without it
  const exact = id => (id ? { deviceId: { exact: id } } : {});
  async function list() {
    const all = (await navigator.mediaDevices?.enumerateDevices?.().catch(() => [])) || [];
    return { mic: all.filter(d => d.kind === 'audioinput'), out: all.filter(d => d.kind === 'audiooutput'), cam: all.filter(d => d.kind === 'videoinput') };
  }
  // the browser only names devices once access was granted: ask once, release at once
  async function unlock() {
    for (const c of [{ audio: true, video: true }, { audio: true }, { video: true }]) {
      try { (await navigator.mediaDevices.getUserMedia(c)).getTracks().forEach(t => t.stop()); return true; } catch {}
    }
    return false;
  }
  // route an audio context / media element to the chosen speakers (browsers without setSinkId keep the default)
  async function route(target) {
    const id = pref('out');
    try { if (target.setSinkId) await target.setSinkId(id || ''); } catch (e) { console.warn('[devices] speakers unavailable', e); }
  }
  return { pref, set, exact, list, unlock, route };
})();
