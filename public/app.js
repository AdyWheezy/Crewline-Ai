/* Crewline web app. Talks to the server over /api and stays live over a WebSocket at /ws. */
(function () {
'use strict';

const COLS = [{ id: 'backlog', name: 'Backlog' }, { id: 'doing', name: 'In progress' }, { id: 'review', name: 'Review' }, { id: 'verify', name: 'Verify' }, { id: 'done', name: 'Done' }];
/** Claude models, from the server: id, name, best use, and usage (how quickly it uses your Claude limits). */
const modelList = () => D.models || [];
const USAGE = { high: 'High usage', medium: 'Medium usage', low: 'Low usage' };
const modelInfo = (id) => modelList().find((m) => m.id === id);
const modelName = (id) => (modelInfo(id) || { name: id }).name;
/** A model dropdown: each option shows the model, its usage and what it's best for; an unlisted id stays selectable. */
function modelSelect(id, draft, value) {
  const known = modelList().some((m) => m.id === value);
  return `<select id="${id}" data-draft-select="${draft}" data-rerender>${modelList().map((m) => `<option value="${esc(m.id)}"${m.id === value ? ' selected' : ''}>${esc(m.name)} · ${USAGE[m.usage]} · ${esc(m.use)}</option>`).join('')}${value && !known ? `<option value="${esc(value)}" selected>${esc(value)} (custom)</option>` : ''}</select>`;
}
function modelDetail(value) {
  const m = modelInfo(value);
  return m ? `<span class="model-detail"><span class="usage-pill u-${m.usage}">${USAGE[m.usage]}</span>${esc(m.use)}.</span>` : '<span class="model-detail">A model id from your Claude plan.</span>';
}
const RUN_KIND = { chat: 'Reply', work: 'Work', changes: 'Changes', review: 'Review', plan: 'Planning', agent: 'Agent chat', ops: 'SSH result', checkin: 'Check-in', stalled: 'Stuck card', lookin: 'Progress check', verify: 'Verify', timeout: 'Time-out report', checks: 'Checks setup' };
const RUN_STATUS = { queued: 'Queued', running: 'Running', done: 'Done', failed: 'Failed', stopped: 'Stopped' };
const I = {
  menu: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/></svg>',
  close: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  chat: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/></svg>',
  gear: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
};
Object.assign(I, {
  expand: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 4h5v5M9 20H4v-5M20 4l-6 6M4 20l6-6"/></svg>',
  shrink: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10h-6V4M4 14h6v6M14 10l6-6M10 14l-6 6"/></svg>',
  term: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 8l4 4-4 4M12 16h7"/></svg>',
  chart: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 20V11M12 20V4M19 20v-6"/></svg>',
  sun: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  moon: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>',
  clock: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
});
/** The rest of the icon set: one size and one line weight. */
const icon = (d, size = 16) => `<svg class="i" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
Object.assign(I, {
  plus: icon('<path d="M12 5v14M5 12h14"/>'), check: icon('<path d="M5 12.5l4.5 4.5L19 7.5"/>', 12), hash: icon('<path d="M9 4L7 20M17 4l-2 16M4 9h16M4 15h16"/>', 14),
  search: icon('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>', 15), inbox: icon('<path d="M4 13l2.5-8h11L20 13v6H4z"/><path d="M4 13h5l1 2.5h4l1-2.5h5"/>'),
  updown: icon('<path d="M8 9.5l4-4 4 4M8 14.5l4 4 4-4"/>', 14), link: icon('<path d="M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1"/>'),
  skill: icon('<path d="M12 4l2.3 5.2L20 10l-4.2 3.8L17 19.5 12 16.5 7 19.5l1.2-5.7L4 10l5.7-.8z"/>'), people: icon('<circle cx="9" cy="8.5" r="3.5"/><path d="M3 19.5c.5-3.5 2.8-5.5 6-5.5s5.5 2 6 5.5M16 5.5a3.5 3.5 0 0 1 0 6M18 14.5c1.7.8 2.7 2.5 3 5"/>'),
  machine: icon('<rect x="4" y="4.5" width="16" height="6" rx="1.5"/><rect x="4" y="13.5" width="16" height="6" rx="1.5"/><path d="M8 7.5h.01M8 16.5h.01"/>'), out: icon('<path d="M10 4H5v16h5M14 8l4 4-4 4M18 12H9"/>'),
});
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const later = (ms, fn) => setTimeout(fn, ms);
const uniq = (a) => [...new Set(a)];
function fmtTime(ts) {
  if (!ts) return '';
  const d = new Date(ts), n = new Date(), t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const sod = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
  if (ts >= sod) return t;
  if (ts >= sod - 86400000) return 'Yesterday ' + t;
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) + ' ' + t;
}
const fmtClock = (ts) => (ts ? new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');
const dayOf = (ts) => new Date(ts).toDateString();
/** The heading above a day's threads. */
function fmtDay(ts) {
  const d = new Date(ts), now = new Date(), yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (dayOf(d) === dayOf(now)) return 'Today';
  if (dayOf(d) === dayOf(yesterday)) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}
/** Always the date and the time, with the year when it isn't this year. */
function fmtStamp(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const date = d.toLocaleDateString([], { month: 'short', day: 'numeric', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
  return date + ', ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
function fmtDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/* ---------- state ---------- */
const D = { users: {}, agents: {}, projects: {}, channels: {}, cards: {}, msgs: new Map(), runs: new Map(), settings: {}, ownerId: null, machines: [], sshRequests: [], notes: [], perms: new Set(), myRole: 'owner', agentMode: 'simulated', githubReady: false, github: { workspace: { set: false, hint: '' }, fromEnv: false, projects: {} } };
let ME = null;                 // the signed-in user's id
let mode = 'loading';          // loading | auth | live
let online = new Set();
let connected = false;
const auth = { view: 'login', setup: false, reset: '', err: '', busy: false, vals: {} };
const ui = { opsMsg: {}, pickAgents: new Set(), checksMsg: null, activity: { data: null, err: '' }, drawer: null, drafts: {}, pick: {}, sideOpen: false, adding: false, dragging: null, pending: false, keyTouched: false, formErr: '', armed: null, diff: null, repoMsg: null, onlyWorking: false, usage: { days: 7, data: null, err: '', loading: false, at: 0 }, week: { data: null, loading: false, at: 0 }, chartTable: {}, feedShow: {} };
ui.unfolded = new Set(); ui.meMenu = false;
let view = { kind: 'auto' };
try { const v = JSON.parse(localStorage.getItem('crewline-view') || 'null'); if (v && v.kind) view = v; } catch (e) {}
/** Dark unless this browser was switched to light. */
function flipTheme() { theme = theme === 'dark' ? 'light' : 'dark'; try { localStorage.setItem('crewline-theme', theme); } catch (_) {} document.documentElement.classList.add('still'); applyTheme(); render(); later(60, () => document.documentElement.classList.remove('still')); }
let theme = 'dark';
try { if (localStorage.getItem('crewline-theme') === 'light') theme = 'light'; } catch (e) {}
function applyTheme() {
  document.documentElement.dataset.theme = theme;
  const bar = document.querySelector('meta[name="theme-color"]'); if (bar) bar.content = theme === 'dark' ? '#111317' : '#EBEDF1';
}
applyTheme();
function saveView() { try { localStorage.setItem('crewline-view', JSON.stringify(view)); } catch (e) {} }
const isOwner = () => ME && ME === D.ownerId;
/** What the signed-in person may do. The server enforces the same rules; this only decides what to show. */
const canDo = (p) => D.perms.has(p);

/* ---------- server ---------- */
async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw new Error("Can't reach the server. Check your connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && mode === 'live') { location.reload(); }
    const err = new Error(data.error || 'Something went wrong. Try again.');
    err.status = res.status;
    throw err;
  }
  return data;
}
/** Runs a server action; shows the server's message if it fails and reloads the data to undo local guesses. */
async function act(fn) {
  try { return await fn(); }
  catch (e) { toast(e.message); loadState().catch(() => {}); return null; }
}
function applyState(s) {
  ME = s.me.id; D.perms = new Set(s.me.permissions || []); D.myRole = s.me.role;
  const index = (list) => Object.fromEntries(list.map((x) => [x.id, x]));
  D.users = index(s.users); D.agents = index(s.agents); D.projects = index(s.projects);
  D.channels = index(s.channels); D.cards = index(s.cards); D.checks = s.checks || []; D.skills = s.skills || []; D.models = s.models || [];
  // Catching up after a lost connection brings only the newer messages, and the ids of all that belong here.
  const had = s.messageIds ? D.msgs : null, fresh = new Map(s.messages.map((m) => [m.id, m]));
  D.msgs = had ? new Map(s.messageIds.map((id) => [id, fresh.get(id) || had.get(id)])) : fresh;
  D.more = new Set(s.more || []);
  CARD_MSGS.clear();
  D.runs = new Map(s.runs.map((r) => [r.id, r]));
  D.notes = s.notifications || []; D.machines = s.machines || []; D.sshRequests = s.sshRequests || [];
  D.settings = s.settings; D.ownerId = s.ownerId; D.agentMode = s.agentMode; D.githubReady = s.githubReady; D.github = s.github;
  online = new Set(s.online || []);
}
/** Loads the workspace. With catchUp, asks only for the messages newer than the ones already here. */
async function loadState(catchUp) {
  let last = 0; if (catchUp && D.msgs) for (const id of D.msgs.keys()) if (id > last && id < PENDING_FROM) last = id;
  let s = await api('GET', '/api/state' + (last ? '?after=' + last : ''));
  // If a message that belongs here is missing (a conversation this person has since been let into), load everything.
  if (s.messageIds && s.messageIds.some((id) => id <= last && !D.msgs.has(id))) s = await api('GET', '/api/state');
  applyState(s); scheduleRender();
}
/** Threads fetched on request: an archived card's, by card id. */
const CARD_MSGS = new Map();
const keepMsgs = (list) => list.forEach((m) => D.msgs.set(m.id, m));
/** An archived card's text and thread aren't sent with the workspace. Fetches them once; returns 'loading', 'loaded' or 'failed'. */
function ensureCardMsgs(id) {
  const st = CARD_MSGS.get(id); if (st) return st;
  CARD_MSGS.set(id, 'loading');
  api('GET', '/api/messages?scope=' + encodeURIComponent('card:' + id)).then(
    (r) => { keepMsgs(r.messages); if (r.card && D.cards[id]) D.cards[id] = r.card; CARD_MSGS.set(id, 'loaded'); scheduleRender(); },
    () => { CARD_MSGS.set(id, 'failed'); scheduleRender(); });
  return 'loading';
}
/** Opens a thread, fetching it first if it's an earlier one that isn't here yet. */
function openThread(id) {
  const show = () => { ui.drawer = { kind: 'thread', id }; render(); };
  if (D.msgs.has(id)) return show();
  api('GET', '/api/messages?thread=' + id).then((r) => { keepMsgs(r.messages); if (D.msgs.has(id)) show(); }, () => {});
}

/** When the workspace was first asked for. The page itself may have done it, before this script arrived. */
let askedAt = 0;
let ws = null, retry = 0;
function connect() {
  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
  ws.onopen = () => {
    const again = retry > 0;
    connected = true; retry = 0;
    if (again) for (const e of STEPS.values()) { e.loaded = false; e.failed = false; }
    // Catch up on anything missed while offline, or, on a slow first load, since the workspace was asked for.
    if (again || performance.now() - askedAt > 3000) loadState(true).catch(() => {});
    scheduleRender();
  };
  ws.onmessage = (e) => { try { onEvent(JSON.parse(e.data)); } catch (err) {} };
  ws.onclose = (e) => {
    connected = false; scheduleRender();
    if (e.code === 4401) { location.reload(); return; }
    retry++;
    later(Math.min(15000, 500 * 2 ** Math.min(retry, 5)), connect);
  };
}
function onEvent(ev) {
  switch (ev.type) {
    case 'message': adoptPending(ev.message); D.msgs.set(ev.message.id, ev.message); break;
    case 'messages-removed': ev.ids.forEach((id) => D.msgs.delete(id)); break;
    case 'card-removed':
      delete D.cards[ev.id];
      (ev.messages || []).forEach((id) => D.msgs.delete(id));
      for (const [id, r] of D.runs) if (r.cardId === ev.id) D.runs.delete(id);
      if (ui.drawer && ui.drawer.kind === 'card' && ui.drawer.id === ev.id) ui.drawer = null;
      break;
    case 'card': {
      const prev = D.cards[ev.card.id];
      D.cards[ev.card.id] = ev.card;
      if (prev && prev.archived && !ev.card.archived) ensureCardMsgs(ev.card.id);
      if (ev.card.needsHuman && !(prev && prev.needsHuman) && canApprove(ev.card.p)) {
        toast(`${ev.card.id} needs your approval`, ev.card.id);
      }
      break;
    }
    case 'project': D.projects[ev.project.id] = ev.project; break;
    case 'skills': D.skills = ev.skills || []; break;
    case 'checks':
      D.checks = (D.checks || []).filter((c) => c.projectId !== ev.projectId).concat(ev.checks || []);
      break;
    case 'channel': D.channels[ev.channel.id] = ev.channel; break;
    case 'agent': D.agents[ev.agent.id] = ev.agent; break;
    case 'run-step': stepArrived(ev.step); return;
    case 'run': D.runs.set(ev.run.id, ev.run); break;
    case 'settings': D.settings = ev.settings; loadState().catch(() => {}); break;
    case 'presence': online = new Set(ev.online); break;
    case 'notification':
      if (!D.notes.some((n) => n.id === ev.notification.id)) {
        D.notes.unshift(ev.notification);
        toast(noteSummary(ev.notification), ev.notification.cardId || undefined);
      }
      break;
    case 'ops': D.machines = ev.machines; D.sshRequests = ev.requests; break;
    case 'notifications-read':
      D.notes.forEach((n) => { if (!ev.ids || ev.ids.includes(n.id)) n.read = true; });
      break;
    default: return;
  }
  scheduleRender();
}

/* ---------- lookups ---------- */
const byCreated = (o) => Object.values(o).sort((a, b) => (a.created || 0) - (b.created || 0) || String(a.id).localeCompare(String(b.id)));
const projectList = () => byCreated(D.projects);
const channelList = () => byCreated(D.channels);
const agentList = () => Object.values(D.agents).filter((a) => !a.archived).map((a) => ({ kind: 'agent', full: a.name, ...a })).sort((a, b) => a.order - b.order);
const leadAgent = () => agentList().find((a) => a.isLead);
const isAgentId = (id) => !!(id && D.agents[id]);
const handleOf = (a) => a.name.replace(/[^A-Za-z0-9]/g, '');
function agentByHandle(h) {
  const n = String(h).toLowerCase(), list = agentList();
  return list.find((a) => a.id === n || handleOf(a).toLowerCase() === n) || list.find((a) => a.name.split(/\s+/)[0].toLowerCase() === n);
}
function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/);
  return ((parts[0] || '?')[0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}
function person(id) {
  if (D.agents[id]) return { kind: 'agent', full: D.agents[id].name, ...D.agents[id] };
  const u = D.users[id];
  const full = u ? u.name : 'Someone';
  return { id, kind: 'human', full, name: full.split(' ')[0], ini: initials(full), color: u && /^av[1-4]$/.test(u.color) ? u.color : 'av1', role: u ? 'Owner' : '' };
}
const nameOf = (id) => { const p = person(id); return p.kind === 'agent' ? p.name : p.full; };
function roster() {
  return Object.keys(D.users);
}
function humanByFirst(n) {
  const hits = roster().filter((id) => person(id).name.toLowerCase() === n.toLowerCase());
  return hits.length === 1 ? hits[0] : null;
}
function scopeLabel(scope) {
  if (scope.startsWith('p:')) { const p = D.projects[scope.slice(2)]; return p ? p.name : 'a project'; }
  if (scope.startsWith('c:')) return '#' + scope.slice(2);
  return scope.slice(scope.indexOf(':') + 1);
}
const colName = (id) => (COLS.find((c) => c.id === id) || {}).name || id;

/** Message and run indexes, rebuilt once per render. */
let IX = { roots: new Map(), replies: new Map(), cards: new Map(), runsByKey: new Map(), runsByAgent: new Map(), runsByCard: new Map() };
const runKey = (r) => (r.parent ? 't:' + r.parent : r.scope);
function buildIndex() {
  const roots = new Map(), replies = new Map(), cards = new Map(), runsByKey = new Map(), runsByAgent = new Map(), runsByCard = new Map();
  const push = (map, key, m) => { const a = map.get(key); if (a) a.push(m); else map.set(key, [m]); };
  for (const m of [...D.msgs.values()].sort((a, b) => a.id - b.id)) {
    if (m.scope.startsWith('card:')) push(cards, m.scope.slice(5), m);
    else if (m.parent) push(replies, m.parent, m);
    else push(roots, m.scope, m);
  }
  for (const r of [...D.runs.values()].sort((a, b) => a.id - b.id)) {
    push(runsByAgent, r.agentId, r);
    if (r.cardId) push(runsByCard, r.cardId, r);
    if (r.status === 'running' || r.status === 'queued') push(runsByKey, runKey(r), r);
  }
  IX = { roots, replies, cards, runsByKey, runsByAgent, runsByCard };
}
const rootsOf = (scope) => IX.roots.get(scope) || [];
const repliesOf = (rootId) => IX.replies.get(rootId) || [];
const cardMsgs = (cardId) => IX.cards.get(cardId) || [];
const activeRun = (agentId) => (IX.runsByAgent.get(agentId) || []).find((r) => r.status === 'running');
const queuedRuns = (agentId) => (IX.runsByAgent.get(agentId) || []).filter((r) => r.status === 'queued');
const busyIn = (key) => (IX.runsByKey.get(key) || []).filter((r) => D.agents[r.agentId]);

/* ---------- formatting ---------- */
function avatar(m, size, btn) {
  const cls = `av ${m.kind}${size ? ' ' + size : ''}`;
  const st = m.kind === 'human' ? ` style="background:var(--${m.color})"` : '';
  const inner = esc(m.ini || '?');
  if (btn) return `<button class="${cls}"${st} data-member="${esc(m.id)}" title="${esc(m.full)}" aria-label="${esc(m.full)}">${inner}</button>`;
  return `<span class="${cls}"${st} aria-hidden="true">${inner}</span>`;
}
/** Text on one or more lines: code, links, bold, italics, mentions and card ids. What is inside code or a link is left alone. */
function fmt(t) {
  const kept = [], keep = (h) => '\u0001' + (kept.push(h) - 1) + '\u0002';
  const link = (url, label) => keep(`<a class="md-a" href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`);
  let h = esc(String(t == null ? '' : t).replace(/[\u0001\u0002]/g, ''));
  h = h.replace(/`([^`\n]+)`/g, (_, c) => keep(`<code>${c}</code>`));
  h = h.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)\u0001\u0002]+)\)/g, (_, label, url) => link(url, label));
  h = h.replace(/https?:\/\/(?:(?!&quot;|&#39;|&lt;|&gt;)[^\s\u0001\u0002])+/g, (url) => { const tail = (/[.,;:!?)\]*]+$/.exec(url) || [''])[0], u = url.slice(0, url.length - tail.length); return link(u, u) + tail; });
  h = h.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/(^|[\s(])\*([^*\s](?:[^*\n]*[^*\s])?)\*(?=[\s).,;:!?]|$)/gm, '$1<em>$2</em>');
  h = h.replace(/@\{([^}\s]+)\}|@([A-Za-z][A-Za-z0-9-]*)/g, (s, hid, an) => {
    if (hid) { const m = person(hid); return `<button class="mention human${hid === ME ? ' me' : ''}" data-member="${esc(hid)}">@${esc(m.name)}</button>`; }
    const a = agentByHandle(an); return a ? `<button class="mention agent" data-member="${esc(a.id)}">@${esc(a.name)}</button>` : s;
  });
  h = h.replace(/\b[A-Z]{2,5}-\d+\b/g, (s) => (D.cards[s] ? `<button class="ref" data-open-card="${s}">${s}</button>` : s));
  return h.replace(/\n/g, '<br>').replace(/\u0001(\d+)\u0002/g, (_, i) => kept[i].replace(/\u0001(\d+)\u0002/g, (_, j) => kept[j]));
}
/** A whole message: paragraphs, lists, headings, tables, quotes and code blocks. */
function fmtBlock(t) {
  let out = '';
  String(t == null ? '' : t).split(/^[ \t]*```[^\n]*$/m).forEach((part, i) => { out += i % 2 ? `<pre class="md-code" tabindex="0">${esc(part.replace(/^\n|\n$/g, ''))}</pre>` : fmtLines(part); });
  return out;
}
const LINE_KINDS = [['ul', /^\s*[-*+•]\s+(.*)$/], ['ol', /^\s*(?:\d+)[.)]\s+(.*)$/], ['q', /^\s*>\s?(.*)$/], ['h', /^\s*#{1,6}\s+(.*)$/], ['t', /^\s*(\|.*\|)\s*$/]];
function fmtLines(text) {
  let out = '', kind = '', rows = [], start = 1;
  const cells = (r) => r.trim().slice(1, -1).split('|').map((c) => fmt(c.trim()));
  const flush = () => {
    if (!rows.length) return;
    if (kind === 'ul') out += `<ul class="md-l">${rows.map((r) => `<li>${fmt(r)}</li>`).join('')}</ul>`;
    else if (kind === 'ol') out += `<ol class="md-l"${start > 1 ? ` start="${start}"` : ''}>${rows.map((r) => `<li>${fmt(r)}</li>`).join('')}</ol>`;
    else if (kind === 'q') out += `<blockquote class="md-q">${fmt(rows.join('\n'))}</blockquote>`;
    else if (kind === 'h') out += rows.map((r) => `<p class="md-h">${fmt(r)}</p>`).join('');
    else if (kind === 't' && rows.length > 1 && /^[\s|:-]+$/.test(rows[1])) out += `<div class="md-t"><table><thead><tr>${cells(rows[0]).map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rows.slice(2).map((r) => `<tr>${cells(r).map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    else out += `<p class="md-p">${fmt(rows.join('\n'))}</p>`;
    rows = [];
  };
  for (const line of text.split('\n')) {
    if (!line.trim()) { flush(); kind = ''; continue; }
    const hit = LINE_KINDS.map(([k, re]) => [k, re.exec(line)]).find(([, m]) => m);
    // An indented line under a list item belongs to that item.
    if (!hit && (kind === 'ul' || kind === 'ol') && /^\s{2,}/.test(line)) { rows[rows.length - 1] += '\n' + line.trim(); continue; }
    const k = hit ? hit[0] : 'p';
    if (k !== kind) { flush(); kind = k; if (k === 'ol') start = parseInt(line.trim(), 10) || 1; }
    rows.push(hit ? hit[1][1] : line);
  }
  flush();
  return out;
}
/** A message's text. In a discussion, a long one is folded until someone opens it. */
function msgBody(m, folds) {
  const lines = m.text.split('\n').length, long = folds && (m.text.length > 900 || lines > 14);
  if (!long) return `<div class="msg-text">${fmtBlock(m.text)}</div>`;
  const open = ui.unfolded.has(m.id);
  return `<div class="msg-text${open ? '' : ' clip'}">${fmtBlock(m.text)}</div><button class="msg-more" data-act="unfold" data-id="${m.id}" aria-expanded="${open}">${open ? 'Show less' : 'Show more'}</button>`;
}
function typingHTML(key) {
  const runs = busyIn(key); if (!runs.length) return '';
  const running = runs.filter((r) => r.status === 'running'), waiting = runs.filter((r) => r.status === 'queued');
  const who = (list) => uniq(list.map((r) => D.agents[r.agentId].name)).join(' and ');
  const parts = [];
  if (running.length) parts.push(`${esc(who(running))} ${running.length > 1 ? 'are' : 'is'} working on this`);
  if (waiting.length) parts.push(`${esc(who(waiting))} queued`);
  const agents = uniq(runs.map((r) => r.agentId)).map(person);
  return `<div class="typing"><span class="mini-stack">${agents.map((a) => avatar(a, 'sm')).join('')}</span><span>${parts.join(' · ')}</span>${running.length ? '<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>' : ''}</div>`;
}
const canDeleteMsg = () => canDo('workspace.write');
function delMsgBtn(m) {
  if (m.pending || !canDeleteMsg(m)) return '';
  const armed = ui.armed === 'delmsg:' + m.id;
  const thread = !m.parent && repliesOf(m.id).length;
  return `<button class="msg-act${armed ? ' danger' : ''}" data-act="del-msg" data-id="${m.id}" title="Delete this message${thread ? ' and its replies' : ''}">${armed ? (thread ? 'Delete with replies?' : 'Delete?') : 'Delete'}</button>`;
}
async function deleteMessage(id) {
  try {
    const r = await api('DELETE', '/api/messages/' + id);
    r.ids.forEach((x) => D.msgs.delete(x));
    if (ui.drawer && ui.drawer.kind === 'thread' && r.ids.includes(ui.drawer.id)) ui.drawer = null;
  } catch (e) { toast(e.message); }
  render();
}
async function deleteCard(id) {
  try {
    await api('DELETE', '/api/cards/' + encodeURIComponent(id));
    delete D.cards[id]; ui.drawer = null; toast(id + ' deleted');
  } catch (e) { toast(e.message); }
  render();
}
function msgHTML(m, withThread) {
  if (m.author === 'system') return `<div class="sys" data-k="m${m.id}"><span>${fmt(m.text)}</span><span class="time" title="${esc(fmtStamp(m.ts))}">${esc(withThread ? fmtClock(m.ts) : fmtTime(m.ts))}</span>${delMsgBtn(m)}</div>`;
  const a = person(m.author);
  let sum = '';
  if (withThread) {
    const reps = repliesOf(m.id), busy = busyIn('t:' + m.id).filter((r) => r.status === 'running').map((r) => D.agents[r.agentId].name);
    if (reps.length || busy.length) {
      const who = uniq(reps.map((r) => r.author)).filter((x) => x !== 'system').slice(-3);
      sum = `<button class="thread-sum" data-thread="${m.id}"><span class="mini-stack">${who.map((id) => avatar(person(id), 'sm')).join('')}</span><span>${reps.length} ${reps.length === 1 ? 'reply' : 'replies'}</span>${busy.length ? `<span class="agent-busy">${esc(uniq(busy).join(', '))} working…</span>` : (reps.length ? `<span class="muted">Last reply ${esc(fmtTime(reps[reps.length - 1].ts))}</span>` : '')}</button>`;
    }
  }
  return `<article class="msg ${a.kind}${m.pending ? ' pending' : ''}" data-k="m${SENT.get(m.id) || m.id}">${avatar(a, '', true)}<div class="msg-body"><div class="msg-head"><button class="who" data-member="${esc(a.id)}">${esc(a.full)}${a.id === ME ? ' (you)' : ''}</button>${a.kind === 'agent' ? `<span class="chip-agent${a.isLead || a.isRemote ? '' : ' visually-hidden'}">${a.isLead ? 'Lead agent' : a.isRemote ? 'Remote agent' : 'Agent'}</span>` : ''}<span class="time" title="${esc(fmtStamp(m.ts))}">${esc(withThread ? fmtClock(m.ts) : fmtTime(m.ts))}</span></div>${msgBody(m, withThread)}${sum}</div><div class="msg-acts">${withThread ? `<button class="msg-act" data-thread="${m.id}">Reply</button>` : ''}${delMsgBtn(m)}</div></article>`;
}
const ckey = (tgt) => (tgt.parent ? 't:' + tgt.parent : tgt.scope);
const cid = (key) => 'cmp-' + key.replace(/[^a-z0-9]/gi, '_');
function composerHTML(tgt, ph) {
  if (!canDo('workspace.write')) return '<div class="notice">You have view-only access to this workspace.</div>';
  const key = ckey(tgt);
  return `<form class="composer" data-scope="${esc(tgt.scope)}" data-parent="${tgt.parent || ''}"><textarea id="${cid(key)}" class="cmp-input" data-key="${esc(key)}" rows="1" aria-label="${esc(ph)}" placeholder="${esc(ph)}">${esc(ui.drafts[key] || '')}</textarea><div class="cmp-row"><span class="cmp-hint">Type <kbd>@</kbd> to mention an agent.</span><button class="btn primary sm" type="submit">Send</button></div></form>`;
}

/* ---------- sign-in ---------- */
function renderAuth() {
  if (auth.view === 'reset') {
    $('#auth').innerHTML = `<form class="auth-card" id="auth-form" novalidate>
      <div class="brand"><div class="ws-mark" aria-hidden="true"></div><span>Crewline</span></div>
      <h1>Set a new password</h1><p>Choose a password to sign in to your workspace.</p>
      ${auth.err ? `<div class="err" role="alert">${esc(auth.err)}</div>` : ''}
      <label>New password<input id="au-password" data-auth="password" type="password" value="${esc(auth.vals.password || '')}" autocomplete="new-password" required><span class="hint">At least 8 characters.</span></label>
      <button class="btn primary" type="submit"${auth.busy ? ' disabled' : ''}>${auth.busy ? 'One moment…' : 'Save and sign in'}</button>
      <span class="hint"><button type="button" class="link" data-auth-view="login">Back to sign in</button></span>
    </form>`;
    return;
  }
  const reg = auth.view === 'register';
  const v = (k) => esc(auth.vals[k] || '');
  const title = reg ? 'Set up Crewline' : 'Sign in';
  const lead = reg ? 'Create your account. Crewline is yours alone: this is the only account, and you own the workspace.' : 'Welcome back to your workspace.';
  $('#auth').innerHTML = `<form class="auth-card" id="auth-form" novalidate>
    <div class="brand"><div class="ws-mark" aria-hidden="true"></div><span>Crewline</span></div>
    <h1>${title}</h1><p>${lead}</p>
    ${auth.err ? `<div class="err" role="alert">${esc(auth.err)}</div>` : ''}
    ${reg ? `<label>Your name<input id="au-name" data-auth="name" value="${v('name')}" autocomplete="name" maxlength="60" required></label>` : ''}
    <label>Email<input id="au-email" data-auth="email" type="email" value="${v('email')}" autocomplete="email" required></label>
    <label>Password<input id="au-password" data-auth="password" type="password" value="${v('password')}" autocomplete="${reg ? 'new-password' : 'current-password'}" required>${reg ? '<span class="hint">At least 8 characters.</span>' : ''}</label>
    <button class="btn primary" type="submit"${auth.busy ? ' disabled' : ''}>${auth.busy ? 'One moment…' : reg ? 'Create workspace' : 'Sign in'}</button>
    ${reg ? '' : '<span class="hint">Forgot your password? Run <code>node server/signin-link.ts</code> on the server for a sign-in link.</span>'}
  </form>`;
}
async function submitAuth() {
  if (auth.busy) return;
  const reg = auth.view === 'register';
  auth.busy = true; auth.err = ''; render();
  try {
    if (auth.view === 'reset') await api('POST', '/api/auth/reset', { token: auth.reset, password: auth.vals.password || '' });
    else await api('POST', reg ? '/api/auth/register' : '/api/auth/login', auth.vals);
    auth.vals = {};
    // A sign-in code leaves the address; a link to a card someone was sent stays, and opens now.
    if (location.search || location.hash) history.replaceState(null, '', location.pathname + (readRoute(location.hash) ? location.hash : ''));
    await enter();
  } catch (e) {
    auth.err = e.message;
  } finally {
    auth.busy = false; render();
  }
}

/* ---------- rail ---------- */
const isConnected = (a) => a.isRemote && a.hasToken && a.lastSeen && Date.now() - a.lastSeen < 3 * 60_000;
function agentLine(a) {
  if (a.paused) return ['paused', 'Paused'];
  const r = activeRun(a.id);
  if (r) return ['working', r.cardId ? 'Working · ' + r.cardId : 'Replying'];
  const q = queuedRuns(a.id);
  if (a.isRemote) {
    if (!a.hasToken) return ['paused', 'Remote · not invited yet'];
    if (!a.lastSeen) return ['waiting', 'Remote · invite not used yet'];
    if (!isConnected(a)) return ['paused', `Remote · last seen ${fmtTime(a.lastSeen)}`];
    return q.length ? ['waiting', `Remote · ${q.length} task${q.length === 1 ? '' : 's'} waiting`] : ['idle', 'Remote · connected'];
  }
  if (q.length) return ['waiting', `Queued${q[0].cardId ? ' · ' + q[0].cardId : ''}`];
  return ['idle', 'Free'];
}
function renderSide() {
  const ags = agentList(), waiting = asksCount();
  const running = [...D.runs.values()].filter((r) => r.status === 'running').length;
  let h = `<div class="ws"><div class="ws-mark" aria-hidden="true"></div><div class="ws-name">Crewline</div>${bellHTML()}</div>
    <div class="side-top"><button class="side-search" data-act="search">${I.search}<span>Search</span><kbd>${MODK} K</kbd></button>${canDo('workspace.write') && projectList().length ? `<button class="new-btn" data-act="new-card" aria-label="New card" title="New card (N)">${I.plus}</button>` : ''}</div><div class="side-scroll" data-scroll="side">`;
  h += sideTopHTML();
  const page = (kind, ico, label, extra, key) => `<button class="nav${view.kind === kind ? ' active' : ''}" data-nav="${kind}"${view.kind === kind ? ' aria-current="page"' : ''}><span class="nav-ico">${ico}</span><span class="nav-label">${label}</span><kbd class="nav-kbd">${key}</kbd>${extra}</button>`;
  if (canDecide()) h += page('inbox', I.inbox, 'Waiting for you', waiting ? `<span class="badge">${waiting}</span>` : '', 'W');
  h += page('agents', I.term, 'Agents', running ? `<span class="nav-live" title="${running} running">${running}</span>` : '', 'A');
  if (canDo('settings.manage')) h += page('usage', I.chart, 'Analytics', '', 'U');
  if (D.agentMode !== 'claude' && !guideOn()) h += `<div class="mode-note">Agents are simulated. ${canDo('settings.manage') ? 'Settings shows how to run them for real.' : ''}</div>`;
  h += `<div class="nav-h"><span>Projects</span>${canDo('workspace.write') ? `<button class="nav-add" data-nav="new-project" aria-label="New project" title="New project">${I.plus}</button>` : ''}</div>`;
  const pl = projectList();
  if (!pl.length) h += `<div class="nav-empty">No projects yet</div>`;
  pl.forEach((p) => {
    const n = Object.values(D.cards).filter((c) => c.p === p.id && c.needsHuman && c.col !== 'done').length;
    h += `<button class="nav${view.kind === 'project' && view.id === p.id ? ' active' : ''}" data-nav="project:${esc(p.id)}"><span class="nav-label">${esc(p.name)}</span><span class="nav-key">${esc(p.key)}</span>${pingHTML('p:' + p.id)}${n ? `<span class="badge" title="${n} waiting for your approval">${n}</span>` : ''}</button>`;
  });
  h += `<div class="nav-h"><span>Channels</span>${canDo('workspace.write') ? `<button class="nav-add" data-nav="new-channel" aria-label="New channel" title="New channel">${I.plus}</button>` : ''}</div>`;
  channelList().forEach((c) => { h += `<button class="nav${view.kind === 'channel' && view.id === c.id ? ' active' : ''}" data-nav="channel:${esc(c.id)}"><span class="hash">${I.hash}</span><span class="nav-label">${esc(c.name)}</span>${pingHTML('c:' + c.id)}</button>`; });
  h += `<div class="nav-h"><span>Team</span>${canDo('agents.manage') ? `<button class="nav-add" data-act="new-agent" aria-label="New agent" title="New agent">${I.plus}</button>` : ''}</div>`;
  // Each agent sits under the agent it reports to, as deep as the chain goes. The lead comes first.
  const agentRow = (a, depth) => { const [k, l] = agentLine(a); return `<button class="nav${depth ? ' report' : ''}"${depth ? ` style="--depth:${Math.min(depth, 4)}"` : ''} data-member="${esc(a.id)}" title="${esc(a.name)}: ${esc(l)}">${avatar(a, 'sm')}<span class="nav-label">${esc(a.name)}</span>${k === 'idle' ? '' : `<span class="nav-sub s-${k}">${esc(l.replace(/^(Working|Queued|Remote) · /, ''))}</span>`}</button>`; };
  const ids = new Set(ags.map((a) => a.id));
  const under = (id) => ags.filter((a) => a.reportsTo === id && a.id !== id);
  const shown = new Set();
  const branch = (a, depth) => { if (shown.has(a.id)) return; shown.add(a.id); h += agentRow(a, depth); under(a.id).forEach((c) => branch(c, depth + 1)); };
  ags.filter((a) => !a.reportsTo || !ids.has(a.reportsTo)).sort((a, b) => (b.isLead ? 1 : 0) - (a.isLead ? 1 : 0)).forEach((a) => branch(a, 0));
  ags.forEach((a) => branch(a, 0)); // anything left by a loop in who reports to whom
  const me = person(ME);
  const item = (attrs, ico, label, extra) => `<button class="me-item" role="menuitem" ${attrs}>${ico}<span>${label}</span>${extra || ''}</button>`;
  const menu = !ui.meMenu ? '' : `<div class="me-menu" role="menu" aria-label="Account and settings">${canDo('settings.manage') ? item('data-nav="settings"', I.gear, 'Settings') + item('data-nav="skills"', I.skill, 'Skills') : ''}${canDo('settings.manage') ? item('data-nav="activity"', I.clock, 'Activity') : ''}${canDo('ops.manage') ? item('data-nav="ops"', I.machine, 'Machines', pendingRequests().length ? `<span class="ping">${pendingRequests().length}</span>` : '') : ''}${item('data-act="theme"', theme === 'dark' ? I.sun : I.moon, theme === 'dark' ? 'Light theme' : 'Dark theme')}<div class="me-sep"></div>${item('data-act="logout"', I.out, 'Sign out')}</div>`;
  h += `</div><div class="side-foot">${connected ? '' : '<div class="sync" role="status">Reconnecting…</div>'}${menu}<button class="me-row" data-act="me-menu" aria-haspopup="menu" aria-expanded="${ui.meMenu}" title="Account and settings">${avatar(me, 'sm')}<span class="me-name">${esc(me.full)}</span>${I.updown}</button></div>`;
  setHTML('side', h);
}

/* ---------- getting started ---------- */
const GUIDE_OFF = 'crewline.guide.off';
const guideHidden = () => { try { return !!localStorage.getItem(GUIDE_OFF); } catch { return false; } };
const setGuideHidden = (on) => { try { if (on) localStorage.setItem(GUIDE_OFF, '1'); else localStorage.removeItem(GUIDE_OFF); } catch { /* private mode: it just shows again */ } };
/** The first five things to do in a new workspace. Each is done when the workspace shows it, not when it was clicked. */
function guideSteps() {
  const pl = projectList(), cards = Object.values(D.cards), lead = leadAgent();
  return [
    { id: 'claude', done: D.agentMode === 'claude', title: 'Connect Claude', text: 'Until the server has your Claude Code token, agents follow a script and do no real work. Settings shows how to add it.', go: 'Open Settings' },
    { id: 'project', done: pl.length > 0, title: 'Create a project', text: 'A project is one piece of work: a discussion, a board, and usually one repository.', go: 'New project' },
    { id: 'repo', done: pl.some((p) => p.repoUrl), title: 'Link a repository', text: 'So agents can write code. Each card gets its own branch, and nothing merges without approval.', go: 'Open project settings', needs: true },
    { id: 'ask', done: cards.length > 0, title: 'Ask for something', text: `Write what you want in a project's discussion. ${lead ? lead.name : 'The lead agent'} turns it into cards and hands them to the team.`, go: 'Open the discussion', needs: true },
    { id: 'approve', done: cards.some((c) => c.col === 'done'), title: 'Approve finished work', text: 'Finished cards wait in Review. Open one to read what changed, then approve it or ask for changes.', go: 'Open the board', needs: true },
  ];
}
const guideOn = () => canDo('settings.manage') && !guideHidden() && guideSteps().some((s) => !s.done);
const MODK = /Mac|iPhone|iPad/.test(navigator.platform || '') ? '⌘' : 'Ctrl';
function sideTopHTML() {
  let h = '';
  if (guideOn()) {
    const gs = guideSteps(), n = gs.filter((s) => s.done).length;
    h += `<button class="guide-nav" data-act="guide"><span class="guide-t">Getting started<span>${n} of ${gs.length}</span></span><span class="guide-bar" aria-hidden="true"><i style="width:${Math.round(n / gs.length * 100)}%"></i></span></button>`;
  }
  return h;
}
function drawerGuide() {
  const gs = guideSteps(), n = gs.filter((s) => s.done).length, next = gs.find((s) => !s.done), none = !projectList().length;
  return `<header class="drawer-head"><div><div class="eyebrow">${n} of ${gs.length} done</div><h2>Getting started</h2></div>${closeBtn}</header>
    <div class="drawer-scroll"><ol class="guide">${gs.map((s, i) => `<li class="guide-step${s.done ? ' done' : s === next ? ' next' : ''}"><span class="guide-n" aria-hidden="true">${s.done ? I.check : i + 1}</span><div><strong>${esc(s.title)}${s.done ? '<span class="sr"> (done)</span>' : ''}</strong><p>${esc(s.text)}</p>${s.done ? '' : `<button class="btn sm${s === next ? ' primary' : ''}" data-guide="${s.id}"${s.needs && none ? ' disabled title="Create a project first"' : ''}>${s.go}</button>`}</div></li>`).join('')}</ol>
    <p class="guide-foot">${next ? '' : 'All done. '}Press <kbd>${MODK}</kbd> <kbd>K</kbd> anywhere to search, or to jump to a project, card or agent. <button type="button" data-act="guide-hide">Hide this guide</button></p></div>`;
}
function guideGo(id) {
  const pl = projectList(), p = view.kind === 'project' && D.projects[view.id] ? D.projects[view.id] : pl[0];
  if (id === 'claude') view = { kind: 'settings' };
  else if (id === 'project') view = { kind: 'new-project' };
  else if (!p) return;
  else if (id === 'repo') { view = { kind: 'project', id: p.id, tab: 'discussion' }; saveView(); openForm('project-settings', p.id); return; }
  else view = { kind: 'project', id: p.id, tab: id === 'approve' ? 'board' : 'discussion' };
  ui.drawer = null; ui.sideOpen = false; ui.adding = false; saveView(); render();
  if (id === 'ask') { const ta = $('#main .cmp-input'); if (ta) ta.focus(); }
}
/** Requests to start from, shown in a discussion with nothing in it yet. */
const TRY = ['Add a health check endpoint, with a test', 'Read the README and list what is out of date', 'Find the slowest page and suggest how to speed it up'];
const triesHTML = () => (canDo('workspace.write') ? `<div class="tries"><span class="tries-label">Try</span>${TRY.map((t) => `<button class="try" type="button" data-try="${esc(t)}">${esc(t)}</button>`).join('')}</div>` : '');

/* ---------- search and jump ---------- */
const pal = { open: false, q: '', idx: 0, items: [] };
function palItems() {
  const out = [];
  const add = (group, label, sub, run, keys) => out.push({ group, label, sub: sub || '', run, keys: keys || '' });
  const go = (v) => () => { view = v; ui.drawer = null; ui.adding = false; saveView(); render(); };
  const drawer = (d) => () => { ui.drawer = d; render(); };
  projectList().forEach((p) => {
    add('Projects', p.name, p.key + ' · discussion', go({ kind: 'project', id: p.id, tab: 'discussion' }));
    add('Projects', p.name + ' board', p.key + ' · board', go({ kind: 'project', id: p.id, tab: 'board' }));
  });
  channelList().forEach((c) => add('Channels', '#' + c.name, c.desc || '', go({ kind: 'channel', id: c.id })));
  if (canDecide()) add('Pages', 'Waiting for you', 'Work, commands and checks to decide on', go({ kind: 'inbox' }), 'W');
  add('Pages', 'Agents', 'What every agent is doing now', go({ kind: 'agents' }), 'A');
  if (canDo('settings.manage')) {
    add('Pages', 'Analytics', 'Usage by model, agent and project, and how work flows', () => { go({ kind: 'usage' })(); loadUsage(true); }, 'U');
    add('Pages', 'Settings', 'How agents run and what needs approval', go({ kind: 'settings' }));
    add('Pages', 'Activity', 'What changed in the workspace, and who did it', go({ kind: 'activity' }));
    add('Pages', 'Skills', 'Skills agents can use', go({ kind: 'skills' }));
  }
  if (canDo('ops.manage')) add('Pages', 'Machines', 'Servers Dev-Ops can reach, and its requests', go({ kind: 'ops' }));
  if (canDo('workspace.write') && projectList().length) add('Actions', 'New card', 'On the current project\'s board', newCard, 'N');
  if (canDo('workspace.write')) add('Actions', 'New project', '', go({ kind: 'new-project' }));
  if (canDo('agents.manage')) add('Actions', 'New agent', '', () => openForm('agent-form', null));
  if (canDo('agents.manage') && projectList().length) add('Actions', 'Invite a remote agent', 'One that runs on another machine', openRemoteForm);
  add('Actions', theme === 'dark' ? 'Light theme' : 'Dark theme', '', flipTheme);
  add('Actions', 'Notifications', 'Mentions and work waiting for you', drawer({ kind: 'notifications' }));
  if (canDo('settings.manage')) add('Actions', 'Getting started', 'The first steps in a new workspace', () => { setGuideHidden(false); ui.drawer = { kind: 'guide' }; render(); });
  agentList().forEach((a) => add('Agents', a.name, a.role, drawer({ kind: 'member', id: a.id })));
  Object.values(D.cards).filter((c) => !c.archived).forEach((c) => add('Cards', c.id + ' ' + c.title, (D.projects[c.p] || {}).name || '', drawer({ kind: 'card', id: c.id })));
  return out;
}
function drawPal() {
  const el = $('#pal'); if (!el) return;
  el.hidden = !pal.open;
  if (!pal.open) { el.innerHTML = ''; return; }
  const words = pal.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const all = palItems();
  const hit = (it) => { const s = (it.label + ' ' + it.sub + ' ' + it.group).toLowerCase(); return words.every((w) => s.includes(w)); };
  // With nothing typed: where you can go and what you can do. Cards and agents show once you search.
  pal.items = (words.length ? all.filter(hit) : all.filter((it) => it.group !== 'Cards' && it.group !== 'Agents')).slice(0, 14);
  pal.idx = Math.max(0, Math.min(pal.idx, pal.items.length - 1));
  let last = '';
  const rows = pal.items.map((it, i) => {
    const head = it.group !== last ? `<div class="pal-g">${it.group}</div>` : ''; last = it.group;
    return `${head}<button class="pal-item${i === pal.idx ? ' on' : ''}" type="button" data-pal="${i}" role="option" aria-selected="${i === pal.idx}"><span class="pal-l">${esc(it.label)}</span><span class="pal-s">${esc(it.sub)}</span>${it.keys ? `<kbd>${it.keys}</kbd>` : ''}</button>`;
  }).join('');
  if (!el.firstChild) {
    el.innerHTML = `<div class="pal-box" role="dialog" aria-label="Search and jump"><input id="pal-q" class="pal-q" placeholder="Search projects, cards, agents and actions…" autocomplete="off" spellcheck="false" aria-label="Search and jump" aria-controls="pal-out"><div id="pal-out" class="pal-list" role="listbox"></div><div class="pal-foot"><span><kbd>↑</kbd> <kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span><span><kbd>Esc</kbd> close</span></div></div>`;
    const input = $('#pal-q'); input.value = pal.q; input.focus();
  }
  $('#pal-out').innerHTML = rows || '<div class="pal-none">Nothing matches. Try a card id, a project or an agent\'s name.</div>';
  const on = el.querySelector('.pal-item.on'); if (on) on.scrollIntoView({ block: 'nearest' });
}
function openPal() { pal.open = true; pal.q = ''; pal.idx = 0; pal.from = document.activeElement; drawPal(); }
function closePal() { pal.open = false; drawPal(); if (pal.from && pal.from.focus && document.contains(pal.from)) pal.from.focus(); pal.from = null; }
function runPal(i) { const it = pal.items[i]; if (!it) return; pal.from = null; closePal(); ui.sideOpen = false; it.run(); }
document.addEventListener('keydown', (e) => {
  if (mode !== 'live') return;
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') { e.preventDefault(); e.stopPropagation(); if (pal.open) closePal(); else openPal(); return; }
  if (!pal.open) return;
  const n = pal.items.length;
  if (e.key === 'Escape') closePal();
  else if (e.key === 'ArrowDown' && n) { pal.idx = (pal.idx + 1) % n; drawPal(); }
  else if (e.key === 'ArrowUp' && n) { pal.idx = (pal.idx - 1 + n) % n; drawPal(); }
  else if (e.key === 'Enter') runPal(pal.idx);
  else if (e.key === 'Tab') { /* focus stays in the box */ }
  else return;
  e.preventDefault(); e.stopPropagation();
}, true);
document.addEventListener('input', (e) => { if (e.target.id === 'pal-q') { pal.q = e.target.value; pal.idx = 0; drawPal(); } });
document.addEventListener('click', (e) => {
  if (!pal.open) return;
  const item = e.target.closest && e.target.closest('[data-pal]');
  if (item) { e.stopPropagation(); runPal(Number(item.dataset.pal)); }
  else if (e.target.id === 'pal') { e.stopPropagation(); closePal(); }
}, true);

/* ---------- what waits for a decision, from every project ---------- */
const canDecide = () => canDo('work.approve') || canDo('settings.manage') || projectList().some((p) => canApprove(p.id));
function asks() {
  return {
    cards: byCreated(D.cards).filter((c) => c.needsHuman && c.col === 'review' && !c.archived && canApprove(c.p)),
    commands: canDo('ops.manage') ? pendingRequests() : [],
    checks: canDo('settings.manage') ? (D.checks || []).filter((c) => c.status === 'proposed' && D.projects[c.projectId]) : [],
    shells: canDo('agents.manage') ? agentList().filter((a) => a.shellAccess === 'requested') : [],
  };
}
const asksCount = () => { const w = asks(); return w.cards.length + w.commands.length + w.checks.length + w.shells.length; };
function inboxHTML() {
  const w = asks(), n = asksCount(), name = (id) => (D.agents[id] || {}).name || 'An agent';
  const group = (title, list, row) => (list.length ? `<section><h2>${title}<span>${list.length}</span></h2>${list.map(row).join('')}</section>` : '');
  const card = (c) => `<div class="ask" data-k="ask-${esc(c.id)}"><div><button class="link-t" data-open-card="${esc(c.id)}">${esc(c.title)}</button><div class="ask-m">${esc(c.id)} in ${esc((D.projects[c.p] || {}).name || '')}${c.who ? ', by ' + esc(nameOf(c.who)) : ''}, ${esc(fmtAgo(c.updated || c.created))}</div>${c.flagReason ? `<div class="ask-w">${fmt(gist(c.flagReason, 260))}</div>` : ''}</div><div class="ask-a"><button class="btn" data-open-card="${esc(c.id)}">Open</button><button class="btn ok" data-approve="${esc(c.id)}">Approve${c.branch ? ' and merge' : ''}</button></div></div>`;
  const check = (c) => `<div class="ask" data-k="ask-check-${c.id}"><div><button class="link-t" data-checks-of="${esc(c.projectId)}">${esc(c.name)}</button><div class="ask-m">${esc(D.projects[c.projectId].name)}, proposed by ${esc(name(c.proposedBy))}, up to ${c.timeoutMinutes} min</div>${c.reason || c.description ? `<div class="ask-w">${esc(gist(c.reason || c.description, 260))}</div>` : ''}<code class="check-cmd">${esc(c.command)}</code></div><div class="ask-a"><button class="btn" data-check-decline="${c.id}">Decline</button><button class="btn ok" data-check-approve="${c.id}">Approve</button></div></div>`;
  const shell = (a) => `<div class="ask" data-k="ask-shell-${esc(a.id)}"><div><button class="link-t" data-member="${esc(a.id)}">Full shell access for ${esc(a.name)}</button>${a.shellRequest ? `<div class="ask-w">${esc(a.shellRequest)}</div>` : ''}<div class="ask-m">It could then run any command in its own sandbox. It still can't push, or reach other agents' work.</div></div><div class="ask-a"><button class="btn" data-act="shell-deny" data-agent="${esc(a.id)}">Deny</button><button class="btn ok" data-act="shell-grant" data-agent="${esc(a.id)}">Approve</button></div></div>`;
  return headHTML('<h1>Waiting for you</h1>', 'Work, commands and checks that go no further until someone decides.')
    + `<div class="main-body admin" data-scroll="inbox"><div class="inbox">${n ? group('Finished work', w.cards, card) + group('Commands to run on a machine', w.commands, (r) => `<div class="ask" data-k="ask-cmd-${r.id}">${requestCardHTML(r)}</div>`) + group('Checks agents want to use', w.checks, check) + group('Access', w.shells, shell) : '<div class="center-state"><h2>Nothing is waiting for you</h2><p>Finished work that needs your approval shows up here, along with commands, checks and access that agents ask for.</p></div>'}</div></div>`;
}

/* ---------- main ---------- */
/** The pages behind the account menu share one row of tabs. */
function setTabs() {
  const t = [['settings', 'General', 'settings.manage'], ['skills', 'Skills', 'settings.manage'], ['activity', 'Activity', 'settings.manage'], ['ops', 'Machines', 'ops.manage']].filter(([, , perm]) => canDo(perm));
  return { tabs: `<div class="tabs" role="tablist" aria-label="Settings">${t.map(([k, l]) => `<button role="tab" class="tab" aria-selected="${view.kind === k}" data-nav="${k}">${l}</button>`).join('')}</div>` };
}
function headHTML(title, desc, extra) {
  return `<header class="main-head"${extra && extra.tabs ? '' : ' style="padding-bottom:14px"'}><div class="head-row"><button class="icon-btn menu-btn" data-act="menu" aria-label="Open navigation">${I.menu}</button><div class="head-text"><div class="head-title">${title}</div>${desc ? `<p class="head-desc">${desc}</p>` : ''}</div>${extra && extra.stack ? extra.stack : ''}${extra && extra.tools ? extra.tools : ''}</div>${extra && extra.tabs ? extra.tabs : ''}</header>`;
}
const stackHTML = (ids) => `<div class="stack">${ids.slice(0, 5).map((id) => avatar(person(id), 'sm', true)).join('')}${ids.length > 5 ? `<span>+${ids.length - 5}</span>` : ''}</div>`;
/** How many threads a discussion shows to start with, and how many more each "Show earlier" adds. */
const FEED_PAGE = 30;
function feedHTML(scope, emptyText) {
  const all = rootsOf(scope), show = ui.feedShow[scope] || FEED_PAGE;
  const tops = all.length > show ? all.slice(-show) : all, hidden = all.length - tops.length, deeper = D.more.has(scope);
  const more = hidden || deeper ? `<div class="feed-more"><button class="btn sm" data-act="feed-more" data-scope="${esc(scope)}"${ui.feedLoading === scope ? ' disabled' : ''}>${ui.feedLoading === scope ? 'Loading…' : 'Show earlier threads'}</button>${hidden && !deeper ? `<span class="muted">${hidden} more</span>` : ''}</div>` : '';
  return `<div class="feed" data-scroll="feed:${esc(scope)}" data-stick><div class="feed-inner">${more}${tops.length ? tops.map((m, i) => (i && dayOf(tops[i - 1].ts) === dayOf(m.ts) ? '' : `<div class="day" data-k="day-${esc(dayOf(m.ts))}">${esc(fmtDay(m.ts))}</div>`) + msgHTML(m, true)).join('') : `<div class="feed-empty">${emptyText}</div>`}${typingHTML(scope)}</div></div>`;
}
function cardHTML(c) {
  const a = c.who ? person(c.who) : null;
  const tc = cardMsgs(c.id).length;
  const run = (IX.runsByCard.get(c.id) || []).filter((r) => r.status === 'running' || r.status === 'queued').pop();
  const ph = cardPhase(c), quiet = quietFor(run);
  const live = ph ? `<span class="phase p-${ph[1]}"${ph[2] && D.agents[ph[2].agentId] ? ` title="${esc(D.agents[ph[2].agentId].name)} is on it"` : ''}>${esc(ph[0])}</span>` : '';
  let foot = '';
  const cmds = pendingForCard(c.id);
  if (cmds.length) foot = `<div class="approve-row"><span class="pill warn">${cmds.length === 1 ? 'Command to approve' : cmds.length + ' commands to approve'}</span><button class="btn sm" data-act="review-ssh" data-card="${esc(c.id)}">Review</button></div>`;
  else if (c.col === 'review' && c.needsHuman && canApprove(c.p)) foot = `<div class="approve-row">${canApprove(c.p) ? `<button class="btn sm" data-approve="${esc(c.id)}">Approve</button>` : ''}</div>`;
  return `<article class="card${(c.needsHuman && c.col !== 'done') || cmds.length ? ' needs' : ''}" draggable="${canDo('workspace.write')}" data-card="${esc(c.id)}" tabindex="0" aria-label="${esc(c.id)}: ${esc(c.title)}">
    <div class="card-top"><span class="card-id">${esc(c.id)}</span>${live}</div>
    <div class="card-title">${esc(c.title)}</div>
    ${c.tags && c.tags.length ? `<div class="tags">${c.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div>` : ''}
    ${progressHTML(c)}
    ${quiet ? `<div><span class="pill warn" title="No new step from the agent for ${fmtDuration(quiet)}. It may be on a long command, or stuck.">Quiet for ${fmtDuration(quiet)}</span></div>` : ''}
    <div class="card-foot">${a ? avatar(a, 'sm') + `<span class="card-who">${esc(a.kind === 'agent' ? a.name : a.full)}</span>` : '<span class="unassigned">Unassigned</span>'}<span class="card-meta"><span class="card-ago" title="Last changed ${esc(fmtStamp(c.updated || c.created))}">${I.clock}${esc(fmtAgo(c.updated || c.created))}</span><span class="card-thread" title="${tc} messages">${I.chat}${tc}</span></span></div>
    ${foot}
    ${(c.col === 'done' || c.col === 'verify') && c.approvedBy ? `<div class="approved">Approved by ${esc(nameOf(c.approvedBy))}${c.col === 'verify' && c.builtBy ? ` · built by ${esc(nameOf(c.builtBy))}` : ''}</div>` : ''}
  </article>`;
}
function archiveHTML(pid) {
  const q = String(ui.drafts['arch-q:' + pid] || '').trim().toLowerCase();
  const all = Object.values(D.cards).filter((c) => c.p === pid && c.archived).sort((a, b) => b.archived - a.archived);
  const cards = q ? all.filter((c) => (c.id + ' ' + c.title + ' ' + (c.who ? nameOf(c.who) : '')).toLowerCase().includes(q)) : all;
  const days = D.settings.archiveDoneAfterDays;
  return `<div class="admin" data-scroll="archive:${esc(pid)}"><div class="admin-inner">
    <p class="desc" style="margin-top:0">Finished cards that have been moved off the board. ${days > 0 ? `Done cards move here on their own after ${days} ${days === 1 ? 'day' : 'days'}.` : 'Done cards only move here when someone archives them.'} Their threads, runs and changes are kept.</p>
    <input class="arch-search" id="arch-q" data-draft="arch-q:${esc(pid)}" data-rerender value="${esc(ui.drafts['arch-q:' + pid] || '')}" placeholder="Search ${all.length} archived ${all.length === 1 ? 'card' : 'cards'}" aria-label="Search archived cards" autocomplete="off">
    ${cards.length ? `<div class="table-wrap"><table class="admin-table"><thead><tr><th>Card</th><th>Done by</th><th>Archived</th><th></th></tr></thead><tbody>${cards.map((c) => `<tr class="arch-row" data-card="${esc(c.id)}" tabindex="0"><td><span class="mono t-sub">${esc(c.id)}</span> ${esc(c.title)}</td><td class="t-sub">${c.who ? esc(nameOf(c.who)) : 'Unassigned'}</td><td class="t-sub t-when">${esc(fmtTime(c.archived))}</td><td class="t-actions">${canDo('workspace.write') ? `<button class="btn sm" data-act="unarchive" data-id="${esc(c.id)}">Restore</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">No archived cards match that search.</p>'}
  </div></div>`;
}
async function setArchived(id, archived) {
  try {
    const r = await api('PATCH', '/api/cards/' + encodeURIComponent(id), { archived });
    D.cards[id] = r.card; toast(archived ? id + ' moved to the archive' : id + ' is back on the board');
    if (!archived) ensureCardMsgs(id);
  } catch (e) { toast(e.message); }
  render();
}
async function archiveDone() {
  if (view.kind !== 'project') return;
  try {
    const r = await api('POST', '/api/projects/' + encodeURIComponent(view.id) + '/archive-done');
    toast(r.archived ? `${r.archived} ${r.archived === 1 ? 'card' : 'cards'} moved to the archive` : 'Nothing to archive');
  } catch (e) { toast(e.message); }
}
const COL_NOTE = { review: 'The Project Manager reviews agents\' work. Important changes wait for you.', verify: 'Merged work that Dev-Ops is checking on staging.' };
const COL_EMPTY = { backlog: 'Nothing waiting', doing: 'Nothing running', review: 'Nothing to review', verify: 'Nothing being checked', done: 'Nothing finished yet' };
function boardHTML(pid) {
  const all = byCreated(D.cards).filter((c) => c.p === pid && !c.archived);
  const proj = D.projects[pid] || {};
  const cols = COLS.filter((col) => col.id !== 'verify' || proj.verify || all.some((c) => c.col === 'verify'));
  return `<div class="board" style="--cols:${cols.length}" data-scroll="board:${esc(pid)}">${cols.map((col) => {
    const cards = all.filter((c) => c.col === col.id);
    let extra = '';
    if (col.id === 'backlog' && canDo('workspace.write')) extra = ui.adding ? `<form class="add-form" data-p="${esc(pid)}"><input id="add-card-input" data-draft="add:${esc(pid)}" value="${esc(ui.drafts['add:' + pid] || '')}" placeholder="Card title, then Enter" autocomplete="off" maxlength="120" aria-label="New card title"></form>` : `<button class="add-card" data-act="add-card">${I.plus}Add card</button>`;
    return `<section class="col" data-col="${col.id}"><header class="col-head"${COL_NOTE[col.id] ? ` title="${COL_NOTE[col.id]}"` : ''}><span class="col-dot" aria-hidden="true"></span><h3>${col.name}</h3><span class="col-count">${cards.length}</span><span class="col-tools">${col.id === 'done' && cards.length && canDo('workspace.write') ? `<button class="link" data-act="archive-done" title="Move these cards to the Archive tab">Archive all</button>` : ''}</span></header>${cards.map(cardHTML).join('')}${cards.length ? '' : `<div class="col-empty">${COL_EMPTY[col.id]}${COL_NOTE[col.id] ? `<span>${COL_NOTE[col.id]}</span>` : ''}</div>`}${extra}</section>`;
  }).join('')}</div>`;
}
function setupProjectHTML(first) {
  const d = (k) => esc(ui.drafts[k] || '');
  return headHTML(`<h1>${first ? 'Set up your first project' : 'New project'}</h1>`, 'Each project gets its own discussion and board.') +
  `<div class="main-body"><form class="setup" id="np-form">
    ${first ? `<p class="intro">A project holds a discussion feed and a kanban board. You and your agent team work in both:</p><ul class="intro-list"><li>Post a request in the project and the <strong>Project Manager</strong> plans it, makes cards and assigns them to its agents.</li><li>Agents work on their own branch, then the PM reviews. Anything important waits for your approval.</li><li>Link a GitHub repository in the project's settings so agents can write code.</li></ul>` : ''}
    <label>Project name<input id="np-name" data-draft="np-name" value="${d('np-name')}" placeholder="Checkout redesign" maxlength="60" autocomplete="off" required></label>
    <label>Key<input id="np-key" data-draft="np-key" value="${d('np-key')}" placeholder="CHK" maxlength="5" autocomplete="off" required><span class="hint">2 to 5 letters. Card ids start with it, like CHK-12.</span></label>
    <label>Goal or description<textarea id="np-desc" data-draft="np-desc" rows="2" maxlength="240" placeholder="Cut checkout drop-off to under 25% by the end of Q1.">${d('np-desc')}</textarea></label>
    ${ui.formErr ? `<div class="err" role="alert">${esc(ui.formErr)}</div>` : ''}
    <div class="setup-row"><button class="btn primary" type="submit">Create project</button></div>
  </form></div>`;
}
function setupChannelHTML() {
  const d = (k) => esc(ui.drafts[k] || '');
  return headHTML('<h1>New channel</h1>', "Channels are for talk with your agents that isn't tied to one project.") +
  `<div class="main-body"><form class="setup" id="nc-form">
    <label>Channel name<input id="nc-name" data-draft="nc-name" value="${d('nc-name')}" placeholder="standup" maxlength="40" autocomplete="off" required><span class="hint">Lowercase letters, numbers and dashes.</span></label>
    <label>Description<input id="nc-desc" data-draft="nc-desc" value="${d('nc-desc')}" placeholder="Daily updates from the agents" maxlength="140" autocomplete="off"></label>
    ${canDo('agents.manage') ? `<div class="field-group"><div class="field-label">Agents in this channel</div><span class="hint">They answer when mentioned here and can talk to each other here. You can change this later.</span>${agentChecksHTML()}</div>` : ''}
    ${ui.formErr ? `<div class="err" role="alert">${esc(ui.formErr)}</div>` : ''}
    <div class="setup-row"><button class="btn primary" type="submit">Create channel</button></div>
  </form></div>`;
}
function resolveView() {
  const pl = projectList();
  if (view.kind === 'project' && !D.projects[view.id]) view = { kind: 'auto' };
  if (view.kind === 'channel' && !D.channels[view.id]) view = { kind: 'auto' };
  if (view.kind === 'activity' && !canDo('settings.manage')) view = { kind: 'auto' };
  if (view.kind === 'ops' && !canDo('ops.manage')) view = { kind: 'auto' };
  if ((view.kind === 'settings' || view.kind === 'skills' || view.kind === 'usage') && !canDo('settings.manage')) view = { kind: 'auto' };
  if (view.kind === 'inbox' && !canDecide()) view = { kind: 'auto' };
  if (view.kind === 'auto') view = pl.length ? { kind: 'project', id: pl[0].id, tab: 'discussion' } : { kind: 'new-project' };
  return pl;
}
function renderMain() {
  if (view.kind !== 'usage') hideTip();
  const pl = resolveView();
  let h = '';
  if (view.kind === 'activity') h = activityHTML();
  else if (view.kind === 'ops') h = opsHTML();
  else if (view.kind === 'settings') h = settingsHTML();
  else if (view.kind === 'skills') h = skillsHTML();
  else if (view.kind === 'inbox') h = inboxHTML();
  else if (view.kind === 'agents') h = agentsHTML();
  else if (view.kind === 'usage') { loadUsage(false); h = usageHTML(); }
  else if (view.kind === 'new-project') h = setupProjectHTML(!pl.length);
  else if (view.kind === 'new-channel') h = setupChannelHTML();
  else if (view.kind === 'project') {
    const p = D.projects[view.id], scope = 'p:' + p.id;
    const allCards = Object.values(D.cards).filter((c) => c.p === p.id);
    const cards = allCards.filter((c) => !c.archived), archivedN = allCards.length - cards.length;
    if (view.tab === 'archive' && !archivedN) view.tab = 'board';
    const tops = rootsOf(scope);
    const people = uniq([...tops.flatMap((m) => [m.author, ...repliesOf(m.id).map((r) => r.author)]), ...cards.map((c) => c.who)].filter((x) => x && x !== 'system'));
    const waiting = cards.filter((c) => c.needsHuman && c.col !== 'done').length;
    const repo = p.repoUrl ? p.repoUrl.replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '') : '';
    h = headHTML(`<h1>${esc(p.name)}</h1><span class="head-key">${esc(p.key)}</span>${repo ? `<span class="head-repo" title="${esc(p.repoUrl)}">${esc(repo)} · ${esc(p.defaultBranch)}</span>` : ''}`, esc(p.desc || ''), {
      stack: stackHTML(people),
      tools: canDo('settings.manage') ? `<button class="icon-btn" data-act="project-settings" aria-label="Project settings" title="Project settings">${I.gear}</button>` : '',
      tabs: `<div class="tabs" role="tablist"><button role="tab" class="tab" aria-selected="${view.tab !== 'board' && view.tab !== 'archive'}" data-tab="discussion">Discussion <span class="tab-n">${tops.length}${D.more.has(scope) ? '+' : ''}</span></button><button role="tab" class="tab" aria-selected="${view.tab === 'board'}" data-tab="board">Board <span class="tab-n">${cards.length}</span></button>${archivedN ? `<button role="tab" class="tab" aria-selected="${view.tab === 'archive'}" data-tab="archive">Archive <span class="tab-n">${archivedN}</span></button>` : ''}${waiting ? `<button class="waiting" data-tab="board">${waiting} waiting for your approval</button>` : ''}${pendingForProject(p.id).length ? `<button class="waiting" data-act="review-ssh" data-project="${esc(p.id)}">${pendingForProject(p.id).length === 1 ? '1 command' : pendingForProject(p.id).length + ' commands'} to approve</button>` : ''}</div>`,
    });
    if (view.tab === 'board') h += `<div class="main-body">${boardHTML(p.id)}</div>`;
    else if (view.tab === 'archive') h += `<div class="main-body">${archiveHTML(p.id)}</div>`;
    else {
      const lead = leadAgent();
      const empty = lead ? `No threads yet. Post what you want done and ${esc(lead.name)} will plan it, create cards and assign them to the team.${!p.repoUrl && canDo('settings.manage') ? ' To let agents write code, link a GitHub repository in this project\'s settings.' : ''}` : 'No threads yet.';
      h += `<div class="main-body">${feedHTML(scope, empty)}${lead && !Object.values(D.cards).some((c) => c.p === p.id) ? triesHTML() : ''}${composerHTML({ scope, parent: null }, lead ? `Message ${p.name}. New threads go to ${lead.name}.` : 'Message ' + p.name)}</div>`;
    }
  } else if (view.kind === 'channel') {
    const c = D.channels[view.id], scope = 'c:' + c.id;
    const members = (c.agents || []).filter((id) => D.agents[id] && !D.agents[id].archived);
    h = headHTML(`<h1>#${esc(c.name)}</h1>`, esc(c.desc || ''), {
      stack: stackHTML(members),
      tools: `<button class="btn sm head-btn" data-act="channel-agents">Agents (${members.length})</button>`,
    });
    h += `<div class="main-body">${feedHTML(scope, members.length ? 'Nothing here yet. Say hello, or @mention one of the agents in this channel.' : 'Nothing here yet. No agents are in this channel, so mentions of agents will not be answered here.')}${composerHTML({ scope, parent: null }, 'Message #' + c.name)}</div>`;
  }
  setHTML('main', h);
}

/* ---------- what agents are doing: steps of a run, live ---------- */
/** Steps per run, as far as this tab has them: loaded once when a run is first shown, then kept up to date live. */
const STEPS = new Map();
const QUIET_MS = 5 * 60_000;
/** Remote agents report every few minutes, not every step. */
const QUIET_REMOTE_MS = 15 * 60_000;
const stepsOf = (runId) => (STEPS.get(runId) || {}).steps || [];
function ensureSteps(run) {
  let e = STEPS.get(run.id);
  if (!e) { e = { steps: [], loaded: false, loading: false, failed: false }; STEPS.set(run.id, e); }
  if (e.loaded || e.loading || e.failed) return e;
  // Nothing to fetch for a run that hasn't started, or one that finished without recording any.
  if (run.status === 'queued' || (run.status !== 'running' && !run.steps)) { e.loaded = true; return e; }
  e.loading = true;
  api('GET', '/api/runs/' + run.id + '/steps').then((r) => {
    const have = new Set(r.steps.map((s) => s.id));
    e.steps = r.steps.concat(e.steps.filter((s) => !have.has(s.id))).sort((a, b) => a.id - b.id);
    // The server notes a run's step count only now and then; the log itself is exact.
    if (e.steps.length) run.steps = Math.max(run.steps || 0, e.steps[e.steps.length - 1].seq || 0);
    e.loaded = true; e.loading = false; scheduleRender();
  }, () => { e.loading = false; e.failed = true; scheduleRender(); });
  return e;
}
function clipLines(text, n) {
  const lines = String(text).split('\n');
  return lines.length <= n ? [String(text), 0] : [lines.slice(0, n).join('\n'), lines.length - n];
}
/** One step as a line in the log. Long output is cut short in the grid and shown at length in the full view. */
const stepHTML = (s, full) => stepBody(s, full).replace('<div class="tl', () => `<div data-k="s${s.id}" class="tl`);
function stepBody(s, full) {
  const body = (text, n) => { const [t, more] = clipLines(text, full ? n * 8 : n); return esc(t) + (more ? `\n<span class="t-more">… ${more} more ${more === 1 ? 'line' : 'lines'}</span>` : ''); };
  if (s.kind === 'text') return `<div class="tl t-say">${body(s.text, 8)}</div>`;
  if (s.kind === 'note') return `<div class="tl t-note">${esc(s.text)}</div>`;
  if (s.kind === 'result') {
    if (!s.text) return s.ok === false ? '<div class="tl t-res bad">Failed.</div>' : '';
    return `<div class="tl t-res${s.ok === false ? ' bad' : ''}">${body(s.text, 5)}</div>`;
  }
  const tool = s.tool || 'tool';
  if (tool === 'Bash') return `<div class="tl t-cmd"><span class="tg" aria-hidden="true">$</span><span class="tx">${body(s.text, 6)}</span></div>`;
  // Crewline's own tools (post_message, submit_for_review…) are how the agent talks to the team.
  const own = /^[a-z_]+$/.test(tool) && !tool.startsWith('browser_');
  return `<div class="tl t-tool${own ? ' own' : ''}"><span class="tn">${esc(tool)}</span><span class="tx">${body(s.text, own ? 4 : 3)}</span></div>`;
}
function termHTML(run, full) {
  const e = ensureSteps(run), max = full ? 1500 : 250;
  let inner = e.steps.slice(-max).map((s) => stepHTML(s, full)).join('');
  if (!e.steps.length) {
    inner = `<div class="t-wait">${run.status === 'queued' ? 'Waiting for its turn.' : e.failed ? "Couldn't load this run's steps." : !e.loaded ? 'Loading…' : run.status === 'running' ? 'Starting…' : 'No steps were recorded for this run.'}</div>`;
  }
  if (run.status === 'running') inner += '<div class="t-cursor" aria-hidden="true"></div>';
  else if (run.status === 'failed' || run.status === 'stopped') inner += `<div class="tl t-end bad">${esc(RUN_STATUS[run.status])}${run.error ? ': ' + esc(run.error) : '.'}</div>`;
  else if (run.status === 'done') inner += `<div class="tl t-end">Finished${run.started && run.ended ? ' in ' + fmtDuration(run.ended - run.started) : ''}.</div>`;
  return `<div class="term${full ? ' full' : ''}" data-term="${run.id}" data-last="${e.steps.length ? e.steps[e.steps.length - 1].id : 0}"${full ? ' data-full="1"' : ''} data-scroll="term:${run.id}${full ? ':full' : ''}" data-stick role="log" aria-label="What the agent did in this run" tabindex="0">${inner}</div>`;
}
/** A step arrived over the live connection: it goes straight into any log on screen, without redrawing the page. */
function stepArrived(s) {
  let e = STEPS.get(s.runId);
  if (!e) { e = { steps: [], loaded: s.seq === 1, loading: false, failed: false }; STEPS.set(s.runId, e); }
  if (e.steps.length && e.steps[e.steps.length - 1].id >= s.id) return;
  e.steps.push(s);
  const r = D.runs.get(s.runId); if (r) { r.lastStep = s.ts; r.steps = Math.max(r.steps || 0, s.seq); }
  if (document.hidden) { scheduleRender(); return; }
  if (!stepsDue) stepsDue = requestAnimationFrame(drawSteps);
}
let stepsDue = 0;
/** Adds the steps that arrived since the last frame to the logs on screen: every log is measured first, then written, so the page is laid out once. */
function drawSteps() {
  stepsDue = 0;
  const logs = [];
  document.querySelectorAll('.term[data-term]').forEach((el) => {
    const e = STEPS.get(Number(el.dataset.term)), last = Number(el.dataset.last) || 0;
    const fresh = e ? e.steps.filter((s) => s.id > last) : [];
    if (fresh.length) logs.push({ el, fresh, stick: el.scrollHeight - el.scrollTop - el.clientHeight < 60 });
  });
  for (const { el, fresh } of logs) {
    const full = el.dataset.full === '1', max = full ? 1500 : 250;
    const wait = el.querySelector('.t-wait'); if (wait) wait.remove();
    const cursor = el.querySelector('.t-cursor'), html = fresh.slice(-max).map((s) => stepHTML(s, full)).join('');
    if (cursor) cursor.insertAdjacentHTML('beforebegin', html); else el.insertAdjacentHTML('beforeend', html);
    while (el.children.length > max + 1) el.firstElementChild.remove();
    el.dataset.last = fresh[fresh.length - 1].id;
  }
  for (const { el, stick } of logs) if (stick) el.scrollTop = el.scrollHeight;
}
function fmtAgo(ts) {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  if (s < 86400 * 30) return Math.floor(s / 86400) + 'd ago';
  return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' });
}
/** A run that is going but has shown nothing new for a while. It may be on a long command, or stuck. */
const quietFor = (run) => (run && run.status === 'running' && run.lastStep && Date.now() - run.lastStep > ((D.agents[run.agentId] || {}).isRemote ? QUIET_REMOTE_MS : QUIET_MS) ? Date.now() - run.lastStep : 0);
const firstLine = (t, n) => { const l = String(t || '').replace(/@\{[^}]*\}/g, '').split('\n').find((x) => x.trim()) || ''; return l.length > n ? l.slice(0, n - 1).trimEnd() + '…' : l; };

/* ---------- the Agents view: every agent's work, side by side ---------- */
function paneHTML(a, full) {
  const run = activeRun(a.id), q = queuedRuns(a.id);
  const last = run || (IX.runsByAgent.get(a.id) || []).filter((r) => r.status !== 'queued').pop();
  const state = a.paused ? 'paused' : run ? 'working' : q.length ? 'waiting' : 'idle';
  const label = a.paused ? 'Paused' : run ? (RUN_KIND[run.kind] || 'Working') : q.length ? `${q.length} queued` : 'Free';
  const quiet = quietFor(run);
  const model = run && run.model ? modelName(run.model) : modelName(a.model || D.settings.defaultModel || '');
  const head = `<header class="pane-h"><span class="pane-dot" aria-hidden="true"></span>${avatar(person(a.id), 'sm')}<button class="pane-name" data-member="${esc(a.id)}">${esc(a.name)}</button><span class="pane-state">${esc(label)}</span>${run && run.cardId ? `<button class="ref" data-open-card="${esc(run.cardId)}">${esc(run.cardId)}</button>` : ''}<span class="pane-gap"></span>${a.isRemote ? '' : `<span class="pane-model" title="Model">${esc(model)}</span>`}${run && run.started ? `<span class="pane-time" data-since="${run.started}" title="Time this run has taken"></span>` : ''}${run && canDo('agents.manage') ? `<button class="btn sm" data-stop-run="${run.id}">Stop</button>` : ''}<button class="icon-btn pane-x" data-act="${full ? 'unfocus-pane' : 'focus-pane'}" data-agent="${esc(a.id)}" aria-label="${full ? 'Back to all agents' : 'Open ' + esc(a.name) + ' full size'}" title="${full ? 'Back to all agents' : 'Full size'}">${full ? I.shrink : I.expand}</button></header>`;
  let body;
  if (a.isRemote && !(last && last.steps)) body = `<div class="pane-empty"><strong>Runs on its own machine.</strong><span>${esc(agentLine(a)[1])}. The steps it reports show here while it works.</span></div>`;
  else if (last) body = termHTML(last, full);
  else body = `<div class="pane-empty"><strong>Nothing yet.</strong><span>${canDo('agents.talk') ? `Mention <code>@${esc(handleOf(a))}</code> in a thread${a.isLead ? ', or post in a project' : ' or assign it a card'}.` : 'It has not run since it joined.'}</span></div>`;
  const what = run ? firstLine(run.task, 110) : last && !a.isRemote ? `Last ran ${fmtAgo(last.ended || last.started || last.created)} · ${RUN_KIND[last.kind] || last.kind}${last.cardId ? ' · ' + last.cardId : ''}` : a.role || '';
  const foot = `<footer class="pane-f"><span class="pane-task">${esc(what)}</span>${quiet ? `<span class="pill warn" title="No new step for ${fmtDuration(quiet)}. It may be on a long command, or stuck.">Quiet for ${fmtDuration(quiet)}</span>` : ''}${last && last.steps ? `<span class="pane-n">${last.steps} ${last.steps === 1 ? 'step' : 'steps'}</span>` : ''}</footer>`;
  return `<section class="pane s-${state}${full ? ' full' : ''}" data-k="pane-${esc(a.id)}" aria-label="${esc(a.name)}">${head}${body}${foot}</section>`;
}
function agentsHTML() {
  const ags = agentList();
  const order = (a) => (activeRun(a.id) ? 0 : queuedRuns(a.id).length ? 1 : a.paused ? 3 : 2);
  const sorted = ags.slice().sort((a, b) => order(a) - order(b) || a.order - b.order);
  const working = ags.filter((a) => activeRun(a.id)).length, waiting = [...D.runs.values()].filter((r) => r.status === 'queued').length;
  const sum = `${working} working${waiting ? ` · ${waiting} queued` : ''} · ${ags.length - working} free`;
  if (view.focus && D.agents[view.focus] && !D.agents[view.focus].archived) {
    const a = agentList().find((x) => x.id === view.focus);
    const q = queuedRuns(a.id);
    return headHTML(`<h1>${esc(a.name)}</h1><span class="head-key">${esc(a.role || '')}</span>`, '', { tools: `<button class="btn sm head-btn" data-act="unfocus-pane">All agents</button>` })
      + `<div class="main-body agents-body one">${paneHTML(a, true)}${q.length ? `<div class="pane-queue"><span class="muted">Up next:</span> ${q.slice(0, 4).map((r) => `<span class="pill info">${esc(RUN_KIND[r.kind] || r.kind)}${r.cardId ? ' · ' + esc(r.cardId) : ''}</span>`).join(' ')}${q.length > 4 ? ` <span class="muted">and ${q.length - 4} more</span>` : ''}</div>` : ''}</div>`;
  }
  const shown = sorted.filter((a) => order(a) < 2), rest = ui.onlyWorking ? [] : sorted.filter((a) => order(a) >= 2);
  const idle = (a) => { const last = (IX.runsByAgent.get(a.id) || []).filter((r) => r.status !== 'queued').pop(); return `<button class="idle-row" data-k="idle-${esc(a.id)}" data-act="focus-pane" data-agent="${esc(a.id)}">${avatar(person(a.id), 'sm')}<strong>${esc(a.name)}</strong><span class="grow">${a.isRemote || a.paused ? esc(agentLine(a)[1]) : last ? `${last.status === 'failed' ? 'Failed' : last.status === 'stopped' ? 'Stopped' : 'Finished'}: ${esc(firstLine(last.task, 120))}` : esc(a.role || '')}</span>${last ? `<span class="fix">${esc(fmtAgo(last.ended || last.started || last.created))}</span>` : ''}${a.isRemote ? '' : `<span class="fix">${esc(modelName(a.model || D.settings.defaultModel || ''))}</span>`}</button>`; };
  const tools = `<label class="head-toggle"><input type="checkbox" id="only-working" data-only-working${ui.onlyWorking ? ' checked' : ''}><span>Only working</span></label>`;
  return headHTML('<h1>Agents</h1>', `What each agent is doing, as it happens. ${esc(sum)}.`, { tools })
    + `<div class="main-body agents-body" data-scroll="agents">${shown.length ? `<div class="panes">${shown.map((a) => paneHTML(a, false)).join('')}</div>` : ''}${rest.length ? `<h2 class="idle-h">${shown.length ? 'Not working' : 'Nobody is working right now'}</h2><div class="idle-list">${rest.map(idle).join('')}</div>` : shown.length ? '' : `<div class="center-state"><h2>Nobody is working</h2><p>Agents show up here the moment they start. Post a request in a project to get them going.</p></div>`}</div>`;
}

/* ---------- analytics: tokens, runs and card flow ---------- */
const PERIODS = [[1, 'Today'], [7, '7 days'], [30, '30 days'], [90, '90 days']];
function loadUsage(force) {
  const u = ui.usage;
  if (!canDo('settings.manage') || u.loading) return;
  if (!force && u.data && u.data.days === u.days && Date.now() - u.at < 60_000) return;
  u.loading = true;
  api('GET', `/api/usage?days=${u.days}&tz=${new Date().getTimezoneOffset()}`)
    .then((d) => { u.data = d; u.err = ''; }, (e) => { u.err = e.message; })
    .then(() => { u.loading = false; u.at = Date.now(); scheduleRender(); });
}
/** The last 7 days, for agent profiles. */
function loadWeek() {
  const w = ui.week;
  if (!canDo('settings.manage') || w.loading || (w.data && Date.now() - w.at < 120_000)) return;
  w.loading = true;
  api('GET', `/api/usage?days=7&tz=${new Date().getTimezoneOffset()}`).then((d) => { w.data = d; }, () => {}).then(() => { w.loading = false; w.at = Date.now(); scheduleRender(); });
}
function fmtNum(n) {
  n = Number(n) || 0;
  const a = Math.abs(n);
  const cut = (v, unit) => String(Number(v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2))) + unit;
  if (a >= 1e9) return cut(n / 1e9, 'B');
  if (a >= 1e6) return cut(n / 1e6, 'M');
  if (a >= 1e4) return cut(n / 1e3, 'K');
  return Math.round(n).toLocaleString();
}
const fmtFull = (n) => Math.round(Number(n) || 0).toLocaleString();
const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '–');
function modelLabel(id) {
  const m = modelList().find((x) => id === x.id || String(id).startsWith(x.id));
  return m ? m.name : id;
}
function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v)), f = v / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}
/** The local days a period covers, oldest first, as the server's day keys. */
function dayKeys(days) {
  const out = [], now = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    out.push({ key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, date: d });
  }
  return out;
}
const CHARTS = {};
/**
 * Stacked columns, one per day. series: [{ key, name, color }], in stacking order from the baseline up.
 * Hovering or focusing a day shows every series' value; the same numbers are in the table view.
 */
