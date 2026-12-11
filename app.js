// ===================================================================
// DATA MODEL
// ===================================================================

// Ids must stay unique across page reloads (the workspace is restored from
// localStorage), so a plain counter restarting at the same value collides.
let _id = 0;
function uid() { return 'id' + Date.now().toString(36) + '_' + (++_id); }

const SESSION_COLORS = ['#4ec9b0','#569cd6','#ce9178','#dcdcaa','#c586c0','#9cdcfe'];
const LAYOUTS = ['even-horizontal','even-vertical','tiled','main-horizontal','main-vertical'];

function newPane(name) {
  return { id: uid(), name: name || 'pane', commands: [] };
}

function newWindow(name) {
  const p = newPane('shell');
  return {
    id: uid(), name: name || 'window',
    collapsed: false,
    focusPaneId: null,
    splitTree: { type: 'pane', paneId: p.id },
    panes: [p]
  };
}

function newSession(name) {
  return {
    id: uid(), name: name || 'session',
    colorIndex: workspace ? workspace.sessions.length % SESSION_COLORS.length : 0,
    collapsed: false,
    focusWindowId: null,
    windows: [newWindow('main')]
  };
}

let workspace = {
  sessions: [
    {
      id: 's1', name: 'dev', colorIndex: 0, collapsed: false, focusWindowId: 'w1',
      windows: [
        {
          id: 'w1', name: 'editor', collapsed: false,
          focusPaneId: 'p1',
          splitTree: { type:'split', dir:'h', ratio:0.5,
            a: { type:'pane', paneId:'p1' },
            b: { type:'pane', paneId:'p2' } },
          panes: [
            { id:'p1', name:'nvim', commands:['nvim .'] },
            { id:'p2', name:'shell', commands:[] }
          ]
        },
        {
          id: 'w2', name: 'monitoring', collapsed: false,
          focusPaneId: null,
          splitTree: { type:'split', dir:'h', ratio:0.5,
            a: { type:'pane', paneId:'p3' },
            b: { type:'split', dir:'v', ratio:0.5,
              a: { type:'pane', paneId:'p4' },
              b: { type:'pane', paneId:'p5' } } },
          panes: [
            { id:'p3', name:'htop', commands:['htop'] },
            { id:'p4', name:'logs', commands:['tail -f /var/log/syslog'] },
            { id:'p5', name:'git', commands:['git log --oneline'] }
          ]
        }
      ]
    },
    {
      id: 's2', name: 'infra', colorIndex: 1, collapsed: false, focusWindowId: null,
      windows: [
        {
          id: 'w3', name: 'ssh', collapsed: false,
          focusPaneId: null,
          splitTree: { type:'split', dir:'v', ratio:0.5,
            a: { type:'pane', paneId:'p6' },
            b: { type:'pane', paneId:'p7' } },
          panes: [
            { id:'p6', name:'server1', commands:['ssh user@server1'] },
            { id:'p7', name:'server2', commands:['ssh user@server2'] }
          ]
        }
      ]
    }
  ]
};

// ===================================================================
// SPLIT TREE UTILITIES
// ===================================================================

function mkPane(paneId) { return { type:'pane', paneId }; }
function mkSplit(dir, ratio, a, b) { return { type:'split', dir, ratio, a, b }; }

function buildHSplit(pids) {
  if (pids.length === 1) return mkPane(pids[0]);
  const mid = Math.floor(pids.length / 2);
  return mkSplit('h', mid / pids.length, buildHSplit(pids.slice(0, mid)), buildHSplit(pids.slice(mid)));
}

function buildVSplit(pids) {
  if (pids.length === 1) return mkPane(pids[0]);
  const mid = Math.floor(pids.length / 2);
  return mkSplit('v', mid / pids.length, buildVSplit(pids.slice(0, mid)), buildVSplit(pids.slice(mid)));
}

// Mirrors tmux's own `tiled` layout: grow rows first, then columns, and let
// the last pane of an incomplete last row take the leftover width.
function buildTiled(pids) {
  if (pids.length <= 1) return pids.length ? mkPane(pids[0]) : null;
  let rows = 1, cols = 1;
  while (rows * cols < pids.length) {
    rows++;
    if (rows * cols < pids.length) cols++;
  }
  // Row of `cols` equal cells; the last pane spans every cell that is left.
  function buildRow(row, cellsLeft) {
    if (row.length === 1) return mkPane(row[0]);
    return mkSplit('h', 1 / cellsLeft, mkPane(row[0]), buildRow(row.slice(1), cellsLeft - 1));
  }
  const groups = [];
  for (let r = 0; r < rows; r++) {
    const row = pids.slice(r * cols, (r + 1) * cols);
    if (row.length) groups.push(buildRow(row, cols));
  }
  function buildRows(gs) {
    if (gs.length === 1) return gs[0];
    const mid = Math.floor(gs.length / 2);
    return mkSplit('v', mid / gs.length, buildRows(gs.slice(0, mid)), buildRows(gs.slice(mid)));
  }
  return buildRows(groups);
}

function buildPresetTree(preset, pids) {
  if (!pids.length) return null;
  if (pids.length === 1) return mkPane(pids[0]);
  switch (preset) {
    case 'even-horizontal': return buildHSplit(pids);
    case 'even-vertical':   return buildVSplit(pids);
    case 'tiled':           return buildTiled(pids);
    // tmux naming: main-horizontal = main pane on top, the others in a row below
    case 'main-horizontal': return mkSplit('v', 0.5, mkPane(pids[0]), buildHSplit(pids.slice(1)));
    case 'main-vertical':   return mkSplit('h', 0.5, mkPane(pids[0]), buildVSplit(pids.slice(1)));
    default:                return buildHSplit(pids);
  }
}

function splitPaneInTree(node, targetPid, dir, newPaneId, ratio) {
  if (!node) return node;
  if (node.type === 'pane') {
    if (node.paneId !== targetPid) return node;
    return mkSplit(dir, ratio, mkPane(targetPid), mkPane(newPaneId));
  }
  return { ...node,
    a: splitPaneInTree(node.a, targetPid, dir, newPaneId, ratio),
    b: splitPaneInTree(node.b, targetPid, dir, newPaneId, ratio) };
}

function swapPanesInTree(node, pid1, pid2) {
  if (!node) return node;
  if (node.type === 'pane') {
    if (node.paneId === pid1) return { ...node, paneId: pid2 };
    if (node.paneId === pid2) return { ...node, paneId: pid1 };
    return node;
  }
  return { ...node, a: swapPanesInTree(node.a, pid1, pid2), b: swapPanesInTree(node.b, pid1, pid2) };
}

function swapPanes(sid, wid, pid1, pid2) {
  const w = getWindow(sid, wid); if (!w) return;
  w.splitTree = swapPanesInTree(w.splitTree, pid1, pid2);
  renderPreview(); save();
}

function removePaneFromTree(node, paneId) {
  if (!node) return null;
  if (node.type === 'pane') return node.paneId === paneId ? null : node;
  const a = removePaneFromTree(node.a, paneId);
  const b = removePaneFromTree(node.b, paneId);
  if (a === null) return b;
  if (b === null) return a;
  return { ...node, a, b };
}

function appendPaneToTree(node, paneId) {
  if (!node) return mkPane(paneId);
  if (node.type === 'pane') return mkSplit('h', 0.5, node, mkPane(paneId));
  return { ...node, b: appendPaneToTree(node.b, paneId) };
}

