'use strict';
const vscode = require('vscode');
const path = require('path');
const project = require('./lib/project');
const deploy = require('./lib/deploy');
const emulator = require('./lib/emulator');
const emuview = require('./lib/emuview');
const calcvault = require('./lib/calcvault');
const { convertIcon } = require('./lib/icon');
const { AppsProvider, CalculatorProvider } = require('./lib/sidebar');

let output;
let ctx;
let apps;
let calc;
let connStatus;
let stopWatch = null;

function cfg() {
  return vscode.workspace.getConfiguration('hpprime');
}

function log(msg) {
  output.appendLine(msg);
}

function bundled(...p) {
  return path.join(ctx.extensionPath, ...p);
}

function pythonCmd() {
  return cfg().get('pythonPath') || '';
}

// --------------------------------------------------------- choose a project

async function pickProject(uri) {
  if (uri && uri.projectDir) return uri.projectDir;      // clicked in the sidebar
  const starts = [];
  if (uri && uri.fsPath) starts.push(uri.fsPath);
  const ed = vscode.window.activeTextEditor;
  if (ed && ed.document.uri.scheme === 'file') starts.push(ed.document.uri.fsPath);
  for (const s of starts) {
    const dir = project.findProjectDir(s);
    if (dir) return dir;
  }
  const all = [];
  for (const f of vscode.workspace.workspaceFolders || []) all.push(...project.findProjects(f.uri.fsPath));
  if (all.length === 1) return all[0];
  if (all.length === 0) {
    const act = await vscode.window.showWarningMessage(
      'No HP Prime app found in this workspace (looking for prime.json).', 'Create App');
    if (act) await newApp();
    return null;
  }
  const pick = await vscode.window.showQuickPick(
    all.map((d) => ({ label: path.basename(d), description: d, dir: d })),
    { placeHolder: 'Which HP Prime app?' });
  return pick ? pick.dir : null;
}

// ------------------------------------------------------------------ commands

async function newApp() {
  const name = await vscode.window.showInputBox({
    prompt: 'Name of the new HP Prime app',
    placeHolder: 'MyGame',
    validateInput: project.validateAppName,
  });
  if (!name) return;

  let parent;
  const folders = vscode.workspace.workspaceFolders || [];
  if (folders.length === 1) parent = folders[0].uri.fsPath;
  else if (folders.length > 1) {
    const f = await vscode.window.showWorkspaceFolderPick({ placeHolder: 'Create the app in which folder?' });
    if (!f) return;
    parent = f.uri.fsPath;
  } else {
    const pick = await vscode.window.showOpenDialog({
      canSelectFolders: true, canSelectFiles: false, openLabel: 'Create app here',
    });
    if (!pick) return;
    parent = pick[0].fsPath;
  }

  let dir;
  try {
    dir = project.createProject(parent, name, workspaceSharedDir(parent));
  } catch (e) {
    vscode.window.showErrorMessage(e.message);
    return;
  }
  await configureIntelliSense(true);
  const main = vscode.Uri.file(path.join(dir, 'src', 'main.py'));
  if (!folders.length) {
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(dir));
    return;
  }
  apps.refresh();
  await vscode.window.showTextDocument(main);
  vscode.window.showInformationMessage(`Created HP Prime app "${name}". Edit src/main.py, then Send to Prime.`);
}

async function addFile(uri) {
  if (uri && uri.sharedDir) return addSharedFile(uri.sharedDir);
  const dir = await pickProject(uri);
  if (!dir) return;
  const name = await vscode.window.showInputBox({
    prompt: `New Python module in ${path.basename(dir)}`,
    placeHolder: 'player.py',
    validateInput: (v) => (v ? project.validateModuleName(v.replace(/\.py$/i, '') + '.py') : 'Enter a file name.'),
  });
  if (!name) return;
  try {
    const file = project.addModule(dir, name);
    apps.refresh();
    await vscode.window.showTextDocument(vscode.Uri.file(file));
  } catch (e) {
    vscode.window.showErrorMessage(e.message);
  }
}

async function saveProjectFiles(dir) {
  for (const doc of vscode.workspace.textDocuments) {
    if (doc.isDirty && doc.uri.scheme === 'file' && doc.uri.fsPath.startsWith(dir + path.sep)) {
      await doc.save();
    }
  }
}

async function buildApp(uri, quiet) {
  const dir = await pickProject(uri);
  if (!dir) return null;
  await saveProjectFiles(dir);
  try {
    const r = project.build(dir, bundled('templates', 'python-base.hpapp'));
    log(`Built ${r.outDir} (${r.files.join(', ')})`);
    for (const w of r.warnings) {
      log(`  warning: ${w}`);
      vscode.window.showWarningMessage(`HP Prime: ${w}`);
    }
    if (!quiet) vscode.window.showInformationMessage(`Built ${r.name}.hpappdir`);
    return r;
  } catch (e) {
    log(`Build failed: ${e.message}`);
    vscode.window.showErrorMessage(`HP Prime build failed: ${e.message}`);
    return null;
  }
}

const TARGETS = {
  usb: {
    label: '$(plug) Calculator over USB',
    detail: 'Sends the app straight to the Prime plugged into this PC.',
  },
  connectivityKit: {
    label: '$(package) Connectivity Kit',
    detail: 'Puts the app in the Kit\'s Content panel; drag it onto your calculator there.',
  },
  virtualCalculator: {
    label: '$(device-desktop) Virtual Calculator',
    detail: 'Installs the app into the HP Prime Virtual Calculator on this PC.',
  },
};