function columnsHTML(id, title, sub, series, rows, days, whole) {
  const keys = dayKeys(days);
  const byDay = Object.fromEntries(rows.map((r) => [r.day, r]));
  const data = keys.map(({ key, date }) => ({ date, vals: series.map((s) => Number((byDay[key] || {})[s.key]) || 0) }));
  const tops = data.map((d) => d.vals.reduce((a, b) => a + b, 0));
  const max = whole ? Math.max(4, niceMax(Math.max(...tops))) : niceMax(Math.max(...tops));
  CHARTS[id] = { series, data, title };
  const every = Math.ceil(keys.length / 7);
  const dayLabel = (d) => d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  const empty = !tops.some((t) => t > 0);
  const table = ui.chartTable[id];
  const legend = series.length > 1 ? `<div class="legend">${series.map((s) => `<span class="lg"><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join('')}</div>` : '';
  let plot;
  if (table) {
    plot = `<div class="table-wrap chart-table"><table class="admin-table num-table"><thead><tr><th>Day</th>${series.map((s) => `<th class="num">${esc(s.name)}</th>`).join('')}</tr></thead><tbody>${data.slice().reverse().map((d) => `<tr><td>${esc(dayLabel(d.date))}</td>${d.vals.map((v) => `<td class="num">${fmtFull(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  } else if (empty) {
    plot = `<div class="chart-empty">Nothing in this period yet.</div>`;
  } else {
    const cols = data.map((d, i) => {
      const segs = d.vals.map((v, k) => (v > 0 ? `<i style="height:${Math.max(0.6, (v / max) * 100)}%;background:${series[k].color}"></i>` : '')).reverse().join('');
      return `<div class="ch-col" tabindex="0" data-chart="${id}" data-i="${i}" aria-label="${esc(dayLabel(d.date))}: ${series.map((s, k) => `${s.name} ${fmtFull(d.vals[k])}`).join(', ')}"><div class="ch-stack">${segs}</div><span class="ch-x">${(data.length - 1 - i) % every === 0 ? esc(dayLabel(d.date)) : ''}</span></div>`;
    }).join('');
    plot = `<div class="chart"><div class="ch-y"><span>${fmtNum(max)}</span><span>${fmtNum(max / 2)}</span><span>0</span></div><div class="ch-plot" style="--n:${data.length}">${cols}</div></div>`;
  }
  return `<section class="set-card viz"><header class="set-card-h viz-h"><div><h2>${esc(title)}</h2><p>${esc(sub)}</p></div><button class="btn sm" data-act="chart-table" data-chart-id="${id}" aria-pressed="${table ? 'true' : 'false'}">${table ? 'Chart' : 'Table'}</button></header><div class="viz-body">${legend}${plot}</div></section>`;
}
function showTip(col) {
  const c = CHARTS[col.dataset.chart], d = c && c.data[Number(col.dataset.i)], tip = $('#tip');
  if (!d || !tip) return;
  tip.textContent = '';
  const h = document.createElement('div'); h.className = 'tip-h'; h.textContent = d.date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }); tip.appendChild(h);
  c.series.forEach((s, k) => {
    const row = document.createElement('div'); row.className = 'tip-row';
    const key = document.createElement('i'); key.style.background = s.color;
    const v = document.createElement('strong'); v.textContent = fmtFull(d.vals[k]);
    const n = document.createElement('span'); n.textContent = s.name;
    row.append(key, v, n); tip.appendChild(row);
  });
  if (c.series.length > 1) {
    const row = document.createElement('div'); row.className = 'tip-row total';
    const v = document.createElement('strong'); v.textContent = fmtFull(d.vals.reduce((a, b) => a + b, 0));
    const n = document.createElement('span'); n.textContent = 'Total';
    row.append(document.createElement('i'), v, n); tip.appendChild(row);
  }
  tip.hidden = false;
  const r = col.getBoundingClientRect(), w = tip.offsetWidth, ht = tip.offsetHeight;
  let x = r.left + r.width / 2 - w / 2; x = Math.max(8, Math.min(window.innerWidth - w - 8, x));
  let y = r.top - ht - 8; if (y < 8) y = Math.min(window.innerHeight - ht - 8, r.bottom + 8);
  tip.style.left = x + 'px'; tip.style.top = y + 'px';
  document.querySelectorAll('.ch-col.on').forEach((x2) => x2.classList.remove('on')); col.classList.add('on');
}
function hideTip() { const tip = $('#tip'); if (tip) tip.hidden = true; document.querySelectorAll('.ch-col.on').forEach((x) => x.classList.remove('on')); }
const LIMIT_NAMES = { five_hour: '5-hour limit', seven_day: 'Weekly limit', seven_day_opus: 'Weekly limit, Opus', seven_day_sonnet: 'Weekly limit, Sonnet', seven_day_overage_included: 'Weekly limit', overage: 'Extra usage' };
function limitsHTML(limits) {
  // A reading is only worth showing while its window is still open.
  const live = (limits || []).filter((l) => (l.resets ? l.resets > Date.now() : Date.now() - l.at < 6 * 3600_000));
  if (!live.length) return '';
  const rows = live.map((l) => {
    const state = l.status === 'rejected' ? ['bad', 'Reached'] : l.status === 'allowed_warning' ? ['warn', 'Close to the limit'] : ['ok', 'Within the limit'];
    const used = typeof l.used === 'number' ? Math.round(Math.min(1, Math.max(0, l.used)) * 100) : null;
    return `<div class="limit"><div class="limit-top"><strong>${esc(LIMIT_NAMES[l.type] || l.type)}</strong><span class="limit-state ${state[0]}">${state[1]}</span></div>
      ${used !== null ? `<div class="meter ${state[0]}" role="img" aria-label="${used}% used"><i style="width:${used}%"></i></div>` : ''}
      <div class="t-sub">${used !== null ? used + '% used' : 'Usage not reported'}${l.resets ? ` · starts over ${esc(fmtTime(l.resets))}` : ''} · as of ${esc(fmtAgo(l.at))}</div></div>`;
  }).join('');
  return `<section class="set-card"><header class="set-card-h"><h2>Your Claude plan's limits</h2><p>As Claude Code last reported them while an agent was running.</p></header><div class="limits">${rows}</div></section>`;
}
function usageHTML() {
  const u = ui.usage, d = u.data && u.data.days === u.days ? u.data : null;
  const picker = `<div class="seg" role="group" aria-label="Period">${PERIODS.map(([n, l]) => `<button class="seg-b" data-act="usage-days" data-days="${n}" aria-pressed="${u.days === n}">${l}</button>`).join('')}</div>`;
  let h = headHTML('<h1>Analytics</h1>', 'What your agents used and got done.', { tools: picker });
  if (!d) return h + `<div class="center-state"><p>${u.err ? esc(u.err) : 'Loading…'}</p></div>`;
  const t = d.totals, ended = t.done + t.failed + t.stopped;
  const tile = (label, value, sub, title) => `<div class="tile"><div class="tile-l">${label}</div><div class="tile-v"${title ? ` title="${esc(title)}"` : ''}>${value}</div><div class="tile-s">${sub}</div></div>`;
  const tiles = `<div class="tiles">
    ${tile('Tokens', fmtNum(t.total), t.total ? `${fmtNum(t.output)} output · ${fmtNum(t.input)} input · ${fmtNum(t.cacheRead + t.cacheWrite)} cached` : 'No tokens used yet', fmtFull(t.total) + ' tokens')}
    ${tile('Requests', fmtNum(t.requests), t.cost > 0 ? `About $${t.cost >= 100 ? Math.round(t.cost).toLocaleString() : t.cost.toFixed(2)} at API prices` : 'Calls to Claude', fmtFull(t.requests) + ' requests')}
    ${tile('Runs', fmtNum(ended), ended ? `${pct(t.done, ended)} finished · ${t.failed} failed · ${t.stopped} stopped` : 'No runs ended yet')}
    ${tile('Cards finished', fmtNum(t.cardsDone), t.cardsDone ? `About ${fmtDuration(t.avgCardMs)} each, from created to Done` : 'None reached Done yet')}
  </div>`;
  const TOK = [{ key: 'input', name: 'Input', color: 'var(--s1)' }, { key: 'output', name: 'Output', color: 'var(--s2)' }, { key: 'cacheRead', name: 'Cache read', color: 'var(--s3)' }, { key: 'cacheWrite', name: 'Cache write', color: 'var(--s4)' }];
  const RUNS = [{ key: 'done', name: 'Finished', color: 'var(--st-good)' }, { key: 'stopped', name: 'Stopped', color: 'var(--st-neutral)' }, { key: 'failed', name: 'Failed', color: 'var(--st-bad)' }];
  const charts = d.days > 1 ? `<div class="viz-grid">${columnsHTML('tokens', 'Tokens per day', 'By kind. Cached tokens are re-read context, and count for much less of your limits.', TOK, d.daily, d.days, false)}${columnsHTML('runs', 'Runs per day', 'By how each run ended.', RUNS, d.daily, d.days, true)}</div>` : '';
  const num = (v) => `<td class="num" title="${fmtFull(v)}">${fmtNum(v)}</td>`;
  const table = (title, sub, head, rows, empty) => `<section class="set-card"><header class="set-card-h"><h2>${title}</h2>${sub ? `<p>${sub}</p>` : ''}</header>${rows.length ? `<div class="table-flat"><table class="admin-table num-table"><thead><tr>${head.map((x, i) => `<th${i ? ' class="num"' : ''}>${x}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>` : `<p class="empty viz-none">${empty}</p>`}</section>`;
  const models = table('By model', '', ['Model', 'Total', 'Output', 'Input', 'Cached', 'Requests', 'Runs'],
    d.byModel.map((m) => `<tr><td><span class="t-name">${esc(modelLabel(m.model))}</span></td>${num(m.total)}${num(m.output)}${num(m.input)}${num(m.cacheRead + m.cacheWrite)}${num(m.requests)}${num(m.runs)}</tr>`),
    D.agentMode === 'claude' ? 'No tokens used in this period.' : 'Agents are simulated, so they use no tokens. Runs and card flow below are real.');
  const agents = table('By agent', 'Runs that ended in this period.', ['Agent', 'Runs', 'Finished', 'Avg. time', 'Tokens', 'Output', 'Cards done'],
    d.byAgent.filter((a) => D.agents[a.agentId]).map((a) => { const p = person(a.agentId); return `<tr><td><button class="who-cell" data-member="${esc(a.agentId)}">${avatar(p, 'sm')}<span class="t-name">${esc(p.name)}</span></button></td>${num(a.runs)}<td class="num">${pct(a.done, a.runs)}</td><td class="num">${a.runs ? fmtDuration(a.avgMs) : '–'}</td>${num(a.total)}${num(a.output)}${num(a.cardsDone)}</tr>`; }),
    'No agent has run in this period.');
  const projects = table('By project', '', ['Project', 'Runs', 'Tokens', 'Output', 'Requests', 'Cards done'],
    d.byProject.filter((p) => !p.projectId || D.projects[p.projectId]).map((p) => `<tr><td>${p.projectId ? `<button class="who-cell" data-nav="project:${esc(p.projectId)}"><span class="nav-key in-table">${esc(D.projects[p.projectId].key)}</span><span class="t-name">${esc(D.projects[p.projectId].name)}</span></button>` : '<span class="t-sub">Channels and direct requests</span>'}</td>${num(p.runs)}${num(p.total)}${num(p.output)}${num(p.requests)}${num(p.cardsDone)}</tr>`),
    'Nothing ran in a project in this period.');
  const longest = Math.max(1, ...d.flow.columns.map((c) => c.avgMs));
  const flowRows = d.flow.columns.filter((c) => c.n).map((c) => `<div class="flow-row"><span class="flow-l">${esc(colName(c.col))}</span><div class="flow-bar"><i style="width:${Math.max(1.5, (c.avgMs / longest) * 100)}%"></i></div><span class="flow-v">${fmtDuration(c.avgMs)}</span><span class="flow-n">${c.n} ${c.n === 1 ? 'move' : 'moves'}</span></div>`).join('');
  const flow = `<section class="set-card"><header class="set-card-h"><h2>Card flow</h2><p>How long cards stayed in each column before moving on, on average.</p></header>
    ${flowRows ? `<div class="flow">${flowRows}</div>` : '<p class="empty viz-none">No cards moved in this period.</p>'}
    <div class="flow-foot">${d.flow.reviewed ? `<strong>${d.flow.rework}</strong> of <strong>${d.flow.reviewed}</strong> submissions were sent back for changes (${pct(d.flow.rework, d.flow.reviewed)}).` : 'Nothing was submitted for review in this period.'}</div></section>`;
  return h + `<div class="main-body admin" data-scroll="usage"><div class="usage-inner">
    ${u.err ? `<div class="status-box warn">${esc(u.err)}</div>` : ''}
    ${tiles}${limitsHTML(d.limits)}${charts}${models}${agents}${projects}${flow}
    <p class="hint-line">Figures start from when this version of Crewline was installed. Days follow this device's time zone. A run's steps are kept for 30 days.</p>
  </div></div>`;
}
/** An agent's last 7 days, on its profile. */
function agentWeekHTML(id) {
  if (!canDo('settings.manage')) return '';
  loadWeek();
  const d = ui.week.data; if (!d) return '';
  const a = d.byAgent.find((x) => x.agentId === id);
  if (!a || !a.runs) return `<div class="sec-h">Last 7 days</div><div class="drawer-pad"><div class="empty">No runs in the last 7 days.</div></div>`;
  return `<div class="sec-h">Last 7 days</div><div class="drawer-pad"><div class="mini-tiles"><div><strong>${fmtNum(a.runs)}</strong><span>runs</span></div><div><strong>${pct(a.done, a.runs)}</strong><span>finished</span></div><div><strong>${fmtDuration(a.avgMs)}</strong><span>avg. time</span></div><div><strong title="${fmtFull(a.total)}">${fmtNum(a.total)}</strong><span>tokens</span></div><div><strong>${fmtNum(a.cardsDone)}</strong><span>done</span></div></div>${canDo('settings.manage') ? '<p class="hint-line"><button class="link" data-nav="usage">Open Analytics</button></p>' : ''}</div>`;
}

/* ---------- a card's progress, phase and changes ---------- */
const PHASE = { plan: 'Planning', work: 'Building', changes: 'Reworking', review: 'Reviewing', verify: 'Verifying', stalled: 'Unsticking', chat: 'Replying', agent: 'Talking', checks: 'Checking' };
/** Where a card is in its life right now: [label, tone]. */
function cardPhase(c) {
  const runs = IX.runsByCard.get(c.id) || [];
  const run = runs.filter((r) => r.status === 'running').pop();
  if (run) return [PHASE[run.kind] || 'Working', 'live', run];
  if (runs.some((r) => r.status === 'queued')) return ['Queued', 'queued', null];
  if (c.col === 'review') return c.needsHuman ? ['Needs approval', 'warn', null] : ['In review', 'info', null];
  if (c.col === 'verify') return ['Verifying', 'info', null];
  return null;
}
function progressHTML(c) {
  const st = c.subtasks || []; if (!st.length) return '';
  const done = st.filter((s) => s.done).length;
  return `<div class="prog" title="${done} of ${st.length} steps done"><div class="prog-bar" aria-hidden="true"><i style="width:${(done / st.length) * 100}%"></i></div><span class="prog-n">${done} of ${st.length}</span></div>`;
}
function subtasksHTML(c) {
  const st = c.subtasks || [];
  if (!st.length) return `<div class="empty">No checklist yet. The agent working this card keeps one as it goes.</div>`;
  const next = st.findIndex((s) => !s.done);
  return `${progressHTML(c)}<ol class="subtasks">${st.map((s, i) => `<li class="${s.done ? 'done' : i === next ? 'next' : ''}"><span class="st-box" aria-hidden="true">${s.done ? I.check : ''}</span><span>${esc(s.t)}</span>${s.done ? '<span class="visually-hidden"> (done)</span>' : ''}</li>`).join('')}</ol>`;
}
/** A unified diff with the files listed above it; added and removed lines are marked as well as coloured. */
function diffHTML(text) {
  const lines = String(text).split('\n'), files = [];
  let intro = [], out = '', cur = null;
  for (const line of lines) {
    const m = /^diff --git a\/(.*?) b\/(.*)$/.exec(line);
    if (m) { cur = { name: m[2], add: 0, del: 0 }; files.push(cur); out += `<div class="dl d-file" id="df-${files.length - 1}">${esc(m[2])}</div>`; continue; }
    if (!cur) { intro.push(line); continue; }
    if (/^(index |--- |\+\+\+ |new file|deleted file|similarity|rename |old mode|new mode|Binary )/.test(line)) { out += `<div class="dl d-meta">${esc(line)}</div>`; continue; }
    if (line.startsWith('@@')) { out += `<div class="dl d-hunk">${esc(line)}</div>`; continue; }
    if (line.startsWith('+')) { cur.add++; out += `<div class="dl d-add">${esc(line)}</div>`; continue; }
    if (line.startsWith('-')) { cur.del++; out += `<div class="dl d-del">${esc(line)}</div>`; continue; }
    out += `<div class="dl">${esc(line) || ' '}</div>`;
  }
  // The list of files below says what git's own summary says.
  const head = intro.filter((l) => !/^ .*\|\s+(\d+|Bin)\b|^\s*\d+ files? changed/.test(l)).join('\n').trim();
  if (!files.length) return `<pre class="diff">${esc(text)}</pre>`;
  const add = files.reduce((a, f) => a + f.add, 0), del = files.reduce((a, f) => a + f.del, 0);
  return `${head ? `<p class="desc diff-intro">${esc(head)}</p>` : ''}
    <div class="diff-files"><div class="diff-sum">${files.length} ${files.length === 1 ? 'file' : 'files'} changed <span class="d-plus">+${add}</span> <span class="d-minus">−${del}</span></div>${files.map((f, i) => `<button class="diff-file" data-act="diff-file" data-i="${i}"><span class="df-name">${esc(f.name)}</span><span class="d-plus">+${f.add}</span><span class="d-minus">−${f.del}</span></button>`).join('')}</div>
    <div class="diffv" role="region" aria-label="Changes" tabindex="0">${out}</div>`;
}
async function loadDiff(cardId) {
  if (ui.diff && ui.diff.cardId === cardId) return;
  ui.diff = { cardId, loading: true, text: '' };
  try { const r = await api('GET', '/api/cards/' + encodeURIComponent(cardId) + '/diff'); if (ui.diff && ui.diff.cardId === cardId) ui.diff = { cardId, loading: false, text: r.diff }; }
  catch (e) { if (ui.diff && ui.diff.cardId === cardId) ui.diff = { cardId, loading: false, text: e.message, failed: true }; }
  scheduleRender();
}

/* ---------- the activity log ---------- */
async function loadActivity() {
  if (!canDo('settings.manage')) return;
  try { ui.activity.data = await api('GET', '/api/audit'); ui.activity.err = ''; }
  catch (e) { ui.activity.err = e.message; }
  scheduleRender();
}
function activityHTML() {
  const a = ui.activity, d = a.data;
  const h = headHTML('<h1>Settings</h1>', 'What changed in the workspace, and who did it: you or one of your agents.', setTabs());
  if (!d) return h + `<div class="center-state"><p>${a.err ? esc(a.err) : 'Loading…'}</p></div>`;
  return h + `<div class="main-body admin" data-scroll="activity"><div class="admin-inner">
    ${a.err ? `<div class="status-box warn">${esc(a.err)}</div>` : ''}
    ${auditHTML(d)}
  </div></div>`;
}

/* ---------- agents in channels ---------- */
function agentChecksHTML() {
  const list = agentList();
  return `<div class="agent-checks">${list.map((a) => `<label class="check"><input type="checkbox" id="pick-${esc(a.id)}" data-pick-agent="${esc(a.id)}"${ui.pickAgents.has(a.id) ? ' checked' : ''}>${avatar(a, 'sm')}<span>${esc(a.name)}</span><span class="hint">${esc(a.role)}${a.isRemote ? ' · remote' : ''}</span></label>`).join('')}</div>`;
}
function drawerChannelAgents(d) {
  const c = D.channels[d.id]; if (!c) return null;
  const editAgents = canDo('agents.manage');
  const agents = (c.agents || []).filter((id) => D.agents[id] && !D.agents[id].archived);
  const names = (ids) => ids.length ? `<div class="agent-checks">${ids.map((id) => { const m = person(id); return `<div class="check">${avatar(m, 'sm')}<span>${esc(m.name)}</span></div>`; }).join('')}</div>` : '<p class="empty">No agents yet.</p>';
  return `<header class="drawer-head"><div><div class="eyebrow">Channel · ${esc(c.name)}</div><h2>Agents</h2></div>${closeBtn}</header>
    <div class="drawer-scroll"><form class="dform" id="chagents-form">
      <div class="field-group"><div class="field-label">Agents</div>
        ${editAgents ? '<span class="hint">Agents in a channel answer when they\'re mentioned here, and can talk to each other here.</span>' + agentChecksHTML() : names(agents)}
      </div>
      ${ui.formErr ? `<div class="err" role="alert">${esc(ui.formErr)}</div>` : ''}
      <div class="btn-row">${editAgents ? '<button class="btn primary" type="submit">Save</button><button class="btn" type="button" data-close>Cancel</button>' : '<button class="btn" type="button" data-close>Close</button>'}</div>
    </form></div>`;
}
async function saveChannelAgents() {
  const id = ui.drawer.id, c = D.channels[id]; if (!c) return;
  try {
    if (canDo('agents.manage')) D.channels[id] = (await api('PUT', '/api/channels/' + encodeURIComponent(id) + '/agents', { agents: [...ui.pickAgents] })).channel;
    ui.formErr = ''; ui.drawer = null; toast('Channel agents saved');
  } catch (e) { ui.formErr = e.message; }
  render();
}
const AUDIT = {
  'workspace.created': 'created the workspace', 'password.reset': 'set a new password', 'settings.changed': 'changed settings',
  'github-token.saved': 'saved a GitHub token', 'github-token.removed': 'removed a GitHub token', 'project.repo': 'changed the repository of', 'cards.archived': 'archived the finished cards of', 'shell.requested': 'asked for full shell access for', 'ssh.auto': 'ran a routine command on', 'ssh.requested': 'asked to run a command on', 'card.deleted': 'deleted the card', 'message.deleted': 'deleted a message in', 'shell.granted': 'gave full shell access to', 'shell.denied': 'turned down full shell access for', 'shell.revoked': 'took full shell access from',
  'agent.created': 'added the agent', 'agent.edited': 'edited the agent', 'agent.removed': 'removed the agent', 'agent.paused': 'paused',
  'agent.resumed': 'resumed', 'remote-agent.added': 'added the remote agent', 'remote-agent.invite': 'created an invite prompt for',
  'remote-agent.revoked': 'revoked access for', 'card.approved': 'approved', 'card.verified': 'verified', 'card.verify-failed': 'sent back from Verify', 'project.verify': 'changed how merged work is checked in', 'project.verify-steps': 'changed the verify steps for', 'check.run': 'ran a check in', 'check.proposed': 'proposed a check for', 'check.approved': 'approved a check for', 'check.declined': 'declined a check for', 'check.saved': 'saved a check for', 'check.removed': 'removed a check from', 'channel.agents': 'set the agents in',
};
function auditHTML(d) {
  const nameOfId = (id) => {
    if (!id) return '';
    if (D.users[id]) return D.users[id].name;
    if (D.agents[id]) return D.agents[id].name;
    if (D.projects[id]) return D.projects[id].name;
    if (D.channels[id]) return '#' + D.channels[id].name;
    return id;
  };
  const rows = (d.audit || []).map((e) => {
    const target = e.target && e.target !== e.actor ? nameOfId(e.target) : '';
    const detail = String(e.detail || '').replace(/u_[A-Za-z0-9_-]{6,}/g, (id) => nameOfId(id));
    return `<tr><td class="t-sub t-when">${esc(fmtTime(e.at))}</td><td><strong>${esc(nameOfId(e.actor))}</strong> ${esc(AUDIT[e.action] || e.action)}${target ? ` <strong>${esc(target)}</strong>` : ''}${detail ? ` <span class="t-sub">${esc(detail)}</span>` : ''}</td></tr>`;
  }).join('');
  return `<section>
      ${rows ? `<div class="table-wrap"><table class="admin-table"><tbody>${rows}</tbody></table></div>` : '<p class="empty">Nothing recorded yet. Changes to settings and agents, approvals and commands appear here.</p>'}
      <p class="hint-line">The latest 150 entries.</p>
    </section>`;
}

/* ---------- notifications: mentions, and work waiting for approval ---------- */
const BELL = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7 2.5 7h-17S6 15 6 9z"/><path d="M10 20a2 2 0 0 0 4 0"/></svg>';
const unreadNotes = () => D.notes.filter((n) => !n.read);
/** Which sidebar row a notification belongs to: "p:<project>" or "c:<channel>". */
function noteHome(n) {
  if (n.cardId) return D.cards[n.cardId] ? 'p:' + D.cards[n.cardId].p : null;
  return n.scope;
}
function pingHTML(home) {
  const count = unreadNotes().filter((n) => noteHome(n) === home).length;
  return count ? `<span class="ping" title="${count} unread for you">${count}</span>` : '';
}
function bellHTML() {
  const count = unreadNotes().length;
  return `<button class="bell${count ? ' has' : ''}" data-act="notifications" aria-label="Notifications, ${count} unread" title="Notifications">${BELL}${count ? `<span class="ping">${count > 99 ? '99+' : count}</span>` : ''}</button>`;
}
/** Message text as one plain line: mentions as names, no Markdown, no line breaks. */
function plainLine(text) {
  return String(text || '')
    .replace(/@\{([^}\s]+)\}/g, (s, id) => (id === ME ? '' : '@' + person(id).name))
    .replace(/```[\s\S]*?```/g, ' [code] ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_~`]+/g, '')
    .replace(/^\s*(#{1,6}|[-+>]|\d+[.)])\s+/gm, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,:;.-]+/, '')
    .trim();
}
/** The first sentence or so of a text, cut at a word and kept under max characters. */
function gist(text, max = 140) {
  const line = plainLine(text);
  const end = line.slice(0, max + 1).search(/[.!?](\s|$)/);
  if (end >= 24) return line.slice(0, end + 1);
  if (line.length <= max) return line;
  const cut = line.slice(0, max);
  return cut.slice(0, cut.lastIndexOf(' ') > max * 0.6 ? cut.lastIndexOf(' ') : max).replace(/[\s,;:.-]+$/, '') + '…';
}
/** A notification as a short headline (who and what) and a one or two line preview. */
function noteSummary(n) {
  const where = n.cardId ? n.cardId : n.scope ? scopeLabel(n.scope) : '';
  if (n.kind === 'review') {
    const m = String(n.text).match(/^(\S+) "([\s\S]*?)" needs your approval: ([\s\S]*)$/);
    return { kind: 'Needs approval', review: true, title: m ? `${m[1]} · ${gist(m[2], 60)}` : `${where} needs your approval`, body: gist(m ? m[3] : n.text) };
  }
  if (n.kind === 'access') {
    const m = String(n.text).match(/^(.*?) asks for full shell access for (.*?): ([\s\S]*)$/);
    return { kind: 'Access to approve', review: true, title: m ? `Full shell access for ${m[2]}` : 'Shell access to approve', body: gist(m ? m[3] : n.text) };
  }
  if (n.kind === 'approval') {
    const m = String(n.text).match(/^(.*?) asks to run a command on (.*?): ([\s\S]*)$/);
    return { kind: 'Command to approve', review: true, title: m ? `${m[1]} wants to run a command on ${m[2]}` : 'A command is waiting for approval', body: gist(m ? m[3] : n.text, 100), mono: !!m };
  }
  return { kind: 'Mention', title: `${nameOf(n.author)}${where ? ' in ' + where : ''}`, body: gist(n.text) || 'Mentioned you' };
}
function markRead(ids) {
  const fresh = ids.filter((id) => D.notes.some((n) => n.id === id && !n.read));
  if (!fresh.length) return;
  D.notes.forEach((n) => { if (fresh.includes(n.id)) n.read = true; });
  api('POST', '/api/notifications/read', { ids: fresh }).catch(() => {});
  scheduleRender();
}
function drawerNotifications() {
  const list = D.notes;
  const row = (n) => {
    const s = noteSummary(n);
    return `<button class="note-row${n.read ? '' : ' unread'}" data-note="${n.id}" title="${esc(plainLine(n.text))}"><span class="note-top"><span class="note-kind ${s.review ? 'k-review' : ''}">${s.kind}</span><span class="time">${esc(fmtTime(n.ts))}</span></span><span class="note-title">${esc(s.title)}</span><span class="note-text${s.mono ? ' mono' : ''}">${esc(s.body)}</span></button>`;
  };
  return `<header class="drawer-head"><div><div class="eyebrow">For you</div><h2>Notifications</h2></div>${closeBtn}</header>
    <div class="drawer-scroll" data-scroll="notifications"><div class="drawer-pad">
      ${unreadNotes().length ? '<div class="btn-row" style="margin:0 0 10px"><button class="btn sm" data-act="read-all">Mark all as read</button></div>' : ''}
      ${list.length ? `<div class="note-list">${list.map(row).join('')}</div>` : '<div class="empty">Nothing yet. You\'ll see it here when someone mentions you or work is waiting for your approval.</div>'}
    </div></div>`;
}
function openNote(id) {
  const n = D.notes.find((x) => x.id === id); if (!n) return;
  markRead([n.id]);
  if (n.kind === 'access') {
    const waiting = agentList().find((a) => a.shellAccess === 'requested');
    if (waiting) { ui.drawer = { kind: 'member', id: waiting.id }; ui.sideOpen = false; render(); return; }
  }
  if (n.kind === 'approval' && canDo('ops.manage')) { view = { kind: 'ops' }; saveView(); ui.drawer = null; ui.sideOpen = false; render(); return; }
  const home = noteHome(n);
  if (home && home.startsWith('p:') && D.projects[home.slice(2)]) view = { kind: 'project', id: home.slice(2), tab: n.cardId ? 'board' : 'discussion' };
  else if (home && home.startsWith('c:') && D.channels[home.slice(2)]) view = { kind: 'channel', id: home.slice(2) };
  saveView();
  if (n.cardId && D.cards[n.cardId]) ui.drawer = { kind: 'card', id: n.cardId };
  else ui.drawer = null;
  ui.sideOpen = false;
  render();
  if (!ui.drawer && n.root) openThread(n.root);
}

/* ---------- machines and command approvals ---------- */
const pendingRequests = () => D.sshRequests.filter((r) => r.status === 'pending');
const REQ_STATUS = { pending: 'Waiting', running: 'Running', done: 'Ran', failed: 'Failed', denied: 'Denied' };
function requestCardHTML(r) {
  const a = D.agents[r.agentId];
  const key = 'req-note:' + r.id;
  return `<div class="req"><div class="req-head"><strong>${esc(a ? a.name : r.agentId)}</strong> wants to run this on <strong>${esc(r.machineName)}</strong><span class="time">${esc(fmtTime(r.created))} · request ${r.id}</span></div>
    <pre class="cmd">${esc(r.command)}</pre>
    ${r.reason ? `<p class="req-why"><span class="muted">Why:</span> ${esc(r.reason)}</p>` : ''}
    ${r.guard ? `<p class="req-why"><span class="muted">Needs approval because it</span> ${esc(r.guard)}.</p>` : ''}
    <div class="req-actions"><input id="${cid(key)}" data-draft="${esc(key)}" value="${esc(ui.drafts[key] || '')}" maxlength="500" placeholder="Note for the agent (optional)" aria-label="Note for the agent"><button class="btn ok" data-act="ops-approve" data-req="${r.id}">Approve and run</button><button class="btn" data-act="ops-deny" data-req="${r.id}">Deny</button></div></div>`;
}
function machineHTML(m) {
  const armed = ui.armed === 'rmmachine:' + m.id;
  const msg = ui.opsMsg[m.id];
  return `<div class="machine"><div class="machine-head"><div><div class="t-name">${esc(m.name)}</div><div class="t-sub mono">${esc(m.username)}@${esc(m.host)}${m.port === 22 ? '' : ':' + m.port}</div></div><span class="pill ${m.trusted ? 'ok' : 'warn'}">${m.trusted ? 'Verified' : 'Not verified'}</span></div>
    <label class="key-label">Public key for this machine<div class="copy-row"><input id="pub-${m.id}" readonly value="${esc(m.publicKey)}" aria-label="Public key"><button class="btn sm" type="button" data-act="copy-key" data-machine="${m.id}">Copy</button></div></label>
    ${m.trusted ? '' : `<ol class="steps"><li>On the machine, add this public key as a line in <code>~/.ssh/authorized_keys</code> for <code>${esc(m.username)}</code>.</li><li>Choose <strong>Check machine</strong>, and compare the fingerprint with the machine's own.</li><li>Choose <strong>Trust this machine</strong>, then <strong>Test sign-in</strong>.</li></ol>`}
    ${m.pendingFingerprints.length ? `<div class="status-box warn"><strong>Is this the right machine?</strong> It answered with ${m.pendingFingerprints.length === 1 ? 'this fingerprint' : 'these fingerprints'}:<ul class="fps">${m.pendingFingerprints.map((f) => `<li class="mono">${esc(f)}</li>`).join('')}</ul>To compare, run <code>ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</code> on the machine.<div class="btn-row" style="margin-top:8px"><button class="btn primary sm" data-act="machine-trust" data-machine="${m.id}">Trust this machine</button></div></div>` : ''}
    ${msg ? `<div class="status-box ${msg.ok ? 'ok' : 'warn'}">${esc(msg.text)}</div>` : ''}
    <div class="btn-row"><button class="btn sm" data-act="machine-scan" data-machine="${m.id}">${m.trusted ? 'Check again' : 'Check machine'}</button>${m.trusted ? `<button class="btn sm" data-act="machine-test" data-machine="${m.id}">Test sign-in</button>` : ''}<button class="btn sm${armed ? ' danger' : ''}" data-act="machine-remove" data-machine="${m.id}">${armed ? 'Click again to remove' : 'Remove'}</button></div></div>`;
}
function opsHTML() {
  const d = (k) => esc(ui.drafts[k] || '');
  const pending = pendingRequests();
  const past = D.sshRequests.filter((r) => r.status !== 'pending');
  const ops = agentList().find((a) => a.isOps);
  let h = headHTML('<h1>Settings</h1>', `Machines ${esc(ops ? ops.name : 'the Dev-Ops agent')} can reach over SSH. Routine commands run straight away; installs, new connections and pushes wait here for you. Everything is logged below.`, setTabs());
  h += `<div class="main-body admin" data-scroll="ops"><div class="admin-inner">
    <section><h2 class="admin-h">Waiting for approval <span class="tab-n">${pending.length}</span></h2>
      ${pending.length ? pending.map(requestCardHTML).join('') : `<p class="empty">Nothing is waiting. Ask ${esc(ops ? '@' + handleOf(ops) : 'the Dev-Ops agent')} for something in any thread, and its commands appear here before they run.</p>`}
    </section>
    <section><h2 class="admin-h">Machines <span class="tab-n">${D.machines.length}</span></h2>
      <form class="invite-form" id="machine-form">
        <label>Name<input id="mc-name" data-draft="mc-name" value="${d('mc-name')}" maxlength="40" placeholder="web-1" autocomplete="off" required></label>
        <label>Host or IP<input id="mc-host" data-draft="mc-host" value="${d('mc-host')}" maxlength="253" placeholder="192.0.2.10" autocomplete="off" required></label>
        <label>User<input id="mc-user" data-draft="mc-user" value="${d('mc-user')}" maxlength="32" placeholder="deploy" autocomplete="off" required></label>
        <label class="narrow">Port<input id="mc-port" data-draft="mc-port" value="${d('mc-port') || '22'}" inputmode="numeric" maxlength="5" autocomplete="off"></label>
        <button class="btn primary" type="submit">Add machine</button>
      </form>
      ${ui.formErr ? `<div class="status-box warn">${esc(ui.formErr)}</div>` : ''}
      ${D.machines.length ? D.machines.map(machineHTML).join('') : '<p class="empty">No machines yet. Adding one creates a new SSH key for it. The private key stays encrypted on this server and is never shown, not even to the agent.</p>'}
    </section>
    <section><h2 class="admin-h">History</h2>
      ${past.length ? `<div class="table-wrap"><table class="admin-table"><tbody>${past.map((r) => `<tr><td class="t-sub t-when">${esc(fmtTime(r.created))}</td><td><div><strong>${esc((D.agents[r.agentId] || {}).name || r.agentId)}</strong> on <strong>${esc(r.machineName)}</strong> <span class="pill ${r.status === 'done' ? 'ok' : r.status === 'running' ? 'info' : 'warn'}">${REQ_STATUS[r.status] || esc(r.status)}${r.exitCode != null && r.status !== 'done' ? ' · exit ' + r.exitCode : ''}</span> <span class="t-sub">${r.auto ? 'ran without approval (routine)' : r.decidedBy ? (r.status === 'denied' ? 'denied by ' : 'approved by ') + esc(nameOf(r.decidedBy)) : ''}${r.note && !r.auto ? ' · ' + esc(r.note) : ''}${r.guard ? ' · held because it ' + esc(r.guard) : ''}</span>${r.reason ? `<div class="t-sub">Why: ${esc(r.reason)}</div>` : ''}</div><pre class="cmd">${esc(r.command)}</pre>${r.output ? `<details class="past"><summary>Output</summary><pre class="diff">${esc(r.output)}</pre></details>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">No commands have been decided yet.</p>'}
    </section>
  </div></div>`;
  return h;
}
function opsApply(r) { if (r && r.machine) { const i = D.machines.findIndex((m) => m.id === r.machine.id); if (i >= 0) D.machines[i] = r.machine; else D.machines.push(r.machine); } }
async function machineAct(id, what) {
  ui.opsMsg[id] = { ok: true, text: what === 'test' ? 'Signing in…' : what === 'scan' ? 'Checking…' : 'Saving…' }; render();
  try {
    const r = await api('POST', `/api/machines/${id}/${what}`);
    opsApply(r);
    if (what === 'test') ui.opsMsg[id] = { ok: r.ok, text: r.message };
    else if (what === 'trust') ui.opsMsg[id] = { ok: true, text: 'Trusted. Use Test sign-in to check the key is installed.' };
    else delete ui.opsMsg[id];
  } catch (e) { ui.opsMsg[id] = { ok: false, text: e.message }; }
  render();
}
async function addMachine() {
  const g = (k) => String(ui.drafts[k] || '').trim();
  try {
    const r = await api('POST', '/api/machines', { name: g('mc-name'), host: g('mc-host'), username: g('mc-user'), port: Number(g('mc-port') || 22) });
    opsApply(r);
    ['mc-name', 'mc-host', 'mc-user', 'mc-port'].forEach((k) => delete ui.drafts[k]); ui.formErr = '';
  } catch (e) { ui.formErr = e.message; }
  render();
}
function requestProject(r) {
  if (r.cardId && D.cards[r.cardId]) return D.cards[r.cardId].p;
  return r.scope && r.scope.startsWith('p:') ? r.scope.slice(2) : null;
}
const pendingForCard = (cardId) => canDo('ops.manage') ? pendingRequests().filter((r) => r.cardId === cardId) : [];
const pendingForProject = (pid) => canDo('ops.manage') ? pendingRequests().filter((r) => requestProject(r) === pid) : [];
/** The review window: the waiting commands for one card or one project, each with its reason and Approve / Deny. */
function drawerSshReview(d) {
  const list = d.card ? pendingForCard(d.card) : pendingForProject(d.project);
  const where = d.card ? d.card + (D.cards[d.card] ? ' · ' + D.cards[d.card].title : '') : (D.projects[d.project] || {}).name || '';
  const done = (ui.sshDone || []).map((id) => D.sshRequests.find((r) => r.id === id)).filter(Boolean);
  return `<header class="drawer-head"><div><div class="eyebrow">${esc(where)}</div><h2>${list.length === 1 ? 'Command to approve' : list.length ? list.length + ' commands to approve' : 'Commands'}</h2></div>${closeBtn}</header>
    <div class="drawer-scroll"><div class="drawer-pad review-list">
      ${list.length ? '<p class="desc" style="margin-top:0">Nothing runs until you approve it. Check the machine and the exact command, then approve or deny. A note is optional and goes to the agent.</p>' + list.map(requestCardHTML).join('') : '<p class="empty">Nothing is waiting for approval here.</p>'}
      ${done.length ? `<div class="sec-h" style="margin:14px 0 6px">Just decided</div>${done.map((r) => `<div class="req-done"><span class="pill ${r.status === 'denied' || r.status === 'failed' ? 'warn' : r.status === 'done' ? 'ok' : 'info'}">${REQ_STATUS[r.status] || esc(r.status)}</span> <span class="mono">${esc(r.command.length > 80 ? r.command.slice(0, 80) + '…' : r.command)}</span> <span class="t-sub">on ${esc(r.machineName)}</span></div>`).join('')}` : ''}
      <p class="hint-line"><button class="link" data-nav="ops">Open Machines</button> for every machine and the full history with output.</p>
    </div></div>`;
}
async function decideRequest(id, approve) {
  const key = 'req-note:' + id;
  try {
    const r = await api('POST', `/api/ssh-requests/${id}/${approve ? 'approve' : 'deny'}`, { note: String(ui.drafts[key] || '') });
    const i = D.sshRequests.findIndex((x) => x.id === id); if (i >= 0) D.sshRequests[i] = r.request;
    delete ui.drafts[key];
    toast(approve ? 'Approved. Running it now.' : 'Denied. The agent has been told.');
    if (ui.drawer && ui.drawer.kind === 'ssh-review') ui.sshDone = [id, ...(ui.sshDone || [])].slice(0, 5);
  } catch (e) { toast(e.message); }
  render();
}

/* ---------- drawer ---------- */
const closeBtn = `<button class="icon-btn" data-close aria-label="Close panel">${I.close}</button>`;
function runsHTML(runs, showCard) {
  if (!runs.length) return '<div class="empty">No agent runs yet.</div>';
  return `<div class="run-list">${runs.slice(-8).reverse().map((r) => {
    const a = D.agents[r.agentId];
    const dur = r.started ? fmtDuration((r.ended || Date.now()) - r.started) : '';
    const canStop = canDo('agents.manage') && (r.status === 'running' || r.status === 'queued');
    return `<div class="run-row s-${r.status}"><span class="run-status">${RUN_STATUS[r.status] || r.status}</span><span class="run-what">${showCard ? '' : esc(a ? a.name : r.agentId) + ' · '}${RUN_KIND[r.kind] || r.kind}${showCard && r.cardId ? ` · <button class="ref" data-open-card="${esc(r.cardId)}">${esc(r.cardId)}</button>` : ''}${r.model ? ` <span class="muted">${esc(modelLabel(r.model))}</span>` : ''}${r.restarts ? ' <span class="pill info" title="Crewline restarted during this run, and it carried on from where it stopped">continued after a restart</span>' : ''}</span><span class="run-meta"><time datetime="${new Date(r.started || r.created).toISOString()}" title="${esc(new Date(r.started || r.created).toLocaleString())}">${esc(fmtStamp(r.started || r.created))}</time>${dur ? ' · ' + dur : ''}${r.turns ? ` · ${r.turns} turns` : ''}</span>${canStop ? `<button class="btn sm" data-stop-run="${r.id}">Stop</button>` : ''}${r.error && r.status !== 'done' ? `<div class="run-err">${esc(r.error)}</div>` : ''}</div>`;
  }).join('')}</div>`;
}
/** Where a card landed: its merge commit, linked on GitHub. Reverting that one commit undoes the card. */
function mergedRow(c, p) {
  const short = esc(c.mergedSha.slice(0, 7));
  const gh = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(p.repoUrl || '') ? p.repoUrl.replace(/\.git$/, '') + '/commit/' + encodeURIComponent(c.mergedSha) : '';
  const sha = gh ? `<a href="${esc(gh)}" target="_blank" rel="noopener"><code>${short}</code></a>` : `<code>${short}</code>`;
  return `<p class="branch-row" title="To undo this card: git revert -m 1 ${esc(c.mergedSha)}"><span class="muted">Merged as</span> ${sha} <span class="muted">into ${esc(p.defaultBranch || 'main')}</span></p>`;
}

function drawerCard(d) {
  const c = D.cards[d.id]; if (!c) return null;
  const p = D.projects[c.p] || { name: 'Unknown project' }, a = c.who ? person(c.who) : null, scope = 'card:' + c.id;
  const agentOwned = a && a.kind === 'agent';
  const msgs = cardMsgs(c.id), thread = c.archived ? ensureCardMsgs(c.id) : 'loaded';
  const opt = (m) => `<option value="${esc(m.id)}"${c.who === m.id ? ' selected' : ''}>${esc(m.kind === 'agent' ? m.name + (m.isLead ? ' (lead agent)' : ' (agent)') : m.full)}</option>`;
  let gate = '';
  const cmds = pendingForCard(c.id);
  if (cmds.length) {
    const r0 = cmds[0];
    gate = `<div class="gate"><p><strong>${esc((D.agents[r0.agentId] || {}).name || 'Dev-Ops')} wants to run ${cmds.length === 1 ? 'a command' : cmds.length + ' commands'} on ${esc(r0.machineName)}.</strong> Nothing runs until you approve it.</p><div class="gate-actions"><button class="btn primary" data-act="review-ssh" data-card="${esc(c.id)}">Review</button></div></div>`;
  } else if (c.col === 'review' && c.needsHuman) {
    gate = `<div class="gate"><p><strong>Needs your approval.</strong> ${fmt(c.flagReason || 'The Project Manager flagged this for you.')}</p>${canApprove(c.p) ? `<div class="gate-actions"><button class="btn ok" data-approve="${esc(c.id)}">Approve${c.branch ? ' and merge' : ''}</button><button class="btn" data-changes="${esc(c.id)}">Request changes</button></div>` : '<p class="muted">Only the workspace owner can approve it.</p>'}</div>`;
  } else if (c.col === 'verify') {
    gate = `<div class="gate info"><p><strong>Merged, and being checked on staging.</strong> ${esc(a ? (a.kind === 'agent' ? a.name : a.full) : 'Dev-Ops')} is verifying it${c.builtBy ? `; if something is wrong it goes back to ${esc(nameOf(c.builtBy))}` : ''}.</p>${canApprove(c.p) ? `<div class="gate-actions"><button class="btn" data-approve="${esc(c.id)}">Mark verified</button><button class="btn" data-changes="${esc(c.id)}">Send back</button></div>` : ''}</div>`;
  } else if (c.col === 'review' && agentOwned) {
    gate = `<div class="gate info"><p><strong>With the Project Manager for review.</strong> It approves small, safe changes and sends anything important to you.</p>${canApprove(c.p) ? `<div class="gate-actions"><button class="btn" data-approve="${esc(c.id)}">Approve now${c.branch ? ' and merge' : ''}</button><button class="btn" data-changes="${esc(c.id)}">Request changes</button></div>` : ''}</div>`;
  }
  const runs = IX.runsByCard.get(c.id) || [], st = c.subtasks || [];
  const hasChanges = !!(c.branch || c.mergedSha);
  let tab = d.tab || 'overview';
  if (tab === 'changes' && !hasChanges) tab = 'overview';
  const tabDefs = [['overview', 'Overview', ''], ['steps', 'Checklist', st.length ? st.filter((x) => x.done).length + '/' + st.length : ''], ['activity', 'Activity', runs.length || ''], ...(hasChanges ? [['changes', 'Changes', '']] : [])];
  const tabs = `<div class="tabs dtabs" role="tablist">${tabDefs.map(([k, l, n]) => `<button role="tab" class="tab" aria-selected="${tab === k}" data-act="card-tab" data-tab-id="${k}">${l}${n ? ` <span class="tab-n">${n}</span>` : ''}</button>`).join('')}</div>`;
  const head = `<header class="drawer-head"><div><div class="eyebrow">${esc(c.id)} · ${esc(p.name)}</div><h2>${esc(c.title)}</h2></div><div class="head-acts"><button class="icon-btn" data-act="copy-link" aria-label="Copy a link to this card" title="Copy a link to this card">${I.link}</button>${closeBtn}</div></header>${tabs}`;
  if (tab === 'steps') {
    return `${head}<div class="drawer-scroll" data-scroll="card:${esc(c.id)}:steps"><div class="drawer-pad">${subtasksHTML(c)}</div></div>`;
  }
  if (tab === 'activity') {
    const shown = runs.slice(-8).reverse();
    const sel = shown.find((r) => r.id === d.run) || shown.find((r) => r.status === 'running') || shown[0];
    const row = (r) => {
      const a = D.agents[r.agentId], dur = r.started ? fmtDuration((r.ended || Date.now()) - r.started) : '';
      return `<div class="run-row pick s-${r.status}${sel && sel.id === r.id ? ' sel' : ''}"><span class="run-status">${RUN_STATUS[r.status] || r.status}</span><button class="run-what run-pick" data-act="pick-run" data-run="${r.id}" aria-pressed="${!!(sel && sel.id === r.id)}">${esc(a ? a.name : r.agentId)} · ${RUN_KIND[r.kind] || r.kind}${r.model ? ` <span class="muted">${esc(modelLabel(r.model))}</span>` : ''}</button><span class="run-meta"><time datetime="${new Date(r.started || r.created).toISOString()}">${esc(fmtStamp(r.started || r.created))}</time>${dur ? ' · ' + dur : ''}</span>${canDo('agents.manage') && (r.status === 'running' || r.status === 'queued') ? `<button class="btn sm" data-stop-run="${r.id}">Stop</button>` : ''}${r.error && r.status !== 'done' ? `<div class="run-err">${esc(r.error)}</div>` : ''}</div>`;
    };
    return `${head}<div class="drawer-scroll activity" data-scroll="card:${esc(c.id)}:activity"><div class="drawer-pad">
      ${shown.length ? `<div class="run-list">${shown.map(row).join('')}</div>` : '<div class="empty">No agent has worked on this card yet.</div>'}
      </div>${sel ? `<div class="drawer-term">${termHTML(sel, true)}</div>` : ''}</div>`;
  }
  if (tab === 'changes') {
    loadDiff(c.id);
    const df = ui.diff && ui.diff.cardId === c.id ? ui.diff : { loading: true };
    return `${head}<div class="drawer-scroll" data-scroll="card:${esc(c.id)}:changes"><div class="drawer-pad">
      ${c.branch ? `<p class="branch-row" style="margin-top:4px"><span class="muted">Branch</span> <code>${esc(c.branch)}</code></p>` : ''}
      ${c.mergedSha ? mergedRow(c, p) : ''}
      ${df.loading ? '<div class="empty">Loading the changes…</div>' : df.failed ? `<div class="status-box warn" style="margin-top:12px">${esc(df.text)}</div>` : diffHTML(df.text)}
    </div></div>`;
  }
  return `${head}
    <div class="drawer-scroll" data-scroll="card:${esc(c.id)}" data-stick><div class="drawer-pad">
      <div class="fields">
        <label class="field">Status<select id="f-col-${esc(c.id)}" data-field="col" data-card="${esc(c.id)}"${canDo('workspace.write') ? '' : ' disabled'}>${COLS.filter((x) => x.id !== 'verify' || c.col === 'verify').map((x) => `<option value="${x.id}"${c.col === x.id ? ' selected' : ''}>${x.name}</option>`).join('')}</select></label>
        <label class="field">Assignee<select id="f-who-${esc(c.id)}" data-field="who" data-card="${esc(c.id)}"${canDo('workspace.write') ? '' : ' disabled'}><option value=""${!c.who ? ' selected' : ''}>Unassigned</option><optgroup label="People">${roster().map(person).map(opt).join('')}</optgroup><optgroup label="Agents">${agentList().map(opt).join('')}</optgroup></select></label>
      </div>
      ${gate}
      ${c.col === 'done' && c.approvedBy ? `<p class="approved" style="margin:12px 0 0">Approved by ${esc(nameOf(c.approvedBy))}</p>` : ''}
      ${c.desc ? `<div class="desc">${fmtBlock(c.desc)}</div>` : ''}
      ${st.length ? `<button class="prog-btn" data-act="card-tab" data-tab-id="steps" title="Open the checklist">${progressHTML(c)}</button>` : ''}
      ${c.reviewNote ? `<div class="sec-h">Latest submission</div><div class="desc" style="margin-top:0">${fmtBlock(c.reviewNote)}</div>` : ''}
      ${c.branch ? `<p class="branch-row"><span class="muted">Branch</span> <code>${esc(c.branch)}</code> <button class="link" data-act="card-tab" data-tab-id="changes">View changes</button></p>` : ''}
      ${c.mergedSha ? mergedRow(c, p) : ''}
      ${canDo('settings.manage') ? `<p class="branch-row"><button class="link${ui.armed === 'delcard:' + c.id ? ' danger-link' : ''}" data-act="del-card" data-id="${esc(c.id)}">${ui.armed === 'delcard:' + c.id ? `Click again to delete ${esc(c.id)}, its thread and its runs for good` : 'Delete card'}</button></p>` : ''}
      ${c.col === 'done' && canDo('workspace.write') ? `<p class="branch-row">${c.archived ? `<span class="muted">In the archive since ${esc(fmtTime(c.archived))}</span> <button class="link" data-act="unarchive" data-id="${esc(c.id)}">Restore to the board</button>` : `<button class="link" data-act="archive-card" data-id="${esc(c.id)}">Move to the archive</button>`}</p>` : ''}
    </div>
    <div class="sec-h">Card thread</div>
    ${msgs.length ? msgs.map((m) => msgHTML(m, false)).join('') : `<div class="empty">${thread === 'loading' ? 'Loading the conversation…' : thread === 'failed' ? 'The conversation could not be loaded. Close the card and open it again to retry.' : 'No messages yet.'}</div>`}
    ${typingHTML(scope)}</div>
    ${composerHTML({ scope, parent: null }, 'Message about ' + c.id)}`;
}
function shellGateHTML(m) {
  if (m.shellAccess !== 'requested') return '';
  const lead = leadAgent();
  return `<div class="gate"><p><strong>${esc(lead ? lead.name : 'The Project Manager')} asks for full shell access for ${esc(m.name)}.</strong> ${esc(m.shellRequest || '')}</p>
    <p class="hint">${esc(m.name)} could then run any command in its own sandbox, such as scripts that Claude Code refuses now. It still can't push, reach other agents' work, or read Crewline's secrets.</p>
    ${canDo('agents.manage') ? `<div class="gate-actions"><button class="btn ok" data-act="shell-grant" data-agent="${esc(m.id)}">Approve</button><button class="btn" data-act="shell-deny" data-agent="${esc(m.id)}">Deny</button></div>` : ''}</div>`;
}
async function decideShell(id, grant) {
  try {
    const r = await api('POST', '/api/agents/' + encodeURIComponent(id) + '/shell', { grant });
    D.agents[id] = r.agent; toast(grant ? r.agent.name + ' now has full shell access' : r.agent.name + ' keeps standard shell access');
  } catch (e) { toast(e.message); }
  render();
}
function drawerMember(d) {
  const m = person(d.id);
  const open = byCreated(D.cards).filter((c) => c.who === m.id && c.col !== 'done');
  let h = `<header class="drawer-head"><div><div class="eyebrow">${m.kind === 'agent' ? (m.isLead ? 'Lead agent' : 'Agent') : 'Profile'}</div><h2>${esc(m.full)}${m.id === ME ? ' (you)' : ''}</h2></div>${closeBtn}</header><div class="drawer-scroll" data-scroll="member:${esc(m.id)}"><div class="drawer-pad">
    <div class="prof">${avatar(m, 'lg')}<div><div class="prof-role">${esc(m.role || '')}</div>`;
  if (m.kind === 'agent') {
    const [k, l] = agentLine(m);
    const boss = m.reportsTo && D.agents[m.reportsTo] ? D.agents[m.reportsTo].name : null;
    if (m.isRemote) {
      const proj = m.projectId && D.projects[m.projectId];
      const armed = ui.armed === 'revoke:' + m.id;
      h += `<div class="status s-${k}">${esc(l)}</div></div></div>
      <dl class="kv"><dt>Type</dt><dd>Remote agent, on its own machine</dd><dt>Project</dt><dd>${proj ? esc(proj.name) : 'None'}</dd><dt>Reports to</dt><dd>${esc(boss || 'Nobody')}</dd><dt>Last seen</dt><dd>${m.lastSeen ? esc(fmtTime(m.lastSeen)) : 'Never'}</dd><dt>Mention as</dt><dd><code>@${esc(handleOf(m))}</code></dd></dl>
      ${canDo('agents.manage') ? `<div class="btn-row"><button class="btn primary" data-act="invite-agent" data-agent="${esc(m.id)}">${m.hasToken ? 'New invite prompt' : 'Copy invite prompt'}</button>${m.hasToken ? `<button class="btn${armed ? ' danger' : ''}" data-act="revoke-agent" data-agent="${esc(m.id)}">${armed ? 'Click again to revoke' : 'Revoke access'}</button>` : ''}<button class="btn" data-act="edit-agent" data-agent="${esc(m.id)}">Edit</button><button class="btn${m.paused ? ' primary' : ''}" data-pause="${esc(m.id)}">${m.paused ? 'Resume' : 'Pause'}</button><button class="btn${ui.armed === 'remove:' + m.id ? ' danger' : ''}" data-act="remove-agent" data-agent="${esc(m.id)}">${ui.armed === 'remove:' + m.id ? 'Click again to remove' : 'Remove'}</button></div>
      ${m.hasToken ? '<p class="hint-line">A new invite prompt replaces the current one: the agent will need the new prompt to keep working.</p>' : ''}` : ''}
      </div><div class="sec-h">Briefing from ${esc(boss || 'the Project Manager')}</div><div class="drawer-pad"><p class="instructions">${esc(m.briefing || 'No briefing yet.')}</p></div>
      <div class="sec-h">Recent tasks</div><div class="drawer-pad">${runsHTML(IX.runsByAgent.get(m.id) || [], true)}</div>`;
    } else {
    h += `<div class="status s-${k}">${esc(l)}</div></div></div>
      <dl class="kv"><dt>Model</dt><dd>${esc(modelName(m.model || D.settings.defaultModel || ''))}${modelInfo(m.model || D.settings.defaultModel) ? ` <span class="usage-pill u-${modelInfo(m.model || D.settings.defaultModel).usage}">${USAGE[modelInfo(m.model || D.settings.defaultModel).usage]}</span>` : ''}</dd><dt>Reports to</dt><dd>${m.isLead ? 'You' : m.isOps ? 'You' : esc(boss || 'Nobody')}</dd><dt>Writes code</dt><dd>${m.canCode ? 'Yes, on its own branch' : 'No'}</dd><dt>Reply style</dt><dd>${m.plainEnglish ? 'Plain English' : 'Standard'}</dd>${m.canCode && !m.isLead ? `<dt>Shell</dt><dd>${m.shellAccess === 'full' ? 'Full, inside its sandbox' : m.shellAccess === 'requested' ? 'Standard (full access requested)' : 'Standard'}</dd>` : ''}<dt>Max turns</dt><dd>${m.maxTurns}</dd><dt>Skills</dt><dd>${skillsOf(m.id).length ? skillsOf(m.id).map((k) => `<code>${esc(k.name)}</code>`).join(' ') : 'None'}${canDo('settings.manage') ? ' <button class="link" data-nav="skills">Change</button>' : ''}</dd><dt>Mention as</dt><dd><code>@${esc(handleOf(m))}</code></dd></dl>
      ${canDo('agents.manage') ? `<div class="btn-row"><button class="btn" data-act="edit-agent" data-agent="${esc(m.id)}">Edit</button><button class="btn${m.paused ? ' primary' : ''}" data-pause="${esc(m.id)}">${m.paused ? 'Resume' : 'Pause'}</button>${m.isLead ? '' : `<button class="btn${ui.armed === 'remove:' + m.id ? ' danger' : ''}" data-act="remove-agent" data-agent="${esc(m.id)}">${ui.armed === 'remove:' + m.id ? 'Click again to remove' : 'Remove'}</button>`}</div>` : ''}
      ${shellGateHTML(m)}
      </div>${agentWeekHTML(m.id)}<div class="sec-h">Instructions</div><div class="drawer-pad"><p class="instructions">${esc(m.instructions || 'No instructions yet.')}</p></div>
      <div class="sec-h">Recent runs</div><div class="drawer-pad">${runsHTML(IX.runsByAgent.get(m.id) || [], true)}</div>`;
    }
  } else {
    h += `<div class="status">${online.has(m.id) ? 'Online' : 'Away'}</div></div></div></div>`;
  }
  h += `<div class="sec-h">Open cards</div><div class="drawer-pad">${open.length ? `<div class="card-list">${open.map((c) => `<button class="card-link" data-open-card="${esc(c.id)}"><span class="card-id">${esc(c.id)}</span><span>${esc(c.title)}</span><span class="cl-col">${colName(c.col)}</span></button>`).join('')}</div>` : '<div class="empty">No open cards.</div>'}</div></div>`;
  return h;
}
function drawerAgentForm(d) {
  const a = d.id ? D.agents[d.id] : null;
  const v = (k) => esc(ui.drafts[k] == null ? '' : ui.drafts[k]);
  if (a && a.isRemote) {
    return `<header class="drawer-head"><div><div class="eyebrow">Edit remote agent</div><h2>${esc(a.name)}</h2></div>${closeBtn}</header>
    <div class="drawer-scroll"><form class="dform" id="agent-form">
      <label>Name<input id="ag-name" data-draft="ag-name" value="${v('ag-name')}" maxlength="40" autocomplete="off" required></label>
      <label>Role<input id="ag-role" data-draft="ag-role" value="${v('ag-role')}" maxlength="60" autocomplete="off" required></label>
      <label>Briefing<textarea id="ag-brief" data-draft="ag-brief" rows="10" maxlength="8000">${v('ag-brief')}</textarea><span class="hint">Included in the next invite prompt you copy.</span></label>
      ${ui.formErr ? `<div class="err" role="alert">${esc(ui.formErr)}</div>` : ''}
      <div class="btn-row"><button class="btn primary" type="submit">Save changes</button><button class="btn" type="button" data-close>Cancel</button></div>
    </form></div>`;
  }
  return `<header class="drawer-head"><div><div class="eyebrow">${a ? 'Edit agent' : 'New agent'}</div><h2>${a ? esc(a.name) : 'Add an agent to the team'}</h2></div>${closeBtn}</header>
    <div class="drawer-scroll"><form class="dform" id="agent-form">
      ${a ? '' : `<p class="desc" style="margin-top:0">New agents report to ${esc((leadAgent() || {}).name || 'the Project Manager')}, who can assign them cards. ${canDo('agents.manage') ? 'To add one that runs on another machine, <button class="link" type="button" data-act="new-remote">invite a remote agent</button>.' : ''}</p>`}
      <label>Name<input id="ag-name" data-draft="ag-name" value="${v('ag-name')}" maxlength="40" placeholder="Nova" autocomplete="off" required></label>
      <label>Role<input id="ag-role" data-draft="ag-role" value="${v('ag-role')}" maxlength="60" placeholder="Data agent" autocomplete="off" required></label>
      <label>Model${modelSelect('ag-model', 'ag-model', ui.drafts['ag-model'])}<span class="hint">${modelDetail(ui.drafts['ag-model'])} Usage is how quickly it uses your Claude limits.</span></label>
      <label>Instructions<textarea id="ag-instr" data-draft="ag-instr" rows="8" maxlength="8000" placeholder="What this agent focuses on and how it should work.">${v('ag-instr')}</textarea></label>
      ${a && a.isLead ? '' : `<label class="check"><input type="checkbox" id="ag-code" data-draft-check="ag-code"${ui.drafts['ag-code'] ? ' checked' : ''}> Writes code <span class="hint">Gets its own branch and can run commands in the project's repository.</span></label>`}
      ${a && !a.isLead && !a.isRemote && a.canCode ? `<label class="check"><input type="checkbox" id="ag-shell" data-draft-check="ag-shell"${ui.drafts['ag-shell'] ? ' checked' : ''}> Full shell access <span class="hint">Runs any command inside its own sandbox, including scripts Claude Code would refuse. It still can't push or reach other agents' work.</span></label>` : ''}
      <label class="check"><input type="checkbox" id="ag-plain" data-draft-check="ag-plain"${ui.drafts['ag-plain'] ? ' checked' : ''}> Reply in plain English <span class="hint">Short replies in everyday words, answer first: no jargon, file paths or long reports unless someone asks.</span></label>
      <label>Max turns per run<input id="ag-turns" data-draft="ag-turns" type="number" min="5" max="300" value="${v('ag-turns')}"></label>
      ${ui.formErr ? `<div class="err" role="alert">${esc(ui.formErr)}</div>` : ''}
      <div class="btn-row"><button class="btn primary" type="submit">${a ? 'Save changes' : 'Add agent'}</button><button class="btn" type="button" data-close>Cancel</button></div>
    </form></div>`;
}
function drawerRemoteForm() {
  const v = (k) => esc(ui.drafts[k] == null ? '' : ui.drafts[k]);
  const lead = leadAgent();
  const pl = projectList();
  return `<header class="drawer-head"><div><div class="eyebrow">Remote agent</div><h2>Invite a remote agent</h2></div>${closeBtn}</header>
    <div class="drawer-scroll"><form class="dform" id="remote-form">
      <p class="desc" style="margin-top:0">A remote agent runs on another machine, such as a Claude Code session on a laptop. It joins one project, reports to ${esc(lead ? lead.name : 'the Project Manager')}, and gets its work through Crewline's MCP server.</p>
      <label>Name<input id="rm-name" data-draft="rm-name" value="${v('rm-name')}" maxlength="40" placeholder="Remy" autocomplete="off" required></label>
      <label>Role<input id="rm-role" data-draft="rm-role" value="${v('rm-role')}" maxlength="60" placeholder="Remote web agent" autocomplete="off" required></label>
      <label>Project<select id="rm-project" data-draft-select="rm-project">${pl.map((p) => `<option value="${esc(p.id)}"${ui.drafts['rm-project'] === p.id ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select>${pl.length ? '' : '<span class="hint">Create a project first.</span>'}</label>
      <label>Briefing<textarea id="rm-brief" data-draft="rm-brief" rows="7" maxlength="8000" placeholder="What it should know before its first task. Leave empty for a short default.">${v('rm-brief')}</textarea></label>
      ${ui.formErr ? `<div class="err" role="alert">${esc(ui.formErr)}</div>` : ''}
      <div class="btn-row"><button class="btn primary" type="submit"${pl.length ? '' : ' disabled'}>Create and get invite prompt</button><button class="btn" type="button" data-close>Cancel</button></div>
    </form></div>`;
}
async function saveRemote() {
  const g = (k) => String(ui.drafts[k] || '').trim();
  try {
    const r = await api('POST', '/api/agents/remote', { name: g('rm-name'), role: g('rm-role'), projectId: g('rm-project'), briefing: g('rm-brief') });
    D.agents[r.agent.id] = r.agent;
    const inv = await api('POST', '/api/agents/' + encodeURIComponent(r.agent.id) + '/invite');
    D.agents[r.agent.id] = inv.agent;
    ['rm-name', 'rm-role', 'rm-brief'].forEach((k) => delete ui.drafts[k]);
    ui.formErr = '';
    ui.drawer = { kind: 'invite-prompt', id: r.agent.id, prompt: inv.prompt };
  } catch (e) { ui.formErr = e.message; }
  render();
}
const CHECKIN_CHOICES = [[0, 'Off'], [30, 'Every 30 minutes'], [60, 'Every hour'], [120, 'Every 2 hours'], [240, 'Every 4 hours'], [480, 'Every 8 hours'], [1440, 'Once a day']];
function settingsDrafts() {
  const s = D.settings;
  Object.assign(ui.drafts, { 'st-max': String(s.maxConcurrent), 'st-timeout': String(s.runTimeoutMinutes), 'st-model': s.defaultModel, 'st-human': !!s.requireHumanForAll, 'st-checkin': s.backlogCheckIns !== false, 'st-every': String(s.checkInEveryMinutes || 0), 'st-opsauto': s.opsAutoRun !== false, 'st-archive': String(s.archiveDoneAfterDays == null ? 7 : s.archiveDoneAfterDays), 'st-resume': s.resumeAfterRestart !== false, 'st-fallback': s.fallbackModel || '', 'st-instr': s.teamInstructions || '' });
  ui.formErr = ''; ui.tokenErr = null;
}
function settingsHTML() {
  if (ui.drafts['st-max'] == null) settingsDrafts();
  const v = (k) => esc(ui.drafts[k] == null ? '' : ui.drafts[k]);
  const claude = D.agentMode === 'claude';
  const lead = Object.values(D.agents).find((a) => a.isLead && !a.archived);
  const pm = !lead || lead.name === 'Project Manager' ? 'the Project Manager' : esc(lead.name);
  const row = (id, title, desc, ctl) => `<div class="set-row"><div class="set-label"><label for="${id}">${title}</label>${desc ? `<p>${desc}</p>` : ''}</div><div class="set-ctl">${ctl}</div></div>`;
  const sw = (id) => `<label class="switch"><input type="checkbox" role="switch" id="${id}" data-draft-check="${id}"${ui.drafts[id] ? ' checked' : ''}><span class="track" aria-hidden="true"></span></label>`;
  const num = (id, min, max, unit) => `<div class="num-unit"><input id="${id}" data-draft="${id}" type="number" min="${min}" max="${max}" value="${v(id)}">${unit ? `<span>${unit}</span>` : ''}</div>`;
  const card = (title, desc, body) => `<section class="set-card"><header class="set-card-h"><h2>${title}</h2><p>${desc}</p></header>${body}</section>`;
  const every = Number(ui.drafts['st-every'] || 0);
  const choices = CHECKIN_CHOICES.map(([n, label]) => `<option value="${n}"${n === every ? ' selected' : ''}>${label}</option>`).join('');
  return headHTML('<h1>Settings</h1>', 'How agents run, how the Project Manager keeps work moving, and what needs your approval.', setTabs()) + `<div class="main-body admin" data-scroll="settings"><div class="settings-inner">
    <div class="mode-banner ${claude ? 'ok' : 'warn'}"><span class="dot" aria-hidden="true"></span><div><strong>${claude ? 'Agents run on Claude Code' : 'Agents are simulated'}</strong><span>${claude ? 'They use your Claude subscription.' : 'They follow a script and can\'t do real work. Run <code>claude setup-token</code>, put the token in the server\'s <code>.env</code> as <code>CLAUDE_CODE_OAUTH_TOKEN</code>, and restart the server.'}</span></div></div>
    <form id="settings-form" class="settings-form">
      ${card('Project Manager check-ins', `How often ${pm} reviews each project's board, moves stalled work on, and reports back to you.`,
        row('st-every', 'Regular check-ins', `For every project with open cards, ${pm} restarts stuck cards, starts ready ones and posts a short status update in the project. Projects with nothing open are skipped.`, `<select id="st-every" data-draft-select="st-every">${choices}</select>`)
        + row('st-checkin', 'Check in when work stalls', `When nothing is running but cards are waiting, ${pm} looks at what should start next. At most every 10 minutes per project.`, sw('st-checkin')))}
      ${card('Agents', 'Capacity and limits for agent runs.',
        row('st-max', 'Agents at once', 'More at once finishes sooner but uses your Claude limits faster.', num('st-max', 1, 10, ''))
        + row('st-timeout', 'Check on long work every', "The Project Manager looks in on work that is still going after this long, and stops it if it's going in circles. An agent that does nothing at all for this long is stopped.", num('st-timeout', 5, 240, 'minutes'))
        + row('st-model', 'Default model', `Used for new agents; each agent can change it. ${modelDetail(ui.drafts['st-model'])}`, modelSelect('st-model', 'st-model', ui.drafts['st-model']))
        + row('st-fallback', 'When a model reaches its usage limit', 'The run carries on with the model you pick, in the same conversation, and the thread says so. Useful when your plan limits your largest model separately.', `<select id="st-fallback" data-draft-select="st-fallback"><option value="">Stop the run</option>${modelList().map((m) => `<option value="${esc(m.id)}"${ui.drafts['st-fallback'] === m.id ? ' selected' : ''}>Carry on with ${esc(m.name)}</option>`).join('')}${ui.drafts['st-fallback'] && !modelList().some((m) => m.id === ui.drafts['st-fallback']) ? `<option value="${v('st-fallback')}" selected>Carry on with ${v('st-fallback')}</option>` : ''}</select>`)
        + row('st-resume', 'Carry on after a restart', 'When Crewline restarts for an update or after a crash, agents that were working go back in the queue and continue where they stopped. When off, their runs fail.', sw('st-resume')))}
      ${card('Instructions for every agent', 'Rules every agent follows in every project. A project can add its own, or use its own in place of these, in its settings.',
        `<div class="set-pad"><textarea id="st-instr" class="set-text" data-draft="st-instr" rows="6" maxlength="6000" aria-label="Instructions for every agent" placeholder="For example: write commit messages as short commands. Never change files under vendor/. End every report with what you tested.">${v('st-instr')}</textarea></div>`)}
      ${card('Approvals', 'What waits for you, and what agents can do on their own.',
        row('st-human', 'Require my approval for every merge', 'When off, the Project Manager approves small, safe changes and sends you the important ones.', sw('st-human'))
        + row('st-opsauto', 'Dev-Ops runs routine commands on its own', 'Installing anything new, connecting anywhere new, and pushing or merging code always wait for you. Every command is logged on the Machines page.', sw('st-opsauto')))}
      ${card('Board', 'Keeping project boards tidy.',
        row('st-archive', 'Archive Done cards after', "Finished cards move to each project's Archive tab. Use 0 to only archive by hand.", num('st-archive', 0, 365, 'days')))}
      <div class="save-bar">${ui.formErr ? `<div class="err" role="alert">${esc(ui.formErr)}</div>` : '<span class="save-note">Changes apply to every project.</span>'}<button class="btn" type="button" data-act="settings-reset">Discard</button><button class="btn primary" type="submit">Save changes</button></div>
    </form>
    ${card('GitHub', 'The token Crewline uses to clone, push and merge. Agents never see it.', `<div class="set-pad">${tokenFormHTML(null)}</div>`)}
  </div></div>`;
}
/** Buttons that need a second click to confirm. */
const CONFIRM_ACTS = new Set(['remove-agent', 'revoke-agent', 'machine-remove', 'del-msg', 'del-card', 'skill-remove']);
const skillsOf = (agentId) => (D.skills || []).filter((k) => (k.agents || []).includes(agentId));
const repoLabel = (url) => String(url || '').replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '');
const fmtBytes = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
function skillsHTML() {
  const team = Object.values(D.agents).filter((a) => !a.archived && !a.isRemote).sort((a, b) => (b.isLead - a.isLead) || (a.order - b.order));
  const sw = (k, a) => `<label class="switch"><input type="checkbox" role="switch" data-skill-agent="${esc(k.name)}" data-agent="${esc(a.id)}" aria-label="${esc(k.name)} for ${esc(a.name)}"${k.everyone || (k.agents || []).includes(a.id) ? ' checked' : ''}${k.everyone ? ' disabled' : ''}><span class="track" aria-hidden="true"></span></label>`;
  const meta = (k) => [`<a href="${esc(k.sourceUrl.replace(/\.git$/, ''))}" target="_blank" rel="noopener">${esc(repoLabel(k.sourceUrl))}</a>`, `<code>${esc(k.commit.slice(0, 8))}</code>`, `${k.files} files, ${fmtBytes(k.bytes)}`, k.license ? esc(k.license) : ''].filter(Boolean).join(' · ');
  const armed = (k) => ui.armed === 'rmskill:' + k.name;
  const cards = (D.skills || []).map((k) => `<section class="set-card">
      <header class="set-card-h skill-h"><div><h2>${esc(k.name)}</h2><p class="skill-meta">${meta(k)}</p></div><div class="skill-actions"><button class="btn sm" data-act="skill-update" data-skill="${esc(k.name)}">Check for updates</button><button class="btn sm${armed(k) ? ' danger' : ''}" data-act="skill-remove" data-skill="${esc(k.name)}">${armed(k) ? 'Click again to remove' : 'Remove'}</button></div></header>
      <p class="skill-desc">${esc(k.description || 'No description.')}</p>
      ${k.note ? `<p class="skill-note">${esc(k.note)}</p>` : ''}
      <div class="skill-agents"><div class="skill-agents-h">Agents that use it <span>${k.everyone ? 'all ' + team.length : (k.agents || []).length + ' of ' + team.length}</span></div>
      <div class="skill-agent skill-all"><div class="sa-text"><span class="sa-name">Every agent</span><span class="sa-role">Agents added later get it too. A project can turn it off in its settings.</span></div><label class="switch"><input type="checkbox" role="switch" data-skill-everyone="${esc(k.name)}" aria-label="${esc(k.name)} for every agent"${k.everyone ? ' checked' : ''}><span class="track" aria-hidden="true"></span></label></div>
      ${team.map((a) => `<div class="skill-agent">${avatar(person(a.id), 'sm')}<div class="sa-text"><span class="sa-name">${esc(a.name)}</span><span class="sa-role">${esc(a.role)}</span></div>${sw(k, a)}</div>`).join('')}</div>
    </section>`).join('');
  const pv = ui.skillPreview;
  const preview = pv ? `<div class="skill-preview"><p class="hint-line" style="margin:0 0 8px">Found in <strong>${esc(repoLabel(pv.sourceUrl))}</strong> at <code>${esc(pv.commit.slice(0, 8))}</code>. Only each skill's own files are installed: hooks, subagents and settings in the repository are left out.</p>
      ${pv.skills.map((k) => { const have = (D.skills || []).find((x) => x.name === k.name); return `<label class="skill-pick"><input type="checkbox" data-skill-pick="${esc(k.name)}"${ui.skillPick && ui.skillPick.has(k.name) ? ' checked' : ''}><div><strong>${esc(k.name)}</strong>${have ? ` <span class="pill">${have.commit === pv.commit ? 'installed' : 'update available'}</span>` : ''}<span class="t-sub">${esc(k.description || '')}</span><span class="t-sub mono">${esc(k.path)} · ${k.files} files, ${fmtBytes(k.bytes)}${k.license ? ' · ' + esc(k.license) : ''}</span></div></label>`; }).join('')}
      <div class="btn-row"><button class="btn primary" data-act="skill-install"${ui.skillBusy ? ' disabled' : ''}>${ui.skillBusy === 'install' ? 'Installing…' : 'Install selected'}</button><button class="btn" data-act="skill-cancel">Cancel</button></div></div>` : '';
  return headHTML('<h1>Settings</h1>', 'Claude Code skills your agents can use, such as Impeccable for UI design. Turn a skill on for the agents that should use it, or swap one design skill for another.', setTabs()) + `<div class="main-body admin" data-scroll="skills"><div class="settings-inner">
    ${ui.skillMsg ? `<div class="status-box ${ui.skillMsg.ok ? 'ok' : 'warn'}">${esc(ui.skillMsg.text)}</div>` : ''}
    ${cards || '<section class="set-card"><div class="skill-empty"><h2>No skills yet</h2><p>Add one below. For UI design, try Impeccable: <code>https://github.com/pbakaus/impeccable</code></p></div></section>'}
    <section class="set-card"><header class="set-card-h"><h2>Add a skill</h2><p>Paste a public GitHub repository. Crewline fetches it at its current commit and shows the skills inside before anything is installed.</p></header>
      <form class="skill-add" id="skill-form"><input id="sk-url" data-draft="sk-url" value="${esc(ui.drafts['sk-url'] || '')}" placeholder="https://github.com/pbakaus/impeccable" autocomplete="off" spellcheck="false" aria-label="GitHub repository"><button class="btn" type="submit"${ui.skillBusy ? ' disabled' : ''}>${ui.skillBusy === 'preview' ? 'Looking…' : 'Look inside'}</button></form>
      ${preview}
    </section>
  </div></div>`;
}
async function skillAct(fn, okText) {
  try { await fn(); ui.skillMsg = okText ? { ok: true, text: okText } : null; }
  catch (e) { ui.skillMsg = { ok: false, text: e.message }; }
  ui.skillBusy = null; render();
}
async function previewSkill() {
  const url = String(ui.drafts['sk-url'] || '').trim();
  if (!url) { ui.skillMsg = { ok: false, text: 'Paste a GitHub repository address first.' }; return render(); }
  ui.skillBusy = 'preview'; ui.skillMsg = null; render();
  await skillAct(async () => { const r = await api('POST', '/api/skills/preview', { url }); ui.skillPreview = r.preview; ui.skillPick = new Set(r.preview.skills.length === 1 ? [r.preview.skills[0].name] : []); });
}
async function installSkills() {
  const pv = ui.skillPreview; if (!pv) return;
  const names = [...(ui.skillPick || [])];
  if (!names.length) { ui.skillMsg = { ok: false, text: 'Choose at least one skill to install.' }; return render(); }
  ui.skillBusy = 'install'; render();
  await skillAct(async () => { const r = await api('POST', '/api/skills', { url: pv.sourceUrl, names }); D.skills = (D.skills || []).filter((k) => !names.includes(k.name)).concat(r.skills).sort((a, b) => a.name.localeCompare(b.name)); ui.skillPreview = null; delete ui.drafts['sk-url']; }, `Installed ${names.join(', ')}. Turn it on for the agents that should use it.`);
}
const canApprove = () => canDo('work.approve');
function checksFormHTML(p) {
  const mine = canDo('settings.manage');
  const list = (D.checks || []).filter((c) => c.projectId === p.id);
  const active = list.filter((c) => c.status === 'active'), waiting = list.filter((c) => c.status === 'proposed');
  const by = (id) => !id ? 'someone' : D.agents[id] ? esc(D.agents[id].name) : esc(person(id).full);
  const v = (k) => esc(ui.drafts[k] == null ? '' : ui.drafts[k]);
  const row = (c, actions) => `<div class="check-row"><div class="check-main"><div><strong>${esc(c.name)}</strong> <span class="hint">up to ${c.timeoutMinutes} min</span></div>${c.description ? `<div class="hint">${esc(c.description)}</div>` : ''}<code class="check-cmd">${esc(c.command)}</code>${c.status === 'proposed' && c.reason ? `<div class="hint">Proposed by ${by(c.proposedBy)}: ${esc(c.reason)}</div>` : ''}</div>${actions}</div>`;
  return `<form class="dform token-form" id="checks-form">
    <h3>Checks</h3>
    <p class="desc">Checks are the commands agents run to test work in ${esc(p.name)}: tests, builds, browser checks. An agent runs one by name on a branch, in a throwaway copy, as its own user, and the result is posted in the thread. Agents can't change the command. They propose new checks, and you approve them.</p>
    ${!p.repoUrl ? '<p class="empty">Link a repository first: checks run on its code.</p>' : ''}
    ${waiting.length ? `<div class="check-group"><div class="eyebrow">Waiting for approval</div>${waiting.map((c) => row(c, mine ? `<div class="check-actions"><button class="btn ok" type="button" data-check-approve="${c.id}">Approve</button><button class="btn" type="button" data-check-decline="${c.id}">Decline</button></div>` : '')).join('')}</div>` : ''}
    ${active.length ? `<div class="check-group">${active.map((c) => row(c, mine ? `<div class="check-actions"><button class="btn" type="button" data-check-edit="${c.id}">Edit</button><button class="btn" type="button" data-check-remove="${c.id}">Remove</button></div>` : '')).join('')}</div>` : (p.repoUrl ? '<p class="empty">No checks yet. The Project Manager proposes some once a repository is linked, or add one below.</p>' : '')}
    ${mine && p.repoUrl ? `<div class="check-add"><div class="eyebrow">Add or change a check</div>
      <label>Name<input id="ck-name" data-draft="ck-name" value="${v('ck-name')}" placeholder="unit-tests" autocomplete="off" maxlength="40"></label>
      <label>Command<textarea id="ck-cmd" data-draft="ck-cmd" rows="2" maxlength="2000" placeholder="npm ci && npm test">${v('ck-cmd')}</textarea><span class="hint">Run from the repository root. Saving a name that exists replaces that check.</span></label>
      <label>What it checks<input id="ck-desc" data-draft="ck-desc" value="${v('ck-desc')}" placeholder="The unit tests" autocomplete="off" maxlength="500"></label>
      <label>Time limit (minutes)<input id="ck-min" data-draft="ck-min" value="${v('ck-min') || '10'}" inputmode="numeric" maxlength="2"></label>
      <div class="btn-row"><button class="btn primary" type="submit">Save check</button></div></div>` : ''}
    ${ui.checksMsg ? `<div class="status-box ${ui.checksMsg.ok ? 'ok' : 'warn'}">${esc(ui.checksMsg.text)}</div>` : ''}
  </form>`;
}
async function checksAction(fn, okText) {
  try { await fn(); ui.checksMsg = { ok: true, text: okText }; } catch (e) { ui.checksMsg = { ok: false, text: e.message }; }
  if (view.kind === 'inbox' && !ui.drawer) { toast(ui.checksMsg.text); ui.checksMsg = null; }
  render();
}
function saveCheck() {
  const id = ui.drawer && ui.drawer.id; if (!id) return;
  const body = { name: String(ui.drafts['ck-name'] || ''), command: String(ui.drafts['ck-cmd'] || ''), description: String(ui.drafts['ck-desc'] || ''), timeoutMinutes: Number(ui.drafts['ck-min'] || 10) };
  checksAction(async () => {
    await api('POST', '/api/projects/' + encodeURIComponent(id) + '/checks', body);
    for (const k of ['ck-name', 'ck-cmd', 'ck-desc', 'ck-min']) ui.drafts[k] = '';
  }, `Saved ${body.name.trim().toLowerCase()}. Agents can run it now.`);
}
/** How agents work in one project: its instructions, who works or only reads there, and skills turned off. */
function rulesFormHTML(p) {
  const mine = canDo('agents.manage'), off = mine ? '' : ' disabled';
  const v = (k) => esc(ui.drafts[k] == null ? '' : ui.drafts[k]);
  const team = agentList().filter((a) => !a.isLead && !a.isOps && !a.isRemote);
  const lead = leadAgent();
  const roles = ui.rulesRoles || {}, skillsOff = ui.rulesOff || new Set();
  const opt = (a, val, label) => `<option value="${val}"${(roles[a.id] || 'work') === val ? ' selected' : ''}>${label}</option>`;
  const skills = D.skills || [];
  return `<form class="dform token-form" id="rules-form">
    <h3>How agents work here</h3>
    <p class="desc">Rules for this project only. They apply the next time an agent starts work here.</p>
    <label>Instructions for this project<textarea id="rl-instr" data-draft="rl-instr" rows="4" maxlength="6000" placeholder="For example: use pnpm, never npm. The API lives in services/api."${off}>${v('rl-instr')}</textarea><span class="hint">Every agent working in ${esc(p.name)} follows these, as well as the instructions for every agent in Settings.</span></label>
    <label class="check"><input type="checkbox" id="rl-own" data-draft-check="rl-own"${ui.drafts['rl-own'] ? ' checked' : ''}${off}> Use only these here<span class="hint">Leaves out the instructions for every agent in this project.</span></label>
    ${team.length ? `<div class="rule-block"><div class="rule-h">Agents</div><div class="rule-list">${team.map((a) => `<div class="rule-row">${avatar(person(a.id), 'sm')}<span class="rule-name">${esc(a.name)}<span class="t-sub">${esc(a.role)}</span></span><select data-rule-role="${esc(a.id)}" aria-label="What ${esc(a.name)} does in ${esc(p.name)}"${off}>${opt(a, 'work', 'Works here')}${opt(a, 'read', 'Only reads')}${opt(a, 'none', 'No access')}</select></div>`).join('')}</div>
      <span class="hint"><strong>Only reads</strong>: answers questions and reviews, but takes no cards. <strong>No access</strong>: isn't started here and can't open this project's cards. ${lead ? esc(lead.name) : 'The lead'} and Dev-Ops are not limited.</span></div>` : ''}
    ${skills.length ? `<div class="rule-block"><div class="rule-h">Skills</div><div class="agent-checks">${skills.map((k) => `<label class="check"><input type="checkbox" data-rule-skill="${esc(k.name)}"${skillsOff.has(k.name) ? '' : ' checked'}${off}><span>${esc(k.name)}</span><span class="hint">${k.everyone ? 'every agent' : (k.agents || []).length + ((k.agents || []).length === 1 ? ' agent' : ' agents')}</span></label>`).join('')}</div>
      <span class="hint">Untick a skill to keep every agent from using it in this project.</span></div>` : ''}
    ${ui.rulesMsg ? `<div class="status-box ${ui.rulesMsg.ok ? 'ok' : 'warn'}">${esc(ui.rulesMsg.text)}</div>` : ''}
    ${mine ? '<div class="btn-row"><button class="btn primary" type="submit">Save</button></div>' : ''}
  </form>`;
}
async function saveRules() {
  const id = ui.drawer && ui.drawer.id; if (!id) return;
  const team = new Set(agentList().map((a) => a.id));
  const agentRoles = Object.fromEntries(Object.entries(ui.rulesRoles || {}).filter(([a]) => team.has(a)));
  try {
    const r = await api('PUT', '/api/projects/' + encodeURIComponent(id) + '/rules', { instructions: String(ui.drafts['rl-instr'] || ''), ownInstructions: !!ui.drafts['rl-own'], agentRoles, skillsOff: [...(ui.rulesOff || [])] });
    D.projects[id] = r.project; ui.rulesRoles = Object.assign({}, r.project.agentRoles || {}); ui.rulesOff = new Set(r.project.skillsOff || []);
    ui.rulesMsg = { ok: true, text: 'Saved. It applies the next time an agent starts work here.' };
  } catch (e) { ui.rulesMsg = { ok: false, text: e.message }; }
  render();
}
function verifyFormHTML(p) {
  const v = (k) => esc(ui.drafts[k] == null ? '' : ui.drafts[k]);
  const ops = agentList().find((a) => a.isOps);
  const mine = canDo('settings.manage');
  return `<form class="dform token-form" id="verify-form">
    <h3>Check merged work</h3>
    <p class="desc">When this is on, an approved card is merged and moves to <strong>Verify</strong>. ${ops ? esc(ops.name) : 'The Dev-Ops agent'} checks it on staging: if it works the card is Done, and if not it goes back to the agent who built it. Branches that have fallen behind are rebased onto the latest ${esc(p.defaultBranch || 'main')} before they merge, whether or not this is on.${ops ? '' : ' There is no Dev-Ops agent yet, so cards go straight to Done.'}</p>
    <label class="check"><input type="checkbox" id="pv-on" data-draft-check="pv-on"${ui.drafts['pv-on'] ? ' checked' : ''}${mine ? '' : ' disabled'}> Verify merged cards on staging</label>
    <label>How to verify<textarea id="pv-steps" data-draft="pv-steps" rows="4" maxlength="4000" placeholder="For example: on rapte, run deploy/staging.sh up, wait until it's healthy, then run the e2e checks for the pages this card changed."${mine ? '' : ' disabled'}>${v('pv-steps')}</textarea><span class="hint">Given to ${ops ? esc(ops.name) : 'Dev-Ops'} with every card. Left empty, it deploys the latest ${esc(p.defaultBranch || 'main')} to staging and checks the change.</span></label>
    ${ui.verifyMsg ? `<div class="status-box ${ui.verifyMsg.ok ? 'ok' : 'warn'}">${esc(ui.verifyMsg.text)}</div>` : ''}
    ${mine ? '<div class="btn-row"><button class="btn primary" type="submit">Save</button></div>' : ''}
  </form>`;
}
async function saveVerify() {
  const id = ui.drawer && ui.drawer.id; if (!id) return;
  try {
    const r = await api('PUT', '/api/projects/' + encodeURIComponent(id) + '/verify', { verify: !!ui.drafts['pv-on'], steps: String(ui.drafts['pv-steps'] || '') });
    D.projects[id] = r.project;
    ui.verifyMsg = { ok: true, text: r.project.verify ? 'Saved. Approved cards now go to Verify.' : 'Saved. Approved cards go straight to Done.' };
  } catch (e) { ui.verifyMsg = { ok: false, text: e.message }; }
  render();
}
function drawerProjectSettings(d) {
  const p = D.projects[d.id]; if (!p) return null;
  const v = (k) => esc(ui.drafts[k] == null ? '' : ui.drafts[k]);
  const tab = d.tab || 'repo', asked = (D.checks || []).filter((c) => c.projectId === p.id && c.status === 'proposed').length;
  const tabs = `<div class="tabs dtabs" role="tablist">${[['repo', 'Repository'], ['rules', 'Agents'], ['checks', 'Checks', asked], ['verify', 'Verify']].map(([k, l, n]) => `<button role="tab" class="tab" aria-selected="${tab === k}" data-act="card-tab" data-tab-id="${k}">${l}${n ? ` <span class="ping" title="${n} waiting for approval">${n}</span>` : ''}</button>`).join('')}</div>`;
  return `<header class="drawer-head"><div><div class="eyebrow">${esc(p.key)} · Project settings</div><h2>${esc(p.name)}</h2></div>${closeBtn}</header>
    ${tabs}<div class="drawer-scroll" data-scroll="ps:${esc(p.id)}:${tab}">${tab !== 'repo' ? '' : `<form class="dform" id="repo-form">
      <p class="desc" style="margin-top:0">Link a GitHub repository so agents can write code. Each card gets its own branch, <code>crewline/CARD-ID</code>, and approved cards are merged into the branch below.</p>
      <label>Repository<input id="pr-repo" data-draft="pr-repo" value="${v('pr-repo')}" placeholder="https://github.com/owner/repo" autocomplete="off"></label>
      <label>Branch to merge into<input id="pr-branch" data-draft="pr-branch" value="${v('pr-branch')}" placeholder="main" autocomplete="off"></label>
      ${ui.formErr ? `<div class="err" role="alert">${esc(ui.formErr)}</div>` : ''}
      ${ui.repoMsg ? `<div class="status-box ${ui.repoMsg.ok ? 'ok' : 'warn'}">${esc(ui.repoMsg.text)}</div>` : ''}
      <div class="btn-row"><button class="btn primary" type="submit">Save</button>${p.repoUrl ? '<button class="btn" type="button" data-act="test-repo">Test access</button>' : ''}</div>
    </form>${tokenFormHTML(p.id)}`}
    ${tab === 'rules' ? rulesFormHTML(p) : tab === 'checks' ? checksFormHTML(p) : tab === 'verify' ? verifyFormHTML(p) : ''}</div>`;
}
/** GitHub token entry for the workspace (projectId null) or one project. The saved token is never shown. */
function tokenFormHTML(projectId) {
  const g = D.github, own = projectId ? (g.projects[projectId] || { set: false }) : g.workspace;
  const key = projectId ? 'gh-token:' + projectId : 'gh-token';
  const fallback = g.workspace.set ? `the workspace token, ending in ${esc(g.workspace.hint)}` : g.fromEnv ? "the token in the server's .env file" : null;
  let status;
  if (own.set) status = `<div class="status-box ok"><strong>${projectId ? 'This project has its own token' : 'A token is saved'}</strong>, ending in <code>${esc(own.hint)}</code>. It's stored encrypted and is never shown again.</div>`;
  else if (projectId) status = `<div class="status-box ${fallback ? 'ok' : 'warn'}">${fallback ? `This project uses ${fallback}. Add a token here only if this repository needs a different one.` : '<strong>No GitHub token yet.</strong> Add one here or in Settings so agents can work in this repository.'}</div>`;
  else status = `<div class="status-box ${g.fromEnv ? 'ok' : 'warn'}">${g.fromEnv ? "Using the token in the server's .env file. A token saved here takes its place." : '<strong>No GitHub token yet.</strong> Agents need one to clone, push and merge.'}</div>`;
  return `<form class="dform token-form" id="${projectId ? 'pgh-form' : 'gh-form'}">
      <h3>${projectId ? 'GitHub token for this repository' : 'GitHub token'}</h3>
      ${status}
      <label>${own.set ? 'Replace the token' : 'Token'}<input id="${cid(key)}" data-draft="${esc(key)}" type="password" value="${esc(ui.drafts[key] || '')}" placeholder="github_pat_…" autocomplete="off" spellcheck="false"><span class="hint">Create a <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">fine-grained token</a> limited to the repositories you'll link, with <strong>Contents: Read and write</strong>. Only the server uses it; agents never see it.</span></label>
      ${ui.tokenErr && ui.tokenErr.key === key ? `<div class="err" role="alert">${esc(ui.tokenErr.text)}</div>` : ''}
      <div class="btn-row"><button class="btn primary" type="submit">Save token</button>${own.set ? `<button class="btn" type="button" data-act="remove-token" data-project="${esc(projectId || '')}">Remove</button>` : ''}</div>
    </form>`;
}
async function saveToken(projectId, remove) {
  const key = projectId ? 'gh-token:' + projectId : 'gh-token';
  const token = remove ? '' : String(ui.drafts[key] || '').trim();
  if (!remove && !token) { ui.tokenErr = { key, text: 'Paste a token first.' }; return render(); }
  ui.tokenErr = null;
  try {
    const r = await api('PUT', projectId ? '/api/projects/' + encodeURIComponent(projectId) + '/github-token' : '/api/settings/github-token', { token });
    D.github = r.github; D.githubReady = r.github.fromEnv || r.github.workspace.set;
    delete ui.drafts[key];
    toast(remove ? 'Token removed' : 'Token saved');
  } catch (e) { ui.tokenErr = { key, text: e.message }; }
  render();
}
function renderDrawer() {
  const d = ui.drawer, el = $('#drawer'), app = $('#app');
  const shut = () => { for (const [id, st] of CARD_MSGS) if (st === 'failed') CARD_MSGS.delete(id); ui.drawer = null; el.hidden = true; if (drawn.drawer !== '') { el.innerHTML = ''; drawn.drawer = ''; } app.classList.remove('has-drawer'); };
  if (!d) return shut();
  // Opening a card or thread reads the notifications that point at it.
  if (d.kind === 'card') markRead(D.notes.filter((n) => !n.read && n.cardId === d.id).map((n) => n.id));
  if (d.kind === 'thread') markRead(D.notes.filter((n) => !n.read && !n.cardId && n.root === d.id).map((n) => n.id));
  let h = null;
  if (d.kind === 'thread') {
    const root = D.msgs.get(d.id); if (!root) return shut();
    const reps = repliesOf(root.id);
    h = `<header class="drawer-head"><div><div class="eyebrow">Thread in ${esc(scopeLabel(root.scope))}</div><h2>${reps.length} ${reps.length === 1 ? 'reply' : 'replies'}</h2></div>${closeBtn}</header>
      <div class="drawer-scroll" data-scroll="thread:${root.id}" data-stick>${msgHTML(root, false)}<div class="divider">${reps.length ? 'Replies' : 'No replies yet'}</div>${reps.map((r) => msgHTML(r, false)).join('')}${typingHTML('t:' + root.id)}</div>
      ${composerHTML({ scope: root.scope, parent: root.id }, 'Reply in thread')}`;
  } else if (d.kind === 'card') h = drawerCard(d);
  else if (d.kind === 'ssh-review') h = drawerSshReview(d);
  else if (d.kind === 'member') h = drawerMember(d);
  else if (d.kind === 'agent-form') h = drawerAgentForm(d);
  else if (d.kind === 'remote-form') h = drawerRemoteForm();
  else if (d.kind === 'channel-agents') h = drawerChannelAgents(d);
  else if (d.kind === 'notifications') h = drawerNotifications();
  else if (d.kind === 'guide') h = drawerGuide();
  else if (d.kind === 'project-settings') h = drawerProjectSettings(d);
  else if (d.kind === 'invite-prompt') {
    const a = D.agents[d.id];
    h = `<header class="drawer-head"><div><div class="eyebrow">Invite prompt</div><h2>${esc(a ? a.name : 'Remote agent')}</h2></div>${closeBtn}</header><div class="drawer-scroll"><div class="drawer-pad">
      <div class="status-box warn"><strong>This prompt contains a secret token.</strong> Paste it only into the remote agent's session. It's shown once: if you lose it, make a new one, which replaces this.</div>
      <ol class="steps"><li>On the remote machine, run the <code>claude mcp add</code> line from the prompt in a terminal.</li><li>Start Claude Code there and paste the whole prompt.</li><li>The agent shows as connected here once it calls <code>wait_for_task</code>.</li></ol>
      <div class="copy-row"><button class="btn primary" data-act="copy-prompt">Copy invite prompt</button></div>
      <pre class="diff prompt-box" id="invite-prompt">${esc(d.prompt)}</pre>
    </div></div>`;
  }
  if (!h) return shut();
  const opening = el.hidden;
  setHTML('drawer', h); el.hidden = false; app.classList.add('has-drawer');
  if (opening && !CALM && el.animate) el.animate([{ opacity: 0, transform: 'translateX(18px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.32,.72,0,1)' });
}
function openRemoteForm() {
  const pl = projectList();
  if (!ui.drafts['rm-project'] || !D.projects[ui.drafts['rm-project']]) ui.drafts['rm-project'] = view.kind === 'project' ? view.id : (pl[0] && pl[0].id) || '';
  openForm('remote-form', null);
}
function openForm(kind, id) {
  ui.formErr = ''; ui.repoMsg = null; ui.tokenErr = null;
  Object.keys(ui.drafts).filter((k) => k.startsWith('gh-token')).forEach((k) => delete ui.drafts[k]);
  if (kind === 'agent-form') {
    const a = id ? D.agents[id] : null;
    Object.assign(ui.drafts, {
      'ag-name': a ? a.name : '', 'ag-role': a ? a.role : '', 'ag-model': a ? a.model : (D.settings.defaultModel || 'claude-sonnet-5-6'),
      'ag-instr': a ? a.instructions : '', 'ag-code': a ? a.canCode : true, 'ag-turns': a ? String(a.maxTurns) : '60', 'ag-plain': a ? !!a.plainEnglish : false, 'ag-shell': a ? a.shellAccess === 'full' : false, 'ag-brief': a ? a.briefing || '' : '',
    });
  } else if (kind === 'project-settings') {
    const p = D.projects[id];
    Object.assign(ui.drafts, { 'pr-repo': p.repoUrl || '', 'pr-branch': p.defaultBranch || 'main', 'pv-on': !!p.verify, 'pv-steps': p.verifySteps || '' });
    Object.assign(ui.drafts, { 'rl-instr': p.instructions || '', 'rl-own': !!p.ownInstructions }); ui.rulesMsg = null;
    ui.rulesRoles = Object.assign({}, p.agentRoles || {}); ui.rulesOff = new Set(p.skillsOff || []);
    ui.verifyMsg = null;
    Object.assign(ui.drafts, { 'ck-name': '', 'ck-cmd': '', 'ck-desc': '', 'ck-min': '10' }); ui.checksMsg = null;
  }
  ui.drawer = { kind, id }; ui.sideOpen = false; render();
  const first = document.querySelector('#drawer input:not([type=checkbox]), #drawer textarea'); if (first) first.focus();
}

/* ---------- addresses: the page and the open card, thread or profile are in the URL, so links and the back button work ---------- */
const PAGES = new Set(['inbox', 'agents', 'usage', 'settings', 'skills', 'activity', 'ops', 'new-project', 'new-channel']);
const IN_URL = new Set(['card', 'thread', 'member']);
let route = '';
function routeNow() {
  const e = encodeURIComponent, d = ui.drawer;
  const page = view.kind === 'project' ? `p/${e(view.id)}/${e(view.tab || 'discussion')}` : view.kind === 'channel' ? 'c/' + e(view.id) : view.kind === 'agents' && view.focus ? 'agents/' + e(view.focus) : view.kind;
  return '#/' + page + (d && IN_URL.has(d.kind) ? `?${d.kind}=${e(d.id)}` : '');
}
/** What an address asks for, or null when it isn't one of these. */
function readRoute(hash) {
  const m = /^#\/([^?]*)(?:\?(card|thread|member)=(.+))?$/.exec(hash); if (!m) return null;
  try {
    const [kind, id, tab] = m[1].split('/').map(decodeURIComponent);
    const to = kind === 'p' && id ? { kind: 'project', id, tab: ['board', 'archive'].includes(tab) ? tab : 'discussion' } : kind === 'c' && id ? { kind: 'channel', id } : kind === 'agents' && id ? { kind, focus: id } : PAGES.has(kind) ? { kind } : null;
    return to && { view: to, drawer: m[2] ? { kind: m[2], id: m[2] === 'thread' ? Number(m[3]) : decodeURIComponent(m[3]) } : null };
  } catch { return null; }
}
/** Goes where an address points. Returns whether it was one. */
function followRoute(hash) {
  const to = readRoute(hash); if (!to) return false;
  view = to.view; ui.drawer = to.drawer && (to.drawer.kind === 'card' || (to.drawer.kind === 'member' && (D.agents[to.drawer.id] || D.users[to.drawer.id]))) ? to.drawer : null; ui.sideOpen = false; ui.adding = false; ui.meMenu = false;
  if (view.kind === 'activity') loadActivity();
  if (to.drawer && to.drawer.kind === 'thread') openThread(to.drawer.id);
  return true;
}
function writeRoute(soft) {
  const now = routeNow(); if (now === route) return;
  // Only somewhere a person went is a step back; what the page settled on by itself replaces the address.
  history[route && !soft ? 'pushState' : 'replaceState'](null, '', now); route = now;
}
window.addEventListener('popstate', () => { if (mode !== 'live' || location.hash === route) return; if (followRoute(location.hash)) { route = location.hash; saveView(); render(true); } });

/* ---------- render, keeping focus and scroll ---------- */
function autosize(ta) { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 160) + 'px'; }
let raf = 0;
function scheduleRender() { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; render(true); }); }
let softRender = false;
const drawn = { side: null, main: null, drawer: null };
/** People who asked their system for less motion get none. */
const CALM = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
/**
 * Puts a region's HTML on the page by changing only what differs from what is there. Elements that stay
 * keep their place, focus, scroll position and hover, so an update elsewhere on the page can't disturb
 * them, and what is new or has moved can be animated. A soft redraw that changes nothing does nothing.
 */
function setHTML(id, h) {
  if (softRender && drawn[id] === h) return;
  const first = !drawn[id], moving = id === 'main' && !first && !CALM ? cardRects() : null;
  drawn[id] = h;
  const added = morph($('#' + id), h, !softRender);
  if (CALM || first) return;
  const slid = moving ? slideCards(moving) : null;
  // A few new things fade in; a whole new page's worth just appears.
  if (added.length <= 12) for (const n of added) if (!(slid && slid.has(n))) appear(n);
}

/* What tells two elements apart among their siblings, so a list keeps each item's own element as it changes. */
const KEY_ATTRS = ['data-k', 'data-card', 'data-scroll', 'data-term', 'data-col'];
function keyOf(n) {
  if (n.nodeType !== 1) return null;
  if (n.id) return '#' + n.id;
  for (const a of KEY_ATTRS) { const v = n.getAttribute(a); if (v !== null) return a + '=' + v; }
  return null;
}
const firstClass = (n) => ((n.getAttribute('class') || '').match(/\S+/) || [''])[0];
/** Whether an element on the page can become the wanted one: the same kind of thing, not merely the same tag. */
function alike(a, b) {
  if (a.nodeType !== b.nodeType) return false;
  if (a.nodeType !== 1) return true;
  return a.nodeName === b.nodeName && (a.nodeName !== 'INPUT' || a.type === b.type) && firstClass(a) === firstClass(b);
}
const chosenOption = (sel) => { const o = sel.querySelector('option[selected]') || sel.querySelector('option'); return o ? o.value : ''; };
let morphAdded = [];
/** Makes el's contents match html. With full, form fields are also put back to what the HTML says; returns the elements it added. */
function morph(el, html, full) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  morphAdded = [];
  morphKids(el, tpl.content, full);
  return morphAdded;
}
function morphKids(parent, want, full) {
  let keyed = null;
  for (let c = parent.firstChild; c; c = c.nextSibling) { const k = keyOf(c); if (k) (keyed || (keyed = new Map())).set(k, c); }
  let cur = parent.firstChild;
  for (let n = want.firstChild; n;) {
    const next = n.nextSibling, k = keyOf(n);
    let match = null;
    if (k) { const have = keyed && keyed.get(k); if (have) { keyed.delete(k); if (alike(have, n)) match = have; } }
    else if (cur && !keyOf(cur) && alike(cur, n)) match = cur;
    if (match) {
      if (match === cur) cur = cur.nextSibling; else parent.insertBefore(match, cur);
      if (match.nodeType === 1) morphEl(match, n, full);
      else if (match.nodeValue !== n.nodeValue) match.nodeValue = n.nodeValue;
    } else {
      parent.insertBefore(n, cur);
      if (n.nodeType === 1) morphAdded.push(n);
    }
    n = next;
  }
  while (cur) { const gone = cur; cur = cur.nextSibling; parent.removeChild(gone); }
}
function morphEl(el, n, full) {
  if (!full && el.isEqualNode(n)) return;
  const name = el.nodeName, toggle = name === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio');
  // What the last drawing asked of a form field, and what this one asks: a field someone is using is only
  // changed when the two differ, or on a full redraw (which follows something that person did).
  let was, now;
  if (toggle) { was = el.defaultChecked; now = n.hasAttribute('checked'); }
  else if (name === 'INPUT') { was = el.defaultValue; now = n.getAttribute('value') || ''; }
  else if (name === 'TEXTAREA') { was = el.defaultValue; now = n.value; }
  else if (name === 'SELECT') { was = chosenOption(el); now = chosenOption(n); }
  const na = n.attributes;
  for (let i = 0; i < na.length; i++) { const a = na[i]; if (el.getAttribute(a.name) !== a.value) el.setAttribute(a.name, a.value); }
  const ea = el.attributes;
  if (ea.length !== na.length) {
    for (let i = ea.length - 1; i >= 0; i--) {
      const a = ea[i].name;
      // A composer's height is set as it grows, and a soft redraw leaves an opened <details> open.
      if (n.hasAttribute(a) || (a === 'style' && name === 'TEXTAREA') || (a === 'open' && name === 'DETAILS' && !full)) continue;
      el.removeAttribute(a);
    }
  }
  if (el.hasAttribute('data-since')) return;   // a running clock fills itself in
  morphKids(el, n, full);
  if (toggle) { if (full ? el.checked !== now : was !== now) el.checked = now; }
  else if (name === 'INPUT') { if (el.type !== 'file' && (full ? el.value !== now : was !== now)) el.value = now; }
  else if (name === 'TEXTAREA' || name === 'SELECT') { if (full ? el.value !== now : was !== now) el.value = now; }
}
/** A message, card or agent that arrives rises into place. Anything else, such as a page someone opened, is just there. */
function appear(n) {
  if (!n.animate || !n.matches('.msg,.sys,.card,.pane,.ask')) return;
  n.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 180, easing: 'cubic-bezier(.23,1,.32,1)' });
}
/** Where each card on the board is, before a redraw. */
function cardRects() {
  const at = new Map();
  document.querySelectorAll('#main .card[data-card]').forEach((c) => at.set(c.dataset.card, c.getBoundingClientRect()));
  return at.size ? at : null;
}
/** After a redraw, slides each card from where it was to where it is now. Returns the cards it moved. */
function slideCards(before) {
  const slid = new Set(), skip = ui.dropped; ui.dropped = null;
  document.querySelectorAll('#main .card[data-card]').forEach((c) => {
    const a = before.get(c.dataset.card);
    if (!a || !c.animate || c.dataset.card === skip) return;   // a card someone just dropped is already where they put it
    const b = c.getBoundingClientRect(), dx = a.left - b.left, dy = a.top - b.top;
    if (Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
    slid.add(c);
    c.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }], { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' });
  });
  return slid;
}
function tickClocks() { document.querySelectorAll('[data-since]').forEach((el) => { el.textContent = fmtDuration(Date.now() - Number(el.dataset.since)); }); }
function render(soft) {
  softRender = soft === true;
  if (mode !== 'loading') { const b = $('#boot'); if (b && !b.hidden) b.hidden = true; }
  $('#auth').hidden = mode !== 'auth';
  $('#app').hidden = mode !== 'live';
  if (mode === 'auth') {
    const act = document.activeElement, fid = act && act.id;
    renderAuth();
    const el = fid && document.getElementById(fid); if (el) el.focus();
    return;
  }
  if (mode !== 'live') return;
  { const c = unreadNotes().length; const title = (c ? `(${c}) ` : '') + 'Crewline'; if (document.title !== title) document.title = title; }
  if (ui.dragging) { ui.pending = true; return; }
  const act = document.activeElement, fid = act && act.id;
  let sel = null; try { if (act && (act.tagName === 'TEXTAREA' || act.tagName === 'INPUT')) sel = [act.selectionStart, act.selectionEnd]; } catch (e) {}
  const sc = {};
  document.querySelectorAll('[data-scroll]').forEach((el) => { sc[el.dataset.scroll] = { t: el.scrollTop, l: el.scrollLeft, b: el.scrollHeight - el.scrollTop - el.clientHeight < 60 }; });
  const drawerScroll = document.querySelector('#drawer .drawer-scroll:not([data-scroll])');
  const ds = drawerScroll ? drawerScroll.scrollTop : 0;
  buildIndex();
  renderMain(); renderDrawer(); renderSide();
  writeRoute(softRender);
  tickClocks();
  document.querySelectorAll('[data-scroll]').forEach((el) => {
    const s = sc[el.dataset.scroll], stick = el.hasAttribute('data-stick');
    if (!s) { if (stick) el.scrollTop = el.scrollHeight; }
    else if (stick && s.b) el.scrollTop = el.scrollHeight;
    else { el.scrollTop = s.t; el.scrollLeft = s.l; }
  });
  const ds2 = document.querySelector('#drawer .drawer-scroll:not([data-scroll])'); if (ds2) ds2.scrollTop = ds;
  document.querySelectorAll('.cmp-input').forEach(autosize);
  $('#app').classList.toggle('side-open', ui.sideOpen);
  if (fid) { const el = document.getElementById(fid); if (el) { el.focus({ preventScroll: true }); try { if (sel && el.setSelectionRange) el.setSelectionRange(sel[0], sel[1]); } catch (e) {} } }
}
function toast(text, cardId) {
  const t = document.createElement('div'); t.className = 'toast';
  const s = document.createElement('span'); s.className = 'toast-text';
  if (text && typeof text === 'object') {
    // A notification: a bold headline and a short preview.
    const h = document.createElement('strong'); h.textContent = text.title; s.appendChild(h);
    if (text.body) { const p = document.createElement('span'); p.className = 'toast-body'; p.textContent = text.body; s.appendChild(p); }
  } else s.textContent = text;
  t.appendChild(s);
  if (cardId) { const b = document.createElement('button'); b.dataset.openCard = cardId; b.textContent = 'Review'; t.appendChild(b); }
  $('#toasts').appendChild(t); later(7000, () => t.remove());
}

