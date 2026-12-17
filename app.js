/* Interval — offline workout timer. All state is local. */
'use strict';

const LS_P = 'interval.prefs.v1';
const LS_W = 'interval.workouts.v2';
const LS_R = 'interval.run.v2';

const P = {
  warmup:   { label:'Warm Up',    c:'#f59e0b', g:['#fbbf24','#d97706'], cue:'soft' },
  exercise: { label:'Exercise',   c:'#22c55e', g:['#34d399','#059669'], cue:'go'   },
  rest:     { label:'Rest',       c:'#38bdf8', g:['#60a5fa','#2563eb'], cue:'rest' },
  setrest:  { label:'Set Break',  c:'#a78bfa', g:['#c084fc','#7c3aed'], cue:'rest' },
  warmdown: { label:'Warm Down',  c:'#2dd4bf', g:['#5eead4','#0e7490'], cue:'soft' },
  done:     { label:'Complete',   c:'#fbbf24', g:['#fcd34d','#f59e0b'], cue:'done' }
};

/* ───────── helpers ───────── */
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
const clamp = (v,a,b) => Math.max(a, Math.min(b, v));
function fmt(sec){
  sec = Math.max(0, Math.ceil(sec));
  const h = Math.floor(sec/3600), m = Math.floor(sec%3600/60), s = sec%60;
  return h ? `${h}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`
           : `${m}:${String(s).padStart(2,'0')}`;
}
function fmtLoose(sec){
  if (sec % 60 === 0 && sec >= 60) return (sec/60) + ' min';
  return sec + 's';
}
let toastT;
function toast(msg){
  const t = $('toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastT); toastT = setTimeout(()=>t.classList.remove('on'), 1900);
}
let gestured = false;
function buzz(ms){ if(!gestured) return; try{ navigator.vibrate && navigator.vibrate(ms); }catch(e){} }

/* ───────── storage ───────── */
function uid(){ return Date.now().toString(36) + Math.random().toString(36).slice(2,7); }
const DEF_UNITS = { warmup:'min', exercise:'sec', rest:'sec', restBetweenSets:'sec', warmdown:'min' };

function blank(){
  return { id:uid(), name:'New Workout', warmup:120, exercise:40, rest:20,
           cycles:6, sets:3, restBetweenSets:60, warmdown:120, names:[], units:{...DEF_UNITS} };
}
function seed(){
  return [
    { id:uid(), name:'Classic HIIT', warmup:180, exercise:40, rest:20, cycles:8, sets:3,
      restBetweenSets:60, warmdown:180, names:[], units:{...DEF_UNITS} },
    { id:uid(), name:'Tabata', warmup:120, exercise:20, rest:10, cycles:8, sets:4,
      restBetweenSets:60, warmdown:120, names:['Jump Squats','Push-ups','Mountain Climbers','Burpees','High Knees','Plank','Lunges','Sit-ups'], units:{...DEF_UNITS} },
    { id:uid(), name:'Core Burner', warmup:60, exercise:45, rest:15, cycles:5, sets:2,
      restBetweenSets:90, warmdown:60, names:[], units:{...DEF_UNITS} }
  ];
}
let workouts = [];
function load(){
  try {
    const raw = localStorage.getItem(LS_W);
    workouts = raw ? JSON.parse(raw) : seed();
    if (!Array.isArray(workouts) || !workouts.length) workouts = seed();
    workouts.forEach(w => {
      w.units = Object.assign({}, DEF_UNITS, w.units||{});
      if (!Array.isArray(w.names)) w.names = [];
    });
  } catch(e){ workouts = seed(); }
}
function save(){ try{ localStorage.setItem(LS_W, JSON.stringify(workouts)); }catch(e){} }
const byId = id => workouts.find(w => w.id === id);

/* ───────── workout → phase list ───────── */
function exName(w, c){
  const n = (w.names && w.names[c-1] || '').trim();
  return n.slice(0, 26);
}
const namedCount = w => (w.names||[]).slice(0, w.cycles).filter(n => (n||'').trim()).length;

function phases(w){
  const out = [];
  if (w.warmup > 0) out.push({ t:'warmup', d:w.warmup });
  for (let s = 1; s <= w.sets; s++){
    for (let c = 1; c <= w.cycles; c++){
      out.push({ t:'exercise', d:w.exercise, s, c, n:exName(w, c) });
      if (c < w.cycles && w.rest > 0) out.push({ t:'rest', d:w.rest, s, c });
    }
    if (s < w.sets && w.restBetweenSets > 0) out.push({ t:'setrest', d:w.restBetweenSets, s });
  }
  if (w.warmdown > 0) out.push({ t:'warmdown', d:w.warmdown });
  return out;
}
const totalSecs = w => phases(w).reduce((a,p) => a + p.d, 0);
const exCount   = w => w.cycles * w.sets;

function mix(w){
  const m = {};
  phases(w).forEach(p => m[p.t] = (m[p.t]||0) + p.d);
  return m;
}

/* ───────── prefs ───────── */
let prefs = { mode:'mix', bg:true };
function loadPrefs(){
  try { Object.assign(prefs, JSON.parse(localStorage.getItem(LS_P) || '{}')); } catch(e){}
}
function savePrefs(){ try{ localStorage.setItem(LS_P, JSON.stringify(prefs)); }catch(e){} }

/* ───────── audio: beeps + call-interruption detection ───────── */
let ac = null, acReady = false;

/* A near-silent looping track. iOS only keeps a web app's audio alive in the
   background while a media element is actually playing, so this holds the
   session open; the beeps themselves are scheduled on the audio thread. */
let keeper = null;
function silentTrack(){
  const sr = 8000, n = sr * 2, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const txt = (o, str) => { for (let i=0;i<str.length;i++) v.setUint8(o+i, str.charCodeAt(i)); };
  txt(0,'RIFF'); v.setUint32(4, 36 + n*2, true); txt(8,'WAVEfmt ');
  v.setUint32(16,16,true); v.setUint16(20,1,true); v.setUint16(22,1,true);
  v.setUint32(24,sr,true); v.setUint32(28,sr*2,true); v.setUint16(32,2,true); v.setUint16(34,16,true);
  txt(36,'data'); v.setUint32(40, n*2, true);
  // ±1 LSB at about 8 Hz: below the speaker's range, but not digital silence
  for (let i=0;i<n;i++) v.setInt16(44+i*2, (i % 1000 < 500) ? 1 : -1, true);
  return URL.createObjectURL(new Blob([buf], { type:'audio/wav' }));
}
function keepAliveOn(){
  if (!prefs.bg) return;
  try {
    if (!keeper){
      keeper = document.createElement('audio');
      keeper.src = silentTrack();
      keeper.loop = true; keeper.preload = 'auto';
      keeper.setAttribute('playsinline', '');
      keeper.setAttribute('webkit-playsinline', '');
      keeper.id = 'keeper';
      keeper.style.cssText = 'position:absolute;width:0;height:0;opacity:0;pointer-events:none';
      document.body.appendChild(keeper);   // iOS treats an in-document element more reliably
    }
    const pr = keeper.play();
    if (pr && pr.catch) pr.catch(()=>{});
  } catch(e){}
}
function keepAliveOff(){ try{ keeper && keeper.pause(); }catch(e){} }
function audioInit(){
  // 'transient' ducks other audio for the length of a beep and lets it resume;
  // 'playback' is louder and ignores the ringer switch but stops other audio.
  try {
    if (navigator.audioSession)
      navigator.audioSession.type = (prefs.mode === 'solo') ? 'playback' : 'transient';
  } catch(e){}
  if (ac) { if (ac.state !== 'running') ac.resume().catch(()=>{}); return; }
  const C = window.AudioContext || window.webkitAudioContext;
  if (!C) return;
  try { ac = new C(); } catch(e){ return; }
  ac.onstatechange = () => {
    // 'interrupted' is iOS's explicit call / Siri / alarm state — always pause.
    // A plain 'suspended' while the page is hidden is just backgrounding, and
    // must NOT pause the workout.
    if (ac.state === 'interrupted'){ interrupt(); return; }
    if (ac.state === 'suspended' && acReady && run && !run.paused
        && document.visibilityState === 'visible') interrupt();
  };
  // Unlock with a silent blip inside the user gesture.
  try {
    const o = ac.createOscillator(), g = ac.createGain();
    g.gain.value = 0.0001; o.connect(g); g.connect(ac.destination);
    o.start(); o.stop(ac.currentTime + 0.02);
  } catch(e){}
  if (ac.state === 'suspended') ac.resume().catch(()=>{});
  acReady = true;
}
function tone(f, at, dur, vol, type){
  if (!ac) return;
  if (ac.state !== 'running'){ ac.resume().catch(()=>{}); return; }
  try {
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = type || 'sine'; o.frequency.value = f;
    const t0 = ac.currentTime + at;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g); g.connect(ac.destination);
    o.start(t0); o.stop(t0 + dur + 0.03);
  } catch(e){}
}
let sched = [], preScheduled = false;
function clearSched(){
  sched.forEach(o => { try{ o.stop(); }catch(e){} });
  sched = []; preScheduled = false;
}
function toneAt(f, when, dur, vol, type){
  if (!ac || ac.state !== 'running') return;
  try {
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = type || 'sine'; o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(vol, when + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, when + dur);
    o.connect(g); g.connect(ac.destination);
    o.start(when); o.stop(when + dur + 0.04);
    sched.push(o);
  } catch(e){}
}
const CUES = {
  count: [[1180,0,0.17,0.75,'square']],
  go:    [[820,0,0.13,0.7,'square'],[1240,0.13,0.34,0.8,'square']],
  rest:  [[660,0,0.2,0.6,'triangle'],[450,0.17,0.36,0.55,'triangle']],
  soft:  [[560,0,0.3,0.55,'triangle']],
  half:  [[880,0,0.11,0.5,'triangle'],[880,0.16,0.14,0.5,'triangle']],
  done:  [[523,0,0.5,0.6,'triangle'],[659,0.13,0.5,0.6,'triangle'],
          [784,0.26,0.5,0.6,'triangle'],[1046,0.39,0.5,0.6,'triangle']]
};
function cueAt(kind, when){
  (CUES[kind] || []).forEach(a => toneAt(a[0], when + a[1], a[2], a[3], a[4]));
}