async function chooseTarget(forced, placeHolder) {
  const target = forced || cfg().get('sendTarget') || 'usb';
  if (target !== 'ask') return target;
  const pick = await vscode.window.showQuickPick(
    Object.entries(TARGETS).map(([id, t]) => Object.assign({ id }, t)), { placeHolder });
  return pick ? pick.id : null;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Deliver built apps to `target`. Throws on failure. Returns true when
// done, false if the user cancelled.
async function deliver(builts, target) {
  const names = builts.map((b) => b.name).join(', ');
  if (target === 'virtualCalculator') {
    return installInEmulator(builts);
  }
  if (target === 'connectivityKit') {
    const kit = deploy.connectivityKitDir(cfg().get('connectivityKitPath'));
    if (!kit) throw new Error('HP Connectivity Kit folder not found. Set hpprime.connectivityKitPath.');
    for (const b of builts) log(`Copied to ${deploy.copyApp(b.outDir, path.join(kit, 'Content'))}`);
    vscode.window.showInformationMessage(
      `${names} ${builts.length === 1 ? 'is' : 'are'} in the Connectivity Kit's Content panel. ` +
      'Drag onto your calculator to install.');
    return true;
  }
  // usb
  if (!calc.state.ok) throw new Error(calc.state.error);
  if (calc.state.devices && calc.state.devices.length === 0) {
    throw new Error('No HP Prime connected. Plug it in with a USB cable and turn it on.');
  }
  await vscode.window.withProgress({
    location: vscode.ProgressLocation.Notification, title: 'Sending to the HP Prime',
  }, async (progress) => {
    for (const b of builts) {
      progress.report({ message: builts.length > 1 ? `${b.name} (${builts.indexOf(b) + 1}/${builts.length})...` : `${b.name}...` });
      const args = ['send', b.outDir];
      if (cfg().get('usbCompress')) args.push('--compress');
      const r = await deploy.runPrimelink(pythonCmd(), bundled('tools', 'primelink.py'), args);
      if (!r.ok) throw new Error(builts.length > 1 ? `${b.name}: ${r.error}` : r.error);
      log(`Sent ${b.name} over USB`);
    }
  });
  vscode.window.showInformationMessage(`${names} sent to the calculator.`);
  return true;
}

async function reportSendError(e, target, retry) {
  log(`Send failed: ${e.message}`);
  const choice = await vscode.window.showErrorMessage(`HP Prime: ${e.message}`, ...fixesFor(e.message, target));
  if (choice === 'Retry') await retry();
  else if (choice === 'Install USB Support') installUsbSupport();
  else if (choice === 'Show Log') output.show(true);
}

async function sendApp(uri, forced) {
  const target = await chooseTarget(forced, 'Send the app to...');
  if (!target) return;
  const built = await buildApp(uri, true);
  if (!built) return;
  try {
    await deliver([built], target);
  } catch (e) {
    await reportSendError(e, target, () => sendApp(uri, target));
  }
}

function allProjects() {
  const out = [];
  for (const f of vscode.workspace.workspaceFolders || []) out.push(...project.findProjects(f.uri.fsPath));
  return out;
}

// Build and send every app; with `sharedDir`, only the apps that use it.
async function sendAll(arg, forced) {
  const sharedDir = arg && arg.sharedDir;
  let dirs = allProjects();
  if (sharedDir) {
    const want = path.resolve(sharedDir).toLowerCase();
    dirs = dirs.filter((d) => {
      // A shared folder's node also sends the apps that use its libraries.
      try { return project.sharedDirsOf(d).some((s) => under(s, want)); } catch (_) { return false; }
    });
  }
  if (!dirs.length) {
    vscode.window.showInformationMessage(sharedDir ? 'No apps use this shared folder yet.' : 'No HP Prime apps in this workspace.');
    return;
  }
  const target = await chooseTarget(forced, `Send ${plural(dirs.length, 'app')} to...`);
  if (!target) return;

  const builts = [];
  const failed = [];
  for (const d of dirs) {
    await saveProjectFiles(d);
    try {
      const r = project.build(d, bundled('templates', 'python-base.hpapp'));
      log(`Built ${r.outDir} (${r.files.join(', ')})`);
      for (const w of r.warnings) log(`  warning: ${w}`);
      builts.push(r);
    } catch (e) {
      log(`Build failed for ${path.basename(d)}: ${e.message}`);
      failed.push(path.basename(d));
    }
  }
  if (failed.length) {
    const go = await vscode.window.showWarningMessage(
      `${plural(failed.length, 'app')} failed to build: ${failed.join(', ')}.`,
      ...(builts.length ? [`Send the Other ${builts.length}`] : []), 'Show Log');
    if (go === 'Show Log') output.show(true);
    if (!go || go === 'Show Log') return;
  }
  try {
    await deliver(builts, target);
  } catch (e) {
    await reportSendError(e, target, () => sendAll(arg, target));
  }
}

function fixesFor(message, target) {
  if (/hidapi|'hid'/.test(message)) return ['Install USB Support'];
  if (target === 'usb') return ['Retry', 'Show Log'];
  return [];
}

function installUsbSupport() {
  const term = vscode.window.createTerminal({ name: 'HP Prime: install USB support' });
  term.show();
  term.sendText(`${deploy.pythonShellCommand(pythonCmd())} -m pip install hidapi`);
  const sub = vscode.window.onDidCloseTerminal((t) => {
    if (t === term) { sub.dispose(); startWatcher(); }
  });
  vscode.window.showInformationMessage('Installing hidapi. Close the terminal when it finishes to refresh the connection.');
}

// Keep the Calculator panel and status bar in step with what's plugged in.
function startWatcher() {
  if (stopWatch) stopWatch();
  calc.update({ ok: true, devices: null });
  updateConnStatus();
  stopWatch = deploy.watchDevices(pythonCmd(), bundled('tools', 'primelink.py'), (state) => {
    calc.update(state);
    updateConnStatus();
  });
}

function updateConnStatus() {
  const s = calc.state;
  if (!s.ok) {
    connStatus.text = '$(warning) Prime: no USB support';
    connStatus.tooltip = s.error;
    connStatus.command = /hidapi|'hid'/.test(s.error || '') ? 'hpprime.installUsbSupport' : 'hpprime.showLog';
  } else if (s.devices === null) {
    connStatus.text = '$(loading~spin) Prime';
    connStatus.tooltip = 'Looking for a calculator';
    connStatus.command = 'hpprime.focusSidebar';
  } else if (s.devices.length === 0) {
    connStatus.text = '$(debug-disconnect) Prime: not connected';
    connStatus.tooltip = 'Plug the HP Prime in with USB and turn it on';
    connStatus.command = 'hpprime.focusSidebar';
  } else {
    connStatus.text = `$(pass-filled) ${s.devices[0].model}`;
    connStatus.tooltip = 'Connected over USB. Click to check the connection.';
    connStatus.command = 'hpprime.calculatorInfo';
  }
  connStatus.show();
}

// ------------------------------------------------------- Virtual Calculator

function emulatorDir() {
  const dir = deploy.virtualCalculatorDir(cfg().get('virtualCalculatorPath'));
  if (!dir) throw new Error('HP Prime Virtual Calculator folder not found. Set hpprime.virtualCalculatorPath.');
  return dir;
}

// Close the emulator if it's open (it saves its state on close), run `work`,
// then reopen it if it was open or `openAfter` is set. When `confirm` is
// given, ask before closing. Returns false if the user cancelled.
async function withEmulatorClosed(work, { confirm, openAfter } = {}) {
  const running = await emulator.runningExe();
  if (running && confirm && !cfg().get('restartVirtualCalculatorWithoutAsking')) {
    const choice = await vscode.window.showWarningMessage(
      `The Virtual Calculator is open. ${confirm.why}`, { modal: true }, confirm.action, 'Always Do This');
    if (!choice) return false;
    if (choice === 'Always Do This') {
      await cfg().update('restartVirtualCalculatorWithoutAsking', true, vscode.ConfigurationTarget.Global);
    }
  }
  await vscode.window.withProgress({
    location: vscode.ProgressLocation.Notification, title: 'HP Prime Virtual Calculator',
  }, async (progress) => {
    if (running) {
      progress.report({ message: 'closing so it saves...' });
      if (!(await emulator.closeGracefully())) {
        throw new Error('The Virtual Calculator did not close. Check it for an open dialog, close it, and try again.');
      }
    }
    await work();
    if (running || openAfter) {
      const exe = emulator.findExe(cfg().get('virtualCalculatorExe'), running);
      if (exe) {
        progress.report({ message: 'reopening...' });
        emulator.launch(exe);
        if (wantEmulatorPanel()) showEmulatorPanel();
      }
    }
  });
  return true;
}

async function installInEmulator(builts) {
  const dir = emulatorDir();
  const names = builts.map((b) => b.name).join(', ');
  const done = await withEmulatorClosed(async () => {
    for (const b of builts) log(`Copied to ${deploy.copyApp(b.outDir, dir)}`);
  }, {
    confirm: {
      why: `It will close (saving its state), install ${names}, and reopen.`,
      action: 'Close, Install and Reopen',
    },
    openAfter: cfg().get('openVirtualCalculatorAfterSend'),
  });
  if (done) vscode.window.showInformationMessage(`${names} installed in the Virtual Calculator. Find ${builts.length === 1 ? 'it' : 'them'} under Apps.`);
  return done;
}

async function receiveFromEmulator(arg) {
  let calcDir;
  try { calcDir = emulatorDir(); } catch (e) { vscode.window.showErrorMessage(e.message); return; }

  // Invoked on an app in the sidebar: receive that app without asking which.
  let wanted = null;
  if (arg && arg.projectDir) {
    try { wanted = project.readManifest(arg.projectDir).name; } catch (_) { /* pick below */ }
  }

  let closeFirst = false;
  if (await emulator.runningExe()) {
    const choice = await vscode.window.showWarningMessage(
      'The Virtual Calculator is open. Changes made in it are only saved to disk when it closes.',
      { modal: true }, 'Close It and Receive Latest', 'Receive Last Saved Copy');
    if (!choice) return;
    closeFirst = choice === 'Close It and Receive Latest';
  }

  let app = null;
  const pickApp = async () => {
    const pyApps = project.listCalculatorApps(calcDir).filter((a) => a.python);
    if (!pyApps.length) {
      vscode.window.showInformationMessage('The Virtual Calculator has no Python apps to receive.');
      return;
    }
    app = wanted && pyApps.find((a) => a.name === wanted);
    if (app) return;
    const pick = await vscode.window.showQuickPick(pyApps.map((a) => ({
      label: a.name,
      description: a.pyFiles.join(', ') || 'no .py files',
      detail: a.mtime ? `Last saved ${new Date(a.mtime).toLocaleString()}` : undefined,
      app: a,
    })), { placeHolder: 'Receive which app from the Virtual Calculator?' });
    app = pick ? pick.app : null;
  };

  try {
    if (closeFirst) {
      // Close, let it save, read the files, and reopen it before picking.
      let snapshot = null;
      await withEmulatorClosed(async () => { snapshot = snapshotApps(calcDir); });
      await pickApp();
      if (app) await importIntoWorkspace(app, snapshot);
    } else {
      await pickApp();
      if (app) await importIntoWorkspace(app);
    }
  } catch (e) {
    log(`Receive failed: ${e.message}`);
    vscode.window.showErrorMessage(`HP Prime: ${e.message}`);
  }
}

// Copy every Python app folder to a temp dir, so we can read what the
// emulator saved even after it has reopened and might be writing again.
function snapshotApps(calcDir) {
  const fs = require('fs');
  const os = require('os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hpprime-'));
  for (const a of project.listCalculatorApps(calcDir).filter((x) => x.python)) {
    fs.cpSync(a.dir, path.join(tmp, path.basename(a.dir)), { recursive: true });
  }
  return tmp;
}

