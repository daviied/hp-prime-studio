'use strict';
// App projects on disk and building them into <Name>.hpappdir folders.
//
// An app project is a folder with a prime.json manifest:
//
//   MyGame/
//     prime.json      {"name": "MyGame", "entry": "main.py", ...}
//     src/main.py     runs when the app starts
//     src/*.py        your other modules (import them normally)
//     icon.png        optional 38x38 app icon
//     note.txt        optional app note (shown with Shift+Apps)
//     build/MyGame.hpappdir   generated

const fs = require('fs');
const path = require('path');
const {
  buildAppProgram, buildAppNote, parseAppProgram, parseAppNote, baseAppId, BASE_PYTHON,
} = require('./hpapp');

const MANIFEST = 'prime.json';
const BAD_NAME = /[\\/:*?"<>|&]/;

// Modules that already exist on the calculator; a file with one of these
// names would shadow (or be shadowed by) the built-in.
const BUILTIN_MODULES = new Set([
  'hpprime', 'cas', 'arit', 'linalg', 'graphic', 'matplotl', 'math', 'cmath',
  'urandom', 'random', 'time', 'utime', 'sys', 'gc', 'micropython', 'array',
  'ucollections', 'ustruct', 'uio', 'ure', 'ujson', 'builtins',
]);

function validateAppName(name) {
  if (!name || !name.trim()) return 'Enter an app name.';
  if (BAD_NAME.test(name)) return 'App names cannot contain \\ / : * ? " < > | or &.';
  if (name.length > 32) return 'Keep app names to 32 characters or fewer.';
  if (name !== name.trim()) return 'App names cannot start or end with spaces.';
  return null;
}

function validateModuleName(file) {
  const base = file.replace(/\.py$/i, '');
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(base)) {
    return 'Use letters, digits and _ only (it must be importable).';
  }
  if (BUILTIN_MODULES.has(base.toLowerCase())) {
    return `"${base}" is a built-in module on the Prime; pick another name.`;
  }
  return null;
}

function readManifest(dir) {
  const p = path.join(dir, MANIFEST);
  const m = JSON.parse(fs.readFileSync(p, 'utf8'));
  return Object.assign({ entry: 'main.py', src: 'src', icon: 'icon.png', note: 'note.txt', main: '', shared: [] }, m);
}

function writeManifest(dir, m) {
  const out = Object.assign({}, m);
  if (!out.main) delete out.main;
  if (!out.shared || !out.shared.length) delete out.shared;
  fs.writeFileSync(path.join(dir, MANIFEST), JSON.stringify(out, null, 2) + '\n');
}

// ------------------------------------------------------------ shared code
//
// A shared library is a folder of .py files that several apps use, such as
// constants.py or common classes. An app lists the folders it uses in
// prime.json "shared" (paths relative to the app). The Prime can only import
// files inside the running app, so every build copies them into the app.

const SHARED_DIR = 'shared';

function sharedDirsOf(projectDir, m) {
  m = m || readManifest(projectDir);
  const list = Array.isArray(m.shared) ? m.shared : (m.shared ? [m.shared] : []);
  return list.map((rel) => path.resolve(projectDir, rel));
}

// .py files directly inside a shared folder, by file name.
function sharedFiles(dir) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return []; }
  return entries.filter((e) => e.isFile() && /\.py$/i.test(e.name)).map((e) => e.name).sort();
}

// Library subfolders of a shared folder, depth first: `root` itself, then
// every folder below it. Each one is a library an app can use on its own;
// the Prime has no subfolders, so a library's files are copied flat.
function sharedLibraries(root) {
  const out = [];
  (function walk(d) {
    out.push(d);
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries.filter((x) => x.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith('.') || e.name === '__pycache__') continue;
      walk(path.join(d, e.name));
    }
  })(root);
  return out;
}