/* ---------- actions ---------- */
function encodeMentions(text) {
  // Agents stay as @Name; people are stored by id so renames don't break mentions.
  return text.replace(/@([A-Za-z][A-Za-z0-9'-]*)/g, (s, n) => {
    if (agentByHandle(n)) return s;
    const id = ui.pick[n.toLowerCase()] || humanByFirst(n);
    return id ? '@{' + id + '}' : s;
  });
}
/* A message that's on its way to the server is shown with a placeholder id past any real one, so it sorts last. */
const PENDING_FROM = 9e15;
let pendingN = 0;
/** A sent message's id → the id its placeholder had, so the message keeps the element it was first drawn in. */
const SENT = new Map();
/** The server's copy of a message this person just sent can arrive over the live connection before the answer to the request. */
function adoptPending(m) {
  if (m.author !== ME || !pendingN) return;
  for (const p of D.msgs.values()) {
    if (p.pending && p.scope === m.scope && p.parent === m.parent && p.text === m.text) { D.msgs.delete(p.id); SENT.set(m.id, p.id); return; }
  }
}
async function send(form) {
  const ta = form.querySelector('textarea'), text = ta.value.trim(); if (!text) return;
  const tgt = { scope: form.dataset.scope, parent: form.dataset.parent ? Number(form.dataset.parent) : null };
  const key = ckey(tgt);
  ui.drafts[key] = ''; ta.value = ''; autosize(ta); closePop();
  // The message shows at once, dimmed; the server's copy takes its place when it answers.
  const body = encodeMentions(text);
  const mine = { id: PENDING_FROM + (++pendingN), scope: tgt.scope, parent: tgt.parent, author: ME, text: body, ts: Date.now(), pending: true };
  D.msgs.set(mine.id, mine);
  render();
  try {
    const { message } = await api('POST', '/api/messages', { scope: tgt.scope, parent: tgt.parent, text: body });
    if (D.msgs.delete(mine.id)) SENT.set(message.id, mine.id);
    D.msgs.set(message.id, message);
    const mentionsAgent = [...text.matchAll(/@([A-Za-z][A-Za-z0-9-]*)/g)].some((m) => agentByHandle(m[1]));
    const toLead = tgt.scope.startsWith('p:') && !/@/.test(text) && leadAgent();
    if ((mentionsAgent || toLead) && !tgt.parent && !tgt.scope.startsWith('card:') && canDo('agents.talk')) ui.drawer = { kind: 'thread', id: message.id };
  } catch (e) {
    D.msgs.delete(mine.id);
    ui.drafts[key] = text;   // give the words back so nothing is lost
    toast(e.message);
  }
  scheduleRender();
}
/** Opens the board of the project in view (or the first one) with the new-card box ready to type in. */
function newCard() {
  const pl = projectList(); if (!pl.length || !canDo('workspace.write')) return;
  view = { kind: 'project', id: view.kind === 'project' ? view.id : pl[0].id, tab: 'board' };
  ui.adding = true; ui.drawer = null; ui.sideOpen = false; saveView(); render();
  const i = $('#add-card-input'); if (i) i.focus();
}
function moveCard(id, col) {
  const c = D.cards[id]; if (!c || c.col === col) return;
  D.cards[id] = { ...c, col };   // show it right away; the server's answer follows
  ui.dropped = id;
  render();
  act(async () => { const r = await api('PATCH', '/api/cards/' + encodeURIComponent(id), { col }); D.cards[id] = r.card; scheduleRender(); });
}
function assignCard(id, who) {
  const c = D.cards[id];
  if (c) { D.cards[id] = { ...c, who: who || null }; render(); }   // show it right away; the server's answer follows
  act(async () => { const r = await api('PATCH', '/api/cards/' + encodeURIComponent(id), { who: who || null }); D.cards[id] = r.card; scheduleRender(); });
}
function approve(id) {
  const c = D.cards[id];
  toast(c && c.branch ? `Merging ${id}…` : `Approving ${id}…`);
  act(async () => { const r = await api('POST', '/api/cards/' + encodeURIComponent(id) + '/approve'); D.cards[id] = r.card; toast(`${id} approved${c && c.branch ? ' and merged' : ''}`); scheduleRender(); });
}
async function requestChanges(id) {
  const r = await act(() => api('POST', '/api/cards/' + encodeURIComponent(id) + '/changes'));
  if (!r) return;
  D.cards[id] = r.card; ui.drawer = { kind: 'card', id }; render();
  const ta = document.getElementById(cid('card:' + id)); if (ta) { ta.focus(); ta.placeholder = 'Tell the agent what to change'; }
}
async function toggleDiff(cardId) {
  if (ui.diff && ui.diff.cardId === cardId) { ui.diff = null; render(); return; }
  ui.diff = { cardId, loading: true, text: '' }; render();
  try { const r = await api('GET', '/api/cards/' + encodeURIComponent(cardId) + '/diff'); ui.diff = { cardId, loading: false, text: r.diff }; }
  catch (e) { ui.diff = { cardId, loading: false, text: e.message }; }
  render();
}
async function createProject() {
  const name = (ui.drafts['np-name'] || '').trim(), key = (ui.drafts['np-key'] || '').trim().toUpperCase(), desc = (ui.drafts['np-desc'] || '').trim();
  if (!name) { ui.formErr = 'Give the project a name.'; return render(); }
  if (!/^[A-Z]{2,5}$/.test(key)) { ui.formErr = 'The key needs 2 to 5 letters, like CHK.'; return render(); }
  try {
    const { project } = await api('POST', '/api/projects', { name, key, desc });
    D.projects[project.id] = project;
    ['np-name', 'np-key', 'np-desc'].forEach((k) => delete ui.drafts[k]); ui.formErr = ''; ui.keyTouched = false;
    view = { kind: 'project', id: project.id, tab: 'discussion' }; saveView();
  } catch (e) { ui.formErr = e.message; }
  render();
}
async function createChannel() {
  const name = (ui.drafts['nc-name'] || '').trim().toLowerCase().replace(/\s+/g, '-'), desc = (ui.drafts['nc-desc'] || '').trim();
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) { ui.formErr = 'Use lowercase letters, numbers and dashes.'; return render(); }
  try {
    const { channel } = await api('POST', '/api/channels', { name, desc, agents: canDo('agents.manage') ? [...ui.pickAgents] : [] });
    D.channels[channel.id] = channel;
    ['nc-name', 'nc-desc'].forEach((k) => delete ui.drafts[k]); ui.formErr = '';
    view = { kind: 'channel', id: channel.id }; saveView();
  } catch (e) { ui.formErr = e.message; }
  render();
}
async function saveAgent() {
  const d = ui.drawer, g = (k) => ui.drafts[k];
  const remote = d.id && D.agents[d.id] && D.agents[d.id].isRemote;
  const body = remote
    ? { name: String(g('ag-name') || '').trim(), role: String(g('ag-role') || '').trim(), briefing: String(g('ag-brief') || '') }
    : { name: String(g('ag-name') || '').trim(), role: String(g('ag-role') || '').trim(), model: String(g('ag-model') || '').trim(), instructions: String(g('ag-instr') || ''), maxTurns: Number(g('ag-turns') || 60), plainEnglish: !!g('ag-plain') };
  if (!remote && !(d.id && D.agents[d.id] && D.agents[d.id].isLead)) body.canCode = !!g('ag-code');
  try {
    const r = d.id ? await api('PATCH', '/api/agents/' + encodeURIComponent(d.id), body) : await api('POST', '/api/agents', body);
    D.agents[r.agent.id] = r.agent; ui.formErr = '';
    const cur = D.agents[r.agent.id];
    if (d.id && !remote && cur.canCode && !cur.isLead && (cur.shellAccess === 'full') !== !!g('ag-shell')) {
      D.agents[r.agent.id] = (await api('POST', '/api/agents/' + encodeURIComponent(d.id) + '/shell', { grant: !!g('ag-shell') })).agent;
    }
    ui.drawer = { kind: 'member', id: r.agent.id };
    toast(d.id ? `${r.agent.name} updated` : `${r.agent.name} joined the team. Mention them as @${handleOf(r.agent)}.`);
  } catch (e) { ui.formErr = e.message; }
  render();
}
async function saveSettings() {
  const g = (k) => ui.drafts[k];
  try {
    const r = await api('PATCH', '/api/settings', { maxConcurrent: Number(g('st-max')), runTimeoutMinutes: Number(g('st-timeout')), defaultModel: String(g('st-model') || '').trim(), requireHumanForAll: !!g('st-human'), backlogCheckIns: !!g('st-checkin'), checkInEveryMinutes: Number(g('st-every') || 0), opsAutoRun: !!g('st-opsauto'), archiveDoneAfterDays: Number(g('st-archive') || 0), resumeAfterRestart: !!g('st-resume'), fallbackModel: String(g('st-fallback') || ''), teamInstructions: String(g('st-instr') || '') });
    D.settings = r.settings; settingsDrafts(); toast('Settings saved');
  } catch (e) { ui.formErr = e.message; }
  render();
}
async function saveRepo() {
  const id = ui.drawer.id;
  try {
    const r = await api('PATCH', '/api/projects/' + encodeURIComponent(id), { repoUrl: ui.drafts['pr-repo'] || '', defaultBranch: ui.drafts['pr-branch'] || 'main' });
    D.projects[id] = r.project; ui.formErr = ''; ui.repoMsg = { ok: true, text: r.project.repoUrl ? 'Saved. Use Test access to check Crewline can reach it.' : 'Saved. No repository is linked.' };
  } catch (e) { ui.formErr = e.message; ui.repoMsg = null; }
  render();
}
async function testRepo() {
  const id = ui.drawer.id;
  ui.repoMsg = { ok: true, text: 'Checking…' }; render();
  try { const r = await api('POST', '/api/projects/' + encodeURIComponent(id) + '/test-repo'); ui.repoMsg = { ok: true, text: r.message }; }
  catch (e) { ui.repoMsg = { ok: false, text: e.message }; }
  render();
}
/* ---------- mention popup ---------- */
const mp = { open: false, ta: null, start: 0, items: [], idx: 0 };
function closePop() { mp.open = false; $('#mpop').hidden = true; }
function updatePop(ta) {
  const v = ta.value.slice(0, ta.selectionStart), m = v.match(/(^|\s)@([A-Za-z]*)$/);
  if (!m) { closePop(); return; }
  const q = m[2].toLowerCase();
  const all = [...agentList(), ...roster().filter((id) => id !== ME).map(person)];
  mp.items = all.filter((x) => x.name.toLowerCase().startsWith(q) || x.full.toLowerCase().startsWith(q) || (x.kind === 'agent' && x.id.startsWith(q))).slice(0, 8);
  if (!mp.items.length) { closePop(); return; }
  mp.open = true; mp.ta = ta.id; mp.start = ta.selectionStart - m[2].length - 1; mp.idx = Math.min(mp.idx, mp.items.length - 1);
  const pop = $('#mpop');
  pop.innerHTML = mp.items.map((x, i) => `<button class="mp-item${i === mp.idx ? ' sel' : ''}" data-pick="${i}" role="option" aria-selected="${i === mp.idx}">${avatar(x, 'sm')}<span>${esc(x.kind === 'agent' ? x.name : x.full)}</span><span class="mp-role">${esc(x.role)}</span></button>`).join('');
  const r = ta.getBoundingClientRect();
  pop.style.left = Math.max(8, r.left) + 'px'; pop.style.width = Math.min(300, Math.max(240, r.width)) + 'px';
  pop.style.bottom = (window.innerHeight - r.top + 8) + 'px'; pop.hidden = false;
}
function pick(i) {
  const ta = document.getElementById(mp.ta), x = mp.items[i]; if (!ta || !x) return;
  const before = ta.value.slice(0, mp.start), after = ta.value.slice(ta.selectionStart);
  const handle = x.kind === 'agent' ? handleOf(x) : x.name;
  ta.value = before + '@' + handle + ' ' + after;
  if (x.kind === 'human') ui.pick[x.name.toLowerCase()] = x.id;
  const pos = before.length + handle.length + 2;
  ta.focus(); ta.setSelectionRange(pos, pos);
  ui.drafts[ta.dataset.key] = ta.value; closePop();
}

