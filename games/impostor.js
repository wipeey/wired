// impostor, in French: everyone gets a secret word — except one player, whose word is a near miss.
// Two laps of one-word clues, then a vote. Caught: the civilians who voted right score. Free: the impostor scores.
const { IMPOSTOR } = require('./words');
const { pick, shuffle, active, award } = require('./util');
const LAPS = 2;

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
const allVoted = game => game.g.order.every(p => game.gone.has(p) || game.g.votes[p]);

module.exports = {
  type: 'impostor', label: 'Impostor', min: 3, max: 8,
  startRound(game) {
    const [a, b] = pick(IMPOSTOR);
    const swap = Math.random() < 0.5;
    const order = shuffle(active(game));
    game.g = {
      civil: swap ? b : a, odd: swap ? a : b, impostor: pick(order), order, phase: 'clues', lap: 1, turn: order[0],
      clues: [], votes: {}, counts: null, result: null, seq: 0, event: 'start',
    };
  },
  action(game, who, a) {
    const g = game.g;
    if (game.phase !== 'playing') return 'no round in progress';
    if (!g.order.includes(who) || game.gone.has(who)) return 'you are watching';
    if (g.phase === 'clues') {
      if (g.turn !== who) return 'not your turn';
      const text = String(a?.clue ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 24);
      if (!text) return 'write a clue';
      g.clues.push({ by: who, lap: g.lap, text });
      g.seq++; g.event = 'clue';
      const live = g.order.filter(p => !game.gone.has(p));
      const i = live.indexOf(who);
      if (i === live.length - 1) {
        if (g.lap >= LAPS) { g.phase = 'vote'; g.turn = null; g.event = 'reveal'; return; }
        g.lap++; g.turn = live[0]; return;
      }
      g.turn = live[i + 1];
      return;
    }
    if (g.phase === 'vote') {
      if (a?.end && who === game.host) return tally(game); // the host may close the vote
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
    if (g.phase === 'clues' && g.turn === who) {
      const all = g.order, i = all.indexOf(who);
      const nxt = all.slice(i + 1).find(p => !game.gone.has(p));
      if (nxt) g.turn = nxt;
      else if (g.lap >= LAPS) { g.phase = 'vote'; g.turn = null; }
      else { g.lap++; g.turn = live[0]; }
    }
    delete g.votes[who];
    if (g.phase === 'vote' && allVoted(game)) tally(game);
  },
  view(game, who) {
    const g = game.g;
    if (!g) return null;
    const reveal = g.phase === 'reveal';
    const isPlayer = g.order.includes(who);
    return {
      phase: g.phase, lap: g.lap, laps: LAPS, turn: g.turn, order: g.order, clues: g.clues,
      word: isPlayer ? (who === g.impostor ? g.odd : g.civil) : null, // the impostor does not know they are one
      voted: Object.keys(g.votes), myVote: g.votes[who] || null, votes: reveal ? g.votes : null, counts: reveal ? g.counts : null,
      reveal: reveal ? { impostor: g.impostor, civil: g.civil, odd: g.odd } : null, result: g.result, seq: g.seq, event: g.event,
    };
  },
};
