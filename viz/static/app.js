// Lit les journaux des nœuds (via viz/server.py) et les rejoue dans la scène 3D.
// Chaque ligne de journal devient une action visible : message qui vole entre deux
// nœuds, avion qui atterrit ou change de porte, bus envoyés, file de sûreté...

import { World, MSG_COLORS, LEVEL_COLORS, NODE_INFO } from './scene.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const css = (c) => '#' + c.toString(16).padStart(6, '0');
const MSG_RE = /^(\w+) (\w+)->(\w+) id=(\w+)/;
const MSG_NAMES = {
  FLIGHT_DELAY: 'retard de vol', GATE_UNAVAILABLE: 'porte indisponible', QUEUE_UPDATE: 'file de sûreté',
  RISK_REQUEST: 'demande de risque', RISK_RESULT: 'risque prédit', GATE_REQUEST: 'demande de porte',
  GATE_ASSIGNED: 'porte attribuée', PAX_ACTION: 'action passagers', PAX_DONE: 'passagers pris en charge',
  SECURITY_ALERT: 'alerte sûreté', DECISION: 'décision diffusée',
};
const ACTION_NAMES = { reserve_gate: 'porte réservée', bus: 'bus', fast_track: 'coupe-file', notify: 'notification', re_predict: 'nouvelle prédiction', open_security_lane: 'ouverture d\'un poste', no_gate: 'aucune porte libre' };
const VISUAL = new Set(['SEND', 'DECISION', 'GATE_DOWN', 'GATE_RESERVED', 'QUEUE_STATE', 'FLIGHT_STATE', 'SEND_FAIL', 'DROP']);

const cfg = await (await fetch('/api/config')).json();
const world = new World($('#scene'), cfg);
$('#loading').classList.add('hidden');

// --- État --------------------------------------------------------------------
let S;
function resetState() {
  S = {
    flights: {}, gates: {}, decisions: 0, messages: 0, errors: 0, lastLat: null,
    queueLen: 0, wait: null, lanes: 1, simStart: null, taskCount: {}, feed: [],
  };
  for (const [name, f] of Object.entries(cfg.flights)) S.flights[name] = { name, delay: 0, gate: f.gate, risk: null, level: null, n_connecting: f.n_connecting, connection_gate: f.connection_gate || 'G03' };
  for (const g of cfg.gates) S.gates[g] = Object.values(S.flights).find((f) => f.gate === g)?.name ?? null;
  world.reset();
  $('#decisions').innerHTML = '';
  $('#ticker').innerHTML = '';
  dirty = true;
}
let dirty = true;
resetState();

const flight = (name) => (S.flights[name] ??= { name, delay: 0, gate: null, risk: null, level: null, n_connecting: 0, connection_gate: 'G03' });
const parse = (s) => { try { return JSON.parse(s); } catch { return {}; } };