/* ---------- events ---------- */
document.addEventListener('click', (e) => {
  const t = e.target;
  const av = t.closest('[data-auth-view]'); if (av) { auth.view = av.dataset.authView; auth.err = ''; render(); return; }
  if (mode !== 'live') return;
  const pk = t.closest('[data-pick]'); if (pk) { e.preventDefault(); pick(+pk.dataset.pick); return; }
  if (mp.open && !t.closest('.cmp-input')) closePop();
  // Deciding on one thing moves the next under the pointer, so the second half of a double-click decides nothing.
  if (e.detail > 1 && t.closest('.ask .btn')) return;
  // Buttons that ask "click again to…": a click anywhere else cancels them.
  if (ui.armed && !CONFIRM_ACTS.has((t.closest('[data-act]') || { dataset: {} }).dataset.act)) ui.armed = null;
  if (ui.meMenu && !t.closest('[data-act="me-menu"]')) { ui.meMenu = false; if (!t.closest('.me-menu')) scheduleRender(); }
  const nt = t.closest('[data-note]'); if (nt) { openNote(Number(nt.dataset.note)); return; }
  const ap = t.closest('[data-approve]'); if (ap) { e.stopPropagation(); approve(ap.dataset.approve); return; }
  const ch = t.closest('[data-changes]'); if (ch) { requestChanges(ch.dataset.changes); return; }
  const sr = t.closest('[data-stop-run]'); if (sr) { act(async () => { const r = await api('POST', `/api/runs/${sr.dataset.stopRun}/stop`); D.runs.set(r.run.id, r.run); scheduleRender(); }); return; }
  const oc = t.closest('[data-open-card]'); if (oc) { ui.drawer = { kind: 'card', id: oc.dataset.openCard }; ui.diff = null; ui.sideOpen = false; const ts = oc.closest('.toast'); if (ts) ts.remove(); render(); return; }
  const gd = t.closest('[data-guide]'); if (gd) { guideGo(gd.dataset.guide); return; }
  const tr = t.closest('[data-try]'); if (tr) { const ta = $('#main .cmp-input'); if (ta) { ta.value = tr.dataset.try; ui.drafts[ta.dataset.key] = ta.value; ta.focus(); } return; }
  const mb = t.closest('[data-member]'); if (mb) { ui.drawer = { kind: 'member', id: mb.dataset.member }; ui.sideOpen = false; render(); return; }
  const th = t.closest('[data-thread]'); if (th) { openThread(Number(th.dataset.thread)); return; }
  const cd = t.closest('[data-card]'); if (cd && !t.closest('select') && !t.closest('[data-act]')) { ui.drawer = { kind: 'card', id: cd.dataset.card }; ui.diff = null; render(); return; }
  const nv = t.closest('[data-nav]'); if (nv) {
    const [k, id] = nv.dataset.nav.split(':');
    if (k === 'project') view = { kind: 'project', id, tab: (view.kind === 'project' && view.id === id) ? view.tab : 'discussion' };
    else if (k === 'channel') view = { kind: 'channel', id };
    else view = { kind: k };
    if (k === 'activity') loadActivity();
    if (k === 'new-channel') ui.pickAgents = new Set();
    if (k === 'ops') { ui.formErr = ''; ui.opsMsg = {}; }
    if (k === 'settings') settingsDrafts();
    if (k === 'skills') { ui.skillMsg = null; ui.skillPreview = null; }
    if (k === 'usage') loadUsage(true);
    ui.formErr = ''; ui.drawer = null; ui.sideOpen = false; ui.adding = false; closePop(); saveView(); render();
    if (k === 'new-project' || k === 'new-channel') { const f = document.getElementById(k === 'new-project' ? 'np-name' : 'nc-name'); if (f) f.focus(); }
    return;
  }
  const co = t.closest('[data-checks-of]'); if (co) { openForm('project-settings', co.dataset.checksOf); ui.drawer.tab = 'checks'; render(); return; }
  const ca = t.closest('[data-check-approve]'); if (ca) { checksAction(() => api('POST', '/api/checks/' + ca.dataset.checkApprove + '/approve'), 'Approved. Agents can run it now.'); return; }
  const ckd = t.closest('[data-check-decline]'); if (ckd) { checksAction(() => api('POST', '/api/checks/' + ckd.dataset.checkDecline + '/decline'), 'Declined.'); return; }
  const cr = t.closest('[data-check-remove]'); if (cr) { checksAction(() => api('DELETE', '/api/checks/' + cr.dataset.checkRemove), 'Removed.'); return; }
  const ce = t.closest('[data-check-edit]'); if (ce) { const c = (D.checks || []).find((x) => String(x.id) === ce.dataset.checkEdit); if (c) { Object.assign(ui.drafts, { 'ck-name': c.name, 'ck-cmd': c.command, 'ck-desc': c.description, 'ck-min': String(c.timeoutMinutes) }); ui.checksMsg = null; render(); const el = document.getElementById('ck-cmd'); if (el) el.focus(); } return; }
  const tb = t.closest('[data-tab]'); if (tb && view.kind === 'project') { view.tab = tb.dataset.tab; ui.adding = false; saveView(); render(); return; }
  const ps = t.closest('[data-pause]'); if (ps) {
    const a = D.agents[ps.dataset.pause]; if (!a) return;
    act(async () => {
      const r = await api('PATCH', '/api/agents/' + encodeURIComponent(a.id), { paused: !a.paused });
      D.agents[a.id] = r.agent;
      toast(r.agent.paused ? `${a.name} is paused. Queued work waits until you resume it.` : `${a.name} resumed.`);
      scheduleRender();
    });
    return;
  }
  if (t.closest('[data-close]')) { ui.drawer = null; ui.formErr = ''; render(); return; }
  const actEl = t.closest('[data-act]');
  if (actEl) {
    const k = actEl.dataset.act;
    if (k === 'menu') { ui.sideOpen = true; render(); }
    else if (k === 'theme') flipTheme();
    else if (k === 'me-menu') { ui.meMenu = !ui.meMenu; render(); const first = $('.me-item'); if (ui.meMenu && first && e.detail === 0) first.focus(); }
    else if (k === 'unfold') { const id = Number(actEl.dataset.id); if (ui.unfolded.has(id)) ui.unfolded.delete(id); else ui.unfolded.add(id); render(); }
    else if (k === 'copy-link') navigator.clipboard.writeText(location.href).then(() => toast('Link copied'), () => toast('Your browser blocked copying. The address bar has the link.'));
    else if (k === 'new-card') newCard();
    else if (k === 'feed-more') {
      // Earlier threads go in above; what was on screen stays where it was.
      const scope = actEl.dataset.scope, step = FEED_PAGE * 2;
      const grow = () => {
        const feed = document.querySelector('.feed'), before = feed ? feed.scrollHeight - feed.scrollTop : 0;
        ui.feedLoading = null; ui.feedShow[scope] = (ui.feedShow[scope] || FEED_PAGE) + step;
        render();
        const now = document.querySelector('.feed'); if (now) now.scrollTop = now.scrollHeight - before;
      };
      const here = rootsOf(scope);
      if (D.more.has(scope) && here.length < (ui.feedShow[scope] || FEED_PAGE) + step) {
        ui.feedLoading = scope; render();
        api('GET', '/api/messages?scope=' + encodeURIComponent(scope) + (here.length ? '&before=' + here[0].id : '')).then(
          (r) => { keepMsgs(r.messages); if (!r.more) D.more.delete(scope); grow(); },
          (e) => { ui.feedLoading = null; toast(e.message); render(); });
      } else grow();
    }
    else if (k === 'focus-pane') { view = { kind: 'agents', focus: actEl.dataset.agent }; ui.drawer = null; ui.sideOpen = false; saveView(); render(); }
    else if (k === 'unfocus-pane') { view = { kind: 'agents' }; saveView(); render(); }
    else if (k === 'usage-days') { ui.usage.days = Number(actEl.dataset.days) || 7; hideTip(); loadUsage(true); render(); }
    else if (k === 'chart-table') { const id = actEl.dataset.chartId; ui.chartTable[id] = !ui.chartTable[id]; hideTip(); render(); }
    else if (k === 'card-tab' && ui.drawer && (ui.drawer.kind === 'card' || ui.drawer.kind === 'project-settings')) { ui.drawer = { ...ui.drawer, tab: actEl.dataset.tabId }; render(); }
    else if (k === 'pick-run' && ui.drawer && ui.drawer.kind === 'card') { ui.drawer = { ...ui.drawer, run: Number(actEl.dataset.run) }; render(); }
    else if (k === 'diff-file') { const el = document.getElementById('df-' + actEl.dataset.i); if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
    else if (k === 'add-card') { ui.adding = true; render(); const i = $('#add-card-input'); if (i) i.focus(); }
    else if (k === 'logout') { api('POST', '/api/auth/logout').catch(() => {}).then(() => location.reload()); }
    else if (k === 'del-msg') {
      const id = Number(actEl.dataset.id);
      if (ui.armed !== 'delmsg:' + id) { ui.armed = 'delmsg:' + id; render(); return; }
      ui.armed = null; deleteMessage(id);
    }
    else if (k === 'skill-cancel') { ui.skillPreview = null; render(); }
    else if (k === 'skill-install') installSkills();
    else if (k === 'skill-update') { const n = actEl.dataset.skill; skillAct(() => api('POST', '/api/skills/' + encodeURIComponent(n) + '/update'), `${n} is up to date with its repository.`); }
    else if (k === 'skill-remove') {
      const n = actEl.dataset.skill;
      if (ui.armed !== 'rmskill:' + n) { ui.armed = 'rmskill:' + n; render(); return; }
      ui.armed = null; skillAct(() => api('DELETE', '/api/skills/' + encodeURIComponent(n)), `Removed ${n}. No agent uses it now.`);
    }
    else if (k === 'del-card') {
      const id = actEl.dataset.id;
      if (ui.armed !== 'delcard:' + id) { ui.armed = 'delcard:' + id; render(); return; }
      ui.armed = null; deleteCard(id);
    }
    else if (k === 'shell-grant') decideShell(actEl.dataset.agent, true);
    else if (k === 'shell-deny') decideShell(actEl.dataset.agent, false);
    else if (k === 'review-ssh') { ui.sshDone = []; ui.drawer = actEl.dataset.card ? { kind: 'ssh-review', card: actEl.dataset.card } : { kind: 'ssh-review', project: actEl.dataset.project }; ui.sideOpen = false; render(); }
    else if (k === 'ops-approve') decideRequest(Number(actEl.dataset.req), true);
    else if (k === 'ops-deny') decideRequest(Number(actEl.dataset.req), false);
    else if (k === 'machine-scan') machineAct(Number(actEl.dataset.machine), 'scan');
    else if (k === 'machine-trust') machineAct(Number(actEl.dataset.machine), 'trust');
    else if (k === 'machine-test') machineAct(Number(actEl.dataset.machine), 'test');
    else if (k === 'copy-key') {
      const input = document.getElementById('pub-' + actEl.dataset.machine);
      navigator.clipboard.writeText(input.value).then(() => { actEl.textContent = 'Copied'; }, () => { input.focus(); input.select(); actEl.textContent = 'Press Ctrl+C'; });
    }
    else if (k === 'machine-remove') {
      const id = Number(actEl.dataset.machine);
      if (ui.armed !== 'rmmachine:' + id) { ui.armed = 'rmmachine:' + id; render(); return; }
      ui.armed = null;
      act(async () => { await api('DELETE', '/api/machines/' + id); D.machines = D.machines.filter((m) => m.id !== id); toast('Machine removed, and its key deleted'); render(); });
    }
    else if (k === 'notifications') { ui.drawer = { kind: 'notifications' }; ui.sideOpen = false; render(); }
    else if (k === 'read-all') { D.notes.forEach((n) => { n.read = true; }); api('POST', '/api/notifications/read', {}).catch(() => {}); render(); }
    else if (k === 'search') openPal();
    else if (k === 'guide') { ui.drawer = { kind: 'guide' }; ui.sideOpen = false; render(); }
    else if (k === 'guide-hide') { setGuideHidden(true); ui.drawer = null; render(); toast('Hidden. Search for "Getting started" to bring it back.'); }
    else if (k === 'new-agent') openForm('agent-form', null);
    else if (k === 'channel-agents' && view.kind === 'channel') {
      ui.pickAgents = new Set((D.channels[view.id].agents || []));
      openForm('channel-agents', view.id);
    }
    else if (k === 'new-remote') openRemoteForm();
    else if (k === 'edit-agent') openForm('agent-form', actEl.dataset.agent);
    else if (k === 'settings-reset') { settingsDrafts(); render(); }
    else if (k === 'project-settings' && view.kind === 'project') openForm('project-settings', view.id);
    else if (k === 'test-repo') testRepo();
    else if (k === 'archive-done') archiveDone();
    else if (k === 'archive-card') setArchived(actEl.dataset.id, true);
    else if (k === 'unarchive') setArchived(actEl.dataset.id, false);
    else if (k === 'remove-token') saveToken(actEl.dataset.project || null, true);
    else if (k === 'toggle-diff') toggleDiff(actEl.dataset.card);
    else if (k === 'invite-agent') {
      const id = actEl.dataset.agent;
      act(async () => {
        const r = await api('POST', '/api/agents/' + encodeURIComponent(id) + '/invite');
        D.agents[id] = r.agent;
        ui.drawer = { kind: 'invite-prompt', id, prompt: r.prompt }; render();
      });
    }
    else if (k === 'copy-prompt') {
      const pre = $('#invite-prompt'); if (!pre) return;
      navigator.clipboard.writeText(pre.textContent).then(() => { actEl.textContent = 'Copied'; }, () => {
        const range = document.createRange(); range.selectNodeContents(pre);
        const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
        actEl.textContent = 'Press Ctrl+C';
      });
    }
    else if (k === 'revoke-agent') {
      const id = actEl.dataset.agent;
      if (ui.armed !== 'revoke:' + id) { ui.armed = 'revoke:' + id; render(); return; }
      ui.armed = null;
      act(async () => { const r = await api('DELETE', '/api/agents/' + encodeURIComponent(id) + '/invite'); D.agents[id] = r.agent; toast('Access revoked'); render(); });
    }
    else if (k === 'remove-agent') {
      const id = actEl.dataset.agent;
      if (ui.armed !== 'remove:' + id) { ui.armed = 'remove:' + id; render(); return; }
      ui.armed = null;
      act(async () => { await api('DELETE', '/api/agents/' + encodeURIComponent(id)); ui.drawer = null; toast('Agent removed'); await loadState(); });
    }
    return;
  }
  if (t.id === 'scrim') { ui.sideOpen = false; if (window.innerWidth <= 1180) ui.drawer = null; render(); }
});
document.addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  if (f.id === 'auth-form') submitAuth();
  else if (f.classList.contains('composer')) send(f);
  else if (f.id === 'np-form') createProject();
  else if (f.id === 'nc-form') createChannel();
  else if (f.id === 'machine-form') addMachine();
  else if (f.id === 'agent-form') saveAgent();
  else if (f.id === 'remote-form') saveRemote();
  else if (f.id === 'chagents-form') saveChannelAgents();
  else if (f.id === 'settings-form') saveSettings();
  else if (f.id === 'skill-form') previewSkill();
  else if (f.id === 'repo-form') saveRepo();
  else if (f.id === 'checks-form') saveCheck();
  else if (f.id === 'verify-form') saveVerify();
  else if (f.id === 'rules-form') saveRules();
  else if (f.id === 'gh-form') saveToken(null, false);
  else if (f.id === 'pgh-form') saveToken(ui.drawer && ui.drawer.id, false);
  else if (f.classList.contains('add-form')) {
    const pid = f.dataset.p, key = 'add:' + pid, v = (ui.drafts[key] || '').trim();
    delete ui.drafts[key]; ui.adding = false; render();
    if (v) act(async () => { const r = await api('POST', '/api/cards', { project: pid, title: v.charAt(0).toUpperCase() + v.slice(1) }); D.cards[r.card.id] = r.card; scheduleRender(); });
  }
});
document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.dataset && el.dataset.auth) { auth.vals[el.dataset.auth] = el.value; return; }
  if (el.dataset && el.dataset.draft) {
    ui.drafts[el.dataset.draft] = el.value;
    if ('rerender' in el.dataset) { const pos = el.selectionStart; render(); const again = document.getElementById(el.id); if (again) { again.focus(); try { again.setSelectionRange(pos, pos); } catch (_) {} } return; }
    if (el.id === 'np-key') ui.keyTouched = true;
    if (el.id === 'np-name' && !ui.keyTouched) {
      // Suggest a key from the name: initials for several words, first letters for one.
      const words = el.value.trim().split(/\s+/).filter(Boolean);
      const k = (words.length > 1 ? words.map((x) => x[0]).join('') : (words[0] || '').slice(0, 3)).replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 5);
      ui.drafts['np-key'] = k; const kEl = $('#np-key'); if (kEl) kEl.value = k;
    }
    return;
  }
  const ta = el.closest && el.closest('.cmp-input'); if (!ta) return;
  ui.drafts[ta.dataset.key] = ta.value; autosize(ta); mp.idx = 0; updatePop(ta);
});
document.addEventListener('keydown', (e) => {
  if (mode !== 'live') return;
  const ta = e.target.closest && e.target.closest('.cmp-input');
  if (ta && mp.open) {
    if (e.key === 'ArrowDown') { e.preventDefault(); mp.idx = (mp.idx + 1) % mp.items.length; updatePop(ta); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); mp.idx = (mp.idx - 1 + mp.items.length) % mp.items.length; updatePop(ta); return; }
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(mp.idx); return; }
    if (e.key === 'Escape') { e.preventDefault(); closePop(); return; }
  }
  if (ta && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(ta.closest('form')); return; }
  if (e.target.id === 'add-card-input' && e.key === 'Escape') { ui.adding = false; render(); return; }
  if (e.key === 'Enter' && e.target.matches && e.target.matches('.card')) { ui.drawer = { kind: 'card', id: e.target.dataset.card }; render(); return; }
  if (e.key === 'Escape') { if (ui.meMenu) { ui.meMenu = false; render(); const b = $('.me-row'); if (b) b.focus(); } else if (ui.drawer) { ui.drawer = null; render(); } else if (view.kind === 'agents' && view.focus) { view = { kind: 'agents' }; saveView(); render(); } else if (ui.sideOpen) { ui.sideOpen = false; render(); } return; }
  const el = e.target, typing = el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'Enter' && el.matches && el.matches('.ch-col')) { showTip(el); return; }
  const go = (v) => { view = v; ui.drawer = null; ui.sideOpen = false; ui.adding = false; saveView(); render(); };
  const k = e.key.toLowerCase();
  if (k === 'a') { e.preventDefault(); go({ kind: 'agents' }); }
  else if (k === 'w' && canDecide()) { e.preventDefault(); go({ kind: 'inbox' }); }
  else if (k === 'u' && canDo('settings.manage')) { e.preventDefault(); go({ kind: 'usage' }); loadUsage(true); }
  else if ((k === 'b' || k === 'k' || k === 'd') && projectList().length) { e.preventDefault(); go({ kind: 'project', id: view.kind === 'project' ? view.id : projectList()[0].id, tab: k === 'd' ? 'discussion' : 'board' }); }
  else if (k === 'n' && canDo('workspace.write') && projectList().length) { e.preventDefault(); newCard(); }
});
document.addEventListener('focusout', (e) => {
  if (e.target.id === 'add-card-input') { later(150, () => { if (ui.adding && document.activeElement && document.activeElement.id !== 'add-card-input') { ui.adding = false; render(); } }); }
});
document.addEventListener('change', (e) => {
  const ow = e.target.closest('[data-only-working]'); if (ow) { ui.onlyWorking = ow.checked; render(); return; }
  const pa = e.target.closest('[data-pick-agent]'); if (pa) { if (pa.checked) ui.pickAgents.add(pa.dataset.pickAgent); else ui.pickAgents.delete(pa.dataset.pickAgent); return; }
  const sp = e.target.closest('[data-skill-pick]'); if (sp) { ui.skillPick = ui.skillPick || new Set(); if (sp.checked) ui.skillPick.add(sp.dataset.skillPick); else ui.skillPick.delete(sp.dataset.skillPick); return; }
  const sa = e.target.closest('[data-skill-agent]'); if (sa) {
    const agentId = sa.dataset.agent, name = sa.dataset.skillAgent;
    const names = skillsOf(agentId).map((k) => k.name).filter((n) => n !== name).concat(sa.checked ? [name] : []);
    skillAct(async () => { const r = await api('PUT', '/api/agents/' + encodeURIComponent(agentId) + '/skills', { skills: names }); D.skills = r.skills; }, null);
    return;
  }
  const se = e.target.closest('[data-skill-everyone]'); if (se) {
    skillAct(async () => { const r = await api('PUT', '/api/skills/' + encodeURIComponent(se.dataset.skillEveryone) + '/everyone', { everyone: se.checked }); D.skills = r.skills; }, null);
    return;
  }
  const rr = e.target.closest('[data-rule-role]'); if (rr) { if (rr.value === 'work') delete ui.rulesRoles[rr.dataset.ruleRole]; else ui.rulesRoles[rr.dataset.ruleRole] = rr.value; return; }
  const rs = e.target.closest('[data-rule-skill]'); if (rs) { if (rs.checked) ui.rulesOff.delete(rs.dataset.ruleSkill); else ui.rulesOff.add(rs.dataset.ruleSkill); return; }
  const cb = e.target.closest('[data-draft-check]'); if (cb) { ui.drafts[cb.dataset.draftCheck] = cb.checked; return; }
  const ds = e.target.closest('[data-draft-select]'); if (ds) { ui.drafts[ds.dataset.draftSelect] = ds.value; if (ds.hasAttribute('data-rerender')) render(); return; }
  const s = e.target.closest('select[data-field]'); if (!s) return;
  if (s.dataset.field === 'col') moveCard(s.dataset.card, s.value); else assignCard(s.dataset.card, s.value);
});
document.addEventListener('dragstart', (e) => {
  const c = e.target.closest && e.target.closest('.card'); if (!c || !canDo('workspace.write')) return;
  ui.dragging = c.dataset.card; c.classList.add('dragging');
  try { e.dataTransfer.setData('text/plain', c.dataset.card); e.dataTransfer.effectAllowed = 'move'; } catch (_) {}
});
document.addEventListener('dragover', (e) => {
  const col = e.target.closest && e.target.closest('.col'); if (!col || !ui.dragging) return;
  e.preventDefault();
  document.querySelectorAll('.col.over').forEach((x) => { if (x !== col) x.classList.remove('over'); });
  col.classList.add('over');
});
document.addEventListener('drop', (e) => {
  const col = e.target.closest && e.target.closest('.col'); if (!col || !ui.dragging) return;
  e.preventDefault();
  const id = ui.dragging; ui.dragging = null; ui.pending = false;
  moveCard(id, col.dataset.col); render();
});
document.addEventListener('dragend', () => {
  ui.dragging = null;
  document.querySelectorAll('.col.over').forEach((x) => x.classList.remove('over'));
  document.querySelectorAll('.card.dragging').forEach((x) => x.classList.remove('dragging'));
  if (ui.pending) { ui.pending = false; render(); }
});
document.addEventListener('pointerover', (e) => { const c = e.target.closest && e.target.closest('.ch-col'); if (c) showTip(c); });
document.addEventListener('pointerout', (e) => { const c = e.target.closest && e.target.closest('.ch-col'); if (c && !(e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.ch-col'))) hideTip(); });
document.addEventListener('focusin', (e) => { const c = e.target.closest && e.target.closest('.ch-col'); if (c) showTip(c); });
document.addEventListener('focusout', (e) => { if (e.target.closest && e.target.closest('.ch-col')) hideTip(); });
// Running clocks tick on their own; the page isn't redrawn for them.
setInterval(() => { if (!document.hidden) tickClocks(); }, 1000);
setInterval(() => {
  if (mode !== 'live') return;
  const running = [...D.runs.values()].some((r) => r.status === 'running');
  if (view.kind === 'agents' || (running && view.kind === 'project' && view.tab === 'board')) scheduleRender();
  if (view.kind === 'usage') loadUsage(false);
}, 30_000);
window.addEventListener('resize', () => { if (mp.open) { const ta = document.getElementById(mp.ta); if (ta) updatePop(ta); else closePop(); } });
setInterval(() => { if (agentList().some((a) => a.isRemote)) scheduleRender(); }, 60_000);
// Keep run durations ticking while agents work.
setInterval(() => { if ([...D.runs.values()].some((r) => r.status === 'running') && ui.drawer && (ui.drawer.kind === 'card' || ui.drawer.kind === 'member')) scheduleRender(); }, 5000);

/* ---------- start ---------- */
async function enter(early) {
  if (!early) askedAt = performance.now();
  applyState((early && await early) || await api('GET', '/api/state'));
  mode = 'live';
  followRoute(location.hash);
  connect();
  if (view.kind === 'activity') loadActivity();
  render();
}
async function boot() {
  const linkParam = (k) => new URLSearchParams(location.hash.replace(/^#/, '')).get(k) || new URLSearchParams(location.search).get(k) || '';
  auth.reset = linkParam('reset');
  if (auth.reset) { auth.view = 'reset'; mode = 'auth'; render(); return; }
  // Someone who is signed in needs the workspace next, so it's asked for at the same time rather than after.
  const early = api('GET', '/api/state').catch(() => null);
  try {
    const st = await api('GET', '/api/auth/status');
    auth.setup = st.setup;
    if (st.user) { await enter(early); return; }
  } catch (e) {
    auth.err = e.message;
  }
  auth.view = auth.setup ? 'register' : 'login';
  mode = 'auth';
  render();
}
boot();
})();