async function importIntoWorkspace(app, snapshotDir) {
  const fs = require('fs');
  const source = snapshotDir ? path.join(snapshotDir, path.basename(app.dir)) : app.dir;

  // A same-named project in the workspace is updated; otherwise make a new one.
  const folders = vscode.workspace.workspaceFolders || [];
  let target = null;
  for (const f of folders) {
    for (const d of project.findProjects(f.uri.fsPath)) {
      try { if (project.readManifest(d).name === app.name) target = d; } catch (_) { /* skip */ }
    }
  }
  if (target) {
    const ok = await vscode.window.showWarningMessage(
      `Replace the files in ${path.basename(target)} with the Virtual Calculator's copy of ${app.name}?`,
      { modal: true, detail: 'Changes you made in VS Code since the last send will be lost.' }, 'Replace');
    if (!ok) return;
  } else {
    let parent;
    if (folders.length === 1) parent = folders[0].uri.fsPath;
    else if (folders.length > 1) {
      const f = await vscode.window.showWorkspaceFolderPick({ placeHolder: `Put ${app.name} in which folder?` });
      if (!f) return;
      parent = f.uri.fsPath;
    } else {
      const pick = await vscode.window.showOpenDialog({
        canSelectFolders: true, canSelectFiles: false, openLabel: `Put ${app.name} here`,
      });
      if (!pick) return;
      parent = pick[0].fsPath;
    }
    target = path.join(parent, app.name);
    if (fs.existsSync(target)) {
      throw new Error(`${target} already exists and is not an HP Prime app.`);
    }
  }

  const r = project.importApp(source, target, workspaceSharedDir(path.dirname(target)));
  if (snapshotDir) fs.rmSync(snapshotDir, { recursive: true, force: true });
  log(`Received ${app.name} into ${target}: ${r.files.join(', ')}` +
    (r.skipped.length ? ` (not copied: ${r.skipped.join(', ')})` : '') +
    (r.fromShared.length ? ` (from the shared folder, not copied: ${r.fromShared.join(', ')})` : ''));
  if (r.sharedDiffers.length) {
    vscode.window.showWarningMessage(
      `${r.sharedDiffers.join(', ')} on the Virtual Calculator differ${r.sharedDiffers.length === 1 ? 's' : ''} from your shared ` +
      'folder. The shared folder was kept as is; copy any changes over by hand if you made them on the emulator.');
  }

  // Editors showing those files pick up the new contents unless they have
  // unsaved edits; drop those edits since the user chose to replace.
  for (const doc of vscode.workspace.textDocuments) {
    if (doc.isDirty && doc.uri.fsPath.startsWith(target + path.sep)) {
      await vscode.window.showTextDocument(doc);
      await vscode.commands.executeCommand('workbench.action.files.revert');
    }
  }
  apps.refresh();
  if (!folders.length) {
    vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(target));
    return;
  }
  await configureIntelliSense(true);
  const m = project.readManifest(target);
  const main = path.join(target, m.src, m.entry);
  if (fs.existsSync(main)) await vscode.window.showTextDocument(vscode.Uri.file(main));
  vscode.window.showInformationMessage(
    `${r.created ? 'Received' : 'Updated'} ${app.name} from the Virtual Calculator ` +
    `(${r.files.length} file${r.files.length === 1 ? '' : 's'}).`);
}

