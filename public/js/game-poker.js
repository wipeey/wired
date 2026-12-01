// WIRED — poker: Texas hold'em, no limit. Blinds 10/20, chips carry over from hand to hand, side pots handled by the server.
(() => {
  const G = WGames;
  const SUIT = { s: '♠', h: '♥', d: '♦', c: '♣' };

  function cardEl(code, ctx, big = false) {
    if (!code) return ctx.el('span', 'card empty' + (big ? ' big' : ''));
    if (code === '??') return ctx.el('span', 'card back' + (big ? ' big' : ''), '?');
    const c = ctx.el('span', 'card' + (big ? ' big' : '') + (code[1] === 'h' || code[1] === 'd' ? ' red' : ''));
    c.append(ctx.el('span', 'r', code[0] === 'T' ? '10' : code[0]), ctx.el('span', 's', SUIT[code[1]]));
    c.setAttribute('aria-label', `${code[0] === 'T' ? '10' : code[0]} of ${{ s: 'spades', h: 'hearts', d: 'diamonds', c: 'clubs' }[code[1]]}`);
    return c;
  }

  G.register('poker', {
    width: 760,
    rules: "texas hold'em. A round is one hand; chips carry over. Blinds, stack, turn clock and what happens on a bust are set by the host (options).",
    turnOf: g => (g.result ? null : g.turn),
    myTurn: (g, v, me) => !g.result && g.turn === me,
    sound: (g, v, me) => (g.event === 'win' ? (g.result?.pots.some(p => p.winners.includes(me)) ? 'win' : 'lose') : g.event),
    render(stage, g, ctx) {
      const root = ctx.el('div', 'pk');
      const table = ctx.el('div', 'pk-table');
      const potEl = ctx.el('div', 'pk-pot', `POT ${g.pot}${g.result ? '' : ` · ${g.street}`} · blinds ${g.blinds[0]}/${g.blinds[1]}`);
      if (g.deadline && g.turn) potEl.append(' · ', ctx.el('span', '', `${g.turn}: `), ctx.timer(g.deadline));
      table.append(potEl);
      const board = ctx.el('div', 'pk-board');
      for (let i = 0; i < 5; i++) board.append(cardEl(g.board[i], ctx, true));
      table.append(board);

      const seats = ctx.el('div', 'pk-seats');
      for (const p of g.players) {
        const s = ctx.el('div', 'pk-seat' + (p.folded ? ' folded' : '') + (g.turn === p.name && !g.result ? ' turn' : '') + (p.name === ctx.me ? ' me' : ''));
        s.append(ctx.avatar(p.name), ctx.el('span', 'pk-n', p.name));
        const hole = ctx.el('div', 'pk-hole');
        if (p.hole) for (const c of p.hole) hole.append(cardEl(c, ctx));
        s.append(hole, ctx.el('span', 'pk-chips', `${p.chips} chips`));
        const tags = [p.name === g.dealer ? 'D' : '', p.name === g.sb ? 'SB' : '', p.name === g.bb ? 'BB' : '', p.allin ? 'ALL IN' : '', p.folded ? 'fold' : ''].filter(Boolean);
        s.append(ctx.el('span', 'pk-bet', p.bet ? `bet ${p.bet}` : ''));
        if (tags.length) { const t = ctx.el('span'); tags.forEach(x => t.append(ctx.el('span', 'pk-tag', x), ' ')); s.append(t); }
        seats.append(s);
      }
      table.append(seats);
      root.append(table);

      if (g.result) root.append(ctx.el('div', 'pk-win', g.result.text));

      // my cards and my options
      const me = g.players.find(p => p.name === ctx.me);
      if (me?.hole && !me.folded) {
        const row = ctx.el('div', 'pk-me');
        const h = ctx.el('div', 'pk-hole');
        for (const c of me.hole) h.append(cardEl(c, ctx, true));
        row.append(ctx.el('b', '', 'your hand'), h);
        root.append(row);
      }
      if (g.mine && !g.result) {
        const m = g.mine, S = ctx.state;
        const ctl = ctx.el('div', 'pk-ctl');
        ctl.append(ctx.btn('Fold', () => ctx.send({ act: 'fold' }), 'bad'));
        ctl.append(ctx.btn(m.canCheck ? 'Check' : `Call ${m.toCall}`, () => ctx.send({ act: m.canCheck ? 'check' : 'call' }), 'go'));
        if (m.maxTo > g.curBet) {
          S.raise = Math.max(m.minTo, Math.min(m.maxTo, S.raise || m.minTo));
          const range = Object.assign(ctx.el('input'), { type: 'range', min: m.minTo, max: m.maxTo, step: 10, value: S.raise });
          const num = Object.assign(ctx.el('input'), { type: 'number', min: m.minTo, max: m.maxTo, value: S.raise });
          const go = ctx.btn('', () => ctx.send({ act: 'raise', to: +num.value }), 'on');
          const label = () => { go.textContent = +num.value >= m.maxTo ? 'All in' : g.curBet === 0 ? `Bet ${num.value}` : `Raise to ${num.value}`; };
          range.addEventListener('input', () => { num.value = S.raise = range.value; label(); });
          num.addEventListener('input', () => { S.raise = +num.value; range.value = num.value; label(); });
          label();
          ctl.append(range, num, go, ctx.btn('All in', () => ctx.send({ act: 'raise', to: m.maxTo })));
        }
        root.append(ctl);
      }
      const log = ctx.el('ul', 'pk-log');
      for (const l of g.log) log.append(ctx.el('li', '', l));
      root.append(log);
      stage.append(root);
    },
  });
})();