// Remove split nodes whose paneId is not in knownIds (guards against corrupt/stale data)
function fixSplitTree(node, knownIds) {
  if (!node) return null;
  if (node.type === 'pane') return knownIds.has(node.paneId) ? node : null;
  const a = fixSplitTree(node.a, knownIds);
  const b = fixSplitTree(node.b, knownIds);
  if (a === null) return b;
  if (b === null) return a;
  return { ...node, a, b };
}

function migrateWindow(w) {
  const knownIds = new Set((w.panes || []).map(p => p.id));
  if (!w.splitTree) {
    // Old format (pre-splitTree): reconstruct from layout preset
    w.splitTree = buildPresetTree(w.layout || 'even-horizontal', [...knownIds]);
  } else {
    // Validate: remove any pane refs in the tree that don't exist in panes array
    w.splitTree = fixSplitTree(w.splitTree, knownIds);
    if (!w.splitTree && knownIds.size > 0) {
      w.splitTree = buildPresetTree('even-horizontal', [...knownIds]);
    }
  }
  if (!w.hasOwnProperty('focusPaneId')) w.focusPaneId = null;
}

// ===================================================================
// SELECTION
// ===================================================================

let selected = null;

function selectNode(type, sid, wid, pid) {
  selected = { type, sessionId: sid, windowId: wid || null, paneId: pid || null };
  renderTree();
  renderPreview();
}

function isSelected(type, sid, wid, pid) {
  if (!selected || selected.type !== type || selected.sessionId !== sid) return false;
  if (wid && selected.windowId !== wid) return false;
  if (pid && selected.paneId !== pid) return false;
  return true;
}

// ===================================================================
// LOOKUPS
// ===================================================================

function getSession(sid) { return workspace.sessions.find(s => s.id === sid); }
function getWindow(sid, wid) { const s = getSession(sid); return s && s.windows.find(w => w.id === wid); }
function getPane(sid, wid, pid) { const w = getWindow(sid, wid); return w && w.panes.find(p => p.id === pid); }

// ===================================================================
// MUTATIONS
// ===================================================================

function addSession() {
  const s = newSession('session');
  workspace.sessions.push(s);
  selectNode('session', s.id);
  startRename('session', s.id);
  save();
}

function deleteSession(sid) {
  const gone = getSession(sid); if (!gone) return;
  rememberForUndo(`session "${gone.name}"`);
  workspace.sessions = workspace.sessions.filter(s => s.id !== sid);
  if (selected && selected.sessionId === sid) selected = null;
  renderTree(); renderPreview(); save();
}

function addWindow(sid) {
  const s = getSession(sid); if (!s) return;
  const w = newWindow('window');
  s.windows.push(w);
  selectNode('window', sid, w.id);
  startRename('window', sid, w.id);
  save();
}

function deleteWindow(sid, wid) {
  const s = getSession(sid); if (!s) return;
  const gone = getWindow(sid, wid); if (!gone) return;
  rememberForUndo(`window "${gone.name}"`);
  s.windows = s.windows.filter(w => w.id !== wid);
  if (selected && selected.windowId === wid) selected = { type:'session', sessionId:sid, windowId:null, paneId:null };
  renderTree(); renderPreview(); save();
}

function addPane(sid, wid) {
  const w = getWindow(sid, wid); if (!w) return;
  const p = newPane('pane');
  w.panes.push(p);
  w.splitTree = appendPaneToTree(w.splitTree, p.id);
  selectNode('pane', sid, wid, p.id);
  startRename('pane', sid, wid, p.id);
  save();
}

function deletePane(sid, wid, pid) {
  const w = getWindow(sid, wid); if (!w) return;
  if (w.panes.length <= 1) return;
  const gone = getPane(sid, wid, pid); if (!gone) return;
  rememberForUndo(`pane "${gone.name}"`);
  w.panes = w.panes.filter(p => p.id !== pid);
  w.splitTree = removePaneFromTree(w.splitTree, pid);
  if (w.focusPaneId === pid) w.focusPaneId = null;
  if (selected && selected.paneId === pid) selected = { type:'window', sessionId:sid, windowId:wid, paneId:null };
  renderTree(); renderPreview(); save();
}

function toggleCollapse(type, sid, wid) {
  if (type === 'session') { const s = getSession(sid); if (s) s.collapsed = !s.collapsed; }
  else { const w = getWindow(sid, wid); if (w) w.collapsed = !w.collapsed; }
  renderTree();
}

function applyPreset(sid, wid, preset) {
  const w = getWindow(sid, wid); if (!w) return;
  w.splitTree = buildPresetTree(preset, w.panes.map(p => p.id));
  renderPreview(); save();
}

function toggleFocusPane(sid, wid, pid) {
  const w = getWindow(sid, wid); if (!w) return;
  w.focusPaneId = w.focusPaneId === pid ? null : pid;
  renderTree(); renderPreview(); save();
}

function toggleFocusWindow(sid, wid) {
  const s = getSession(sid); if (!s) return;
  s.focusWindowId = s.focusWindowId === wid ? null : wid;
  renderTree(); save();
}

// ===================================================================
// UNDO (deletes)
// ===================================================================

// Deleting never asks for confirmation; instead the last delete can be
// undone (bottom-bar "Undo" button or Ctrl+Z) until the next change is
// made or the offer times out.
let undoState = null;
const UNDO_MS = 15000;

function rememberForUndo(label) {
  if (undoState) clearTimeout(undoState.timer);
  undoState = {
    label, armed: false,
    snapshot: JSON.stringify(workspace),
    selected: selected ? { ...selected } : null,
    timer: setTimeout(clearUndo, UNDO_MS)
  };
  renderUndo();
}

function clearUndo() {
  if (undoState) clearTimeout(undoState.timer);
  undoState = null;
  renderUndo();
}

function undoDelete() {
  if (!undoState) return;
  workspace = JSON.parse(undoState.snapshot);
  selected = undoState.selected;
  renaming = null;
  clearUndo();
  renderTree(); renderPreview(); save();
}

function renderUndo() {
  const el = document.getElementById('undo-toast');
  if (!el) return;
  el.classList.toggle('hidden', !undoState);
  if (undoState) el.querySelector('.undo-label').textContent = `Deleted ${undoState.label}`;
}

// ===================================================================
// RENAME
// ===================================================================

let renaming = null;

// `where` = 'preview' edits a pane's name inside its box in the layout
// preview; anything else edits in the tree.
function startRename(type, sid, wid, pid, where) {
  renaming = { type, sessionId: sid, windowId: wid || null, paneId: pid || null, where: where || 'tree' };
  renderTree();
  if (where === 'preview') renderPreview();
  requestAnimationFrame(() => {
    const input = document.querySelector('.rename-input');
    if (input) { input.focus(); input.select(); }
  });
}

function commitRename(value) {
  if (!renaming) return;
  const { type, sessionId: sid, windowId: wid, paneId: pid } = renaming;
  const v = value.trim();
  if (v) {
    if (type === 'session') { const s = getSession(sid); if (s) s.name = v; }
    else if (type === 'window') { const w = getWindow(sid, wid); if (w) w.name = v; }
    else if (type === 'pane') { const p = getPane(sid, wid, pid); if (p) p.name = v; }
  }
  renaming = null;
  renderTree(); renderPreview(); save();
}

