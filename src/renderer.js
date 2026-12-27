'use strict';
/* global Terminal, FitAddon, WebLinksAddon, deck */

const $ = s => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

const DEFAULT_FONT = 13;
let fontSize = Number(localStorage.getItem('fontSize')) || DEFAULT_FONT;

// ---------------------------------------------------------------------------
// Settings: theme and terminal look (stored in localStorage)
// ---------------------------------------------------------------------------
const DEFAULT_SETTINGS = {
  theme: 'hangar-dark', auto: false, lightTheme: 'hangar-light', darkTheme: 'hangar-dark',
  font: 'default', lineHeight: 1.15, letterSpacing: 0, cursorStyle: 'block', cursorBlink: true,
  scrollback: 20000, contrast: false, boldBright: false, copyOnSelect: false, editor: 'auto', dock: true,
};
let SETTINGS = { ...DEFAULT_SETTINGS, ...(JSON.parse(localStorage.getItem('settings') || '{}')) };
const BUNDLED_FONTS = ['JetBrains Mono']; // shipped in src/fonts
const FONTS = ['SF Mono', 'Monaco', 'Fira Code', 'Cascadia Code', 'Source Code Pro', 'IBM Plex Mono',
  'Hack', 'Iosevka', 'Roboto Mono', 'Ubuntu Mono', 'Inconsolata', 'Victor Mono', 'Courier New'];
const DEFAULT_FAMILY = 'Menlo, monospace';
const darkMedia = window.matchMedia('(prefers-color-scheme: dark)');

function themeId() {
  const id = SETTINGS.auto ? (darkMedia.matches ? SETTINGS.darkTheme : SETTINGS.lightTheme) : SETTINGS.theme;
  return THEMES[id] ? id : 'hangar-dark';
}
function currentTheme() { return THEMES[themeId()]; }
function fontFamily() { return SETTINGS.font === 'default' ? DEFAULT_FAMILY : `"${SETTINGS.font}", Menlo, monospace`; }
function termOptions() {
  return {
    theme: currentTheme().term, fontFamily: fontFamily(), fontSize,
    lineHeight: Number(SETTINGS.lineHeight), letterSpacing: Number(SETTINGS.letterSpacing),
    cursorStyle: SETTINGS.cursorStyle, cursorBlink: !!SETTINGS.cursorBlink, scrollback: Number(SETTINGS.scrollback),
    minimumContrastRatio: SETTINGS.contrast ? 4.5 : 1, drawBoldTextInBrightColors: !!SETTINGS.boldBright,
    scrollOnUserInput: !SETTINGS.dock, // with the pinned prompt you can type while reading the history
  };
}
function applyUiTheme() {
  const th = currentTheme(); const u = th.ui; const r = document.documentElement.style;
  const set = (k, v) => r.setProperty(k, v);
  set('--bg', u.bg); set('--panel', u.panel); set('--panel-2', u.panel2); set('--border', u.border); set('--hover', u.border);
  set('--text', u.text); set('--muted', u.muted); set('--accent', u.accent); set('--accent-text', u.accentText || '#fff');
  set('--red', th.term.red); set('--green', th.term.green); set('--orange', th.dark ? '#e5a34b' : th.term.yellow);
  document.body.classList.toggle('light', !th.dark);
  deck.setAppearance({ source: SETTINGS.auto ? 'system' : (th.dark ? 'dark' : 'light'), bg: u.bg });
}
async function applySettings() {
  applyUiTheme();
  // a bundled web font must be loaded before xterm measures the cell size
  if (SETTINGS.font !== 'default') {
    try { await Promise.all(['400', '700'].map(w => document.fonts.load(`${w} ${fontSize}px "${SETTINGS.font}"`))); } catch (_) {}
  }
  const o = termOptions();
  for (const t of terms.values()) { Object.assign(t.term.options, o); safeFit(t); updateDock(t); }
}
function saveSettings() { localStorage.setItem('settings', JSON.stringify(SETTINGS)); applySettings(); }
darkMedia.addEventListener('change', () => { if (SETTINGS.auto) applySettings(); });

// ---------------------------------------------------------------------------
// File paths in terminal output: src/app.ts:42, ./x/y.js, ~/notes.md, /abs/dir → click opens them
// ---------------------------------------------------------------------------
const PATH_RE = /(?:~|\.{1,2})?\/?[\w.@+-]+(?:\/[\w.@+-]+)*(?::\d+(?::\d+)?)?/g;
const pathCache = new Map(); // `${tabId}\n${path}` -> { at, hit }
function lineCells(term, y) {
  // text of a buffer line plus, for every character, the column of its cell (wide characters take two)
  const line = term.buffer.active.getLine(y - 1); if (!line) return null;
  let text = ''; const cols = [];
  for (let x = 0; x < line.length; x++) {
    const c = line.getCell(x); if (!c || c.getWidth() === 0) continue;
    const ch = c.getChars() || ' ';
    for (let i = 0; i < ch.length; i++) { text += ch[i]; cols.push(x); }
  }
  return { text, cols };
}
function filePathLinks(term, tabId) {
  return {
    provideLinks(y, callback) {
      const lc = lineCells(term, y); if (!lc) return callback(undefined);
      const found = [];
      for (const m of lc.text.matchAll(PATH_RE)) {
        let tok = m[0]; const start = m.index;
        if (lc.text.slice(Math.max(0, start - 3), start).endsWith('://') || lc.text[start - 1] === '@') continue; // URLs, emails
        tok = tok.replace(/[.,:;]+$/, '');
        const pm = /^(.*?)(?::(\d+)(?::(\d+))?)?$/.exec(tok); const p = pm[1];
        if (p.length < 2 || !(p.includes('/') || /\.[A-Za-z][\w]{0,7}$/.test(p))) continue; // needs a folder or an extension
        if (/^\d+(\.\d+)*$/.test(p)) continue; // version numbers
        found.push({ start, len: tok.length, p, line: pm[2], col: pm[3] });
      }
      if (!found.length) return callback(undefined);
      const now = Date.now(); const ask = [];
      for (const f of found) { const c = pathCache.get(`${tabId}\n${f.p}`); if (!c || now - c.at > 10000) ask.push(f.p); }
      const done = () => {
        const links = [];
        for (const f of found) {
          const hit = (pathCache.get(`${tabId}\n${f.p}`) || {}).hit; if (!hit) continue;
          const x1 = lc.cols[f.start] + 1; const x2 = lc.cols[f.start + f.len - 1] + 1;
          links.push({
            range: { start: { x: x1, y }, end: { x: x2, y } },
            text: f.p, decorations: { underline: true, pointerCursor: true },
            activate: ev => {
              if (term.hasSelection()) return;
              // .html / .md → the artifact panel (⌘-click: browser, ⇧-click: editor, ⌥-click: Finder)
              if (!hit.dir && /\.(html?|md|markdown)$/i.test(hit.abs) && ev && ev.metaKey) { deck.openArtifactExternal(hit.abs); return; }
              if (!hit.dir && /\.(html?|md|markdown)$/i.test(hit.abs) && !(ev && (ev.altKey || ev.shiftKey))) { openArtifact(hit.abs, tabId); return; }
              deck.openPath({ abs: hit.abs, dir: hit.dir, line: f.line, col: f.col, editor: ev && ev.altKey ? 'finder' : SETTINGS.editor })
                .then(r => { if (r && r.error) flash('#sb-status', r.error); });
            },
          });
        }
        callback(links.length ? links : undefined);
      };
      if (!ask.length) return done();
      deck.resolvePaths(tabId, [...new Set(ask)]).then(res => {
        for (const p of ask) pathCache.set(`${tabId}\n${p}`, { at: Date.now(), hit: res[p] || null });
        if (pathCache.size > 3000) pathCache.clear();
        done();
      }).catch(() => callback(undefined));
    },
  };
}

function fontInstalled(name) {
  const c = fontInstalled.ctx || (fontInstalled.ctx = document.createElement('canvas').getContext('2d'));
  const sample = 'mmmmmmmmmlli10OO@#';
  return ['monospace', 'sans-serif', 'serif'].some(fb => {
    c.font = `40px ${fb}`; const base = c.measureText(sample).width;
    c.font = `40px "${name}", ${fb}`; return c.measureText(sample).width !== base;
  });
}

let S = null;                 // last state from main
const terms = new Map();      // tabId -> { term, fit, host, started, exited }
let closedCollapsed = localStorage.getItem('closedCollapsed') === '1';

