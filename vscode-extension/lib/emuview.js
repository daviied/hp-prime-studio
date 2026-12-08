'use strict';
// The Emulator panel: shows the Virtual Calculator window inside VS Code and
// sends clicks and keys back to it. tools/winview.ps1 does the capture on the
// machine the extension runs on, so through a tunnel the calculator runs on
// the server and is used from the client.

const vscode = require('vscode');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

let panel = null;
let helper = null;

function startHelper(toolPath, onMessage, log) {
  const child = spawn('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', toolPath],
    { windowsHide: true });
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString();
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      try { if (line) onMessage(JSON.parse(line)); } catch (_) { /* partial line */ }
    }
  });
  child.stderr.on('data', (d) => log(`emulator view: ${d.toString().trim()}`));
  child.on('exit', (code) => {
    if (helper === child) helper = null;
    if (code) log(`emulator view helper stopped (exit ${code})`);
  });
  return child;
}

function send(msg) {
  if (helper && helper.stdin.writable) helper.stdin.write(JSON.stringify(msg) + '\n');
}

// Open (or reveal) the panel. `onStart` launches the emulator.
function show(extensionPath, { log, onStart }) {
  if (process.platform !== 'win32') {
    vscode.window.showErrorMessage('The Emulator panel needs the extension to run on Windows (local, or a Windows tunnel host).');
    return;
  }
  if (panel) {
    panel.reveal(undefined, true);
    return;
  }
  panel = vscode.window.createWebviewPanel('hpprime.emulator', 'HP Prime Emulator',
    { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
    { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] });
  panel.iconPath = vscode.Uri.file(path.join(extensionPath, 'media', 'prime.svg'));
  panel.webview.html = html(crypto.randomBytes(16).toString('base64'));

  const toolPath = path.join(extensionPath, 'tools', 'winview.ps1');
  const ensureHelper = () => {
    if (!helper) helper = startHelper(toolPath, (m) => panel && panel.webview.postMessage(m), log);
  };
  ensureHelper();

  panel.webview.onDidReceiveMessage((m) => {
    if (m.t === 'start') onStart();
    else if (m.t === 'refresh') { ensureHelper(); send({ t: 'refresh' }); }
    else if (m.t === 'mouse' || m.t === 'key' || m.t === 'char') { ensureHelper(); send(m); }
  });
  panel.onDidChangeViewState(() => send({ t: panel && panel.visible ? 'resume' : 'pause' }));
  panel.onDidDispose(() => {
    panel = null;
    if (helper) { helper.stdin.end(); helper.kill(); helper = null; }
  });
}

function dispose() {
  if (panel) panel.dispose();
}

function html(nonce) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
  html, body { height: 100%; margin: 0; }
  body { display: flex; flex-direction: column; background: var(--vscode-editor-background); color: var(--vscode-foreground); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); }
  #bar { display: flex; gap: 8px; align-items: center; padding: 6px 10px; border-bottom: 1px solid var(--vscode-panel-border, transparent); }
  #status { flex: 1; opacity: .8; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  button { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: 0; padding: 3px 10px; cursor: pointer; border-radius: 2px; }
  button:hover { background: var(--vscode-button-secondaryHoverBackground); }
  #stage { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; padding: 8px; }
  canvas { max-width: 100%; max-height: 100%; outline: none; cursor: pointer; image-rendering: auto; }
  canvas:focus { box-shadow: 0 0 0 2px var(--vscode-focusBorder); }
  #empty { text-align: center; display: none; }
  #empty button { margin-top: 10px; background: var(--vscode-button-background); color: var(--vscode-button-foreground); padding: 6px 14px; }
</style>
</head>
<body>
<div id="bar"><span id="status">Connecting…</span><button id="refresh" title="Redraw">Refresh</button></div>
<div id="stage">
  <canvas id="screen" tabindex="0" width="1" height="1"></canvas>
  <div id="empty"><div>The Virtual Calculator is not running.</div><button id="start">Start Virtual Calculator</button></div>
</div>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const canvas = document.getElementById('screen');
const ctx = canvas.getContext('2d');
const status = document.getElementById('status');
const empty = document.getElementById('empty');
let pending = null, drawing = false, down = false, lastMove = 0;