/* Queue every remaining beep of the workout onto the audio thread, which keeps
   running even when the main JavaScript thread is frozen in the background. */
const MAX_SCHED = 420;
function scheduleRun(){
  clearSched();
  if (!prefs.bg || !ac || ac.state !== 'running' || !run || run.paused || run.done) return;
  const now = ac.currentTime;
  let tEnd = (run.endsAt - Date.now()) / 1000;   // seconds from now to end of current phase
  for (let i = run.i; i < run.list.length && sched.length < MAX_SCHED; i++){
    const ph = run.list[i], tStart = tEnd - ph.d;
    if (i > run.i) cueAt(P[ph.t].cue, now + tStart);
    if (ph.d >= HALF_MIN && tStart + ph.d / 2 > 0.08) cueAt('half', now + tStart + ph.d / 2);
    [3,2,1].forEach(k => { if (tEnd - k > 0.08) cueAt('count', now + tEnd - k); });
    if (i + 1 < run.list.length) tEnd += run.list[i+1].d;
    else cueAt('done', now + tEnd);
  }
  preScheduled = sched.length > 0;
}

function cue(kind){
  if (kind === 'count') { tone(1180, 0, 0.17, 0.75, 'square'); buzz(70); }
  else if (kind === 'go')   { tone(820,0,0.13,0.7,'square'); tone(1240,0.13,0.34,0.8,'square'); buzz([0,70,50,70]); }
  else if (kind === 'rest') { tone(660,0,0.2,0.6,'triangle'); tone(450,0.17,0.36,0.55,'triangle'); buzz(90); }
  else if (kind === 'soft') { tone(560,0,0.3,0.55,'triangle'); buzz(60); }
  else if (kind === 'half') { tone(880,0,0.11,0.5,'triangle'); tone(880,0.16,0.14,0.5,'triangle'); buzz([0,45,55,45]); }
  else if (kind === 'done') { [523,659,784,1046].forEach((f,i)=>tone(f, i*0.13, 0.5, 0.6, 'triangle')); buzz([0,90,70,90,70,160]); }
}

