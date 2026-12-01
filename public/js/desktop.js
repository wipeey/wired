// WIRED — the desktop app's title bar. The window has no system frame: the top bar of the page is the title bar
// (drag it to move the window, double-click to maximise) and the system's minimise / maximise / close sit on its right,
// painted in the colours of the current theme. A page without a top bar of its own gets a slim one. Browsers: does nothing.
(() => {
  const D = window.wiredDesktop;
  if (!D || window.top !== window) return; // (a page shown inside another, like the admin overlay, has no bar of its own)
  const root = document.documentElement;
  const H = 40;
  root.classList.add('desktop', `desktop-${D.platform}`);

  const css = document.createElement('style');
  css.textContent = `
    html.desktop { --appbar: ${H}px; }
    /* the controls take the right-hand end of the bar (Windows, Linux); the traffic lights take the left (macOS) */
    html.desktop .topbar, html.desktop #appbar {
      -webkit-app-region: drag; user-select: none; box-sizing: border-box; height: var(--appbar); min-height: var(--appbar);
      padding-top: 0; padding-bottom: 0; align-items: center; background: #050506;
      padding-right: calc(100vw - env(titlebar-area-width, 100vw) + 14px);
    }
    html.desktop-darwin .topbar, html.desktop-darwin #appbar { padding-left: 86px; padding-right: 20px; }
    html.desktop .topbar :is(button, a, input, select, textarea, label, form, .bgs, .sound, [data-volume], [role="button"], [role="tab"]) { -webkit-app-region: no-drag; }
    #appbar { position: fixed; top: 0; left: 0; right: 0; z-index: 99999; display: flex; gap: 14px; padding-left: 16px; color: var(--bone); border-bottom: 1px solid var(--line); font-size: 12px; letter-spacing: 0.5em; }
    #appbar small { letter-spacing: 0.1em; color: var(--ash); font-size: 11px; }
  `;
  document.head.append(css);

  // the system buttons wear the theme: its background and its text colour
  const paint = () => {
    const v = n => getComputedStyle(root).getPropertyValue(n).trim();
    D.setTitleBar({ color: '#050506', symbolColor: v('--bone') || '#c8b993' });
  };
  new MutationObserver(paint).observe(root, { attributes: true, attributeFilter: ['data-theme'] });

  const ready = () => {
    if (!document.querySelector('.topbar') && !document.getElementById('appbar')) {
      const bar = document.createElement('div');
      bar.id = 'appbar';
      bar.append('WIRED');
      document.body.append(bar);
    }
    paint();
  };
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', ready) : ready();
})();