function draw(png) {
  pending = png;
  if (drawing) return;           // only the newest frame matters
  drawing = true;
  const img = new Image();
  img.onload = () => {
    if (canvas.width !== img.width || canvas.height !== img.height) { canvas.width = img.width; canvas.height = img.height; }
    ctx.drawImage(img, 0, 0);
    drawing = false;
    if (pending !== png) draw(pending);
  };
  img.src = 'data:image/png;base64,' + png;
}

window.addEventListener('message', (e) => {
  const m = e.data;
  if (m.t === 'frame') {
    canvas.style.display = ''; empty.style.display = 'none';
    status.textContent = 'Click the calculator, then type or click its keys.';
    draw(m.png);
  } else if (m.t === 'state' && !m.running) {
    canvas.style.display = 'none'; empty.style.display = 'block';
    status.textContent = 'Not running';
  }
});

function pos(e) {
  const r = canvas.getBoundingClientRect();
  return { x: Math.round((e.clientX - r.left) * canvas.width / r.width), y: Math.round((e.clientY - r.top) * canvas.height / r.height) };
}
canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  canvas.focus(); canvas.setPointerCapture(e.pointerId); down = true;
  vscode.postMessage({ t: 'mouse', a: 'down', ...pos(e) });
  e.preventDefault();
});
canvas.addEventListener('pointermove', (e) => {
  if (!down || Date.now() - lastMove < 30) return;   // drags only, a few per frame
  lastMove = Date.now();
  vscode.postMessage({ t: 'mouse', a: 'move', ...pos(e) });
});
canvas.addEventListener('pointerup', (e) => {
  if (!down) return;
  down = false;
  vscode.postMessage({ t: 'mouse', a: 'up', ...pos(e) });
});

// KeyboardEvent.code -> Windows virtual-key code.
const VK = { Enter: 13, NumpadEnter: 13, Backspace: 8, Tab: 9, Escape: 27, Space: 32,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Insert: 45, Delete: 46, Home: 36, End: 35,
  PageUp: 33, PageDown: 34, ShiftLeft: 16, ShiftRight: 16, ControlLeft: 17, ControlRight: 17,
  Minus: 189, Equal: 187, BracketLeft: 219, BracketRight: 221, Backslash: 220, Semicolon: 186, Quote: 222,
  Comma: 188, Period: 190, Slash: 191, Backquote: 192,
  NumpadAdd: 107, NumpadSubtract: 109, NumpadMultiply: 106, NumpadDivide: 111, NumpadDecimal: 110 };
function vk(code) {
  if (VK[code]) return VK[code];
  let m;
  if ((m = /^Key([A-Z])$/.exec(code))) return m[1].charCodeAt(0);
  if ((m = /^Digit([0-9])$/.exec(code))) return 48 + +m[1];
  if ((m = /^Numpad([0-9])$/.exec(code))) return 96 + +m[1];
  if ((m = /^F([0-9]{1,2})$/.exec(code))) return 111 + +m[1];
  return 0;
}
// Shifted symbols such as ( or * are sent as typed characters, because a
// posted Shift does not reach the emulator's keyboard state.
function isShiftedSymbol(e) { return e.shiftKey && e.key.length === 1 && !/[A-Za-z]/.test(e.key); }
canvas.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;   // keep VS Code shortcuts
  if (isShiftedSymbol(e)) { vscode.postMessage({ t: 'char', c: e.key.charCodeAt(0) }); e.preventDefault(); return; }
  const code = vk(e.code);
  if (!code) return;
  vscode.postMessage({ t: 'key', a: 'down', vk: code });
  e.preventDefault();
});
canvas.addEventListener('keyup', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || isShiftedSymbol(e)) return;
  const code = vk(e.code);
  if (code) vscode.postMessage({ t: 'key', a: 'up', vk: code });
});
document.getElementById('start').onclick = () => { status.textContent = 'Starting…'; vscode.postMessage({ t: 'start' }); };
document.getElementById('refresh').onclick = () => vscode.postMessage({ t: 'refresh' });
</script>
</body>
</html>`;
}

module.exports = { show, dispose };