// Create the library folder `name` (may be nested, e.g. "physics/units")
// inside `parentDir`.
function addSharedLibrary(parentDir, name) {
  const parts = name.split(/[\/]+/).filter(Boolean);
  if (!parts.length || parts.some((p) => !/^[A-Za-z0-9_][A-Za-z0-9_ .-]*$/.test(p) || p === '..')) {
    throw new Error('Use letters, digits, _ and - in folder names.');
  }
  const dir = path.join(parentDir, ...parts);
  if (fs.existsSync(dir)) throw new Error(`${parts.join('/')} already exists.`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function relPosix(from, to) {
  return path.relative(from, to).split(path.sep).join('/') || '.';
}

// Make `projectDir` use the shared folder `sharedDir`. Returns false if it
// already did.
function linkShared(projectDir, sharedDir) {
  const m = readManifest(projectDir);
  const have = sharedDirsOf(projectDir, m).map((d) => d.toLowerCase());
  if (have.includes(path.resolve(sharedDir).toLowerCase())) return false;
  m.shared = (Array.isArray(m.shared) ? m.shared : m.shared ? [m.shared] : []).concat(relPosix(projectDir, sharedDir));
  writeManifest(projectDir, m);
  return true;
}

const CONSTANTS_TEMPLATE = `# constants.py - shared by every app that uses this folder.
# Import it with:  from constants import *

SCREEN_W = 320
SCREEN_H = 240

# Colors (0xRRGGBB)
WHITE = 0xFFFFFF
BLACK = 0x000000
RED = 0xFF0000
GREEN = 0x00C000
BLUE = 0x0000FF
GRAY = 0x808080

# Key numbers as returned by GETKEY; keyboard() sets bit n while key n is held.
KEY_UP, KEY_LEFT, KEY_RIGHT, KEY_DOWN = 2, 7, 8, 12
KEY_ESC, KEY_DEL, KEY_ENTER = 4, 19, 30
`;

const COMMON_TEMPLATE = `# common.py - classes shared by every app that uses this folder.
# Import with:  from common import Button
from hpprime import fillrect, textout
from constants import *


class Button:
    # A labelled box that can be drawn and hit-tested against a touch.

    def __init__(self, x, y, w, h, label, fg=BLACK, bg=WHITE):
        self.x, self.y, self.w, self.h = x, y, w, h
        self.label = label
        self.fg, self.bg = fg, bg

    def draw(self, g=0):
        fillrect(g, self.x, self.y, self.w, self.h, self.fg, self.bg)
        textout(g, self.x + 4, self.y + (self.h - 12) // 2, self.label, self.fg)

    def hit(self, x, y):
        return self.x <= x < self.x + self.w and self.y <= y < self.y + self.h
`;

// Create the shared folder `dir` with starter files (skipping any that exist).
function createSharedLibrary(dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [f, body] of [['constants.py', CONSTANTS_TEMPLATE], ['common.py', COMMON_TEMPLATE]]) {
    const p = path.join(dir, f);
    if (!fs.existsSync(p)) fs.writeFileSync(p, body);
  }
  return dir;
}

function addSharedModule(sharedDir, fileName) {
  if (!/\.py$/i.test(fileName)) fileName += '.py';
  const err = validateModuleName(fileName);
  if (err) throw new Error(err);
  const target = path.join(sharedDir, fileName);
  if (fs.existsSync(target)) throw new Error(`${fileName} already exists.`);
  const mod = fileName.replace(/\.py$/i, '');
  fs.writeFileSync(target, `# ${mod}.py - shared module. Import it with:  import ${mod}\nfrom hpprime import *\n`);
  return target;
}

// Walk up from `start` to the folder holding prime.json.
function findProjectDir(start) {
  let dir = start;
  try {
    if (fs.statSync(dir).isFile()) dir = path.dirname(dir);
  } catch (_) {
    return null;
  }
  for (;;) {
    if (fs.existsSync(path.join(dir, MANIFEST))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

function findProjects(root, depth = 3) {
  const out = [];
  (function walk(dir, d) {
    if (fs.existsSync(path.join(dir, MANIFEST))) {
      out.push(dir);
      return;
    }
    if (d === 0) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules' && e.name !== 'build') {
        walk(path.join(dir, e.name), d - 1);
      }
    }
  })(root, depth);
  return out;
}

const MAIN_TEMPLATE = (name) => `# ${name} - runs when the app starts on the HP Prime.
from hpprime import *

WHITE = 0xFFFFFF
BLACK = 0x000000


def main():
    fillrect(0, 0, 0, 320, 240, WHITE, WHITE)       # clear the screen
    textout(0, 10, 10, "${name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}", BLACK)
    textout(0, 10, 220, "Press any key to exit", BLACK)
    eval("WAIT(0)")     # waits for a key on the Prime; returns at once on a PC


main()
`;

const MODULE_TEMPLATE = (mod) => `# ${mod}.py - import it from main.py with:  import ${mod}
from hpprime import *
`;

function createProject(parentDir, name, sharedDir) {
  const err = validateAppName(name);
  if (err) throw new Error(err);
  const dir = path.join(parentDir, name);
  if (fs.existsSync(dir)) throw new Error(`${dir} already exists.`);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  const manifest = { name, entry: 'main.py', src: 'src', icon: 'icon.png', note: 'note.txt' };
  if (sharedDir) manifest.shared = [relPosix(dir, sharedDir)];
  writeManifest(dir, manifest);
  fs.writeFileSync(path.join(dir, 'src', 'main.py'), MAIN_TEMPLATE(name));
  fs.writeFileSync(path.join(dir, 'note.txt'), `${name}\n`);
  fs.writeFileSync(path.join(dir, '.gitignore'), 'build/\n__pycache__/\n');
  return dir;
}

function addModule(projectDir, fileName) {
  const m = readManifest(projectDir);
  if (!/\.py$/i.test(fileName)) fileName += '.py';
  const err = validateModuleName(fileName);
  if (err) throw new Error(err);
  const target = path.join(projectDir, m.src, fileName);
  if (fs.existsSync(target)) throw new Error(`${fileName} already exists.`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, MODULE_TEMPLATE(fileName.replace(/\.py$/i, '')));
  return target;
}

// Build the project into build/<Name>.hpappdir. `bundledBase` is the .hpapp
// shipped with the extension; a project may override it with base.hpapp.
function build(projectDir, bundledBase) {
  const m = readManifest(projectDir);
  const err = validateAppName(m.name);
  if (err) throw new Error(`prime.json "name": ${err}`);
  const warnings = [];

  const srcDir = path.join(projectDir, m.src);
  if (!fs.existsSync(srcDir)) throw new Error(`Source folder ${m.src}/ not found.`);
  if (!fs.existsSync(path.join(srcDir, m.entry))) {
    throw new Error(`Entry file ${m.src}/${m.entry} not found.`);
  }
  if (m.entry !== 'main.py' && !m.main) {
    warnings.push(`The Prime runs main.py at start; "${m.entry}" will only run if main.py imports it ` +
      `or prime.json sets "main": "import ${m.entry.replace(/\.py$/, '')}".`);
  }

  const files = new Map();   // name on calculator -> absolute path
  (function collect(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.') || e.name === '__pycache__') continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) { collect(abs); continue; }
      if (files.has(e.name)) {
        throw new Error(`Two files named ${e.name}; the Prime stores app files in one flat folder.`);
      }
      if (/\.py$/i.test(e.name)) {
        const modErr = validateModuleName(e.name);
        if (modErr) warnings.push(`${e.name}: ${modErr}`);
      }
      files.set(e.name, abs);
    }
  })(srcDir);

  const shared = [];
  const sharedFrom = new Map();   // file name -> library it came from
  for (const sdir of sharedDirsOf(projectDir, m)) {
    if (!fs.existsSync(sdir)) {
      warnings.push(`Shared folder ${sdir} not found; check "shared" in prime.json.`);
      continue;
    }
    for (const f of sharedFiles(sdir)) {
      if (sharedFrom.has(f)) {
        warnings.push(`${f} is in both ${sharedFrom.get(f)}/ and ${path.basename(sdir)}/; using ${sharedFrom.get(f)}/.`);
        continue;
      }
      if (files.has(f)) {
        warnings.push(`${f} is in both the app and ${path.basename(sdir)}/; using the app's copy.`);
        continue;
      }
      sharedFrom.set(f, path.basename(sdir));
      const modErr = validateModuleName(f);
      if (modErr) warnings.push(`${path.basename(sdir)}/${f}: ${modErr}`);
      files.set(f, path.join(sdir, f));
      shared.push(f);
    }
  }

  const overrideBase = path.join(projectDir, 'base.hpapp');
  const hpapp = fs.readFileSync(fs.existsSync(overrideBase) ? overrideBase : bundledBase);
  if (baseAppId(hpapp) !== BASE_PYTHON) {
    warnings.push('base.hpapp is not a Python-based app; the Prime may not run main.py.');
  }

  const out = path.join(projectDir, 'build', `${m.name}.hpappdir`);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  fs.writeFileSync(path.join(out, `${m.name}.hpapp`), hpapp);
  fs.writeFileSync(path.join(out, `${m.name}.hpappprgm`), buildAppProgram(m.main));
  const notePath = path.join(projectDir, m.note);
  const note = fs.existsSync(notePath) ? fs.readFileSync(notePath, 'utf8').replace(/\r\n/g, '\n') : '';
  fs.writeFileSync(path.join(out, `${m.name}.hpappnote`), buildAppNote(note));

  for (const [name, abs] of files) {
    let data = fs.readFileSync(abs);
    if (/\.py$/i.test(name)) {
      // MicroPython on the Prime is happiest with plain \n line endings.
      data = Buffer.from(data.toString('utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n'), 'utf8');
    }
    fs.writeFileSync(path.join(out, name), data);
  }

  const iconPath = path.join(projectDir, m.icon);
  if (fs.existsSync(iconPath)) {
    const icon = fs.readFileSync(iconPath);
    if (icon.slice(1, 4).toString() !== 'PNG') warnings.push(`${m.icon} is not a PNG; the Prime expects a 38x38 PNG.`);
    else if (icon.readUInt32BE(16) !== 38 || icon.readUInt32BE(20) !== 38) {
      warnings.push(`${m.icon} is ${icon.readUInt32BE(16)}x${icon.readUInt32BE(20)}; app icons are 38x38.`);
    }
    fs.writeFileSync(path.join(out, 'icon.png'), icon);
  }

  return { name: m.name, outDir: out, files: [...files.keys()], shared, warnings };
}

// List the Python-based apps inside a calculator folder (Virtual Calculator
// or a Connectivity Kit mirror). Built-in apps (named &...) are skipped.
function listCalculatorApps(calcDir) {
  let entries = [];
  try { entries = fs.readdirSync(calcDir); } catch (_) { return []; }
  return entries
    .filter((n) => n.endsWith('.hpappdir') && !n.startsWith('&'))
    .map((n) => {
      const name = n.slice(0, -'.hpappdir'.length);
      const dir = path.join(calcDir, n);
      let base = -1;
      try { base = baseAppId(fs.readFileSync(path.join(dir, `${name}.hpapp`))); } catch (_) { /* unreadable */ }
      let files = [];
      try { files = fs.readdirSync(dir).filter((f) => /\.py$/i.test(f)); } catch (_) { /* unreadable */ }
      let mtime = 0;
      try {
        for (const f of fs.readdirSync(dir)) mtime = Math.max(mtime, fs.statSync(path.join(dir, f)).mtimeMs);
      } catch (_) { /* unreadable */ }
      return { name, dir, python: base === BASE_PYTHON, pyFiles: files, mtime };
    });
}

// Copy an app from a calculator folder into a project. Creates the project
// if `projectDir` doesn't exist yet; otherwise replaces its source files with
// the calculator's. Returns { projectDir, files, skipped }.
function importApp(appDir, projectDir, newAppSharedDir) {
  const name = path.basename(appDir).replace(/\.hpappdir$/, '');
  const read = (f) => fs.readFileSync(path.join(appDir, f));
  const hpapp = read(`${name}.hpapp`);
  if (baseAppId(hpapp) !== BASE_PYTHON) throw new Error(`${name} is not a Python app.`);

  const isNew = !fs.existsSync(path.join(projectDir, MANIFEST));
  const m = isNew
    ? { name, entry: 'main.py', src: 'src', icon: 'icon.png', note: 'note.txt', main: '', shared: [] }
    : readManifest(projectDir);
  if (isNew && newAppSharedDir) m.shared = [relPosix(projectDir, newAppSharedDir)];
  // Shared modules on the calculator are copies; the shared folder is the
  // original, so they are not duplicated into the app.
  const sharedNames = new Map();
  for (const sdir of sharedDirsOf(projectDir, m)) {
    for (const f of sharedFiles(sdir)) if (!sharedNames.has(f)) sharedNames.set(f, path.join(sdir, f));
  }
  const srcDir = path.join(projectDir, m.src);
  fs.mkdirSync(srcDir, { recursive: true });

  const prgmFile = path.join(appDir, `${name}.hpappprgm`);
  const prgm = fs.existsSync(prgmFile) ? parseAppProgram(fs.readFileSync(prgmFile)) : { python: true, main: '' };
  m.name = name;
  m.main = prgm.python ? prgm.main : m.main;

  // Remove modules the calculator no longer has, so src/ mirrors the app.
  const incoming = new Set(fs.readdirSync(appDir));
  if (!isNew) {
    (function prune(d) {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const abs = path.join(d, e.name);
        if (e.isDirectory()) { if (e.name !== '__pycache__') prune(abs); continue; }
        if (/\.py$/i.test(e.name) && !incoming.has(e.name)) fs.rmSync(abs);
      }
    })(srcDir);
  }

  const files = [];
  const skipped = [];
  const fromShared = [];
  const sharedDiffers = [];
  for (const f of incoming) {
    const abs = path.join(appDir, f);
    if (fs.statSync(abs).isDirectory()) continue;
    if (f === `${name}.hpapp`) {
      fs.writeFileSync(path.join(projectDir, 'base.hpapp'), hpapp);   // keeps the app's own settings
    } else if (f === `${name}.hpappnote`) {
      const note = parseAppNote(read(f));
      fs.writeFileSync(path.join(projectDir, m.note), note ? note.replace(/\r?\n/g, '\n') + (note.endsWith('\n') ? '' : '\n') : '');
    } else if (f === `${name}.hpappprgm`) {
      // regenerated from prime.json "main" on build
    } else if (f.startsWith(`${name}.hpapp`)) {
      skipped.push(f);              // e.g. .hpappvar: calculator-side state
    } else if (f.toLowerCase() === 'icon.png') {
      fs.writeFileSync(path.join(projectDir, m.icon), read(f));
      files.push(m.icon);
    } else if (sharedNames.has(f) && !findFileIn(srcDir, f)) {
      fromShared.push(f);
      const mine = normalizeNewlines(fs.readFileSync(sharedNames.get(f)));
      if (!mine.equals(normalizeNewlines(read(f)))) sharedDiffers.push(f);
    } else {
      // Put the file where the project already keeps it, if it does.
      const existing = findFileIn(srcDir, f);
      const target = existing || path.join(srcDir, f);
      fs.writeFileSync(target, /\.py$/i.test(f) ? normalizeNewlines(read(f)) : read(f));
      files.push(path.relative(projectDir, target));
    }
  }

  writeManifest(projectDir, m);
  if (isNew) fs.writeFileSync(path.join(projectDir, '.gitignore'), 'build/\n__pycache__/\n');
  return { projectDir, files, skipped, fromShared, sharedDiffers, created: isNew };
}

function findFileIn(dir, name) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      const hit = findFileIn(abs, name);
      if (hit) return hit;
    } else if (e.name === name) return abs;
  }
  return null;
}

function normalizeNewlines(buf) {
  // Keep \n on disk; editors on Windows handle it, and it round-trips unchanged.
  return Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
}

module.exports = {
  SHARED_DIR, writeManifest, sharedDirsOf, sharedFiles, linkShared, createSharedLibrary, addSharedModule,
  sharedLibraries, addSharedLibrary,
  MANIFEST, listCalculatorApps, importApp, createProject, addModule, build, readManifest, findProjectDir,
  findProjects, validateAppName, validateModuleName,
};
