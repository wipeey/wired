// WIRED — hangman (le pendu), in French. One shared gallows, a letter each in turn; accents are ignored when guessing.
(() => {
  const G = WGames;
  const ABC = 'abcdefghijklmnopqrstuvwxyz';
  let keysBound = false;

  // the gallows on a 40×40 canvas, one more part for every mistake (7 lose)
  function gallows(cv, wrong) {
    const c = cv.getContext('2d');
    const R = (col, x, y, w, h) => { c.fillStyle = col; c.fillRect(x, y, w, h); };
    c.clearRect(0, 0, 40, 40);
    R('#2a2a5a', 3, 38, 34, 1); // the ground, always there
    const wood = '#b8863b', dark = '#7a5a22', bone = '#e8e8ff';
    if (wrong >= 1) { R(dark, 3, 35, 34, 3); R(wood, 3, 34, 34, 1); }
    if (wrong >= 2) { R(wood, 9, 6, 3, 29); R(dark, 12, 6, 1, 29); }
    if (wrong >= 3) { R(wood, 9, 5, 22, 3); R(wood, 12, 8, 6, 2); R(dark, 9, 8, 22, 1); }
    if (wrong >= 4) { R(bone, 28, 8, 1, 5); R(bone, 25, 13, 7, 1); R(bone, 25, 13, 1, 6); R(bone, 31, 13, 1, 6); R(bone, 25, 19, 7, 1); R('#0a0a1c', 27, 15, 1, 2); R('#0a0a1c', 30, 15, 1, 2); }
    if (wrong >= 5) R(bone, 28, 20, 1, 8);
    if (wrong >= 6) { R(bone, 24, 21, 4, 1); R(bone, 29, 21, 4, 1); R(bone, 23, 22, 1, 1); R(bone, 33, 22, 1, 1); }
    if (wrong >= 7) { R(bone, 25, 28, 3, 1); R(bone, 24, 29, 1, 4); R(bone, 29, 28, 3, 1); R(bone, 32, 29, 1, 4); R('#ff4d6d', 27, 15, 1, 2); R('#ff4d6d', 30, 15, 1, 2); }
  }

  G.register('hangman', {
    width: 640,
    rules: 'mots en français. One guess per turn, hit or miss. A letter you find: 1 point per occurrence; the word: 3 bonus. 7 mistakes and you are hanged. A wrong full-word guess costs 2.',
    turnOf: g => (g.result ? null : g.turn),
    myTurn: (g, v, me) => !g.result && g.turn === me,
    sound: (g, v, me) => (g.event === 'win' ? 'win' : g.event === 'lose' ? 'lose' : g.event),
    render(stage, g, ctx) {
      const mine = !g.result && g.turn === ctx.me;
      const root = ctx.el('div', 'hg');
      const top = ctx.el('div', 'hg-top');
      const cv = Object.assign(document.createElement('canvas'), { width: 40, height: 40 });
      gallows(cv, g.wrong);
      const info = ctx.el('div', 'hg-info');
      const lives = ctx.el('div', 'hg-lives');
      for (let i = 0; i < g.max; i++) lives.append(ctx.el('i', i < g.max - g.wrong ? '' : 'lost'));
      info.append(ctx.el('span', '', `${g.length} lettres`), lives,
        ctx.el('span', '', g.result ? g.result.text : mine ? '' : `${g.turn} is choosing…`));
      if (g.deadline && !g.result) info.append(ctx.timer(g.deadline));
      if (mine) info.append(ctx.el('b', '', 'your turn!'));
      if (g.result && !g.result.won) info.append(ctx.el('span', '', `the word was: ${g.word}`));
      top.append(cv, info);
      root.append(top);

      const word = ctx.el('div', 'hg-word');
      for (const ch of g.pattern) {
        if (ch === ' ' || ch === '-' || ch === "'") { word.append(ctx.el('span', 'sep', ch === ' ' ? '' : ch)); continue; }
        word.append(ctx.el('span', ch ? '' : 'open', ch ?? '_'));
      }
      root.append(word);

      const keys = ctx.el('div', 'hg-keys');
      for (const l of ABC) {
        const b = ctx.btn(l, () => ctx.send({ letter: l }), g.hit.includes(l) ? 'hit' : g.missed.includes(l) ? 'miss' : '');
        b.disabled = !mine || g.hit.includes(l) || g.missed.includes(l);
        keys.append(b);
      }
      root.append(keys);

      if (mine) {
        const full = ctx.el('form', 'hg-full');
        const input = Object.assign(ctx.el('input'), { placeholder: `whole word? (-${g.wordCost} if wrong)`, maxLength: 24, spellcheck: false, autocomplete: 'off' });
        input.dataset.keep = 'hg-word';
        input.value = ctx.state.word || '';
        input.addEventListener('input', () => { ctx.state.word = input.value; });
        full.append(input, ctx.btn('Guess', () => full.requestSubmit()));
        full.addEventListener('submit', e => { e.preventDefault(); if (input.value.trim()) { ctx.send({ word: input.value }); ctx.state.word = ''; } });
        root.append(full);
      }
      stage.append(root);
      // keyboard play: just press the letter on your turn
      if (!keysBound) {
        keysBound = true;
        addEventListener('keydown', e => {
          const v = window.__mgCurrent?.();
          if (!v || v.type !== 'hangman' || !v.g || v.g.result || v.g.turn !== window.__meName) return;
          if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName)) return;
          const l = e.key.toLowerCase();
          if (/^[a-z]$/.test(l) && !v.g.hit.includes(l) && !v.g.missed.includes(l)) G.act({ letter: l });
        });
      }
    },
  });
})();