async function openEmulator() {
  if (await emulator.runningExe()) {
    if (wantEmulatorPanel()) showEmulatorPanel();
    else vscode.window.showInformationMessage('The Virtual Calculator is already open.');
    return;
  }
  const exe = emulator.findExe(cfg().get('virtualCalculatorExe'));
  if (!exe) {
    vscode.window.showErrorMessage('HPPrime.exe not found. Set hpprime.virtualCalculatorExe.');
    return;
  }
  emulator.launch(exe);
  if (wantEmulatorPanel()) showEmulatorPanel();
}

// Show the emulator in a VS Code panel: by default only when VS Code is
// connected to this machine remotely (a tunnel), where its window can't be
// seen.
function wantEmulatorPanel() {
  const mode = cfg().get('emulatorPanel');
  return mode === 'always' || (mode !== 'never' && !!vscode.env.remoteName);
}

function showEmulatorPanel() {
  emuview.show(ctx.extensionPath, { log, onStart: () => openEmulator() });
}

// ------------------------------------------------------------- delete app

// Move a folder to the Recycle Bin. Drives without one (network shares,
// some USB drives) can't do that, so offer a permanent delete instead.
// Returns 'trash', 'permanent', or null if the user cancelled.
async function removeFolder(dir) {
  const uri = vscode.Uri.file(dir);
  try {
    await vscode.workspace.fs.delete(uri, { recursive: true, useTrash: true });
    log(`Moved ${dir} to the Recycle Bin`);
    return 'trash';
  } catch (e) {
    log(`Recycle Bin unavailable for ${dir}: ${e.message}`);
  }
  const ok = await vscode.window.showWarningMessage(`${dir} can't go to the Recycle Bin.`, {
    modal: true,
    detail: "Its drive has no Recycle Bin (network drives like this one don't). " +
      "Delete it permanently instead? This can't be undone.",
  }, 'Delete Permanently');
  if (!ok) return null;
  await vscode.workspace.fs.delete(uri, { recursive: true, useTrash: false });
  log(`Permanently deleted ${dir}`);
  return 'permanent';
}

