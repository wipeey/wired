// per-game options the host can set: sanitised against the engine's own definition, so a client can never send junk.
// def: { key, label, type: 'num'|'bool'|'pick', min, max, step, def, unit?, choices?: [[value, label]], hint? }
const defaults = defs => Object.fromEntries(defs.map(d => [d.key, d.def]));
function sanitize(defs, input, base = {}) {
  const out = { ...defaults(defs), ...base };
  if (!input || typeof input !== 'object') return out;
  for (const d of defs) {
    if (!(d.key in input)) continue;
    const v = input[d.key];
    if (d.type === 'bool') out[d.key] = v === true || v === 'true' || v === 1;
    else if (d.type === 'pick') { if (d.choices.some(c => String(c[0]) === String(v))) out[d.key] = d.choices.find(c => String(c[0]) === String(v))[0]; }
    else { const n = Math.round(+v); if (Number.isFinite(n)) out[d.key] = Math.max(d.min, Math.min(d.max, n)); }
  }
  return out;
}
module.exports = { defaults, sanitize };
