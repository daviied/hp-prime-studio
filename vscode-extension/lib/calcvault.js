'use strict';
// CalcVault in VS Code: the web app in a panel, a list of calculators in the
// sidebar, and each calculator as a MicroPython program (CalcVault's own
// converter, hpprime2/sync/cvsync/pyexport.py) in a read-only editor to copy
// from. Nothing here writes into an app.

const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const { startProxy } = require('./cvproxy');
const deploy = require('./deploy');

const SCHEME = 'calcvault-py';
const COOKIE_KEY = 'hpprime.calcvault.session';
const COOKIE = 'cv_session';   // the server's session cookie (backend/app/main.py)

// The CalcVault sync tool's folder (hpprime2/sync, `python -m cvsync`).
function syncToolDir() {
  const base = process.env.APPDATA || path.join(os.homedir(), '.config');
  return path.join(base, 'CalcVaultSync');
}

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; }
}

// ------------------------------------------------------------------ session

class Session {
  constructor(secrets, log) {
    this.secrets = secrets;
    this.log = log;
    this.value = null;     // the session cookie's value
  }

  async load(serverUrl) {
    this.value = (await this.secrets.get(COOKIE_KEY)) || null;
    if (!this.value) this.value = this.fromSyncTool(serverUrl);
  }

  // The sync tool keeps a 30-day session cookie (LWP format); use it so
  // there is nothing to sign in to if the sync tool already is.
  fromSyncTool(serverUrl) {
    let text;
    try { text = fs.readFileSync(path.join(syncToolDir(), 'session.cookies'), 'utf8'); } catch (_) { return null; }
    let host = '';
    try { host = new URL(serverUrl).hostname.toLowerCase(); } catch (_) { /* no server yet */ }
    for (const line of text.split(/\r?\n/)) {
      const m = new RegExp(`^Set-Cookie3:\\s*${COOKIE}=("([^"]*)"|[^;]*)`).exec(line);
      if (!m) continue;
      const exp = (/expires="([^"]+)"/.exec(line) || [])[1];
      if (exp && Date.parse(exp.replace(' ', 'T')) < Date.now()) continue;
      const dom = (/domain="?\.?([^";]+)/.exec(line) || [])[1] || '';
      if (host && dom && dom.toLowerCase() !== host) continue;
      this.log('CalcVault: using the sync tool\'s session');
      return m[2] !== undefined ? m[2] : m[1];
    }
    return null;
  }

  cookieHeader() {
    return this.value ? `${COOKIE}=${this.value}` : '';
  }

  absorb(setCookies) {
    for (const c of [].concat(setCookies)) {
      const m = new RegExp(`^${COOKIE}=([^;]*)`).exec(c);
      if (!m) continue;
      const gone = !m[1] || /max-age=0/i.test(c) || /expires=Thu, 01 Jan 1970/i.test(c);
      this.value = gone ? null : m[1];
      if (this.value) this.secrets.store(COOKIE_KEY, this.value);
      else this.secrets.delete(COOKIE_KEY);
    }
  }
}

// ------------------------------------------------------------------- client

class CalcVault {
  constructor(context, log) {
    this.context = context;
    this.log = log;
    this.session = new Session(context.secrets, log);
    this.focusId = null;           // calculator open in the panel
    this.cache = new Map();        // calc id -> { code, filename, name }
    this.proxy = null;
  }

