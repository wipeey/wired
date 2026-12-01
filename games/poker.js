// poker: Texas hold'em, no limit, 2–6 players. One round = one hand; chips carry over from hand to hand.
// A player who busts is topped up for the next hand. Blinds 10/20. Side pots are handled.
const crypto = require('crypto');
const { shuffle, active } = require('./util');
const OPTIONS = [
  { key: 'start', label: 'Starting chips', type: 'num', min: 100, max: 100000, step: 100, def: 1000 },
  { key: 'sb', label: 'Small blind', type: 'num', min: 1, max: 5000, step: 5, def: 10 },
  { key: 'bb', label: 'Big blind', type: 'num', min: 2, max: 10000, step: 10, def: 20 },
  { key: 'bust', label: 'When a player busts', type: 'pick', def: 'rebuy', choices: [['rebuy', 'topped up for the next hand'], ['sudden', 'sudden death: out for good']] },
  { key: 'turnSecs', label: 'Time to act', type: 'num', min: 0, max: 180, step: 5, def: 45, unit: 's', hint: '0 = no limit; a timeout folds (or checks)' },
];
const RANKS = '23456789TJQKA';
const SUITS = 'shdc';
const DECK = [...RANKS].flatMap(r => [...SUITS].map(s => r + s));
const rank = c => RANKS.indexOf(c[0]) + 2;

// ── hand ranking: [category, …tiebreakers], compared left to right ──
const CATS = ['high card', 'a pair', 'two pairs', 'three of a kind', 'a straight', 'a flush', 'a full house', 'four of a kind', 'a straight flush'];
function evalFive(cards) {
  const rs = cards.map(rank).sort((a, b) => b - a);
  const flush = cards.every(c => c[1] === cards[0][1]);
  const groups = {};
  for (const r of rs) groups[r] = (groups[r] || 0) + 1;
  const g = Object.entries(groups).map(([r, n]) => [n, +r]).sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  const uniq = [...new Set(rs)];
  let straight = 0;
  if (uniq.length === 5) {
    if (uniq[0] - uniq[4] === 4) straight = uniq[0];
    else if (uniq.join() === '14,5,4,3,2') straight = 5; // the wheel
  }
  if (straight && flush) return [8, straight];
  if (g[0][0] === 4) return [7, g[0][1], g[1][1]];
  if (g[0][0] === 3 && g[1][0] === 2) return [6, g[0][1], g[1][1]];
  if (flush) return [5, ...rs];
  if (straight) return [4, straight];
  if (g[0][0] === 3) return [3, g[0][1], g[1][1], g[2][1]];
  if (g[0][0] === 2 && g[1][0] === 2) return [2, g[0][1], g[1][1], g[2][1]];
  if (g[0][0] === 2) return [1, g[0][1], g[1][1], g[2][1], g[3][1]];
  return [0, ...rs];
}
const cmp = (a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) - (b[i] || 0); return 0; };
// the best five of five, six or seven cards
function bestOf(cards) {
  let top = null;
  const pickFive = (start, chosen) => {
    if (chosen.length === 5) { const v = evalFive(chosen); if (!top || cmp(v, top) > 0) top = v; return; }
    for (let i = start; i <= cards.length - (5 - chosen.length); i++) pickFive(i + 1, [...chosen, cards[i]]);
  };
  pickFive(0, []);
  return top;
}

const order = (g, from) => { // seats in turn order, starting after index `from`
  const n = g.seats.length;
  return Array.from({ length: n }, (_, k) => g.seats[(from + 1 + k) % n]);
};
const alive = g => g.seats.filter(p => !g.folded.has(p));
const canBet = g => alive(g).filter(p => !g.allin.has(p));
const pot = g => Object.values(g.totals).reduce((a, b) => a + b, 0);

