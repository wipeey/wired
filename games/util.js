// small helpers shared by the minigame engines
const crypto = require('crypto');
const rnd = n => crypto.randomInt(n);
const pick = list => list[rnd(list.length)];
function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = rnd(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
// players still in the round (a player who left mid-round stays on the list until it ends)
const active = game => game.players.filter(p => !game.gone.has(p));
const award = (game, name, n) => { game.scores[name] = (game.scores[name] || 0) + n; };
const norm = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
module.exports = { rnd, pick, shuffle, active, award, norm };