function cancelRename() {
  const inPreview = renaming && renaming.where === 'preview';
  renaming = null;
  renderTree();
  if (inPreview) renderPreview();
}

// ===================================================================
// COMMANDS
// ===================================================================

function addCommand(sid, wid, pid) {
  const p = getPane(sid, wid, pid); if (!p) return;
  p.commands.push('');
  renderPreview(); renderTree(); save();
  requestAnimationFrame(() => {
    const inputs = document.querySelectorAll('.cmd-field');
    if (inputs.length) inputs[inputs.length - 1].focus();
  });
}

function removeCommand(sid, wid, pid, idx) {
  const p = getPane(sid, wid, pid); if (!p) return;
  p.commands.splice(idx, 1);
  renderPreview(); renderTree(); save();
}

function updateCommand(sid, wid, pid, idx, value) {
  const p = getPane(sid, wid, pid); if (!p) return;
  p.commands[idx] = value;
  save();
  const box = document.querySelector(`.pane-box[data-pid="${pid}"]`);
  if (box) {
    const cmdsEl = box.querySelector('.pane-box-cmds');
    if (cmdsEl) {
      cmdsEl.innerHTML = '';
      p.commands.filter(c => c).forEach(c => {
        const d = document.createElement('div');
        d.className = 'pane-box-cmd'; d.textContent = c;
        cmdsEl.appendChild(d);
      });
    }
  }
  const hint = document.querySelector(`[data-pane-hint="${pid}"]`);
  if (hint) hint.textContent = p.commands[0] || '';
  updateStatus();
}

function updatePaneName(sid, wid, pid, value) {
  const p = getPane(sid, wid, pid); if (!p) return;
  const v = value.trim();
  if (v) p.name = v;
  save();
  const box = document.querySelector(`.pane-box[data-pid="${pid}"]`);
  if (box) {
    const nameEl = box.querySelector('.pane-box-name');
    if (nameEl) nameEl.textContent = p.name;
  }
  renderTree();
}

// ===================================================================
// TREE RENDER
// ===================================================================

function makeBtn(text, title, extraClass, onClick) {
  const b = document.createElement('button');
  b.className = 'node-btn' + (extraClass ? ' ' + extraClass : '');
  b.textContent = text; b.title = title;
  b.onclick = (e) => { e.stopPropagation(); onClick(); };
  return b;
}

function makeRenameInput(value, onCommit, onCancel) {
  const input = document.createElement('input');
  input.className = 'rename-input';
  input.value = value;
  input.onkeydown = (e) => {
    if (e.key === 'Enter') onCommit(e.target.value);
    if (e.key === 'Escape') onCancel();
    e.stopPropagation();
  };
  // A re-render removes the input; some browsers then fire blur on it.
  input.onblur = (e) => { if (input.isConnected) onCommit(e.target.value); };
  input.onclick = (e) => e.stopPropagation();
  return input;
}

function renderTree() {
  const container = document.getElementById('tree-scroll');
  const frag = document.createDocumentFragment();

  workspace.sessions.forEach(session => {
    const color = SESSION_COLORS[session.colorIndex % SESSION_COLORS.length];
    const selSession = isSelected('session', session.id);
    const renamingSession = renaming && renaming.type === 'session' && renaming.sessionId === session.id;

    const row = document.createElement('div');
    row.className = 'tree-node indent-1' + (selSession ? ' selected' : '');

    const colBtn = document.createElement('button');
    colBtn.className = 'collapse-btn' + (session.collapsed ? ' collapsed' : '');
    colBtn.textContent = '\u25BC';
    colBtn.onclick = (e) => { e.stopPropagation(); toggleCollapse('session', session.id); };
    row.appendChild(colBtn);

    const dot = document.createElement('span');
    dot.className = 'session-dot'; dot.style.background = color;
    row.appendChild(dot);

    if (renamingSession) {
      row.appendChild(makeRenameInput(session.name, v => commitRename(v), cancelRename));
    } else {
      const label = document.createElement('span');
      label.className = 'node-label'; label.textContent = session.name;
      row.appendChild(label);

      const acts = document.createElement('div');
      acts.className = 'node-actions';
      acts.append(
        makeBtn('+W', 'Add window', '', () => addWindow(session.id)),
        makeBtn('\u270E', 'Rename (F2)', '', () => startRename('session', session.id)),
        makeBtn('\u2715', 'Delete session', 'danger', () => deleteSession(session.id))
      );
      row.appendChild(acts);
      row.onclick = () => selectNode('session', session.id);
      row.ondblclick = (e) => { e.stopPropagation(); startRename('session', session.id); };
    }
    frag.appendChild(row);

    if (session.collapsed) return;

    session.windows.forEach((win, wi) => {
      const selWin = isSelected('window', session.id, win.id);
      const renamingWin = renaming && renaming.type === 'window' && renaming.windowId === win.id;
      const isWinFocus = session.focusWindowId === win.id;

      const wrow = document.createElement('div');
      wrow.className = 'tree-node indent-2' + (selWin ? ' selected' : '');

      const wcolBtn = document.createElement('button');
      wcolBtn.className = 'collapse-btn' + (win.collapsed ? ' collapsed' : '');
      wcolBtn.textContent = '\u25BC';
      wcolBtn.onclick = (e) => { e.stopPropagation(); toggleCollapse('window', session.id, win.id); };
      wrow.appendChild(wcolBtn);

      const wicon = document.createElement('span');
      wicon.className = 'node-icon'; wicon.textContent = `[${wi}]`;
      wrow.appendChild(wicon);

      // Focus window marker (always visible if set)
      const winFocusMark = document.createElement('span');
      winFocusMark.className = 'pane-focus-mark';
      winFocusMark.textContent = isWinFocus ? '\u25B6' : '';
      winFocusMark.title = isWinFocus ? 'Focus window' : '';
      wrow.appendChild(winFocusMark);

      if (renamingWin) {
        wrow.appendChild(makeRenameInput(win.name, v => commitRename(v), cancelRename));
      } else {
        const label = document.createElement('span');
        label.className = 'node-label'; label.textContent = win.name;
        wrow.appendChild(label);

        const acts = document.createElement('div');
        acts.className = 'node-actions';
        acts.append(
          makeBtn('\u25B6', isWinFocus ? 'Unset focus window' : 'Set as focus window',
            isWinFocus ? 'active' : '',
            () => toggleFocusWindow(session.id, win.id)),
          makeBtn('+P', 'Add pane', '', () => addPane(session.id, win.id)),
          makeBtn('\u270E', 'Rename (F2)', '', () => startRename('window', session.id, win.id)),
          makeBtn('\u2715', 'Delete window', 'danger', () => deleteWindow(session.id, win.id))
        );
        wrow.appendChild(acts);
        wrow.onclick = () => selectNode('window', session.id, win.id);
        wrow.ondblclick = (e) => { e.stopPropagation(); startRename('window', session.id, win.id); };
      }
      frag.appendChild(wrow);

      if (win.collapsed) return;

      win.panes.forEach((pane, pi) => {
        const selPane = isSelected('pane', session.id, win.id, pane.id);
        const renamingPane = renaming && renaming.type === 'pane' && renaming.paneId === pane.id && renaming.where !== 'preview';
        const isFocus = win.focusPaneId === pane.id;

        const prow = document.createElement('div');
        prow.className = 'tree-node indent-3' + (selPane ? ' selected' : '');

        const picon = document.createElement('span');
        picon.className = 'node-icon'; picon.textContent = pi;
        prow.appendChild(picon);

        // Focus marker (always visible if set)
        const focusMark = document.createElement('span');
        focusMark.className = 'pane-focus-mark';
        focusMark.textContent = isFocus ? '\u25B6' : '';
        focusMark.title = isFocus ? 'Focus pane' : '';
        prow.appendChild(focusMark);

        const cdot = document.createElement('span');
        cdot.style.cssText = `width:5px;height:5px;border-radius:50%;background:${pane.commands.length ? '#4ec9b0' : '#444'};flex-shrink:0`;
        prow.appendChild(cdot);

        if (renamingPane) {
          prow.appendChild(makeRenameInput(pane.name, v => commitRename(v), cancelRename));
        } else {
          const label = document.createElement('span');
          label.className = 'node-label'; label.textContent = pane.name;
          prow.appendChild(label);

          const hint = document.createElement('span');
          hint.style.cssText = 'color:#555;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:70px';
          hint.textContent = pane.commands[0] || '';
          hint.dataset.paneHint = pane.id;
          prow.appendChild(hint);

          const acts = document.createElement('div');
          acts.className = 'node-actions';
          const focusBtn = makeBtn('\u25B6', isFocus ? 'Unset focus pane' : 'Set as focus pane',
            isFocus ? 'active' : '',
            () => toggleFocusPane(session.id, win.id, pane.id));
          acts.append(
            focusBtn,
            makeBtn('\u270E', 'Rename (F2)', '', () => startRename('pane', session.id, win.id, pane.id)),
            makeBtn('\u2715', 'Delete pane', 'danger', () => deletePane(session.id, win.id, pane.id))
          );
          prow.appendChild(acts);
          prow.onclick = () => selectNode('pane', session.id, win.id, pane.id);
          prow.ondblclick = (e) => { e.stopPropagation(); startRename('pane', session.id, win.id, pane.id); };
        }
        frag.appendChild(prow);
      });
    });
  });

  container.innerHTML = '';
  container.appendChild(frag);
  updateStatus();
}