function pay(game, who, amt) {
  const g = game.g;
  amt = Math.max(0, Math.min(amt, game.chips[who]));
  game.chips[who] -= amt;
  g.bets[who] += amt;
  g.totals[who] += amt;
  if (game.chips[who] === 0) g.allin.add(who);
  return amt;
}
function say(g, text) { g.log.push(text); if (g.log.length > 6) g.log.shift(); }

function over(game) {
  game.phase = 'over';
  for (const p of game.players) game.scores[p] = game.chips[p] ?? 0;
  if (game.opts.bust === 'sudden') {
    const rich = game.players.filter(p => game.chips[p] > 0);
    const busted = game.g.seats.filter(p => !(game.chips[p] > 0));
    const g = game.g;
    if (busted.length) g.result.text += ` · ${busted.join(', ')} ${busted.length > 1 ? 'are' : 'is'} out`;
    if (rich.length === 1) { g.result.text += ` · ${rich[0]} wins the match!`; g.result.match = rich[0]; }
  }
}
function uncontested(game) {
  const g = game.g, w = alive(game.g)[0];
  const total = pot(g);
  game.chips[w] += total;
  g.result = { showdown: false, pots: [{ amount: total, winners: [w], hand: null }], text: `${w} wins ${total} — everyone else folded` };
  g.event = 'win';
  g.seq++;
  over(game);
}
function showdown(game) {
  const g = game.g;
  g.street = 'showdown';
  const contenders = alive(g);
  const hands = Object.fromEntries(contenders.map(p => [p, bestOf([...g.hole[p], ...g.board])]));
  const left = { ...g.totals };
  const pots = [];
  while (Object.values(left).some(v => v > 0)) {
    const eligible = contenders.filter(p => left[p] > 0);
    if (!eligible.length) { // money from folded players above every contender: back into the last pot
      const rest = Object.values(left).reduce((a, b) => a + b, 0);
      if (pots.length) pots[pots.length - 1].amount += rest;
      break;
    }
    const m = Math.min(...eligible.map(p => left[p]));
    let amount = 0;
    for (const p of Object.keys(left)) { const t = Math.min(left[p], m); left[p] -= t; amount += t; }
    const top = eligible.reduce((b, p) => (!b || cmp(hands[p], hands[b]) > 0 ? p : b), null);
    const winners = eligible.filter(p => cmp(hands[p], hands[top]) === 0);
    const share = Math.floor(amount / winners.length);
    let extra = amount - share * winners.length;
    for (const w of order(g, g.dealer).filter(p => winners.includes(p))) { game.chips[w] += share + (extra-- > 0 ? 1 : 0); }
    pots.push({ amount, winners, hand: CATS[hands[top][0]] });
  }
  g.revealed = contenders;
  g.result = {
    showdown: true, pots,
    text: pots.map(p => `${p.winners.join(' & ')} win${p.winners.length === 1 ? 's' : ''} ${p.amount} with ${p.hand}`).join(' · '),
  };
  g.event = 'win';
  g.seq++;
  over(game);
}
const NEXT = { preflop: ['flop', 3], flop: ['turn', 1], turn: ['river', 1] };
function runOut(game) { // nobody left to bet against: the rest of the board is dealt, then the showdown
  const g = game.g;
  while (g.street !== 'river') { const [s, n] = NEXT[g.street]; g.street = s; for (let i = 0; i < n; i++) g.board.push(g.deck.pop()); }
  showdown(game);
}
function nextStreet(game) {
  const g = game.g;
  for (const p of g.seats) g.bets[p] = 0;
  g.curBet = 0;
  g.minRaise = g.bbAmt;
  if (g.street === 'river') return showdown(game);
  const [s, n] = NEXT[g.street];
  g.street = s;
  for (let i = 0; i < n; i++) g.board.push(g.deck.pop());
  g.event = 'deal';
  g.seq++;
  const able = canBet(g);
  if (able.length <= 1) return runOut(game);
  g.needs = new Set(able);
  g.turn = order(g, g.dealer).find(p => g.needs.has(p));
}
function advance(game, who) {
  const g = game.g;
  if (alive(g).length === 1) return uncontested(game);
  const live = [...g.needs].filter(p => !g.folded.has(p) && !g.allin.has(p));
  g.needs = new Set(live);
  if (!live.length) return nextStreet(game);
  g.turn = order(g, g.seats.indexOf(who)).find(p => g.needs.has(p));
}
function fold(game, who) {
  const g = game.g;
  g.folded.add(who);
  g.needs.delete(who);
  say(g, `${who} folds`);
  advance(game, who);
}