// --- Traitement d'une ligne de journal ---------------------------------------
function play(r) {
  switch (r.event) {
    case 'SEND': {
      const m = MSG_RE.exec(r.detail); if (!m) break;
      const [, type, src, dst] = m;
      S.messages++;
      world.sendParticle(src, dst, type, 300 + slowmo * 4);
      // Heure simulée : 10:05 au premier événement d'un scénario (plus de 30 s après le
      // précédent), puis 1 s = 1 min jusqu'à 10 s après le dernier événement injecté.
      if (src === 'injector') {
        const at = replaying ? performance.now() : performance.now() - (Date.now() - r.ts / 1e6);
        if (S.lastInj == null || at - S.lastInj > 30000) S.simStart = at;
        S.lastInj = at;
      }
      if (src === 'ai' && type === 'RISK_RESULT') task('T3');
      if (src === 'decision' && type !== 'DECISION') task('T4');
      if (type === 'SECURITY_ALERT') task('T5');
      flashChip(src);
      ticker(type, src, dst, r.corr);
      break;
    }
    case 'SEND_FAIL': case 'DROP': {
      S.errors++;
      const type = (MSG_RE.exec(r.detail) || [])[1] ?? '';
      toast(`${r.event === 'DROP' ? 'Message rejeté' : 'Échec d\'envoi'} — ${r.node} ${type}`);
      break;
    }
    case 'FLIGHT_STATE': {
      const d = parse(r.detail); if (!d.flight) break;
      const f = flight(d.flight);
      f.delay = d.delay_min ?? f.delay; f.n_connecting = d.n_connecting ?? f.n_connecting;
      if ('gate' in d) f.gate = d.gate;
      const p = world.ensurePlane(d.flight, f.gate);
      p.setInfo({ delay: f.delay });
      p.setGate(f.gate);
      break;
    }
    case 'GATE_DOWN': {
      const d = parse(r.detail);
      if (d.flight === 'DOWN') d.flight = null;  // porte déjà hors service
      S.gates[d.gate] = 'DOWN';
      world.setGateState(d.gate, 'down');
      if (d.flight && S.flights[d.flight]) { S.flights[d.flight].gate = null; world.ensurePlane(d.flight).setGate(null); }
      toast(`Porte ${d.gate} indisponible${d.flight ? ` — ${d.flight} doit être réaffecté` : ''}`, 'info');
      break;
    }
    case 'GATE_RESERVED': {
      const d = parse(r.detail);
      const f = flight(d.flight);
      if (!d.gate) { toast(`Aucune porte libre pour ${d.flight}`); break; }
      if (f.gate && f.gate !== d.gate && S.gates[f.gate] === f.name) { S.gates[f.gate] = null; world.setGateState(f.gate, 'free'); }
      f.gate = d.gate; S.gates[d.gate] = f.name;
      world.setGateState(d.gate, 'busy');
      world.ensurePlane(d.flight).setGate(d.gate);
      break;
    }
    case 'QUEUE_STATE': {
      const d = parse(r.detail);
      if (d.queue_len == null) break;
      S.queueLen = d.queue_len; S.wait = d.wait_min;
      world.setQueue(d.queue_len, d.wait_min);
      task('T2');
      break;
    }
    case 'T1_DETECT': task('T1'); world.pulseNode('flight', 0.8); break;
    case 'DECISION': if (r.node === 'decision') decision(parse(r.detail), r); break;
    case 'HANDLER_ERROR': toast(`Erreur dans le nœud ${r.node}`); S.errors++; break;
    case 'PROTOCOL_ERROR': toast(`Trame invalide reçue par ${r.node}`); S.errors++; break;
  }
  dirty = true;
}

function decision(d, r) {
  S.decisions++;
  S.lastLat = d.latency_ms;
  if (d.flight) {
    const f = flight(d.flight);
    Object.assign(f, { risk: d.risk, level: d.level });
    const p = world.ensurePlane(d.flight, f.gate);
    if (d.gate) { f.gate = d.gate; p.setGate(d.gate); }
    p.setInfo({ risk: d.risk, level: d.level });
    p.clearToLand();
    // Une seule rotation de bus (ou un seul coupe-file) par porte attribuée.
    if (d.gate && f.servedGate !== d.gate) {
      f.servedGate = d.gate;
      if (d.buses > 0) { world.dispatchBuses(d.gate, f.connection_gate, d.buses); toast(`${d.flight} → ${d.gate} : ${d.buses} bus vers ${f.connection_gate}`, 'ok'); }
      else if (d.actions?.includes('fast_track')) world.fastTrack(d.gate, f.connection_gate, f.n_connecting);
    }
  } else if (d.actions?.includes('open_security_lane')) {
    world.openLane();
    S.lanes = world.queue.lanes;
    world.refreshQueueLabel();
    toast(`Alerte sûreté : file à ${d.queue_len ?? '?'} pers. — ouverture d'un poste`);
  }
  feed(d, r.corr);
}

// --- Lecture : direct, ralenti et rejeu -------------------------------------
let epoch = 0, cursor = 0, firstLoad = true, replaying = false;
let queue = [], lastPlay = 0, gap = 0;
const allRows = [];
let slowmo = 120;