// ---------------------------------------------------------------------------
// Terminals
// ---------------------------------------------------------------------------
function ensureTerm(tab) {
  let t = terms.get(tab.id);
  if (t) return t;
  const host = el('div', 'term');
  host.dataset.id = tab.id;
  $('#term-park').appendChild(host);
  const term = new Terminal({
    ...termOptions(), allowProposedApi: true, macOptionIsMeta: false, macOptionClickForcesSelection: true,
    // OSC 8 hyperlinks (Claude Code prints its links this way); xterm's default asks with confirm() and fails in Electron
    linkHandler: { allowNonHttpProtocols: true, activate: (ev, uri) => { if (!term.hasSelection()) openLink(uri, tab.id, ev); } },
  });
  term.registerLinkProvider(filePathLinks(term, tab.id));
  term.onSelectionChange(() => {
    if (SETTINGS.copyOnSelect && term.hasSelection()) deck.copy(term.getSelection());
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon.WebLinksAddon((ev, uri) => { if (!term.hasSelection()) openLink(uri, tab.id, ev); }));
  const search = new SearchAddon.SearchAddon();
  term.loadAddon(search);
  term.open(host);
  search.onDidChangeResults(({ resultIndex, resultCount }) => {
    if (findTab !== tab.id) return;
    $('#find-count').textContent = resultCount ? `${resultIndex + 1}/${resultCount}` : ($('#find-input').value ? 'brak' : '');
  });

  term.attachCustomKeyEventHandler(ev => {
    if (ev.type !== 'keydown') return true;
    // Shift+Enter → newline inside Claude's prompt (same as Option+Enter)
    if (ev.key === 'Enter' && ev.shiftKey && !ev.metaKey && !ev.ctrlKey) { deck.ptyWrite(tab.id, '\x1b\r'); return false; }
    if (ev.metaKey && ev.altKey) return false; // ⌘⌥ arrows / digits: pane navigation and layouts (app menu)
    if (ev.metaKey) {
      if (ev.key === 'ArrowLeft') { deck.ptyWrite(tab.id, '\x01'); return false; }   // line start
      if (ev.key === 'ArrowRight') { deck.ptyWrite(tab.id, '\x05'); return false; }  // line end
      if (ev.key === 'Backspace') { deck.ptyWrite(tab.id, '\x15'); return false; }   // kill line
      return false; // let the app menu handle Cmd shortcuts
    }
    if (ev.altKey && ev.key === 'ArrowLeft') { deck.ptyWrite(tab.id, '\x1bb'); return false; }
    if (ev.altKey && ev.key === 'ArrowRight') { deck.ptyWrite(tab.id, '\x1bf'); return false; }
    return true;
  });
  term.onData(d => {
    const rec = terms.get(tab.id);
    if (rec && rec.exited) {
      if (d === '\r') restart(tab.id, false);
      return;
    }
    deck.ptyWrite(tab.id, d);
  });
  term.onResize(({ cols, rows }) => deck.ptyResize(tab.id, cols, rows));
  term.onTitleChange(title => { deck.setTermTitle(tab.id, title); if (S && S.activeTabId === tab.id) $('#sb-title').textContent = title; });

  // drag & drop files → paste their paths (images work in Claude Code too)
  host.addEventListener('dragover', e => { if (dragId) return; e.preventDefault(); host.classList.add('drop'); });
  host.addEventListener('dragleave', () => host.classList.remove('drop'));
  host.addEventListener('drop', e => {
    if (dragId) return; // a tab dragged onto a pane: handled by the pane
    e.preventDefault(); host.classList.remove('drop');
    const paths = [...e.dataTransfer.files].map(f => deck.pathForFile(f)).filter(Boolean);
    if (paths.length) deck.ptyWrite(tab.id, paths.map(p => (/\s/.test(p) ? `"${p}"` : p)).join(' ') + ' ');
    term.focus();
  });

  t = { term, fit, host, search, started: false, exited: false, tabId: tab.id };
  terms.set(tab.id, t);
  setupDock(t);
  return t;
}

// ---------------------------------------------------------------------------
// Pinned prompt: scrolled up in the history, the bottom of the live screen (Claude's input box,
// or the shell's prompt line) stays visible in a strip at the bottom, and typing keeps working.
// ---------------------------------------------------------------------------
const BORDER_RE = /^\s*[╭╰]?─{8,}/;
function dockRange(t) {
  const b = t.term.buffer.active; const rows = t.term.rows;
  const top = b.baseY; let end = top + rows - 1;
  const text = y => { const l = b.getLine(y); return l ? l.translateToString(true) : ''; };
  while (end > top && !text(end).trim()) end--;
  const max = Math.max(3, Math.floor(rows * 0.45));
  if (shellTab(S.tabs.find(x => x.id === t.tabId))) {
    const cy = top + b.cursorY; return [Math.max(top, cy - 1), Math.max(cy, end)];
  }
  // Claude Code: from the input box's top border (the 2nd border line from the bottom) down
  const borders = [];
  for (let y = end; y >= Math.max(top, end - 40) && borders.length < 2; y--) if (BORDER_RE.test(text(y))) borders.push(y);
  let start = borders.length === 2 ? borders[1] : borders.length ? borders[0] : end - 3;
  if (end - start + 1 > max) start = end - max + 1;
  return [Math.max(top, start), end];
}

function cellColor(cell, fg, pal) {
  if (fg ? cell.isFgDefault() : cell.isBgDefault()) return null;
  const v = fg ? cell.getFgColor() : cell.getBgColor();
  if (fg ? cell.isFgRGB() : cell.isBgRGB()) return '#' + v.toString(16).padStart(6, '0');
  if (v < 16) return pal[v];
  if (v < 232) { const c = v - 16; const k = n => (n ? n * 40 + 55 : 0); return `rgb(${k(Math.floor(c / 36))},${k(Math.floor(c / 6) % 6)},${k(c % 6)})`; }
  const g = (v - 232) * 10 + 8; return `rgb(${g},${g},${g})`;
}
const PAL_KEYS = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
function palette() {
  const th = currentTheme().term;
  return [...PAL_KEYS.map(k => th[k]), ...PAL_KEYS.map(k => th['bright' + k[0].toUpperCase() + k.slice(1)])];
}

function renderDockLine(line, cursorX) {
  const th = currentTheme().term; const pal = palette();
  const div = el('div', 'dock-line');
  let span = null; let key = '';
  const cell = line.getCell(0);
  for (let x = 0; x < line.length; x++) {
    line.getCell(x, cell);
    if (!cell.getWidth()) continue;
    let fg = cellColor(cell, true, pal); let bg = cellColor(cell, false, pal);
    if (cell.isInverse() || x === cursorX) { [fg, bg] = [bg || th.background, fg || th.foreground]; }
    if (cell.isBold() && fg && SETTINGS.boldBright) { const i = pal.indexOf(fg); if (i >= 0 && i < 8) fg = pal[i + 8]; }
    const k = [fg, bg, cell.isBold(), cell.isItalic(), cell.isDim(), cell.isUnderline()].join('|');
    if (k !== key || !span) {
      span = el('span'); key = k;
      if (fg) span.style.color = fg;
      if (bg) span.style.background = bg;
      if (cell.isBold()) span.style.fontWeight = 'bold';
      if (cell.isItalic()) span.style.fontStyle = 'italic';
      if (cell.isDim()) span.style.opacity = '.55';
      if (cell.isUnderline()) span.style.textDecoration = 'underline';
      div.append(span);
    }
    span.textContent += cell.getChars() || ' ';
  }
  return div;
}

function updateDock(t) {
  const { term, host } = t;
  const b = term.buffer.active;
  const on = SETTINGS.dock && !t.exited && b.type === 'normal' && b.viewportY < b.baseY;
  if (!on) { if (t.dock) { t.dock.remove(); t.dock = null; } return; }
  if (!t.dock) {
    t.dock = el('div', 'term-dock');
    t.dock.title = 'Kliknij, aby przewinąć na dół';
    t.dock.addEventListener('mousedown', e => { e.preventDefault(); term.scrollToBottom(); term.focus(); });
    host.appendChild(t.dock);
  }
  const screen = host.querySelector('.xterm-screen');
  const cellH = screen && term.rows ? screen.offsetHeight / term.rows : 17;
  Object.assign(t.dock.style, {
    fontFamily: term.options.fontFamily, fontSize: `${term.options.fontSize}px`, lineHeight: `${cellH}px`,
    letterSpacing: `${term.options.letterSpacing || 0}px`, width: screen ? `${screen.offsetWidth}px` : '',
  });
  const [y0, y1] = dockRange(t);
  const cursorRow = shellTab(S.tabs.find(x => x.id === t.tabId)) ? b.baseY + b.cursorY : -1;
  const hint = el('div', 'dock-hint', `↓ ${b.baseY - b.viewportY} linii niżej — kliknij, aby wrócić na dół`);
  const lines = [hint];
  for (let y = y0; y <= y1; y++) { const l = b.getLine(y); if (l) lines.push(renderDockLine(l, y === cursorRow ? b.cursorX : -1)); }
  t.dock.replaceChildren(...lines);
}

function setupDock(t) {
  let timer = null;
  const schedule = () => { if (!timer) timer = setTimeout(() => { timer = null; updateDock(t); }, 30); };
  t.term.onScroll(schedule);
  t.term.onWriteParsed(() => { if (t.dock || t.term.buffer.active.viewportY < t.term.buffer.active.baseY) schedule(); });
  t.term.onResize(schedule);
  t.host.addEventListener('wheel', schedule, { passive: true });
}

// A link in the terminal: web addresses → browser; file:// → like a clicked path
// (.html/.md → artifact panel, ⌘: browser; other files → editor, ⌥: Finder)
function openLink(uri, tabId, ev) {
  if (/^(https?|mailto):/i.test(uri)) { deck.openUrl(uri); return; }
  if (!/^file:/i.test(uri)) return;
  let abs;
  try { const u = new URL(uri); abs = decodeURIComponent(u.pathname); } catch (_) { return; }
  const m = abs.match(/^(.*?):(\d+)(?::(\d+))?$/);
  const file = m ? m[1] : abs;
  if (/\.(html?|md|markdown)$/i.test(file) && !(ev && (ev.altKey || ev.shiftKey))) {
    if (ev && ev.metaKey) deck.openArtifactExternal(file); else openArtifact(file, tabId);
    return;
  }
  deck.openPath({ abs: file, dir: file.endsWith('/'), line: m ? Number(m[2]) : undefined, col: m && m[3] ? Number(m[3]) : undefined, editor: ev && ev.altKey ? 'finder' : SETTINGS.editor })
    .then(r => { if (r && r.error) flash('#sb-status', r.error); });
}

function startIfNeeded(tabId) {
  const t = terms.get(tabId);
  if (!t || t.started || t.exited) return; // exited: wait for Enter / the banner buttons
  t.started = true;
  t.exited = false;
  safeFit(t);
  deck.ptyStart(tabId, t.term.cols, t.term.rows);
}

function safeFit(t) {
  try { if (t.host.offsetWidth > 0) t.fit.fit(); } catch (_) {}
}

async function restart(tabId, fresh) {
  const t = terms.get(tabId);
  if (!t) return;
  const banner = t.host.querySelector('.exit-banner');
  if (banner) banner.remove();
  t.host.classList.remove('has-exit');
  await deck.restartTab(tabId, fresh);
  t.term.reset();
  t.started = false;
  t.exited = false;
  startIfNeeded(tabId);
  t.term.focus();
}

deck.onData((id, data) => { const t = terms.get(id); if (t) t.term.write(data); });
deck.onExit((id, code) => {
  const t = terms.get(id);
  if (!t) return;
  t.exited = true;
  t.started = false;
  const tab = S.tabs.find(x => x.id === id);
  if (shellTab(tab)) {
    t.term.write(`\r\n\x1b[2m[Terminal zakończony (kod ${code})] — Enter, aby otworzyć nowy\x1b[0m\r\n`);
    const old = t.host.querySelector('.exit-banner'); if (old) old.remove();
    const b = el('div', 'exit-banner');
    b.append(el('span', null, 'Terminal zakończony.'));
    const again = el('button', 'btn primary', 'Otwórz ponownie'); again.onclick = () => restart(id, true);
    const close = el('button', 'btn', 'Zamknij tab'); close.onclick = () => deck.closeTab(id);
    b.append(again, close);
    showExitBanner(t, b);
    return;
  }
  const missing = code === 127; // the shell could not find `claude`
  t.term.write(missing
    ? '\r\n\x1b[2m[Brak Claude Code] — po instalacji naciśnij Enter, aby spróbować ponownie\x1b[0m\r\n'
    : `\r\n\x1b[2m[Claude zakończył działanie (kod ${code})] — Enter, aby wznowić tę samą sesję\x1b[0m\r\n`);
  const old = t.host.querySelector('.exit-banner'); if (old) old.remove();
  const b = el('div', 'exit-banner');
  if (missing) {
    b.append(el('span', null, 'Nie znaleziono Claude Code.'));
    const again = el('button', 'btn primary', 'Spróbuj ponownie'); again.onclick = () => restart(id, false);
    const how = el('button', 'btn', 'Jak zainstalować'); how.onclick = () => openModal('modal-help');
    b.append(again, how);
  } else {
    b.append(el('span', null, 'Sesja zakończona.'));
    const again = el('button', 'btn primary', 'Wznów kontekst'); again.onclick = () => restart(id, false);
    const fresh = el('button', 'btn', 'Nowa rozmowa'); fresh.onclick = () => restart(id, true);
    b.append(again, fresh);
  }
  showExitBanner(t, b);
});

function showExitBanner(t, b) {
  t.host.appendChild(b);
  // make room for the bar below the text instead of covering the last lines
  t.host.style.setProperty('--exit-h', `${b.offsetHeight + 14}px`);
  t.host.classList.add('has-exit');
  safeFit(t); t.term.scrollToBottom();
  new ResizeObserver(() => {
    if (!b.isConnected) return;
    const h = `${b.offsetHeight + 14}px`;
    if (t.host.style.getPropertyValue('--exit-h') !== h) { t.host.style.setProperty('--exit-h', h); safeFit(t); t.term.scrollToBottom(); }
  }).observe(b);
}

// ---------------------------------------------------------------------------
// Panes (split view, like tmux): several terminals on screen at once
// ---------------------------------------------------------------------------
const PRESETS = {
  one: { cols: 1, rows: 1, label: 'Jeden panel' },
  cols2: { cols: 2, rows: 1, label: 'Dwa obok siebie' },
  rows2: { cols: 1, rows: 2, label: 'Dwa jeden nad drugim' },
  cols3: { cols: 3, rows: 1, label: 'Trzy obok siebie' },
  grid4: { cols: 2, rows: 2, label: 'Cztery (2×2)' },
};
let L = (() => {
  try {
    const l = JSON.parse(localStorage.getItem('layout'));
    if (l && PRESETS[l.preset]) return l;
  } catch (_) {}
  return null;
})() || { preset: 'one', panes: [null], focus: 0, colFr: [1], rowFr: [1], zoom: false };
const saveLayout = () => localStorage.setItem('layout', JSON.stringify(L));
const paneCount = () => PRESETS[L.preset].cols * PRESETS[L.preset].rows;
let sentVisible = '';

function setPreset(preset) {
  const p = PRESETS[preset];
  const n = p.cols * p.rows;
  let panes = L.panes.slice();
  if (panes.length > n) {
    // keep the focused pane's tab
    const keep = panes[L.focus];
    panes = panes.filter((_, i) => i !== L.focus).slice(0, n - 1);
    panes.splice(Math.min(L.focus, n - 1), 0, keep);
  }
  // fill new panes with recently used tabs that aren't on screen yet
  const shown = new Set(panes.filter(Boolean));
  const candidates = S.tabs.slice().sort((x, y) => (x.accountId === S.activeAccountId ? 0 : 1) - (y.accountId === S.activeAccountId ? 0 : 1) || (y.lastFocused || 0) - (x.lastFocused || 0) || (y.lastOpened || 0) - (x.lastOpened || 0)).filter(t => !shown.has(t.id));
  while (panes.length < n) { const c = candidates.shift(); panes.push(c ? c.id : null); }
  L = { preset, panes, focus: Math.min(L.focus, n - 1), colFr: Array(p.cols).fill(1), rowFr: Array(p.rows).fill(1), zoom: false };
  saveLayout();
  layoutPanes();
}

function splitRight() { setPreset({ one: 'cols2', cols2: 'cols3', rows2: 'grid4', cols3: 'cols3', grid4: 'grid4' }[L.preset]); }
function splitDown() { setPreset({ one: 'rows2', cols2: 'grid4', rows2: 'rows2', cols3: 'grid4', grid4: 'grid4' }[L.preset]); }
function closePane() {
  if (paneCount() === 1) return;
  const next = { cols2: 'one', rows2: 'one', cols3: 'cols2', grid4: 'cols3' }[L.preset];
  L.panes.splice(L.focus, 1);
  L.focus = Math.max(0, L.focus - 1);
  const p = PRESETS[next];
  L.panes = L.panes.slice(0, p.cols * p.rows);
  L.preset = next; L.colFr = Array(p.cols).fill(1); L.rowFr = Array(p.rows).fill(1); L.zoom = false;
  saveLayout();
  focusPane(L.focus);
}
function focusPane(i) {
  L.focus = i; saveLayout();
  const id = L.panes[i];
  if (id && id !== S.activeTabId) deck.activateTab(id); else layoutPanes();
}
function movePaneFocus(dx, dy) {
  const { cols, rows } = PRESETS[L.preset];
  const c = L.focus % cols; const r = Math.floor(L.focus / cols);
  const nc = Math.max(0, Math.min(cols - 1, c + dx)); const nr = Math.max(0, Math.min(rows - 1, r + dy));
  focusPane(nr * cols + nc);
}
function toggleZoom() { if (paneCount() > 1) { L.zoom = !L.zoom; saveLayout(); layoutPanes(); } }
function assignToPane(i, tabId) {
  const j = L.panes.indexOf(tabId);
  if (j >= 0 && j !== i) L.panes[j] = L.panes[i]; // swap, so a tab is never shown twice
  L.panes[i] = tabId;
  focusPane(i);
}

function layoutPanes() {
  if (findTab && findTab !== S.activeTabId) closeFind();
  const { cols, rows } = PRESETS[L.preset];
  const n = cols * rows;
  // drop tabs that no longer exist
  L.panes = L.panes.slice(0, n).map(id => (id && S.tabs.find(t => t.id === id) ? id : null));
  while (L.panes.length < n) L.panes.push(null);
  L.focus = Math.min(L.focus, n - 1);
  // the main process' active tab always lives in the focused pane
  const active = S.tabs.find(t => t.id === S.activeTabId && t.accountId === S.activeAccountId);
  if (active) {
    const at = L.panes.indexOf(active.id);
    if (at >= 0) L.focus = at; else L.panes[L.focus] = active.id;
  }
  saveLayout();

  const grid = $('#panes');
  const zoomed = L.zoom && n > 1;
  grid.style.gridTemplateColumns = zoomed ? '1fr' : L.colFr.map(f => `minmax(0, ${f}fr)`).join(' ');
  grid.style.gridTemplateRows = zoomed ? '1fr' : L.rowFr.map(f => `minmax(0, ${f}fr)`).join(' ');
  grid.classList.toggle('multi', n > 1);
  const paneEls = () => [...grid.querySelectorAll(':scope > .pane')];
  while (paneEls().length < n) grid.append(makePane());
  while (paneEls().length > n) paneEls().pop().remove();

  const visible = [];
  paneEls().forEach((pane, i) => {
    const id = L.panes[i];
    const tab = id && S.tabs.find(t => t.id === id);
    pane.dataset.index = i;
    pane.classList.toggle('focused', i === L.focus && n > 1);
    pane.classList.toggle('hidden', zoomed && i !== L.focus);
    const a = tab && account(tab.accountId);
    pane.style.setProperty('--acc', a ? a.color : 'var(--accent)');
    const head = pane.querySelector('.pane-head');
    head.replaceChildren();
    if (tab) {
      head.append(el('span', `status ${statusClass(tab)}`), el('span', 'pane-title', tab.title), el('span', 'pane-acc', a ? a.name : ''));
      if (tab.usage && tab.usage.ctxPct >= 70) head.append(el('span', `ctx ${tab.usage.ctxPct >= 90 ? 'crit' : 'high'}`, `${tab.usage.ctxPct}%`));
    } else head.append(el('span', 'pane-title muted', 'pusty panel'));
    head.append(el('span', 'spacer'));
    if (n > 1) {
      const z = el('span', 'pane-btn', zoomed ? '⤡' : '⤢'); z.title = zoomed ? 'Przywróć układ (⌘⇧⏎)' : 'Powiększ panel (⌘⇧⏎)';
      z.onclick = e => { e.stopPropagation(); L.focus = i; toggleZoom(); };
      const x = el('span', 'pane-btn', '×'); x.title = 'Zamknij panel (tab dalej działa)';
      x.onclick = e => { e.stopPropagation(); L.focus = i; closePane(); };
      head.append(z, x);
    }
    const body = pane.querySelector('.pane-body');
    const pick = body.querySelector('.pane-pick');
    if (tab && !(zoomed && i !== L.focus)) {
      const t = ensureTerm(tab);
      if (t.host.parentNode !== body) body.appendChild(t.host);
      if (pick) pick.remove();
      visible.push(tab.id);
    } else if (!tab) {
      // with a single pane the big empty screen (#empty) takes over, so no picker on top of it
      if (n > 1) drawPanePicker(body, i); else if (pick) pick.remove();
    }
  });
  // terminals that aren't on screen wait in the parking lot
  for (const [id, t] of terms) {
    if (!visible.includes(id) && t.host.parentNode !== $('#term-park')) $('#term-park').appendChild(t.host);
  }
  $('#empty').classList.toggle('hidden', visible.length > 0 || n > 1);
  drawGutters();
  if (visible.join() !== sentVisible) { sentVisible = visible.join(); deck.setVisibleTabs(visible); }

  requestAnimationFrame(() => {
    for (const id of visible) { const t = terms.get(id); if (t) { safeFit(t); startIfNeeded(id); } }
    const f = terms.get(L.panes[L.focus]);
    const typing = document.activeElement && ['INPUT', 'TEXTAREA', 'WEBVIEW'].includes(document.activeElement.tagName);
    if (f && !document.querySelector('#modal-backdrop:not(.hidden)') && !inArtifacts() && !typing) f.term.focus();
  });
}

function makePane() {
  const pane = el('div', 'pane');
  const head = el('div', 'pane-head');
  const body = el('div', 'pane-body');
  pane.append(head, body);
  pane.addEventListener('mousedown', () => { const i = Number(pane.dataset.index); if (i !== L.focus) focusPane(i); }, true);
  // drop a tab from the tab bar onto a pane
  pane.addEventListener('dragover', e => { if (dragId) { e.preventDefault(); pane.classList.add('drop-target'); } });
  pane.addEventListener('dragleave', e => { if (!pane.contains(e.relatedTarget)) pane.classList.remove('drop-target'); });
  pane.addEventListener('drop', e => {
    pane.classList.remove('drop-target');
    if (!dragId) return;
    e.preventDefault();
    assignToPane(Number(pane.dataset.index), dragId);
  });
  new ResizeObserver(() => fitVisible()).observe(body);
  return pane;
}

function drawPanePicker(body, i) {
  let pick = body.querySelector('.pane-pick');
  if (!pick) { pick = el('div', 'pane-pick'); body.append(pick); }
  pick.replaceChildren(el('div', 'pick-title', 'Wybierz agenta dla tego panelu'));
  const shown = new Set(L.panes.filter(Boolean));
  const list = S.tabs.filter(t => !shown.has(t.id));
  for (const t of list.slice(0, 12)) {
    const a = account(t.accountId);
    const b = el('button', 'pick-item');
    const sq = el('i'); sq.style.background = a ? a.color : '#666';
    b.append(el('span', `status ${statusClass(t)}`), document.createTextNode(t.title), sq);
    b.onclick = e => { e.stopPropagation(); assignToPane(i, t.id); };
    pick.append(b);
  }
  const nb = el('button', 'btn small', 'Nowa sesja…'); nb.onclick = e => { e.stopPropagation(); L.focus = i; saveLayout(); openNewTab(); };
  pick.append(nb);
  if (!list.length) pick.append(el('div', 'pick-empty', 'Wszystkie taby są już na ekranie'));
}

// draggable borders between columns / rows
function drawGutters() {
  const grid = $('#panes');
  const layer = $('#gutters');
  layer.replaceChildren();
  if (L.zoom) return;
  const { cols, rows } = PRESETS[L.preset];
  requestAnimationFrame(() => {
    const panes = [...grid.querySelectorAll(':scope > .pane')];
    if (panes.length < cols * rows) return;
    const gr = grid.getBoundingClientRect();
    for (let c = 0; c < cols - 1; c++) {
      const r = panes[c].getBoundingClientRect();
      const g = el('div', 'gutter v'); g.style.left = `${r.right - gr.left}px`;
      g.onmousedown = e => dragGutter(e, 'colFr', c, gr.width);
      layer.append(g);
    }
    for (let rr = 0; rr < rows - 1; rr++) {
      const r = panes[rr * cols].getBoundingClientRect();
      const g = el('div', 'gutter h'); g.style.top = `${r.bottom - gr.top}px`;
      g.onmousedown = e => dragGutter(e, 'rowFr', rr, gr.height);
      layer.append(g);
    }
  });
}
function dragGutter(e, key, i, size) {
  e.preventDefault();
  const fr = L[key];
  const total = fr.reduce((a, b) => a + b, 0);
  const start = key === 'colFr' ? e.clientX : e.clientY;
  const a0 = fr[i]; const b0 = fr[i + 1];
  document.body.classList.add(key === 'colFr' ? 'resizing' : 'resizing-v');
  const move = ev => {
    const d = ((key === 'colFr' ? ev.clientX : ev.clientY) - start) / size * total;
    const min = total * 0.12;
    const a = Math.max(min, Math.min(a0 + b0 - min, a0 + d));
    fr[i] = a; fr[i + 1] = a0 + b0 - a;
    const grid = $('#panes');
    grid.style[key === 'colFr' ? 'gridTemplateColumns' : 'gridTemplateRows'] = fr.map(f => `minmax(0, ${f}fr)`).join(' ');
  };
  const up = () => {
    document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up);
    document.body.classList.remove('resizing', 'resizing-v');
    saveLayout(); drawGutters(); fitVisible();
  };
  document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
}

