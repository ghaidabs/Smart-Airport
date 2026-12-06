// Lit les journaux des nœuds (via viz/server.py) et les rejoue dans la scène 3D.
// Chaque ligne de journal devient une action visible : message qui vole entre deux
// nœuds, avion qui atterrit ou change de porte, bus envoyés, file de sûreté...

import { World, MSG_COLORS, LEVEL_COLORS, NODE_INFO } from './scene.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const css = (c) => '#' + c.toString(16).padStart(6, '0');
// Variante foncée d'une couleur, pour du texte lisible sur fond clair (mode jour).
const ink = (c) => {
  const r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  const k = lum > 0.42 ? 0.42 / lum : 1;
  return `rgb(${Math.round(r * k)},${Math.round(g * k)},${Math.round(b * k)})`;
};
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
if (new URLSearchParams(location.search).has('debug')) window.world = world;  // inspection depuis la console
$('#loading').classList.add('hidden');

// --- État --------------------------------------------------------------------
let film = null;        // film du scénario en cours (voir « Film TU701 » plus bas)
let particleMs = null;  // durée de vol des messages imposée par le film
let nodesUp = {};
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
      world.sendParticle(src, dst, type, particleMs ?? 300 + slowmo * 4);
      if (film?.phase === 'play' && !world.instant) filmMsg(type, src, dst);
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
      if ((d.delay_min ?? f.delay) !== f.delay) flash(f);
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
      if (d.flight && S.flights[d.flight]) {
        const f = S.flights[d.flight];
        f.gate = null; f.lostGate = d.gate; flash(f);
        world.ensurePlane(d.flight).setGate(null);
      }
      toast(`Porte ${d.gate} indisponible${d.flight ? ` — ${d.flight} doit être réaffecté` : ''}`, 'info');
      break;
    }
    case 'GATE_RESERVED': {
      const d = parse(r.detail);
      const f = flight(d.flight);
      if (!d.gate) { toast(`Aucune porte libre pour ${d.flight}`); break; }
      if (f.gate && f.gate !== d.gate && S.gates[f.gate] === f.name) { S.gates[f.gate] = null; world.setGateState(f.gate, 'free'); }
      f.gate = d.gate; f.lostGate = null; S.gates[d.gate] = f.name; flash(f);
      world.setGateState(d.gate, 'busy');
      later(() => world.ensurePlane(d.flight).setGate(d.gate));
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
    if (d.gate) { f.gate = d.gate; later(() => p.setGate(d.gate)); }
    p.setInfo({ risk: d.risk, level: d.level });
    later(() => p.clearToLand());
    // Une seule rotation de bus (ou un seul coupe-file) par porte attribuée.
    if (d.gate && f.servedGate !== d.gate) {
      f.servedGate = d.gate; f.buses = d.buses ?? 0; flash(f);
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
  if (film) {
    if (film.phase === 'play') filmTick(now);
    if (dirty) { dirty = false; render(); }
    clock();
    return;
  }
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
      if (film) exitFilm();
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
    } else if (!film) {  // pendant le film, les lignes sont gardées dans allRows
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
  nodesUp = up;
  for (const n of cfg.nodes) {
    // Pendant le film, les nœuds sont montés tels qu'ils étaient à l'enregistrement.
    world.setNodeUp(n, film?.phase === 'play' || !!up[n]);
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

const hhmm = (min) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(Math.floor(min) % 60).padStart(2, '0')}`;
let lastClock = null;
function clock() {
  let text = '--:--';
  if (film?.clock) text = film.clock;  // film : heure du plan en cours
  else if (S.simStart != null) {
    const elapsed = Math.min(performance.now() - S.simStart, S.lastInj - S.simStart + 10000);
    text = hhmm(10 * 60 + 5 + Math.floor(elapsed / 1000 * cfg.sim_minutes_per_second));
  }
  if (text === lastClock) return;
  lastClock = text;
  $('#simclock').textContent = text;
  world.setBoard(boardRows(), text);
}

// Tableau des arrivées du hall (scène 3D).
function boardRows() {
  return Object.values(S.flights).sort((a, b) => a.name.localeCompare(b.name)).map((f) => {
    let st;
    if (!f.gate && f.lostGate) st = ['PORTE HS · RÉAFFECTATION', LEVEL_COLORS.CRITIQUE];
    else if (f.level === 'CRITIQUE' && f.servedGate) st = [f.buses ? `PRISE EN CHARGE · ${f.buses} BUS` : 'PRISE EN CHARGE', LEVEL_COLORS.AUCUNE];
    else if (f.level === 'CRITIQUE') st = ['CRITIQUE', LEVEL_COLORS.CRITIQUE];
    else if (f.delay > 0) st = [`RETARDÉ +${f.delay} MIN`, LEVEL_COLORS.SURVEILLE];
    else st = ['À L\'HEURE', LEVEL_COLORS.AUCUNE];
    return {
      flight: f.name, gate: f.gate ?? (f.lostGate ? `${f.lostGate} HS` : '—'), gateBad: !f.gate && !!f.lostGate,
      delay: f.delay, conn: `${f.connection_gate} · ${f.n_connecting} pax`, risk: f.risk, level: f.level,
      status: st[0], color: st[1], flashUntil: f.flashUntil ?? 0,
    };
  });
}
function flash(f) { if (!world.instant) f.flashUntil = performance.now() + 4000; }

function latClass(ms) { return ms == null ? '' : ms < 50 ? 'good' : ms < 100 ? 'mid' : 'slow'; }
function fmtLat(ms) { return ms == null ? '—' : `${Number(ms).toFixed(ms < 10 ? 2 : 1)} ms`; }

function render() {
  world.setBoard(boardRows());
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
  li.innerHTML = `<b style="color:${ink(MSG_COLORS[type] ?? 0x1d3557)}">${esc(type)}</b> ${esc(src)} → ${esc(dst)} <span style="opacity:.6">${esc(corr)}</span>`;
  const ul = $('#ticker');
  ul.prepend(li);
  while (ul.children.length > 5) ul.lastChild.remove();
}

function toast(text, kind = '') {
  if (world.instant || film) return;  // pendant le film, les sous-titres remplacent les toasts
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

// --- Film TU701 ------------------------------------------------------------------
// Le scénario est joué sur les vrais nœuds (ou relu dans les journaux si les nœuds sont
// arrêtés), puis rejoué comme un film : chaque étape importante a son plan de caméra et
// son sous-titre ; les messages répétés (autres vols, copies de la diffusion) passent vite.
// Les latences affichées sont celles des journaux : seul l'affichage est ralenti.
const FOCUS = 'TU701';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Exécute ``fn`` tout de suite, ou au prochain plan qui le montre (pendant le film). */
function later(fn) { if (film?.phase === 'play') film.deferred.push(fn); else fn(); }

// Ordre de causalité pour départager des horodatages égaux (horloge de Windows à ~1 ms).
const SEND_RANK = { QUEUE_UPDATE: 2, SECURITY_ALERT: 4, RISK_REQUEST: 6, RISK_RESULT: 7, GATE_REQUEST: 8, GATE_ASSIGNED: 10, PAX_ACTION: 11, PAX_DONE: 12, DECISION: 14 };
const EVENT_RANK = { QUEUE_STATE: 1, FLIGHT_STATE: 1, GATE_DOWN: 1, SECURITY_WAIT: 3, T1_DETECT: 5, RISK_RESULT: 7, GATE_RESERVED: 9, DECISION: 13 };
function rank(r) {
  if (r.node === 'injector') return 0;
  if (r.event === 'SEND') return SEND_RANK[(MSG_RE.exec(r.detail) || [])[1]] ?? 15;
  return EVENT_RANK[r.event] ?? 15;
}
function causal(rows) {
  // Une ligne causée par l'injecteur ne peut pas le précéder (journaux de deux processus).
  const injTs = {};
  for (const r of rows) if (r.node === 'injector') injTs[r.corr] ??= r.ts;
  const eff = (r) => Math.max(r.ts, injTs[r.corr] ?? r.ts);
  return rows.map((r, i) => [r, i, eff(r)]).sort((a, b) => {
    const dt = a[2] - b[2];
    return Math.abs(dt) > 1e6 ? dt : rank(a[0]) - rank(b[0]) || dt || a[1] - b[1];
  }).map(([r]) => r);
}

/** Dernier passage d'un scénario dans les journaux : injections espacées de moins de 30 s. */
function lastScenario() {
  const sorted = causal(allRows);
  const inj = sorted.filter((r) => r.node === 'injector' && r.event === 'SEND');
  if (!inj.length) return null;
  let k = inj.length - 1;
  while (k > 0 && inj[k].ts - inj[k - 1].ts < 30e9) k--;
  const t0 = inj[k].ts - 50e6;
  return { pre: sorted.filter((r) => r.ts < t0 && r.corr !== inj[k].corr), rows: sorted.filter((r) => r.ts >= t0 || r.corr === inj[k].corr) };
}

const fmtRisk = (x) => (x == null ? '?' : Number(x).toFixed(2));
const actionsText = (a) => (a?.length ? a.map((x) => ACTION_NAMES[x] ?? x).join(', ') : 'aucune');

/** Transforme les lignes du scénario en étapes datées : {at, shot?, cap?, row?, pm?, flush?}. */
function compile(rows) {
  const steps = [], summary = [];
  let t = 0, shotNow = null, cause = null, landed = false, epilogue = false, wait = null;
  let focusGate = cfg.flights[FOCUS]?.gate ?? null;
  const conn = cfg.flights[FOCUS]?.connection_gate ?? 'G03';
  const nConn = cfg.flights[FOCUS]?.n_connecting ?? '?';
  const firstInj = rows.find((r) => r.node === 'injector') ?? rows[0];
  const time = (r) => hhmm(10 * 60 + 5 + Math.max(0, (r.ts - firstInj.ts) / 1e9) * cfg.sim_minutes_per_second);
  const dist = (g) => Math.abs((cfg.gate_positions_m[g] ?? 0) - (cfg.gate_positions_m[conn] ?? 0));
  const seen = new Set(), holdFor = {}, after = [];
  const find = (pred) => rows.find(pred);

  // Plan + sous-titre. Un changement de plan laisse le temps au mouvement de caméra.
  const cue = (shot, r, title, text, hold = 0, extra = {}) => {
    const move = !!shot && shot !== shotNow;
    steps.push({ at: t, shot: move ? shot : null, cap: { time: time(r), title, text }, ...extra });
    if (move) { shotNow = shot; t += shot.startsWith('follow') || shot === 'buses' ? 1800 : 2500; }
    t += hold;
  };
  const row = (r, gap = 0, pm = 350) => { steps.push({ at: t, row: r, pm }); t += gap; };
  const flushAfter = () => { while (after.length) after.shift()(); };

  cue('overview', firstInj, 'Scénario TU701', 'Trois événements en trois minutes : un retard, une panne de porte et une file de sûreté qui déborde. Les 4 nœuds réagissent seuls.', 2800);

  for (const r of rows) {
    const m = r.event === 'SEND' ? MSG_RE.exec(r.detail) : null;
    const [type, src, dst] = m ? m.slice(1, 4) : [];
    if (epilogue) { row(r, 0); continue; }

    if (src === 'injector') {
      flushAfter();
      seen.clear(); cause = type;
      if (type === 'FLIGHT_DELAY') {
        const d = parse(find((x) => x.corr === r.corr && x.event === 'FLIGHT_STATE')?.detail ?? '{}');
        cue('board', r, 'Retard annoncé', `Le vol ${d.flight ?? FOCUS} annonce ${d.delay_min ?? '?'} min de retard. L'injecteur envoie FLIGHT_DELAY au nœud Vols (port 5001) et le tableau des arrivées se met à jour.`, 300);
        holdFor[r.corr] = ['FLIGHT_STATE', 4400];
      } else if (type === 'GATE_UNAVAILABLE') {
        const d = parse(find((x) => x.corr === r.corr && x.event === 'GATE_DOWN')?.detail ?? '{}');
        const who = d.flight && d.flight !== 'DOWN' ? d.flight : null;
        if (who === FOCUS) focusGate = null;
        cue(`gate:${d.gate ?? 'G12'}`, r, `Porte ${d.gate} hors service`, who ? `${who} perd sa porte : il quitte le poste et attend sur l'aire. Le nœud Vols marque ${d.gate} indisponible.` : `Le nœud Vols marque ${d.gate} indisponible.`, 300);
        holdFor[r.corr] = ['GATE_DOWN', 5000];
      } else if (type === 'QUEUE_UPDATE') {
        const d = parse(find((x) => x.corr === r.corr && x.event === 'QUEUE_STATE')?.detail ?? '{}');
        cue('security', r, 'Affluence au contrôle de sûreté', `${d.queue_len ?? '?'} passagers dans la file : ${d.wait_min ?? '?'} min d'attente avec un seul poste ouvert (seuil d'alerte : ${cfg.security_threshold}).`, 300);
        holdFor[r.corr] = ['QUEUE_STATE', 3800];
      }
      row(r, 200, 500);
      continue;
    }
    if (holdFor[r.corr]?.[0] === r.event) { const gap = holdFor[r.corr][1]; delete holdFor[r.corr]; row(r, gap); continue; }
    if (r.event === 'SECURITY_WAIT') wait = parse(r.detail).wait_min;

    if (r.event === 'T1_DETECT') {
      const n = parse(r.detail).flights ?? '?';
      const text = {
        FLIGHT_DELAY: `Au réveil suivant (période 100 ms), T1 voit un retard de plus de 5 min et envoie un RISK_REQUEST au nœud IA avec les ${n} vols.`,
        GATE_UNAVAILABLE: `T1 voit que ${FOCUS} n'a plus de porte et redemande le risque au nœud IA.`,
        QUEUE_UPDATE: `L'attente de sûreté est une entrée du modèle : T1 relance la prédiction avec ${wait ?? '?'} min d'attente.`,
      }[cause] ?? 'T1 détecte un changement et interroge le nœud IA.';
      cue('system', r, 'T1 FlightMonitor · nœud Vols', text);
      row(r, 500);
      continue;
    }

    if (m) {
      const key = type + src + dst, first = !seen.has(key);
      seen.add(key);
      if (first && type === 'RISK_RESULT') {
        const log = find((x) => x.corr === r.corr && x.node === 'ai' && x.event === 'RISK_RESULT' && x.ts >= r.ts - 5e6);
        const [list, inf] = (log?.detail ?? '').split(' (inf. ');
        cue('system', r, 'T3 · prédiction de l\'IA', `Le modèle évalue tous les vols en un seul appel : ${list.split(' ').join(', ').replace(/=/g, ' = ')}${inf ? ` · inférence ${inf.replace(')', '')}` : ''}.`);
      }
      const fin = find((x) => x.corr === r.corr && x.node === 'decision' && x.event === 'DECISION' && parse(x.detail).gate);
      const fd = fin ? parse(fin.detail) : {};
      if (first && type === 'GATE_REQUEST') cue('system', r, 'Risque CRITIQUE', `${FOCUS} : risque ${fmtRisk(fd.risk)} ≥ 0,7. Le nœud Décision (T4) demande une porte au nœud Vols.`);
      if (first && type === 'PAX_ACTION') cue('system', r, 'Transfert des passagers', `${fd.gate} est à ${dist(fd.gate)} m de ${conn} : trop loin à pied (seuil ${cfg.bus_threshold_m} m). Le nœud Décision demande des bus au nœud Passagers.`);
      if (first && type === 'PAX_DONE') cue('system', r, 'Bus réservés', `${fd.buses ?? '?'} bus de 25 places pour ${nConn} passagers en correspondance, arrivée à ${conn} en ${fd.eta_min ?? '?'} min.`);
      if (first && type === 'SECURITY_ALERT') cue('security', r, 'T5 SecurityAlert · D = 50 ms', `La file dépasse ${cfg.security_threshold} personnes : T2 déclenche T5, qui envoie SECURITY_ALERT au nœud Décision.`);
      if (first && type === 'QUEUE_UPDATE' && src === 'passenger' && shotNow === 'security') cue(null, r, 'Attente transmise', `L'attente (${wait ?? parse(find((x) => x.corr === r.corr && x.event === 'QUEUE_STATE')?.detail ?? '{}').wait_min ?? '?'} min) part vers le nœud Vols : c'est une entrée du modèle IA.`);
      const onSystem = shotNow === 'system';
      if (type === 'DECISION') row(r, first ? 700 : 40, first ? 900 : 350);
      else row(r, first ? (onSystem ? 1150 : 1600) : 80, first && onSystem ? 1000 : 350);
      continue;
    }

    if (r.event === 'GATE_RESERVED') {
      const d = parse(r.detail);
      if (d.flight === FOCUS && d.gate) { focusGate = d.gate; cue('system', r, 'Porte réservée', `Le nœud Vols réserve la première porte libre : ${d.gate}, à ${dist(d.gate)} m de ${conn}.`); }
      row(r, 1500);
      continue;
    }

    if (r.event === 'DECISION' && r.node === 'decision') {
      const d = parse(r.detail), lat = fmtLat(d.latency_ms);
      if (!d.flight && d.actions?.includes('open_security_lane')) {
        cue('security', r, 'Décision · ouverture d\'un poste', `Le nœud Décision ouvre un 2e poste de contrôle (voyant vert). Latence de bout en bout : ${lat}.`);
        summary.push({ time: time(r), what: `Sûreté : un poste de plus (file ${d.queue_len ?? '?'})`, level: d.level, lat: d.latency_ms });
        row(r, 4200);
        continue;
      }
      if (d.flight === FOCUS) {
        if (d.gate) {
          summary.push({ time: time(r), what: `CRITIQUE ${fmtRisk(d.risk)} → ${d.gate}, ${d.buses} bus`, level: d.level, lat: d.latency_ms });
          cue('system', r, 'Décision finale · CRITIQUE', `${FOCUS} → porte ${d.gate}, ${d.buses} bus, arrivée à ${conn} en ${d.eta_min} min. Latence de bout en bout : ${lat}.`);
          row(r, 4200);
          epilogue = true;
          after.push(() => {
            cue(`follow:${FOCUS}`, r, 'Réaffectation', `${FOCUS} quitte l'aire d'attente et roule vers ${d.gate}.`, 6200, { flush: true });
            cue('buses', r, 'Bus de correspondance', `${d.buses} bus partent du dépôt vers ${d.gate}, puis conduisent les ${nConn} passagers en correspondance à ${conn}.`, 11500, { flush: true });
            cue('board', r, 'Tableau des arrivées', `${FOCUS} : nouvelle porte ${d.gate}, correspondance prise en charge. Risque ${fmtRisk(d.risk)}, décision prise en ${lat}.`, 5200, { flush: true });
          });
        } else {
          summary.push({ time: time(r), what: `${d.level} · risque ${fmtRisk(d.risk)}`, level: d.level, lat: d.latency_ms });
          cue('system', r, `Décision · ${d.level}`, `Risque ${fmtRisk(d.risk)} → ${d.level}. Actions : ${actionsText(d.actions)}. Latence de bout en bout : ${lat}.${focusGate ? '' : ` ${FOCUS} reste sans porte pour l'instant.`}`);
          row(r, 3800);
          if (!landed) {
            landed = true;
            const gate = focusGate;
            after.push(() => cue(`follow:${FOCUS}`, r, 'Atterrissage', `${FOCUS} est autorisé à atterrir et roule vers ${gate ?? 'l\'aire d\'attente'}.`, 9500, { flush: true }));
          }
        }
        continue;
      }
      row(r, 60);  // autres vols : même chaîne, sans arrêt
      continue;
    }
    row(r, r.event === 'QUEUE_STATE' ? 100 : 0);
  }
  flushAfter();
  cue('finale', rows.at(-1) ?? firstInj, 'Fin du scénario', '', 1500, { end: true, flush: true });
  return { steps, summary, total: t };
}

