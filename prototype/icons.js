const symbols = {
  rightPanel: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M15 4v16"/>',
  graph: '<rect x="2" y="9" width="6" height="6" rx="1.5"/><rect x="16" y="3" width="6" height="6" rx="1.5"/><rect x="16" y="15" width="6" height="6" rx="1.5"/><path d="M8 12h4V6h4m-4 6v6h4"/>',
  locate: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/>',
  minus: '<path d="M5 12h14"/>',
  addFolder: '<path d="M11 19H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v3M15 17h7m-3.5-3.5v7"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2.5"/><path d="M5 16H4a1 1 0 0 1-1-1V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2"/>',
  tree: '<path d="M4 5h5m-5 7h7m-7 7h5m0-14c5 0 2 7 8 7h3M9 19c5 0 2-7 8-7"/><circle cx="3" cy="5" r="1"/><circle cx="3" cy="12" r="1"/><circle cx="3" cy="19" r="1"/>',
  branch:
    '<circle cx="6" cy="5" r="2.3"/><circle cx="6" cy="19" r="2.3"/><circle cx="18" cy="6" r="2.3"/><path d="M6 7.5v9M18 8.5c0 5-5 6.5-12 6.5"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  chat: '<path d="M4 5h16v12H9l-5 4z"/><path d="M8 9h8M8 13h5"/>',
  inbox: '<path d="m3 14 4-9h10l4 9v5H3zM3 14h5l2 3h4l2-3h5"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  chev: '<path d="m9 5 7 7-7 7"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  swap: '<path d="m8 9 4-4 4 4m-8 6 4 4 4-4"/>',
  arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  up: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  external: '<path d="M7 17 18 6M8 6h10v10"/>',
  expand: '<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  layers: '<path d="m3 8 9-5 9 5-9 5zM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
  terminal: '<rect x="2.5" y="4" width="19" height="16" rx="3"/><path d="m6 9 3 3-3 3m6 0h5"/>',
  send: '<path d="m3 11 18-8-6.5 18-3.5-7zM11 14l10-11"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  menu: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/>',
  more: '<circle cx="4" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="20" cy="12" r="1"/>',
  settings:
    '<path d="m9 3-.5 2.5-2 .9L4 5.8 2.5 9l2 1.8v2.5l-2 1.7 1.7 3 2.6-.6 1.8 1L9 21h5l.6-2.6 2-1 2.4.6 1.7-3-1.9-1.7v-2.5L21 9l-1.6-3.2-2.4.6-2-.9L14.5 3z"/><circle cx="11.8" cy="12" r="3"/>',
  model: '<path d="m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10"/>',
  book: '<path d="M3 5c4-1 6 0 9 2 3-2 6-3 9-2v14c-4-1-6 0-9 2-3-2-5-3-9-2zM12 7v14"/>',
  palette:
    '<path d="M12 3a9 9 0 1 0 0 18c3 0 2-3 1-4s-.5-3 2-3h2a4 4 0 0 0 4-4c0-4-4-7-9-7z"/><circle cx="7" cy="10" r=".8"/><circle cx="11" cy="7" r=".8"/><circle cx="16" cy="8" r=".8"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3m3 0-1 14H7L6 7m4 3v7m4-7v7"/>',
  archive: '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v12h14V8m-9 4h4"/>',
  link: '<path d="m9 14 6-6M8 16l-1 1a3.5 3.5 0 0 1-5-5l4-4a3.5 3.5 0 0 1 5 0m2 8a3.5 3.5 0 0 0 5 0l4-4a3.5 3.5 0 0 0-5-5l-1 1"/>',
  history: '<path d="M3 10a9 9 0 1 1 1 7M3 4v6h6m3-3v6l4 2"/>',
  code: '<path d="m7 6-6 6 6 6m10-12 6 6-6 6m-4-14-3 16"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.1M3 12h.1M3 18h.1"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
  play: '<path d="m7 4 13 8-13 8z"/>',
  skill: '<path d="m13 2-9 12h7l-1 8 10-14h-7z"/>',
  file: '<path d="M5 3h9l5 5v13H5zM14 3v6h5M8 14h8M8 17h5"/>',
  compress: '<path d="M3 6h18M3 18h18M8 2l4 4 4-4M8 22l4-4 4 4M5 12h14"/>',
  monitor: '<rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/>',
  edit: '<path d="m4 16-1 5 5-1L20 8l-4-4zM13 7l4 4"/>',
  user: '<circle cx="12" cy="8" r="3.5"/><path d="M4 20a8 8 0 0 1 16 0"/>',
  flag: '<path d="M5 21V4c5-3 9 3 15 0v10c-6 3-10-3-15 0"/>',
};
function I(name) {
  return '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24">' + (symbols[name] || '') + '</svg>';
}
function mark() {
  return '<span class="mark" aria-hidden="true"><svg viewBox="0 0 36 38" fill="none"><path d="M6 33V18c0-3.5 2.7-6.2 6.2-6.2H17V5M7 26h7c6.2 0 7.4-7 12.4-7H31" stroke="currentColor" stroke-width="4.5" stroke-linecap="round"/><circle cx="17" cy="5" r="4.4" fill="var(--mark-leaf, var(--accent))"/><circle cx="31" cy="19" r="4.4" fill="var(--mark-leaf, var(--accent))"/><circle cx="6" cy="33" r="4.2" fill="currentColor"/></svg></span>';
}
const wordmark = () => '<span class="wordmark">' + mark() + 'Trees</span>';
