// chess: two seats, one round = one game (colours swap each round), full rules through chess.js
const { Chess } = require('chess.js');
const { award } = require('./util');
const OPTIONS = [
  { key: 'minutes', label: 'Clock per side', type: 'num', min: 0, max: 60, step: 1, def: 0, unit: ' min', hint: '0 = no clock' },
  { key: 'inc', label: 'Increment per move', type: 'num', min: 0, max: 30, step: 1, def: 0, unit: 's' },
];

function finish(game, result) {
  const g = game.g;
  g.result = result; // { kind: 'mate'|'draw'|'resign'|'forfeit'|..., winner?: name, text }
  game.phase = 'over';
  if (result.winner) award(game, result.winner, 1);
  else for (const p of [g.white, g.black]) award(game, p, 0.5);
}

function checkEnd(game) {
  const g = game.g, c = g.chess;
  if (c.isCheckmate()) return finish(game, { kind: 'mate', winner: c.turn() === 'w' ? g.black : g.white, text: 'checkmate' });
  if (c.isStalemate()) return finish(game, { kind: 'draw', text: 'stalemate' });
  if (c.isInsufficientMaterial()) return finish(game, { kind: 'draw', text: 'draw — not enough material' });
  if (c.isThreefoldRepetition()) return finish(game, { kind: 'draw', text: 'draw — threefold repetition' });
  if (c.isDraw()) return finish(game, { kind: 'draw', text: 'draw — fifty moves' });
}

module.exports = {
  type: 'chess', label: 'Chess', min: 2, max: 2, options: OPTIONS,
  startRound(game) {
    const [a, b] = game.players;
    const flip = (game.round - 1) % 2 === 1;
    game.g = { chess: new Chess(), white: flip ? b : a, black: flip ? a : b, last: null, drawOffer: null, result: null, captured: { w: [], b: [] }, seq: 0, event: 'start',
      inc: game.opts.inc * 1000, time: game.opts.minutes ? { w: game.opts.minutes * 60000, b: game.opts.minutes * 60000 } : null, since: Date.now() };
  },
  action(game, who, a) {
    const g = game.g;
    if (game.phase !== 'playing') return 'no round in progress';
    if (who !== g.white && who !== g.black) return 'you are watching';
    const mine = who === g.white ? 'w' : 'b';
    if (a?.resign) {
      g.seq++; g.event = 'resign';
      return finish(game, { kind: 'resign', winner: who === g.white ? g.black : g.white, text: `${who} resigned` });
    }
    if (a?.draw === 'offer') { g.drawOffer = who; g.seq++; g.event = 'offer'; return; }
    if (a?.draw === 'decline') { g.drawOffer = null; g.seq++; g.event = 'click'; return; }
    if (a?.draw === 'accept') {
      if (!g.drawOffer || g.drawOffer === who) return 'no offer to accept';
      g.seq++; g.event = 'draw';
      return finish(game, { kind: 'draw', text: 'draw by agreement' });
    }
    const m = a?.move;
    if (!m || typeof m.from !== 'string' || typeof m.to !== 'string') return 'bad move';
    if (g.chess.turn() !== mine) return 'not your turn';
    let mv;
    try { mv = g.chess.move({ from: m.from, to: m.to, promotion: ['q', 'r', 'b', 'n'].includes(m.promotion) ? m.promotion : 'q' }); } catch { return 'illegal move'; }
    if (g.time) { // the mover's clock stops, with the increment
      const t = Date.now();
      g.time[mine] = Math.max(0, g.time[mine] - (t - g.since)) + g.inc;
      g.since = t;
    }
    g.drawOffer = null;
    g.last = { from: mv.from, to: mv.to };
    if (mv.captured) g.captured[mv.color === 'w' ? 'b' : 'w'].push(mv.captured); // what each side has lost
    g.seq++;
    g.event = g.chess.isCheckmate() ? 'mate' : g.chess.inCheck() ? 'check' : mv.captured ? 'capture' : 'move';
    checkEnd(game);
  },
  leave(game, who) {
    const g = game.g;
    if (game.phase !== 'playing' || (who !== g.white && who !== g.black)) return;
    g.seq++; g.event = 'resign';
    finish(game, { kind: 'forfeit', winner: who === g.white ? g.black : g.white, text: `${who} left` });
  },
  view(game, who) {
    const g = game.g;
    if (!g) return null;
    const c = g.chess;
    const color = who === g.white ? 'w' : who === g.black ? 'b' : null;
    let legal = null;
    if (game.phase === 'playing' && color && c.turn() === color) {
      legal = {};
      for (const m of c.moves({ verbose: true })) (legal[m.from] ||= []).push(m.to + (m.promotion ? '=' : ''));
    }
    return {
      white: g.white, black: g.black, color, turn: c.turn(), check: c.inCheck(), last: g.last, legal,
      board: c.board().map(r => r.map(x => (x ? x.color + x.type : null))),
      time: g.time ? { ...g.time, [c.turn()]: Math.max(0, g.time[c.turn()] - (game.phase === 'playing' ? Date.now() - g.since : 0)) } : null, ticking: game.phase === 'playing' && g.time ? c.turn() : null, moves: c.history(), captured: g.captured, drawOffer: g.drawOffer, result: g.result, seq: g.seq, event: g.event,
    };
  },
};

module.exports.tick = (game, now) => {
  const g = game.g;
  if (!g.time) return;
  const side = g.chess.turn();
  if (g.time[side] - (now - g.since) > 0) return;
  g.time[side] = 0;
  g.seq++; g.event = 'resign';
  finish(game, { kind: 'time', winner: side === 'w' ? g.black : g.white, text: `${side === 'w' ? g.white : g.black} ran out of time` });
};
