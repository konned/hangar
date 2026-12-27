'use strict';
// Solaris - Work Management — main process: persistent state, PTY sessions, hook server, notifications.
const { app, BrowserWindow, ipcMain, dialog, Notification, Menu, shell, nativeTheme, Tray, nativeImage, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const { marked } = require('marked');
const net = require('net');
const { spawn: spawnProc } = require('child_process');
const pty = require('node-pty');

const APP_NAME = 'Hangar';
// Data folder: installs from before the rename keep their folder (tabs, settings and the hooks of background
// sessions point there); new installs use the app's name.
const LEGACY_DATA_FOLDER = 'Solaris - Work Management';
const DATA_FOLDER = fs.existsSync(path.join(app.getPath('appData'), LEGACY_DATA_FOLDER)) ? LEGACY_DATA_FOLDER : APP_NAME;
app.setName(APP_NAME);
if (!process.env.CLAUDE_DECK_DATA) app.setPath('userData', path.join(app.getPath('appData'), DATA_FOLDER)); // keeps window settings (layout, font…)

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

const HOME = os.homedir();
const DATA_DIR = process.env.CLAUDE_DECK_DATA || path.join(app.getPath('appData'), DATA_FOLDER);
// one-time migration from the app's old name, so no tab is ever lost on rename
(() => {
  const old = path.join(app.getPath('appData'), 'Claude Deck');
  if (process.env.CLAUDE_DECK_DATA || fs.existsSync(path.join(DATA_DIR, 'state.json')) || !fs.existsSync(path.join(old, 'state.json'))) return;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  for (const f of ['state.json', 'state.json.bak', 'backups']) {
    const src = path.join(old, f);
    if (fs.existsSync(src)) fs.cpSync(src, path.join(DATA_DIR, f), { recursive: true });
  }
})();
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const HOOKS_FILE = path.join(DATA_DIR, 'solaris-settings.json');
fs.mkdirSync(BACKUP_DIR, { recursive: true });

const ACCOUNT_COLORS = ['#3d8af7', '#e5a34b', '#59a869', '#c75450', '#a97bd6', '#3fb5b5'];

// ---------------------------------------------------------------------------
// Persistent state (atomic writes + fsync + backups, so power loss cannot eat it)
// ---------------------------------------------------------------------------
function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  try {
    const dfd = fs.openSync(path.dirname(file), 'r');
    fs.fsyncSync(dfd);
    fs.closeSync(dfd);
  } catch (_) { /* directory fsync is best effort */ }
}

function tryRead(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (s && Array.isArray(s.tabs) && Array.isArray(s.accounts)) return s;
  } catch (_) {}
  return null;
}

const LOCAL_ID = 'local';
const isShell = a => !!a && a.kind === 'shell';

function detectAccounts() {
  const accounts = [];
  const add = (name, configDir) => accounts.push({
    id: crypto.randomUUID(), name, configDir, color: ACCOUNT_COLORS[accounts.length % ACCOUNT_COLORS.length],
  });
  for (const entry of fs.readdirSync(HOME).sort()) {
    const m = /^\.claude-([\w-]+)$/.exec(entry);
    if (!m) continue;
    const full = path.join(HOME, entry);
    try {
      if (!fs.statSync(full).isDirectory()) continue;
      if (!fs.existsSync(path.join(full, 'projects')) && !fs.existsSync(path.join(full, 'settings.json'))) continue;
    } catch (_) { continue; }
    add(m[1].charAt(0).toUpperCase() + m[1].slice(1), `~/${entry}`);
  }
  if (fs.existsSync(path.join(HOME, '.claude'))) add('Domyślne', '~/.claude');
  if (!accounts.length) add('Domyślne', '~/.claude');
  return accounts;
}

function loadState() {
  let s = tryRead(STATE_FILE) || tryRead(`${STATE_FILE}.bak`);
  if (!s) {
    const backups = fs.existsSync(BACKUP_DIR) ? fs.readdirSync(BACKUP_DIR).filter(f => f.endsWith('.json')).sort().reverse() : [];
    for (const b of backups) { s = tryRead(path.join(BACKUP_DIR, b)); if (s) break; }
  }
  if (!s) {
    s = { version: 1, accounts: detectAccounts(), tabs: [], closedTabs: [], recentDirs: [], activeTabId: null, activeAccountId: null, bounds: null };
  }
  s.closedTabs = s.closedTabs || [];
  s.recentDirs = s.recentDirs || [];
  // the plain terminal ("Ten komputer"): always present, shown in its own sidebar section
  if (!s.accounts.some(isShell)) s.accounts.push({ id: LOCAL_ID, kind: 'shell', name: 'Ten komputer', configDir: '', color: '#8a8f98' });
  if (!s.activeAccountId || !s.accounts.find(a => a.id === s.activeAccountId)) s.activeAccountId = s.accounts[0] && s.accounts[0].id;
  return s;
}

let state = loadState();
nativeTheme.themeSource = (state.ui && state.ui.source) || 'dark';
let lastBackupAt = 0;

function saveState() {
  const text = JSON.stringify(state, null, 2);
  try {
    if (fs.existsSync(STATE_FILE)) fs.copyFileSync(STATE_FILE, `${STATE_FILE}.bak`);
    writeAtomic(STATE_FILE, text);
    const now = Date.now();
    if (now - lastBackupAt > 15 * 60 * 1000) {
      lastBackupAt = now;
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      writeAtomic(path.join(BACKUP_DIR, `state-${stamp}.json`), text);
      const all = fs.readdirSync(BACKUP_DIR).filter(f => f.endsWith('.json')).sort();
      for (const old of all.slice(0, Math.max(0, all.length - 50))) fs.unlinkSync(path.join(BACKUP_DIR, old));
    }
  } catch (e) {
    console.error('saveState failed', e);
  }
}

// Runtime-only status (not persisted except `unread`)
const runtime = new Map(); // tabId -> { status, pty, buf, flushTimer }

function publicState() {
  return {
    ...state,
    tabs: state.tabs.map(t => {
      const r = runtime.get(t.id) || {};
      return { ...t, status: r.status || 'sleeping', usage: usage.get(t.id) || null, detached: r.kind === 'holder' };
    }),
    homedir: HOME,
    shell: process.env.SHELL || '/bin/zsh',
    caffeinateActive: caffeinateOn(),
    displayActive: keeperState().display,
    quitWhenIdle,
    limits: limitsView(),
  };
}

function broadcast() {
  if (win && !win.isDestroyed()) win.webContents.send('state', publicState());
  updateBadge();
  updateTraySoon();
}

function commit() { syncCaffeinate(); saveState(); broadcast(); }

// ---------------------------------------------------------------------------
// Caffeinate. The assertion is held by keeper.js (detached, runs /usr/bin/caffeinate), not by the app,
// so it keeps working while agents run in the background with the app closed.
// tab.caffeinate: true = always; 'work' = only while that agent works, cleared when it stops.
// state.keepDisplay: global "don't sleep and keep the screen on".
// ---------------------------------------------------------------------------
const CAF_DIR = path.join(DATA_DIR, 'caffeinate');
const STATUS_DIR = path.join(DATA_DIR, 'status');
const SPOOL_DIR = path.join(DATA_DIR, 'spool');
const KEEPER_STATE = path.join(DATA_DIR, 'caffeinate-state.json');
const KEEPER_PID = path.join(DATA_DIR, 'keeper.pid');
const KEEPER_JS = path.join(__dirname, 'keeper.js').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
const statusOf = id => (runtime.get(id) || {}).status || 'sleeping';
const caffeinateWanted = t => t.caffeinate === true || (t.caffeinate === 'work' && statusOf(t.id) === 'working');

let cafWritten = new Map(); // file → json last written
function syncCaffeinate() {
  const want = new Map();
  for (const t of state.tabs) if (t.caffeinate) want.set(`${t.id}.json`, JSON.stringify({ mode: t.caffeinate === 'work' ? 'work' : 'always' }));
  if (state.keepDisplay) want.set('_display.json', JSON.stringify({ mode: 'always', display: true }));
  fs.mkdirSync(CAF_DIR, { recursive: true });
  let existing = [];
  try { existing = fs.readdirSync(CAF_DIR).filter(f => f.endsWith('.json')); } catch (_) {}
  for (const f of existing) if (!want.has(f)) { try { fs.unlinkSync(path.join(CAF_DIR, f)); } catch (_) {} cafWritten.delete(f); }
  for (const [f, json] of want) {
    if (cafWritten.get(f) === json && existing.includes(f)) continue;
    fs.writeFileSync(path.join(CAF_DIR, f), json);
    cafWritten.set(f, json);
  }
  if (want.size) ensureKeeper();
}

function keeperAlive() {
  try { const pid = Number(fs.readFileSync(KEEPER_PID, 'utf8')); if (!pid) return false; process.kill(pid, 0); return true; } catch (_) { return false; }
}
let keeperSpawnedAt = 0;
function ensureKeeper() {
  if (keeperAlive() || Date.now() - keeperSpawnedAt < 3000) return;
  keeperSpawnedAt = Date.now();
  try {
    spawnProc(process.execPath, [KEEPER_JS, DATA_DIR], { detached: true, stdio: 'ignore', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, cwd: DATA_DIR }).unref();
  } catch (e) { console.error('keeper spawn failed', e); }
}
function keeperState() {
  try {
    const st = JSON.parse(fs.readFileSync(KEEPER_STATE, 'utf8'));
    if (Date.now() - st.at > 5000 || !keeperAlive()) return { active: false, display: false };
    return st;
  } catch (_) { return { active: false, display: false }; }
}
const caffeinateOn = () => keeperState().active;
// keep the UI in step with the keeper (it reacts to status files on its own)
let lastKeeper = '';
setInterval(() => {
  if (!state.tabs.some(t => t.caffeinate) && !state.keepDisplay && !lastKeeper.includes('true')) return;
  const st = keeperState();
  const key = `${st.active}|${st.display}`;
  if (key !== lastKeeper) { lastKeeper = key; broadcast(); }
}, 1500).unref();