// ===================================================================
// PREVIEW — SPLIT TREE RENDERER
// ===================================================================

// Divider drag state
let divDrag = null;

// Pane swap state
let swapState = null;

// Corner drag state (Blender-style pane split)
let cornerDrag = null;

// Swallows the click that follows the mouseup ending a drag gesture. The
// listener is dropped on the next tick: if the browser fires no click
// (the pressed element was re-rendered away), it must not eat a later one.
function eatNextClick() {
  const eat = (e) => { e.stopPropagation(); e.preventDefault(); };
  document.addEventListener('click', eat, true);
  setTimeout(() => document.removeEventListener('click', eat, true), 0);
}

// Edge drag state: press an outer edge of the stage to add a pane spanning
// the window's full width/height. A plain click gives it a default share,
// dragging inward sets the share.
let edgeDrag = null;
const EDGE_DEFAULT_SIZE = 0.25;

function edgeSizeFromEvent(d, e) {
  const r = d.stageEl.getBoundingClientRect();
  const f = d.side === 'left'  ? (e.clientX - r.left) / r.width
          : d.side === 'right' ? (r.right - e.clientX) / r.width
          : d.side === 'top'   ? (e.clientY - r.top) / r.height
          :                      (r.bottom - e.clientY) / r.height;
  return Math.max(0.1, Math.min(0.9, f));
}

function showEdgePreview(d) {
  let el = d.stageEl.querySelector('.edge-preview');
  if (!el) {
    el = document.createElement('div');
    el.className = 'edge-preview';
    d.stageEl.appendChild(el);
  }
  const pct = d.size * 100;
  el.style.cssText = {
    left:   `left:0;top:0;bottom:0;width:${pct}%;`,
    right:  `right:0;top:0;bottom:0;width:${pct}%;`,
    top:    `top:0;left:0;right:0;height:${pct}%;`,
    bottom: `bottom:0;left:0;right:0;height:${pct}%;`
  }[d.side];
}

// Wraps the whole split tree: the new pane takes `size` of the window on `side`.
function splitWindowEdge(sid, wid, side, size) {
  const w = getWindow(sid, wid); if (!w || !w.splitTree) return;
  const p = newPane('pane');
  w.panes.push(p);
  const dir = (side === 'left' || side === 'right') ? 'h' : 'v';
  w.splitTree = (side === 'left' || side === 'top')
    ? mkSplit(dir, size, mkPane(p.id), w.splitTree)
    : mkSplit(dir, 1 - size, w.splitTree, mkPane(p.id));
  selectNode('pane', sid, wid, p.id);
  save();
  requestAnimationFrame(() => startRename('pane', sid, wid, p.id, 'preview'));
}

document.addEventListener('mousemove', (e) => {
  if (divDrag) {
    const { node, dir, stageRect, span, startRatio, startX, startY, renderFn } = divDrag;
    const delta = dir === 'h'
      ? (e.clientX - startX) / (stageRect.width * span)
      : (e.clientY - startY) / (stageRect.height * span);
    node.ratio = Math.max(0.08, Math.min(0.92, startRatio + delta));
    renderFn();
    return;
  }
  if (swapState && swapState.active) {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const tb = el && el.closest && el.closest('.pane-box');
    const tpid = tb ? tb.dataset.pid : null;
    document.querySelectorAll('.swap-hover').forEach(b => b.classList.remove('swap-hover'));
    if (tpid && tpid !== swapState.pid && getPane(swapState.sid, swapState.wid, tpid)) {
      tb.classList.add('swap-hover');
    }
    return;
  }
  if (edgeDrag) {
    const dx = e.clientX - edgeDrag.startX;
    const dy = e.clientY - edgeDrag.startY;
    if (!edgeDrag.moved && Math.sqrt(dx * dx + dy * dy) < 5) return;
    edgeDrag.moved = true;
    edgeDrag.size = edgeSizeFromEvent(edgeDrag, e);
    showEdgePreview(edgeDrag);
    return;
  }
  if (cornerDrag) {
    const dx = e.clientX - cornerDrag.startX;
    const dy = e.clientY - cornerDrag.startY;
    if (Math.sqrt(dx * dx + dy * dy) < 5) return;
    if (!cornerDrag.confirmed) {
      cornerDrag.confirmed = true;
      cornerDrag.dir = Math.abs(dx) >= Math.abs(dy) ? 'h' : 'v';
      document.body.classList.add('corner-drag-active');
    }
    const sr = cornerDrag.stageEl.getBoundingClientRect();
    const { px0, py0, px1, py1, dir } = cornerDrag;
    let ratio;
    if (dir === 'h') {
      const paneW = (px1 - px0) / 100 * sr.width;
      ratio = Math.max(0.1, Math.min(0.9, (e.clientX - sr.left - px0 / 100 * sr.width) / paneW));
    } else {
      const paneH = (py1 - py0) / 100 * sr.height;
      ratio = Math.max(0.1, Math.min(0.9, (e.clientY - sr.top - py0 / 100 * sr.height) / paneH));
    }
    cornerDrag.ratio = ratio;
    let preview = cornerDrag.stageEl.querySelector('.split-preview');
    if (!preview) {
      preview = document.createElement('div');
      cornerDrag.stageEl.appendChild(preview);
    }
    if (dir === 'h') {
      const x = px0 + (px1 - px0) * ratio;
      preview.className = 'split-preview h';
      preview.style.cssText = `left:${x}%;top:${py0}%;width:2px;height:${py1 - py0}%;`;
    } else {
      const y = py0 + (py1 - py0) * ratio;
      preview.className = 'split-preview v';
      preview.style.cssText = `top:${y}%;left:${px0}%;height:2px;width:${px1 - px0}%;`;
    }
  }
});

