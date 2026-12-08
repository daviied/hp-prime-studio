'use strict';
// Getting a built <Name>.hpappdir onto a calculator.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');

function documentsDirs() {
  const home = os.homedir();
  const dirs = [path.join(home, 'Documents')];
  for (const e of safeReaddir(home)) {
    if (e.startsWith('OneDrive')) dirs.push(path.join(home, e, 'Documents'));
  }
  return dirs;
}

function safeReaddir(dir) {
  try { return fs.readdirSync(dir); } catch (_) { return []; }
}

function firstExisting(candidates) {
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function virtualCalculatorDir(configured) {
  if (configured) return configured;
  return firstExisting(documentsDirs().map((d) => path.join(d, 'HP Prime', 'Calculators', 'Prime')));
}

function connectivityKitDir(configured) {
  if (configured) return configured;
  return firstExisting(documentsDirs().map((d) => path.join(d, 'HP Connectivity Kit')));
}

// Copy the app folder into `targetParent`, replacing any older copy of the
// files we generate but leaving files the calculator added (e.g. .hpappvar).
function copyApp(appDir, targetParent) {
  if (!fs.existsSync(targetParent)) throw new Error(`Folder not found: ${targetParent}`);
  const dest = path.join(targetParent, path.basename(appDir));
  fs.mkdirSync(dest, { recursive: true });
  for (const f of fs.readdirSync(dest)) {
    if ((/\.py$/i.test(f) || f.toLowerCase() === 'icon.png') && !fs.existsSync(path.join(appDir, f))) {
      fs.rmSync(path.join(dest, f));      // a module or icon that was removed from the project
    }
  }
  for (const f of fs.readdirSync(appDir)) {
    fs.copyFileSync(path.join(appDir, f), path.join(dest, f));
  }
  return dest;
}

// True when the python.exe that `python` runs is outside WindowsApps. The
// WindowsApps one is a Microsoft Store alias or Store install, usually not
// the Python the user installs packages into.
function realPythonOnPath() {
  // lstat, not existsSync: the WindowsApps python.exe is an app execution
  // alias that existsSync reports as missing even though Windows runs it.
  const has = (d) => { try { fs.lstatSync(path.join(d, 'python.exe')); return true; } catch (_) { return false; } };
  const dir = (process.env.PATH || process.env.Path || '').split(';').find((d) => d && has(d));
  return !!dir && !/WindowsApps/i.test(dir);
}

// Python commands to try, as [executable, leading args]. A configured path
// wins. On Windows this picks the same Python as pythonShellCommand, so
// `pip install` in the terminal lands where the extension looks.
function pythonCandidates(configured) {
  if (configured) return [[configured, []]];
  if (process.platform !== 'win32') return [['python3', []], ['python', []]];
  return realPythonOnPath() ? [['python', []], ['py', ['-3']]] : [['py', ['-3']], ['python', []]];
}

function runPrimelink(configuredPython, toolPath, args) {
  const candidates = pythonCandidates(configuredPython);
  return new Promise((resolve) => {
    const attempt = (i) => {
      const [exe, pre] = candidates[i];
      execFile(exe, [...pre, toolPath, '--json', ...args], { timeout: 120000, windowsHide: true },
        (err, stdout, stderr) => {
          if (err && err.code === 'ENOENT') {
            if (i + 1 < candidates.length) return attempt(i + 1);
            return resolve({ ok: false, error: 'Python was not found. Set hpprime.pythonPath to your python executable.' });
          }
          const line = (stdout || '').trim().split(/\r?\n/).pop() || '';
          try {
            resolve(JSON.parse(line));
          } catch (_) {
            const msg = (stderr || '').trim() || (err && err.message) || 'primelink produced no output';
            resolve({ ok: false, error: msg });
          }
        });
    };
    attempt(0);
  });
}

// Run a Python script that prints one JSON line, feeding `input` on stdin.
function runPythonJson(configuredPython, args, input) {
  const candidates = pythonCandidates(configuredPython);
  return new Promise((resolve) => {
    const attempt = (i) => {
      const [exe, pre] = candidates[i];
      const child = execFile(exe, [...pre, ...args], { timeout: 60000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
        (err, stdout, stderr) => {
          if (err && err.code === 'ENOENT') {
            if (i + 1 < candidates.length) return attempt(i + 1);
            return resolve({ ok: false, error: 'Python was not found. Set hpprime.pythonPath to your python executable.' });
          }
          const line = (stdout || '').trim().split(/\r?\n/).pop() || '';
          try {
            resolve(JSON.parse(line));
          } catch (_) {
            resolve({ ok: false, error: (stderr || '').trim() || (err && err.message) || 'no output' });
          }
        });
      child.stdin.end(input);
    };
    attempt(0);
  });
}

// Start `primelink watch` and call onUpdate({ok, devices | error}) for each
// change. Returns a function that stops the watcher.
function watchDevices(configuredPython, toolPath, onUpdate) {
  const candidates = pythonCandidates(configuredPython);
  let child = null;
  const start = (i) => {
    const [exe, pre] = candidates[i];
    child = spawn(exe, [...pre, toolPath, '--json', 'watch', '--parent-pid', String(process.pid)], { windowsHide: true });
    let buf = '';
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        try { if (line) onUpdate(JSON.parse(line)); } catch (_) { /* ignore partial output */ }
      }
    });
    child.on('error', (err) => {
      if (err.code === 'ENOENT' && i + 1 < candidates.length) return start(i + 1);
      onUpdate({ ok: false, error: 'Python was not found. Set hpprime.pythonPath to your python executable.' });
    });
  };
  start(0);
  return () => {
    if (child && !child.killed) child.kill();
  };
}

// Shell command line that starts Python, for terminals.
function pythonShellCommand(configured) {
  if (configured) return /\s/.test(configured) ? `& "${configured}"` : configured;
  if (process.platform !== 'win32') return 'python3';
  return realPythonOnPath() ? 'python' : 'py -3';
}

module.exports = {
  virtualCalculatorDir, connectivityKitDir, copyApp, runPrimelink, runPythonJson, watchDevices, pythonShellCommand,
};
