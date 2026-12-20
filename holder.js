'use strict';
// Solaris session holder: owns one Claude PTY and outlives the app window.
// Started detached by main.js with ELECTRON_RUN_AS_NODE=1; the app attaches over a unix socket.
//
// Frames (both ways): 1 byte type + 4 byte big-endian length + payload.
//   app → holder:  'i' input   'r' resize {cols,rows}   'k' kill
//   holder → app:  'h' history replay   'o' output   'x' exit {code}   'p' info {pid}
const fs = require('fs');
const net = require('net');
const path = require('path');

const specFile = process.argv[2];
const spec = JSON.parse(fs.readFileSync(specFile, 'utf8'));
try { fs.unlinkSync(specFile); } catch (_) {}

const pty = require(spec.ptyModule);
const HISTORY_MAX = 600000;
const HISTORY_KEEP = 450000;
const LINGER_AFTER_EXIT_MS = 3 * 24 * 3600 * 1000;

let history = '';
let client = null;
let exitCode = null;
let killRequested = false;

const frame = (type, payload) => {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload == null ? '' : String(payload), 'utf8');
  const head = Buffer.alloc(5);
  head.write(type, 0, 1, 'latin1');
  head.writeUInt32BE(body.length, 1);
  return Buffer.concat([head, body]);
};
const toClient = (type, payload) => { if (client && !client.destroyed) client.write(frame(type, payload)); };

const p = pty.spawn(spec.file, spec.args, { name: 'xterm-256color', cols: spec.cols, rows: spec.rows, cwd: spec.cwd, env: spec.env });

p.onData(d => {
  history += d;
  if (history.length > HISTORY_MAX) history = history.slice(-HISTORY_KEEP);
  toClient('o', d);
});

p.onExit(({ exitCode: code }) => {
  exitCode = code;
  if (killRequested) { if (client && !client.destroyed) client.end(frame('x', JSON.stringify({ code }))); setTimeout(shutdown, 200); return; }
  if (client && !client.destroyed) {
    client.end(frame('x', JSON.stringify({ code })));
    setTimeout(shutdown, 300);
  } else {
    // nobody attached: wait so the app can still learn the session ended
    setTimeout(shutdown, LINGER_AFTER_EXIT_MS).unref();
  }
});

function shutdown() {
  try { server.close(); } catch (_) {}
  try { fs.unlinkSync(spec.socket); } catch (_) {}
  process.exit(0);
}

function handle(type, body) {
  if (type === 'i') { if (exitCode === null) p.write(body.toString('utf8')); }
  else if (type === 'r') {
    try { const { cols, rows } = JSON.parse(body.toString('utf8')); if (cols > 0 && rows > 0 && exitCode === null) p.resize(cols, rows); } catch (_) {}
  } else if (type === 'k') {
    killRequested = true;
    if (exitCode === null) { try { p.kill(); } catch (_) {} setTimeout(() => { try { process.kill(p.pid, 'SIGKILL'); } catch (_) {} }, 3000).unref(); }
    else shutdown();
  }
}

const server = net.createServer(sock => {
  if (client && !client.destroyed) client.destroy(); // one viewer at a time: newest wins
  client = sock;
  sock.write(frame('p', JSON.stringify({ pid: p.pid })));
  sock.write(frame('h', history));
  if (exitCode !== null) { sock.end(frame('x', JSON.stringify({ code: exitCode }))); setTimeout(shutdown, 300); return; }

  let buf = Buffer.alloc(0);
  sock.on('data', chunk => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    while (buf.length >= 5) {
      const len = buf.readUInt32BE(1);
      if (buf.length < 5 + len) break;
      handle(buf.toString('latin1', 0, 1), buf.subarray(5, 5 + len));
      buf = buf.subarray(5 + len);
    }
  });
  sock.on('error', () => {});
  sock.on('close', () => { if (client === sock) client = null; });
});

try { fs.unlinkSync(spec.socket); } catch (_) {}
fs.mkdirSync(path.dirname(spec.socket), { recursive: true, mode: 0o700 });
server.listen(spec.socket, () => { try { fs.chmodSync(spec.socket, 0o600); } catch (_) {} });
process.on('SIGHUP', () => {}); // survive the app quitting
process.on('uncaughtException', e => { try { fs.appendFileSync(`${spec.socket}.log`, `${new Date().toISOString()} ${e.stack}\n`); } catch (_) {} });