document.addEventListener('mouseup', (e) => {
  if (divDrag) {
    if (divDrag.divEl) divDrag.divEl.classList.remove('dragging');
    divDrag = null;
    save();
    return;
  }
  if (edgeDrag) {
    const { sid, wid, side, size, stageEl } = edgeDrag;
    edgeDrag = null;
    document.body.classList.remove('corner-drag-active');
    const preview = stageEl.querySelector('.edge-preview');
    if (preview) preview.remove();
    eatNextClick();
    splitWindowEdge(sid, wid, side, size);
    return;
  }
  if (cornerDrag) {
    const { sid, wid, pid, dir, ratio, confirmed, stageEl } = cornerDrag;
    cornerDrag = null;
    document.body.classList.remove('corner-drag-active');
    const preview = stageEl.querySelector('.split-preview');
    if (preview) preview.remove();
    if (confirmed && ratio !== undefined) {
      const w = getWindow(sid, wid); if (!w) return;
      const p = newPane('pane');
      w.panes.push(p);
      w.splitTree = splitPaneInTree(w.splitTree, pid, dir, p.id, ratio);
      eatNextClick();
      selectNode('pane', sid, wid, p.id);
      save();
      requestAnimationFrame(() => startRename('pane', sid, wid, p.id, 'preview'));
    }
    return;
  }
  if (swapState) {
    clearTimeout(swapState.holdTimer);
    if (swapState.active) {
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const tb = el && el.closest && el.closest('.pane-box');
      const tpid = tb ? tb.dataset.pid : null;
      const { sid, wid, pid } = swapState;
      swapState = null;
      document.body.classList.remove('swap-cursor');
      eatNextClick();
      if (tpid && tpid !== pid && getPane(sid, wid, tpid)) {
        swapPanes(sid, wid, pid, tpid);
      } else {
        renderPreview();
      }
    } else {
      swapState = null;
    }
  }
});

function renderNode(node, x0, y0, x1, y1, stageEl, panes, activePid, focusPid, sid, wid, renderFn) {
  if (node.type === 'pane') {
    const pane = panes.find(p => p.id === node.paneId);
    if (!pane) return;

    const box = document.createElement('div');
    box.className = 'pane-box' + (pane.id === activePid ? ' active' : '');
    box.dataset.pid = pane.id;
    box.style.cssText = `left:${x0}%;top:${y0}%;width:${x1-x0}%;height:${y1-y0}%;`;

    const top = document.createElement('div');
    top.className = 'pane-box-top';
    const num = document.createElement('span');
    num.className = 'pane-box-num'; num.textContent = panes.indexOf(pane);
    top.appendChild(num);

    const renamingHere = renaming && renaming.type === 'pane' &&
      renaming.paneId === pane.id && renaming.where === 'preview';
    if (renamingHere) {
      const input = makeRenameInput(pane.name, v => commitRename(v), cancelRename);
      input.addEventListener('mousedown', (e) => e.stopPropagation());
      top.appendChild(input);
    } else {
      const name = document.createElement('span');
      name.className = 'pane-box-name'; name.textContent = pane.name;
      name.title = 'Double-click to rename';
      name.ondblclick = (e) => { e.stopPropagation(); startRename('pane', sid, wid, pane.id, 'preview'); };
      top.appendChild(name);

      // Pane actions: shown on hover / selection; the focus marker stays visible when set
      const isFocus = pane.id === focusPid;
      const acts = document.createElement('div');
      acts.className = 'pane-box-actions';
      acts.addEventListener('mousedown', (e) => e.stopPropagation());
      acts.append(
        makeBtn('\u25B6', isFocus ? 'Focus pane \u2014 click to unset' : 'Set as focus pane',
          'pane-act' + (isFocus ? ' active' : ''), () => toggleFocusPane(sid, wid, pane.id)),
        makeBtn('\u270E', 'Rename', 'pane-act', () => startRename('pane', sid, wid, pane.id, 'preview'))
      );
      if (panes.length > 1) {
        acts.appendChild(makeBtn('\u2715', 'Delete pane', 'pane-act danger', () => deletePane(sid, wid, pane.id)));
      }
      top.appendChild(acts);
    }
    box.appendChild(top);

    const cmdsEl = document.createElement('div');
    cmdsEl.className = 'pane-box-cmds';
    pane.commands.filter(c => c).forEach(c => {
      const d = document.createElement('div');
      d.className = 'pane-box-cmd'; d.textContent = c;
      cmdsEl.appendChild(d);
    });
    box.appendChild(cmdsEl);

    // Corner zones: drag from corner to split this pane
    ['tl','tr','bl','br'].forEach(pos => {
      const cz = document.createElement('div');
      cz.className = `corner-zone corner-${pos}`;
      cz.title = 'Drag to split this pane';
      cz.addEventListener('mousedown', (e) => {
        if (e.button !== 0 || divDrag) return;
        e.stopPropagation(); e.preventDefault();
        if (swapState) { clearTimeout(swapState.holdTimer); swapState = null; }
        cornerDrag = {
          sid, wid, pid: pane.id,
          startX: e.clientX, startY: e.clientY,
          dir: null, confirmed: false, ratio: undefined,
          stageEl, renderFn,
          px0: x0, py0: y0, px1: x1, py1: y1
        };
      });
      box.appendChild(cz);
    });

    box.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || divDrag) return;
      if (swapState) { clearTimeout(swapState.holdTimer); swapState = null; }
      swapState = {
        sid, wid, pid: pane.id, active: false,
        holdTimer: setTimeout(() => {
          if (swapState && swapState.pid === pane.id) {
            swapState.active = true;
            box.classList.add('swap-source');
            document.body.classList.add('swap-cursor');
          }
        }, 250)
      };
    });
    box.onclick = () => selectNode('pane', sid, wid, pane.id);
    stageEl.appendChild(box);
    return;
  }

  // Split node
  if (node.dir === 'h') {
    const mx = x0 + (x1 - x0) * node.ratio;
    renderNode(node.a, x0, y0, mx, y1, stageEl, panes, activePid, focusPid, sid, wid, renderFn);
    renderNode(node.b, mx, y0, x1, y1, stageEl, panes, activePid, focusPid, sid, wid, renderFn);

    const div = document.createElement('div');
    div.className = 'pane-divider h';
    div.style.cssText = `left:calc(${mx}% - 4px);top:${y0}%;width:8px;height:${y1-y0}%;`;
    div.addEventListener('mousedown', (e) => {
      e.preventDefault(); e.stopPropagation();
      div.classList.add('dragging');
      divDrag = { node, dir:'h', stageRect: stageEl.getBoundingClientRect(), span: (x1 - x0) / 100,
        startRatio: node.ratio, startX: e.clientX, startY: e.clientY,
        stageEl, renderFn, divEl: div };
    });
    stageEl.appendChild(div);
  } else {
    const my = y0 + (y1 - y0) * node.ratio;
    renderNode(node.a, x0, y0, x1, my, stageEl, panes, activePid, focusPid, sid, wid, renderFn);
    renderNode(node.b, x0, my, x1, y1, stageEl, panes, activePid, focusPid, sid, wid, renderFn);

    const div = document.createElement('div');
    div.className = 'pane-divider v';
    div.style.cssText = `top:calc(${my}% - 4px);left:${x0}%;height:8px;width:${x1-x0}%;`;
    div.addEventListener('mousedown', (e) => {
      e.preventDefault(); e.stopPropagation();
      div.classList.add('dragging');
      divDrag = { node, dir:'v', stageRect: stageEl.getBoundingClientRect(), span: (y1 - y0) / 100,
        startRatio: node.ratio, startX: e.clientX, startY: e.clientY,
        stageEl, renderFn, divEl: div };
    });
    stageEl.appendChild(div);
  }
}