  server() {
    const configured = (vscode.workspace.getConfiguration('hpprime').get('calcvaultUrl') || '').trim();
    let url = configured || ((readJson(path.join(syncToolDir(), 'config.json')) || {}).server || '');
    if (url && !/^https?:\/\//.test(url)) url = `https://${url}`;
    return url.replace(/\/+$/, '');
  }

  request(method, p, body) {
    return new Promise((resolve, reject) => {
      let up;
      try { up = new URL(this.server() + p); } catch (_) { reject(new Error('No CalcVault address set.')); return; }
      const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
      const headers = { accept: 'application/json' };
      if (data) Object.assign(headers, { 'content-type': 'application/json', 'content-length': data.length });
      const cookie = this.session.cookieHeader();
      if (cookie) headers.cookie = cookie;
      const req = (up.protocol === 'https:' ? https : http).request(up, { method, headers, timeout: 30000 }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          if (res.headers['set-cookie']) this.session.absorb(res.headers['set-cookie']);
          resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') });
        });
      });
      req.on('timeout', () => req.destroy(new Error('timed out')));
      req.on('error', (e) => reject(new Error(`CalcVault could not be reached: ${e.message}`)));
      req.end(data);
    });
  }

  async json(p) {
    const r = await this.request('GET', p);
    if (r.status === 401) throw Object.assign(new Error('Not signed in to CalcVault.'), { auth: true });
    if (r.status >= 400) throw new Error(detail(r) || `CalcVault: ${p} failed (${r.status})`);
    return JSON.parse(r.text);
  }

  async login(password) {
    const r = await this.request('POST', '/api/login', { password });
    if (r.status >= 400) throw new Error(detail(r) || `Sign-in failed (${r.status})`);
  }

  // { code, filename } for one calculator.
  async python(id) {
    const r = await this.request('GET', `/api/calculators/${id}/micropython`);
    if (r.status === 200) {
      const filename = (/filename="([^"]+)"/.exec(r.headers['content-disposition'] || '') || [])[1] || 'calc.py';
      return { code: r.text, filename };
    }
    if (r.status === 401) throw Object.assign(new Error('Not signed in to CalcVault.'), { auth: true });
    // 404 "Not Found" is FastAPI's answer for a route the server doesn't
    // have (an older server); 503 means it has the route but not the code.
    if (r.status === 503 || (r.status === 404 && detail(r) === 'Not Found')) return this.pythonLocally(id);
    throw new Error(detail(r) || `Export failed (${r.status})`);
  }

  // The same converter, run here from a CalcVault checkout.
  async pythonLocally(id) {
    const dir = converterDir();
    if (!dir) {
      throw new Error('This CalcVault server cannot export to Python yet, and no local copy of the converter was found. '
        + 'Set hpprime.calcvaultConverterPath to the hpprime2/sync folder of your CalcVault checkout.');
    }
    const [calc, tree] = await Promise.all([this.json(`/api/calculators/${id}`), this.json('/api/tree')]);
    const tool = path.join(this.context.extensionPath, 'tools', 'cvexport.py');
    const python = vscode.workspace.getConfiguration('hpprime').get('pythonPath');
    const r = await deploy.runPythonJson(python, [tool, dir], JSON.stringify({ calc, tree }));
    if (!r.ok) throw new Error(`Converter: ${r.error}`);
    this.log(`CalcVault: converted calculator ${id} with ${dir} (the server has no export yet)`);
    return { code: r.code, filename: r.filename };
  }

  async ensureProxy() {
    if (!this.proxy) {
      this.proxy = await startProxy(() => this.server(), this.session, {
        log: this.log,
        onFocus: (id) => { this.focusId = Number(id); },
      });
    }
    return this.proxy;
  }

  dispose() {
    if (this.proxy) this.proxy.close();
  }
}

function detail(r) {
  try { return JSON.parse(r.text).detail; } catch (_) { return null; }
}

function converterDir() {
  const configured = (vscode.workspace.getConfiguration('hpprime').get('calcvaultConverterPath') || '').trim();
  const candidates = configured ? [configured]
    : [path.join(os.homedir(), 'security', 'calcvault', 'hpprime2', 'sync'), path.join(os.homedir(), 'calcvault', 'hpprime2', 'sync')];
  return candidates.find((d) => fs.existsSync(path.join(d, 'cvsync', 'pyexport.py'))) || null;
}

// ------------------------------------------------------------------ sidebar

class CalcTree {
  constructor(cv) {
    this.cv = cv;
    this.data = null;
    this._emitter = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._emitter.event;
  }

  refresh() {
    this.data = null;
    this._emitter.fire();
  }