world.onFrame = (now) => {
  let budget = 300;
  while (queue.length && budget-- > 0) {
    const item = queue[0];
    // Heure prévue (et non heure de l'image) : une machine lente rattrape son retard.
    const due = Math.max(item.arrival, lastPlay + gap);
    if (due > now) break;
    queue.shift();
    play(item.row);
    lastPlay = due;
    gap = VISUAL.has(item.row.event) ? (queue.length > 150 ? 0 : slowmo) : 0;
  }
  if (replaying && !queue.length) { replaying = false; setMode(); }
  if (dirty) { dirty = false; render(); }
  clock();
};

async function poll() {
  try {
    const d = await (await fetch(`/api/events?epoch=${epoch}&cursor=${cursor}`)).json();
    if (d.epoch !== epoch) {
      const wasLoaded = epoch !== 0;
      epoch = d.epoch; allRows.length = 0; queue = []; resetState();
      if (wasLoaded) toast('Journaux vidés : nouvelle exécution', 'info');
    }
    cursor = d.cursor;
    allRows.push(...d.rows);
    if (firstLoad) {
      // Historique déjà présent à l'ouverture : appliqué sans animation.
      world.instant = true; d.rows.forEach(play); world.instant = false;
      if (!d.more) firstLoad = false;
    } else {
      const now = performance.now();
      for (const row of d.rows) queue.push({ row, arrival: now });
    }
    setTimeout(poll, d.more ? 0 : 250);
  } catch {
    setTimeout(poll, 1000);
  }
}
poll();

function replay() {
  resetState();
  queue = []; gap = 0;
  // Rythme réel, mais pauses limitées à 1,5 s ; le démarrage des nœuds passe sans attente.
  let t = performance.now() + 400, prev = allRows[0]?.ts ?? 0, started = false;
  for (const row of allRows) {
    started ||= row.node === 'injector';
    if (started) t += Math.min(Math.max((row.ts - prev) / 1e6, 0), 1500);
    prev = row.ts;
    queue.push({ row, arrival: t });
  }
  replaying = true; setMode();
}

async function status() {
  let up = {};
  try { up = await (await fetch('/api/status')).json(); } catch { /* serveur arrêté */ }
  for (const n of cfg.nodes) {
    world.setNodeUp(n, !!up[n]);
    const chip = document.querySelector(`.node-chip[data-node="${n}"]`);
    chip?.classList.toggle('up', !!up[n]); chip?.classList.toggle('down', !up[n]);
  }
  setTimeout(status, 1000);
}

// --- Interface -----------------------------------------------------------------
function setMode() {
  const m = $('#mode');
  m.textContent = replaying ? 'REJEU' : 'EN DIRECT';
  m.className = 'mode ' + (replaying ? 'replay' : 'live');
}