function renderStage(stageEl, w, activePid, sid, wid) {
  stageEl.innerHTML = '';
  if (!w.splitTree) return;
  const renderFn = () => renderStage(stageEl, w, activePid, sid, wid);
  renderNode(w.splitTree, 0, 0, 100, 100, stageEl, w.panes, activePid, w.focusPaneId, sid, wid, renderFn);

  // Outer-edge zones: add a pane across the full width/height of the window
  ['left', 'right', 'top', 'bottom'].forEach(side => {
    const ez = document.createElement('div');
    ez.className = `edge-zone edge-${side}`;
    ez.title = `Click, or drag inward, to add a full-${side === 'left' || side === 'right' ? 'height' : 'width'} pane on the ${side}`;
    ez.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || divDrag) return;
      e.stopPropagation(); e.preventDefault();
      if (swapState) { clearTimeout(swapState.holdTimer); swapState = null; }
      edgeDrag = { sid, wid, side, size: EDGE_DEFAULT_SIZE, moved: false,
        startX: e.clientX, startY: e.clientY, stageEl };
      document.body.classList.add('corner-drag-active');
      showEdgePreview(edgeDrag);
    });
    stageEl.appendChild(ez);
  });
}

function renderPreview() {
  const hdr = document.getElementById('preview-header');
  const body = document.getElementById('preview-body');

  if (!selected) {
    hdr.innerHTML = '<span class="sess-label">Layout Preview</span>';
    body.innerHTML = '<div class="preview-empty">Select a window to see the layout preview</div>';
    return;
  }

  const sid = selected.sessionId;
  const s = getSession(sid);
  if (!s) return;

  let wid = selected.windowId;
  if (!wid && s.windows.length > 0) wid = s.windows[0].id;
  const w = wid ? getWindow(sid, wid) : null;

  // --- Header ---
  const hdrFrag = document.createDocumentFragment();

  const sessLbl = document.createElement('span');
  sessLbl.className = 'sess-label'; sessLbl.textContent = s.name;
  hdrFrag.appendChild(sessLbl);

  s.windows.forEach((win, wi) => {
    const tab = document.createElement('button');
    tab.className = 'win-tab' + (win.id === wid ? ' active' : '');
    tab.textContent = `[${wi}] ${win.name}`;
    tab.onclick = () => selectNode('window', sid, win.id);
    hdrFrag.appendChild(tab);
  });

  const addWBtn = document.createElement('button');
  addWBtn.className = 'btn btn-sm'; addWBtn.textContent = '+W';
  addWBtn.title = 'Add window'; addWBtn.onclick = () => addWindow(sid);
  hdrFrag.appendChild(addWBtn);

  if (w) {
    // Preset dropdown — always resets to placeholder after applying
    const layoutSel = document.createElement('select');
    layoutSel.className = 'layout-select'; layoutSel.title = 'Apply layout preset';
    const ph = document.createElement('option');
    ph.value = ''; ph.textContent = 'Preset\u2026'; ph.disabled = true; ph.selected = true;
    layoutSel.appendChild(ph);
    LAYOUTS.forEach(key => {
      const opt = document.createElement('option');
      opt.value = key; opt.textContent = key.replace(/-/g, ' ');
      layoutSel.appendChild(opt);
    });
    layoutSel.onchange = (e) => {
      if (e.target.value) applyPreset(sid, wid, e.target.value);
      e.target.value = '';
    };
    hdrFrag.appendChild(layoutSel);

    const addPBtn = document.createElement('button');
    addPBtn.className = 'btn btn-sm'; addPBtn.textContent = '+P';
    addPBtn.title = 'Add pane'; addPBtn.style.marginLeft = '4px';
    addPBtn.onclick = () => addPane(sid, wid);
    hdrFrag.appendChild(addPBtn);
  }

  hdr.innerHTML = '';
  hdr.appendChild(hdrFrag);

  // --- Body ---
  body.innerHTML = '';

  if (!w) {
    const empty = document.createElement('div');
    empty.className = 'preview-empty'; empty.textContent = 'No windows \u2014 click +W to add one';
    body.appendChild(empty);
    return;
  }

  const wrap = document.createElement('div');
  wrap.className = 'preview-stage-wrap';
  const stage = document.createElement('div');
  stage.className = 'preview-stage';
  wrap.appendChild(stage);
  body.appendChild(wrap);

  const activePid = selected.type === 'pane' && selected.windowId === wid ? selected.paneId : null;
  renderStage(stage, w, activePid, sid, wid);

  // Pane detail
  if (activePid) {
    const pane = getPane(sid, wid, activePid);
    if (pane) body.appendChild(buildPaneDetail(sid, wid, pane, w));
  }
}

