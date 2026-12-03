'use strict';
// Controlling the HP Prime Virtual Calculator process.
//
// The emulator loads its apps from disk when it starts and writes its whole
// state back when it exits. So to install an app it has to be closed first
// (or the next exit overwrites the change), and to receive the latest edits
// made inside it, it has to be closed so it saves them.

const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');

const DEFAULT_EXE = 'C:\\Program Files\\HP\\HP Prime Virtual Calculator\\HPPrime.exe';

function powershell(script, timeoutMs) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: timeoutMs || 30000, windowsHide: true },
      (err, stdout) => resolve({ code: err ? (err.code || 1) : 0, out: (stdout || '').trim() }));
  });
}

// Path of the running emulator's exe, or null if it isn't running.
async function runningExe() {
  if (process.platform !== 'win32') return null;
  const r = await powershell(
    "$p = Get-Process HPPrime -ErrorAction SilentlyContinue | Select-Object -First 1; if ($p) { $p.Path }");
  return r.out || null;
}

// Ask the emulator to close the way clicking its X does, so it saves its
// state. Resolves true once it has exited, false if it is still open (for
// example, waiting on a dialog) after `timeoutMs`.
async function closeGracefully(timeoutMs = 20000) {
  if (process.platform !== 'win32') return true;
  const r = await powershell(
    '$p = Get-Process HPPrime -ErrorAction SilentlyContinue; if (-not $p) { exit 0 }; ' +
    '$p | ForEach-Object { [void]$_.CloseMainWindow() }; ' +
    `if (($p | ForEach-Object { $_.WaitForExit(${timeoutMs}) }) -contains $false) { exit 2 }; exit 0`,
    timeoutMs + 10000);
  if (r.code !== 0) return false;
  await new Promise((res) => setTimeout(res, 500));   // let it finish flushing files
  return true;
}

function findExe(configured, lastKnown) {
  for (const p of [configured, lastKnown, DEFAULT_EXE]) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

function launch(exe) {
  const child = spawn(exe, [], { cwd: path.dirname(exe), detached: true, stdio: 'ignore' });
  child.unref();
}

module.exports = { runningExe, closeGracefully, findExe, launch };