  getTreeItem(el) {
    return el;
  }

  async getChildren(el) {
    if (!el) {
      const state = !this.cv.server() ? 'noserver' : 'ok';
      if (state === 'noserver') { await setState('noserver'); return []; }
      try {
        this.data = await this.cv.json('/api/tree');
        await setState('ok');
      } catch (e) {
        await setState(e.auth ? 'signedout' : 'error');
        if (!e.auth) vscode.window.showWarningMessage(e.message);
        return [];
      }
    }
    if (!this.data) return [];
    const parent = el ? el.folderId : null;
    const folders = this.data.folders.filter((f) => (f.parent_id || null) === parent).map((f) => {
      const it = new vscode.TreeItem(f.name, vscode.TreeItemCollapsibleState.Collapsed);
      it.folderId = f.id;
      it.contextValue = 'cvFolder';
      it.iconPath = new vscode.ThemeIcon('folder');
      return it;
    });
    const calcs = this.data.calculators
      .filter((c) => (c.folder_id || null) === parent && (c.kind || 'calc') === 'calc')
      .map((c) => {
        const it = new vscode.TreeItem(c.name, vscode.TreeItemCollapsibleState.None);
        it.calcId = c.id;
        it.calcName = c.name;
        it.contextValue = 'cvCalc';
        it.iconPath = new vscode.ThemeIcon('symbol-operator');
        it.tooltip = `${c.name}\nClick to see it as Python`;
        it.command = { command: 'hpprime.cvShowPython', title: 'Show Python', arguments: [it] };
        return it;
      });
    return [...folders, ...calcs];
  }
}

function setState(s) {
  return vscode.commands.executeCommand('setContext', 'hpprime.cvState', s);
}

// ------------------------------------------------------------------- panel

let panel = null;

async function showPanel(cv) {
  if (!cv.server()) {
    vscode.window.showWarningMessage('Set your CalcVault address first.', 'Set Address')
      .then((c) => c && vscode.commands.executeCommand('hpprime.cvSetServer'));
    return;
  }
  if (panel) { panel.reveal(); return; }
  const { port } = await cv.ensureProxy();
  // Through a tunnel this forwards the port to the client.
  const local = await vscode.env.asExternalUri(vscode.Uri.parse(`http://127.0.0.1:${port}/`));
  const src = local.toString(true);
  const origin = `${local.scheme}://${local.authority}`;
  panel = vscode.window.createWebviewPanel('hpprime.calcvault', 'CalcVault', vscode.ViewColumn.Active,
    { enableScripts: false, retainContextWhenHidden: true });
  panel.iconPath = new vscode.ThemeIcon('symbol-operator');
  panel.webview.html = `<!DOCTYPE html><html><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${origin}; style-src 'unsafe-inline';">
<style>html,body{margin:0;padding:0;height:100%;overflow:hidden}iframe{border:0;width:100%;height:100%}</style></head>
<body><iframe src="${src}" allow="clipboard-read; clipboard-write"></iframe></body></html>`;
  panel.onDidDispose(() => { panel = null; });
}

// ------------------------------------------------------------ python view

class PythonDocs {
  constructor(cv) {
    this.cv = cv;
    this._emitter = new vscode.EventEmitter();
    this.onDidChange = this._emitter.event;
  }

  static uri(id, filename) {
    return vscode.Uri.from({ scheme: SCHEME, path: `/${id}/${filename}` });
  }

  static idOf(uri) {
    return Number(uri.path.split('/')[1]);
  }

  async provideTextDocumentContent(uri) {
    const id = PythonDocs.idOf(uri);
    let hit = this.cv.cache.get(id);
    if (!hit) {
      try {
        hit = await this.cv.python(id);
        this.cv.cache.set(id, hit);
      } catch (e) {
        return `# Could not get this calculator from CalcVault:\n# ${e.message}\n`;
      }
    }
    return hit.code;
  }

  update(uri) {
    this._emitter.fire(uri);
  }
}

// ---------------------------------------------------------------- commands