// ---------------------------------------------------------------------------
// Rendering chrome
// ---------------------------------------------------------------------------
const account = id => S.accounts.find(a => a.id === id);
const isShell = a => !!a && a.kind === 'shell';
const shellTab = tab => !!tab && isShell(account(tab.accountId));
const claudeAccounts = () => S.accounts.filter(a => !isShell(a));
const localAccount = () => S.accounts.find(isShell);
const shellName = () => (S.shell || 'zsh').split('/').pop();
function newShellTab() {
  const a = localAccount(); if (!a) return;
  const cur = S.tabs.find(t => t.id === S.activeTabId);
  deck.createTab({ accountId: a.id, cwd: cur ? cur.cwd : S.homedir });
}
const statusText = tab => (tab.unread === 'waiting' ? 'czeka na decyzję'
  : tab.status === 'working' && tab.bgTasks ? `pracuje w tle (${tab.bgTasks} ${tab.bgTasks === 1 ? 'zadanie' : tab.bgTasks < 5 ? 'zadania' : 'zadań'})`
    : STATUS_TEXT[tab.status] || '');
const statusClass = tab => (tab.unread ? 'st-unread' : `st-${tab.status || 'sleeping'}`);
const STATUS_TEXT = { sleeping: 'uśpiony (otwórz, aby wznowić)', starting: 'uruchamianie…', idle: 'gotowy', working: 'pracuje…', done: 'odpowiedział', waiting: 'czeka na decyzję', exited: 'zakończony' };