/* ───────── wake lock ───────── */
let wl = null;
async function wakeOn(){
  try { if ('wakeLock' in navigator && !wl) { wl = await navigator.wakeLock.request('screen');
         wl.addEventListener('release', ()=>{ wl = null; }); } } catch(e){}
}
function wakeOff(){ try{ wl && wl.release(); }catch(e){} wl = null; }

/* ───────── run state ───────── */
/* run = { wid, name, list, i, endsAt, leftMs, paused, reason, done } */
let run = null, raf = 0, poll = 0, lastBeep = -1, lastIdx = -1, halfDone = false;
const HALF_MIN = 20;          // phases shorter than this get no halfway chime
function flash(){
  const el = $('run');
  el.classList.remove('flash');
  void el.offsetWidth;        // force reflow so the animation restarts
  el.classList.add('flash');
}

function persistRun(){
  try { run ? localStorage.setItem(LS_R, JSON.stringify(run)) : localStorage.removeItem(LS_R); } catch(e){}
}
function startRun(w){
  const list = phases(w);
  if (!list.length) { toast('Add some time first'); return; }
  audioInit();
  run = { wid:w.id, name:w.name, list, i:0, endsAt:Date.now() + list[0].d*1000,
          leftMs:0, paused:false, reason:'', done:false };
  lastBeep = -1; lastIdx = -1; halfDone = false;
  persistRun(); wakeOn(); keepAliveOn();
  $('run').classList.add('on');
  cue(P[list[0].t].cue);
  lastIdx = 0;
  scheduleRun();
  loop();
}
function endRun(){
  run = null; persistRun(); wakeOff(); clearSched(); keepAliveOff();
  cancelAnimationFrame(raf); clearInterval(poll); poll = 0;
  $('run').classList.remove('on');
  $('run').classList.remove('pulse');
  $('rbanner').classList.remove('on');
  render();
}
function leftMs(){
  if (!run) return 0;
  return run.paused ? run.leftMs : run.endsAt - Date.now();
}
function pause(reason){
  if (!run || run.paused || run.done) return;
  run.leftMs = Math.max(0, run.endsAt - Date.now());
  run.paused = true; run.reason = reason || 'user';
  clearSched();
  persistRun(); paint();
  if (reason === 'call') banner('Paused', 'Interrupted by a call or another app. Tap Resume when you’re ready.');
}
function resume(){
  if (!run || !run.paused || run.done) return;
  audioInit();
  run.endsAt = Date.now() + run.leftMs;
  run.paused = false; run.reason = '';
  keepAliveOn();
  persistRun(); banner(null); scheduleRun(); paint(); loop();
}
function interrupt(){ pause('call'); }
function banner(k, msg){
  const b = $('rbanner');
  if (!msg) { b.classList.remove('on'); return; }
  b.innerHTML = '<b>' + esc(k) + '</b>' + esc(msg);
  b.classList.add('on');
}
function skip(){
  if (!run || run.done) return;
  advance(1, true);
}
function advance(n, manual){
  const nx = run.i + n;
  if (nx >= run.list.length) { finish(); return; }
  run.i = nx;
  const d = run.list[nx].d * 1000;
  if (run.paused) run.leftMs = d; else run.endsAt = Date.now() + d;
  lastBeep = -1; halfDone = false;
  persistRun();
  if (manual) { lastIdx = nx; cue(P[run.list[nx].t].cue); scheduleRun(); }
  paint();
}
function finish(){
  run.done = true; run.paused = true; run.leftMs = 0;
  persistRun(); wakeOff(); keepAliveOff();
  const had = preScheduled;
  clearSched();
  if (!had) cue('done');
  paint();
}