function filmTick(now) {
  const el = now - film.t0;
  while (film.i < film.steps.length && film.steps[film.i].at <= el) runStep(film.steps[film.i++]);
  $('#film-progress i').style.width = `${Math.min(100, (el / film.total) * 100)}%`;
}

function runStep(s) {
  if (s.flush) { const fns = film.deferred; film.deferred = []; fns.forEach((f) => f()); }
  if (s.shot) world.shot(s.shot, s.shot.startsWith('follow') || s.shot === 'buses' ? 2.0 : 2.6);
  if (s.cap && !s.end) caption(s.cap);  // à la fin, le bilan remplace le sous-titre
  if (s.row) { particleMs = s.pm; play(s.row); }
  if (s.end) showEnd();
}

function caption(c) {
  const box = $('#film-cap');
  if (c.time) film.clock = c.time;
  box.classList.add('swap');
  clearTimeout(film.capTimer);
  film.capTimer = setTimeout(() => {
    $('#film-time').textContent = c.time ?? '';
    $('#film-title').textContent = c.title ?? '';
    $('#film-text').textContent = c.text ?? '';
    box.classList.toggle('empty', !c.title);
    box.classList.remove('swap');
  }, 230);
}

function filmMsg(type, src, dst) {
  $('#film-msg').innerHTML = `<b style="color:${ink(MSG_COLORS[type] ?? 0x1d3557)}">${esc(type)}</b> ${esc(src)} → ${esc(dst)}`;
}

