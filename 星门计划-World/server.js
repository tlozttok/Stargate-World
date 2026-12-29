#!/usr/bin/env node
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { Game, Catalog, WorldError } = require('./src/index.js');

const ROOT = __dirname;
const args = process.argv.slice(2);
function option(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}
const PORT = Number(process.env.PORT || option('--port', '4310'));
const SAVE = path.resolve(option('--save', path.join(ROOT, 'save', 'solo-world.json')));

const catalog = Catalog.loadDefault();
let game = Game.fromFile(SAVE, catalog);

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(data),
    'cache-control': 'no-store',
  });
  res.end(data);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw new WorldError('body-too-large', '请求体过大');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw new WorldError('bad-json', '请求体不是有效的 JSON');
  }
}

function tokenOf(req) {
  const header = req.headers.authorization ?? '';
  return header.startsWith('Bearer ') ? header.slice(7) : '';
}

function persist() {
  game.saveToFile(SAVE);
}

function mapErrorStatus(error) {
  if (error.code === 'unauthenticated') return 401;
  if (['no-authority', 'company-not-controlled', 'operator-required'].includes(error.code)) return 403;
  return 400;
}

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (req.method === 'GET' && STATIC[url.pathname]) {
    const [file, type] = STATIC[url.pathname];
    const data = fs.readFileSync(path.join(ROOT, 'ui', file));
    res.writeHead(200, {
      'content-type': type,
      'content-length': data.length,
      'cache-control': 'no-store',
    });
    res.end(data);
    return;
  }
  if (req.method === 'GET' && url.pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/view') {
    try {
      const data = game.view(tokenOf(req), {
        economicPersonId: url.searchParams.get('economicPersonId') || null,
        companyId: url.searchParams.get('companyId') || null,
      });
      sendJson(res, 200, data);
    } catch (error) {
      if (error instanceof WorldError) sendJson(res, mapErrorStatus(error), { error: { code: error.code, message: error.message } });
      else throw error;
    }
    return;
  }

  if (req.method === 'POST') {
    let body;
    try {
      body = await readJson(req);
    } catch (error) {
      sendJson(res, 400, { error: { code: error.code ?? 'bad-json', message: error.message } });
      return;
    }
    if (url.pathname === '/api/operators' && req.method === 'POST') {
      try {
        const operator = game.registerOperator({ name: body.name, password: body.password });
        persist();
        sendJson(res, 201, { operator });
      } catch (error) {
        if (error instanceof WorldError) sendJson(res, 400, { error: { code: error.code, message: error.message } });
        else throw error;
      }
      return;
    }
    if (url.pathname === '/api/login' && req.method === 'POST') {
      try {
        sendJson(res, 200, game.loginOperator({ name: body.name, password: body.password }));
      } catch (error) {
        if (error instanceof WorldError) sendJson(res, 401, { error: { code: error.code, message: error.message } });
        else throw error;
      }
      return;
    }
    if (url.pathname === '/api/login/economic-person' && req.method === 'POST') {
      try {
        sendJson(res, 200, game.loginEconomicPerson({
          economicPersonId: body.economicPersonId, apiKey: body.apiKey,
        }));
      } catch (error) {
        if (error instanceof WorldError) sendJson(res, 401, { error: { code: error.code, message: error.message } });
        else throw error;
      }
      return;
    }
    if (url.pathname === '/api/logout' && req.method === 'POST') {
      game.logout(tokenOf(req));
      sendJson(res, 200, { ok: true });
      return;
    }
    if (url.pathname === '/api/commands' && req.method === 'POST') {
      try {
        const result = game.execute(tokenOf(req), body);
        persist();
        sendJson(res, 200, result);
      } catch (error) {
        if (error instanceof WorldError) {
          sendJson(res, mapErrorStatus(error), { error: { code: error.code, message: error.message } });
        } else throw error;
      }
      return;
    }
  }

  sendJson(res, 404, { error: { code: 'not-found', message: '没有这个本地接口' } });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((error) => {
    console.error(error);
    if (!res.headersSent) sendJson(res, 500, { error: { code: 'internal', message: '本机服务内部错误，请查看终端日志' } });
    else res.end();
  });
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`端口 ${PORT} 已被占用。用 --port 指定另一个本机端口。`);
  } else {
    console.error(error);
  }
  process.exitCode = 1;
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`星门计划 · 单人工作台已启动：http://127.0.0.1:${PORT}`);
  console.log(`本局存档：${SAVE}`);
  console.log('只监听本机；按 Ctrl+C 停止。');
  if (args.includes('--open')) {
    const url = `http://127.0.0.1:${PORT}`;
    const command = process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    const openArgs = process.platform === 'win32' ? ['/c', 'start', '', url] : [];
    const extra = command === 'cmd' ? openArgs : [url];
    const child = spawn(command, extra, { detached: true, stdio: 'ignore' });
    child.unref();
  }
});

function shutdown() {
  try {
    persist();
  } catch (error) {
    console.error('退出前保存失败：', error.message);
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