function render() {
  renderAccounts();
  renderTabs();
  renderClosed();
  renderStatusbar();
  renderCaffeinate();
  renderArtifacts();
  layoutPanes();
  // dispose terminals of tabs that no longer exist
  for (const [id, t] of terms) {
    if (!S.tabs.find(x => x.id === id)) { t.term.dispose(); t.host.remove(); terms.delete(id); }
  }
}

function renderAccounts() {
  const box = $('#accounts');
  box.replaceChildren();
  $('#local').replaceChildren();
  for (const a of S.accounts) {
    const tabs = S.tabs.filter(t => t.accountId === a.id);
    const unread = tabs.filter(t => t.unread).length;
    const working = tabs.filter(t => t.status === 'working').length;
    const item = el('div', `account${a.id === S.activeAccountId ? ' active' : ''}`);
    const av = el('div', 'avatar', a.name.charAt(0).toUpperCase());
    av.style.background = a.color;
    const meta = el('div', 'meta');
    if (isShell(a)) {
      av.textContent = '>_'; av.classList.add('shell');
      meta.append(el('div', 'name', a.name), el('div', 'sub', `zwykły terminal (${shellName()})`));
      item.title = 'Zwykły terminal na tym komputerze, bez Claude (⌘⌥T: nowy)';
    } else meta.append(el('div', 'name', a.name), el('div', 'sub', `${a.configDir}${working ? ` · ${working} pracuje` : ''}`));
    const lim = S.limits && S.limits[a.id];
    if (lim && (lim.fiveHour || lim.sevenDay)) {
      const row = el('div', 'limits');
      const part = (label, l) => {
        if (!l || l.pct == null) return;
        const p = Math.round(l.pct);
        const s = el('span', p >= 90 ? 'crit' : p >= 70 ? 'high' : '', `${label} ${p}%`);
        s.title = limitTip(label, l);
        row.append(s);
      };
      part('5h', lim.fiveHour); part('7d', lim.sevenDay);
      if (row.childNodes.length) meta.append(row);
    }
    item.append(av, meta);
    if (unread) item.append(el('div', 'badge', String(unread)));
    else item.append(el('span', 'count', String(tabs.length || '')));
    const gear = el('span', 'gear', '⚙');
    gear.title = 'Edytuj konto';
    gear.onclick = e => { e.stopPropagation(); openAccountModal(a); };
    item.append(gear);
    item.onclick = () => { if (isShell(a) && !tabs.length) newShellTab(); else deck.selectAccount(a.id); };
    if (isShell(a)) {
      gear.title = 'Zmień nazwę lub kolor';
      item.oncontextmenu = e => contextMenu(e, [
        ['Nowy terminal', () => newShellTab()],
        ['Nowy terminal w folderze…', () => openNewTab(a.id)],
        null,
        ['Edytuj…', () => openAccountModal(a)],
      ]);
      $('#local').append(item);
      continue;
    }
    item.oncontextmenu = e => contextMenu(e, [
      ['Nowa sesja na tym koncie', () => openNewTab(a.id)],
      ['Zaloguj / przeloguj (/login)', () => loginTab(a)],
      null,
      ['Edytuj…', () => openAccountModal(a)],
      ['Pokaż katalog w Finderze', () => deck.reveal(a.configDir)],
    ]);
    box.append(item);
  }
}