module.exports = {
  type: 'poker', label: 'Poker', min: 2, max: 6, options: OPTIONS,
  startRound(game) {
    const o = game.opts, bigAmt = Math.max(o.bb, o.sb * 2), smallAmt = Math.min(o.sb, bigAmt);
    game.chips ||= {};
    for (const p of game.players) {
      if (game.chips[p] === undefined) game.chips[p] = o.start;
      else if (!(game.chips[p] > 0) && o.bust === 'rebuy') game.chips[p] = o.start; // a bust player is topped up
    }
    const seats = active(game).filter(p => game.chips[p] > 0); // sudden death: the broke sit out
    if (seats.length < 2) return game.chips && Object.values(game.chips).some(c => c > 0) ? 'the match is over — reset the chips in the options to play again' : 'not enough players with chips';
    const n = seats.length;
    const g = game.g = {
      seats, deck: shuffle(DECK), hole: {}, board: [], street: 'preflop', dealer: (game.round - 1) % n, sbAmt: smallAmt, bbAmt: bigAmt, turnSecs: o.turnSecs, deadline: 0,
      bets: Object.fromEntries(seats.map(p => [p, 0])), totals: Object.fromEntries(seats.map(p => [p, 0])),
      folded: new Set(), allin: new Set(), needs: new Set(), curBet: bigAmt, minRaise: bigAmt, turn: null, result: null, revealed: [], log: [], seq: 0, event: 'start',
    };
    for (const p of seats) g.hole[p] = [g.deck.pop(), g.deck.pop()];
    const sb = n === 2 ? g.dealer : (g.dealer + 1) % n, bb = (sb + 1) % n;
    g.sb = seats[sb]; g.bb = seats[bb];
    pay(game, g.sb, smallAmt); pay(game, g.bb, bigAmt);
    g.curBet = Math.max(g.bets[g.sb], g.bets[g.bb]);
    g.needs = new Set(canBet(g));
    // heads-up the dealer (small blind) acts first; otherwise the seat after the big blind
    g.turn = order(g, bb).find(p => g.needs.has(p)) ?? null;
    say(g, `${g.sb} posts ${g.bets[g.sb]}, ${g.bb} posts ${g.bets[g.bb]}`);
    if (!g.turn || canBet(g).length <= 1) runOut(game); // the blinds put everyone (or all but one) all-in
  },
  action(game, who, a) {
    const g = game.g;
    if (game.phase !== 'playing') return 'no hand in progress';
    if (!g.seats.includes(who)) return 'you are watching';
    if (g.turn !== who) return 'not your turn';
    const toCall = g.curBet - g.bets[who];
    g.seq++;
    switch (a?.act) {
      case 'fold': g.event = 'fold'; return fold(game, who);
      case 'check':
        if (toCall > 0) return 'you must call or fold';
        g.needs.delete(who); g.event = 'click'; say(g, `${who} checks`);
        return advance(game, who);
      case 'call': {
        if (toCall <= 0) { g.needs.delete(who); g.event = 'click'; say(g, `${who} checks`); return advance(game, who); }
        const paid = pay(game, who, toCall);
        g.needs.delete(who); g.event = 'chip';
        say(g, `${who} calls ${paid}${g.allin.has(who) ? ' (all in)' : ''}`);
        return advance(game, who);
      }
      case 'raise': {
        const maxTo = g.bets[who] + game.chips[who];
        let to = Math.floor(+a.to);
        if (!Number.isFinite(to)) return 'how much?';
        to = Math.min(to, maxTo);
        const minTo = g.curBet + g.minRaise;
        if (to <= g.curBet) return 'a raise must be above the current bet';
        if (to < minTo && to < maxTo) return `the minimum raise is to ${minTo}`;
        const wasBet = g.curBet === 0;
        pay(game, who, to - g.bets[who]);
        if (to - g.curBet >= g.minRaise) g.minRaise = to - g.curBet;
        g.curBet = to;
        g.needs = new Set(canBet(g).filter(p => p !== who));
        g.event = 'chip';
        say(g, `${who} ${g.allin.has(who) ? 'is all in for' : wasBet ? 'bets' : 'raises to'} ${to}`);
        return advance(game, who);
      }
      default: g.seq--; return 'unknown action';
    }
  },
  leave(game, who) {
    const g = game.g;
    if (game.phase !== 'playing' || !g.seats.includes(who) || g.folded.has(who)) return;
    g.seq++; g.event = 'fold';
    if (g.turn === who) return fold(game, who);
    g.folded.add(who); g.needs.delete(who);
    say(g, `${who} left the table`);
    if (alive(g).length === 1) uncontested(game);
    else if (![...g.needs].length) nextStreet(game);
  },
  standings(game) {
    return game.players.map(p => ({ name: p, score: game.chips?.[p] ?? game.opts.start, unit: 'chips' }));
  },
  view(game, who) {
    const g = game.g;
    if (!g) return null;
    const mine = who === g.turn && game.phase === 'playing';
    const toCall = mine ? Math.min(g.curBet - g.bets[who], game.chips[who]) : 0;
    return {
      street: g.street, board: g.board, pot: pot(g), turn: g.turn, dealer: g.seats[g.dealer], sb: g.sb, bb: g.bb, curBet: g.curBet,
      players: g.seats.map(p => ({
        name: p, chips: game.chips[p] ?? 0, bet: g.bets[p], folded: g.folded.has(p), allin: g.allin.has(p),
        hole: p === who || g.revealed.includes(p) ? g.hole[p] : g.folded.has(p) ? null : ['??', '??'],
      })),
      you: g.seats.includes(who) ? who : null,
      mine: mine ? { toCall, canCheck: toCall === 0, minTo: Math.min(g.curBet + g.minRaise, g.bets[who] + game.chips[who]), maxTo: g.bets[who] + game.chips[who] } : null,
      result: g.result, log: g.log, seq: g.seq, event: g.event, blinds: [g.sbAmt, g.bbAmt], deadline: g.result ? 0 : g.deadline, sudden: game.opts.bust === 'sudden',
    };
  },
};
// the clock: whoever's turn it is gets turnSecs; a timeout checks if it is free, folds otherwise
const E = module.exports;
function sync(game) {
  const g = game.g;
  if (!g) return;
  if (game.phase !== 'playing' || !g.turn || !g.turnSecs) { g.deadline = 0; g.clockFor = null; return; }
  if (g.clockFor !== g.turn) { g.clockFor = g.turn; g.deadline = Date.now() + g.turnSecs * 1000; }
}
for (const fn of ['startRound', 'action', 'leave']) {
  const orig = E[fn];
  E[fn] = (game, ...rest) => { const r = orig.call(E, game, ...rest); sync(game); return r; };
}
E.tick = (game, now) => {
  const g = game.g;
  if (!g.deadline || now < g.deadline || !g.turn) return;
  const who = g.turn;
  g.seq++; g.event = 'fold';
  E.action(game, who, { act: g.curBet - g.bets[who] > 0 ? 'fold' : 'check' });
};
E.reset = game => { game.chips = {}; for (const p of game.players) game.scores[p] = 0; };
module.exports._eval = { evalFive, bestOf, cmp };