function buildPaneDetail(sid, wid, pane, win) {
  const detail = document.createElement('div');
  detail.className = 'pane-detail';

  // Name row
  const nameRow = document.createElement('div');
  nameRow.className = 'detail-row';
  const nameLabel = document.createElement('span');
  nameLabel.className = 'detail-label'; nameLabel.textContent = 'name';
  const nameInput = document.createElement('input');
  nameInput.className = 'pane-name-field'; nameInput.value = pane.name;
  nameInput.placeholder = 'pane name';
  nameInput.onchange = (e) => updatePaneName(sid, wid, pane.id, e.target.value);
  nameInput.onkeydown = (e) => { if (e.key === 'Enter') e.target.blur(); e.stopPropagation(); };
  nameRow.append(nameLabel, nameInput);
  detail.appendChild(nameRow);

  // Focus row
  const focusRow = document.createElement('div');
  focusRow.className = 'detail-row';
  const focusLabel = document.createElement('span');
  focusLabel.className = 'detail-label'; focusLabel.textContent = 'focus';
  const isFocus = win && win.focusPaneId === pane.id;
  const focusBtn = document.createElement('button');
  focusBtn.className = 'btn btn-sm' + (isFocus ? ' btn-primary' : '');
  focusBtn.textContent = isFocus ? '\u25B6 Focus pane (set)' : '\u25B6 Set focus pane';
  focusBtn.title = 'This pane will be selected after the script runs';
  focusBtn.onclick = () => { if (win) toggleFocusPane(sid, wid, pane.id); };
  focusRow.append(focusLabel, focusBtn);
  detail.appendChild(focusRow);

  // Commands header
  const cmdHdr = document.createElement('div');
  cmdHdr.className = 'detail-row';
  const cmdLabel = document.createElement('span');
  cmdLabel.className = 'detail-label'; cmdLabel.textContent = 'cmds';
  const addBtn = document.createElement('button');
  addBtn.className = 'btn btn-sm'; addBtn.textContent = '+ Add';
  addBtn.onclick = () => addCommand(sid, wid, pane.id);
  cmdHdr.append(cmdLabel, addBtn);
  detail.appendChild(cmdHdr);

  // Command list
  const list = document.createElement('div');
  list.className = 'cmd-list';

  if (pane.commands.length === 0) {
    const hint = document.createElement('div');
    hint.className = 'cmd-hint'; hint.textContent = 'No commands \u2014 click \u201c+ Add\u201d';
    list.appendChild(hint);
  }

  pane.commands.forEach((cmd, ci) => {
    const row = document.createElement('div');
    row.className = 'cmd-row';
    const prompt = document.createElement('span');
    prompt.className = 'cmd-prompt'; prompt.textContent = '$';
    const input = document.createElement('input');
    input.className = 'cmd-field'; input.value = cmd; input.placeholder = 'command\u2026';
    input.oninput = (e) => updateCommand(sid, wid, pane.id, ci, e.target.value);
    input.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); addCommand(sid, wid, pane.id); }
      if (e.key === 'Backspace' && e.target.value === '') { e.preventDefault(); removeCommand(sid, wid, pane.id, ci); }
      e.stopPropagation();
    };
    const del = document.createElement('button');
    del.className = 'cmd-del'; del.textContent = '\u00D7'; del.title = 'Remove';
    del.onclick = () => removeCommand(sid, wid, pane.id, ci);
    row.append(prompt, input, del);
    list.appendChild(row);
  });

  detail.appendChild(list);
  return detail;
}

// ===================================================================
// PERSISTENCE
// ===================================================================

function save() {
  // An undo offer only survives until the next change (the first save after
  // rememberForUndo() is the delete itself).
  if (undoState) { if (undoState.armed) clearUndo(); else undoState.armed = true; }
  try { localStorage.setItem('tmux-builder', JSON.stringify(workspace)); } catch(e) {}
}

function load() {
  try {
    const raw = localStorage.getItem('tmux-builder');
    if (raw) {
      workspace = JSON.parse(raw);
      // Migrate / repair each window on load
      workspace.sessions.forEach(s => {
        if (!s.hasOwnProperty('focusWindowId')) s.focusWindowId = null;
        s.windows.forEach(w => migrateWindow(w));
      });
    }
  } catch(e) {}
}

// ===================================================================
// SPLITTER
// ===================================================================

(function() {
  const splitter = document.getElementById('splitter');
  const treePanel = document.getElementById('tree-panel');
  let dragging = false, startX = 0, startW = 0;

  splitter.addEventListener('mousedown', (e) => {
    dragging = true; startX = e.clientX; startW = treePanel.offsetWidth;
    splitter.classList.add('dragging'); e.preventDefault();
  });
  document.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    treePanel.style.width = Math.max(150, Math.min(600, startW + e.clientX - startX)) + 'px';
  });
  document.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false; splitter.classList.remove('dragging');
  });
})();

// ===================================================================
// KEYBOARD SHORTCUTS
// ===================================================================

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!document.getElementById('modal-overlay').classList.contains('hidden')) {
      closeModal(); return;
    }
  }
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && undoState) {
    e.preventDefault(); undoDelete(); return;
  }
  if (!selected) return;

  const { type, sessionId: sid, windowId: wid, paneId: pid } = selected;

  if (e.key === 'F2') {
    e.preventDefault();
    startRename(type, sid, wid, pid);
  }

  if (e.key === 'Delete') {
    e.preventDefault();
    if (type === 'session') deleteSession(sid);
    else if (type === 'window') deleteWindow(sid, wid);
    else if (type === 'pane') deletePane(sid, wid, pid);
  }
});

// ===================================================================
// STATUS
// ===================================================================

function updateStatus() {
  const total = workspace.sessions.reduce((n, s) => n + s.windows.reduce((m, w) => m + w.panes.length, 0), 0);
  document.getElementById('status-text').textContent =
    `${workspace.sessions.length} session${workspace.sessions.length !== 1 ? 's' : ''} \u00B7 ${total} pane${total !== 1 ? 's' : ''}  |  F2 rename \u00B7 Del delete (Ctrl+Z undo) \u00B7 hold pane: swap \u00B7 drag corner: split \u00B7 outer edge: full-size pane`;
}

// ===================================================================
// SCRIPT GENERATION
// ===================================================================