let dragId = null;
function renderTabs() {
  const box = $('#tabs');
  box.replaceChildren();
  const acc = account(S.activeAccountId);
  const tabs = S.tabs.filter(t => t.accountId === S.activeAccountId);
  for (const tab of tabs) {
    const node = el('div', `tab${tab.id === S.activeTabId ? ' active' : ''}${tab.unread ? ' unread' : ''}`);
    node.style.setProperty('--acc', acc ? acc.color : '');
    if (tab.id !== S.activeTabId && L.panes.includes(tab.id) && paneCount() > 1) node.classList.add('in-pane');
    node.onmouseenter = () => showTabCard(tab.id, node);
    node.onmouseleave = hideTabCard;
    node.draggable = true;
    const dot = el('span', `status ${statusClass(tab)}`);
    const label = el('span', 'label', tab.title);
    const close = el('span', 'close', '×');
    close.onclick = e => { e.stopPropagation(); deck.closeTab(tab.id); };
    const caf = el('span', `caf${tab.caffeinate ? ' on' : ''}${tab.caffeinate === 'work' ? ' work' : ''}${tab.caffeinate === 'work' && tab.status === 'working' ? ' active' : ''}`, '☕');
    caf.title = tab.caffeinate === 'work' ? 'Nie usypia do końca zadania, potem wyłącza się sam. Kliknij, aby wyłączyć'
      : tab.caffeinate ? 'Caffeinate włączony, komputer nie zaśnie. Kliknij, aby wyłączyć (⌘⇧K)'
        : 'Kliknij: nie usypiaj komputera (⌘⇧K)\n⌥+klik: nie usypiaj tylko do końca zadania (⌘⌥K)';
    caf.onclick = e => { e.stopPropagation(); if (e.altKey && !tab.caffeinate) deck.setCaffeinate(tab.id, 'work'); else deck.setCaffeinate(tab.id); };
    node.append(dot, label);
    const pct = tab.usage && tab.usage.ctxPct;
    if (pct >= 70) {
      const c = el('span', `ctx ${pct >= 90 ? 'crit' : 'high'}`, `${pct}%`);
      c.title = `Kontekst zajęty w ${pct}%${pct >= 90 ? ', wkrótce automatyczne kompaktowanie' : ''}`;
      node.append(c);
    }
    node.append(caf, close);
    node.onclick = () => deck.activateTab(tab.id);
    node.onauxclick = e => { if (e.button === 1) deck.closeTab(tab.id); };
    node.ondblclick = () => startRename(tab.id);
    node.oncontextmenu = e => contextMenu(e, [
      ['Zmień nazwę', () => startRename(tab.id)],
      ...(shellTab(tab) ? [
        ['Duplikuj (nowy terminal w tym folderze)', () => deck.createTab({ accountId: tab.accountId, cwd: tab.cwd })],
        ['Otwórz Claude w tym folderze…', null, claudeAccounts().map(a => [a.name, () => moveToAccount(tab, a)])],
        null,
        ['Uruchom terminal ponownie', () => restart(tab.id, true)],
      ] : [
        ['Duplikuj (nowa sesja w tym folderze)', () => deck.createTab({ accountId: tab.accountId, cwd: tab.cwd })],
        ['Przenieś na konto…', null, claudeAccounts().filter(a => a.id !== tab.accountId).map(a => [a.name, () => moveToAccount(tab, a)])],
        ['Terminal w tym folderze', () => { const a = localAccount(); if (a) deck.createTab({ accountId: a.id, cwd: tab.cwd }); }],
        null,
        ['Wznów sesję (restart procesu)', () => restart(tab.id, false)],
        ['Nowa rozmowa w tym tabie', () => restart(tab.id, true)],
      ]),
      ...(tab.caffeinate ? [['Wyłącz caffeinate (pozwól usypiać)', () => deck.setCaffeinate(tab.id, false)]]
        : [['☕ Nie usypiaj komputera', () => deck.setCaffeinate(tab.id, true)], ['☕ Nie usypiaj do końca zadania', () => deck.setCaffeinate(tab.id, 'work')]]),
      ...(shellTab(tab) ? [] : [['Kopiuj ID sesji', () => deck.copy(tab.sessionId)]]),
      ['Pokaż folder w Finderze', () => deck.reveal(tab.cwd)],
      null,
      ['Zamknij tab', () => deck.closeTab(tab.id)],
    ]);
    node.addEventListener('dragstart', e => { dragId = tab.id; node.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; });
    node.addEventListener('dragend', () => { dragId = null; node.classList.remove('dragging'); });
    node.addEventListener('dragover', e => { if (dragId) e.preventDefault(); });
    node.addEventListener('drop', e => {
      e.preventDefault();
      if (!dragId || dragId === tab.id) return;
      deck.moveTab(dragId, S.tabs.findIndex(t => t.id === tab.id));
    });
    box.append(node);
  }
  const active = box.querySelector('.tab.active');
  if (active) active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function moveToAccount(tab, a) {
  // A conversation belongs to the account's config dir, so moving = fresh session on the other account in the same folder.
  deck.createTab({ accountId: a.id, cwd: tab.cwd, title: tab.title });
}

function renderClosed() {
  const box = $('#closed');
  box.replaceChildren();
  $('#closed-title').classList.toggle('closed', closedCollapsed);
  box.classList.toggle('closed', closedCollapsed);
  for (const t of S.closedTabs.slice(0, 15)) {
    const a = account(t.accountId);
    const item = el('div', 'closed-item');
    const dot = el('span', 'dot'); dot.style.background = a ? a.color : '#666';
    item.append(dot, el('span', null, t.title));
    item.title = `${t.cwd}\nZamknięty: ${new Date(t.closedAt).toLocaleString('pl-PL')}\nKliknij, aby przywrócić z kontekstem`;
    item.onclick = () => deck.reopenTab(t.id);
    box.append(item);
  }
  if (!S.closedTabs.length) box.append(el('div', 'closed-item', '—'));
}

function renderStatusbar() {
  const tab = S.tabs.find(t => t.id === S.activeTabId && t.accountId === S.activeAccountId);
  const a = account(S.activeAccountId);
  const chip = el('span', 'acc-chip');
  const sq = el('i'); sq.style.background = a ? a.color : '#666';
  chip.append(sq, document.createTextNode(a ? a.name : ''));
  $('#sb-account').replaceChildren(chip);
  $('#sb-cwd').textContent = tab ? tab.cwd.replace(S.homedir, '~') : '';
  $('#sb-title').textContent = tab ? tab.termTitle || '' : '';
  $('#sb-session').textContent = tab && !shellTab(tab) ? `sesja ${tab.sessionId.slice(0, 8)}` : '';
  $('#sb-status').textContent = tab ? statusText(tab) : '';
  const u = tab && tab.usage;
  const us = $('#sb-usage');
  us.replaceChildren();
  us.className = 'sb-usage';
  if (u) {
    if (u.ctxPct != null) {
      const c = el('span', u.ctxPct >= 90 ? 'crit' : u.ctxPct >= 70 ? 'high' : '', `kontekst ${u.ctxPct}%`);
      c.title = `${fmtTok(u.ctxTokens)} / ${fmtTok(u.ctxSize)} tokenów w kontekście`;
      us.append(c);
    }
    if (u.cost != null && !hasPlan(tab.accountId)) { const c = el('span', null, `$${u.cost.toFixed(2)}`); c.title = 'Szacowany koszt sesji (ceny katalogowe API)'; us.append(c); }
    if (u.model) us.append(el('span', 'muted', u.model));
  }
  renderLimits();
  const q = $('#sb-quit');
  q.classList.toggle('hidden', !S.quitWhenIdle);
  if (S.quitWhenIdle) {
    const n = S.tabs.filter(t => t.status === 'working').length;
    q.replaceChildren(document.createTextNode(`⏻ zamknę po zakończeniu pracy (${n}) `));
    const cancel = el('span', 'clickable link', 'anuluj');
    cancel.onclick = () => deck.quitWhenIdle(false);
    q.append(cancel);
  }
  const totalUnread = S.tabs.filter(t => t.unread).length;
  document.title = totalUnread ? `(${totalUnread}) Hangar` : 'Hangar';
}

$('#sb-cwd').onclick = () => { const t = S.tabs.find(x => x.id === S.activeTabId); if (t) deck.reveal(t.cwd); };
$('#sb-session').onclick = () => { const t = S.tabs.find(x => x.id === S.activeTabId); if (t) { deck.copy(t.sessionId); flash('#sb-session', 'skopiowano ✓'); } };
$('#closed-title').onclick = () => { closedCollapsed = !closedCollapsed; localStorage.setItem('closedCollapsed', closedCollapsed ? '1' : '0'); renderClosed(); };

function flash(sel, text) {
  const n = $(sel); const old = n.textContent; n.textContent = text;
  setTimeout(() => { n.textContent = old; }, 1200);
}

function renderCaffeinate() {
  const tabs = S.tabs.filter(t => t.caffeinate);
  const kd = $('#keep-display');
  kd.classList.toggle('on', !!S.keepDisplay);
  kd.classList.toggle('warn', !!S.keepDisplay && !S.displayActive);
  const box = $('#caf-info');
  box.classList.toggle('hidden', !tabs.length && !S.keepDisplay);
  const wanted = !!S.keepDisplay || tabs.some(t => t.caffeinate === true || t.status === 'working');
  box.classList.toggle('warn', wanted && !S.caffeinateActive);
  box.classList.toggle('armed', !wanted);
  $('.caf-title').textContent = S.caffeinateActive ? (S.displayActive ? 'Ekran nie zgaśnie' : 'Komputer nie zaśnie') : wanted ? 'Blokada usypiania nie działa' : 'Czeka na start zadania';
  const list = $('#caf-tabs');
  list.replaceChildren();
  if (S.keepDisplay) {
    const row = el('div', 'caf-app');
    row.append(document.createTextNode('🖥 cała aplikacja'), el('em', null, 'ekran włączony'));
    row.onclick = () => deck.toggleDisplay(false);
    row.title = 'Kliknij, aby wyłączyć';
    list.append(row);
  }
  for (const t of tabs) {
    const a = account(t.accountId);
    const row = el('div');
    const sq = el('i'); sq.style.background = a ? a.color : '#666';
    row.append(sq, document.createTextNode(t.title));
    if (t.caffeinate === 'work') row.append(el('em', null, t.status === 'working' ? 'do końca zadania' : 'czeka na start'));
    row.title = `${t.title} · ${t.cwd}`;
    row.onclick = () => deck.activateTab(t.id);
    list.append(row);
  }
  $('#sb-caf').classList.toggle('hidden', !tabs.length && !S.keepDisplay);
  $('#sb-caf').textContent = S.displayActive ? '🖥 ekran nie zgaśnie' : S.caffeinateActive ? `☕ nie usypia (${tabs.length})` : `☕ czeka (${tabs.length})`;
}
$('#caf-off').onclick = () => deck.caffeinateOff();
$('#keep-display').onclick = () => deck.toggleDisplay();
$('#sb-caf').onclick = () => deck.caffeinateOff();

// ---------------------------------------------------------------------------
// Plan limits (5h / 7d) for the status bar
// ---------------------------------------------------------------------------
const hasPlan = accountId => !!(S.limits && S.limits[accountId] && (S.limits[accountId].fiveHour || S.limits[accountId].sevenDay));
function fmtWhen(ms) {
  const d = new Date(ms);
  const now = new Date();
  const hm = d.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
  const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1);
  if (d.toDateString() === now.toDateString()) return hm;
  if (d.toDateString() === tomorrow.toDateString()) return `jutro ${hm}`;
  return `${d.toLocaleDateString('pl-PL', { weekday: 'short' })} ${hm}`;
}
function fmtIn(ms) {
  const m = Math.max(0, Math.round((ms - Date.now()) / 60000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ${m % 60} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}
function limitTip(label, l) {
  const lines = [`Limit ${label === '5h' ? '5-godzinny' : 'tygodniowy'}: ${Math.round(l.pct)}% wykorzystane`];
  if (l.resetsAt) lines.push(`Reset: ${fmtWhen(l.resetsAt)} (za ${fmtIn(l.resetsAt)})`);
  if (l.expired) lines.push('Okno się zresetowało, nowe dane po następnej wiadomości');
  if (l.forecast) lines.push(l.forecast.beforeReset
    ? `Przy obecnym tempie limit skończy się ok. ${fmtWhen(l.forecast.eta)} (za ${fmtIn(l.forecast.eta)})`
    : 'Przy obecnym tempie wystarczy do resetu');
  else if (!l.expired) lines.push('Prognoza: za mało danych (potrzeba kilku minut pracy)');
  return lines.join('\n');
}
function renderLimits() {
  const box = $('#sb-limits');
  box.replaceChildren();
  const lim = S.limits && S.limits[S.activeAccountId];
  if (!lim) return;
  for (const [key, label] of [['fiveHour', '5h'], ['sevenDay', '7d']]) {
    const l = lim[key];
    if (!l) continue;
    const p = Math.round(l.pct);
    const item = el('span', `lim ${p >= 90 ? 'crit' : p >= 70 ? 'high' : ''}`);
    const bar = el('span', 'lim-bar'); const fill = el('i'); fill.style.width = `${Math.min(100, p)}%`; bar.append(fill);
    item.append(el('b', null, label), bar, document.createTextNode(` ${p}%`));
    if (l.resetsAt) item.append(el('span', 'lim-reset', ` · reset ${fmtWhen(l.resetsAt)}`));
    else if (l.expired) item.append(el('span', 'lim-reset', ' · zresetowany'));
    if (l.forecast && l.forecast.beforeReset) item.append(el('span', 'lim-eta', ` · limit ~${fmtWhen(l.forecast.eta)}`));
    item.title = limitTip(label, l);
    box.append(item);
  }
}
// relative times ("za 20 min") and reset moments move on their own
setInterval(() => { if (S) renderLimits(); }, 60e3);

const fmtTok = n => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n || 0));
const ago = ms => {
  const m = Math.round((Date.now() - ms) / 60000);
  return m < 1 ? 'przed chwilą' : m < 60 ? `${m} min temu` : m < 1440 ? `${Math.round(m / 60)} h temu` : `${Math.round(m / 1440)} d temu`;
};

// ---------------------------------------------------------------------------
// Tab hover card
// ---------------------------------------------------------------------------
let cardTimer = null;
function showTabCard(id, node) {
  clearTimeout(cardTimer);
  cardTimer = setTimeout(() => {
    const tab = S.tabs.find(t => t.id === id);
    if (!tab || !node.isConnected) return;
    const a = account(tab.accountId);
    const c = $('#tabcard');
    c.replaceChildren();
    const head = el('div', 'tc-head');
    head.append(el('span', `status ${statusClass(tab)}`), el('b', null, tab.title));
    c.append(head);
    const row = (k, v, cls) => { if (!v) return; const r = el('div', `tc-row${cls ? ` ${cls}` : ''}`); r.append(el('span', 'k', k), el('span', 'v', v)); c.append(r); };
    row('Status', statusText(tab));
    row(isShell(a) ? 'Typ' : 'Konto', isShell(a) ? `terminal (${shellName()})` : a && a.name);
    row('Folder', tab.cwd.replace(S.homedir, '~'));
    if (tab.lastPrompt) { const p = el('div', 'tc-prompt', tab.lastPrompt); c.append(el('div', 'tc-label', 'Ostatnie polecenie'), p); }
    if (tab.termTitle && tab.termTitle !== tab.title) row('Teraz', tab.termTitle);
    const u = tab.usage;
    if (u) row('Kontekst', `${u.ctxPct != null ? `${u.ctxPct}% · ` : ''}${fmtTok(u.ctxTokens)} tok.${u.cost != null && !hasPlan(tab.accountId) ? ` · $${u.cost.toFixed(2)}` : ''}`, u.ctxPct >= 90 ? 'crit' : u.ctxPct >= 70 ? 'high' : '');
    if (tab.lastActivity) row('Aktywność', ago(tab.lastActivity));
    if (tab.caffeinate) row('☕', tab.caffeinate === 'work' ? 'nie usypia do końca zadania' : 'nie usypia');
    if (tab.detached) row('Sesja', 'działa w tle (przetrwa zamknięcie aplikacji)');
    c.classList.remove('hidden');
    const r = node.getBoundingClientRect();
    const w = c.offsetWidth;
    c.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
    c.style.top = `${r.bottom + 6}px`;
  }, 450);
}
function hideTabCard() { clearTimeout(cardTimer); $('#tabcard').classList.add('hidden'); }
document.addEventListener('mousedown', hideTabCard, true);