/* catch up after the screen was off / app was backgrounded */
function sync(){
  if (!run || run.paused || run.done) return;
  let jumped = 0, now = Date.now();
  while (now >= run.endsAt){
    if (run.i + 1 >= run.list.length) { finish(); return; }
    run.i++; run.endsAt += run.list[run.i].d * 1000; jumped++;
    if (jumped > 5000) { finish(); return; }
  }
  if (jumped){
    lastBeep = -1;
    halfDone = (run.endsAt - Date.now()) / 1000 <= run.list[run.i].d / 2;
    persistRun();
  }
}

function loop(){
  cancelAnimationFrame(raf);
  if (!poll) poll = setInterval(tick, 250);   // keeps time while hidden
  tick();
}
function tick(){
  if (!run) { clearInterval(poll); poll = 0; return; }
  sync();
  paint();
  if (document.visibilityState === 'visible' && !run.paused && !run.done)
    raf = requestAnimationFrame(tick);
}

/* ───────── run screen paint ───────── */
function paint(){
  if (!run) return;
  const el = $('run');
  const ph  = run.done ? { t:'done', d:0 } : run.list[run.i];
  const def = P[ph.t];
  const ms  = run.done ? 0 : leftMs();
  const sec = ms / 1000;

  el.style.background = `linear-gradient(165deg,${def.g[0]} 0%,${def.g[1]} 100%)`;
  document.querySelector('meta[name=theme-color]').setAttribute('content', def.g[1]);

  // phase transition sounds (only when fresh, so returning to the app stays quiet)
  if (!run.done && run.i !== lastIdx){
    if (ms > ph.d*1000 - 1200 && !preScheduled) cue(def.cue);
    lastIdx = run.i; lastBeep = -1; halfDone = false;
  }
  if (!run.done && !run.paused){
    const w = Math.ceil(sec);
    if (w <= 3 && w >= 1 && w !== lastBeep){
      lastBeep = w;
      if (!preScheduled) cue('count');
      flash();
    }
    if (!halfDone && ph.d >= HALF_MIN && sec <= ph.d / 2){
      halfDone = true;
      if (!preScheduled) cue('half');
    }
  }
  el.classList.toggle('pulse', !run.done && !run.paused && sec <= 3.2);

  const title = run.done ? 'Complete' : (ph.t === 'exercise' && ph.n ? ph.n : def.label);
  $('rphase').textContent = title;
  $('rphase').classList.toggle('long', title.length > 13);
  $('rtime').textContent  = run.done ? fmt(0) : fmt(sec);

  // position / rounds
  const tot = run.list.length;
  $('rpos').textContent = run.done ? run.name : `${run.i + 1} / ${tot}`;
  const w = byId(run.wid);
  if (run.done){
    $('rsub').textContent = run.name;
    $('rrounds').textContent = 'Nice work';
  } else if (ph.s){
    $('rsub').textContent = w && w.sets > 1 ? `Set ${ph.s} of ${w.sets}` : run.name;
    $('rrounds').textContent = ph.c ? `Round ${ph.c} of ${w ? w.cycles : '?'}` : '';
  } else {
    $('rsub').textContent = run.name;
    $('rrounds').textContent = '';
  }

  // ring
  const frac = run.done ? 0 : clamp(1 - sec / ph.d, 0, 1);
  const C = 2 * Math.PI * 54;
  const ring = $('rring');
  ring.setAttribute('stroke-dasharray', C.toFixed(1));
  ring.setAttribute('stroke-dashoffset', (C * frac).toFixed(1));

  // overall progress
  let before = 0;
  for (let k = 0; k < run.i; k++) before += run.list[k].d;
  const all  = run.list.reduce((a,p)=>a+p.d, 0);
  const gone = run.done ? all : before + (ph.d - Math.max(0, sec));
  $('rp').style.width = (clamp(gone/all, 0, 1) * 100).toFixed(2) + '%';

  // up next
  const nx = run.list[run.i + 1];
  if (run.done){
    document.querySelector('.next .k').textContent = 'Total time';
    $('rnext').textContent = run.name;
    $('rnextd').textContent = fmt(all);
  } else if (nx){
    document.querySelector('.next .k').textContent = 'Up next';
    const nd = P[nx.t];
    const nlbl = nx.t === 'exercise'
      ? (nx.n || 'Exercise') + (nx.c ? ` \u00b7 round ${nx.c}` : '')
      : nd.label;
    $('rnext').textContent = nlbl;
    $('rnextd').textContent = fmt(nx.d);
  } else {
    document.querySelector('.next .k').textContent = 'Up next';
    $('rnext').textContent = 'Finish';
    $('rnextd').textContent = '';
  }
  $('rnext').classList.toggle('long', $('rnext').textContent.length > 24);

  // controls
  const pb = $('rpause');
  if (run.done){
    pb.innerHTML = 'Done';
    $('rskip').style.display = 'none';
  } else {
    $('rskip').style.display = '';
    pb.innerHTML = run.paused
      ? 'Resume <svg viewBox="0 0 24 24"><path d="M6 4l14 8-14 8z"/></svg>'
      : 'Pause <svg viewBox="0 0 24 24"><path d="M7 4h4v16H7zM13 4h4v16h-4z"/></svg>';
  }
}

