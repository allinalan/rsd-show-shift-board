'use strict';
// A test's stand-in server, on a local port when the machine allows one and on a socket file when it does not.
//
// The workroom runs every suite contained (~/ai-system/lib/contain): no IP socket at all, 127.0.0.1 included, but a
// socket file under the run folder is allowed. A suite whose stand-in server listens on 127.0.0.1 therefore failed
// there as "needs network", and the workroom held that against every change to the repo (2026-12-01, Drop Shift).
//
//   const { listenLocal, deadAddress, childEnv } = require('<path to>/local-server.cjs');
//   const base = await listenLocal(server, 'board');   // 'http://127.0.0.1:<port>' or 'http://board.sock.test'
//   execFile(node, [...], { env: { ...childEnv(), PATH: ..., URL: base } });
//
// On the mini nothing changes: the port opens, base is http://127.0.0.1:<port>, childEnv() is {} and this file
// patches nothing. Only when the port is refused (EPERM/EACCES) does it:
//   - listen on <tmpdir>/<name>-<pid>.sock (contained, tmpdir is inside the run folder, and short: AF_UNIX paths
//     are limited to 104 bytes);
//   - name that socket by a made-up host, <name>.sock.test (.test never resolves, so nothing can reach out by it);
//   - send fetch() to that host over the socket file, in this process and, through NODE_OPTIONS --require of this
//     same file, in every node process started with childEnv() (and in their children, which inherit the env);
//   - answer a curl started for that host (a job's webhook fallback runs /usr/bin/curl) with a stand-in, below.
// Every other address is untouched: fetch() and curl to it behave exactly as before, refusals included.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const cp = require('child_process');

const VAR = 'TEST_FETCH_SOCKETS';             // {"<host>": "<socket file>"} as JSON
const sockets = () => { try { return JSON.parse(process.env[VAR] || '{}'); } catch { return {}; } };
const sockFor = url => { try { return sockets()[new URL(url).host] || null; } catch { return null; } };

function fetchOverSocket(sock, req) {
  return new Promise(async (resolve, reject) => {
    const u = new URL(req.url);
    let body = null;
    if (req.method !== 'GET' && req.method !== 'HEAD') body = Buffer.from(await req.arrayBuffer());
    const headers = {};
    for (const [k, v] of req.headers) headers[k] = v;
    headers.host = u.host;
    if (body) headers['content-length'] = String(body.length);
    const fail = e => reject(Object.assign(new TypeError('fetch failed'), { cause: e }));
    if (req.signal && req.signal.aborted) return reject(req.signal.reason);
    const r = http.request({ socketPath: sock, method: req.method, path: u.pathname + u.search, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('error', fail);
      res.on('end', () => {
        const h = new Headers();
        for (const [k, v] of Object.entries(res.headers)) for (const x of [].concat(v)) h.append(k, x);
        const empty = req.method === 'HEAD' || [101, 204, 205, 304].includes(res.statusCode);
        resolve(new Response(empty ? null : Buffer.concat(chunks), { status: res.statusCode, statusText: res.statusMessage, headers: h }));
      });
    });
    r.on('error', fail);
    if (req.signal) req.signal.addEventListener('abort', () => { r.destroy(); reject(req.signal.reason); }, { once: true });
    r.end(body || undefined);
  });
}

