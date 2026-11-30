// WIRED — tiny window manager: dark windows 95 dialogs that can be dragged, closed with × or Esc.
// WWin.open({ id, title, body: Node, buttons: [{ label, fn, primary }], width }) → { el, close }
window.WWin = (() => {
  const open = {};
  let z = 60;
  // every window on the page (call, jam, screens, dialogs) shares one stack: a click brings it to the top
  const front = w => { if (w && +w.style.zIndex !== z) w.style.zIndex = ++z; };

  // ── minimize: "_" in every title bar; the window becomes a tab in a taskbar at the bottom ──
  const tabs = new Map(); // window → its tab
  let bar = null;
  const titleOf = w => (w.querySelector(':scope > .w95-title span')?.textContent || 'window').trim();
  function taskbar() {
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'taskbar';
      bar.setAttribute('role', 'toolbar');
      bar.setAttribute('aria-label', 'minimized windows');
      document.body.append(bar);
    }
    return bar;
  }
  function paintBar() {
    taskbar().hidden = !tabs.size;
    document.body.classList.toggle('has-taskbar', tabs.size > 0);
  }
  function minimize(w) {
    if (tabs.has(w)) return;
    w.classList.add('minimized');
    const t = document.createElement('button');
    t.type = 'button';
    t.className = 'task';
    t.textContent = titleOf(w);
    t.title = `${titleOf(w)} — click to bring it back`;
    t.addEventListener('click', () => restore(w));
    taskbar().append(t);
    tabs.set(w, t);
    paintBar();
  }
  function dropTab(w) {
    tabs.get(w)?.remove();
    tabs.delete(w);
    paintBar();
  }
  function restore(w) {
    w.classList.remove('minimized');
    dropTab(w);
    front(w);
    keepInView(w);
  }
  // titles change (a call gets a name, a jam a track): the tabs follow
  setInterval(() => tabs.forEach((t, w) => { const n = titleOf(w); if (t.textContent !== n) t.textContent = n; }), 1000);
  function decorate(w) {
    if (w.dataset.minable) return;
    const head = w.querySelector(':scope > .w95-title');
    const close = head && [...head.querySelectorAll('.w95-x')].pop();
    if (!close) return;
    // order: _ □ × (or _ × when there's no full screen)
    const anchor = head.querySelector('.w95-full') || close;
    w.dataset.minable = '1';
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'w95-x w95-min';
    b.textContent = '_';
    b.title = 'minimize';
    b.ariaLabel = 'minimize';
    b.addEventListener('click', e => { e.stopPropagation(); minimize(w); });
    anchor.before(b);
  }
  // windows already in the page (the call window lives there from the start)
  document.querySelectorAll('.w95').forEach(decorate);
  // a window that opens too low (or too far right) slides back into view
  function keepInView(w) {
    requestAnimationFrame(() => {
      const r = w.getBoundingClientRect();
      if (r.bottom > innerHeight - 8) w.style.top = `${Math.max(8, innerHeight - r.height - 8)}px`;
      if (r.right > innerWidth - 8) { w.style.left = `${Math.max(8, innerWidth - r.width - 8)}px`; w.style.transform = 'none'; }
    });
  }
  addEventListener('pointerdown', e => front(e.target.closest?.('.w95')), true);
  // windows that appear (or reappear) come up on top
  new MutationObserver(ms => {
    for (const m of ms) {
      if (m.type === 'childList') {
        m.addedNodes.forEach(n => n.classList?.contains('w95') && (decorate(n), front(n), keepInView(n)));
        m.removedNodes.forEach(n => tabs.has(n) && dropTab(n)); // a window closed while minimized
      } else if (m.target.classList?.contains('w95')) {
        const w = m.target;
        if (w.hidden) { w.classList.remove('minimized'); dropTab(w); }  // closed: no tab left behind
        else { if (tabs.has(w)) restore(w); front(w); keepInView(w); } // it came back on its own (a call ringing…)
      }
    }
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });

  function drag(win, bar) {
    bar.addEventListener('pointerdown', e => {
      if (e.target.closest('button')) return;
      const r = win.getBoundingClientRect();
      const dx = e.clientX - r.left, dy = e.clientY - r.top;
      win.style.zIndex = ++z;
      const move = ev => {
        win.style.left = `${Math.max(0, Math.min(innerWidth - r.width, ev.clientX - dx))}px`;
        win.style.top = `${Math.max(0, Math.min(innerHeight - r.height, ev.clientY - dy))}px`;
        win.style.transform = 'none';
      };
      const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
      addEventListener('pointermove', move);
      addEventListener('pointerup', up);
    });
  }

  function openWin({ id, title, body, buttons = [], width = 340, onClose }) {
    open[id]?.close();
    const win = document.createElement('div');
    win.className = 'w95 wwin';
    win.setAttribute('role', 'dialog');
    win.style.width = typeof width === 'number' ? `${width}px` : width;
    win.style.zIndex = ++z;

    const bar = document.createElement('div');
    bar.className = 'w95-title';
    const t = document.createElement('span');
    t.textContent = title;
    t.id = `${id}-title`;
    win.setAttribute('aria-labelledby', t.id);
    const x = document.createElement('button');
    x.className = 'w95-x';
    x.textContent = '×';
    x.ariaLabel = 'close';
    bar.append(t, x);

    const content = document.createElement('div');
    content.className = 'wwin-body';
    content.append(body);

    const actions = document.createElement('div');
    actions.className = 'w95-actions';
    for (const { label, fn, primary, danger } of buttons) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'w95btn' + (primary ? ' primary' : '') + (danger ? ' danger' : '');
      b.textContent = label;
      b.addEventListener('click', () => fn(api));
      actions.append(b);
    }
    win.append(bar, content, actions);
    document.body.append(win);

    const onKey = e => { if (e.key === 'Escape') api.close(); };
    const api = {
      el: win,
      close() {
        removeEventListener('keydown', onKey);
        win.remove();
        if (open[id] === api) delete open[id];
        onClose?.();
      },
    };
    x.addEventListener('click', () => api.close());
    addEventListener('keydown', onKey);
    drag(win, bar);
    open[id] = api;
    (win.querySelector('input') || win.querySelector('.w95btn.primary') || x).focus();
    return api;
  }

  // ── toasts: small notices in the bottom-right corner, gone after a few seconds ──
  let toastBox = null;
  function toast({ title = 'wired', text = '', actions = [], timeout = 8000 } = {}) {
    if (!toastBox) {
      toastBox = document.createElement('div');
      toastBox.id = 'toasts';
      toastBox.setAttribute('aria-live', 'polite');
      document.body.append(toastBox);
    }
    const t = document.createElement('div');
    t.className = 'toast';
    t.setAttribute('role', 'status');
    const head = document.createElement('div');
    head.className = 'toast-title';
    const x = Object.assign(document.createElement('button'), { className: 'w95-x', textContent: '×', type: 'button', title: 'close' });
    head.append(Object.assign(document.createElement('span'), { textContent: title }), x);
    const body = Object.assign(document.createElement('div'), { className: 'toast-body', textContent: text });
    t.append(head, body);
    if (actions.length) {
      const row = document.createElement('div');
      row.className = 'toast-actions';
      for (const a of actions) {
        const b = Object.assign(document.createElement('button'), { className: 'w95btn', type: 'button', textContent: a.label });
        b.addEventListener('click', () => { a.fn(); close(); });
        row.append(b);
      }
      t.append(row);
    }
    let timer = 0;
    const close = () => { clearTimeout(timer); t.classList.add('out'); setTimeout(() => t.remove(), 250); };
    const arm = () => { clearTimeout(timer); timer = setTimeout(close, timeout); };
    x.addEventListener('click', close);
    t.addEventListener('pointerenter', () => clearTimeout(timer)); // stays while you read it
    t.addEventListener('pointerleave', arm);
    toastBox.append(t);
    while (toastBox.childElementCount > 4) toastBox.firstChild.remove();
    arm();
    return { close };
  }

  return { open: openWin, front, drag, minimize, restore, toast };
})();
