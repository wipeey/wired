// hangman, in French: everyone plays one shared gallows, taking turns to guess a letter (accents are ignored)
const { HANGMAN } = require('./words');
const { pick, active, award, norm } = require('./util');
const MAX_WRONG = 7;
const OPTIONS = [
  { key: 'turnSecs', label: 'Time per guess', type: 'num', min: 0, max: 120, step: 5, def: 0, unit: 's', hint: '0 = no limit; a timeout passes the turn' },
  { key: 'wordCost', label: 'Cost of a wrong full-word guess', type: 'num', min: 1, max: 7, step: 1, def: 2, unit: ' mistakes' },
];

const nextTurn = game => {
  const g = game.g, list = active(game);
  if (!list.length) return;
  const i = list.indexOf(g.turn);
  g.turn = list[(i + 1) % list.length] ?? list[0];
};
const solved = g => [...g.word].every(ch => !/[a-z]/.test(norm(ch)) || g.letters.has(norm(ch)));
function finish(game, won, by) {
  const g = game.g;
  game.phase = 'over';
  g.result = { won, text: won ? 'the word was found' : 'hanged!' };
  if (won && by) award(game, by, 3);
  if (!won && !g.event.startsWith('lose')) g.event = 'lose';
}

module.exports = {
  type: 'hangman', label: 'Hangman', min: 1, max: 8, options: OPTIONS,
  startRound(game) {
    const list = active(game);
    game.g = { word: pick(HANGMAN), letters: new Set(), wrong: 0, turn: list[(game.round - 1) % list.length], result: null, seq: 0, event: 'start', lastBy: null, turnSecs: game.opts.turnSecs, wordCost: game.opts.wordCost, deadline: 0, clockFor: null };
  },
  action(game, who, a) {
    const g = game.g;
    if (game.phase !== 'playing') return 'no round in progress';
    if (!game.players.includes(who) || game.gone.has(who)) return 'you are watching';
    if (g.turn !== who) return 'not your turn';
    g.lastBy = who;
    if (typeof a?.word === 'string' && a.word.trim()) {
      g.seq++;
      if (norm(a.word.trim()) === norm(g.word)) {
        for (const ch of g.word) g.letters.add(norm(ch));
        g.event = 'win';
        return finish(game, true, who);
      }
      g.wrong = Math.min(MAX_WRONG, g.wrong + g.wordCost);
      g.event = 'wrong';
      if (g.wrong >= MAX_WRONG) return finish(game, false);
      return nextTurn(game);
    }
    const l = norm(String(a?.letter || ''));
    if (!/^[a-z]$/.test(l)) return 'a letter, please';
    if (g.letters.has(l)) return 'already tried';
    g.letters.add(l);
    g.seq++;
    const hits = [...g.word].filter(ch => norm(ch) === l).length;
    if (hits) {
      award(game, who, hits);
      g.event = 'right';
      if (solved(g)) { g.event = 'win'; return finish(game, true, who); }
      return nextTurn(game); // every guess passes the turn, hit or miss
    }
    g.wrong++;
    g.event = 'wrong';
    if (g.wrong >= MAX_WRONG) return finish(game, false);
    nextTurn(game);
  },
  leave(game, who) {
    const g = game.g;
    if (game.phase !== 'playing') return;
    if (!active(game).length) return finish(game, false);
    if (g.turn === who) nextTurn(game);
  },
  view(game, who) {
    const g = game.g;
    if (!g) return null;
    const over = game.phase === 'over';
    return {
      pattern: [...g.word].map(ch => (!/[a-z]/.test(norm(ch)) ? ch : g.letters.has(norm(ch)) || over ? ch : null)),
      missed: [...g.letters].filter(l => ![...g.word].some(ch => norm(ch) === l)).sort(),
      hit: [...g.letters].filter(l => [...g.word].some(ch => norm(ch) === l)).sort(),
      wrong: g.wrong, max: MAX_WRONG, turn: g.turn, word: over ? g.word : null, result: g.result, seq: g.seq, event: g.event, lastBy: g.lastBy,
      length: g.word.length, deadline: game.phase === 'playing' ? g.deadline : 0, wordCost: g.wordCost,
    };
  },
};

const E = module.exports;
function sync(game) {
  const g = game.g;
  if (!g) return;
  if (game.phase !== 'playing' || !g.turn || !g.turnSecs) { g.deadline = 0; g.clockFor = null; return; }
  if (g.clockFor !== g.turn || g.clockSeq !== g.seq) { g.clockFor = g.turn; g.clockSeq = g.seq; g.deadline = Date.now() + g.turnSecs * 1000; }
}
for (const fn of ['startRound', 'action', 'leave']) {
  const orig = E[fn];
  E[fn] = (game, ...rest) => { const r = orig.call(E, game, ...rest); sync(game); return r; };
}
E.tick = (game, now) => {
  const g = game.g;
  if (!g.deadline || now < g.deadline) return;
  g.seq++; g.event = 'wrong';
  nextTurn(game);
  sync(game);
};