// ---------------------------------------------------------------------------
// Quick switcher (⌘P): every tab of every account, plus recently closed ones
// ---------------------------------------------------------------------------
let swItems = []; let swSel = 0;
function openSwitcher() {
  $('#sw-input').value = '';
  openModal('modal-switch');
  drawSwitcher();
  setTimeout(() => $('#sw-input').focus(), 0);
}
function drawSwitcher() {
  const q = $('#sw-input').value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const hay = t => `${t.title} ${(account(t.accountId) || {}).name || ''} ${t.cwd} ${t.lastPrompt || ''} ${t.termTitle || ''}`.toLowerCase();
  const open = S.tabs.slice().sort((a, b) => (!!b.unread - !!a.unread) || (b.id === S.activeTabId) - (a.id === S.activeTabId) || (b.lastFocused || 0) - (a.lastFocused || 0) || (b.lastOpened || 0) - (a.lastOpened || 0));
  swItems = [...open.map(t => ({ t, closed: false })), ...S.closedTabs.slice(0, 15).map(t => ({ t, closed: true }))]
    .filter(({ t }) => q.every(w => hay(t).includes(w)));
  swSel = Math.min(swSel, Math.max(0, swItems.length - 1));
  const list = $('#sw-list');
  list.replaceChildren();
  swItems.forEach(({ t, closed }, i) => {
    const a = account(t.accountId);
    const row = el('div', `sw-item${i === swSel ? ' sel' : ''}${closed ? ' closed' : ''}`);
    const dot = el('span', closed ? 'status st-exited' : `status ${statusClass(t)}`);
    const main = el('div', 'sw-main');
    const top = el('div', 'sw-top');
    top.append(el('span', 'sw-title', t.title));
    const chip = el('span', 'acc-chip'); const sq = el('i'); sq.style.background = a ? a.color : '#666';
    chip.append(sq, document.createTextNode(a ? a.name : '?'));
    top.append(chip);
    if (closed) top.append(el('span', 'sw-tag', 'zamknięty'));
    main.append(top, el('div', 'sw-sub', `${t.cwd.replace(S.homedir, '~')}${t.lastPrompt ? `  ·  ${t.lastPrompt}` : ''}`));
    row.append(dot, main);
    row.onmousemove = () => { if (swSel !== i) { swSel = i; drawSwitcher(); } };
    row.onclick = () => pickSwitcher(i);
    list.append(row);
  });
  if (!swItems.length) list.append(el('div', 'sw-empty', 'Nic nie pasuje'));
  const sel = list.querySelector('.sel'); if (sel) sel.scrollIntoView({ block: 'nearest' });
}
function pickSwitcher(i) {
  const it = swItems[i];
  if (!it) return;
  closeModal();
  if (it.closed) deck.reopenTab(it.t.id); else deck.activateTab(it.t.id);
}
$('#sw-input').addEventListener('input', () => { swSel = 0; drawSwitcher(); });
$('#sw-input').addEventListener('keydown', e => {
  if (e.key === 'ArrowDown') { e.preventDefault(); swSel = Math.min(swItems.length - 1, swSel + 1); drawSwitcher(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); swSel = Math.max(0, swSel - 1); drawSwitcher(); }
  else if (e.key === 'Enter') { e.preventDefault(); pickSwitcher(swSel); }
});

// ---------------------------------------------------------------------------
// Find in terminal (⌘F)
// ---------------------------------------------------------------------------
let findTab = null;
const findOpts = { caseSensitive: false, regex: false };
const FIND_DECOR = { matchBackground: '#5a4a1e', matchBorder: '#e5a34b55', matchOverviewRuler: '#e5a34b', activeMatchBackground: '#e5a34b', activeMatchBorder: '#ffffff', activeMatchColorOverviewRuler: '#ffffff' };
function openFind() {
  const t = activeTerm();
  if (!t) return;
  findTab = S.activeTabId;
  $('#findbar').classList.remove('hidden');
  const sel = t.term.getSelection();
  if (sel && !sel.includes('\n')) $('#find-input').value = sel;
  $('#find-input').focus(); $('#find-input').select();
  if ($('#find-input').value) findStep(true, true);
}
function closeFind() {
  const t = terms.get(findTab);
  if (t) { t.search.clearDecorations(); t.term.clearSelection(); t.term.focus(); }
  findTab = null;
  $('#findbar').classList.add('hidden');
  $('#find-count').textContent = '';
}
function findStep(forward, incremental) {
  if (!findTab) { openFind(); return; }
  const t = terms.get(findTab);
  const q = $('#find-input').value;
  if (!t) return;
  if (!q) { t.search.clearDecorations(); $('#find-count').textContent = ''; return; }
  const opts = { ...findOpts, incremental: !!incremental, decorations: FIND_DECOR };
  let ok;
  try { ok = forward ? t.search.findNext(q, opts) : t.search.findPrevious(q, opts); } catch (_) { ok = false; }
  if (!ok) $('#find-count').textContent = 'brak';
}
$('#find-input').addEventListener('input', () => findStep(true, true));
$('#find-input').addEventListener('keydown', e => {
  e.stopPropagation();
  if (e.key === 'Enter') { e.preventDefault(); findStep(!e.shiftKey); }
  if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
});
$('#find-next').onclick = () => findStep(true);
$('#find-prev').onclick = () => findStep(false);
$('#find-close').onclick = closeFind;
for (const [id, key] of [['#find-case', 'caseSensitive'], ['#find-regex', 'regex']]) {
  $(id).onclick = () => { findOpts[key] = !findOpts[key]; $(id).classList.toggle('on', findOpts[key]); findStep(true, true); $('#find-input').focus(); };
}

// ---------------------------------------------------------------------------
// Rename
// ---------------------------------------------------------------------------
function startRename(id) {
  const node = [...document.querySelectorAll('.tab')].find((n, i) => S.tabs.filter(t => t.accountId === S.activeAccountId)[i].id === id);
  if (!node) return;
  const tab = S.tabs.find(t => t.id === id);
  const label = node.querySelector('.label');
  const input = el('input');
  input.value = tab.title;
  label.replaceWith(input);
  input.focus(); input.select();
  let done = false;
  const finish = ok => {
    if (done) return; done = true;
    if (ok && input.value.trim()) deck.renameTab(id, input.value); else render();
    const t = terms.get(id); if (t) t.term.focus();
  };
  input.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); };
  input.onblur = () => finish(true);
  input.onclick = e => e.stopPropagation();
}

// ---------------------------------------------------------------------------
// Context menu
// ---------------------------------------------------------------------------
function contextMenu(e, items) {
  e.preventDefault();
  const m = $('#ctxmenu');
  m.replaceChildren();
  const build = list => {
    for (const it of list) {
      if (!it) { m.append(el('hr')); continue; }
      const [label, fn, sub] = it;
      if (sub) {
        for (const [sl, sf] of sub) { const d = el('div', null, `${label.replace('…', '')} → ${sl}`); d.onclick = () => { hide(); sf(); }; m.append(d); }
        continue;
      }
      const d = el('div', null, label);
      d.onclick = () => { hide(); fn(); };
      m.append(d);
    }
  };
  const hide = () => m.classList.add('hidden');
  build(items);
  m.classList.remove('hidden');
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.min(e.clientX, innerWidth - r.width - 8)}px`;
  m.style.top = `${Math.min(e.clientY, innerHeight - r.height - 8)}px`;
  setTimeout(() => document.addEventListener('mousedown', function h(ev) {
    if (!m.contains(ev.target)) { hide(); document.removeEventListener('mousedown', h); }
  }), 0);
}

// ---------------------------------------------------------------------------
// Modals
// ---------------------------------------------------------------------------
function openModal(id) {
  $('#modal-backdrop').classList.remove('hidden');
  document.querySelectorAll('.modal').forEach(m => m.classList.toggle('open', m.id === id));
}
function closeModal() {
  $('#modal-backdrop').classList.add('hidden');
  document.querySelectorAll('.modal').forEach(m => m.classList.remove('open'));
  const t = terms.get(S.activeTabId); if (t) t.term.focus();
}
document.querySelectorAll('[data-close]').forEach(b => { b.onclick = closeModal; });
$('#modal-backdrop').addEventListener('mousedown', e => { if (e.target.id === 'modal-backdrop') closeModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#modal-backdrop').classList.contains('hidden')) closeModal(); });

let ntAccount = null;
function openNewTab(accountId) {
  ntAccount = accountId || S.activeAccountId;
  const seg = $('#nt-accounts');
  const drawSeg = () => {
    seg.replaceChildren();
    for (const a of S.accounts) {
      const b = el('button', a.id === ntAccount ? 'sel' : '');
      const i = el('i'); i.style.background = a.color;
      b.append(i, document.createTextNode(a.name));
      b.onclick = () => { ntAccount = a.id; drawSeg(); };
      seg.append(b);
    }
  };
  drawSeg();
  const cur = S.tabs.find(t => t.id === S.activeTabId);
  $('#nt-dir').value = (cur ? cur.cwd : S.recentDirs[0] || S.homedir).replace(S.homedir, '~');
  $('#nt-title').value = '';
  const rec = $('#nt-recent');
  rec.replaceChildren();
  for (const d of S.recentDirs) {
    const s = el('span', null, d.replace(S.homedir, '~'));
    s.title = d;
    s.onclick = () => { $('#nt-dir').value = s.textContent; };
    s.ondblclick = createFromModal;
    rec.append(s);
  }
  openModal('modal-newtab');
  setTimeout(() => { $('#nt-dir').focus(); $('#nt-dir').select(); }, 0);
}
async function createFromModal() {
  const dir = $('#nt-dir').value.trim().replace(/^~/, S.homedir);
  closeModal();
  await deck.createTab({ accountId: ntAccount, cwd: dir, title: $('#nt-title').value });
}
$('#nt-pick').onclick = async () => { const p = await deck.pickDir($('#nt-dir').value.replace(/^~/, S.homedir)); if (p) $('#nt-dir').value = p.replace(S.homedir, '~'); };
$('#nt-create').onclick = createFromModal;
['#nt-dir', '#nt-title'].forEach(s => $(s).addEventListener('keydown', e => { if (e.key === 'Enter') createFromModal(); }));

const COLORS = ['#3d8af7', '#e5a34b', '#59a869', '#c75450', '#a97bd6', '#3fb5b5', '#d97757'];
let acEditing = null; let acColor = null;
function openAccountModal(a) {
  acEditing = a || null;
  acColor = a ? a.color : COLORS[S.accounts.length % COLORS.length];
  $('#ac-heading').textContent = isShell(a) ? 'Terminal lokalny' : a ? `Konto: ${a.name}` : 'Nowe konto Claude';
  document.querySelectorAll('#modal-account .claude-only').forEach(n => n.classList.toggle('hidden', isShell(a)));
  $('#ac-name').value = a ? a.name : '';
  $('#ac-dir').value = a ? a.configDir : '';
  $('#ac-error').textContent = '';
  $('#ac-remove').classList.toggle('hidden', !a || isShell(a));
  const box = $('#ac-colors');
  const draw = () => {
    box.replaceChildren();
    for (const c of COLORS) {
      const s = el('span', c === acColor ? 'sel' : ''); s.style.background = c;
      s.onclick = () => { acColor = c; draw(); };
      box.append(s);
    }
  };
  draw();
  openModal('modal-account');
  setTimeout(() => $('#ac-name').focus(), 0);
}
$('#ac-name').addEventListener('input', () => {
  if (!acEditing) $('#ac-dir').value = `~/.claude-${$('#ac-name').value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
});
$('#ac-save').onclick = async () => {
  const r = await deck.saveAccount({ id: acEditing && acEditing.id, name: $('#ac-name').value, configDir: $('#ac-dir').value, color: acColor });
  if (r.error) { $('#ac-error').textContent = r.error; return; }
  const wasNew = !acEditing;
  closeModal();
  if (wasNew) {
    const s = await deck.getState();
    const a = s.accounts[s.accounts.length - 1];
    await deck.selectAccount(a.id);
    if (r.fresh) loginTab(a); // new folder: open a tab where Claude asks to log in
  }
};
$('#ac-remove').onclick = async () => {
  const r = await deck.removeAccount(acEditing.id);
  if (r.error) { $('#ac-error').textContent = r.error; return; }
  closeModal();
};