function clock() {
  if (S.simStart == null) { $('#simclock').textContent = '--:--'; return; }
  const elapsed = Math.min(performance.now() - S.simStart, S.lastInj - S.simStart + 10000);
  const min = 10 * 60 + 5 + Math.floor(elapsed / 1000 * cfg.sim_minutes_per_second);
  $('#simclock').textContent = `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}

function latClass(ms) { return ms == null ? '' : ms < 50 ? 'good' : ms < 100 ? 'mid' : 'slow'; }
function fmtLat(ms) { return ms == null ? '—' : `${Number(ms).toFixed(ms < 10 ? 2 : 1)} ms`; }

function render() {
  $('#st-msg').textContent = S.messages;
  $('#st-dec').textContent = S.decisions;
  const lat = $('#st-lat'); lat.textContent = fmtLat(S.lastLat); lat.className = 'lat ' + latClass(S.lastLat);
  const err = $('#st-err'); err.textContent = S.errors; err.className = S.errors ? 'bad' : 'ok';

  const rows = Object.values(S.flights).sort((a, b) => (b.risk ?? -1) - (a.risk ?? -1));
  $('#flights').innerHTML = '<tr><th>Vol</th><th>Retard</th><th>Porte</th><th>Risque</th><th>Niveau</th></tr>' + rows.map((f) => {
    const c = LEVEL_COLORS[f.level] ?? 0x7d8aa8;
    const pct = f.risk == null ? 0 : Math.round(f.risk * 100);
    return `<tr><td><b>${esc(f.name)}</b></td><td class="num">${f.delay ? '+' + esc(f.delay) : '0'}</td><td>${esc(f.gate ?? '—')}</td>
      <td><span class="riskbar"><i style="width:${pct}%;background:${css(c)}"></i></span> <span class="num">${f.risk == null ? '—' : Number(f.risk).toFixed(2)}</span></td>
      <td><span class="level ${esc(f.level ?? 'unknown')}">${esc(f.level ?? 'en attente')}</span></td></tr>`;
  }).join('');

  const used = world.busesInUse();
  const qPct = Math.min(100, (S.queueLen / (cfg.security_threshold * 2)) * 100);
  const qCol = S.queueLen > cfg.security_threshold ? 'var(--crit)' : S.queueLen > cfg.security_threshold * 0.7 ? 'var(--watch)' : 'var(--ok)';
  $('#resources').innerHTML = `
    <div class="res wide"><div class="k">Portes</div><div class="gates">${cfg.gates.map((g) => {
      const v = S.gates[g]; const cls = v === 'DOWN' ? 'down' : v ? 'busy' : '';
      return `<div class="gate ${cls}">${g}<small>${v === 'DOWN' ? 'HS' : esc(v ?? 'libre')}</small></div>`;
    }).join('')}</div></div>
    <div class="res"><div class="k">Bus</div><div class="v">${used} / ${cfg.n_buses}</div><div class="bar"><i style="width:${used / cfg.n_buses * 100}%;background:var(--watch)"></i></div></div>
    <div class="res"><div class="k">Postes sûreté</div><div class="v">${world.queue.lanes} ouvert(s)</div></div>
    <div class="res wide"><div class="k">File de sûreté (seuil ${cfg.security_threshold})</div><div class="v">${S.queueLen} pers.${S.wait != null ? ` · ${S.wait} min` : ''}</div><div class="bar"><i style="width:${qPct}%;background:${qCol}"></i></div></div>`;
}
world.onBusChange = () => (dirty = true);

function feed(d, corr) {
  const li = document.createElement('li');
  li.className = d.level ?? '';
  const acts = (d.actions ?? []).map((a) => `<span>${esc(ACTION_NAMES[a] ?? a)}</span>`);
  if (d.gate) acts.unshift(`<span>porte ${esc(d.gate)}</span>`);
  if (d.buses) acts.push(`<span>${esc(d.buses)} bus · ${esc(d.eta_min)} min</span>`);
  li.innerHTML = `<div class="head"><span class="what"><span class="level ${esc(d.level)}">${esc(d.level)}</span> ${esc(d.flight ?? 'Sûreté')}${d.risk != null ? ` · ${Number(d.risk).toFixed(2)}` : ''}</span>
    <span class="lat ${latClass(d.latency_ms)}">${fmtLat(d.latency_ms)}</span></div>
    ${acts.length ? `<div class="acts">${acts.join('')}</div>` : ''}<div class="corr">${esc(corr)}</div>`;
  const ul = $('#decisions');
  ul.prepend(li);
  while (ul.children.length > 40) ul.lastChild.remove();
}

function ticker(type, src, dst, corr) {
  const li = document.createElement('li');
  li.innerHTML = `<b style="color:${css(MSG_COLORS[type] ?? 0xffffff)}">${esc(type)}</b> ${esc(src)} → ${esc(dst)} <span style="opacity:.6">${esc(corr)}</span>`;
  const ul = $('#ticker');
  ul.prepend(li);
  while (ul.children.length > 5) ul.lastChild.remove();
}

function toast(text, kind = '') {
  if (world.instant) return;
  const div = document.createElement('div');
  div.className = kind; div.textContent = text;
  $('#toast').append(div);
  setTimeout(() => div.remove(), 4600);
  while ($('#toast').children.length > 4) $('#toast').firstChild.remove();
}

const chipTimers = {};
function flashChip(node) {
  if (world.instant) return;
  const chip = document.querySelector(`.node-chip[data-node="${node}"]`); if (!chip) return;
  chip.classList.add('flash');
  clearTimeout(chipTimers[node]);
  chipTimers[node] = setTimeout(() => chip.classList.remove('flash'), 180);
}

function task(id) {
  S.taskCount[id] = (S.taskCount[id] ?? 0) + 1;
  const row = document.querySelector(`#tasks tr[data-task="${id}"]`);
  if (!row) return;
  row.querySelector('.count').textContent = S.taskCount[id];
  if (world.instant) return;
  row.classList.add('flash');
  setTimeout(() => row.classList.remove('flash'), 250);
}

