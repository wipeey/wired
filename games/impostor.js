// impostor, in French: everyone gets a secret word — except one player, whose word is a near miss.
// Two laps of one-word clues, then a vote. Caught: the civilians who voted right score. Free: the impostor scores.
const { IMPOSTOR } = require('./words');
const { pick, shuffle, active, award } = require('./util');

const OPTIONS = [
  { key: 'clueSecs', label: 'Time per clue', type: 'num', min: 0, max: 180, step: 5, def: 30, unit: 's', hint: '0 = no limit' },
  { key: 'voteSecs', label: 'Time to vote', type: 'num', min: 0, max: 300, step: 5, def: 60, unit: 's', hint: '0 = no limit' },
  { key: 'laps', label: 'Clue laps', type: 'num', min: 1, max: 5, step: 1, def: 2 },
  { key: 'earlyVote', label: 'Vote before the last lap ends', type: 'bool', def: true },
];

function finish(game, text, impostorCaught) {
  const g = game.g;
  game.phase = 'over';
  g.phase = 'reveal';
  g.result = { caught: impostorCaught, text };
  g.event = impostorCaught ? 'win' : 'lose';
  g.seq++;
}
function tally(game) {
  const g = game.g;
  const counts = {};
  for (const v of Object.values(g.votes)) counts[v] = (counts[v] || 0) + 1;
  const top = Math.max(0, ...Object.values(counts));
  const leaders = Object.keys(counts).filter(n => counts[n] === top);
  const caught = leaders.length === 1 && leaders[0] === g.impostor;
  for (const p of g.order) {
    if (p === g.impostor) { if (!caught) award(game, p, 3); }
    else if (caught && g.votes[p] === g.impostor) award(game, p, 2);
  }
  g.counts = counts;
  finish(game, caught ? `${g.impostor} was the impostor — caught!` : leaders.length > 1 ? 'a tie: the impostor walks free' : `${g.impostor} was the impostor — and got away`, caught);
}
const setClock = (g, secs) => { g.deadline = secs ? Date.now() + secs * 1000 : 0; };
function toVote(game) {
  const g = game.g;
  g.phase = 'vote'; g.turn = null; g.event = 'reveal';
  setClock(g, g.voteSecs);
}
// the clue giver is done (spoke, ran out of time, or left): on to the next one, the next lap, or the vote
function passTurn(game, who) {
  const g = game.g;
  const live = g.order.filter(p => !game.gone.has(p));
  const after = g.order.slice(g.order.indexOf(who) + 1).find(p => !game.gone.has(p));
  if (after) { g.turn = after; setClock(g, g.clueSecs); return; }
  if (g.lap >= g.laps) return toVote(game);
  g.lap++; g.turn = live[0]; setClock(g, g.clueSecs);
}
const allVoted = game => game.g.order.every(p => game.gone.has(p) || game.g.votes[p]);

module.exports = {
  type: 'impostor', label: 'Impostor', min: 3, max: 8, options: OPTIONS,
  startRound(game) {
    const [a, b] = pick(IMPOSTOR);
    const swap = Math.random() < 0.5;
    const order = shuffle(active(game));
    const o = game.opts;
    game.g = {
      laps: o.laps, clueSecs: o.clueSecs, voteSecs: o.voteSecs, earlyVote: o.earlyVote, deadline: o.clueSecs ? Date.now() + o.clueSecs * 1000 : 0,
      civil: swap ? b : a, odd: swap ? a : b, impostor: pick(order), order, phase: 'clues', lap: 1, turn: order[0],
      clues: [], votes: {}, counts: null, result: null, seq: 0, event: 'start',
    };
  },
  action(game, who, a) {
    const g = game.g;
    if (game.phase !== 'playing') return 'no round in progress';
    if (!g.order.includes(who) || game.gone.has(who)) return 'you are watching';
    if (g.phase === 'clues' && a?.vote === undefined) {
      if (g.turn !== who) return 'not your turn';
      const text = String(a?.clue ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 24);
      if (!text) return 'write a clue';
      g.clues.push({ by: who, lap: g.lap, text });
      g.seq++; g.event = 'clue';
      return passTurn(game, who);
    }
    if (g.phase === 'vote' || g.phase === 'clues') {
      if (g.phase === 'vote' && a?.end && who === game.host) return tally(game); // the host may close the vote
      if (g.phase === 'clues' && !g.earlyVote) return 'the vote opens after the last lap';
      const v = a?.vote;
      if (!g.order.includes(v) || v === who || game.gone.has(v)) return 'pick someone else';
      g.votes[who] = v;
      g.seq++; g.event = 'click';
      if (allVoted(game)) tally(game);
    }
  },
  leave(game, who) {
    const g = game.g;
    if (game.phase !== 'playing' || !g.order.includes(who)) return;
    const live = g.order.filter(p => !game.gone.has(p));
    if (who === g.impostor) {
      for (const p of live) award(game, p, 1);
      return finish(game, `${who}, the impostor, ran away`, true);
    }
    if (live.length < 3) return finish(game, 'too few players left: round cancelled', false);
    if (g.phase === 'clues' && g.turn === who) passTurn(game, who);
    delete g.votes[who];
    if (g.phase === 'vote' && allVoted(game)) tally(game);
  },
  tick(game, now) {
    const g = game.g;
    if (!g.deadline || now < g.deadline) return;
    if (g.phase === 'clues') {
      const who = g.turn;
      g.clues.push({ by: who, lap: g.lap, text: '…', skipped: true });
      g.seq++; g.event = 'wrong';
      passTurn(game, who);
    } else if (g.phase === 'vote') tally(game);
  },
  view(game, who) {
    const g = game.g;
    if (!g) return null;
    const reveal = g.phase === 'reveal';
    const isPlayer = g.order.includes(who);
    return {
      phase: g.phase, lap: g.lap, laps: g.laps, deadline: g.phase === 'reveal' ? 0 : g.deadline, earlyVote: g.earlyVote, turn: g.turn, order: g.order, clues: g.clues,
      word: isPlayer ? (who === g.impostor ? g.odd : g.civil) : null, // the impostor does not know they are one
      voted: Object.keys(g.votes), myVote: g.votes[who] || null, votes: reveal ? g.votes : null, counts: reveal ? g.counts : null,
      reveal: reveal ? { impostor: g.impostor, civil: g.civil, odd: g.odd } : null, result: g.result, seq: g.seq, event: g.event,
    };
  },
};