function updateBadge() {
  const n = state.tabs.filter(t => t.unread).length;
  if (app.dock) app.dock.setBadge(n ? String(n) : '');
}

const expand = p => (p && p.startsWith('~') ? path.join(HOME, p.slice(1)) : p);
const getTab = id => state.tabs.find(t => t.id === id);
const getAccount = id => state.accounts.find(a => a.id === id);

// ---------------------------------------------------------------------------
// Hook server: Claude Code hooks POST here, so we know when an agent finished.
// ---------------------------------------------------------------------------
const HOOK_TOKEN = crypto.randomBytes(16).toString('hex');
let hookPort = 0;
// Sessions survive app restarts, so hooks can't bake in the port: they read "port token" from this file.
const ENDPOINT_FILE = path.join(DATA_DIR, 'hook-endpoint');
const STATUSLINE_SCRIPT = path.join(DATA_DIR, 'statusline.sh');
const EP_READ = 'EP=$(cat "$CLAUDE_DECK_EP" 2>/dev/null)';
const EP_URL = ev => `"http://127.0.0.1:\${EP%% *}/hook/$CLAUDE_DECK_TAB/${ev}?t=\${EP#* }"`;

function writeEndpoint() {
  fs.writeFileSync(ENDPOINT_FILE, `${hookPort} ${HOOK_TOKEN}`, { mode: 0o600 });
  fs.chmodSync(ENDPOINT_FILE, 0o600);
}

function writeStatusLineScript() {
  // reports context/cost/limits to the app, then runs the account's own status line, if it has one
  const script = `#!/bin/sh
IN=$(cat)
${EP_READ}
if [ -n "$EP" ] && [ -n "$CLAUDE_DECK_TAB" ]; then
  printf '%s' "$IN" | curl -s -m 2 -X POST -H 'Content-Type: application/json' --data-binary @- ${EP_URL('StatusLine')} >/dev/null 2>&1 &
fi
if [ -n "$SOLARIS_STATUSLINE_ORIG" ]; then printf '%s' "$IN" | sh -c "$SOLARIS_STATUSLINE_ORIG"; fi
exit 0
`;
  writeAtomic(STATUSLINE_SCRIPT, script);
  fs.chmodSync(STATUSLINE_SCRIPT, 0o755);
}

const HOOK_SCRIPT = path.join(DATA_DIR, 'hook.sh');
function writeHookScript() {
  // Runs for every hook event. Always records the tab's status (so the app knows it even after being closed),
  // then reports to the app; if the app isn't running, the event is queued in spool/ for the next start.
  const script = `#!/bin/sh
EV="$1"
IN=$(cat)
[ -n "$CLAUDE_DECK_TAB" ] && [ -n "$CLAUDE_DECK_EP" ] || exit 0
D=$(dirname "$CLAUDE_DECK_EP")
case "$EV" in
  UserPromptSubmit) ST=working ;;
  Stop) case "$IN" in *'"background_tasks":[{'*'"status":"running"'*) ST=working; BG=1 ;; *) ST=done ;; esac ;;
  SessionStart) ST=idle ;;
  Notification) case "$IN" in *idle_prompt*|*"waiting for your input"*) ST= ;; *) ST=waiting ;; esac ;;
  *) ST= ;;
esac
if [ -n "$ST" ]; then mkdir -p "$D/status"; printf '%s %s\n' "$ST" "$(date +%s)" > "$D/status/$CLAUDE_DECK_TAB"; fi
# "don't sleep until this task is done" ends with the task, even when the app is closed
F="$D/caffeinate/$CLAUDE_DECK_TAB.json"
if [ "$EV" = Stop ] && [ -z "$BG" ] && [ -f "$F" ] && grep -q '"work"' "$F"; then rm -f "$F"; fi
${EP_READ}
if [ -n "$EP" ] && printf '%s' "$IN" | curl -sf -m 3 -X POST -H 'Content-Type: application/json' --data-binary @- ${EP_URL('$EV')} >/dev/null 2>&1; then exit 0; fi
case "$EV" in PostToolUse) case "$IN" in *.htm*|*.md*|*.markdown*) ;; *) exit 0 ;; esac ;; esac
mkdir -p "$D/spool"
printf '%s' "$IN" > "$D/spool/$(date +%s)-$$-$CLAUDE_DECK_TAB-$EV.json"
exit 0
`;
  writeAtomic(HOOK_SCRIPT, script);
  fs.chmodSync(HOOK_SCRIPT, 0o755);
}

function writeHookSettings() {
  const cmd = ev => `${shQuote(HOOK_SCRIPT)} ${ev}`;
  const hook = ev => [{ hooks: [{ type: 'command', command: cmd(ev), timeout: 5 }] }];
  const settings = {
    // Never let Claude Code delete old transcripts — tabs must be resumable forever.
    cleanupPeriodDays: 36500,
    statusLine: { type: 'command', command: shQuote(STATUSLINE_SCRIPT), padding: 0 },
    hooks: {
      SessionStart: hook('SessionStart'),
      UserPromptSubmit: hook('UserPromptSubmit'),
      Stop: hook('Stop'),
      Notification: hook('Notification'),
      // lets the artifact panel pick up HTML files Claude writes
      PostToolUse: [{ matcher: 'Write|Edit|MultiEdit', hooks: [{ type: 'command', command: cmd('PostToolUse'), timeout: 5 }] }],
    },
  };
  writeAtomic(HOOKS_FILE, JSON.stringify(settings, null, 2));
}

function startHookServer() {
  return new Promise(resolve => {
    const srv = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://x');
      const m = /^\/hook\/([\w-]+)\/(\w+)$/.exec(url.pathname);
      if (req.method !== 'POST' || !m || url.searchParams.get('t') !== HOOK_TOKEN) {
        res.writeHead(404); res.end(); return;
      }
      let body = '';
      req.on('data', c => { body += c; if (body.length > 1e6) req.destroy(); });
      req.on('end', () => {
        res.writeHead(200); res.end('{}');
        let payload = {};
        try { payload = JSON.parse(body || '{}'); } catch (_) {}
        handleHook(m[1], m[2], payload);
      });
    });
    srv.listen(0, '127.0.0.1', () => { hookPort = srv.address().port; resolve(); });
  });
}

function lastAssistantText(payload) {
  if (typeof payload.last_assistant_message === 'string') return payload.last_assistant_message;
  try {
    const p = payload.transcript_path;
    if (!p || !fs.existsSync(p)) return '';
    const size = fs.statSync(p).size;
    const len = Math.min(size, 256 * 1024);
    const fd = fs.openSync(p, 'r');
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    fs.closeSync(fd);
    const lines = buf.toString('utf8').split('\n').reverse();
    for (const line of lines) {
      let o; try { o = JSON.parse(line); } catch (_) { continue; }
      if (o.type !== 'assistant' || !o.message) continue;
      const c = o.message.content;
      const text = Array.isArray(c) ? c.filter(x => x.type === 'text').map(x => x.text).join(' ') : String(c || '');
      if (text.trim()) return text;
    }
  } catch (_) {}
  return '';
}

// tabs currently on screen (several with split panes), reported by the renderer
let visibleTabs = new Set();
function isTabVisible(tabId) {
  return win && !win.isDestroyed() && win.isFocused() && win.isVisible() && (visibleTabs.has(tabId) || state.activeTabId === tabId);
}
ipcMain.on('panes:visible', (_e, ids) => {
  visibleTabs = new Set(Array.isArray(ids) ? ids : []);
  if (win && win.isFocused()) {
    let changed = false;
    for (const id of visibleTabs) { const t = getTab(id); if (t && t.unread) { t.unread = false; changed = true; } }
    if (changed) commit();
  }
});

function setStatus(tabId, status) {
  const r = runtime.get(tabId);
  if (r) r.status = status;
}

// context / cost per tab (runtime) and plan limits per account (persisted in state.limits), fed by the status line
const usage = new Map();   // tabId -> { ctxPct, ctxTokens, ctxSize, cost, model, at }
let usageTimer = null;

// Plan limits: keep a short history of readings per window, to forecast when the limit runs out.
// state.limits[accountId] = { at, fiveHour: { pct, resetsAt, samples: [[t, pct]] }, sevenDay: { … } }
const LOOKBACK = { fiveHour: 60 * 60e3, sevenDay: 12 * 3600e3 };
function recordLimit(accountId, key, raw) {
  if (!raw || raw.used_percentage == null) return false;
  state.limits = state.limits || {};
  const acc = state.limits[accountId] = state.limits[accountId] || {};
  const now = Date.now();
  const pct = Number(raw.used_percentage);
  const resetsAt = raw.resets_at ? raw.resets_at * 1000 : null;
  let w = acc[key];
  if (!w || w.resetsAt !== resetsAt) w = acc[key] = { pct, resetsAt, samples: [] }; // new window
  const last = w.samples[w.samples.length - 1];
  const changed = w.pct !== pct;
  w.pct = pct;
  if (!last || last[1] !== pct || now - last[0] > 120e3) w.samples.push([now, pct]);
  w.samples = w.samples.filter(s => now - s[0] <= LOOKBACK[key] * 2).slice(-200);
  acc.at = now;
  return changed;
}

// when the limit runs out at the current pace (null = not enough data / not using it)
function forecast(key, w, now) {
  if (!w || !w.samples || w.samples.length < 2) return null;
  const recent = w.samples.filter(s => now - s[0] <= LOOKBACK[key]);
  if (recent.length < 2) return null;
  const [t0, p0] = recent[0];
  const [t1, p1] = recent[recent.length - 1];
  if (t1 - t0 < 5 * 60e3 || p1 <= p0) return null;
  const rate = (p1 - p0) / (t1 - t0); // % per ms
  const eta = t1 + (100 - p1) / rate;
  return { eta, beforeReset: !w.resetsAt || eta < w.resetsAt };
}

