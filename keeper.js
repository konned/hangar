'use strict';
// Solaris caffeinate keeper: holds macOS sleep assertions (via /usr/bin/caffeinate) independently of the app,
// so "don't sleep" keeps working while agents run in the background with the window closed.
// Started detached by main.js with ELECTRON_RUN_AS_NODE=1; exits by itself when nothing needs it.
//
// Inputs (all in DATA_DIR):
//   caffeinate/<id>.json  {mode: 'always' | 'work', display?: bool}  (written by the app, 'work' ones removed by hook.sh on Stop)
//   status/<tabId>        "<working|done|waiting|idle> <unix time>"   (written by hook.sh)
// Output:
//   caffeinate-state.json {active, display, pid, at}
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const DATA_DIR = process.argv[2];
const CAF_DIR = path.join(DATA_DIR, 'caffeinate');
const STATUS_DIR = path.join(DATA_DIR, 'status');
const STATE_FILE = path.join(DATA_DIR, 'caffeinate-state.json');
const PID_FILE = path.join(DATA_DIR, 'keeper.pid');

// single instance
try {
  const other = Number(fs.readFileSync(PID_FILE, 'utf8'));
  if (other && other !== process.pid) { process.kill(other, 0); process.exit(0); }
} catch (_) { /* no live keeper */ }
fs.writeFileSync(PID_FILE, String(process.pid));

let child = null;
let childFlags = '';
let idleSince = null;

const statusOf = id => { try { return fs.readFileSync(path.join(STATUS_DIR, id), 'utf8').split(' ')[0]; } catch (_) { return null; } };

function writeState() {
  const st = { active: !!child, display: !!child && childFlags.includes('d'), pid: child ? child.pid : null, at: Date.now() };
  try { fs.writeFileSync(`${STATE_FILE}.tmp`, JSON.stringify(st)); fs.renameSync(`${STATE_FILE}.tmp`, STATE_FILE); } catch (_) {}
}

function stopChild() {
  if (child) { try { child.kill(); } catch (_) {} child = null; childFlags = ''; }
}

function tick() {
  let entries = [];
  try { entries = fs.readdirSync(CAF_DIR).filter(f => f.endsWith('.json')); } catch (_) {}
  let want = false; let display = false;
  for (const f of entries) {
    let e; try { e = JSON.parse(fs.readFileSync(path.join(CAF_DIR, f), 'utf8')); } catch (_) { continue; }
    const id = f.slice(0, -5);
    const on = e.mode === 'always' || (e.mode === 'work' && statusOf(id) === 'working');
    if (on) { want = true; if (e.display) display = true; }
  }
  const flags = want ? (display ? '-di' : '-i') : '';
  if (flags !== childFlags) {
    stopChild();
    if (flags) {
      child = spawn('/usr/bin/caffeinate', [flags], { stdio: 'ignore' });
      childFlags = flags;
      const me = child;
      me.on('exit', () => { if (child === me) { child = null; childFlags = ''; } });
    }
  }
  writeState();
  // nothing configured for a while → done
  if (!entries.length) {
    idleSince = idleSince || Date.now();
    if (Date.now() - idleSince > 5000) shutdown();
  } else idleSince = null;
}

function shutdown() {
  stopChild();
  writeState();
  try { if (Number(fs.readFileSync(PID_FILE, 'utf8')) === process.pid) fs.unlinkSync(PID_FILE); } catch (_) {}
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('SIGHUP', () => {});
tick();
setInterval(tick, 1000);