function register(context, log) {
  const cv = new CalcVault(context, log);
  const tree = new CalcTree(cv);
  const docs = new PythonDocs(cv);
  const reg = (id, fn) => context.subscriptions.push(vscode.commands.registerCommand(id, fn));

  cv.session.load(cv.server()).then(() => tree.refresh());
  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('hpprime.calcvault', tree),
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, docs),
    { dispose: () => cv.dispose() },
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('hpprime.calcvaultUrl')) tree.refresh();
    }),
  );

  // Open a calculator's Python, fetched fresh.
  const showPython = async (id, name) => {
    let hit;
    try {
      hit = await vscode.window.withProgress({ location: { viewId: 'hpprime.calcvault' } }, () => cv.python(id));
    } catch (e) {
      if (e.auth) return signIn();
      vscode.window.showErrorMessage(e.message);
      return;
    }
    cv.cache.set(id, Object.assign(hit, { name }));
    const uri = PythonDocs.uri(id, hit.filename);
    docs.update(uri);
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.languages.setTextDocumentLanguage(doc, 'python');
    await vscode.window.showTextDocument(doc, { preview: false, viewColumn: vscode.ViewColumn.Beside });
  };

  const signIn = async () => {
    if (!cv.server()) return vscode.commands.executeCommand('hpprime.cvSetServer');
    const password = await vscode.window.showInputBox({
      prompt: `CalcVault password for ${cv.server()}`, password: true, ignoreFocusOut: true,
    });
    if (!password) return;
    try {
      await cv.login(password);
      tree.refresh();
    } catch (e) {
      vscode.window.showErrorMessage(e.message);
    }
  };

  reg('hpprime.cvShowPython', (arg) => arg && showPython(arg.calcId, arg.calcName));
  reg('hpprime.cvCopyPython', async (arg) => {
    try {
      let code;
      if (arg && arg.calcId) code = (await cv.python(arg.calcId)).code;
      else {
        const ed = vscode.window.activeTextEditor;
        if (!ed || ed.document.uri.scheme !== SCHEME) return;
        code = ed.document.getText();
      }
      await vscode.env.clipboard.writeText(code);
      vscode.window.setStatusBarMessage('$(check) CalcVault Python copied', 3000);
    } catch (e) {
      if (e.auth) return signIn();
      vscode.window.showErrorMessage(e.message);
    }
  });
  reg('hpprime.cvUpdatePython', async () => {
    const ed = vscode.window.activeTextEditor;
    if (!ed || ed.document.uri.scheme !== SCHEME) return;
    const id = PythonDocs.idOf(ed.document.uri);
    cv.cache.delete(id);
    docs.update(ed.document.uri);
    vscode.window.setStatusBarMessage('$(sync) Updated from CalcVault', 3000);
  });
  reg('hpprime.cvOpenPanel', () => showPanel(cv));
  reg('hpprime.cvPythonForOpen', async () => {
    let id = cv.focusId;
    if (!id) {
      try { id = (await cv.json('/api/hp-focus') || {}).calc_id; } catch (e) { if (e.auth) return signIn(); }
    }
    if (!id) {
      vscode.window.showInformationMessage('Open a calculator in CalcVault first.');
      return;
    }
    const c = ((tree.data && tree.data.calculators) || []).find((x) => x.id === id);
    await showPython(id, c ? c.name : String(id));
  });
  reg('hpprime.cvRefresh', () => tree.refresh());
  reg('hpprime.cvSignIn', signIn);
  reg('hpprime.cvSetServer', async () => {
    const url = await vscode.window.showInputBox({
      prompt: 'CalcVault web address', value: cv.server(), placeHolder: 'https://calc.example.com', ignoreFocusOut: true,
    });
    if (url === undefined) return;
    await vscode.workspace.getConfiguration('hpprime').update('calcvaultUrl', url.trim(), vscode.ConfigurationTarget.Global);
    await cv.session.load(cv.server());
    tree.refresh();
  });
  return cv;
}

module.exports = { register };