function limitsView() {
  const out = {};
  const now = Date.now();
  for (const [id, acc] of Object.entries(state.limits || {})) {
    const v = { at: acc.at };
    for (const key of ['fiveHour', 'sevenDay']) {
      const w = acc[key];
      if (!w) continue;
      const expired = w.resetsAt && now >= w.resetsAt;
      v[key] = { pct: expired ? 0 : w.pct, resetsAt: expired ? null : w.resetsAt, expired: !!expired, forecast: expired ? null : forecast(key, w, now) };
    }
    out[id] = v;
  }
  return out;
}

let limitsSaveTimer = null;
const saveLimitsSoon = () => { if (!limitsSaveTimer) limitsSaveTimer = setTimeout(() => { limitsSaveTimer = null; saveState(); }, 30e3); };
// windows reset on their own: refresh the view when a reset time passes
setInterval(() => {
  const now = Date.now();
  if (Object.values(state.limits || {}).some(a => ['fiveHour', 'sevenDay'].some(k => a[k] && a[k].resetsAt && a[k].resetsAt <= now && a[k].resetsAt > now - 60e3))) broadcast();
}, 30e3).unref();
function handleStatusLine(tab, p) {
  const cw = p.context_window || {};
  const size = Number(cw.context_window_size) || 0;
  const tokens = Number(cw.total_input_tokens) || 0;
  const u = {
    ctxPct: cw.used_percentage != null ? Math.round(cw.used_percentage) : (size ? Math.round(tokens * 100 / size) : null),
    ctxTokens: tokens, ctxSize: size,
    cost: p.cost && typeof p.cost.total_cost_usd === 'number' ? p.cost.total_cost_usd : null,
    model: p.model && p.model.display_name, at: Date.now(),
  };
  const prev = usage.get(tab.id);
  usage.set(tab.id, u);
  const rl = p.rate_limits;
  let limitsChanged = false;
  if (rl) {
    limitsChanged = recordLimit(tab.accountId, 'fiveHour', rl.five_hour) | recordLimit(tab.accountId, 'sevenDay', rl.seven_day);
    saveLimitsSoon();
  }
  if (prev && prev.ctxPct === u.ctxPct && prev.cost === u.cost && !limitsChanged) return;
  if (!usageTimer) usageTimer = setTimeout(() => { usageTimer = null; broadcast(); }, 800);
}

let replay = null; // while processing the spool: collects what happened instead of notifying
function handleHook(tabId, event, payload) {
  const tab = getTab(tabId);
  if (!tab) return;
  if (event === 'StatusLine') { handleStatusLine(tab, payload); return; }
  let changed = false;
  if (payload.session_id && payload.session_id !== tab.sessionId) {
    tab.sessionId = payload.session_id; // follows /clear, /resume, forks …
    changed = true;
  }
  if (payload.cwd && payload.cwd !== tab.cwd && fs.existsSync(payload.cwd)) { tab.cwd = payload.cwd; changed = true; }

  // Background work (Bash/agents run in the background): the main turn ends with Stop, but the task keeps going.
  // When it finishes, Claude starts a new turn by itself with a <task-notification> prompt, and Stops again.
  const bgRunning = event === 'Stop' && Array.isArray(payload.background_tasks)
    ? payload.background_tasks.filter(b => b && b.status === 'running').length : 0;

  if (event === 'Stop' && payload.last_assistant_message && collectMentions(tab, payload.last_assistant_message)) changed = true;

  if (event === 'UserPromptSubmit') {
    if (!replay) turnStart.set(tabId, Date.now());
    setStatus(tabId, 'working');
    if (/^\s*<task-notification>/.test(String(payload.prompt || ''))) {
      // not the user's prompt: a background task reporting back; keep the last real prompt and unread state
    } else {
      tab.lastPrompt = String(payload.prompt || '').slice(0, 200);
      tab.unread = false;
      tab.bgTasks = 0; // set again by the next Stop if something is still running
    }
    changed = true;
  } else if (event === 'Stop' && bgRunning) {
    // still working in the background: no "done", no green dot, no notification, caffeinate stays on
    setStatus(tabId, 'working');
    tab.bgTasks = bgRunning;
    tab.lastActivity = Date.now();
    changed = true;
  } else if (event === 'Stop') {
    tab.bgTasks = 0;
    setStatus(tabId, 'done');
    tab.lastActivity = Date.now();
    if (tab.caffeinate === 'work') {
      tab.caffeinate = false;
      notify(tab, '☕ Usypianie znów włączone', 'Agent skończył zadanie, blokada usypiania została zdjęta.');
    }
    if (!isTabVisible(tabId)) {
      tab.unread = 'done';
      notify(tab, 'Agent odpowiedział', lastAssistantText(payload));
    }
    changed = true;
  } else if (event === 'Notification') {
    // idle reminders are noise once Stop already fired
    if (payload.notification_type === 'idle_prompt' || /waiting for your input/i.test(payload.message || '')) {
      if (changed) commit();
      return;
    }
    setStatus(tabId, 'waiting');
    if (!isTabVisible(tabId)) {
      tab.unread = 'waiting';
      notify(tab, 'Agent czeka na Ciebie', payload.message || 'Potrzebna decyzja');
    }
    changed = true;
  } else if (event === 'PostToolUse') {
    const fp = payload.tool_input && payload.tool_input.file_path;
    if (fp && ARTIFACT_FILE.test(fp)) {
      const abs = path.isAbsolute(fp) ? fp : path.resolve(expand(tab.cwd), fp);
      addArtifact(tab, abs);
      send('artifact:changed', abs);
      send('artifact:auto', tab.id, abs);
      changed = true;
    }
  } else if (event === 'SessionStart') {
    if ((runtime.get(tabId) || {}).status === 'starting') setStatus(tabId, 'idle');
    changed = true;
  }
  if (changed) commit();
  maybeQuitWhenIdle();
}

function notify(tab, title, body) {
  if (replay) { replay.push({ tab, title }); return; }
  if (!Notification.isSupported()) return;
  const acc = getAccount(tab.accountId);
  const n = new Notification({
    title: `${title} · ${tab.title}`,
    subtitle: acc ? acc.name : undefined,
    body: (body || '').replace(/\s+/g, ' ').slice(0, 220),
    silent: false,
  });
  n.on('click', () => {
    if (!win) return;
    win.show(); win.focus();
    activateTab(tab.id);
  });
  n.show();
  if (app.dock && win && !win.isFocused()) app.dock.bounce('informational');
}

