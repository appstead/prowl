#!/usr/bin/env node
// prowl's page in Claudestrator: a page and a JSON API on 127.0.0.1, at a port the system gives, for the editor's
// frame only. Every API call carries the token printed at the start, in a header no other site can send unasked.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appOf } from './api.mjs';
import { Refused } from './machine.mjs';
import { Stop } from '../prowl.mjs';

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ui');
const TOKEN_HEADER = 'x-prowl-token';
// Claudestrator's own question, with the same token under the name it gives every plugin.
const NEWS_HEADER = 'x-claudestrator-token';
const MAX_BODY = 1024 * 1024;

const js = (f) => [`/${f}`, { file: f, type: 'text/javascript; charset=utf-8' }];
const font = (f) => [`/fonts/${f}`, { file: `fonts/${f}`, type: 'font/woff2' }];
// A fixed list, so no part of a URL ever becomes a path.
const STATIC = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' },
  ...Object.fromEntries(['app.js', 'flow.js', 'host.js', 'icons.js', 'parts.js', 'runs.js', 'settings.js', 'start.js'].map(js)),
  ...Object.fromEntries(['onest-latin.woff2', 'onest-cyrillic.woff2'].map(font)),
};
// No frame-ancestors: each editor frames the page from an origin of its own, and the token guards the API.
const HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin',
  'cache-control': 'no-store',
};

async function bodyOf(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) return undefined;
    chunks.push(c);
  }
  try {
    const v = size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

export async function serve({ routes, news, log = (line) => process.stderr.write(`${line}\n`) }) {
  const token = randomBytes(32).toString('base64url');
  let port = 0;
  const send = (res, status, body) => {
    res.writeHead(status, { ...HEADERS, 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  };
  const refuse = (res, status, message, more = {}) => send(res, status, { ok: false, message, ...more });
  const holds = (req, header) => {
    const given = Buffer.from(String(req.headers[header] ?? ''));
    const want = Buffer.from(token);
    return given.length === want.length && timingSafeEqual(given, want);
  };

  async function answer(req, res) {
    // A name that resolves to 127.0.0.1 (DNS rebinding) must not reach it.
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host ?? '')) return refuse(res, 421, 'not this server');
    const url = new URL(req.url ?? '/', 'http://prowl');
    if (url.pathname === '/claudestrator/news' && req.method === 'GET') return holds(req, NEWS_HEADER) ? send(res, 200, await news()) : refuse(res, 403, 'not the plugin of this editor');
    if (!url.pathname.startsWith('/api/')) {
      const file = Object.hasOwn(STATIC, url.pathname) && req.method === 'GET' ? STATIC[url.pathname] : null;
      if (!file) return refuse(res, 404, 'no such page');
      const data = await fs.promises.readFile(path.join(UI, file.file));
      res.writeHead(200, { ...HEADERS, 'content-type': file.type });
      return res.end(data);
    }
    if (!holds(req, TOKEN_HEADER)) return refuse(res, 403, 'this page lost its session: open Reviews again from the editor');
    const key = `${req.method} ${url.pathname}`;
    if (!Object.hasOwn(routes, key)) return refuse(res, 404, 'no such call');
    const body = req.method === 'GET' ? {} : await bodyOf(req);
    if (body === undefined) return refuse(res, 400, 'the request is not a JSON object of at most 1 MiB');
    try {
      return send(res, 200, { ok: true, ...(await routes[key]({ query: url.searchParams, body })) });
    } catch (e) {
      if (e instanceof Refused || e instanceof Stop) return refuse(res, 409, e.message, e.more);
      throw e;
    }
  }

  const server = http.createServer((req, res) => {
    answer(req, res).catch((e) => {
      log(`prowl app: ${req.method} ${String(req.url).slice(0, 100)} failed: ${e.stack ?? e}`);
      if (res.headersSent) res.destroy();
      else refuse(res, 500, 'prowl failed: its log says why');
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  port = server.address().port;
  const close = () => new Promise((resolve) => {
    server.close(() => resolve());
    // Node 18.2+; the frame keeps its connections open.
    server.closeAllConnections?.();
  });
  return { port, token, close };
}

const isMain = (() => {
  try {
    return fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();
if (isMain) {
  const app = appOf({ workspace: process.env.CLAUDESTRATOR_WORKSPACE || process.cwd(), env: process.env });
  const { port, token } = await serve(app);
  process.stdout.write(`${JSON.stringify({ port, token })}\n`);
  // Its stdin closed is how Claudestrator tells it to stop. A review it started goes on by itself.
  process.stdin.resume();
  process.stdin.on('close', () => process.exit(0));
}
