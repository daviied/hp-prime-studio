'use strict';
// The HP Prime sidebar: an Apps list and a Calculator (USB) panel.

const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const project = require('./project');

class AppsProvider {
  // `sharedDirs()` lists the shared-code folders to show above the apps.
  constructor(sharedDirs) {
    this.sharedDirs = sharedDirs || (() => []);
    this._emitter = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._emitter.event;
  }

  refresh() {
    this._emitter.fire();
  }

  getTreeItem(el) {
    return el;
  }

  getChildren(el) {
    if (!el) {
      const apps = this.sharedDirs().map(sharedItem);
      for (const f of vscode.workspace.workspaceFolders || []) {
        for (const dir of project.findProjects(f.uri.fsPath)) apps.push(appItem(dir, f.uri.fsPath));
      }
      return apps;
    }
    if (el.projectDir && el.contextValue === 'app') return fileItems(el.projectDir);
    if (el.sharedDir) return sharedChildren(el.sharedDir);
    return [];
  }
}

function appItem(dir, root) {
  let name = path.basename(dir);
  try { name = project.readManifest(dir).name; } catch (_) { /* show folder name */ }
  const item = new vscode.TreeItem(name, vscode.TreeItemCollapsibleState.Collapsed);
  item.projectDir = dir;
  item.contextValue = 'app';
  item.iconPath = new vscode.ThemeIcon('package');
  try {
    // Show the app's own icon when it has one. The query busts the
    // tree's image cache after the icon changes.
    const m = project.readManifest(dir);
    const icon = path.join(dir, m.icon);
    if (fs.existsSync(icon)) {
      item.iconPath = vscode.Uri.file(icon).with({ query: String(fs.statSync(icon).mtimeMs) });
    }
  } catch (_) { /* keep the generic icon */ }
  const rel = path.relative(root, dir);
  item.description = rel && rel !== name ? rel : '';
  try {
    const used = project.sharedDirsOf(dir).map((d) => `${path.basename(d)}/`);
    if (used.length) item.description = [item.description, `uses ${used.join(', ')}`].filter(Boolean).join(' · ');
  } catch (_) { /* unreadable prime.json */ }
  item.tooltip = `${name}\n${dir}`;
  return item;
}

// A top-level shared folder, or (`isLibrary`) a library subfolder of one.
function sharedItem(dir, isLibrary) {
  const item = new vscode.TreeItem(`${path.basename(dir)}/`, vscode.TreeItemCollapsibleState.Collapsed);
  item.sharedDir = dir;
  item.contextValue = 'shared';
  item.iconPath = new vscode.ThemeIcon(isLibrary ? 'folder-library' : 'library');
  const inWorkspace = (vscode.workspace.workspaceFolders || []).some((f) => dir.startsWith(f.uri.fsPath + path.sep));
  item.description = isLibrary ? 'library' : (inWorkspace ? 'shared by apps' : dir);
  item.tooltip = `${isLibrary ? 'Shared library' : 'Shared code'}, copied into every app that uses it
${dir}`;
  return item;
}

// Library subfolders first, then the folder's own .py files.
function sharedChildren(dir) {
  let subs = [];
  try {
    subs = fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== '__pycache__')
      .map((e) => e.name).sort();
  } catch (_) { /* unreadable */ }
  return [...subs.map((n) => sharedItem(path.join(dir, n), true)), ...sharedFileItems(dir)];
}

function sharedFileItems(dir) {
  return project.sharedFiles(dir).map((f) => {
    const uri = vscode.Uri.file(path.join(dir, f));
    const item = new vscode.TreeItem(uri, vscode.TreeItemCollapsibleState.None);
    item.contextValue = 'sharedFile';
    item.command = { command: 'vscode.open', title: 'Open', arguments: [uri] };
    return item;
  });
}

function fileItems(dir) {
  let m;
  try { m = project.readManifest(dir); } catch (_) { return []; }
  const src = path.join(dir, m.src);
  const files = [];
  (function walk(d) {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === '__pycache__') continue;
      const abs = path.join(d, e.name);
      if (e.isDirectory()) walk(abs);
      else files.push(abs);
    }
  })(src);
  files.sort((a, b) => {
    const am = path.basename(a) === m.entry ? 0 : 1;
    const bm = path.basename(b) === m.entry ? 0 : 1;
    return am - bm || a.localeCompare(b);
  });
  const extras = [project.MANIFEST, m.note, m.icon].map((f) => path.join(dir, f)).filter((f) => fs.existsSync(f));
  return [...files, ...extras].map((f) => {
    const uri = vscode.Uri.file(f);
    const item = new vscode.TreeItem(uri, vscode.TreeItemCollapsibleState.None);
    item.projectDir = dir;
    item.contextValue = 'file';
    if (path.basename(f) === m.entry && path.dirname(f) === src) item.description = 'runs at start';
    item.command = { command: 'vscode.open', title: 'Open', arguments: [uri] };
    return item;
  });
}

class CalculatorProvider {
  constructor() {
    this._emitter = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._emitter.event;
    this.state = { ok: true, devices: null };   // null = still checking
  }

  update(state) {
    this.state = state;
    this._emitter.fire();
  }

  getTreeItem(el) {
    return el;
  }

  getChildren() {
    const s = this.state;
    const items = [];
    items.push(section('USB'));
    if (!s.ok) {
      const missing = /hidapi|'hid'/.test(s.error || '');
      items.push(row(missing ? 'USB support not installed' : 'USB unavailable', 'warning',
        missing ? 'click to install' : s.error,
        missing ? { command: 'hpprime.installUsbSupport', title: 'Install' } : null));
    } else if (s.devices === null) {
      items.push(row('Looking for a calculator…', 'loading~spin'));
    } else if (s.devices.length === 0) {
      items.push(row('No calculator connected', 'debug-disconnect', 'plug it in with USB and turn it on'));
    } else {
      for (const d of s.devices) {
        const it = row(d.model, 'pass-filled', 'connected');
        it.tooltip = `${d.model}${d.serial ? `\nSerial ${d.serial}` : ''}`;
        items.push(it);
      }
      items.push(row('Send current app', 'rocket', '', { command: 'hpprime.sendUsb', title: 'Send' }));
    }
    items.push(row('Check connection', 'plug', 'talk to the calculator', { command: 'hpprime.calculatorInfo', title: 'Check' }));
    items.push(section('Virtual Calculator'));
    items.push(row('Send current app', 'rocket', 'to the emulator', { command: 'hpprime.sendVirtual', title: 'Send' }));
    items.push(row('Receive an app', 'cloud-download', 'into VS Code', { command: 'hpprime.receiveVirtual', title: 'Receive' }));
    items.push(row('Open Virtual Calculator', 'device-desktop', '', { command: 'hpprime.openVirtualCalculator', title: 'Open' }));
    items.push(row('Show in VS Code', 'window', 'use it from this window', { command: 'hpprime.showEmulator', title: 'Show' }));
    return items;
  }
}

function section(label) {
  const it = new vscode.TreeItem(label.toUpperCase(), vscode.TreeItemCollapsibleState.None);
  it.description = '';
  return it;
}

function row(label, icon, description, command) {
  const it = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
  it.iconPath = new vscode.ThemeIcon(icon);
  if (description) it.description = description;
  if (command) it.command = command;
  return it;
}

module.exports = { AppsProvider, CalculatorProvider };