async function deleteApp(arg) {
  const fs = require('fs');
  const dir = await pickProject(arg);
  if (!dir) return;
  let name = path.basename(dir);
  try { name = project.readManifest(dir).name; } catch (_) { /* use folder name */ }

  // Is there a copy of this app on the Virtual Calculator?
  let emuCopy = null;
  try {
    const d = path.join(emulatorDir(), `${name}.hpappdir`);
    if (fs.existsSync(d)) emuCopy = d;
  } catch (_) { /* no emulator installed */ }
  const running = emuCopy ? await emulator.runningExe() : null;

  const buttons = ['Delete'];
  if (emuCopy) buttons.push('Delete Here and on Virtual Calculator');
  const choice = await vscode.window.showWarningMessage(`Delete the app "${name}"?`, {
    modal: true,
    detail: `The folder ${dir} will be moved to the Recycle Bin (or, on a drive without one, deleted after you confirm).` +
      (emuCopy ? `\n\n"${name}" is also on the Virtual Calculator.` +
        (running ? ' Removing it there will close the emulator (it saves first) and reopen it.' : '') : ''),
  }, ...buttons);
  if (!choice) return;

  try {
    // Close editors showing files from the app.
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        const uri = tab.input && tab.input.uri;
        if (uri && uri.fsPath.startsWith(dir + path.sep)) {
          await vscode.window.tabGroups.close(tab);
        }
      }
    }

    const root = (vscode.workspace.workspaceFolders || []).find((f) => f.uri.fsPath === dir);
    const how = await removeFolder(dir);
    if (!how) return;
    apps.refresh();

    if (choice !== 'Delete') {
      try {
        await withEmulatorClosed(async () => {
          await vscode.workspace.fs.delete(vscode.Uri.file(emuCopy), { recursive: true, useTrash: true });
          log(`Removed ${emuCopy}`);
        });
      } catch (e) {
        throw new Error(`the app folder was deleted, but it is still on the Virtual Calculator: ${e.message}`);
      }
    }
    vscode.window.showInformationMessage(`Deleted "${name}"${choice === 'Delete' ? '' : ' here and on the Virtual Calculator'}.` +
      (how === 'trash' ? ' You can restore it from the Recycle Bin.' : ''));

    // The app was the folder open in VS Code itself.
    if (root) {
      if (vscode.workspace.workspaceFolders.length > 1) {
        vscode.workspace.updateWorkspaceFolders(root.index, 1);
      } else {
        vscode.commands.executeCommand('workbench.action.closeFolder');
      }
    }
  } catch (e) {
    log(`Delete failed: ${e.message}`);
    vscode.window.showErrorMessage(`HP Prime: could not delete "${name}": ${e.message}`);
  }
}

// --------------------------------------------------------------- app icon

async function setIcon(arg) {
  const fs = require('fs');
  const dir = await pickProject(arg);
  if (!dir) return;
  const m = project.readManifest(dir);
  const iconPath = path.join(dir, m.icon);
  const size = cfg().get('iconSize') || 38;

  if (fs.existsSync(iconPath)) {
    const pick = await vscode.window.showQuickPick([
      { label: '$(file-media) Choose a new image...', id: 'choose' },
      { label: '$(trash) Remove the icon', id: 'remove', description: 'the app uses the default Python icon' },
    ], { placeHolder: `${m.name} has an icon` });
    if (!pick) return;
    if (pick.id === 'remove') {
      fs.rmSync(iconPath);
      apps.refresh();
      vscode.window.showInformationMessage(`Removed the icon from ${m.name}. Send the app again to update the calculator.`);
      return;
    }
  }

  const files = await vscode.window.showOpenDialog({
    canSelectMany: false,
    openLabel: 'Use as App Icon',
    title: `Icon for ${m.name}`,
    filters: { Images: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'tif', 'tiff'] },
  });
  if (!files) return;

  try {
    const original = await convertIcon(files[0].fsPath, iconPath, size);
    log(`Icon for ${m.name}: ${files[0].fsPath} (${original}) -> ${iconPath} (${size}x${size})`);
    apps.refresh();
    const act = await vscode.window.showInformationMessage(
      `Set the icon for ${m.name} (${size}x${size}). Send the app to see it on the calculator.`, 'Send Now');
    if (act) await sendApp({ projectDir: dir });
  } catch (e) {
    vscode.window.showErrorMessage(`HP Prime: could not use that image: ${e.message}`);
  }
}

async function calculatorInfo() {
  const r = await vscode.window.withProgress({
    location: vscode.ProgressLocation.Notification, title: 'Contacting the HP Prime...',
  }, () => deploy.runPrimelink(pythonCmd(), bundled('tools', 'primelink.py'), ['info']));
  if (!r.ok) {
    vscode.window.showErrorMessage(`HP Prime: ${r.error}`);
    return;
  }
  log(`${r.model}\n  ${r.strings.join('\n  ')}`);
  output.show(true);
  vscode.window.showInformationMessage(`Connected: ${r.model}`);
}

async function runOnPC(uri) {
  const dir = await pickProject(uri);
  if (!dir) return;
  await saveProjectFiles(dir);
  const m = project.readManifest(dir);
  const src = path.join(dir, m.src);
  const sep = process.platform === 'win32' ? ';' : ':';
  const term = vscode.window.createTerminal({
    name: `HP Prime: ${m.name}`,
    cwd: src,
    env: {
      // The app's own files come before shared ones, as on the calculator.
      PYTHONPATH: [bundled('python'), src, ...project.sharedDirsOf(dir, m), process.env.PYTHONPATH]
        .filter(Boolean).join(sep),
      HPPRIME_TRACE: cfg().get('traceOnRun') ? '1' : '0',
      HPPRIME_WARN: '1',
    },
  });
  term.show();
  term.sendText(`${deploy.pythonShellCommand(pythonCmd())} "${m.entry}"`);
}

