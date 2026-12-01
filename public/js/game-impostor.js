// WIRED — l'imposteur, in French. Everyone has a secret word, except one player whose word is a near miss.
// Two laps of one-word clues, then a vote.
(() => {
  const G = WGames;
  G.register('impostor', {
    width: 700,
    rules: "chacun reçoit un mot secret — sauf l'imposteur, dont le mot est proche. Un indice chacun, puis le vote (you may vote early). Catch the impostor: voters score 2. Escape: the impostor scores 3.",
    turnOf: g => (g.result || g.phase !== 'clues' ? null : g.turn),
    myTurn: (g, v, me) => g.phase === 'clues' && g.turn === me,
    sound: (g, v, me) => (g.event === 'win' || g.event === 'lose' ? (g.reveal?.impostor === me ? (g.result?.caught ? 'lose' : 'win') : (g.result?.caught ? 'win' : 'lose')) : g.event),
    render(stage, g, ctx) {
      const root = ctx.el('div', 'im');
      const isPlayer = g.order.includes(ctx.me);
      const w = ctx.el('div', 'im-word');
      if (g.reveal) w.append(ctx.el('small', '', `civilians: ${g.reveal.civil} · impostor (${g.reveal.impostor}): ${g.reveal.odd}`), ctx.el('b', '', g.result.caught ? 'caught!' : 'escaped!'));
      else if (isPlayer) w.append(ctx.el('small', '', 'your word · ton mot'), ctx.el('b', '', g.word));
      else w.append(ctx.el('small', '', "you're watching"), ctx.el('b', '', '???'));
      root.append(w);
      const ph = ctx.el('div', 'im-phase', g.phase === 'clues' ? `indices — lap ${g.lap}/${g.laps}` : g.phase === 'vote' ? 'vote: who is the impostor?' : g.result.text);
      if (g.deadline) ph.append(' ', ctx.timer(g.deadline));
      root.append(ph);

      const board = ctx.el('div', 'im-board');
      for (const name of g.order) {
        const row = ctx.el('div', 'im-row' + (g.turn === name && g.phase === 'clues' ? ' turn' : ''));
        row.append(ctx.avatar(name), ctx.el('b', '', name));
        for (let lap = 1; lap <= g.laps; lap++) {
          const c = g.clues.find(x => x.by === name && x.lap === lap);
          row.append(ctx.el('span', 'im-clue' + (c ? (c.skipped ? ' empty' : '') : ' empty'), c ? c.text : g.turn === name && g.lap === lap && g.phase === 'clues' ? '…' : '—'));
        }
        board.append(row);
      }
      root.append(board);

      if (g.phase === 'clues' && g.turn === ctx.me) {
        const f = ctx.el('form', 'im-say');
        const input = Object.assign(ctx.el('input'), { placeholder: 'one word (24 letters max)', maxLength: 24, spellcheck: false, autocomplete: 'off' });
        input.dataset.keep = 'im-clue';
        input.value = ctx.state.clue || '';
        input.addEventListener('input', () => { ctx.state.clue = input.value; });
        f.append(input, ctx.btn('Say it', () => f.requestSubmit(), 'go'));
        f.addEventListener('submit', e => { e.preventDefault(); const t = input.value.trim(); if (t) { ctx.send({ clue: t }); ctx.state.clue = ''; } });
        root.append(f);
        setTimeout(() => input.focus(), 0);
      }

      if (g.phase !== 'clues' || g.earlyVote) {
        if (g.phase === 'clues') root.append(ctx.el('div', 'im-phase', 'ready to accuse? you can vote now — the round ends when everyone has voted'));
        const grid = ctx.el('div', 'im-votes');
        for (const name of g.order) {
          const b = Object.assign(ctx.el('button', 'im-vote' + (g.myVote === name ? ' picked' : '') + (g.reveal?.impostor === name ? ' odd' : '')), { type: 'button' });
          b.append(ctx.avatar(name), ctx.el('b', '', name));
          const small = g.reveal ? `${g.counts?.[name] || 0} vote${(g.counts?.[name] || 0) === 1 ? '' : 's'}${g.votes?.[name] ? ` · → ${g.votes[name]}` : ''}`
            : g.voted.includes(name) ? 'has voted' : '…';
          b.append(ctx.el('small', '', small));
          b.disabled = !isPlayer || name === ctx.me;
          b.addEventListener('click', () => ctx.send({ vote: name }));
          grid.append(b);
        }
        root.append(grid);
        if (g.phase === 'vote' && ctx.full.isHost) root.append(ctx.btn('Close the vote now', () => ctx.send({ end: true })));
      }
      stage.append(root);
    },
  });
})();