/* ───────── menu + editor rendering ───────── */
let view = { page:'menu', id:null, armed:null, open:false };

let renderedPage = null, editScroll = 0;
function render(){
  if (view.page === 'menu') renderMenu(); else renderEdit();
}
function keepScroll(page, draw){
  const prev = document.querySelector('.body');
  if (prev && renderedPage === page) editScroll = prev.scrollTop;
  else if (renderedPage !== page) editScroll = 0;
  draw();
  const next = document.querySelector('.body');
  if (next) next.scrollTop = editScroll;
  renderedPage = page;
}

function renderMenu(){ keepScroll('menu', () => {
  const list = workouts.map(w => {
    const m = mix(w), t = totalSecs(w);
    const segs = Object.keys(P).filter(k => m[k]).map(k =>
      `<i style="width:${(m[k]/t*100).toFixed(2)}%;background:${P[k].c}"></i>`).join('');
    return `
    <div class="card" data-id="${w.id}">
      <div class="spine" style="background:linear-gradient(${P.exercise.g[0]},${P.rest.g[1]})"></div>
      <div class="top">
        <input class="wname" value="${esc(w.name)}" data-name="${w.id}"
               maxlength="34" spellcheck="false" aria-label="Workout name">
        <span class="go-in"><svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg></span>
      </div>
      <div class="meta">
        <span class="chip"><b>${fmt(t)}</b> total</span>
        <span class="chip"><b>${exCount(w)}</b> exercises</span>
        <span class="chip"><b>${w.sets}</b>&times;<b>${w.cycles}</b> &middot; ${fmtLoose(w.exercise)}/${fmtLoose(w.rest)}</span>
      </div>
      <div class="bar">${segs}</div>
      <div class="acts">
        <button class="act go" data-go="${w.id}">
          <svg viewBox="0 0 24 24"><path d="M6 4l14 8-14 8z" fill="currentColor" stroke="none"/></svg>Start</button>
        <button class="act" data-copy="${w.id}">
          <svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 012-2h8"/></svg>Copy</button>
        <button class="act del${view.armed===w.id?' arm':''}" data-del="${w.id}">
          <svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>${view.armed===w.id?'Sure?':'Delete'}</button>
      </div>
    </div>`;
  }).join('');

  $('app').innerHTML = `
  <div class="screen">
    <div class="hd">
      <h1>Workouts<span class="sub">${workouts.length} saved &middot; works offline</span></h1>
      <button class="iconbtn" id="gear" aria-label="Sound settings">
        <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.6 1.6 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.6 1.6 0 00-1.8-.3 1.6 1.6 0 00-1 1.5V21a2 2 0 11-4 0v-.1A1.6 1.6 0 008 19.4a1.6 1.6 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.6 1.6 0 00.3-1.8 1.6 1.6 0 00-1.5-1H2a2 2 0 110-4h.1A1.6 1.6 0 004.6 8a1.6 1.6 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.6 1.6 0 001.8.3H9a1.6 1.6 0 001-1.5V2a2 2 0 114 0v.1a1.6 1.6 0 001 1.5 1.6 1.6 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.6 1.6 0 00-.3 1.8V9a1.6 1.6 0 001.5 1H22a2 2 0 110 4h-.1a1.6 1.6 0 00-1.5 1z"/></svg>
      </button>
    </div>
    <div class="body">${list || `<div class="empty"><div class="big">&#9201;</div><p>No workouts yet.<br>Tap below to build your first one.</p></div>`}</div>
    <div class="foot"><button class="btn" id="add">
      <svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>New Workout</button></div>
  </div>`;
}); }

function renderEdit(){
  const w = byId(view.id); if (!w) { view.page='menu'; return render(); }
  keepScroll('edit', () => {
  const t = totalSecs(w), m = mix(w);
  const segs = Object.keys(P).filter(k => m[k]).map(k =>
    `<i style="width:${(m[k]/t*100).toFixed(2)}%;background:${P[k].c}"></i>`).join('');
  const legend = Object.keys(P).filter(k => m[k]).map(k =>
    `<span><em style="background:${P[k].c}"></em>${P[k].label} ${fmt(m[k])}</span>`).join('');

  const dur = (key, label, hint) => {
    const u = w.units[key] || 'sec';
    const shown = u === 'min' ? (Math.round(w[key]/6)/10).toString().replace(/\.0$/,'') : w[key];
    return `
    <div class="row">
      <div class="rowtop">
        <div class="dot" style="background:${P[key] ? P[key].c : '#64748b'}"></div>
        <div class="lbl">${label}${hint?`<i>${hint}</i>`:''}</div>
      </div>
      <div class="rowctl">
        <div class="rowval">${w[key] ? fmt(w[key]) : 'off'}</div>
        <div class="spacer"></div>
        <div class="unit">
          <button data-unit="${key}:sec" class="${u==='sec'?'on':''}">SEC</button>
          <button data-unit="${key}:min" class="${u==='min'?'on':''}">MIN</button>
        </div>
        <div class="step">
          <button data-dec="${key}">&minus;</button>
          <input type="text" inputmode="decimal" value="${shown}" data-val="${key}">
          <button data-inc="${key}">+</button>
        </div>
      </div>
    </div>`;
  };
  const cnt = (key, label, hint) => `
    <div class="row">
      <div class="rowtop">
        <div class="dot" style="background:#64748b"></div>
        <div class="lbl">${label}${hint?`<i>${hint}</i>`:''}</div>
      </div>
      <div class="rowctl">
        <div class="spacer"></div>
        <div class="step">
          <button data-dec="${key}">&minus;</button>
          <input type="text" inputmode="numeric" value="${w[key]}" data-val="${key}">
          <button data-inc="${key}">+</button>
        </div>
      </div>
    </div>`;

  const nameList = () => {
    const n = namedCount(w);
    const rows = Array.from({length: w.cycles}, (_, i) => `
      <div class="nrow">
        <span class="nidx">${i+1}</span>
        <input type="text" data-exname="${i}" maxlength="26" spellcheck="false"
               value="${esc(w.names[i] || '')}" placeholder="Exercise">
        <button class="nclear" data-exclear="${i}" aria-label="Clear">
          <svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      </div>`).join('');
    return `
    <div class="row disc${view.open ? ' open' : ''}">
      <div class="rowtop" data-toggle="1">
        <div class="dot" style="background:${P.exercise.c}"></div>
        <div class="lbl">Exercise names <i>${n ? n + ' of ' + w.cycles + ' named' : 'optional'}</i></div>
        <div class="chev"><svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg></div>
      </div>
      ${view.open ? `<div class="names">
        <div class="nhint">Blank slots just show &ldquo;Exercise&rdquo;.${w.sets > 1 ? ' The list repeats each set.' : ''}</div>
        ${rows}</div>` : ''}
    </div>`;
  };

  $('app').innerHTML = `
  <div class="screen">
    <div class="hd">
      <button class="iconbtn" id="back"><svg viewBox="0 0 24 24"><path d="M15 18l-6-6 6-6"/></svg></button>
      <h1 style="font-size:19px;min-width:0">
        <span class="hdname" id="hdname">${esc(w.name)}</span>
        <span class="sub">Saved automatically</span>
      </h1>
      <button class="iconbtn snd" id="sndtest" aria-label="Test sound">
        <svg viewBox="0 0 24 24"><path d="M11 5L6 9H3v6h3l5 4zM16 9a4 4 0 010 6M19 6a8 8 0 010 12"/></svg>
      </button>
    </div>
    <div class="body">
      <div class="summary">
        <div class="sbox"><div class="k">Total time</div><div class="v num">${fmt(t)}</div></div>
        <div class="sbox"><div class="k">Exercises</div><div class="v num">${exCount(w)}<small> &times;${fmtLoose(w.exercise)}</small></div></div>
      </div>
      <div class="seq">${segs}</div>
      <div class="legend">${legend}</div>

      <div class="sect">Name</div>
      <input class="nameinput" id="ename" value="${esc(w.name)}" maxlength="34" spellcheck="false">

      <div class="sect">Structure</div>
      <div class="group">
        ${dur('warmup','Warm up')}
        ${dur('exercise','Exercise','work')}
        ${dur('rest','Rest','between exercises')}
        ${cnt('cycles','Cycles','exercises per set')}
        ${nameList()}
        ${cnt('sets','Sets','repeats of the cycles')}
        ${dur('restBetweenSets','Rest between sets')}
        ${dur('warmdown','Warm down')}
      </div>
      <div style="height:18px"></div>
    </div>
    <div class="foot"><button class="btn" id="start">
      <svg viewBox="0 0 24 24"><path d="M6 4l14 8-14 8z" fill="currentColor" stroke="none"/></svg>Start Workout</button></div>
  </div>`;
  }); }

/* ───────── field maths ───────── */
const LIMITS = { warmup:[0,3600], exercise:[1,3600], rest:[0,3600],
                 cycles:[1,60], sets:[1,40], restBetweenSets:[0,3600], warmdown:[0,3600] };
const isCount = k => k === 'cycles' || k === 'sets';

function bump(w, key, dir){
  const [lo,hi] = LIMITS[key];
  if (isCount(key)) { w[key] = clamp(w[key] + dir, lo, hi); }
  else {
    const step = w.units[key] === 'min' ? 60 : (w[key] >= 60 ? 15 : 5);
    let v = w[key] + dir*step;
    if (dir > 0) v = Math.round(v/step)*step; else v = Math.ceil(v/step)*step;
    w[key] = clamp(v, lo, hi);
  }
  save();
}
function setField(w, key, raw){
  const [lo,hi] = LIMITS[key];
  let n = parseFloat(String(raw).replace(/[^0-9.]/g,''));
  if (!isFinite(n)) return false;
  if (isCount(key)) w[key] = clamp(Math.round(n), lo, hi);
  else w[key] = clamp(Math.round(w.units[key] === 'min' ? n*60 : n), lo, hi);
  save(); return true;
}

function paintSheet(){
  document.querySelectorAll('[data-mode]').forEach(el =>
    el.classList.toggle('on', el.getAttribute('data-mode') === prefs.mode));
  const bg = document.querySelector('[data-bg]');
  if (bg) bg.classList.toggle('on', !!prefs.bg);
}
function openSheet(){ paintSheet(); $('sheet').classList.add('on'); audioInit(); }
function closeSheet(){ $('sheet').classList.remove('on'); }

/* ───────── events ───────── */
document.addEventListener('pointerdown', () => {
  gestured = true;
  audioInit();
  if (run && !run.done) banner(null);
}, { capture:true });

document.addEventListener('click', e => {
  const hit = s => e.target.closest('[' + s + ']');
  let el;

  if ($('add') && e.target.closest('#add')){
    const w = blank(); workouts.unshift(w); save();
    view = { page:'edit', id:w.id, armed:null, open:false }; render(); return;
  }
  if (e.target.closest('#back')){ view = { page:'menu', id:null, armed:null, open:view.open }; render(); return; }
  if (e.target.closest('#start')){ const w = byId(view.id); w && startRun(w); return; }
  if (e.target.closest('#gear')){ openSheet(); return; }
  if (e.target.closest('#sheetdone') || e.target.closest('[data-closesheet]')){ closeSheet(); return; }
  if ((el = hit('data-mode'))){
    prefs.mode = el.getAttribute('data-mode'); savePrefs();
    ac = null; acReady = false; audioInit();      // the session type is set at creation
    paintSheet(); if (run && !run.paused && !run.done) scheduleRun();
    return;
  }
  if (e.target.closest('[data-bg]')){
    prefs.bg = !prefs.bg; savePrefs(); paintSheet();
    if (prefs.bg){ keepAliveOn(); if (run && !run.paused && !run.done) scheduleRun(); }
    else { keepAliveOff(); clearSched(); }
    return;
  }
  if (e.target.closest('#sheettest') || e.target.closest('#sndtest')){
    audioInit();
    const b = $('sndtest');
    if (b){ b.classList.remove('ping'); void b.offsetWidth; b.classList.add('ping'); }
    cue('count');
    setTimeout(()=>cue('count'), 450);
    setTimeout(()=>cue('count'), 900);
    setTimeout(()=>cue('go'), 1350);
    setTimeout(()=>{
      if (!ac || ac.state !== 'running')
        toast('Audio blocked \u2014 check the browser');
      else toast('If you heard nothing, check the silent switch');
    }, 1900);
    return;
  }

  if ((el = hit('data-go')))   { const w = byId(el.getAttribute('data-go')); w && startRun(w); return; }
  if ((el = hit('data-edit'))) {
    const id = el.getAttribute('data-edit'), t = byId(id);
    view = { page:'edit', id, armed:null, open: !!(t && namedCount(t)) };
    render(); return;
  }
  if ((el = hit('data-copy'))) {
    const id = el.getAttribute('data-copy'), src = byId(id);
    if (!src) return;
    const c = JSON.parse(JSON.stringify(src));
    c.id = uid(); c.name = (src.name + ' copy').slice(0,34);
    workouts.splice(workouts.indexOf(src) + 1, 0, c); save();
    view.armed = null; render(); toast('Copied'); return;
  }
  if ((el = hit('data-del'))){
    const id = el.getAttribute('data-del');
    if (view.armed !== id){ view.armed = id; render(); setTimeout(()=>{ if(view.armed===id){view.armed=null; if(view.page==='menu') render();} }, 3200); return; }
    const i = workouts.findIndex(x => x.id === id);
    if (i > -1) workouts.splice(i,1);
    save(); view.armed = null; render(); toast('Deleted'); return;
  }

  if (view.page === 'menu' && (el = hit('data-id'))
      && !e.target.closest('input') && !e.target.closest('.act')){
    const id = el.getAttribute('data-id'), t = byId(id);
    view = { page:'edit', id, armed:null, open: !!(t && namedCount(t)) };
    render(); return;
  }

  // editor steppers
  if ((el = hit('data-inc')) || (el = hit('data-dec'))){
    const inc = el.hasAttribute('data-inc');
    const key = el.getAttribute(inc ? 'data-inc' : 'data-dec');
    const w = byId(view.id); if (!w) return;
    bump(w, key, inc ? 1 : -1); renderEdit(); buzz(12); return;
  }
  if (e.target.closest('[data-toggle]')){
    view.open = !view.open; renderEdit();
    if (view.open) setTimeout(()=>{ const n=document.querySelector('.names'); n && n.scrollIntoView({behavior:'smooth',block:'nearest'}); }, 60);
    return;
  }
  if ((el = hit('data-exclear'))){
    const w = byId(view.id); if (!w) return;
    w.names[+el.getAttribute('data-exclear')] = ''; save(); renderEdit(); return;
  }
  if ((el = hit('data-unit'))){
    const [key, u] = el.getAttribute('data-unit').split(':');
    const w = byId(view.id); if (!w) return;
    w.units[key] = u; save(); renderEdit(); return;
  }

  // run screen
  if (e.target.closest('#rpause')){ if (run && run.done) endRun(); else run && (run.paused ? resume() : pause('user')); return; }
  if (e.target.closest('#rskip')) { skip(); return; }
  if (e.target.closest('#rx'))    { endRun(); return; }
});

document.addEventListener('input', e => {
  const t = e.target;
  if (t.matches('[data-name]')){
    const w = byId(t.getAttribute('data-name'));
    if (w){ w.name = t.value.slice(0,34) || 'Untitled'; save(); }
  } else if (t.matches('[data-exname]')){
    const w = byId(view.id);
    if (w){ w.names[+t.getAttribute('data-exname')] = t.value.slice(0,26); save(); }
  } else if (t.id === 'ename'){
    const w = byId(view.id);
    if (w){
      w.name = t.value.slice(0,34) || 'Untitled'; save();
      const h = $('hdname'); if (h) h.textContent = w.name;
    }
  }
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.matches('[data-val]')){
    const w = byId(view.id);
    if (w && setField(w, t.getAttribute('data-val'), t.value)) renderEdit();
  }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.matches('input')) e.target.blur();
});
document.addEventListener('blur', e => {
  if (e.target.matches('[data-val]')) renderEdit();
}, true);

/* visibility: keep running, catch up, re-take the wake lock */
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (!run) return;
  wakeOn();
  // a call that ended usually brings us back — pick up where we left off
  if (run.paused && run.reason === 'call' && ac){
    ac.resume().then(() => { if (ac.state === 'running') resume(); }).catch(()=>{});
  }
  sync(); paint();
  if (!run.paused && !run.done){ keepAliveOn(); scheduleRun(); loop(); }
});

/* ───────── boot ───────── */
loadPrefs();
load();
try {
  const r = JSON.parse(localStorage.getItem(LS_R) || 'null');
  if (r && Array.isArray(r.list) && r.list.length && !r.done){
    run = r; lastIdx = r.i; lastBeep = -1;
    // only suppress the halfway chime if that point already passed while away
    halfDone = ((run.paused ? run.leftMs : run.endsAt - Date.now()) / 1000) <= run.list[run.i].d / 2;
    $('run').classList.add('on');
    sync(); paint();
    if (!run.paused){
      banner('Still running', 'Your workout kept going while you were away. Sound needs a tap — hit Pause then Resume to re-arm the beeps.');
      loop();
    }
    wakeOn();
  }
} catch(e){}
render();

if ('serviceWorker' in navigator)
  addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(()=>{}));