async function loginTab(a) {
  await deck.createTab({ accountId: a.id, cwd: S.homedir, title: `login · ${a.name}` });
  // Claude asks to log in on first run automatically; for an existing login, /login switches it.
}

$('#add-account').onclick = () => openAccountModal(null);
$('#add-shell').onclick = () => newShellTab();
$('#open-settings').onclick = () => openSettings();

// ---------------------------------------------------------------------------
// Settings modal
// ---------------------------------------------------------------------------
function themeCard(id) {
  const th = THEMES[id]; const t = th.term;
  const card = el('button', 'theme-card'); card.dataset.id = id;
  const prev = el('div', 'tc-prev'); prev.style.background = t.background; prev.style.color = t.foreground;
  const line = (parts) => { const d = el('div'); for (const [txt, c] of parts) { const s = el('span', null, txt); if (c) s.style.color = c; d.append(s); } return d; };
  prev.append(line([['❯ ', t.green], ['claude ', t.foreground], ['--resume', t.brightBlack]]));
  prev.append(line([['✓ ', t.green], ['3 pliki ', t.foreground], ['+12 ', t.green], ['-4', t.red]]));
  const dots = el('div', 'tc-dots');
  for (const k of ['red', 'green', 'yellow', 'blue', 'magenta', 'cyan']) { const i = el('i'); i.style.background = t[k]; dots.append(i); }
  prev.append(dots);
  const name = el('div', 'tc-name'); name.append(el('b', null, th.name), el('span', null, th.dark ? 'ciemny' : 'jasny'));
  card.append(prev, name);
  card.onclick = () => {
    if (SETTINGS.auto) { if (th.dark) SETTINGS.darkTheme = id; else SETTINGS.lightTheme = id; } else SETTINGS.theme = id;
    saveSettings(); drawSettings();
  };
  return card;
}
function drawSettings() {
  const cur = themeId();
  const grid = $('#theme-grid');
  if (!grid.children.length) for (const id of Object.keys(THEMES)) grid.append(themeCard(id));
  for (const c of grid.children) c.classList.toggle('sel', c.dataset.id === cur);
  $('#set-auto').checked = !!SETTINGS.auto;
  $('#auto-pair').classList.toggle('hidden', !SETTINGS.auto);
  for (const [sel, dark, key] of [['#set-light', false, 'lightTheme'], ['#set-dark', true, 'darkTheme']]) {
    const s = $(sel);
    if (!s.options.length) for (const [id, th] of Object.entries(THEMES)) if (th.dark === dark) s.append(new Option(th.name, id));
    s.value = SETTINGS[key];
  }
  const f = $('#set-font');
  if (!f.options.length) {
    f.append(new Option('Menlo (domyślna)', 'default'));
    for (const name of BUNDLED_FONTS) f.append(new Option(`${name} (wbudowana)`, name));
    for (const name of FONTS) if (fontInstalled(name) && name !== 'Menlo') f.append(new Option(name, name));
  }
  f.value = [...f.options].some(o => o.value === SETTINGS.font) ? SETTINGS.font : 'default';
  $('#set-size').value = fontSize; $('#out-size').textContent = `${fontSize} px`;
  $('#set-lh').value = SETTINGS.lineHeight; $('#out-lh').textContent = Number(SETTINGS.lineHeight).toFixed(2);
  $('#set-ls').value = SETTINGS.letterSpacing; $('#out-ls').textContent = `${SETTINGS.letterSpacing} px`;
  $('#set-cursor').value = SETTINGS.cursorStyle; $('#set-blink').checked = !!SETTINGS.cursorBlink;
  $('#set-scroll').value = String(SETTINGS.scrollback);
  $('#set-contrast').checked = !!SETTINGS.contrast; $('#set-bold').checked = !!SETTINGS.boldBright;
  $('#set-copysel').checked = !!SETTINGS.copyOnSelect;
  $('#set-dock').checked = !!SETTINGS.dock;
  const ed = $('#set-editor');
  if (!ed.dataset.ready) {
    ed.dataset.ready = '1';
    deck.listEditors().then(list => {
      const auto = list.find(e => e.id !== 'xcode');
      ed.replaceChildren(new Option(`Automatycznie (${auto ? auto.name : 'aplikacja domyślna macOS'})`, 'auto'));
      for (const e of list) ed.append(new Option(e.name, e.id));
      ed.append(new Option('Aplikacja domyślna macOS', 'system'), new Option('Pokaż w Finderze', 'finder'));
      ed.value = SETTINGS.editor;
    });
  }
  ed.value = SETTINGS.editor;
}
function openSettings() { drawSettings(); openModal('modal-settings'); }
const bindSetting = (sel, key, conv = v => v, ev = 'change') => $(sel).addEventListener(ev, e => {
  const t = e.target; SETTINGS[key] = conv(t.type === 'checkbox' ? t.checked : t.value); saveSettings(); drawSettings();
});
bindSetting('#set-auto', 'auto');
bindSetting('#set-light', 'lightTheme');
bindSetting('#set-dark', 'darkTheme');
bindSetting('#set-font', 'font');
bindSetting('#set-lh', 'lineHeight', Number, 'input');
bindSetting('#set-ls', 'letterSpacing', Number, 'input');
bindSetting('#set-cursor', 'cursorStyle');
bindSetting('#set-blink', 'cursorBlink');
bindSetting('#set-scroll', 'scrollback', Number);
bindSetting('#set-contrast', 'contrast');
bindSetting('#set-bold', 'boldBright');
bindSetting('#set-copysel', 'copyOnSelect');
bindSetting('#set-dock', 'dock');
bindSetting('#set-editor', 'editor');
$('#set-size').addEventListener('input', e => setFont(Number(e.target.value)));
$('#set-reset').onclick = () => { SETTINGS = { ...DEFAULT_SETTINGS }; setFont(DEFAULT_FONT); saveSettings(); drawSettings(); };
applySettings();
$('#ac-howto').onclick = e => { e.preventDefault(); openModal('modal-help'); };
$('#help-add').onclick = () => openAccountModal(null);
$('#new-tab').onclick = () => openNewTab();
$('#empty-new').onclick = () => openNewTab();

// ---------------------------------------------------------------------------
// Menu actions
// ---------------------------------------------------------------------------
function visibleTabs() { return S.tabs.filter(t => t.accountId === S.activeAccountId); }
function activeTerm() { return terms.get(S.activeTabId); }

function setFont(n) {
  fontSize = Math.max(9, Math.min(24, n));
  localStorage.setItem('fontSize', fontSize);
  for (const t of terms.values()) { t.term.options.fontSize = fontSize; safeFit(t); }
  if ($('#set-size')) { $('#set-size').value = fontSize; $('#out-size').textContent = `${fontSize} px`; }
}