function showEnd() {
  $('#film-cap').classList.add('swap');
  $('#film-msg').innerHTML = '';
  $('#film-sum').innerHTML = film.summary.map((x) => `<tr><td class="num">${esc(x.time)}</td><td><span class="level ${esc(x.level)}">${esc(x.level)}</span> ${esc(x.what)}</td><td class="num lat ${latClass(x.lat)}">${fmtLat(x.lat)}</td></tr>`).join('')
    || '<tr><td>Aucune décision pour TU701 dans ce passage.</td></tr>';
  $('#film-end').classList.remove('hidden');
}

async function startFilm() {
  if (film) return;
  film = { phase: 'capture', deferred: [], clock: null, from: allRows.length };
  document.body.classList.add('film');
  $('#film').classList.remove('hidden');
  $('#film-end').classList.add('hidden');
  $('#film-msg').innerHTML = '';
  world.controls.enabled = false;
  // Lignes du direct pas encore affichées : appliquées sans animation.
  world.instant = true; while (queue.length) play(queue.shift().row); world.instant = false;
  world.shot('intro', 3);
  const live = cfg.nodes.every((n) => nodesUp[n]);
  const t0 = performance.now();
  let pre, rows, rebuild;
  if (live) {
    const from = allRows.length;
    const dirtyStart = allRows.some((r) => r.node === 'injector');
    caption({ title: 'Scénario TU701 · en direct', text: `Injection des 3 événements dans les 4 nœuds réels et enregistrement des journaux…${dirtyStart ? ' (un scénario a déjà tourné : relancer run_all pour repartir d\'un aéroport normal)' : ''}` });
    inject('tu701');
    const done = () => allRows.slice(from).some((r) => r.event === 'DECISION' && r.node === 'decision' && parse(r.detail).gate);
    for (let k = 0; k < 60 && film && !done(); k++) await sleep(250);
    await sleep(1200);  // copies de la diffusion finale
    if (!film) return;
    film.end = allRows.length;
    pre = allRows.slice(0, from); rows = allRows.slice(from, film.end); rebuild = false;
  } else {
    caption({ title: 'Scénario TU701 · relecture', text: 'Nœuds arrêtés : relecture du dernier passage enregistré dans les journaux.' });
    const sc = lastScenario();
    if (!sc) {
      caption({ title: 'Rien à rejouer', text: 'Aucun scénario dans les journaux. Lancer les nœuds (run_all) puis relancer le film.' });
      await sleep(3500); exitFilm(); return;
    }
    film.end = allRows.length;
    ({ pre, rows } = sc); rebuild = true;
  }
  await sleep(Math.max(0, 3200 - (performance.now() - t0)));  // laisser l'ouverture se faire
  if (!film) return;
  Object.assign(film, { pre, rows: causal(rows) });
  runFilm(rebuild);
}