// ---------------------------------------------------------------------------
// PTY sessions
// ---------------------------------------------------------------------------
const shQuote = s => `'${String(s).replace(/'/g, `'\\''`)}'`;

function transcriptExists(account, sessionId) {
  const projects = path.join(expand(account.configDir) || path.join(HOME, '.claude'), 'projects');
  try {
    for (const d of fs.readdirSync(projects)) {
      if (fs.existsSync(path.join(projects, d, `${sessionId}.jsonl`))) return true;
    }
  } catch (_) {}
  return false;
}

function accountStatusLine(cfgDir) {
  try {
    const sl = JSON.parse(fs.readFileSync(path.join(cfgDir, 'settings.json'), 'utf8')).statusLine;
    return sl && sl.type === 'command' && sl.command ? sl.command : null;
  } catch (_) { return null; }
}

function buildEnv(tab, account) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_') || k === 'CLAUDE_CONFIG_DIR' || k.startsWith('ELECTRON_')) delete env[k];
  }
  const cfg = isShell(account) ? null : expand(account.configDir);
  // ~/.claude is Claude Code's built-in default; only set the var for other dirs
  if (cfg && path.resolve(cfg) !== path.join(HOME, '.claude')) env.CLAUDE_CONFIG_DIR = cfg;
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.TERM_PROGRAM = 'Hangar';
  env.LANG = env.LANG || 'pl_PL.UTF-8';
  env.LC_CTYPE = env.LC_CTYPE || 'UTF-8';
  delete env.CLAUDE_DECK_PORT; delete env.CLAUDE_DECK_TOKEN;
  env.CLAUDE_DECK_EP = ENDPOINT_FILE;
  env.CLAUDE_DECK_TAB = tab.id;
  const own = !isShell(account) && accountStatusLine(cfg || path.join(HOME, '.claude'));
  if (own) env.SOLARIS_STATUSLINE_ORIG = own; else delete env.SOLARIS_STATUSLINE_ORIG;
  return env;
}

// Each session runs in a detached "holder" process (holder.js, run by this same binary in Node mode),
// so quitting or updating the app never kills an agent. If a holder can't start, fall back to an in-process PTY.
const SOCK_DIR = path.join('/tmp', `solaris-${process.getuid()}`);
const HOLDER_JS = path.join(__dirname, 'holder.js').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
// keep the app.asar path: node-pty itself rewrites it to app.asar.unpacked for its spawn-helper
const PTY_MODULE = path.dirname(require.resolve('node-pty/package.json'));

function wireOutput(tabId, r) {
  return d => {
    r.buf += d;
    r.history += d;
    if (r.history.length > 400000) r.history = r.history.slice(-300000);
    if (!r.flushTimer) {
      r.flushTimer = setTimeout(() => { r.flushTimer = null; const out = r.buf; r.buf = ''; send('pty:data', tabId, out); }, 6);
    }
  };
}

// Printed by the tab's shell when `claude` is not on its PATH (e.g. on a fresh Mac).
// The command stays plain text (printf turns \033 and \r\n into control characters), so it reads cleanly in ps or logs.
const CLAUDE_MISSING_GUARD = `command -v claude >/dev/null 2>&1 || { printf ${shQuote(
  '\\r\\n\\033[1;33mNie znaleziono programu „claude” (Claude Code).\\033[0m\\r\\n\\r\\n'
  + 'Zainstaluj go w Terminalu:\\r\\n\\r\\n    \\033[1mcurl -fsSL https://claude.ai/install.sh | bash\\033[0m\\r\\n\\r\\n'
  + 'Potem naciśnij Enter (albo „Spróbuj ponownie”). Instrukcja: menu Pomoc → Jak dodać konto Claude.\\r\\n')}; exit 127; }; `;

function finishExit(tabId, r, code) {
  if (r.flushTimer) { clearTimeout(r.flushTimer); r.flushTimer = null; send('pty:data', tabId, r.buf); r.buf = ''; }
  if (runtime.get(tabId) !== r) return;
  runtime.set(tabId, { status: 'exited' });
  const tab = getTab(tabId);
  if (tab) { delete tab.holder; if (tab.caffeinate === 'work') tab.caffeinate = false; }
  send('pty:exit', tabId, code);
  commit();
  maybeQuitWhenIdle();
}

function connectHolder(sock) {
  return new Promise((resolve, reject) => {
    const c = net.connect(sock);
    c.once('connect', () => { c.removeAllListeners('error'); resolve(c); });
    c.once('error', reject);
  });
}

function attachHolder(tabId, conn, sock, banner) {
  const r = { kind: 'holder', conn, sock, status: 'starting', buf: '', flushTimer: null, history: '', exited: false };
  const out = wireOutput(tabId, r);
  const frame = (type, payload) => {
    const body = Buffer.from(String(payload), 'utf8');
    const head = Buffer.alloc(5); head.write(type, 0, 1, 'latin1'); head.writeUInt32BE(body.length, 1);
    if (!conn.destroyed) conn.write(Buffer.concat([head, body]));
  };
  r.write = d => frame('i', d);
  r.resize = (cols, rows) => frame('r', JSON.stringify({ cols, rows }));
  r.kill = () => { r.killed = true; frame('k', ''); setTimeout(() => conn.destroy(), 4000).unref(); };
  r.detach = () => { r.detached = true; conn.destroy(); };
  let buf = Buffer.alloc(0);
  let firstHistory = true;
  conn.on('data', chunk => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    while (buf.length >= 5) {
      const len = buf.readUInt32BE(1);
      if (buf.length < 5 + len) break;
      const type = buf.toString('latin1', 0, 1);
      const body = buf.subarray(5, 5 + len);
      buf = buf.subarray(5 + len);
      if (type === 'o') out(body.toString('utf8'));
      else if (type === 'h') {
        if (firstHistory && body.length) out(banner + body.toString('utf8'));
        firstHistory = false;
      } else if (type === 'p') { try { r.pid = JSON.parse(body.toString('utf8')).pid; } catch (_) {} }
      else if (type === 'x') { r.exited = true; let code = 0; try { code = JSON.parse(body.toString('utf8')).code; } catch (_) {} finishExit(tabId, r, code); }
    }
  });
  conn.on('error', () => {});
  conn.on('close', () => {
    if (r.exited || r.detached) return;
    if (r.killed) { finishExit(tabId, r, 0); return; }
    // holder vanished without reporting an exit (crash / killed from outside)
    finishExit(tabId, r, -1);
  });
  runtime.set(tabId, r);
  return r;
}

async function spawnHolder(tabId, spec) {
  fs.mkdirSync(SOCK_DIR, { recursive: true, mode: 0o700 });
  const sock = path.join(SOCK_DIR, `${crypto.randomBytes(6).toString('hex')}.s`);
  const specFile = path.join(SOCK_DIR, `${crypto.randomBytes(6).toString('hex')}.json`);
  fs.writeFileSync(specFile, JSON.stringify({ ...spec, socket: sock, ptyModule: PTY_MODULE }), { mode: 0o600 });
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  const child = spawnProc(process.execPath, [HOLDER_JS, specFile], { detached: true, stdio: 'ignore', env, cwd: SOCK_DIR });
  child.unref();
  for (let i = 0; i < 60; i++) {
    await new Promise(res => setTimeout(res, 50));
    try { return { conn: await connectHolder(sock), sock }; } catch (_) {}
  }
  try { process.kill(child.pid); } catch (_) {}
  try { fs.unlinkSync(specFile); } catch (_) {}
  return null;
}

function startLocal(tabId, spec) {
  const p = pty.spawn(spec.file, spec.args, { name: 'xterm-256color', cols: spec.cols, rows: spec.rows, cwd: spec.cwd, env: spec.env });
  const r = { kind: 'local', pty: p, status: 'starting', buf: '', flushTimer: null, history: '' };
  r.write = d => p.write(d);
  r.resize = (c, rw) => { try { p.resize(c, rw); } catch (_) {} };
  r.kill = () => { try { p.kill(); } catch (_) {} };
  r.detach = r.kill; // no holder: the session cannot outlive the app
  p.onData(wireOutput(tabId, r));
  p.onExit(({ exitCode }) => finishExit(tabId, r, exitCode));
  runtime.set(tabId, r);
  return r;
}

const REATTACH_BANNER = '\x1b[2m↻ Podłączono do sesji, która działała w tle\x1b[0m\r\n';
// status recorded by hook.sh, valid even if the app was closed when it happened
function savedStatus(tabId) {
  try {
    const st = fs.readFileSync(path.join(STATUS_DIR, tabId), 'utf8').split(' ')[0];
    return ['working', 'done', 'waiting', 'idle'].includes(st) ? st : 'idle';
  } catch (_) { return 'idle'; }
}

// At startup: re-attach every session still running in a holder, so their status is live
// even for tabs that aren't shown yet.
async function attachRunningHolders() {
  await Promise.all(state.tabs.filter(t => t.holder && fs.existsSync(t.holder)).map(async tab => {
    try {
      const conn = await connectHolder(tab.holder);
      const r = attachHolder(tab.id, conn, tab.holder, REATTACH_BANNER);
      r.status = savedStatus(tab.id);
      r.needsRepaint = true;
    } catch (_) { delete tab.holder; }
  }));
}

// Events that arrived while the app was closed → apply them, then one summary notification.
function processSpool() {
  let files = [];
  try { files = fs.readdirSync(SPOOL_DIR).filter(f => f.endsWith('.json')); } catch (_) { return; }
  if (!files.length) return;
  const items = files.map(f => {
    const m = /^(\d+)-(\d+)-([0-9a-f-]{36})-(\w+)\.json$/.exec(f);
    let at = 0; try { at = fs.statSync(path.join(SPOOL_DIR, f)).mtimeMs; } catch (_) {}
    return m && { f, tabId: m[3], event: m[4], at };
  }).filter(Boolean).sort((a, b) => a.at - b.at);
  replay = [];
  for (const it of items) {
    let payload = {};
    try { payload = JSON.parse(fs.readFileSync(path.join(SPOOL_DIR, it.f), 'utf8') || '{}'); } catch (_) {}
    try { handleHook(it.tabId, it.event, payload); } catch (e) { console.error('spool replay', e); }
  }
  for (const f of files) { try { fs.unlinkSync(path.join(SPOOL_DIR, f)); } catch (_) {} }
  const events = replay; replay = null;
  // summarise per tab: the last thing that happened to it
  const last = new Map();
  for (const e of events) if (!e.title.startsWith('☕')) last.set(e.tab.id, e);
  if (!last.size || !Notification.isSupported()) return;
  const done = [...last.values()].filter(e => e.tab.unread === 'done').map(e => e.tab.title);
  const waiting = [...last.values()].filter(e => e.tab.unread === 'waiting').map(e => e.tab.title);
  const parts = [];
  if (done.length) parts.push(`skończyli: ${done.join(', ')}`);
  if (waiting.length) parts.push(`czekają na Ciebie: ${waiting.join(', ')}`);
  if (!parts.length) return;
  const n = new Notification({ title: 'Gdy aplikacja była zamknięta', body: parts.join(' · ').slice(0, 220) });
  n.on('click', () => { if (win) { win.show(); win.focus(); const first = [...last.values()].find(e => e.tab.unread); if (first) activateTab(first.tab.id); } });
  n.show();
}

// tabs in "until done" mode whose task finished while the app was closed (hook.sh removed their file)
function reconcileCaffeinate() {
  if (!fs.existsSync(CAF_DIR)) return;
  for (const t of state.tabs) {
    if (t.caffeinate === 'work' && !fs.existsSync(path.join(CAF_DIR, `${t.id}.json`))) t.caffeinate = false;
  }
}

const starting = new Set();
async function startPty(tabId, cols, rows) {
  const tab = getTab(tabId);
  if (!tab || starting.has(tabId)) return;
  const existing = runtime.get(tabId);
  if (existing && existing.write) {
    // renderer reconnected (reload/crash): replay recent output, then let Claude redraw
    if (existing.history) send('pty:data', tabId, existing.history);
    if (existing.needsRepaint) {
      // first time this window shows a session that ran in the background: nudge the size so Claude repaints
      existing.needsRepaint = false;
      existing.resize(Math.max(20, cols - 1), rows);
      setTimeout(() => existing.resize(cols, rows), 120);
    } else existing.resize(cols, rows);
    return;
  }
  starting.add(tabId);
  try {
    // 1) a holder from before the app restarted is still running this session → just re-attach
    if (tab.holder && fs.existsSync(tab.holder)) {
      try {
        const conn = await connectHolder(tab.holder);
        const r = attachHolder(tabId, conn, tab.holder, REATTACH_BANNER);
        r.status = savedStatus(tabId);
        // nudge the size so Claude repaints the screen for this window
        r.resize(Math.max(20, cols - 1), rows);
        setTimeout(() => r.resize(cols, rows), 120);
        commit();
        return;
      } catch (_) { delete tab.holder; }
    }

    const account = getAccount(tab.accountId) || state.accounts[0];
    const shellTab = isShell(account);
    const resume = !shellTab && tab.sessionId && transcriptExists(account, tab.sessionId);
    if (!tab.sessionId) tab.sessionId = crypto.randomUUID();
    tab.bgTasks = 0; // a new process: its background tasks (if any) died with the old one
    const claudeArgs = [resume ? '--resume' : '--session-id', tab.sessionId, '--settings', HOOKS_FILE, ...(tab.extraArgs || [])];
    const spec = {
      file: process.env.SHELL || '/bin/zsh',
      // a plain terminal: the user's login shell, nothing else
      args: shellTab ? ['-l', '-i'] : ['-l', '-i', '-c', `${CLAUDE_MISSING_GUARD}exec claude ${claudeArgs.map(shQuote).join(' ')}`],
      cwd: fs.existsSync(expand(tab.cwd)) ? expand(tab.cwd) : HOME,
      env: buildEnv(tab, account), cols: cols || 120, rows: rows || 32,
    };
    if (!shellTab) send('pty:data', tabId, `\x1b[2m${resume ? '↻ Wznawiam sesję' : '＋ Nowa sesja'} ${tab.sessionId} · ${account.name} · ${spec.cwd}\x1b[0m\r\n`);

    let h = null;
    if (process.env.SOLARIS_NO_HOLDER !== '1') { try { h = await spawnHolder(tabId, spec); } catch (_) { h = null; } }
    if (h) {
      const r = attachHolder(tabId, h.conn, h.sock, '');
      if (shellTab) r.status = 'idle'; // no Claude hooks report in from a plain shell
      tab.holder = h.sock;
    } else {
      try { const r = startLocal(tabId, spec); if (shellTab) r.status = 'idle'; } catch (e) {
        send('pty:data', tabId, `\r\n\x1b[31mNie udało się uruchomić: ${e.message}\x1b[0m\r\n`);
        return;
      }
      send('pty:data', tabId, '\x1b[33m(tryb awaryjny: ta sesja zakończy się razem z aplikacją)\x1b[0m\r\n');
      delete tab.holder;
    }
    tab.lastOpened = Date.now();
    commit();
  } finally {
    starting.delete(tabId);
  }
}

function killPty(tabId) {
  const r = runtime.get(tabId);
  if (r && r.kill) r.kill();
  runtime.delete(tabId);
  const tab = getTab(tabId);
  if (tab && tab.holder) {
    // not attached in this run (sleeping tab whose holder is still alive): stop it directly
    if (!r || !r.kill) connectHolder(tab.holder).then(c => { const h = Buffer.alloc(5); h.write('k', 0, 1, 'latin1'); c.end(h); }).catch(() => {});
    delete tab.holder;
  }
}

// ---------------------------------------------------------------------------
// Quitting: by default sessions keep running in their holders
// ---------------------------------------------------------------------------
let quitWhenIdle = false;
const workingTabs = () => state.tabs.filter(t => statusOf(t.id) === 'working');
function maybeQuitWhenIdle() {
  if (quitWhenIdle && !workingTabs().length) { quitWhenIdle = false; setTimeout(() => app.quit(), 400); }
}
function setQuitWhenIdle(on) {
  quitWhenIdle = !!on;
  broadcast();
  maybeQuitWhenIdle();
}
async function quitAndStopAll() {
  const busy = workingTabs();
  if (busy.length) {
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning', buttons: ['Zatrzymaj i zakończ', 'Anuluj'], defaultId: 1, cancelId: 1,
      message: `${busy.length === 1 ? 'Agent wciąż pracuje' : `${busy.length} agentów wciąż pracuje`}`,
      detail: `${busy.map(t => `• ${t.title}`).join('\n')}\n\nZatrzymanie przerwie ich zadania. Rozmowy da się wznowić, ale przerwaną pracę trzeba będzie zlecić ponownie.`,
    });
    if (response !== 0) return;
  }
  stopAllOnQuit = true;
  for (const t of state.tabs) { killPty(t.id); t.caffeinate = false; }
  state.keepDisplay = false;
  syncCaffeinate();
  saveState();
  await new Promise(res => setTimeout(res, 700)); // let the kill frames reach the holders
  app.quit();
}
let stopAllOnQuit = false;

function send(channel, ...args) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}

// ---------------------------------------------------------------------------
// Tabs / accounts
// ---------------------------------------------------------------------------
function rememberDir(dir) {
  state.recentDirs = [dir, ...state.recentDirs.filter(d => d !== dir)].slice(0, 12);
}

function createTab({ accountId, cwd, title }) {
  const account = getAccount(accountId) || getAccount(state.activeAccountId) || state.accounts[0];
  const dir = cwd && fs.existsSync(expand(cwd)) ? expand(cwd) : HOME;
  const tab = {
    id: crypto.randomUUID(),
    accountId: account.id,
    cwd: dir,
    title: (title && title.trim()) || path.basename(dir) || '~',
    sessionId: crypto.randomUUID(),
    createdAt: Date.now(),
    lastActivity: Date.now(),
    unread: false,
  };
  touchTab(getTab(state.activeTabId));
  touchTab(tab);
  state.tabs.push(tab);
  state.activeTabId = tab.id;
  state.activeAccountId = account.id;
  rememberDir(dir);
  commit();
  return tab;
}

// When a tab was last the active one: switching back to an account returns to it
const touchTab = t => { if (t) t.lastFocused = Date.now(); };
const recentFirst = (a, b) => (b.lastFocused || 0) - (a.lastFocused || 0) || (b.lastOpened || 0) - (a.lastOpened || 0);

function activateTab(id) {
  const tab = getTab(id);
  if (!tab) return;
  touchTab(getTab(state.activeTabId));
  touchTab(tab);
  state.activeTabId = id;
  state.activeAccountId = tab.accountId;
  if (tab.unread) tab.unread = false;
  commit();
  send('focus-tab', id);
}

function closeTab(id) {
  const idx = state.tabs.findIndex(t => t.id === id);
  if (idx < 0) return;
  killPty(id);
  const [tab] = state.tabs.splice(idx, 1);
  state.closedTabs = [{ ...tab, closedAt: Date.now(), unread: false, caffeinate: false, holder: undefined }, ...state.closedTabs].slice(0, 30);
  if (state.activeTabId === id) {
    // back to the tab used before this one (same account first)
    const same = state.tabs.filter(t => t.accountId === tab.accountId).sort(recentFirst);
    const next = same[0] || state.tabs.slice().sort(recentFirst)[0];
    state.activeTabId = next ? next.id : null;
    touchTab(next);
  }
  commit();
}

function reopenTab(id) {
  const i = id ? state.closedTabs.findIndex(t => t.id === id) : 0;
  if (i < 0 || !state.closedTabs[i]) return null;
  const [tab] = state.closedTabs.splice(i, 1);
  delete tab.closedAt;
  if (!getAccount(tab.accountId)) tab.accountId = state.accounts[0].id;
  touchTab(getTab(state.activeTabId));
  touchTab(tab);
  state.tabs.push(tab);
  state.activeTabId = tab.id;
  state.activeAccountId = tab.accountId;
  commit();
  return tab;
}

// ---------------------------------------------------------------------------
// Artifacts: HTML files / URLs shown in the right-hand panel, remembered per tab
// ---------------------------------------------------------------------------
const isUrl = s => /^(https?|file):\/\//i.test(s);

const ARTIFACT_FILE = /\.(html?|md|markdown)$/i;
const isMd = s => /\.(md|markdown)$/i.test(s) && !/^https?:/i.test(s);

// activate: false = only put it on the list (a file the agent merely mentioned), keep showing the current one
function addArtifact(tab, src, { activate = true } = {}) {
  src = isUrl(src) ? src : path.resolve(expand(src));
  const list = (tab.artifacts || []).filter(a => a.src !== src);
  const title = isUrl(src) ? src.replace(/^\w+:\/\//, '') : path.basename(src);
  tab.artifacts = [{ src, title, addedAt: Date.now() }, ...list].slice(0, 25);
  if (activate || !tab.activeArtifact || !tab.artifacts.some(a => a.src === tab.activeArtifact)) tab.activeArtifact = src;
}

// .html / .md files named in Claude's reply ("Zapisałem raport w docs/raport.md"), existing ones only
function mentionedArtifacts(text, cwd) {
  if (!text) return [];
  const base = expand(cwd) || HOME;
  const cands = [];
  for (const m of String(text).matchAll(/`([^`\n]+?\.(?:html?|md|markdown))(?::\d+)*`/gi)) cands.push(m[1]);
  for (const m of String(text).matchAll(/(?:file:\/\/)?([~\w./@+-][^\s`'"()<>[\]|*]*?\.(?:html?|md|markdown))(?![\w/-])/gi)) cands.push(m[1]);
  const out = [];
  for (let p of cands) {
    p = p.trim();
    if (/^[a-z]+:\/\//i.test(p) || /^www\./i.test(p)) continue; // web links
    const abs = p.startsWith('~') ? expand(p) : path.resolve(base, p);
    if (out.includes(abs)) continue;
    try { if (!fs.statSync(abs).isFile()) continue; } catch (_) { continue; }
    out.push(abs);
    if (out.length >= 10) break;
  }
  return out;
}

const turnStart = new Map(); // tabId -> when the current turn began (to tell files written now from old ones)
function collectMentions(tab, text) {
  const found = mentionedArtifacts(text, tab.cwd);
  if (!found.length) return false;
  const since = (turnStart.get(tab.id) || Date.now() - 15 * 60e3) - 5000;
  let fresh = null;
  for (const p of found.slice().reverse()) addArtifact(tab, p, { activate: false }); // first mentioned ends up on top
  for (const p of found) { try { if (fs.statSync(p).mtimeMs >= since) { fresh = p; break; } } catch (_) {} }
  if (fresh) {
    // written or changed in this turn: show it (and slide the panel out if "auto" is on)
    tab.activeArtifact = fresh;
    send('artifact:changed', fresh);
    send('artifact:auto', tab.id, fresh);
  }
  return true;
}

// Markdown is shown as a rendered page: converted to HTML in the data folder, re-rendered on every (re)load
const MD_DIR = path.join(DATA_DIR, 'md-view');
const escHtml = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const MD_CSS = `:root{color-scheme:light dark;--fg:#1f2328;--bg:#fff;--muted:#59636e;--border:#d1d9e0;--code:#f6f8fa;--link:#0969da}
@media (prefers-color-scheme:dark){:root{--fg:#e6edf3;--bg:#0d1117;--muted:#9198a1;--border:#3d444d;--code:#151b23;--link:#4493f8}}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif}
main{max-width:880px;margin:0 auto;padding:28px 32px 60px}
h1,h2{border-bottom:1px solid var(--border);padding-bottom:.3em}h1,h2,h3,h4{margin:1.4em 0 .6em;line-height:1.25}h1:first-child{margin-top:0}
a{color:var(--link)}code{font:12.5px/1.5 Menlo,monospace;background:var(--code);padding:.15em .35em;border-radius:5px}
pre{background:var(--code);padding:14px 16px;border-radius:8px;overflow:auto}pre code{padding:0;background:none}
blockquote{margin:0;padding:0 1em;color:var(--muted);border-left:.25em solid var(--border)}
table{border-collapse:collapse;display:block;overflow:auto}th,td{border:1px solid var(--border);padding:6px 13px}tr:nth-child(2n){background:var(--code)}
img{max-width:100%}hr{border:0;border-top:1px solid var(--border);margin:24px 0}li+li{margin-top:.25em}
.meta{color:var(--muted);font-size:12px;margin-bottom:18px}`;
function renderMarkdown(src) {
  fs.mkdirSync(MD_DIR, { recursive: true });
  const out = path.join(MD_DIR, `${crypto.createHash('sha1').update(src).digest('hex').slice(0, 16)}.html`);
  let body;
  try {
    const text = fs.readFileSync(src, 'utf8').replace(/^---\n[\s\S]*?\n---\n/, ''); // front matter
    body = marked.parse(text, { gfm: true });
  } catch (e) { body = `<p>Nie udało się odczytać pliku: ${escHtml(e.message)}</p>`; }
  const baseHref = `file://${path.dirname(src).split('/').map(encodeURIComponent).join('/')}/`;
  fs.writeFileSync(out, `<!DOCTYPE html><html><head><meta charset="utf-8"><base href="${escHtml(baseHref)}"><title>${escHtml(path.basename(src))}</title><style>${MD_CSS}</style></head><body><main><div class="meta">${escHtml(src.replace(HOME, '~'))}</div>${body}</main></body></html>`);
  return `file://${out.split('/').map(encodeURIComponent).join('/')}`;
}
ipcMain.handle('artifact:url', (_e, src) => (typeof src === 'string' && isMd(src) && path.isAbsolute(src) && fs.existsSync(src) ? renderMarkdown(src) : null));

let watched = null; // { file, watcher, timer }
function watchArtifact(src) {
  if (watched && watched.file === src) return;
  if (watched) { try { watched.watcher.close(); } catch (_) {} clearTimeout(watched.timer); watched = null; }
  if (!src || isUrl(src) || !fs.existsSync(src)) return;
  try {
    const w = { file: src, timer: null, watcher: null };
    // watch the folder: editors and Claude replace files via rename, which kills a file watch
    w.watcher = fs.watch(path.dirname(src), (_ev, name) => {
      if (name && name !== path.basename(src)) return;
      clearTimeout(w.timer);
      w.timer = setTimeout(() => send('artifact:changed', src), 150);
    });
    watched = w;
  } catch (_) {}
}

ipcMain.handle('artifact:open', (_e, tabId, src) => {
  const t = getTab(tabId);
  if (!t || !src) return;
  addArtifact(t, String(src).trim());
  commit();
});
ipcMain.handle('artifact:select', (_e, tabId, src) => {
  const t = getTab(tabId);
  if (t) { t.activeArtifact = src; commit(); }
});
ipcMain.handle('artifact:remove', (_e, tabId, src) => {
  const t = getTab(tabId);
  if (!t) return;
  t.artifacts = (t.artifacts || []).filter(a => a.src !== src);
  if (t.activeArtifact === src) t.activeArtifact = t.artifacts[0] ? t.artifacts[0].src : null;
  commit();
});
ipcMain.handle('artifact:watch', (_e, src) => watchArtifact(src));
// Always a browser: Markdown is rendered first, local HTML goes through a file:// URL (not "open with" the default editor)
ipcMain.handle('artifact:external', (_e, src) => {
  if (typeof src !== 'string' || !src) return;
  if (isUrl(src)) return shell.openExternal(src);
  if (!path.isAbsolute(src) || !fs.existsSync(src)) return;
  return shell.openExternal(isMd(src) ? renderMarkdown(src) : `file://${src.split('/').map(encodeURIComponent).join('/')}`);
});
ipcMain.handle('url:open', (_e, url) => { if (typeof url === 'string' && /^(https?|mailto):/i.test(url)) return shell.openExternal(url); });
ipcMain.handle('artifact:reveal', (_e, src) => { if (!isUrl(src)) shell.showItemInFolder(src); });
ipcMain.handle('dialog:pickHtml', async (_e, start) => {
  const r = await dialog.showOpenDialog(win, {
    properties: ['openFile'], defaultPath: expand(start) || HOME,
    filters: [{ name: 'HTML i Markdown', extensions: ['html', 'htm', 'md', 'markdown'] }, { name: 'Wszystkie', extensions: ['*'] }],
  });
  return r.canceled ? null : r.filePaths[0];
});

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------
ipcMain.handle('state:get', () => publicState());

// ---------------------------------------------------------------------------
// Clickable file paths in terminal output
// ---------------------------------------------------------------------------
const EDITORS = [
  { id: 'cursor', name: 'Cursor', app: 'Cursor.app', url: 'cursor' },
  { id: 'vscode', name: 'Visual Studio Code', app: 'Visual Studio Code.app', url: 'vscode' },
  { id: 'windsurf', name: 'Windsurf', app: 'Windsurf.app', url: 'windsurf' },
  { id: 'zed', name: 'Zed', app: 'Zed.app', url: 'zed' },
  { id: 'sublime', name: 'Sublime Text', app: 'Sublime Text.app', cli: 'Contents/SharedSupport/bin/subl' },
  { id: 'xcode', name: 'Xcode', app: 'Xcode.app', xed: true },
];
function editorPath(e) {
  for (const dir of ['/Applications', path.join(HOME, 'Applications')]) {
    const p = path.join(dir, e.app); if (fs.existsSync(p)) return p;
  }
  return null;
}
ipcMain.handle('editors:list', () => EDITORS.filter(editorPath).map(e => ({ id: e.id, name: e.name })));
const MAX_RESOLVE = 200;
ipcMain.handle('paths:resolve', (_e, tabId, list) => {
  const tab = getTab(tabId); const base = tab ? expand(tab.cwd) : HOME;
  const out = {};
  for (const raw of (list || []).slice(0, MAX_RESOLVE)) {
    const p = String(raw);
    const abs = p.startsWith('~') ? expand(p) : path.resolve(base, p);
    try { const st = fs.statSync(abs); out[p] = { abs, dir: st.isDirectory() }; } catch (_) {}
  }
  return out;
});
ipcMain.handle('path:open', async (_e, { abs, line, col, editor, dir }) => {
  if (typeof abs !== 'string' || !path.isAbsolute(abs) || !fs.existsSync(abs)) return { error: 'Plik nie istnieje' };
  if (editor === 'finder') { shell.showItemInFolder(abs); return { ok: true }; }
  if (dir || fs.statSync(abs).isDirectory()) { await shell.openPath(abs); return { ok: true }; }
  let e = null;
  if (editor === 'auto') e = EDITORS.filter(x => x.id !== 'xcode').find(editorPath) || null;
  else if (editor && editor !== 'system') e = EDITORS.find(x => x.id === editor && editorPath(x)) || null;
  const ln = Math.max(1, parseInt(line, 10) || 1); const cl = Math.max(1, parseInt(col, 10) || 1);
  try {
    if (e && e.url) { await shell.openExternal(`${e.url}://file${encodeURI(abs)}:${ln}:${cl}`); return { ok: true }; }
    if (e && e.cli) { spawnProc(path.join(editorPath(e), e.cli), [`${abs}:${ln}:${cl}`], { detached: true, stdio: 'ignore' }).unref(); return { ok: true }; }
    if (e && e.xed) { spawnProc('/usr/bin/xed', ['-l', String(ln), abs], { detached: true, stdio: 'ignore' }).unref(); return { ok: true }; }
  } catch (_) { /* fall back to the default app */ }
  const err = await shell.openPath(abs);
  return err ? { error: err } : { ok: true };
});
// theme chosen in Settings: native parts (menus, scrollbars, dialogs) follow it; bg avoids a flash on the next start
ipcMain.on('ui:appearance', (_e, a) => {
  if (!a || !['dark', 'light', 'system'].includes(a.source)) return;
  nativeTheme.themeSource = a.source;
  if (/^#[0-9a-f]{6}$/i.test(a.bg || '') && win) win.setBackgroundColor(a.bg);
  if (state.ui?.source !== a.source || state.ui?.bg !== a.bg) { state.ui = { source: a.source, bg: a.bg }; saveState(); }
});
// clipboard calls are async in Electron 45 (they return promises)
ipcMain.handle('clipboard:write', async (_e, text) => { await clipboard.writeText(String(text == null ? '' : text)); return true; });
ipcMain.handle('clipboard:read', async () => String((await clipboard.readText()) || ''));
ipcMain.handle('tab:create', (_e, opts) => createTab(opts || {}));
ipcMain.handle('tab:close', (_e, id) => closeTab(id));
ipcMain.handle('tab:reopen', (_e, id) => reopenTab(id));
ipcMain.handle('tab:activate', (_e, id) => activateTab(id));
ipcMain.handle('tab:rename', (_e, id, title) => {
  const t = getTab(id);
  if (t && title && title.trim()) { t.title = title.trim().slice(0, 60); commit(); }
});
ipcMain.handle('tab:move', (_e, id, toIndex) => {
  const from = state.tabs.findIndex(t => t.id === id);
  if (from < 0) return;
  const [t] = state.tabs.splice(from, 1);
  state.tabs.splice(Math.max(0, Math.min(toIndex, state.tabs.length)), 0, t);
  commit();
});
ipcMain.handle('tab:caffeinate', (_e, id, mode) => {
  const t = getTab(id);
  if (!t) return;
  // mode: undefined = toggle "always", 'work' = toggle "until this task is done", false = off
  if (mode === undefined) t.caffeinate = t.caffeinate ? false : true;
  else if (mode === 'work') t.caffeinate = t.caffeinate === 'work' ? false : 'work';
  else t.caffeinate = mode === true ? true : false;
  commit();
});
ipcMain.handle('quit:whenIdle', (_e, on) => setQuitWhenIdle(on));
ipcMain.handle('caffeinate:off', () => { for (const t of state.tabs) t.caffeinate = false; setKeepDisplay(false); });
function setKeepDisplay(on) {
  state.keepDisplay = !!on;
  const mi = Menu.getApplicationMenu() && Menu.getApplicationMenu().getMenuItemById('keep-display');
  if (mi) mi.checked = state.keepDisplay;
  commit();
}
ipcMain.handle('display:toggle', (_e, on) => setKeepDisplay(on === undefined ? !state.keepDisplay : on));
ipcMain.handle('tab:termTitle', (_e, id, title) => {
  const t = getTab(id);
  if (t && title !== t.termTitle) { t.termTitle = String(title).slice(0, 120); saveState(); }
});
ipcMain.handle('tab:restart', (_e, id, fresh) => {
  const t = getTab(id);
  if (!t) return;
  killPty(id);
  if (fresh) t.sessionId = crypto.randomUUID();
  commit();
});
ipcMain.handle('account:select', (_e, id) => {
  if (!getAccount(id)) return;
  state.activeAccountId = id;
  const tabs = state.tabs.filter(t => t.accountId === id);
  if (tabs.length && !tabs.find(t => t.id === state.activeTabId)) {
    touchTab(getTab(state.activeTabId));
    state.activeTabId = tabs.slice().sort(recentFirst)[0].id;
    touchTab(getTab(state.activeTabId));
    const t = getTab(state.activeTabId); if (t) t.unread = false;
  }
  commit();
});
ipcMain.handle('account:save', (_e, acc) => {
  const cur = acc.id && getAccount(acc.id);
  if (isShell(cur)) {
    if (!acc.name || !acc.name.trim()) return { error: 'Podaj nazwę' };
    Object.assign(cur, { name: acc.name.trim(), color: acc.color || cur.color });
    commit();
    return { ok: true };
  }
  const configDir = (acc.configDir || '').trim();
  if (!acc.name || !configDir) return { error: 'Podaj nazwę i katalog konfiguracji' };
  if (acc.id) {
    const a = getAccount(acc.id);
    if (a) Object.assign(a, { name: acc.name.trim(), configDir, color: acc.color || a.color });
  } else {
    state.accounts.push({ id: crypto.randomUUID(), name: acc.name.trim(), configDir, color: acc.color || ACCOUNT_COLORS[state.accounts.length % ACCOUNT_COLORS.length] });
  }
  const dir = expand(configDir);
  // a folder Claude has never used: the first session has to log in
  const fresh = !fs.existsSync(path.join(dir, '.claude.json')) && !fs.existsSync(path.join(dir, 'projects'));
  fs.mkdirSync(dir, { recursive: true });
  commit();
  return { ok: true, fresh: !acc.id && fresh };
});
ipcMain.handle('account:remove', (_e, id) => {
  if (isShell(getAccount(id))) return { error: 'Terminalu lokalnego nie da się usunąć' };
  if (state.tabs.some(t => t.accountId === id)) return { error: 'Najpierw zamknij taby tego konta' };
  if (state.accounts.filter(a => !isShell(a)).length <= 1) return { error: 'Musi zostać co najmniej jedno konto' };
  state.accounts = state.accounts.filter(a => a.id !== id);
  if (state.activeAccountId === id) state.activeAccountId = state.accounts[0].id;
  commit();
  return { ok: true };
});
ipcMain.handle('dialog:pickDir', async (_e, start) => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: expand(start) || HOME });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('reveal', (_e, p) => shell.openPath(expand(p)));
ipcMain.on('pty:start', (_e, id, cols, rows) => startPty(id, cols, rows));
ipcMain.on('pty:write', (_e, id, data) => { const r = runtime.get(id); if (r && r.write) r.write(data); });
ipcMain.on('pty:resize', (_e, id, cols, rows) => {
  const r = runtime.get(id);
  if (r && r.resize && cols > 0 && rows > 0) r.resize(cols, rows);
});

// ---------------------------------------------------------------------------
// Window & menu
// ---------------------------------------------------------------------------
let win = null;

function createWindow() {
  const b = state.bounds || { width: 1400, height: 900 };
  win = new BrowserWindow({
    ...b,
    minWidth: 700,
    minHeight: 420,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 13 },
    backgroundColor: (state.ui && state.ui.bg) || '#1e1f22',
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false, nodeIntegration: false, webviewTag: true },
  });
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  win.once('ready-to-show', () => win.show());
  const saveBounds = () => { if (!win.isMinimized() && !win.isFullScreen()) { state.bounds = win.getBounds(); saveState(); } };
  win.on('resized', saveBounds);
  win.on('moved', saveBounds);
  win.on('focus', () => {
    let changed = false;
    for (const id of new Set([state.activeTabId, ...visibleTabs])) { const t = getTab(id); if (t && t.unread) { t.unread = false; changed = true; } }
    if (changed) commit();
  });
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file:')) { e.preventDefault(); shell.openExternal(url); } });
  // artifact <webview>: plain sandboxed page, no Node, no preload
  win.webContents.on('will-attach-webview', (_e, prefs) => {
    delete prefs.preload;
    Object.assign(prefs, { nodeIntegration: false, contextIsolation: true, sandbox: true });
  });
  win.webContents.on('did-attach-webview', (_e, wc) => {
    wc.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
    wc.on('will-navigate', (e, url) => {
      // a local artifact may link to sibling files; web links go to the browser
      const cur = wc.getURL();
      let same = false;
      try { same = url.startsWith('file:') ? cur.startsWith('file:') : new URL(url).origin === new URL(cur).origin; } catch (_) {}
      if (!same) { e.preventDefault(); shell.openExternal(url); }
    });
  });
}

function menuAction(action) { send('menu', action); }

// ---------------------------------------------------------------------------
// Menu bar icon: agent statuses, limits and quick actions without opening the window
// ---------------------------------------------------------------------------
let tray = null;
function trayImage() {
  // drawn in code (template image: macOS tints it for light/dark menu bars): a hangar arch with an open door and a light inside
  const S = 36; const buf = Buffer.alloc(S * S * 4); const N = 4; // 4x4 supersampling for smooth edges
  const inside = (x, y) => {
    const arch = (y >= 19 && y <= 31 && x >= 3 && x <= 33) || (y < 19 && Math.hypot(x - 18, y - 19) <= 15);
    const door = x >= 11 && x <= 25 && y >= 16 && y <= 31;
    const light = Math.hypot(x - 18, y - 25) <= 3.2;
    const ground = y >= 32.5 && y <= 34.5 && x >= 0.5 && x <= 35.5;
    return (arch && !door) || light || ground;
  };
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let hit = 0;
    for (let sy = 0; sy < N; sy++) for (let sx = 0; sx < N; sx++) if (inside(x + (sx + 0.5) / N, y + (sy + 0.5) / N)) hit++;
    const i = (y * S + x) * 4; buf[i] = 0; buf[i + 1] = 0; buf[i + 2] = 0; buf[i + 3] = Math.round(255 * hit / (N * N));
  }
  const img = nativeImage.createFromBitmap(buf, { width: S, height: S, scaleFactor: 2 });
  img.setTemplateImage(true);
  return img;
}

const TRAY_ICON = { working: '⏳', waiting: '❗', unread: '🟢', done: '✅', idle: '⚪', starting: '⚪', sleeping: '💤', exited: '⏹' };
const TRAY_TEXT = { working: 'pracuje', waiting: 'czeka na decyzję', unread: 'odpowiedział', done: 'gotowy', idle: 'gotowy', starting: 'uruchamianie', sleeping: 'uśpiony', exited: 'zakończony' };
const hm = ms => new Date(ms).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });

function showTab(id) {
  if (!win) return;
  win.show(); win.focus();
  if (id) activateTab(id);
}

function updateTray() {
  if (!tray) return;
  const kind = t => (t.unread === 'waiting' || statusOf(t.id) === 'waiting' ? 'waiting' : t.unread ? 'unread' : statusOf(t.id));
  const working = state.tabs.filter(t => kind(t) === 'working').length;
  const attention = state.tabs.filter(t => ['waiting', 'unread'].includes(kind(t))).length;
  tray.setTitle([working ? `↻${working}` : '', attention ? `●${attention}` : ''].filter(Boolean).join(' '), { fontType: 'monospacedDigit' });
  tray.setToolTip(`Hangar: ${working} pracuje, ${attention} czeka na Ciebie`);

  const items = [{ label: `Pracuje: ${working}  ·  Czeka na Ciebie: ${attention}`, enabled: false }];
  const lv = limitsView();
  for (const a of state.accounts) {
    const tabs = state.tabs.filter(t => t.accountId === a.id);
    const l = lv[a.id];
    const lim = l ? ['fiveHour', 'sevenDay'].filter(k => l[k]).map(k => {
      const w = l[k];
      return `${k === 'fiveHour' ? '5h' : '7d'} ${Math.round(w.pct)}%${w.resetsAt ? ` (reset ${k === 'fiveHour' ? hm(w.resetsAt) : new Date(w.resetsAt).toLocaleString('pl-PL', { weekday: 'short', hour: '2-digit', minute: '2-digit' })})` : ''}${w.forecast && w.forecast.beforeReset ? ` ⚠ limit ~${hm(w.forecast.eta)}` : ''}`;
    }).join('  ·  ') : '';
    if (!tabs.length && !lim) continue;
    items.push({ type: 'separator' }, { label: a.name, enabled: false });
    if (lim) items.push({ label: lim, enabled: false });
    for (const t of tabs) {
      const k = kind(t);
      items.push({ label: `${TRAY_ICON[k] || '⚪'}  ${t.title}  —  ${k === 'working' && t.bgTasks ? 'pracuje w tle' : TRAY_TEXT[k] || ''}${t.caffeinate ? '  ☕' : ''}`, click: () => showTab(t.id) });
    }
  }
  items.push(
    { type: 'separator' },
    { label: 'Nie usypiaj komputera i nie wygaszaj ekranu', type: 'checkbox', checked: !!state.keepDisplay, click: mi => setKeepDisplay(mi.checked) },
    { type: 'separator' },
    { label: 'Pokaż okno', click: () => showTab(null) },
    { label: 'Nowa sesja…', click: () => { showTab(null); menuAction('new-tab'); } },
    { label: 'Szybkie przełączanie (⌘P)…', click: () => { showTab(null); menuAction('switcher'); } },
    { type: 'separator' },
    { label: 'Zakończ (agenci działają dalej w tle)', click: () => app.quit() },
    { label: 'Zakończ i zatrzymaj wszystkie sesje…', click: () => { showTab(null); quitAndStopAll(); } },
  );
  tray.setContextMenu(Menu.buildFromTemplate(items));
}
let trayTimer = null;
function updateTraySoon() { if (!trayTimer) trayTimer = setTimeout(() => { trayTimer = null; updateTray(); }, 400); }
function createTray() {
  tray = new Tray(trayImage());
  updateTray();
}

function buildMenu() {
  const loginItem = app.getLoginItemSettings().openAtLogin;
  const template = [
    { label: app.name, submenu: [
      { role: 'about' },
      { label: 'Ustawienia…', accelerator: 'CmdOrCtrl+,', click: () => menuAction('settings') },
      { type: 'separator' },
      { label: 'Uruchamiaj przy logowaniu', type: 'checkbox', checked: loginItem, click: mi => app.setLoginItemSettings({ openAtLogin: mi.checked }) },
      { label: 'Nie usypiaj komputera i nie wygaszaj ekranu', id: 'keep-display', type: 'checkbox', checked: !!state.keepDisplay, accelerator: 'CmdOrCtrl+Shift+E', click: mi => setKeepDisplay(mi.checked) },
      { label: 'Pokaż folder danych', click: () => shell.openPath(DATA_DIR) },
      { type: 'separator' },
      { role: 'hide' }, { role: 'hideOthers' }, { type: 'separator' },
      { label: 'Zakończ (agenci działają dalej w tle)', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() },
      { label: 'Zakończ, gdy agenci skończą pracę', click: () => setQuitWhenIdle(true) },
      { label: 'Zakończ i zatrzymaj wszystkie sesje…', accelerator: 'CmdOrCtrl+Alt+Q', click: () => quitAndStopAll() },
    ] },
    { label: 'Taby', submenu: [
      { label: 'Nowy tab…', accelerator: 'CmdOrCtrl+T', click: () => menuAction('new-tab') },
      { label: 'Nowy tab (szybko, ten sam folder)', accelerator: 'CmdOrCtrl+Shift+N', click: () => menuAction('quick-tab') },
      { label: 'Nowy terminal (Ten komputer)', accelerator: 'CmdOrCtrl+Alt+T', click: () => menuAction('new-shell') },
      { label: 'Zamknij tab', accelerator: 'CmdOrCtrl+W', click: () => menuAction('close-tab') },
      { label: 'Przywróć zamknięty tab', accelerator: 'CmdOrCtrl+Shift+T', click: () => menuAction('reopen-tab') },
      { type: 'separator' },
      { label: 'Następny tab', accelerator: 'CmdOrCtrl+Shift+]', click: () => menuAction('next-tab') },
      { label: 'Poprzedni tab', accelerator: 'CmdOrCtrl+Shift+[', click: () => menuAction('prev-tab') },
      { label: 'Następny nieprzeczytany', accelerator: 'CmdOrCtrl+J', click: () => menuAction('next-unread') },
      ...Array.from({ length: 9 }, (_, i) => ({ label: `Tab ${i + 1}`, accelerator: `CmdOrCtrl+${i + 1}`, click: () => menuAction(`tab-${i}`), visible: false })),
      { type: 'separator' },
      { label: 'Zmień nazwę taba', accelerator: 'CmdOrCtrl+Shift+R', click: () => menuAction('rename-tab') },
      { label: 'Uruchom ponownie sesję', click: () => menuAction('restart-tab') },
      { label: 'Nie usypiaj komputera (caffeinate) dla taba', accelerator: 'CmdOrCtrl+Shift+K', click: () => menuAction('caffeinate-tab') },
      { label: 'Nie usypiaj do końca zadania', accelerator: 'CmdOrCtrl+Alt+K', click: () => menuAction('caffeinate-work') },
      { type: 'separator' },
      { label: 'Szybkie przełączanie tabów…', accelerator: 'CmdOrCtrl+P', click: () => menuAction('switcher') },
    ] },
    { label: 'Edycja', submenu: [
      { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
      { label: 'Kopiuj', accelerator: 'CmdOrCtrl+C', click: () => menuAction('copy') },
      { label: 'Wklej', accelerator: 'CmdOrCtrl+V', click: () => menuAction('paste') },
      { label: 'Zaznacz wszystko', accelerator: 'CmdOrCtrl+A', click: () => menuAction('select-all') },
      { label: 'Wyczyść ekran', accelerator: 'CmdOrCtrl+K', click: () => menuAction('clear') },
      { type: 'separator' },
      { label: 'Szukaj w terminalu', accelerator: 'CmdOrCtrl+F', click: () => menuAction('find') },
      { label: 'Następne wystąpienie', accelerator: 'CmdOrCtrl+G', click: () => menuAction('find-next') },
      { label: 'Poprzednie wystąpienie', accelerator: 'CmdOrCtrl+Shift+G', click: () => menuAction('find-prev') },
    ] },
    { label: 'Panele', submenu: [
      { label: 'Podziel w prawo', accelerator: 'CmdOrCtrl+D', click: () => menuAction('split-right') },
      { label: 'Podziel w dół', accelerator: 'CmdOrCtrl+Shift+D', click: () => menuAction('split-down') },
      { label: 'Zamknij panel (tab działa dalej)', accelerator: 'CmdOrCtrl+Alt+W', click: () => menuAction('close-pane') },
      { label: 'Powiększ / przywróć panel', accelerator: 'CmdOrCtrl+Shift+Enter', click: () => menuAction('pane-zoom') },
      { type: 'separator' },
      { label: 'Panel po lewej', accelerator: 'CmdOrCtrl+Alt+Left', click: () => menuAction('pane-left') },
      { label: 'Panel po prawej', accelerator: 'CmdOrCtrl+Alt+Right', click: () => menuAction('pane-right') },
      { label: 'Panel wyżej', accelerator: 'CmdOrCtrl+Alt+Up', click: () => menuAction('pane-up') },
      { label: 'Panel niżej', accelerator: 'CmdOrCtrl+Alt+Down', click: () => menuAction('pane-down') },
      { type: 'separator' },
      { label: 'Układ: jeden panel', accelerator: 'CmdOrCtrl+Alt+1', click: () => menuAction('layout-one') },
      { label: 'Układ: dwa obok siebie', accelerator: 'CmdOrCtrl+Alt+2', click: () => menuAction('layout-cols2') },
      { label: 'Układ: dwa jeden nad drugim', click: () => menuAction('layout-rows2') },
      { label: 'Układ: trzy obok siebie', accelerator: 'CmdOrCtrl+Alt+3', click: () => menuAction('layout-cols3') },
      { label: 'Układ: cztery (2×2)', accelerator: 'CmdOrCtrl+Alt+4', click: () => menuAction('layout-grid4') },
    ] },
    { label: 'Widok', submenu: [
      { label: 'Powiększ czcionkę', accelerator: 'CmdOrCtrl+=', click: () => menuAction('font+') },
      { label: 'Pomniejsz czcionkę', accelerator: 'CmdOrCtrl+-', click: () => menuAction('font-') },
      { label: 'Domyślna czcionka', accelerator: 'CmdOrCtrl+0', click: () => menuAction('font0') },
      { label: 'Pokaż/ukryj panel kont', accelerator: 'CmdOrCtrl+B', click: () => menuAction('toggle-sidebar') },
      { label: 'Pokaż/ukryj panel artefaktów', accelerator: 'CmdOrCtrl+Shift+A', click: () => menuAction('toggle-artifacts') },
      { label: 'Otwórz plik HTML w panelu…', accelerator: 'CmdOrCtrl+O', click: () => menuAction('open-artifact') },
      { label: 'Otwórz artefakt w przeglądarce', accelerator: 'CmdOrCtrl+Shift+O', click: () => menuAction('artifact-browser') },
      { type: 'separator' },
      { role: 'togglefullscreen' },
      { role: 'toggleDevTools' },
    ] },
    { role: 'windowMenu' },
    { role: 'help', label: 'Pomoc', submenu: [
      { label: 'Jak dodać konto Claude…', click: () => menuAction('help-accounts') },
      { label: 'Dodaj konto…', click: () => menuAction('add-account') },
    ] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });

app.whenReady().then(async () => {
  await startHookServer();
  writeHookScript();
  writeStatusLineScript();
  writeHookSettings();
  buildMenu();
  await attachRunningHolders();
  reconcileCaffeinate();
  processSpool();
  writeEndpoint(); // from now on hooks report live instead of queueing
  processSpool();  // anything queued in the meantime
  syncCaffeinate();
  saveState();
  createWindow();
  createTray();
  app.on('activate', () => { if (win) win.show(); });
});

// Closing the window hides it (sessions keep running); Cmd+Q really quits.
let quitting = false;
app.on('before-quit', () => {
  quitting = true;
  if (win && !win.isDestroyed()) { state.bounds = win.getBounds(); }
  saveState();
  for (const id of [...runtime.keys()]) {
    const r = runtime.get(id);
    if (stopAllOnQuit) killPty(id);
    else if (r && r.detach) r.detach(); // holders keep the agents running
  }
  if (stopAllOnQuit) saveState();
  try { fs.unlinkSync(ENDPOINT_FILE); } catch (_) {} // hooks now queue events in spool/ until the next start
});
app.on('browser-window-created', (_e, w) => {
  w.on('close', e => { if (!quitting && process.platform === 'darwin') { e.preventDefault(); w.hide(); } });
});
app.on('window-all-closed', () => app.quit());
process.on('SIGTERM', () => { saveState(); app.quit(); });