function shq(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'"; }

// tmux silently replaces '.' and ':' in session names, so do it up front
// to keep the has-session guard and the attach target in sync.
function tmuxSessionName(s) { return String(s).replace(/[.:]/g, '_'); }

const PANE_ID_FMT = `-P -F '#{pane_id}'`;

// Emits the commands that build one window. Panes are addressed through
// their unique pane id (%N), captured in a shell variable when the pane is
// created. Pane *indexes* can't be used: tmux renumbers them by position
// after every split, and they depend on the user's base-index settings.
function genWindowBlock(win, wi, indent, isFirst) {
  const I = indent;
  const lines = [`${I}# Window ${wi}: ${win.name}`];
  const paneVar = {};
  let n = 0;
  const nextVar = () => `W${wi}P${n++}`;

  const rootVar = nextVar();
  lines.push(isFirst
    ? `${I}${rootVar}=$(tmux new-session -d -s "$SESSION" -n ${shq(win.name)} -x "$COLS" -y "$ROWS" ${PANE_ID_FMT})`
    : `${I}${rootVar}=$(tmux new-window -d -t "=$SESSION:" -n ${shq(win.name)} ${PANE_ID_FMT})`);

  // Pre-order: when a split node is visited, the pane held in `curVar`
  // still covers the node's whole area, so the new pane (side b) takes
  // (1 - ratio) of it. `-p` is used rather than `-l N%` because it also
  // works on tmux < 3.1.
  (function traverse(node, curVar) {
    if (!node) return;
    if (node.type === 'pane') { paneVar[node.paneId] = curVar; return; }
    const newVar = nextVar();
    const pct = Math.max(1, Math.min(99, Math.round((1 - node.ratio) * 100)));
    const flag = node.dir === 'h' ? '-h' : '-v';
    lines.push(`${I}${newVar}=$(tmux split-window -d ${flag} -p ${pct} -t "$${curVar}" ${PANE_ID_FMT})`);
    traverse(node.a, curVar);
    traverse(node.b, newVar);
  })(win.splitTree, rootVar);

  // Commands are returned separately: the session block emits them after
  // every window is built, which gives the shells time to start.
  const keys = [];
  win.panes.forEach(pane => {
    const v = paneVar[pane.id];
    if (!v) return;
    pane.commands.filter(c => c.trim()).forEach((cmd, ci) => {
      // Small pause between commands typed into the same pane.
      if (ci > 0) keys.push(`${I}sleep 0.1`);
      // tmux treats a trailing ';' in an argument as its own command
      // separator unless it is escaped.
      keys.push(`${I}run "$${v}" ${shq(cmd.replace(/;$/, '\\;'))}`);
    });
  });

  if (win.focusPaneId && paneVar[win.focusPaneId]) {
    lines.push(`${I}tmux select-pane -t "$${paneVar[win.focusPaneId]}"`);
  }
  return { lines, keys };
}

function generateSessionBlock(session, indent) {
  const I = indent || '';
  const lines = [];

  if (session.windows.length === 0) {
    lines.push(`${I}tmux new-session -d -s "$SESSION" -x "$COLS" -y "$ROWS"`);
    return lines.join('\n');
  }

  const keys = [];
  session.windows.forEach((win, wi) => {
    const block = genWindowBlock(win, wi, I, wi === 0);
    block.lines.forEach(l => lines.push(l));
    block.keys.forEach(l => keys.push(l));
    lines.push('');
  });

  if (keys.length) {
    lines.push(`${I}# Commands`);
    keys.forEach(l => lines.push(l));
    lines.push('');
  }

  const focusWi = Math.max(0, session.windows.findIndex(w => w.id === session.focusWindowId));
  lines.push(`${I}tmux select-window -t "$W${focusWi}P0"`);
  return lines.join('\n');
}

function generateScript(sessions) {
  const date = new Date().toISOString().slice(0, 10);
  const lines = [
    '#!/usr/bin/env bash', '# Generated by tmux builder', `# Date: ${date}`, '',
    '# Sessions are built detached at the size of the current terminal, so the',
    '# split percentages below still hold once attached.',
    'if [ -n "$TMUX" ]; then',
    `  read -r COLS ROWS <<< "$(tmux display-message -p '#{window_width} #{window_height}')"`,
    'else',
    '  # one row is taken by the tmux status line',
    '  COLS=$(tput cols 2>/dev/null); ROWS=$(( $(tput lines 2>/dev/null) - 1 ))',
    'fi',
    '[ "${COLS:-0}" -gt 0 ] || COLS=200; [ "${ROWS:-0}" -gt 0 ] || ROWS=50',
    '',
    'attach() {',
    '  if [ -n "$TMUX" ]; then tmux switch-client -t "=$1"; else tmux attach-session -t "=$1"; fi',
    '}',
    '',
    '# Types a command into a pane, then presses Enter. -l sends the text',
    '# literally, so a command such as "Up" is not taken for a key name.',
    'run() { tmux send-keys -t "$1" -l -- "$2"; tmux send-keys -t "$1" Enter; }',
    ''
  ];

  if (sessions.length === 1) {
    const s = sessions[0];
    lines.push(`SESSION=${shq(tmuxSessionName(s.name))}`, '');
    lines.push(`if tmux has-session -t "=$SESSION" 2>/dev/null; then`);
    lines.push(`  echo "Session '$SESSION' already exists. Attaching..."`, `  sleep 1.5`);
    lines.push(`  attach "$SESSION"`, `  exit`, `fi`, '');
    lines.push(generateSessionBlock(s, ''), '');
    lines.push(`attach "$SESSION"`);
  } else {
    sessions.forEach(s => {
      lines.push(`# ${'='.repeat(60)}`, `# Session: ${s.name}`, `# ${'='.repeat(60)}`);
      lines.push(`SESSION=${shq(tmuxSessionName(s.name))}`, '');
      lines.push(`if ! tmux has-session -t "=$SESSION" 2>/dev/null; then`);
      lines.push(generateSessionBlock(s, '  '), `fi`, '');
    });
    lines.push(`attach ${shq(tmuxSessionName(sessions[0].name))}`);
  }

  return lines.join('\n') + '\n';
}

// ===================================================================
// MODAL
// ===================================================================

function showModal(title, bodyEl, footerBtns) {
  document.getElementById('modal-title').textContent = title;
  const mb = document.getElementById('modal-body');
  mb.innerHTML = ''; mb.appendChild(bodyEl);
  const mf = document.getElementById('modal-ft');
  mf.innerHTML = '';
  footerBtns.forEach(b => mf.appendChild(b));
  const closeBtn = document.createElement('button');
  closeBtn.className = 'btn'; closeBtn.textContent = 'Close'; closeBtn.onclick = closeModal;
  mf.appendChild(closeBtn);
  document.getElementById('modal-overlay').classList.remove('hidden');
}

function closeModal() { document.getElementById('modal-overlay').classList.add('hidden'); }

function handleOverlayClick(e) {
  if (e.target === document.getElementById('modal-overlay')) closeModal();
}

function makeScriptView(script) {
  const pre = document.createElement('pre');
  pre.className = 'script-out'; pre.textContent = script; return pre;
}

function makeCopyBtn(getScript) {
  const btn = document.createElement('button');
  btn.className = 'btn btn-primary'; btn.textContent = 'Copy';
  btn.onclick = () => {
    navigator.clipboard.writeText(getScript()).then(() => {
      btn.textContent = 'Copied!'; setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
    });
  };
  return btn;
}

function makeDownloadBtn(getScript, filename) {
  const btn = document.createElement('button');
  btn.className = 'btn'; btn.textContent = 'Download .sh';
  btn.onclick = () => {
    const blob = new Blob([getScript()], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename || 'tmux-startup.sh'; a.click();
    URL.revokeObjectURL(url);
  };
  return btn;
}

// ===================================================================
// EXPORT
// ===================================================================

function exportSelected() {
  if (!selected) { alert('Select a session (or any node within one) first.'); return; }
  const s = getSession(selected.sessionId); if (!s) return;
  const script = generateScript([s]);
  const fname = s.name.replace(/[^a-z0-9_-]/gi, '-').toLowerCase() + '.sh';
  const pre = makeScriptView(script);
  showModal(`Export: ${s.name}`, pre,
    [makeCopyBtn(() => pre.textContent), makeDownloadBtn(() => pre.textContent, fname)]);
}

function openExportMulti() {
  if (workspace.sessions.length === 0) { alert('No sessions to export.'); return; }

  const wrap = document.createElement('div');
  const pickList = document.createElement('div');
  pickList.className = 'session-pick-list';

  const checks = workspace.sessions.map(s => {
    const row = document.createElement('label');
    row.className = 'session-pick-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = true; cb.dataset.sid = s.id;
    const dot = document.createElement('span');
    dot.className = 'session-pick-dot';
    dot.style.background = SESSION_COLORS[s.colorIndex % SESSION_COLORS.length];
    const lbl = document.createElement('span');
    lbl.textContent = `${s.name}  (${s.windows.length} window${s.windows.length !== 1 ? 's' : ''})`;
    row.append(cb, dot, lbl);
    pickList.appendChild(row);
    return cb;
  });
  wrap.appendChild(pickList);

  const pre = document.createElement('pre');
  pre.className = 'script-out';

  const refresh = () => {
    const chosen = workspace.sessions.filter(s => checks.find(c => c.dataset.sid === s.id && c.checked));
    pre.textContent = chosen.length === 0 ? '# No sessions selected' : generateScript(chosen);
  };
  checks.forEach(cb => { cb.onchange = refresh; });
  refresh();
  wrap.appendChild(pre);

  showModal('Export Multiple Sessions', wrap,
    [makeCopyBtn(() => pre.textContent), makeDownloadBtn(() => pre.textContent, 'tmux-startup.sh')]);
}

// ===================================================================
// INIT
// ===================================================================
load();
renderTree();
renderPreview();