// ------------------------------------------------------------ shared code

// The shared folder of a workspace folder: hpprime.sharedFolder (absolute,
// or relative to the workspace folder, e.g. "../shared"), else ./shared.
function sharedRootFor(wsRoot) {
  const setting = vscode.workspace.getConfiguration('hpprime', vscode.Uri.file(wsRoot)).get('sharedFolder') || '';
  return path.resolve(wsRoot, setting.trim() || project.SHARED_DIR);
}

function workspaceRootOf(insideDir) {
  return (vscode.workspace.workspaceFolders || [])
    .map((f) => f.uri.fsPath)
    .find((r) => insideDir === r || insideDir.startsWith(r + path.sep));
}

// The shared folder for apps under `insideDir`, if it exists.
function workspaceSharedDir(insideDir) {
  const fs = require('fs');
  const root = workspaceRootOf(insideDir);
  if (!root) return null;
  const d = sharedRootFor(root);
  return fs.existsSync(d) ? d : null;
}

const under = (d, root) => d.toLowerCase() === root.toLowerCase() || d.toLowerCase().startsWith(root.toLowerCase() + path.sep);

// Top-level shared folders for the sidebar: each workspace's shared folder,
// plus any folder an app lists that is not inside one of those.
function sharedTopDirs() {
  const fs = require('fs');
  const seen = new Map();
  for (const f of vscode.workspace.workspaceFolders || []) {
    const d = sharedRootFor(f.uri.fsPath);
    if (fs.existsSync(d)) seen.set(d.toLowerCase(), d);
  }
  const roots = [...seen.values()];
  for (const d of allProjects()) {
    try {
      for (const s of project.sharedDirsOf(d)) {
        if (fs.existsSync(s) && !roots.some((r) => under(s, r))) seen.set(s.toLowerCase(), s);
      }
    } catch (_) { /* unreadable prime.json */ }
  }
  return [...seen.values()];
}

// Every shared folder and library subfolder an app can use.
function allSharedDirs() {
  const seen = new Map();
  for (const top of sharedTopDirs()) {
    for (const d of project.sharedLibraries(top)) seen.set(d.toLowerCase(), d);
  }
  return [...seen.values()];
}

// "shared/physics/" for a library inside a shared folder.
function sharedLabel(d) {
  const top = sharedTopDirs().find((r) => under(d, r));
  if (!top) return `${path.basename(d)}/`;
  const rel = path.relative(top, d).split(path.sep).join('/');
  return `${path.basename(top)}/${rel ? rel + '/' : ''}`;
}

async function createSharedLibrary() {
  const fs = require('fs');
  const folders = vscode.workspace.workspaceFolders || [];
  if (!folders.length) {
    vscode.window.showWarningMessage('Open the folder that holds your apps first.');
    return;
  }
  const root = folders.length === 1 ? folders[0]
    : await vscode.window.showWorkspaceFolderPick({ placeHolder: 'Create the shared folder for...' });
  if (!root) return;
  const target = sharedRootFor(root.uri.fsPath);
  const existed = fs.existsSync(target);
  const dir = project.createSharedLibrary(target);
  log(`${existed ? 'Using' : 'Created'} shared folder ${dir}`);

  const apps_ = allProjects().filter((d) => d.startsWith(root.uri.fsPath + path.sep));
  const notLinked = apps_.filter((d) => !project.sharedDirsOf(d).some((s) => s.toLowerCase() === dir.toLowerCase()));
  if (notLinked.length) {
    const ok = await vscode.window.showInformationMessage(
      `Use the shared folder in ${notLinked.length === apps_.length ? 'all ' : ''}${plural(notLinked.length, 'app')}?`,
      { modal: true, detail: notLinked.map((d) => path.basename(d)).join(', ') + '\n\nThis adds "shared" to each app\'s prime.json. New apps use it automatically.' },
      'Use in All');
    if (ok) for (const d of notLinked) project.linkShared(d, dir);
  }
  apps.refresh();
  await configureIntelliSense(true);
  await vscode.window.showTextDocument(vscode.Uri.file(path.join(dir, 'constants.py')));
}