function runFilm(rebuild = true) {
  if (rebuild) { resetState(); world.instant = true; film.pre.forEach(play); world.instant = false; }
  const { steps, summary, total } = compile(film.rows);
  Object.assign(film, { steps, summary, total, i: 0, deferred: [], t0: performance.now(), phase: 'play' });
  $('#film-end').classList.add('hidden');
}

function exitFilm() {
  if (!film) return;
  const f = film;
  // Fin anticipée : le reste du scénario est appliqué sans animation.
  world.instant = true;
  f.deferred.forEach((fn) => fn());
  if (f.phase === 'play') f.steps.slice(f.i).forEach((s) => s.row && play(s.row));
  world.instant = false;
  film = null; particleMs = null;
  world.cineStop(); world.controls.enabled = true;
  document.body.classList.remove('film');
  $('#film').classList.add('hidden');
  clearTimeout(f.capTimer);
  const now = performance.now();
  for (const row of allRows.slice(f.end ?? f.from)) queue.push({ row, arrival: now });
  lastClock = null; dirty = true;
}

$('#film-btn').addEventListener('click', startFilm);
$('#film-exit').addEventListener('click', exitFilm);
$('#film-close').addEventListener('click', exitFilm);
$('#film-again').addEventListener('click', () => film?.phase === 'play' && runFilm());
addEventListener('keydown', (e) => { if (e.key === 'Escape') exitFilm(); });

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
// ?film : lance le film du scénario TU701 au chargement.
if (params.has('film')) {
  const wait = () => (firstLoad ? setTimeout(wait, 100) : setTimeout(startFilm, 1200));
  wait();
}
