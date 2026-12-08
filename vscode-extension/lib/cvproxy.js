'use strict';
// A private proxy on 127.0.0.1 that lets the CalcVault web app run inside a
// VS Code panel. The real server forbids framing (X-Frame-Options) and its
// session cookie is SameSite=Lax, which a framed page would not send. So the
// proxy keeps the session cookie itself (the page never sees it), adds it to
// every request, and drops the frame block from responses. Nothing about the
// server changes. It listens on 127.0.0.1 only.

const http = require('http');
const https = require('https');
const net = require('net');
const tls = require('tls');

// `session` has cookieHeader() and absorb(setCookieHeaders);
// `onFocus(calcId)` is called when the page opens a calculator.
function startProxy(getUpstream, session, { log, onFocus }) {
  const server = http.createServer((req, res) => {
    let up;
    try { up = new URL(getUpstream()); } catch (_) {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('Set hpprime.calcvaultUrl to your CalcVault address.');
      return;
    }
    const mod = up.protocol === 'https:' ? https : http;
    const headers = Object.assign({}, req.headers);
    delete headers.cookie;
    delete headers.referer;
    headers.host = up.host;
    if (headers.origin) headers.origin = up.origin;
    const cookie = session.cookieHeader();
    if (cookie) headers.cookie = cookie;

    const preq = mod.request({
      hostname: up.hostname, port: up.port || (up.protocol === 'https:' ? 443 : 80),
      path: req.url, method: req.method, headers,
    }, (pres) => {
      const h = Object.assign({}, pres.headers);
      if (h['set-cookie']) {
        session.absorb(h['set-cookie']);
        delete h['set-cookie'];
      }
      delete h['x-frame-options'];
      delete h['strict-transport-security'];
      if (h['content-security-policy']) {
        h['content-security-policy'] = h['content-security-policy'].replace(/frame-ancestors[^;]*;?/i, '');
      }
      if (h.location && h.location.startsWith(up.origin)) h.location = h.location.slice(up.origin.length) || '/';
      res.writeHead(pres.statusCode, h);
      pres.pipe(res);
    });
    preq.on('error', (e) => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
      res.end(`CalcVault could not be reached: ${e.message}`);
    });

    if (req.method === 'PUT' && req.url === '/api/hp-focus') {
      // Note which calculator the panel opened, then pass the request on.
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks);
        try { const id = JSON.parse(body.toString()).calc_id; if (id) onFocus(id); } catch (_) { /* not ours to judge */ }
        preq.end(body);
      });
    } else {
      req.pipe(preq);
    }
  });

  // Live updates (/api/live) are a WebSocket: pass the raw connection through.
  server.on('upgrade', (req, socket, head) => {
    let up;
    try { up = new URL(getUpstream()); } catch (_) { socket.destroy(); return; }
    const secure = up.protocol === 'https:';
    const port = Number(up.port) || (secure ? 443 : 80);
    const conn = secure
      ? tls.connect({ host: up.hostname, port, servername: up.hostname })
      : net.connect(port, up.hostname);
    conn.on(secure ? 'secureConnect' : 'connect', () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const k = req.rawHeaders[i];
        const lk = k.toLowerCase();
        if (lk === 'host' || lk === 'cookie' || lk === 'origin') continue;
        lines.push(`${k}: ${req.rawHeaders[i + 1]}`);
      }
      lines.push(`Host: ${up.host}`, `Origin: ${up.origin}`);
      const cookie = session.cookieHeader();
      if (cookie) lines.push(`Cookie: ${cookie}`);
      conn.write(lines.join('\r\n') + '\r\n\r\n');
      if (head && head.length) conn.write(head);
      socket.pipe(conn).pipe(socket);
    });
    const close = () => { socket.destroy(); conn.destroy(); };
    conn.on('error', close);
    socket.on('error', close);
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      log(`CalcVault proxy on http://127.0.0.1:${server.address().port}`);
      resolve({ port: server.address().port, close: () => server.close() });
    });
  });
}

module.exports = { startProxy };