// --- Construction des panneaux et commandes -------------------------------
$('#nodes').innerHTML = cfg.nodes.map((n) => `<div class="node-chip down" data-node="${n}"><span class="dot"></span>${esc(NODE_INFO[n].title)}<span class="port">:${cfg.ports[n]}</span></div>`).join('');
$('#legend').innerHTML = Object.entries(MSG_NAMES).map(([t, name]) => `<div><i style="color:${css(MSG_COLORS[t])};background:${css(MSG_COLORS[t])}"></i>${name}</div>`).join('');
$('#f-gate select').innerHTML = cfg.gates.map((g) => `<option>${g}</option>`).join('');
const tasks = (cfg.tasks ?? []).filter((t) => t.node !== 'cloud');
$('#tasks').innerHTML = '<tr><th>Tâche</th><th>Nœud</th><th>P</th><th>D</th><th>Activ.</th></tr>' + tasks.map((t) =>
  `<tr data-task="${t.id}"><td><b>${t.id}</b> ${esc(t.name)}</td><td>${esc(t.node)}</td><td class="num">${t.period_ms ?? '—'}</td><td class="num">${t.deadline_ms ?? '—'}</td><td class="num count">0</td></tr>`).join('');

async function inject(command, args = []) {
  const out = $('#inject-out');
  out.textContent = `> ${command} ${args.join(' ')}`;
  try {
    const r = await (await fetch('/api/inject', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command, args }) })).json();
    out.textContent += '\n' + r.output;
    if (!r.ok) toast(r.output.split('\n').pop());
  } catch (e) { out.textContent += `\nerreur : ${e}`; }
}
document.querySelectorAll('[data-cmd]').forEach((b) => b.addEventListener('click', () => inject(b.dataset.cmd)));
$('#f-delay').addEventListener('submit', (e) => { e.preventDefault(); const f = e.target; inject('delay', [f.flight.value.trim().toUpperCase(), f.min.value]); });
$('#f-gate').addEventListener('submit', (e) => { e.preventDefault(); inject('gate_down', [e.target.gate.value]); });
$('#f-queue').addEventListener('submit', (e) => { e.preventDefault(); inject('queue', [e.target.n.value]); });

document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('[data-view]').forEach((x) => x.classList.toggle('active', x === b));
  world.setView(b.dataset.view);
}));
$('#slowmo').addEventListener('input', (e) => { slowmo = +e.target.value; $('#slowmo-v').textContent = `${slowmo} ms`; });
$('#replay').addEventListener('click', replay);
let labelsOn = true;
$('#labels').addEventListener('click', (e) => { labelsOn = !labelsOn; world.setLabelsVisible(labelsOn); e.target.textContent = `Étiquettes : ${labelsOn ? 'oui' : 'non'}`; });

status();
setMode();
// Vue de départ par l'URL, ex. http://127.0.0.1:8765/?view=system
const params = new URLSearchParams(location.search);
if (params.get('view')) world.setView(params.get('view'), true);
// ?replay : rejoue les journaux au chargement (démo sans nœuds lancés, captures).
if (params.has('replay')) {
  const wait = () => (firstLoad ? setTimeout(wait, 100) : replay());
  wait();
}