// curl for a socket host. The contained runner never runs /usr/bin/curl (contain.py NEVER_RUN), so a curl the code
// under test starts for a socket host runs this file instead (`node local-server.cjs --curl <curl's own arguments>`):
// the same request over the socket file, and curl's exit codes for what the code reads back: 0 for any HTTP answer
// (curl without -f), 7 for nothing listening, 28 for no answer within -m. A curl for any other address is curl.
const isCurl = file => path.basename(String(file)) === 'curl';
const curlUrl = args => (Array.isArray(args) ? args.find(a => /^https?:\/\//.test(String(a)) && sockFor(a)) : null);

function curlStandIn(args) {
  let method = null, data = null, maxS = 0, url = null;
  const headers = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-X' || a === '--request') method = args[++i];
    else if (a === '-H' || a === '--header') { const h = args[++i], c = h.indexOf(':'); headers[h.slice(0, c).trim().toLowerCase()] = h.slice(c + 1).trim(); }
    else if (a === '-d' || a === '--data' || a === '--data-raw' || a === '--data-binary') data = args[++i];
    else if (a === '-m' || a === '--max-time') maxS = Number(args[++i]);
    else if (/^https?:\/\//.test(a)) url = a;
  }
  const sock = sockFor(url);
  if (!sock) { process.stderr.write('local-server --curl: ' + url + ' is not a socket host\n'); process.exit(2); }
  const u = new URL(url);
  const body = data === null ? null : Buffer.from(data);
  if (body) { headers['content-length'] = String(body.length); headers['content-type'] = headers['content-type'] || 'application/x-www-form-urlencoded'; }
  headers.host = u.host;
  const r = http.request({ socketPath: sock, method: method || (body ? 'POST' : 'GET'), path: u.pathname + u.search, headers }, res => {
    res.pipe(process.stdout);
    res.on('end', () => process.exit(0));
  });
  r.on('error', e => { process.stderr.write('curl: (7) ' + e.code + '\n'); process.exit(7); });
  if (maxS > 0) setTimeout(() => { process.stderr.write('curl: (28) timed out\n'); process.exit(28); }, maxS * 1000).unref();
  r.end(body || undefined);
}

let installed = false;
function install() {
  if (installed) return;
  installed = true;
  const realFetch = globalThis.fetch;
  globalThis.fetch = function fetch(input, init) {
    const req = new Request(input, init);
    const sock = sockFor(req.url);
    return sock ? fetchOverSocket(sock, req) : realFetch(input, init);
  };
  for (const name of ['execFile', 'execFileSync', 'spawn', 'spawnSync']) {
    const real = cp[name];
    cp[name] = function (file, args, ...rest) {
      if (!isCurl(file) || !curlUrl(args)) return real.call(this, file, args, ...rest);
      // the stand-in, with NODE_OPTIONS cleared: this file must run as the program, not be preloaded into it
      const hasOpts = rest[0] && typeof rest[0] === 'object';
      const opts = hasOpts ? rest[0] : {};
      const env = { ...(opts.env || process.env), NODE_OPTIONS: '' };
      return real.call(this, process.execPath, [__filename, '--curl', ...args], { ...opts, env }, ...(hasOpts ? rest.slice(1) : rest));
    };
  }
}
if (require.main === module && process.argv[2] === '--curl') curlStandIn(process.argv.slice(3));
else if (process.env[VAR]) install();          // loaded by --require in a child of a suite that fell back

function listenOn(server, ...where) {
  return new Promise((resolve, reject) => {
    const onError = e => { server.off('listening', onListening); reject(e); };
    const onListening = () => { server.off('error', onError); resolve(); };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(...where);
  });
}

let noted = false;
function fallBack(name) {
  const host = name + '.sock.test';
  const sock = path.join(os.tmpdir(), name + '-' + process.pid + '.sock');
  try { fs.unlinkSync(sock); } catch {}
  process.env[VAR] = JSON.stringify({ ...sockets(), [host]: sock });
  const opt = '--require ' + JSON.stringify(__filename);
  if (!String(process.env.NODE_OPTIONS || '').includes(opt)) process.env.NODE_OPTIONS = ((process.env.NODE_OPTIONS || '') + ' ' + opt).trim();
  install();
  if (!noted) {                                // stderr: a suite may have silenced console.log
    noted = true;
    process.stderr.write('note: no local port here (a contained run): the stand-in servers answer on socket files (' + path.relative(process.cwd(), __filename) + ')\n');
  }
  return { host, sock };
}

const refused = e => e && (e.code === 'EPERM' || e.code === 'EACCES');

// Listen; -> the base URL to give the code under test.
async function listenLocal(server, name) {
  try {
    await listenOn(server, 0, '127.0.0.1');
    return 'http://127.0.0.1:' + server.address().port;
  } catch (e) {
    if (!refused(e)) throw e;
  }
  const { host, sock } = fallBack(name);
  await listenOn(server, sock);
  return 'http://' + host;
}

// An address nothing answers at (connection refused); -> its base URL.
async function deadAddress(name) {
  const probe = http.createServer();
  try {
    await listenOn(probe, 0, '127.0.0.1');
    const port = probe.address().port;
    await new Promise(r => probe.close(r));
    return 'http://127.0.0.1:' + port;
  } catch (e) {
    if (!refused(e)) throw e;
  }
  // a socket file whose listener has gone: a connect to it is refused (ECONNREFUSED), as a closed port is
  const { host, sock } = fallBack(name);
  const r = cp.spawnSync(process.execPath, ['-e', 'require("net").createServer().listen(process.argv[1], () => process.exit(0))', sock]);
  if (r.status !== 0 || !fs.existsSync(sock)) throw new Error('local-server: could not leave a dead socket file at ' + sock + ': ' + String(r.stderr || r.error || ''));
  return 'http://' + host;
}

// The env a child needs to reach the socket hosts: {} unless this run fell back.
const childEnv = () => (process.env[VAR] ? { [VAR]: process.env[VAR], NODE_OPTIONS: process.env.NODE_OPTIONS } : {});

module.exports = { listenLocal, deadAddress, childEnv };