// Put the shared folder somewhere else, e.g. a parent folder that several
// workspaces share. Apps that used the old one are moved over.
async function setSharedFolder() {
  const fs = require('fs');
  const folders = vscode.workspace.workspaceFolders || [];
  if (!folders.length) {
    vscode.window.showWarningMessage('Open the folder that holds your apps first.');
    return;
  }
  const ws = folders.length === 1 ? folders[0]
    : await vscode.window.showWorkspaceFolderPick({ placeHolder: 'Set the shared folder for...' });
  if (!ws) return;
  const wsRoot = ws.uri.fsPath;
  const oldRoot = sharedRootFor(wsRoot);
  const pick = await vscode.window.showOpenDialog({
    canSelectFolders: true, canSelectFiles: false, canSelectMany: false,
    defaultUri: vscode.Uri.file(path.dirname(wsRoot)),
    openLabel: 'Use as Shared Folder',
    title: 'Choose (or make) the folder for shared libraries',
  });
  if (!pick || !pick.length) return;
  const newRoot = pick[0].fsPath;
  if (newRoot.toLowerCase() === oldRoot.toLowerCase()) return;
  if (under(wsRoot, newRoot)) {
    vscode.window.showErrorMessage('The shared folder cannot contain the workspace folder.');
    return;
  }
  const rel = path.relative(wsRoot, newRoot);
  const setting = rel.toLowerCase() === project.SHARED_DIR ? '' : (path.isAbsolute(rel) ? newRoot : rel.split(path.sep).join('/'));
  await vscode.workspace.getConfiguration('hpprime', ws.uri).update('sharedFolder', setting || undefined, vscode.ConfigurationTarget.WorkspaceFolder);
  log(`Shared folder: ${newRoot}`);

  // Apps that used the old folder (or a library in it) now use the same
  // library in the new one.
  const users = allProjects().filter((d) => d.startsWith(wsRoot + path.sep)).filter((d) => {
    try { return project.sharedDirsOf(d).some((s) => under(s, oldRoot)); } catch (_) { return false; }
  });
  if (users.length) {
    const ok = await vscode.window.showInformationMessage(
      `Point ${plural(users.length, 'app')} at the new shared folder?`,
      { modal: true, detail: `${users.map((d) => path.basename(d)).join(', ')}\n\nYour files are not moved. Move the contents of ${oldRoot} to ${newRoot} yourself if you want to keep them.` },
      'Update Apps');
    if (ok) {
      for (const d of users) {
        const m = project.readManifest(d);
        m.shared = project.sharedDirsOf(d, m).map((s) => {
          const target = under(s, oldRoot) ? path.join(newRoot, path.relative(oldRoot, s)) : s;
          return path.relative(d, target).split(path.sep).join('/') || '.';
        });
        project.writeManifest(d, m);
      }
    }
  }
  if (!fs.existsSync(newRoot) || !fs.readdirSync(newRoot).length) {
    const make = await vscode.window.showInformationMessage('The new shared folder is empty. Add the starter files (constants.py, common.py)?', 'Add Starter Files');
    if (make) project.createSharedLibrary(newRoot);
  }
  apps.refresh();
  await configureIntelliSense(true);
}

// Make a library subfolder in a shared folder and pick the apps that use it.
async function newSharedLibrary(arg) {
  const parent = arg && arg.sharedDir ? arg.sharedDir : sharedTopDirs()[0];
  if (!parent) {
    const go = await vscode.window.showInformationMessage('There is no shared folder yet.', 'Create Shared Folder');
    if (go) await createSharedLibrary();
    return;
  }
  const name = await vscode.window.showInputBox({
    prompt: `New library folder in ${sharedLabel(parent)}`,
    placeHolder: 'physics',
  });
  if (!name) return;
  let dir;
  try {
    dir = project.addSharedLibrary(parent, name);
  } catch (e) {
    vscode.window.showErrorMessage(e.message);
    return;
  }
  const mod = path.basename(dir).replace(/[^A-Za-z0-9_]/g, '_');
  let file = null;
  try { file = project.addSharedModule(dir, `${/^[0-9]/.test(mod) ? '_' + mod : mod}.py`); } catch (_) { /* name clash: leave it empty */ }
  apps.refresh();
  const picks = await vscode.window.showQuickPick(
    allProjects().map((d) => ({ label: project.readManifest(d).name, description: path.basename(path.dirname(d)), dir: d })),
    { canPickMany: true, placeHolder: `Apps that use ${sharedLabel(dir)} (Esc for none)` });
  for (const p of picks || []) project.linkShared(p.dir, dir);
  apps.refresh();
  await configureIntelliSense(true);
  if (file) await vscode.window.showTextDocument(vscode.Uri.file(file));
}

async function addSharedFile(sharedDir) {
  const name = await vscode.window.showInputBox({
    prompt: `New shared module in ${sharedLabel(sharedDir)}`,
    placeHolder: 'utils.py',
    validateInput: (v) => (v ? project.validateModuleName(v.replace(/\.py$/i, '') + '.py') : 'Enter a file name.'),
  });
  if (!name) return;
  try {
    const file = project.addSharedModule(sharedDir, name);
    apps.refresh();
    await vscode.window.showTextDocument(vscode.Uri.file(file));
  } catch (e) {
    vscode.window.showErrorMessage(e.message);
  }
}

// Link an app to a shared folder (or unlink it).
async function useShared(arg) {
  const dir = await pickProject(arg);
  if (!dir) return;
  const m = project.readManifest(dir);
  const linked = project.sharedDirsOf(dir, m);
  const choices = allSharedDirs().map((d) => ({
    label: sharedLabel(d), description: d, dir: d,
    picked: linked.some((l) => l.toLowerCase() === d.toLowerCase()),
  }));
  if (!choices.length) {
    const go = await vscode.window.showInformationMessage('There is no shared folder yet.', 'Create Shared Folder');
    if (go) await createSharedLibrary();
    return;
  }
  const picks = await vscode.window.showQuickPick(choices, {
    canPickMany: true, placeHolder: `Shared folders ${m.name} uses`,
  });
  if (!picks) return;
  m.shared = picks.map((p) => path.relative(dir, p.dir).split(path.sep).join('/'));
  project.writeManifest(dir, m);
  apps.refresh();
  vscode.window.showInformationMessage(picks.length
    ? `${m.name} now uses ${picks.map((p) => p.label).join(', ')}.`
    : `${m.name} no longer uses a shared folder.`);
}