deck.onMenu(async action => {
  const vt = visibleTabs();
  const idx = vt.findIndex(t => t.id === S.activeTabId);
  const modalOpen = !$('#modal-backdrop').classList.contains('hidden');
  const at = activeTerm();
  switch (action) {
    case 'new-tab': openNewTab(); break;
    case 'settings': openSettings(); break;
    case 'help-accounts': openModal('modal-help'); break;
    case 'add-account': openAccountModal(null); break;
    case 'new-shell': newShellTab(); break;
    case 'quick-tab': { const cur = S.tabs.find(t => t.id === S.activeTabId); deck.createTab({ accountId: S.activeAccountId, cwd: cur ? cur.cwd : S.homedir }); break; }
    case 'close-tab': if (modalOpen) closeModal(); else if (S.activeTabId) deck.closeTab(S.activeTabId); break;
    case 'reopen-tab': deck.reopenTab(); break;
    case 'next-tab': if (vt.length) deck.activateTab(vt[(idx + 1) % vt.length].id); break;
    case 'prev-tab': if (vt.length) deck.activateTab(vt[(idx - 1 + vt.length) % vt.length].id); break;
    case 'next-unread': { const u = S.tabs.find(t => t.unread) || S.tabs.find(t => t.status === 'waiting'); if (u) deck.activateTab(u.id); break; }
    case 'rename-tab': if (S.activeTabId) startRename(S.activeTabId); break;
    case 'restart-tab': if (S.activeTabId) restart(S.activeTabId, false); break;
    case 'copy': {
      if (wvFocused()) { wv.copy(); break; }
      if (modalOpen || document.activeElement.tagName === 'INPUT') { document.execCommand('copy'); break; }
      if (at && at.term.hasSelection()) {
        deck.copy(at.term.getSelection()).then(() => flash('#sb-status', 'skopiowano ✓'));
      }
      break;
    }
    case 'paste': {
      if (wvFocused()) { wv.paste(); break; }
      if (modalOpen || document.activeElement.tagName === 'INPUT') { document.execCommand('paste'); break; }
      if (at) { const id = S.activeTabId; deck.paste().then(text => { const t = terms.get(id); if (t && text) t.term.paste(text); }); }
      break;
    }
    case 'select-all':
      if (wvFocused()) wv.selectAll();
      else if (modalOpen || document.activeElement.tagName === 'INPUT') document.execCommand('selectAll');
      else if (at) at.term.selectAll();
      break;
    case 'clear': if (at) at.term.clear(); break;
    case 'font+': setFont(fontSize + 1); break;
    case 'font-': setFont(fontSize - 1); break;
    case 'font0': setFont(DEFAULT_FONT); break;
    case 'toggle-sidebar': $('#sidebar').classList.toggle('collapsed'); fitActive(); break;
    case 'caffeinate-tab': if (S.activeTabId) deck.setCaffeinate(S.activeTabId); break;
    case 'caffeinate-work': if (S.activeTabId) deck.setCaffeinate(S.activeTabId, 'work'); break;
    case 'switcher': openSwitcher(); break;
    case 'split-right': splitRight(); break;
    case 'split-down': splitDown(); break;
    case 'close-pane': closePane(); break;
    case 'pane-zoom': toggleZoom(); break;
    case 'pane-left': movePaneFocus(-1, 0); break;
    case 'pane-right': movePaneFocus(1, 0); break;
    case 'pane-up': movePaneFocus(0, -1); break;
    case 'pane-down': movePaneFocus(0, 1); break;
    case 'find': openFind(); break;
    case 'find-next': findStep(true); break;
    case 'find-prev': findStep(false); break;
    case 'toggle-artifacts': setPanel(!panelOpen); break;
    case 'artifact-browser': artifactInBrowser(); break;
    case 'open-artifact': pickArtifact(); break;
    default:
      if (action.startsWith('layout-')) { setPreset(action.slice(7)); break; }
      if (action.startsWith('tab-')) { const i = Number(action.slice(4)); const t = i === 8 ? vt[vt.length - 1] : vt[i]; if (t) deck.activateTab(t.id); }
  }
});

// debounced: the artifact panel animates its width, and every intermediate fit would resize the PTY
let fitTimer = null;
function fitVisible() {
  clearTimeout(fitTimer);
  fitTimer = setTimeout(() => { for (const id of L.panes) { const t = id && terms.get(id); if (t && t.host.offsetWidth) safeFit(t); } drawGutters(); }, 60);
}
const fitActive = fitVisible;
window.addEventListener('resize', fitActive);
new ResizeObserver(fitActive).observe($('#terminals'));
deck.onFocusTab(() => fitActive());

// ---------------------------------------------------------------------------
// Artifacts panel (right side, slides in/out)
// ---------------------------------------------------------------------------
let panelOpen = localStorage.getItem('artifactsOpen') === '1';
let autoOpen = localStorage.getItem('artifactsAuto') !== '0';
let wv = null;          // the single <webview>
let wvSrc = null;       // what it currently shows
const MIN_AW = 300;

const curTab = () => S && S.tabs.find(t => t.id === S.activeTabId && t.accountId === S.activeAccountId);
const inArtifacts = () => !!(document.activeElement && document.activeElement.closest('#artifacts'));
const wvFocused = () => wv && document.activeElement === wv;
const toUrl = src => (/^(https?|file):\/\//i.test(src) ? src : `file://${src.split('/').map(encodeURIComponent).join('/')}`);

function setAw(px) {
  const max = Math.max(MIN_AW, innerWidth - 420);
  const w = Math.round(Math.max(MIN_AW, Math.min(max, px)));
  document.documentElement.style.setProperty('--aw', `${w}px`);
  return w;
}
setAw(Number(localStorage.getItem('artifactsWidth')) || Math.round(innerWidth * 0.4));

function setPanel(open) {
  panelOpen = open;
  localStorage.setItem('artifactsOpen', open ? '1' : '0');
  $('#artifacts').classList.toggle('closed', !open);
  $('#toggle-artifacts').classList.toggle('on', open);
  if (open) renderArtifacts();
  fitActive();
  if (!open) { const t = activeTerm(); if (t) t.term.focus(); }
}
$('#artifacts').addEventListener('transitionend', e => { if (e.propertyName === 'width') fitActive(); });

function renderArtifacts() {
  const tab = curTab();
  const list = (tab && tab.artifacts) || [];
  const count = $('#ar-count');
  count.textContent = list.length > 9 ? '9+' : String(list.length);
  count.classList.toggle('hidden', !list.length || panelOpen);
  $('#toggle-artifacts').classList.toggle('on', panelOpen);
  $('#open-browser').classList.toggle('hidden', !list.length);
  $('#artifacts').classList.toggle('closed', !panelOpen);
  $('#ar-auto').classList.toggle('on', autoOpen);

  const sel = $('#ar-select');
  const active = tab && list.find(a => a.src === tab.activeArtifact) ? tab.activeArtifact : (list[0] && list[0].src);
  const key = list.map(a => a.src).join('\n') + '|' + active;
  if (sel.dataset.key !== key) {
    sel.dataset.key = key;
    sel.replaceChildren();
    for (const a of list) {
      const o = el('option', null, a.title);
      o.value = a.src;
      o.title = a.src;
      o.selected = a.src === active;
      sel.append(o);
    }
    if (!list.length) sel.append(el('option', null, '— brak —'));
  }
  sel.disabled = !list.length;
  for (const id of ['#ar-reload', '#ar-external', '#ar-reveal', '#ar-remove']) $(id).disabled = !active;
  $('#ar-reveal').disabled = !active || /^https?:/i.test(active);
  $('#ar-empty').classList.toggle('hidden', !!active);
  if (panelOpen) show(active || null);
}

function show(src) {
  if (src === wvSrc) return;
  wvSrc = src;
  if (!src) { if (wv) { wv.remove(); wv = null; } deck.watchArtifact(null); return; }
  if (!wv) {
    wv = document.createElement('webview');
    wv.setAttribute('partition', 'persist:artifacts');
    $('#ar-body').appendChild(wv);
  }
  deck.watchArtifact(src);
  load(src);
}

const isMdSrc = s => /\.(md|markdown)$/i.test(s || '') && !/^https?:/i.test(s);
// Markdown is rendered to HTML by the main process on every load, so edits show up on reload
async function load(src) {
  const url = isMdSrc(src) ? await deck.artifactUrl(src) : toUrl(src);
  if (!wv || wvSrc !== src) return;
  wv.setAttribute('src', url || toUrl(src));
}

function reloadArtifact() {
  if (!wv) return;
  if (isMdSrc(wvSrc)) { load(wvSrc); return; }
  try { wv.reloadIgnoringCache(); } catch (_) { wv.setAttribute('src', toUrl(wvSrc)); }
}

async function openArtifact(src, tabId) {
  const tab = (tabId && S.tabs.find(t => t.id === tabId)) || curTab();
  if (!tab || !src) return;
  src = src.trim().replace(/^~(?=\/|$)/, S.homedir);
  if (!/^(https?|file):\/\//i.test(src) && !src.startsWith('/')) {
    if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(src) || /^[\w-]+(\.[\w-]+)+(:\d+)?(\/|$)/.test(src) && !/\.(html?|md|markdown)$/i.test(src)) src = `http://${src}`;
    else src = `${tab.cwd.replace(/\/$/, '')}/${src}`;
  }
  await deck.openArtifact(tab.id, src);
  if (!panelOpen) setPanel(true);
}

async function pickArtifact() {
  const tab = curTab();
  if (!tab) return;
  const p = await deck.pickHtml(tab.cwd);
  if (p) openArtifact(p);
}

$('#toggle-artifacts').onclick = () => setPanel(!panelOpen);
// The current tab's artifact (the one shown in the panel, else its active/newest one) in the default browser
function artifactInBrowser() {
  const tab = curTab();
  const list = (tab && tab.artifacts) || [];
  const src = (panelOpen && wvSrc) || (tab && tab.activeArtifact) || (list[0] && list[0].src);
  if (!src) { flash('#sb-status', 'Ten tab nie ma jeszcze artefaktu (.html / .md)'); return; }
  deck.openArtifactExternal(src);
}
$('#open-browser').onclick = artifactInBrowser;
$('#ar-hide').onclick = () => setPanel(false);
$('#ar-reload').onclick = reloadArtifact;
$('#ar-external').onclick = () => { if (wvSrc) deck.openArtifactExternal(wvSrc); };
$('#ar-reveal').onclick = () => { if (wvSrc) deck.revealArtifact(wvSrc); };
$('#ar-remove').onclick = () => { const t = curTab(); if (t && wvSrc) deck.removeArtifact(t.id, wvSrc); };
$('#ar-select').onchange = e => { const t = curTab(); if (t) deck.selectArtifact(t.id, e.target.value); };
$('#ar-pick').onclick = pickArtifact;
$('#ar-auto').onclick = () => { autoOpen = !autoOpen; localStorage.setItem('artifactsAuto', autoOpen ? '1' : '0'); renderArtifacts(); };
$('#ar-input').addEventListener('keydown', e => {
  e.stopPropagation();
  if (e.key === 'Enter' && e.target.value.trim()) { openArtifact(e.target.value); e.target.value = ''; }
  if (e.key === 'Escape') { e.target.value = ''; e.target.blur(); const t = activeTerm(); if (t) t.term.focus(); }
});

// drop .html files on the panel
const arBody = $('#artifacts');
arBody.addEventListener('dragover', e => { e.preventDefault(); $('#ar-body').classList.add('drop'); });
arBody.addEventListener('dragleave', e => { if (!arBody.contains(e.relatedTarget)) $('#ar-body').classList.remove('drop'); });
arBody.addEventListener('drop', e => {
  e.preventDefault();
  $('#ar-body').classList.remove('drop');
  const f = [...e.dataTransfer.files].map(x => deck.pathForFile(x)).filter(Boolean);
  if (f.length) { for (const p of f.reverse()) openArtifact(p); return; }
  const url = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain');
  if (url) openArtifact(url.split('\n')[0]);
});

// resize by dragging the left edge
$('.ar-resize').addEventListener('mousedown', e => {
  e.preventDefault();
  document.body.classList.add('resizing');
  const move = ev => setAw(innerWidth - ev.clientX);
  const up = ev => {
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    document.body.classList.remove('resizing');
    localStorage.setItem('artifactsWidth', String(setAw(innerWidth - ev.clientX)));
    fitActive();
  };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
});
$('.ar-resize').addEventListener('dblclick', () => { localStorage.setItem('artifactsWidth', String(setAw(innerWidth * 0.4))); fitActive(); });
window.addEventListener('resize', () => setAw(Number(localStorage.getItem('artifactsWidth')) || innerWidth * 0.4));

deck.onArtifactChanged(src => { if (src === wvSrc) reloadArtifact(); });
deck.onArtifactAuto(tabId => { if (autoOpen && !panelOpen && S && tabId === S.activeTabId) setPanel(true); });

// ---------------------------------------------------------------------------
deck.onState(s => { S = s; render(); });
deck.getState().then(s => { S = s; render(); });
