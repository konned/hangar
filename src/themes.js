'use strict';
/* Colour themes: `ui` colours the app (CSS variables), `term` the terminal (xterm theme).
   ANSI order: black red green yellow blue magenta cyan white, then the bright variants. */

function term(bg, fg, sel, ansi, extra) {
  const k = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
  const t = { background: bg, foreground: fg, cursor: fg, cursorAccent: bg, selectionBackground: sel, selectionInactiveBackground: sel + '99' };
  ansi.slice(0, 8).forEach((c, i) => { t[k[i]] = c; });
  ansi.slice(8, 16).forEach((c, i) => { t['bright' + k[i][0].toUpperCase() + k[i].slice(1)] = c; });
  return Object.assign(t, extra || {});
}

const THEMES = {
  'hangar-dark': {
    name: 'Hangar ciemny', dark: true,
    ui: { bg: '#1e1f22', panel: '#2b2d30', panel2: '#26282b', border: '#393b40', text: '#dfe1e5', muted: '#868a91', accent: '#3574f0' },
    term: term('#1e1f22', '#dfe1e5', '#214283',
      ['#1e1f22', '#f75464', '#5fb865', '#e5c07b', '#5b93ff', '#c77dbb', '#2aacb8', '#bcbec4',
       '#6f737a', '#ff7a85', '#7ed07f', '#f2d48a', '#82acff', '#d89be0', '#56c8d3', '#ffffff']),
  },
  'hangar-light': {
    name: 'Hangar jasny', dark: false,
    ui: { bg: '#ffffff', panel: '#f3f4f6', panel2: '#eceef1', border: '#d8dbe0', text: '#1f2328', muted: '#6b7280', accent: '#3574f0' },
    term: term('#ffffff', '#1f2328', '#b6d3ff',
      ['#24292f', '#cf222e', '#116329', '#9a6700', '#0969da', '#8250df', '#1b7c83', '#6e7781',
       '#57606a', '#a40e26', '#1a7f37', '#7d4e00', '#218bff', '#a475f9', '#3192aa', '#8c959f']),
  },
  'midnight': {
    name: 'Północ (wysoki kontrast)', dark: true,
    ui: { bg: '#000000', panel: '#111214', panel2: '#0b0c0d', border: '#34363b', text: '#ffffff', muted: '#a3a7ae', accent: '#3d8bff' },
    term: term('#000000', '#f2f2f2', '#264f78',
      ['#000000', '#ff5f5f', '#5fff87', '#ffff5f', '#5fafff', '#ff87ff', '#5fffff', '#e0e0e0',
       '#8a8a8a', '#ff8787', '#87ffaf', '#ffff87', '#87d7ff', '#ffafff', '#87ffff', '#ffffff']),
  },
  'dracula': {
    name: 'Dracula', dark: true,
    ui: { bg: '#282a36', panel: '#21222c', panel2: '#1e1f29', border: '#44475a', text: '#f8f8f2', muted: '#8f99c9', accent: '#bd93f9', accentText: '#282a36' },
    term: term('#282a36', '#f8f8f2', '#44475a',
      ['#21222c', '#ff5555', '#50fa7b', '#f1fa8c', '#bd93f9', '#ff79c6', '#8be9fd', '#f8f8f2',
       '#6272a4', '#ff6e6e', '#69ff94', '#ffffa5', '#d6acff', '#ff92df', '#a4ffff', '#ffffff']),
  },
  'one-dark': {
    name: 'One Dark', dark: true,
    ui: { bg: '#282c34', panel: '#21252b', panel2: '#1e2227', border: '#3a3f4b', text: '#abb2bf', muted: '#7f848e', accent: '#61afef', accentText: '#1e2227' },
    term: term('#282c34', '#abb2bf', '#3e4451',
      ['#282c34', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#abb2bf',
       '#5c6370', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#ffffff']),
  },
  'tokyo-night': {
    name: 'Tokyo Night', dark: true,
    ui: { bg: '#1a1b26', panel: '#16161e', panel2: '#13131a', border: '#292e42', text: '#c0caf5', muted: '#737aa2', accent: '#7aa2f7', accentText: '#16161e' },
    term: term('#1a1b26', '#c0caf5', '#33467c',
      ['#15161e', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#a9b1d6',
       '#565f89', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#c0caf5']),
  },
  'catppuccin-mocha': {
    name: 'Catppuccin Mocha', dark: true,
    ui: { bg: '#1e1e2e', panel: '#181825', panel2: '#11111b', border: '#313244', text: '#cdd6f4', muted: '#9399b2', accent: '#89b4fa', accentText: '#11111b' },
    term: term('#1e1e2e', '#cdd6f4', '#45475a',
      ['#45475a', '#f38ba8', '#a6e3a1', '#f9e2af', '#89b4fa', '#f5c2e7', '#94e2d5', '#bac2de',
       '#6c7086', '#f38ba8', '#a6e3a1', '#f9e2af', '#89b4fa', '#f5c2e7', '#94e2d5', '#a6adc8'],
      { cursor: '#f5e0dc' }),
  },
  'catppuccin-latte': {
    name: 'Catppuccin Latte', dark: false,
    ui: { bg: '#eff1f5', panel: '#e6e9ef', panel2: '#dce0e8', border: '#ccd0da', text: '#4c4f69', muted: '#7c7f93', accent: '#1e66f5' },
    term: term('#eff1f5', '#4c4f69', '#c5cbe0',
      ['#5c5f77', '#d20f39', '#40a02b', '#df8e1d', '#1e66f5', '#ea76cb', '#179299', '#acb0be',
       '#8c8fa1', '#d20f39', '#40a02b', '#df8e1d', '#1e66f5', '#ea76cb', '#179299', '#bcc0cc'],
      { cursor: '#dc8a78' }),
  },
  'nord': {
    name: 'Nord', dark: true,
    ui: { bg: '#2e3440', panel: '#292e39', panel2: '#262b35', border: '#434c5e', text: '#d8dee9', muted: '#8a94a8', accent: '#88c0d0', accentText: '#2e3440' },
    term: term('#2e3440', '#d8dee9', '#434c5e',
      ['#3b4252', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#88c0d0', '#e5e9f0',
       '#616e88', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#8fbcbb', '#eceff4']),
  },
  'gruvbox-dark': {
    name: 'Gruvbox', dark: true,
    ui: { bg: '#282828', panel: '#1d2021', panel2: '#1a1c1d', border: '#3c3836', text: '#ebdbb2', muted: '#a89984', accent: '#d79921', accentText: '#1d2021' },
    term: term('#282828', '#ebdbb2', '#504945',
      ['#282828', '#cc241d', '#98971a', '#d79921', '#458588', '#b16286', '#689d6a', '#a89984',
       '#928374', '#fb4934', '#b8bb26', '#fabd2f', '#83a598', '#d3869b', '#8ec07c', '#ebdbb2']),
  },
  'solarized-dark': {
    name: 'Solarized ciemny', dark: true,
    ui: { bg: '#002b36', panel: '#00232c', panel2: '#001e26', border: '#0d3f4c', text: '#93a1a1', muted: '#6c8288', accent: '#268bd2' },
    term: term('#002b36', '#93a1a1', '#0a4655',
      ['#073642', '#dc322f', '#859900', '#b58900', '#268bd2', '#d33682', '#2aa198', '#eee8d5',
       '#586e75', '#cb4b16', '#93a700', '#c99a10', '#4aa3e0', '#6c71c4', '#3fbdb3', '#fdf6e3']),
  },
  'solarized-light': {
    name: 'Solarized jasny', dark: false,
    ui: { bg: '#fdf6e3', panel: '#eee8d5', panel2: '#e8e1cc', border: '#d9d2bd', text: '#586e75', muted: '#839496', accent: '#268bd2' },
    term: term('#fdf6e3', '#586e75', '#e3dcc6',
      ['#073642', '#dc322f', '#859900', '#b58900', '#268bd2', '#d33682', '#2aa198', '#93a1a1',
       '#93a1a1', '#cb4b16', '#718200', '#9c7600', '#1f74b0', '#6c71c4', '#22867e', '#657b83']),
  },
  'github-dark': {
    name: 'GitHub ciemny', dark: true,
    ui: { bg: '#0d1117', panel: '#161b22', panel2: '#010409', border: '#30363d', text: '#e6edf3', muted: '#7d8590', accent: '#2f81f7' },
    term: term('#0d1117', '#e6edf3', '#264f78',
      ['#484f58', '#ff7b72', '#3fb950', '#d29922', '#58a6ff', '#bc8cff', '#39c5cf', '#b1bac4',
       '#6e7681', '#ffa198', '#56d364', '#e3b341', '#79c0ff', '#d2a8ff', '#56d4dd', '#ffffff']),
  },
  'monokai': {
    name: 'Monokai', dark: true,
    ui: { bg: '#272822', panel: '#1e1f1c', panel2: '#1a1b18', border: '#3e3d32', text: '#f8f8f2', muted: '#90908a', accent: '#ae81ff', accentText: '#1e1f1c' },
    term: term('#272822', '#f8f8f2', '#49483e',
      ['#272822', '#f92672', '#a6e22e', '#f4bf75', '#66d9ef', '#ae81ff', '#a1efe4', '#f8f8f2',
       '#75715e', '#f92672', '#a6e22e', '#f4bf75', '#66d9ef', '#ae81ff', '#a1efe4', '#f9f8f5']),
  },
  'rose-pine': {
    name: 'Rosé Pine', dark: true,
    ui: { bg: '#191724', panel: '#1f1d2e', panel2: '#16141f', border: '#2c2943', text: '#e0def4', muted: '#908caa', accent: '#c4a7e7', accentText: '#191724' },
    term: term('#191724', '#e0def4', '#403d52',
      ['#26233a', '#eb6f92', '#31748f', '#f6c177', '#9ccfd8', '#c4a7e7', '#ebbcba', '#e0def4',
       '#6e6a86', '#eb6f92', '#31748f', '#f6c177', '#9ccfd8', '#c4a7e7', '#ebbcba', '#e0def4']),
  },
  'everforest': {
    name: 'Everforest', dark: true,
    ui: { bg: '#2d353b', panel: '#272e33', panel2: '#232a2e', border: '#414b50', text: '#d3c6aa', muted: '#859289', accent: '#a7c080', accentText: '#232a2e' },
    term: term('#2d353b', '#d3c6aa', '#475258',
      ['#343f44', '#e67e80', '#a7c080', '#dbbc7f', '#7fbbb3', '#d699b6', '#83c092', '#d3c6aa',
       '#868d80', '#e67e80', '#a7c080', '#dbbc7f', '#7fbbb3', '#d699b6', '#83c092', '#e6dcc4']),
  },
};

window.THEMES = THEMES;
