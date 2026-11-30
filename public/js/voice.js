// WIRED — voice changer. The microphone goes through a Web Audio chain before it leaves:
// a real-time pitch shifter and a glitch crusher (AudioWorklets), filters, ring modulation, distortion, reverb…
// WVoice.process(micStream) → { stream, setVoice(id), monitor(on), destroy() } · WVoice.open() → the picker window
window.WVoice = (() => {
  // ── the worklets: pitch shift (two crossfading read heads on a delay line) and a glitch crusher ──
  const WORKLETS = `
  class Pitch extends AudioWorkletProcessor {
    static get parameterDescriptors() { return [{ name: 'ratio', defaultValue: 1, minValue: 0.25, maxValue: 4, automationRate: 'k-rate' }]; }
    constructor() { super(); this.N = 16384; this.buf = new Float32Array(this.N); this.w = 0; this.p = 0; this.W = Math.round(sampleRate * 0.045); }
    tap(d) {
      const pos = this.w - d - 1, i = Math.floor(pos), f = pos - i, N = this.N;
      const a = this.buf[((i % N) + N) % N], b = this.buf[(((i + 1) % N) + N) % N];
      return a + (b - a) * f;
    }
    process(inputs, outputs, params) {
      const inp = inputs[0][0], out = outputs[0][0];
      if (!inp || !out) return true;
      const r = params.ratio[0], W = this.W, step = (1 - r) / W;
      for (let n = 0; n < inp.length; n++) {
        this.buf[this.w] = inp[n];
        this.w = (this.w + 1) % this.N;
        this.p = (this.p + step) % 1; if (this.p < 0) this.p += 1;
        const p2 = (this.p + 0.5) % 1;
        const g1 = 0.5 - 0.5 * Math.cos(2 * Math.PI * this.p), g2 = 0.5 - 0.5 * Math.cos(2 * Math.PI * p2);
        out[n] = r === 1 ? inp[n] : this.tap(this.p * W) * g1 + this.tap(p2 * W) * g2;
      }
      return true;
    }
  }
  class Crush extends AudioWorkletProcessor {
    static get parameterDescriptors() { return [
      { name: 'bits', defaultValue: 6, automationRate: 'k-rate' },
      { name: 'hold', defaultValue: 4, automationRate: 'k-rate' },
      { name: 'stutter', defaultValue: 1.5, automationRate: 'k-rate' },
    ]; }
    constructor() { super(); this.N = Math.round(sampleRate * 0.6); this.ring = new Float32Array(this.N); this.w = 0; this.h = 0; this.last = 0; this.st = null; }
    process(inputs, outputs, params) {
      const inp = inputs[0][0], out = outputs[0][0];
      if (!inp || !out) return true;
      const q = Math.pow(2, params.bits[0] - 1), hold = Math.max(1, params.hold[0] | 0);
      // now and then, a slice of the last 60 ms repeats a few times
      if (!this.st && Math.random() < params.stutter[0] * inp.length / sampleRate) {
        const L = Math.round(sampleRate * 0.06);
        this.st = { start: (this.w - L + this.N) % this.N, L, pos: 0, total: L * (2 + Math.floor(Math.random() * 3)) };
      }
      for (let n = 0; n < inp.length; n++) {
        this.ring[this.w] = inp[n];
        this.w = (this.w + 1) % this.N;
        let s = inp[n];
        if (this.st) {
          s = this.ring[(this.st.start + (this.st.pos % this.st.L)) % this.N];
          if (++this.st.pos >= this.st.total) this.st = null;
        }
        if (this.h++ % hold === 0) this.last = Math.round(s * q) / q;
        out[n] = this.last;
      }
      return true;
    }
  }
  registerProcessor('wired-pitch', Pitch);
  registerProcessor('wired-crush', Crush);`;
  const workletUrl = URL.createObjectURL(new Blob([WORKLETS], { type: 'application/javascript' }));

  // ── building blocks ──
  function kit(ctx, started) {
    const G = v => { const g = ctx.createGain(); g.gain.value = v; return g; };
    const F = (type, f, q = 0.7, gain = 0) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; b.gain.value = gain; return b; };
    const OSC = (type, f) => { const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; o.start(); started.push(o); return o; };
    const pitch = r => new AudioWorkletNode(ctx, 'wired-pitch', { parameterData: { ratio: r }, outputChannelCount: [1] });
    const crush = (bits, hold, stutter) => new AudioWorkletNode(ctx, 'wired-crush', { parameterData: { bits, hold, stutter }, outputChannelCount: [1] });
    const shaper = k => {
      const s = ctx.createWaveShaper(), n = 2048, c = new Float32Array(n);
      for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = ((1 + k) * x) / (1 + k * Math.abs(x)); }
      s.curve = c;
      s.oversample = '4x';
      return s;
    };
    const reverb = (sec, decay) => {
      const len = Math.round(ctx.sampleRate * sec), buf = ctx.createBuffer(2, len, ctx.sampleRate);
      for (let ch = 0; ch < 2; ch++) { const d = buf.getChannelData(ch); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay); }
      const c = ctx.createConvolver();
      c.buffer = buf;
      return c;
    };
    // multiplies the voice by a tone: the metallic, inhuman edge
    const ring = (type, f) => { const g = ctx.createGain(); g.gain.value = 0; OSC(type, f).connect(g.gain); return g; };
    // a short delay swinging back and forth: vibrato / flanger
    const wobble = (base, depth, rate, feedback = 0) => {
      const d = ctx.createDelay(0.1);
      d.delayTime.value = base;
      const lfo = OSC('sine', rate), amt = G(depth);
      lfo.connect(amt).connect(d.delayTime);
      if (feedback) { const fb = G(feedback); d.connect(fb).connect(d); }
      return d;
    };
    const tremolo = (rate, depth) => { const g = G(1 - depth); const lfo = OSC('sine', rate), amt = G(depth); lfo.connect(amt).connect(g.gain); return g; };
    const hiss = level => {
      const len = ctx.sampleRate * 2, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      const s = ctx.createBufferSource();
      s.buffer = buf;
      s.loop = true;
      s.start();
      started.push(s);
      const out = G(level);
      s.connect(F('bandpass', 3000, 0.8)).connect(out);
      return out;
    };
    // a → b → c …
    const line = (...n) => { n.reduce((a, b) => (a.connect(b), b)); return n[n.length - 1]; };
    return { G, F, OSC, pitch, crush, shaper, reverb, ring, wobble, tremolo, hiss, line };
  }

  // ── the voices ──
  const VOICES = [
    { id: 'off', name: 'normal', face: '[ ._. ]', build: (k, i, o) => i.connect(o) },
    { id: 'alien', name: 'alien', face: '[ o_O ]', build: (k, i, o) => {
      const p = k.line(i, k.pitch(1.35));
      const sum = k.G(1);
      k.line(p, k.ring('sine', 62), k.G(0.75), sum);
      k.line(p, k.G(0.35), sum);
      k.line(sum, k.F('peaking', 2600, 1, 6), k.wobble(0.004, 0.002, 0.45, 0.55), o);
    } },
    { id: 'child', name: 'child', face: '[ ^_^ ]', build: (k, i, o) => k.line(i, k.F('highpass', 220), k.pitch(1.6), k.F('peaking', 3200, 1, 5), o) },
    { id: 'demon', name: 'demon', face: '[ >:E ]', build: (k, i, o) => {
      const d = k.line(i, k.pitch(0.58), k.shaper(28), k.F('lowshelf', 180, 0.7, 9), k.G(0.28));
      d.connect(o);
      k.line(d, k.reverb(2.4, 2.4), k.G(0.3), o);
      k.line(i, k.pitch(0.5), k.G(0.18), o); // a second, lower throat
    } },
    { id: 'robot', name: 'robot', face: '[ #_# ]', build: (k, i, o) => {
      const sum = k.G(1);
      k.line(i, k.ring('sine', 48), k.G(1.2), sum);
      k.line(i, k.G(0.25), sum);
      k.line(sum, k.wobble(0.009, 0, 0, 0.6), k.F('bandpass', 1200, 0.6), k.G(1.6), o);
    } },
    { id: 'chipmunk', name: 'chipmunk', face: '[ :3 ]', build: (k, i, o) => k.line(i, k.pitch(1.95), k.F('highshelf', 4000, 0.7, -3), o) },
    { id: 'giant', name: 'giant', face: '[ O_O ]', build: (k, i, o) => {
      const g = k.line(i, k.pitch(0.68), k.F('lowpass', 2200), k.F('lowshelf', 150, 0.7, 7));
      g.connect(o);
      k.line(g, k.reverb(1.3, 3), k.G(0.3), o);
    } },
    { id: 'walkie', name: 'walkie-talkie', face: '[ ~=~ ]', build: (k, i, o) => {
      k.line(i, k.F('highpass', 450, 0.9), k.F('lowpass', 2600, 0.9), k.shaper(14), k.G(0.8), o);
      k.hiss(0.02).connect(o);
    } },
    { id: 'ghost', name: 'ghost', face: '[ ~o~ ]', build: (k, i, o) => {
      const g = k.line(i, k.pitch(1.15), k.wobble(0.006, 0.0025, 4.5), k.tremolo(5, 0.35));
      k.line(g, k.G(1.1), o);
      k.line(g, k.reverb(3.6, 1.6), k.G(1.6), o);
    } },
    { id: 'underwater', name: 'underwater', face: '[ °o° ]', build: (k, i, o) => {
      const lp = k.F('lowpass', 650, 3);
      const sweep = k.OSC('sine', 0.3), amt = k.G(220);
      sweep.connect(amt).connect(lp.frequency);
      k.line(i, lp, k.wobble(0.005, 0.0015, 6), k.tremolo(9, 0.25), k.G(1.4), o);
    } },
    { id: 'glitch', name: 'glitch', face: '[ #?! ]', build: (k, i, o) => k.line(i, k.crush(6, 4, 1.6), k.F('highshelf', 3000, 0.7, 3), o) },
  ];
  const KEY = 'wired.voice';
  const current = () => (VOICES.some(v => v.id === localStorage.getItem(KEY)) ? localStorage.getItem(KEY) : 'off');

  // the mic → effects → a new stream (its track is what the call sends; voices swap inside, the track stays)
  let active = null; // the live chain (one at a time: a call, or the preview)
  async function process(raw) {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    await ctx.audioWorklet.addModule(workletUrl);
    const src = ctx.createMediaStreamSource(raw);
    const input = ctx.createGain();
    src.connect(input);
    const out = ctx.createGain();
    const limit = ctx.createDynamicsCompressor(); // a limiter at the end: no voice ever clips
    limit.threshold.value = -6;
    limit.knee.value = 4;
    limit.ratio.value = 12;
    limit.attack.value = 0.003;
    limit.release.value = 0.15;
    const dest = ctx.createMediaStreamDestination();
    dest.channelCount = 1;
    out.connect(limit).connect(dest);
    const ear = ctx.createGain(); // "listen to myself"
    ear.gain.value = 0;
    limit.connect(ear).connect(ctx.destination);
    let started = [];
    function setVoice(id) {
      input.disconnect();
      started.forEach(s => { try { s.stop(); } catch {} });
      started = [];
      const v = VOICES.find(x => x.id === id) || VOICES[0];
      // a fresh middle each time; the old nodes are dropped with the disconnect
      const mid = ctx.createGain();
      input.connect(mid);
      v.build(kit(ctx, started), mid, out);
      localStorage.setItem(KEY, v.id);
      paint();
    }
    setVoice(current());
    const fx = {
      stream: dest.stream,
      ctx,
      setVoice,
      monitor: on => (ear.gain.value = on ? 1 : 0),
      destroy() {
        started.forEach(s => { try { s.stop(); } catch {} });
        ctx.close().catch(() => {});
        if (active === fx) active = null;
      },
    };
    active = fx;
    return fx;
  }

  // ── the picker window ──
  let win = null, preview = null; // preview = { raw, fx } when trying voices outside a call
  function paint() {
    if (!win) return;
    const id = current();
    win.el.querySelectorAll('.vx-tile').forEach(t => t.setAttribute('aria-pressed', String(t.dataset.id === id)));
  }
  async function startPreview() {
    if (preview || active) return;
    try {
      const raw = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      preview = { raw, fx: await process(raw) };
    } catch {
      preview = null;
    }
  }
  function stopPreview() {
    if (!preview) return;
    preview.fx.destroy();
    preview.raw.getTracks().forEach(t => t.stop());
    preview = null;
  }
  function open() {
    if (win) return;
    const body = document.createElement('div');
    body.className = 'vx';
    const grid = document.createElement('div');
    grid.className = 'vx-grid';
    for (const v of VOICES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'vx-tile';
      b.dataset.id = v.id;
      b.innerHTML = `<span class="vx-face"></span><span class="vx-name"></span>`;
      b.querySelector('.vx-face').textContent = v.face;
      b.querySelector('.vx-name').textContent = v.name;
      b.addEventListener('click', () => {
        localStorage.setItem(KEY, v.id);
        (active || preview?.fx)?.setVoice(v.id);
        paint();
      });
      grid.append(b);
    }
    const ear = document.createElement('label');
    ear.className = 'vx-ear';
    const cb = Object.assign(document.createElement('input'), { type: 'checkbox' });
    ear.append(cb, ' listen to myself (use headphones)');
    cb.addEventListener('change', async () => {
      if (cb.checked && !active) await startPreview();
      (active || preview?.fx)?.monitor(cb.checked);
      if (!cb.checked && preview) stopPreview();
    });
    const note = document.createElement('p');
    note.className = 'whisper vx-note';
    note.textContent = 'the voice you pick is the one your calls send. it changes live, mid-call.';
    body.append(grid, ear, note);
    win = WWin.open({
      id: 'voice', title: 'voice changer', body, width: 430,
      buttons: [{ label: 'OK', fn: w => w.close(), primary: true }],
      onClose: () => { active?.monitor(false); stopPreview(); win = null; },
    });
    paint();
  }

  return { process, open, voices: VOICES, current };
})();