// After a shared file is saved, offer to update every app that uses it.
async function onSharedSaved(doc, context) {
  if (doc.uri.scheme !== 'file' || !/\.py$/i.test(doc.uri.fsPath)) return;
  if (context.workspaceState.get('hpprime.quietSharedSaves')) return;
  const dirOf = path.dirname(doc.uri.fsPath).toLowerCase();
  const shared = allSharedDirs().find((d) => d.toLowerCase() === dirOf);
  if (!shared) return;
  const users = allProjects().filter((d) => {
    try { return project.sharedDirsOf(d).some((s) => s.toLowerCase() === dirOf); } catch (_) { return false; }
  });
  if (!users.length) return;
  const choice = await vscode.window.showInformationMessage(
    `${path.basename(doc.uri.fsPath)} is shared by ${plural(users.length, 'app')}. ` +
    'Each app gets the change the next time it is sent.', 'Send All Now', "Don't Show Again");
  if (choice === 'Send All Now') await sendAll({ sharedDir: shared });
  else if (choice === "Don't Show Again") await context.workspaceState.update('hpprime.quietSharedSaves', true);
}

// Point Pylance at the bundled hpprime package so imports resolve.
async function configureIntelliSense(silent) {
  const libDir = bundled('python');
  const py = vscode.workspace.getConfiguration('python.analysis');
  const target = (vscode.workspace.workspaceFolders || []).length
    ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
  const paths = (py.get('extraPaths') || []).filter((p) => !/hp-prime-studio.*[\\/]python$/.test(p));
  paths.push(libDir);
  // Shared folders, so `from constants import *` resolves in every app.
  for (const d of allSharedDirs()) if (!paths.includes(d)) paths.push(d);
  await py.update('extraPaths', paths, target);
  if (!silent) vscode.window.showInformationMessage('IntelliSense now knows the hpprime module.');
}

// ------------------------------------------------------------------ activate

function activate(context) {
  ctx = context;
  output = vscode.window.createOutputChannel('HP Prime');
  apps = new AppsProvider(() => sharedTopDirs());
  calc = new CalculatorProvider();
  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('hpprime.apps', apps),
    vscode.window.registerTreeDataProvider('hpprime.calculator', calc));
  const reg = (id, fn) => context.subscriptions.push(vscode.commands.registerCommand(id, fn));

  reg('hpprime.newApp', newApp);
  reg('hpprime.addFile', addFile);
  reg('hpprime.build', (u) => buildApp(u, false));
  reg('hpprime.send', (u) => sendApp(u));
  reg('hpprime.sendUsb', (u) => sendApp(u, 'usb'));
  reg('hpprime.sendConnectivityKit', (u) => sendApp(u, 'connectivityKit'));
  reg('hpprime.sendVirtual', (u) => sendApp(u, 'virtualCalculator'));
  reg('hpprime.runOnPC', runOnPC);
  reg('hpprime.calculatorInfo', calculatorInfo);
  reg('hpprime.configureIntelliSense', () => configureIntelliSense(false));
  reg('hpprime.installUsbSupport', installUsbSupport);
  reg('hpprime.receiveVirtual', receiveFromEmulator);
  reg('hpprime.openVirtualCalculator', openEmulator);
  reg('hpprime.showEmulator', showEmulatorPanel);
  calcvault.register(context, log);
  reg('hpprime.deleteApp', deleteApp);
  reg('hpprime.setIcon', setIcon);
  reg('hpprime.createSharedLibrary', createSharedLibrary);
  reg('hpprime.useShared', useShared);
  reg('hpprime.setSharedFolder', setSharedFolder);
  reg('hpprime.newSharedLibrary', newSharedLibrary);
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration('hpprime.sharedFolder')) apps.refresh();
  }));
  reg('hpprime.sendAll', (arg) => sendAll(arg));
  context.subscriptions.push(vscode.workspace.onDidSaveTextDocument((d) => onSharedSaved(d, context)));
  reg('hpprime.refreshCalculator', startWatcher);
  reg('hpprime.refreshApps', () => apps.refresh());
  reg('hpprime.showLog', () => output.show(true));
  reg('hpprime.focusSidebar', () => vscode.commands.executeCommand('workbench.view.extension.hpprime'));
  reg('hpprime.openBuildFolder', async (u) => {
    const dir = await pickProject(u);
    if (dir) vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(path.join(dir, 'build')));
  });

  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  status.text = '$(rocket) Send to Prime';
  status.tooltip = 'Build this HP Prime app and send it to the calculator';
  status.command = 'hpprime.send';
  connStatus = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 49);
  context.subscriptions.push(status, connStatus, output, { dispose: () => stopWatch && stopWatch() });

  const watcher = vscode.workspace.createFileSystemWatcher('**/{prime.json,*.py,note.txt,icon.png}');
  const onFs = () => apps.refresh();
  watcher.onDidCreate(onFs); watcher.onDidDelete(onFs); watcher.onDidChange((u) => {
    if (path.basename(u.fsPath) === project.MANIFEST) onFs();
  });
  context.subscriptions.push(watcher, vscode.workspace.onDidChangeWorkspaceFolders(onFs));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration('hpprime.pythonPath')) startWatcher();
  }));
  startWatcher();

  const refresh = () => {
    const ed = vscode.window.activeTextEditor;
    const inApp = ed && ed.document.uri.scheme === 'file' && project.findProjectDir(ed.document.uri.fsPath);
    vscode.commands.executeCommand('setContext', 'hpprime.inApp', !!inApp);
    vscode.commands.executeCommand('setContext', 'hpprime.hasApps', (vscode.workspace.workspaceFolders || [])
      .some((f) => project.findProjects(f.uri.fsPath).length > 0));
    if (inApp) status.show(); else status.hide();
  };
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(refresh));
  refresh();

  if (cfg().get('configureIntelliSense') && (vscode.workspace.workspaceFolders || []).some(
    (f) => project.findProjects(f.uri.fsPath).length)) {
    const extra = vscode.workspace.getConfiguration('python.analysis').get('extraPaths') || [];
    if (!extra.includes(bundled('python'))) configureIntelliSense(true);
  }
}

function deactivate() {
  emuview.dispose();
}

module.exports = { activate, deactivate };
