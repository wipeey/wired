// WIRED — chess, 16-bit: pixel pieces drawn from character grids; the server (chess.js) checks every rule.
(() => {
  const G = WGames;
  // 12×12 pieces. k outline · f fill · h highlight · s shade
  const P = {
    p: ['............', '....kkkk....', '...kfhffk...', '...kffffk...', '....kffk....', '....kffk....', '...kffffk...', '....kffk....', '...kfffsk...', '..kffffffk..', '..kkkkkkkk..', '............'],
    r: ['............', '..kk.kk.kk..', '..kfkkfkfk..', '..kffffffk..', '...kfhffk...', '...kffffk...', '...kffffk...', '...kffffk...', '..kfffffsk..', '.kfffffffsk.', '.kkkkkkkkkk.', '............'],
    n: ['............', '....kkk.....', '...kfffk....', '..kffhffk...', '.kffkfffffk.', '.kkfffffffk.', '...kkffffk..', '....kfffk...', '...kfffffk..', '..kfffffffk.', '..kkkkkkkkk.', '............'],
    b: ['.....kk.....', '....kffk....', '...kfhffk...', '...kfkffk...', '...kffffk...', '....kffk....', '....kffk....', '...kffffk...', '..kfffffsk..', '.kfffffffsk.', '.kkkkkkkkkk.', '............'],
    q: ['.k.k.kk.k.k.', '.kfkkffkkfk.', '..kffffffk..', '..kfhffffk..', '...kffffk...', '...kffffk...', '....kffk....', '...kffffk...', '..kfffffsk..', '.kfffffffsk.', '.kkkkkkkkkk.', '............'],
    k: ['.....kk.....', '...kkffkk...', '...kkffkk...', '.kkkkffkkkk.', '.kfffhffffk.', '..kfffffsk..', '...kfhffk...', '...kffffk...', '..kfffffsk..', '.kfffffffsk.', '.kkkkkkkkkk.', '............'],
  };
  const PAL = {
    w: { k: '#0a0a1c', f: '#f4f0e0', h: '#ffffff', s: '#b4a8c8' },
    b: { k: '#0a0a1c', f: '#34346a', h: '#7a7ac0', s: '#1c1c44' },
  };
  const piece = (code, px = 4) => G.sprite(P[code[1]], PAL[code[0]], px);
  window.__chessPieces = P; // for the sprite check

  const FILES = 'abcdefgh';
  const mmss = ms => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const NAMES = { p: 'pawn', r: 'rook', n: 'knight', b: 'bishop', q: 'queen', k: 'king' };

  G.register('chess', {
    width: 700,
    rules: 'click a piece, then a square. Win a game: 1 point, draw: ½ each.',
    turnOf: g => (g.result ? null : g.turn === 'w' ? g.white : g.black),
    myTurn: (g, v, me) => !g.result && g.color === g.turn,
    sound: (g, v, me) => {
      if (g.event === 'mate' || g.event === 'resign' || g.event === 'draw') {
        if (g.event === 'draw' || !g.result?.winner) return 'draw';
        return g.result.winner === me ? 'win' : g.color ? 'lose' : 'mate';
      }
      return g.event;
    },
    render(stage, g, ctx) {
      const S = ctx.state;
      const flip = g.color === 'b';
      if (S.round !== ctx.full.round) { S.round = ctx.full.round; S.sel = null; S.promo = null; }
      if (g.result || !g.legal) S.sel = null;
      const root = ctx.el('div', 'ch');
      const bar = (name, color) => {
        const b = ctx.el('div', 'ch-bar' + (!g.result && g.turn === color ? ' turn' : ''));
        b.append(ctx.avatar(name), ctx.el('b', '', `${name} (${color === 'w' ? 'white' : 'black'})`));
        const cap = ctx.el('span', 'cap');
        for (const c of g.captured[color === 'w' ? 'b' : 'w']) cap.append(piece((color === 'w' ? 'b' : 'w') + c, 1)); // what this side has taken
        b.append(cap);
        if (g.time) {
          const left = g.time[color];
          const run = g.ticking === color;
          const clk = run ? ctx.timer(Date.now() + ctx.skew() + left, 'ch-clock') : ctx.el('span', 'mg-timer ch-clock', mmss(left));
          b.append(clk);
        }
        return b;
      };
      root.append(bar(flip ? g.white : g.black, flip ? 'w' : 'b'));

      const board = ctx.el('div', 'ch-board');
      const targets = S.sel && g.legal ? (g.legal[S.sel] || []) : [];
      for (let vr = 0; vr < 8; vr++) for (let vc = 0; vc < 8; vc++) {
        const r = flip ? 7 - vr : vr, c = flip ? 7 - vc : vc;
        const sq = FILES[c] + (8 - r);
        const code = g.board[r][c];
        const b = Object.assign(ctx.el('button', 'ch-sq' + ((r + c) % 2 ? ' dark' : '')), { type: 'button' });
        b.setAttribute('aria-label', `${sq}${code ? ' ' + (code[0] === 'w' ? 'white' : 'black') + ' ' + NAMES[code[1]] : ''}`);
        if (g.last && (g.last.from === sq || g.last.to === sq)) b.classList.add('last');
        if (g.check && code && code[1] === 'k' && code[0] === g.turn) b.classList.add('check');
        if (S.sel === sq) b.classList.add('sel');
        const t = targets.find(x => x.slice(0, 2) === sq);
        if (t) b.classList.add('dot', ...(code ? ['cap'] : []));
        if (vc === 0) b.append(ctx.el('span', 'rk', String(8 - r)));
        if (code) b.append(piece(code, 4));
        b.addEventListener('click', () => {
          if (!g.legal || g.result) return;
          if (t) {
            if (t.endsWith('=')) { S.promo = { from: S.sel, to: sq }; return ctx.redraw(); }
            ctx.send({ move: { from: S.sel, to: sq } });
            S.sel = null;
            return;
          }
          S.promo = null;
          S.sel = g.legal[sq] ? sq : null;
          if (S.sel) ctx.sfx('select');
          ctx.redraw();
        });
        board.append(b);
      }
      root.append(board);
      root.append(bar(flip ? g.black : g.white, flip ? 'b' : 'w'));
      if (S.promo) {
        const pr = ctx.el('div', 'ch-promo');
        for (const p of ['q', 'r', 'b', 'n']) {
          const b = Object.assign(ctx.el('button'), { type: 'button', title: NAMES[p] });
          b.append(piece(g.color + p, 4));
          b.addEventListener('click', () => { ctx.send({ move: { ...S.promo, promotion: p } }); S.promo = null; S.sel = null; });
          pr.append(b);
        }
        root.append(ctx.el('span', 'whisper', 'promote to:'), pr);
      }
      stage.append(root);
    },
    side(side, g, ctx) {
      const box = ctx.el('div', 'ch-ctl');
      box.append(ctx.el('p', 'mg-h', g.result ? g.result.text : g.check ? 'check!' : `${g.turn === 'w' ? 'white' : 'black'} to move`));
      if (g.color && !g.result) {
        if (g.drawOffer && g.drawOffer !== ctx.me) {
          box.append(ctx.el('p', 'mg-watch', `${g.drawOffer} offers a draw`), ctx.btn('Accept', () => ctx.send({ draw: 'accept' }), 'go'), ctx.btn('Decline', () => ctx.send({ draw: 'decline' })));
        } else if (g.drawOffer) box.append(ctx.el('p', 'mg-watch', 'draw offered…'));
        else box.append(ctx.btn('Offer draw', () => ctx.send({ draw: 'offer' })));
        box.append(ctx.btn('Resign', () => { if (confirm('resign this game?')) ctx.send({ resign: true }); }, 'bad'));
      }
      const mv = ctx.el('div', 'ch-moves');
      for (let i = 0; i < g.moves.length; i += 2) mv.append(ctx.el('span', 'n', `${i / 2 + 1}.`), ctx.el('span', '', g.moves[i]), ctx.el('span', '', g.moves[i + 1] || ''));
      box.append(mv);
      side.append(box);
      requestAnimationFrame(() => { mv.scrollTop = mv.scrollHeight; });
    },
  });
})();
