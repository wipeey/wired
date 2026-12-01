// WIRED — group voice calls. WebRTC mesh: every member is connected to every other member;
// the server only relays signaling. A coturn relay (TURN) is used when two browsers can't reach each other.
// initCalls(socket, getOnline) → { placeCall(name) }
window.initCalls = function initCalls(socket, getOnline = () => []) {
  const $ = id => document.getElementById(id);
  const win = $('callwin');
  const me = () => document.getElementById('me')?.textContent;
  let closeTimer = null;
  const baseTitle = document.title;

  // call = { id, stream, peers: Map(sid → peer), invited: [], queue: [], since, tick, raf, mixAn, localAn, nodes, micOff }
  // peer = { sid, name, pc, pending, an, gain, audio, state, route, why, localTypes }
  let call = null;
  let ringing = null; // an incoming call not answered yet: { callId, from, others }
  let iceServers = [];

  // ── the window ────────────────────────────────────────────────
  function phoneIcon(ring) {
    const box = $('callIcon');
    box.className = 'call-icon' + (ring ? ' ringing' : '');
    if (ring) {
      const a = WIcon.make('phonering', 2), b = WIcon.make('phonepad', 2);
      a.classList.add('f1');
      b.classList.add('f2');
      box.replaceChildren(a, b);
    } else box.replaceChildren(WIcon.make('phonepad', 2));
  }
  function show({ title, text, sub = '', ring = false, actions = [], live = false }) {
    clearTimeout(closeTimer);
    $('callTitle').textContent = title;
    $('callText').textContent = text;
    $('callSub').textContent = sub;
    $('callLive').hidden = !live;
    if (!live) $('callPick').hidden = true;
    phoneIcon(ring);
    $('callActions').replaceChildren(...actions.map(actionButton));
    win.hidden = false;
  }
  // a call control: an icon button when it has an icon (the label becomes its tooltip), a text button otherwise
  function actionButton({ label, fn, primary, cls, icon }) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'w95btn' + (primary ? ' primary' : '') + (cls ? ` ${cls}` : '') + (icon ? ' ibtn' : '');
    if (icon) { b.append(WIcon.make(icon, 2)); b.title = label; b.ariaLabel = label; } else b.textContent = label;
    b.addEventListener('click', fn);
    return b;
  }
  const sub = text => ($('callSub').textContent = text);

  // drag by the title bar, like it's 1995
  $('callBar').addEventListener('pointerdown', e => {
    if (e.target.closest('button')) return;
    const r = win.getBoundingClientRect();
    const dx = e.clientX - r.left, dy = e.clientY - r.top;
    const move = ev => {
      win.style.left = `${Math.max(0, Math.min(innerWidth - r.width, ev.clientX - dx))}px`;
      win.style.top = `${Math.max(0, Math.min(innerHeight - r.height, ev.clientY - dy))}px`;
      win.style.transform = 'none';
    };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  });
  $('callX').addEventListener('click', () => (call || ringing ? hangup() : (win.hidden = true)));

  // ── microphone, with errors a person can act on ──────────────
  function micError(e) {
    switch (e?.name) {
      case 'NotAllowedError': return 'microphone blocked — allow it from the padlock in the address bar, then try again';
      case 'NotFoundError': return 'no microphone found on this computer';
      case 'NotReadableError': return 'the microphone is busy — another program is using it';
      case 'OverconstrainedError': return 'this microphone refused the audio settings';
      case 'SecurityError': return 'calls need https';
      default: return e?.message || 'no microphone';
    }
  }
  async function getMic() {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('calls need https'), { name: 'SecurityError' });
    const base = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    try { return await navigator.mediaDevices.getUserMedia({ audio: { ...base, ...WDevices.exact(WDevices.pref('mic')) } }); }
    catch (e) { // the chosen microphone is gone: the default one then
      if (WDevices.pref('mic') && /Overconstrained|NotFound/.test(e?.name)) return navigator.mediaDevices.getUserMedia({ audio: base });
      throw e;
    }
  }
  // the mic goes through the voice changer; what leaves is its output (or the raw mic if that fails)
  async function useVoice(raw) {
    call.raw = raw;
    try {
      call.fx = await WVoice.process(raw);
      call.stream = call.fx.stream;
    } catch (e) {
      console.warn('[call] voice changer unavailable, raw mic used', e);
      call.stream = raw;
    }
  }
  async function loadIce() {
    // fresh each call: relay credentials expire
    try { iceServers = (await (await fetch('/api/config')).json()).iceServers || []; } catch { iceServers = []; }
  }

  // ── audio graph: each voice through its own gain (mute / up to 200%), all into one scope ──
  let ctx = null;
  function audioCtx() {
    if (!ctx) { ctx = new (window.AudioContext || window.webkitAudioContext)(); WDevices.route(ctx); }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }
  addEventListener('pointerdown', () => ctx?.state === 'suspended' && ctx.resume().catch(() => {}));
  const volKey = name => `wired.peervol.${name}`;
  const peerVol = name => Math.min(200, Math.max(0, +(localStorage.getItem(volKey(name)) ?? localStorage.getItem('wired.peerVol') ?? 100)));
  const applyGain = peer => peer.gain && (peer.gain.gain.value = peer.muted || call?.deaf ? 0 : peerVol(peer.name) / 100);

  function attachRemote(peer, stream) {
    if (peer.gain || !call) return;
    // Chrome only feeds a remote WebRTC stream to Web Audio if a media element also plays it: keep one, silent
    peer.audio = Object.assign(document.createElement('audio'), { autoplay: true, muted: true });
    peer.audio.srcObject = stream;
    $('callAudio').append(peer.audio);
    peer.audio.play().catch(() => {});
    const ac = audioCtx();
    const src = ac.createMediaStreamSource(stream);
    peer.an = Object.assign(ac.createAnalyser(), { fftSize: 256, smoothingTimeConstant: 0.6 });
    peer.gain = ac.createGain();
    src.connect(peer.an);
    if (call.mixAn) src.connect(call.mixAn);
    src.connect(peer.gain).connect(ac.destination);
    peer.nodes = [src, peer.gain];
    applyGain(peer);
  }

  // ── one connection per other member ──────────────────────────
  function createPeer(sid, name, initiator) {
    const pc = new RTCPeerConnection({ iceServers });
    const peer = { sid, name, pc, pending: [], state: 'connecting', route: '', why: '', localTypes: new Set() };
    call.peers.set(sid, peer);
    call.stream.getTracks().forEach(t => pc.addTrack(t, call.stream));
    const callId = call.id;
    pc.onicecandidate = e => {
      if (!e.candidate) return;
      peer.localTypes.add(e.candidate.type || (/ typ (\w+)/.exec(e.candidate.candidate) || [])[1]);
      socket.emit('call:signal', { callId, to: sid, data: { candidate: e.candidate } });
    };
    pc.ontrack = e => {
      if (e.track.kind === 'audio' && e.transceiver === screenAudioLane(pc)) {
        peer.screenAudio = e.track; // the sound of their screen
        return screens.get(peer.sid)?.refresh();
      }
      if (e.track.kind === 'audio') return attachRemote(peer, e.streams[0] || new MediaStream([e.track]));
      if (e.transceiver === camLane(pc)) { peer.camTrack = e.track; return renderCams(); } // their camera
      peer.videoTrack = e.track; // their screen, when they share it
      if (peer.sharing) openScreen(peer);
    };
    pc.onconnectionstatechange = () => onState(peer);
    pc.oniceconnectionstatechange = () => onState(peer);
    // when no path can even be gathered, browsers wait forever instead of failing: give it 15 s
    peer.timer = setTimeout(() => {
      if (!call || call.peers.get(sid) !== peer || peer.state === 'connected') return;
      peer.state = 'failed';
      peer.why = diagnose(peer);
      console.warn(`[call] ${name}: no connection after 15 s — my candidates: ${[...peer.localTypes].join(', ') || 'none'}`, iceServers.map(s => s.urls));
      renderPeople();
    }, 15000);
    if (initiator) {
      pc.addTransceiver('video', { direction: 'sendrecv' }); // the screen's picture
      pc.addTransceiver('audio', { direction: 'sendrecv' }); // the screen's sound
      pc.addTransceiver('video', { direction: 'sendrecv' }); // the camera
    }
    if (initiator) (async () => {
      await pc.setLocalDescription(await pc.createOffer());
      socket.emit('call:signal', { callId, to: sid, data: { sdp: pc.localDescription } });
    })().catch(err => console.warn('[call] offer failed', err));
    renderPeople();
    return peer;
  }

  async function onState(peer) {
    if (!call || call.peers.get(peer.sid) !== peer) return;
    const ice = peer.pc.iceConnectionState, conn = peer.pc.connectionState;
    if (conn === 'connected' || ice === 'connected' || ice === 'completed') {
      if (peer.state !== 'connected') {
        peer.state = 'connected';
        peer.why = '';
        peer.route = await routeOf(peer.pc);
        console.info(`[call] ${peer.name}: connected (${peer.route})`);
        talking();
      }
    } else if (conn === 'failed' || ice === 'failed') {
      if (peer.state === 'failed') return;
      peer.state = 'failed';
      peer.why = diagnose(peer);
      console.warn(`[call] ${peer.name}: connection failed — my candidates: ${[...peer.localTypes].join(', ') || 'none'}`, iceServers.map(s => s.urls));
    } else if (ice === 'disconnected') {
      peer.state = 'unstable';
    }
    renderPeople();
  }
  // what kind of path the audio took: across the lan, straight through the routers, or through our relay
  async function routeOf(pc) {
    try {
      const stats = await pc.getStats();
      let pair = null;
      stats.forEach(r => { if (r.type === 'transport' && r.selectedCandidatePairId) pair = stats.get(r.selectedCandidatePairId); });
      if (!pair) stats.forEach(r => { if (r.type === 'candidate-pair' && (r.selected || r.nominated) && r.state === 'succeeded') pair = r; });
      const t = pair && stats.get(pair.localCandidateId)?.candidateType;
      return t === 'relay' ? 'via relay' : t === 'host' ? 'direct · lan' : t ? 'direct' : 'connected';
    } catch { return 'connected'; }
  }
  // why it failed, in words
  function diagnose(peer) {
    const types = peer.localTypes;
    const hasRelay = iceServers.some(s => [].concat(s.urls).some(u => /^turns?:/.test(u)));
    if (!hasRelay && !types.has('srflx')) return `no route to ${peer.name}: this server has no STUN/TURN yet, so two different networks can't find each other.`;
    if (!hasRelay) return `no route to ${peer.name}: your networks block a direct path — a relay (TURN) is needed.`;
    if (!types.has('relay')) return `no route to ${peer.name}: the relay didn't answer you — its ports may be closed on the router (3478, 49160–49200).`;
    return `no route to ${peer.name}: even the relay couldn't join you two — their network may block it.`;
  }
  async function flush(peer) {
    for (const c of peer.pending.splice(0)) await peer.pc.addIceCandidate(c).catch(() => {});
  }

  // ── states ────────────────────────────────────────────────────
  // call someone: start a call, or bring them into the one you're in
  async function placeCall(name) {
    if (ringing || !name) return;
    if (call?.id) { socket.emit('call:invite', name); flashSub(`calling ${name}…`); return; }
    if (call) return void call.queue.push(name); // still starting: invited right after
    audioCtx();
    call = { id: null, peers: new Map(), invited: [name], queue: [], nodes: [] };
    show({ title: `call — ${name}`, text: `calling ${name}…`, sub: 'waiting for the line',
      actions: [{ label: 'Hang up', fn: () => hangup() }] });
    try {
      await loadIce();
      const stream = await getMic();
      if (!call) return stream.getTracks().forEach(t => t.stop());
      await useVoice(stream);
    } catch (e) {
      return finish(micError(e));
    }
    socket.emit('call:invite', name);
  }

  // drop into a voice channel (a persistent room): the mic first, then the server lets us in
  async function joinChannel(id, title, password) {
    if (ringing || call) return false;
    audioCtx();
    call = { id: null, peers: new Map(), invited: [], queue: [], nodes: [], channel: id, title };
    show({ title: `channel — ${title}`, text: title, sub: 'connecting…', actions: [{ label: 'Hang up', fn: () => hangup() }] });
    try {
      await loadIce();
      const stream = await getMic();
      if (!call) return void stream.getTracks().forEach(t => t.stop());
      await useVoice(stream);
    } catch (e) {
      finish(micError(e));
      return false;
    }
    socket.emit('vc:join', { id, password });
    return true;
  }
  socket.on('vc:error', msg => { if (call && !call.id && call.channel) finish(msg); });

  socket.on('call:joined', ({ callId, peers, sharing = [], cams = [], channel }) => {
    if (!call || (call.id && call.id !== callId)) return;
    call.id = callId;
    setupLive();
    for (const p of peers) Object.assign(createPeer(p.sid, p.name, true), { sharing: sharing.includes(p.sid), cam: cams.includes(p.sid) }); // the newcomer offers to everyone already there
    for (const n of call.queue.splice(0)) socket.emit('call:invite', n);
    if (channel) { sub(peers.length ? '' : 'you are the first one here'); WSfx.play('peerjoin'); } // you are in
    else if (!peers.length) { WSfx.play('ringOut'); sub('ringing…'); phoneIcon(true); }
  });

  socket.on('call:incoming', ({ callId, from, others }) => {
    if (call || ringing) return; // the server marks us busy; just a guard
    ringing = { callId, from, others };
    WSfx.play('ringIn');
    document.title = `☎ ${from} is calling — WIRED`;
    const withWho = others.length ? ` (with ${others.join(', ')})` : '';
    show({
      title: `incoming call — ${from}`, text: `${from} is calling${withWho}`, sub: 'someone is reaching for you', ring: true,
      actions: [{ label: 'Answer', fn: answer, primary: true }, { label: 'Decline', fn: decline }],
    });
  });

  async function answer() {
    if (!ringing) return;
    const { callId, from } = ringing;
    audioCtx();
    WSfx.stop('ringIn');
    document.title = baseTitle;
    show({ title: `call — ${from}`, text: from, sub: 'connecting…', actions: [{ label: 'Hang up', fn: () => hangup() }] });
    let stream;
    try {
      await loadIce();
      stream = await getMic();
    } catch (e) {
      if (ringing) socket.emit('call:decline', callId);
      ringing = null;
      return showEnd(micError(e));
    }
    if (!ringing) return stream.getTracks().forEach(t => t.stop());
    ringing = null;
    call = { id: callId, peers: new Map(), invited: [], queue: [], nodes: [] };
    await useVoice(stream);
    socket.emit('call:answer', callId);
  }
  function decline() {
    if (!ringing) return;
    socket.emit('call:decline', ringing.callId);
    ringing = null;
    WSfx.stop('ringIn');
    WSfx.play('hangup');
    document.title = baseTitle;
    showEnd('declined');
  }

  socket.on('call:peer-joined', ({ sid, name }) => {
    if (!call || call.peers.has(sid)) return;
    WSfx.stop('ringOut');
    WSfx.play('peerjoin');
    flashSub(`${name} joined`);
    createPeer(sid, name, false); // they send the offer
  });

  socket.on('call:signal', async ({ callId, from, name, data }) => {
    if (!call || call.id !== callId) return;
    const peer = call.peers.get(from) || createPeer(from, name, false);
    const pc = peer.pc;
    try {
      if (data.sdp) {
        await pc.setRemoteDescription(data.sdp);
        if (data.sdp.type === 'offer') {
          // accept the video lane both ways, so either of us can share later
          pc.getTransceivers().forEach(t => { if (t.direction === 'recvonly') t.direction = 'sendrecv'; }); // every lane both ways
          await pc.setLocalDescription(await pc.createAnswer());
          socket.emit('call:signal', { callId, to: from, data: { sdp: pc.localDescription } });
        }
        await flush(peer);
      } else if (data.candidate) {
        if (pc.remoteDescription) await pc.addIceCandidate(data.candidate).catch(() => {});
        else peer.pending.push(data.candidate);
      }
    } catch (err) {
      console.warn('[call] signaling error with', name, err);
    }
  });

  socket.on('call:peer-left', ({ sid, name, reason }) => {
    const peer = call?.peers.get(sid);
    if (!peer) return;
    closePeer(peer);
    call.peers.delete(sid);
    WSfx.play('callLeave');
    flashSub(`${name} ${reason === 'signal lost' ? 'lost the signal' : 'left'}`);
    renderPeople();
  });

  socket.on('call:state', ({ callId, invited, members = [] }) => {
    if (!call || call.id !== callId) return;
    call.invited = invited;
    for (const m of members) { const p = call.peers.get(m.sid); if (p) p.mute = m.mute; }
    if (!invited.length || call.peers.size) WSfx.stop('ringOut');
    renderPeople();
  });

  socket.on('call:notice', ({ name, reason }) => {
    if (!call) return;
    flashSub(`${name}: ${reason}`);
    // the very first invite failed before any room existed: nothing to keep
    if (!call.id && call.invited.includes(name)) finish(`${name}: ${reason}`);
  });

  socket.on('call:ended', ({ callId, reason }) => {
    if (ringing && ringing.callId === callId) {
      ringing = null;
      WSfx.stop('ringIn');
      document.title = baseTitle;
      return showEnd(reason);
    }
    if (call && (!call.id || call.id === callId)) finish(reason);
  });

  let flashUntil = 0;
  function flashSub(text) {
    sub(text);
    flashUntil = Date.now() + 3500;
  }
  const mmss = s => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

  // voice detection: with it on, the mic is only sent while you are louder than the threshold (kept open a moment after, so
  // the ends of words are not cut). Read from Settings live, so moving the slider during a call takes effect at once.
  function startGate() {
    const an = call.localAn, buf = new Float32Array(an.fftSize);
    let closeAt = 0;
    call.gate = setInterval(() => {
      if (!call) return;
      const V = WDevices.vad;
      let open = true;
      if (V.on()) {
        const now = Date.now();
        if (V.level(an, buf) >= V.threshold()) closeAt = now + 450;
        open = now < closeAt;
      }
      if (open !== call.gateOpen) { call.gateOpen = open; applyMic(); }
    }, 30);
  }

  // the live part of the window: scope, people, actions
  function setupLive() {
    const ac = audioCtx();
    call.mixAn = Object.assign(ac.createAnalyser(), { fftSize: 256, smoothingTimeConstant: 0.6 });
    const src = ac.createMediaStreamSource(call.stream);
    call.localAn = Object.assign(ac.createAnalyser(), { fftSize: 512 });
    src.connect(call.localAn);
    call.nodes.push(src);
    startGate();
    const first = call.invited[0] || '…';
    show({ title: call.title ? `channel — ${call.title}` : `call — ${first}`, text: call.title || `calling ${first}…`, sub: call.title ? 'connecting…' : 'waiting for the line', live: true,
      actions: liveActions() });
    renderPeople();
    draw();
    call.tick = setInterval(() => {
      if (call?.since && Date.now() > flashUntil) sub(`connected · ${mmss(Math.floor((Date.now() - call.since) / 1000))}`);
    }, 1000);
  }

  function liveActions() {
    const mute = call?.micOff || call?.deaf, deaf = call?.deaf;
    return [
      { label: mute ? 'Unmute mic' : 'Mute mic', icon: mute ? 'micoff' : 'mic', fn: toggleMic, cls: mute ? 'off' : '' },
      { label: deaf ? 'Undeafen' : 'Deafen (mutes your mic too)', icon: deaf ? 'headsetoff' : 'headset', fn: toggleDeaf, cls: deaf ? 'off' : '' },
      { label: 'Add someone', icon: 'plus', fn: togglePick },
      { label: 'Voice changer', icon: 'wave', fn: () => WVoice.open() },
      { label: call?.cam ? 'Camera off' : 'Camera', icon: call?.cam ? 'camoff' : 'cam', fn: () => (call?.cam ? stopCam() : startCam()), cls: call?.cam ? 'on' : '' },
      { label: call?.screen ? 'Stop sharing' : 'Share screen', icon: 'screen', fn: () => (call?.screen ? stopShare() : startShare()), cls: call?.screen ? 'on' : '' },
      { label: 'Hang up', icon: 'hangup', fn: () => hangup(), primary: true },
    ];
  }
  function refreshActions() {
    if (!call?.id) return;
    $('callActions').replaceChildren(...liveActions().map(actionButton));
  }

  // ── cameras: a tile each, in a grid inside the call window ──
  async function applyCam(p) {
    const s = camLane(p.pc)?.sender;
    if (!s) return;
    await s.replaceTrack(call?.cam?.track || null).catch(() => {});
    if (!call?.cam) return;
    try {
      const prm = s.getParameters();
      if (!prm.encodings?.length) prm.encodings = [{}];
      Object.assign(prm.encodings[0], { maxFramerate: 60, maxBitrate: 20_000_000 });
      await s.setParameters(prm);
    } catch {}
  }
  function camError(e) {
    switch (e?.name) {
      case 'NotAllowedError': return 'camera blocked — allow it from the padlock in the address bar';
      case 'NotFoundError': return 'no camera found on this computer';
      case 'NotReadableError': return 'the camera is busy — another program is using it';
      default: return e?.message || 'no camera';
    }
  }
  async function startCam() {
    if (!call?.id || call.cam) return;
    let stream;
    try {
      const v = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
      try { stream = await navigator.mediaDevices.getUserMedia({ video: { ...v, ...WDevices.exact(WDevices.pref('cam')) } }); }
      catch (e) { if (WDevices.pref('cam') && /Overconstrained|NotFound/.test(e?.name)) stream = await navigator.mediaDevices.getUserMedia({ video: v }); else throw e; }
    } catch (e) {
      return flashSub(camError(e));
    }
    if (!call) return stream.getTracks().forEach(t => t.stop());
    call.cam = { stream, track: stream.getVideoTracks()[0] };
    call.cam.track.addEventListener('ended', stopCam);
    for (const p of call.peers.values()) await applyCam(p);
    socket.emit('call:cam', { callId: call.id, on: true });
    refreshActions();
    renderCams();
  }
  function stopCam() {
    if (!call?.cam) return;
    call.cam.stream.getTracks().forEach(t => t.stop());
    call.cam = null;
    for (const p of call.peers.values()) applyCam(p);
    if (call.id) socket.emit('call:cam', { callId: call.id, on: false });
    refreshActions();
    renderCams();
  }
  socket.on('call:cam', ({ sid, on }) => {
    const p = call?.peers.get(sid);
    if (!p) return;
    p.cam = on;
    renderCams();
  });
  // tiles are kept between renders (no flicker): one per live camera, mine first, mirrored
  const tiles = new Map(); // key → tile element
  const camWins = new Map(); // key → its own floating window
  let lastCams = new Map();
  function openCamWindow(k) {
    const w = lastCams.get(k);
    if (!w) return;
    if (camWins.has(k)) return WWin.front(camWins.get(k));
    const win = document.createElement('div');
    win.className = 'w95 screenwin camwin';
    win.setAttribute('role', 'dialog');
    const bar = document.createElement('div');
    bar.className = 'w95-title';
    const t = Object.assign(document.createElement('span'), { textContent: w.mine ? 'your camera' : `cam — ${w.name}` });
    const ctl = Object.assign(document.createElement('span'), { className: 'screen-ctl' });
    const full = Object.assign(document.createElement('button'), { className: 'w95-x w95-full', textContent: '□', title: 'full screen' });
    const x = Object.assign(document.createElement('button'), { className: 'w95-x', textContent: '×', title: 'close' });
    ctl.append(full, x);
    bar.append(t, ctl);
    const v = Object.assign(document.createElement('video'), { autoplay: true, playsInline: true, muted: true });
    v.srcObject = new MediaStream([w.track]);
    if (w.mine) v.style.transform = 'scaleX(-1)';
    win.append(bar, v);
    document.body.append(win);
    WWin.drag(win, bar);
    full.addEventListener('click', () => v.requestFullscreen?.());
    x.addEventListener('click', () => closeCamWindow(k));
    v.addEventListener('dblclick', () => v.requestFullscreen?.());
    camWins.set(k, win);
  }
  function closeCamWindow(k) {
    camWins.get(k)?.remove();
    camWins.delete(k);
  }
  function renderCams() {
    const box = $('callCams');
    const want = new Map();
    if (call?.cam) want.set('me', { name: 'you', track: call.cam.track, mine: true });
    for (const p of call?.peers.values() || []) if (p.cam && p.camTrack) want.set(p.sid, { name: p.name, track: p.camTrack });
    for (const [k, t] of tiles) if (!want.has(k)) { t.remove(); tiles.delete(k); }
    for (const k of camWins.keys()) if (!want.has(k)) closeCamWindow(k);
    lastCams = want;
    for (const [k, w] of want) {
      let t = tiles.get(k);
      if (!t) {
        t = document.createElement('div');
        t.className = 'cam' + (w.mine ? ' mine' : '');
        const v = Object.assign(document.createElement('video'), { autoplay: true, playsInline: true, muted: true });
        v.title = 'click: bigger · double-click: full screen';
        // click: this camera takes the whole width of the grid (click again to shrink it back)
        let clickTimer = 0;
        v.addEventListener('click', () => { clearTimeout(clickTimer); clickTimer = setTimeout(() => t.classList.toggle('big'), 220); });
        v.addEventListener('dblclick', () => { clearTimeout(clickTimer); v.requestFullscreen?.(); });
        const n = Object.assign(document.createElement('span'), { className: 'cam-name', textContent: w.name });
        // ⤢: out into its own window, as big as you like
        const pop = Object.assign(document.createElement('button'), { className: 'cam-pop', type: 'button', textContent: '⤢', title: 'open in its own window' });
        pop.addEventListener('click', e => { e.stopPropagation(); openCamWindow(k); });
        t.append(v, n, pop);
        tiles.set(k, t);
      }
      const v = t.querySelector('video');
      if (v.srcObject?.getVideoTracks()[0] !== w.track) { v.srcObject = new MediaStream([w.track]); v.play().catch(() => {}); }
      box.append(t); // keeps the order: me, then the others
    }
    box.hidden = !want.size;
  }

  // ── screen sharing: the source you pick, at its own size, 60 frames a second ──
  // lanes, in order: mic (audio 1) · screen picture (video 1) · screen sound (audio 2) · camera (video 2)
  const videoSender = p => p.pc.getTransceivers().find(t => t.receiver.track?.kind === 'video')?.sender;
  function camLane(pc) { return pc.getTransceivers().filter(t => t.receiver.track?.kind === 'video')[1]; }
  // the second audio lane is the screen's sound (the first is the mic)
  function screenAudioLane(pc) { return pc.getTransceivers().filter(t => t.receiver.track?.kind === 'audio')[1]; }
  async function applyScreen(p) {
    const s = videoSender(p);
    if (!s) return;
    await s.replaceTrack(call?.screen?.track || null).catch(() => {});
    const a = screenAudioLane(p.pc)?.sender;
    if (a) {
      await a.replaceTrack(call?.screen?.audio || null).catch(() => {});
      if (call?.screen?.audio) {
        try {
          const ap = a.getParameters();
          if (!ap.encodings?.length) ap.encodings = [{}];
          ap.encodings[0].maxBitrate = 510_000; // the most opus allows: full music quality for the screen's sound
          await a.setParameters(ap);
        } catch {}
      }
    }
    if (!call?.screen) return;
    try {
      const prm = s.getParameters();
      if (!prm.encodings?.length) prm.encodings = [{}];
      Object.assign(prm.encodings[0], { maxFramerate: 60, maxBitrate: 50_000_000, scaleResolutionDownBy: 1 });
      prm.degradationPreference = 'balanced'; // full size first, then as many of the 60 frames as the line allows
      await s.setParameters(prm);
    } catch {}
  }
  async function startShare() {
    if (!call?.id || call.screen) return;
    const VIDEO = { frameRate: { ideal: 60, max: 60 }, width: { ideal: 3840 }, height: { ideal: 2160 } };
    let stream, soundRefused = false;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: VIDEO,
        // the sound of the tab / window / screen, untouched (no mic processing on music or a game)
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        systemAudio: 'include',
        suppressLocalAudioPlayback: false,
      });
    } catch (e) {
      if (e.name === 'NotAllowedError') return; // cancelled in the picker
      // the browser can't capture that source's sound (firefox, or a window / whole screen on linux):
      // share the picture alone rather than nothing
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({ video: VIDEO, audio: false });
        soundRefused = true;
      } catch (e2) {
        if (e2.name !== 'NotAllowedError') flashSub(`screen share failed: ${e2.message}`);
        return;
      }
    }
    if (!call) return stream.getTracks().forEach(t => t.stop());
    const track = stream.getVideoTracks()[0];
    try { track.contentHint = 'detail'; } catch {} // keep the source's own sharpness (text stays readable)
    try { await track.applyConstraints({ frameRate: { ideal: 60, max: 60 } }); } catch {}
    call.screen = { stream, track, audio: stream.getAudioTracks()[0] || null };
    track.addEventListener('ended', stopShare); // the browser's own "stop sharing" button
    for (const p of call.peers.values()) await applyScreen(p);
    socket.emit('call:screen', { callId: call.id, on: true });
    openScreen({ sid: 'me', name: 'your screen (shared)', videoTrack: track, mine: true });
    refreshActions();
    const st = track.getSettings();
    const sound = call.screen.audio ? 'with sound'
      : soundRefused ? 'no sound: this browser can\'t capture it here (chrome: share a tab)'
      : 'no sound (chrome: share a tab and tick "share audio")';
    flashSub(`sharing · ${st.width}×${st.height} · ${Math.round(st.frameRate || 60)} fps · ${sound}`);
    if (!call.screen.audio) flashUntil = Date.now() + 9000; // long enough to read
  }
  function stopShare() {
    if (!call?.screen) return;
    call.screen.track.removeEventListener('ended', stopShare);
    call.screen.stream.getTracks().forEach(t => t.stop());
    call.screen = null;
    for (const p of call.peers.values()) applyScreen(p);
    if (call.id) socket.emit('call:screen', { callId: call.id, on: false });
    closeScreen('me');
    refreshActions();
  }
  socket.on('call:screen', ({ sid, on }) => {
    const p = call?.peers.get(sid);
    if (!p) return;
    p.sharing = on;
    if (on && p.videoTrack) openScreen(p);
    if (!on) closeScreen(sid);
    renderPeople();
  });

  // a floating window per shared screen: resizable, full screen, with its real size and frame rate
  const screens = new Map(); // sid → { win, timer }
  function openScreen(p) {
    if (screens.has(p.sid) || !p.videoTrack) return;
    const win = document.createElement('div');
    win.className = 'w95 screenwin';
    win.setAttribute('role', 'dialog');
    const bar = document.createElement('div');
    bar.className = 'w95-title';
    const t = document.createElement('span');
    t.textContent = p.mine ? p.name : `screen — ${p.name}`;
    const ctl = document.createElement('span');
    ctl.className = 'screen-ctl';
    const full = Object.assign(document.createElement('button'), { className: 'w95-x w95-full', textContent: '□', title: 'full screen' });
    const x = Object.assign(document.createElement('button'), { className: 'w95-x', textContent: '×', title: p.mine ? 'stop sharing' : 'close (they keep sharing)' });
    ctl.append(full, x);
    bar.append(t, ctl);
    const video = Object.assign(document.createElement('video'), { autoplay: true, playsInline: true, muted: !!p.mine || !!call?.deaf });
    if (!p.mine) { video.dataset.rs = '1'; WDevices.route(video); }
    const refresh = () => {
      video.srcObject = new MediaStream([p.videoTrack, ...(!p.mine && p.screenAudio ? [p.screenAudio] : [])]);
      video.play().catch(() => {});
    };
    refresh();
    const info = Object.assign(document.createElement('div'), { className: 'screen-info whisper', textContent: 'waiting for the picture…' });
    const foot = Object.assign(document.createElement('div'), { className: 'screen-foot' });
    foot.append(info);
    if (!p.mine) {
      // its sound: own slider, under the master volume
      const vol = Object.assign(document.createElement('input'), { type: 'range', min: 0, max: 100, step: 1, value: localStorage.getItem('wired.screenvol') ?? 80 });
      vol.ariaLabel = 'screen sound volume';
      const apply = () => (video.volume = (vol.value / 100) * WVol.get());
      vol.addEventListener('input', () => { localStorage.setItem('wired.screenvol', vol.value); apply(); });
      WVol.on(apply);
      apply();
      const lab = Object.assign(document.createElement('span'), { className: 'whisper', textContent: 'sound' });
      foot.append(lab, vol);
    }
    win.append(bar, video, foot);
    document.body.append(win);
    WWin.drag(win, bar);
    full.addEventListener('click', () => video.requestFullscreen?.());
    x.addEventListener('click', () => (p.mine ? stopShare() : closeScreen(p.sid)));
    // count the frames that actually arrive
    let frames = 0;
    const count = () => { frames++; video.requestVideoFrameCallback?.(count); };
    video.requestVideoFrameCallback?.(count);
    const timer = setInterval(() => {
      if (video.videoWidth) info.textContent = `${video.videoWidth}×${video.videoHeight}${video.requestVideoFrameCallback ? ` · ${frames} fps` : ''}`;
      frames = 0;
    }, 1000);
    screens.set(p.sid, { win, timer, refresh });
  }
  function closeScreen(sid) {
    const s = screens.get(sid);
    if (!s) return;
    clearInterval(s.timer);
    s.win.remove();
    screens.delete(sid);
  }

  function talking() {
    if (call.screen) for (const p of call.peers.values()) applyScreen(p); // someone new joins while I share
    if (call.cam) for (const p of call.peers.values()) applyCam(p);         // …or while my camera is on
    WSfx.stop('ringOut');
    if (!call.since) {
      call.since = Date.now();
      phoneIcon(false);
    }
    updateTitle();
  }
  function updateTitle() {
    if (!call) return;
    const names = [...call.peers.values()].map(p => p.name);
    $('callTitle').textContent = names.length > 1 ? `call — ${names.length + 1} presences` : `call — ${names[0] || call.invited[0] || '…'}`;
    $('callText').textContent = names.length ? names.join(', ') : `calling ${call.invited.join(', ') || '…'}`;
  }

  // people rows: you first, then everyone connected, then the ones still ringing
  function renderPeople() {
    if (!call) return;
    updateTitle();
    const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls || '', textContent: text ?? '' });
    const row = (cls, name, tag, tagCls, who, status) => {
      const r = el('div', `cp ${cls}`);
      // a profile picture, the nickname beside it
      const n = el('span', 'cp-name');
      n.title = name;
      if (who && window.WAvatar) n.append(WAvatar.el(who));
      n.append(el('span', 'nm', name));
      if (status) n.append(muteIcons(status));
      r.append(n, el('span', `cp-tag ${tagCls || ''}`, tag));
      return r;
    };
    const meter = key => {
      const c = Object.assign(el('canvas', 'meter'), { width: 52, height: 8 });
      c.dataset.key = key;
      return c;
    };
    const btn = (icon, label, fn) => {
      const b = Object.assign(el('button', 'ib'), { type: 'button', title: label });
      b.ariaLabel = label;
      b.append(WIcon.make(icon));
      b.addEventListener('click', fn);
      return b;
    };
    const rows = [];
    const mine = row('me', `${me() || 'you'} (you)`, call.micOff ? 'mic off' : 'mic', call.micOff ? 'bad' : 'ok', me(), call.deaf ? 'deaf' : call.micOff ? 'mic' : '');
    mine.append(meter('me'), btn(call.micOff ? 'speakeroff' : 'speaker', call.micOff ? 'turn your mic back on' : 'mute your mic', toggleMic), el('span'), el('span'));
    rows.push(mine);
    for (const p of call.peers.values()) {
      const tag = p.state === 'connected' ? p.route : p.state === 'failed' ? 'no route' : p.state;
      const r = row('', p.name, tag, p.state === 'connected' ? 'ok' : p.state === 'failed' ? 'bad' : '', p.name, p.mute);
      const mm = meter(p.sid);
      const range = Object.assign(el('input'), { type: 'range', min: 0, max: 200, step: 5, value: peerVol(p.name) });
      range.ariaLabel = `volume of ${p.name}`;
      const val = el('span', 'cp-val', p.muted ? 'off' : `${peerVol(p.name)}%`);
      range.addEventListener('input', () => {
        localStorage.setItem(volKey(p.name), range.value);
        p.muted = false;
        applyGain(p);
        val.textContent = `${range.value}%`;
      });
      r.append(mm, btn(p.muted ? 'speakeroff' : 'speaker', p.muted ? `unmute ${p.name}` : `mute ${p.name}`, () => {
        p.muted = !p.muted;
        applyGain(p);
        renderPeople();
      }), range, val);
      rows.push(r);
      if (p.sharing) {
        // they're sharing: a way to (re)open their screen
        const w = el('div', 'cp-share');
        const b = Object.assign(el('button', '', 'watch their screen'), { type: 'button' });
        b.addEventListener('click', () => openScreen(p));
        w.append(b);
        rows.push(w);
      }
      if (p.why) rows.push(el('div', 'cp-why', p.why));
    }
    for (const n of call.invited) {
      const r = row('wait', n, 'ringing…', '', n);
      r.append(el('span'), el('span'), el('span'), el('span'));
      rows.push(r);
    }
    $('callPeople').replaceChildren(...rows);
    if (!$('callPick').hidden) fillPick();
  }

  // the microphone really goes quiet when muted — or when the headset is
  // tell the others (and the channel list) whether my mic / headset is off
  const sendStatus = () => call?.id && socket.emit('call:status', { callId: call.id, mic: !!call.micOff, deaf: !!call.deaf });
  // the little icons: a struck microphone, or struck headset and microphone
  function muteIcons(status) {
    const s = document.createElement('span');
    s.className = 'mute-ico';
    s.title = status === 'deaf' ? 'headset and microphone off' : 'microphone off';
    if (status === 'deaf') s.append(WIcon.make('headsetoff'));
    s.append(WIcon.make('micoff'));
    return s;
  }
  window.WMuteIcons = muteIcons;
  const applyMic = () => call?.stream?.getAudioTracks().forEach(t => (t.enabled = !(call.micOff || call.deaf) && call.gateOpen !== false));
  function toggleMic() {
    if (!call?.stream) return;
    if (call.deaf) { call.deaf = false; call.micOff = false; applyDeaf(); WSfx.play('undeafen'); } // unmuting while deafened brings the headset back too
    else { call.micOff = !call.micOff; WSfx.play(call.micOff ? 'mute' : 'unmute'); }
    applyMic();
    sendStatus();
    renderPeople();
    refreshActions();
  }
  // headset: nobody is heard (voices, shared screens), and your mic is off with it. Undeafen puts back what you had.
  function applyDeaf() {
    if (!call) return;
    call.peers.forEach(applyGain);
    document.querySelectorAll('video[data-rs]').forEach(v => (v.muted = !!call.deaf));
  }
  function toggleDeaf() {
    if (!call?.stream) return;
    call.deaf = !call.deaf;
    applyDeaf();
    applyMic();
    WSfx.play(call.deaf ? 'deafen' : 'undeafen');
    sendStatus();
    renderPeople();
    refreshActions();
  }

  // ── devices changed in Settings, during a call ──
  addEventListener('wired:devices', async e => {
    const kind = e.detail?.kind;
    if (kind === 'out') {
      if (ctx) WDevices.route(ctx);
      document.querySelectorAll('video[data-rs]').forEach(v => WDevices.route(v));
    } else if (kind === 'mic' && call?.stream) {
      try {
        const raw = await getMic();
        if (!call) return raw.getTracks().forEach(t => t.stop());
        const old = { raw: call.raw, fx: call.fx };
        await useVoice(raw);
        const track = call.stream.getAudioTracks()[0];
        track.enabled = !(call.micOff || call.deaf);
        for (const p of call.peers.values()) await p.pc.getSenders().find(s => s.track?.kind === 'audio')?.replaceTrack(track).catch(() => {});
        old.fx?.destroy?.();
        old.raw?.getTracks().forEach(t => t.stop());
        if (call.localAn) { // the level meter listens to the new microphone
          const src = audioCtx().createMediaStreamSource(call.stream);
          src.connect(call.localAn);
          call.nodes.push(src);
        }
      } catch (err) { flashSub(micError(err)); }
    } else if (kind === 'cam' && call?.cam) {
      stopCam();
      startCam();
    }
  });

  // "Add…": everyone here who isn't in the call yet
  function togglePick() {
    const pick = $('callPick');
    pick.hidden = !pick.hidden;
    if (!pick.hidden) fillPick();
  }
  function fillPick() {
    const taken = new Set([me(), ...[...call.peers.values()].map(p => p.name), ...call.invited]);
    const who = getOnline().map(u => u.name).filter(n => !taken.has(n));
    const pick = $('callPick');
    if (!who.length) return pick.replaceChildren(Object.assign(document.createElement('div'), { className: 'none', textContent: 'no one else is here' }));
    pick.replaceChildren(...who.map(n => {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: `+ ${n}` });
      b.addEventListener('click', () => { pick.hidden = true; placeCall(n); });
      return b;
    }));
  }

  // ── the scope (everyone, mixed) and the little level meters ──
  const BARS = 24;
  function level(an) {
    if (!an) return 0;
    const d = new Uint8Array(an.fftSize);
    an.getByteTimeDomainData(d);
    let s = 0;
    for (const v of d) s += ((v - 128) / 128) ** 2;
    return Math.min(1, Math.sqrt(s / d.length) * 4);
  }
  function draw() {
    if (!call) return;
    call.raf = requestAnimationFrame(draw);
    const cv = $('callScope'), g = cv.getContext('2d');
    const W = cv.width, H = cv.height;
    g.fillStyle = '#0a0607';
    g.fillRect(0, 0, W, H);
    g.fillStyle = '#1c1216';
    for (let y = H - 4; y > 0; y -= 8) g.fillRect(0, y, W, 1);
    if (call.mixAn) {
      const bins = new Uint8Array(call.mixAn.frequencyBinCount);
      call.mixAn.getByteFrequencyData(bins);
      call.peaks ||= new Array(BARS).fill(0);
      const bw = Math.floor(W / BARS);
      for (let i = 0; i < BARS; i++) {
        const v = Math.max(bins[1 + i * 2], bins[2 + i * 2]) / 255;
        const segs = Math.round(v * (H / 4));
        g.fillStyle = '#d6708b';
        for (let k = 0; k < segs; k++) g.fillRect(i * bw + 1, H - (k + 1) * 4 + 1, bw - 3, 3);
        call.peaks[i] = Math.max(segs, call.peaks[i] - 0.15);
        const p = Math.round(call.peaks[i]);
        if (p > 0) { g.fillStyle = '#efe6cf'; g.fillRect(i * bw + 1, H - p * 4 + 1, bw - 3, 1); }
      }
    }
    if (call.localAn) {
      const wave = new Uint8Array(call.localAn.fftSize);
      call.localAn.getByteTimeDomainData(wave);
      g.fillStyle = call.micOff ? '#4a3a40' : '#c8b993';
      for (let x = 0; x < W; x += 2) {
        const v = call.micOff ? 128 : wave[Math.floor((x / W) * wave.length)];
        g.fillRect(x, Math.round(((v - 128) / 128) * (H / 2.4) + H / 2), 2, 2);
      }
    }
    // per-person meters: 10 little segments each
    document.querySelectorAll('#callPeople canvas.meter').forEach(m => {
      const k = m.dataset.key;
      const an = k === 'me' ? (call.micOff ? null : call.localAn) : call.peers.get(k)?.an;
      const n = Math.round(level(an) * 10);
      const mg = m.getContext('2d');
      mg.fillStyle = '#0a0607';
      mg.fillRect(0, 0, 52, 8);
      for (let i = 0; i < 10; i++) {
        mg.fillStyle = i < n ? (i > 7 ? '#ff4d6d' : i > 5 ? '#efe6cf' : '#d6708b') : '#1f1218';
        mg.fillRect(1 + i * 5, 1, 4, 6);
      }
    });
  }

  // ── leaving ──────────────────────────────────────────────────
  function closePeer(p) {
    closeScreen(p.sid);
    tiles.get(p.sid)?.remove();
    tiles.delete(p.sid);
    clearTimeout(p.timer);
    p.pc.close();
    p.nodes?.forEach(n => n.disconnect());
    p.audio?.remove();
  }
  function hangup() {
    if (ringing) return decline();
    if (!call) return;
    if (call.id) socket.emit('call:hangup', call.id);
    finish('call ended');
  }
  function finish(reason) {
    if (!call) return;
    WSfx.play('hangup');
    stopShare();
    stopCam();
    [...screens.keys()].forEach(closeScreen);
    tiles.forEach(t => t.remove());
    tiles.clear();
    [...camWins.keys()].forEach(closeCamWindow);
    $('callCams').hidden = true;
    WSfx.stop('ringIn');
    WSfx.stop('ringOut');
    document.title = baseTitle;
    clearInterval(call.tick);
    clearInterval(call.gate);
    cancelAnimationFrame(call.raf);
    call.peers.forEach(closePeer);
    call.nodes.forEach(n => n.disconnect());
    call.stream?.getTracks().forEach(t => t.stop());
    call.raw?.getTracks().forEach(t => t.stop());
    call.fx?.destroy();
    call = null;
    showEnd(reason);
  }
  function showEnd(reason) {
    show({ title: 'call', text: reason, sub: 'the line is quiet again' });
    closeTimer = setTimeout(() => (win.hidden = true), reason.length > 40 ? 9000 : 2500);
  }

  socket.on('disconnect', () => {
    if (call) finish('signal lost');
    if (ringing) { ringing = null; WSfx.stop('ringIn'); showEnd('signal lost'); }
  });
  addEventListener('beforeunload', () => (call || ringing) && hangup());

  return { placeCall, joinChannel, hangup: () => hangup(), refresh: () => call && renderPeople(), get busy() { return !!(call || ringing); } };
};
