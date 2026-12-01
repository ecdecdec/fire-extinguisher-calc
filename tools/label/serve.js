/*
 * Локальный сервер инструмента разметки реальных планов (Node 22).
 * Слушает только 127.0.0.1, раздаёт страницу tools/label/, читает картинки из
 * bench/vision/img и bench/vision/img/inbox, читает и пишет bench/vision/gt/<id>.{png,json}.
 *
 * Запуск: node tools/label/serve.js [--port 8765] [--user owner]
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const ROOT = path.resolve(__dirname, '..', '..');
const LABEL_DIR = path.resolve(__dirname);
const JS_DIR = path.resolve(ROOT, 'js');
const MODELS_DIR = path.resolve(ROOT, 'models');
const BENCH_DIR = path.resolve(ROOT, 'bench', 'vision');
const IMG_DIR = path.resolve(BENCH_DIR, 'img');
const INBOX_DIR = path.resolve(IMG_DIR, 'inbox');
const GT_DIR = path.resolve(BENCH_DIR, 'gt');

const IMAGE_EXTS = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bin': 'application/octet-stream'
};
const VALID_STATUSES = { new: true, work: true, draft: true, labeled: true, checked: true, returned: true };
const MAX_BODY_BYTES = 25 * 1024 * 1024;

function todayRu() {
  const d = new Date();
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return dd + '.' + mm + '.' + d.getFullYear();
}

function isInside(parentDir, targetPath) {
  const rel = path.relative(parentDir, targetPath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function isSafeId(id) {
  if (typeof id !== 'string' || !id.length || id.length > 200) return false;
  if (id === '.' || id === '..') return false;
  if (/[\/\\:\*\?"<>|\x00-\x1f]/.test(id)) return false;
  if (id.indexOf('..') >= 0) return false;
  return true;
}

function readJsonSafe(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}

function readBody(req, limitBytes) {
  return new Promise(function (resolve, reject) {
    const chunks = [];
    let total = 0;
    req.on('data', function (chunk) {
      total += chunk.length;
      if (total > limitBytes) {
        req.destroy();
        reject(new Error('Слишком большой запрос'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', function () { resolve(Buffer.concat(chunks)); });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

function sendFile(res, filePath, method) {
  fs.stat(filePath, function (err, st) {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Не найдено');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': STATIC_TYPES[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-cache'
    });
    if (method === 'HEAD') { res.end(); return; }
    fs.createReadStream(filePath).pipe(res);
  });
}

function scanImages(imgDir, inboxDir) {
  const map = new Map();
  const list = [];

  function addDir(dir, prefix, source) {
    if (!fs.existsSync(dir)) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    entries.sort(function (a, b) { return a.name.localeCompare(b.name, 'ru'); });
    for (let i = 0; i < entries.length; i++) {
      const ent = entries[i];
      if (!ent.isFile()) continue;
      const ext = path.extname(ent.name).toLowerCase();
      if (!IMAGE_EXTS[ext]) continue;
      const base = ent.name.slice(0, -ext.length);
      let id = base;
      if (map.has(id)) id = prefix + base;
      if (!isSafeId(id) || map.has(id)) continue;
      const fullPath = path.resolve(dir, ent.name);
      if (!isInside(imgDir, fullPath)) continue;
      const rec = {
        id: id,
        image: prefix ? (prefix + ent.name) : ent.name,
        source: source,
        fullPath: fullPath,
        mime: IMAGE_EXTS[ext]
      };
      map.set(id, rec);
      list.push(rec);
    }
  }

  addDir(imgDir, '', 'img');
  addDir(inboxDir, 'inbox/', 'inbox');
  return { list: list, map: map };
}

function createServer(options) {
  const o = options || {};
  const imgDir = o.imgDir ? path.resolve(o.imgDir) : IMG_DIR;
  const inboxDir = o.inboxDir ? path.resolve(o.inboxDir) : path.resolve(imgDir, 'inbox');
  const gtDir = o.gtDir ? path.resolve(o.gtDir) : GT_DIR;
  const defaultUser = String(o.user || process.env.LABEL_USER || 'owner').trim() || 'owner';
  const expectPath = o.expectPath || path.resolve(BENCH_DIR, 'expect.json');
  const workClaims = new Map(); // id -> { by, date } для планов без сохранённого json

  function currentUser(req) {
    const raw = req.headers['x-label-user'];
    if (typeof raw === 'string' && raw.trim()) {
      let decoded = raw.trim();
      try { decoded = decodeURIComponent(decoded); } catch (e) { /* оставить как есть */ }
      decoded = decoded.replace(/[\r\n\t]/g, '').slice(0, 64).trim();
      if (decoded) return { id: decoded, name: decoded };
    }
    return { id: defaultUser, name: defaultUser };
  }

  function gtPaths(id) {
    if (!isSafeId(id)) return null;
    const pngPath = path.resolve(gtDir, id + '.png');
    const jsonPath = path.resolve(gtDir, id + '.json');
    if (!isInside(gtDir, pngPath) || !isInside(gtDir, jsonPath)) return null;
    return { png: pngPath, json: jsonPath };
  }

  function aiAvailable() {
    return fs.existsSync(path.join(JS_DIR, 'nn.js')) &&
      fs.existsSync(path.join(MODELS_DIR, 'plan-seg.json')) &&
      fs.existsSync(path.join(MODELS_DIR, 'plan-seg.bin'));
  }

  const server = http.createServer(function (req, res) {
    let urlObj;
    try {
      urlObj = new URL(req.url, 'http://127.0.0.1');
    } catch (e) {
      sendError(res, 400, 'Некорректный адрес запроса');
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(urlObj.pathname);
    } catch (e) {
      sendError(res, 400, 'Некорректное имя пути');
      return;
    }

    if (pathname.indexOf('\0') >= 0 || pathname.indexOf('..') >= 0) {
      sendError(res, 403, 'Доступ запрещён');
      return;
    }

    // защита от подмены адреса (DNS rebinding): только локальные имена
    const hostName = String(req.headers.host || '').replace(/:\d+$/, '');
    if (hostName !== '127.0.0.1' && hostName !== 'localhost') {
      sendError(res, 403, 'Доступ запрещён');
      return;
    }

    const method = req.method || 'GET';

    // ---------- API ----------

    if (pathname === '/api/me' && method === 'GET') {
      sendJson(res, 200, currentUser(req));
      return;
    }

    if (pathname === '/api/ai-status' && method === 'GET') {
      sendJson(res, 200, { available: aiAvailable() });
      return;
    }

    if (pathname === '/api/plans' && method === 'GET') {
      const scan = scanImages(imgDir, inboxDir);
      const expect = readJsonSafe(expectPath, {});
      const out = scan.list.map(function (item) {
        const paths = gtPaths(item.id);
        const gt = paths && fs.existsSync(paths.json) ? readJsonSafe(paths.json, null) : null;
        const claim = workClaims.get(item.id);
        const exp = expect[item.id] || null;
        let status = 'new';
        let labeledBy = null;
        let checkedBy = null;
        let comment = '';
        let date = null;
        let roomsCount = 0;
        let pxPerM = null;
        if (gt) {
          status = VALID_STATUSES[gt.status] ? gt.status : 'draft';
          labeledBy = gt.labeledBy || null;
          checkedBy = gt.checkedBy || null;
          comment = gt.comment || '';
          date = gt.date || null;
          roomsCount = Array.isArray(gt.rooms) ? gt.rooms.length : 0;
          pxPerM = gt.pxPerM > 0 ? gt.pxPerM : null;
        } else if (claim) {
          status = 'work';
          labeledBy = claim.by;
          date = claim.date;
        }
        return {
          id: item.id,
          image: item.image,
          source: item.source,
          status: status,
          labeledBy: labeledBy,
          checkedBy: checkedBy,
          comment: comment,
          date: date,
          roomsCount: roomsCount,
          pxPerM: pxPerM,
          kind: exp && exp.kind ? exp.kind : '',
          hintScale: exp && exp.scale > 0 ? exp.scale : null
        };
      });
      sendJson(res, 200, out);
      return;
    }

    if (pathname.indexOf('/api/image/') === 0 && (method === 'GET' || method === 'HEAD')) {
      const id = pathname.slice('/api/image/'.length);
      if (!isSafeId(id)) { sendError(res, 403, 'Недопустимый идентификатор плана'); return; }
      const scan = scanImages(imgDir, inboxDir);
      const rec = scan.map.get(id);
      if (!rec) { sendError(res, 404, 'План не найден'); return; }
      sendFile(res, rec.fullPath, method);
      return;
    }

    if (pathname.indexOf('/api/gt/') === 0) {
      const rest = pathname.slice('/api/gt/'.length);
      const slash = rest.lastIndexOf('/');
      if (slash <= 0) { sendError(res, 404, 'Неизвестный адрес'); return; }
      const id = rest.slice(0, slash);
      const kind = rest.slice(slash + 1);
      const paths = gtPaths(id);
      if (!paths) { sendError(res, 403, 'Недопустимый идентификатор плана'); return; }

      if (kind === 'png' && (method === 'GET' || method === 'HEAD')) {
        if (!fs.existsSync(paths.png)) { sendError(res, 404, 'Разметка не найдена'); return; }
        sendFile(res, paths.png, method);
        return;
      }

      if (kind === 'json' && method === 'GET') {
        if (!fs.existsSync(paths.json)) { sendError(res, 404, 'Разметка не найдена'); return; }
        sendFile(res, paths.json, method);
        return;
      }

      if (kind === 'png' && method === 'PUT') {
        const scan = scanImages(imgDir, inboxDir);
        if (!scan.map.has(id)) { sendError(res, 404, 'План не найден'); return; }
        readBody(req, MAX_BODY_BYTES).then(function (buf) {
          if (buf.length < 8 || buf[0] !== 137 || buf[1] !== 80 || buf[2] !== 78 || buf[3] !== 71) {
            sendError(res, 400, 'Ожидается файл PNG');
            return;
          }
          fs.mkdirSync(gtDir, { recursive: true });
          fs.writeFileSync(paths.png, buf);
          sendJson(res, 200, { ok: true, bytes: buf.length });
        }).catch(function (e) { sendError(res, 400, e.message); });
        return;
      }

      if (kind === 'json' && method === 'PUT') {
        const scan = scanImages(imgDir, inboxDir);
        const rec = scan.map.get(id);
        if (!rec) { sendError(res, 404, 'План не найден'); return; }
        const me = currentUser(req);
        readBody(req, 10 * 1024 * 1024).then(function (buf) {
          let data;
          try { data = JSON.parse(buf.toString('utf8')); } catch (e) { sendError(res, 400, 'Некорректный JSON'); return; }
          if (!data || typeof data !== 'object') { sendError(res, 400, 'Некорректные данные разметки'); return; }
          const prev = fs.existsSync(paths.json) ? readJsonSafe(paths.json, null) : null;
          const nextStatus = VALID_STATUSES[data.status] ? data.status : 'draft';
          const author = (prev && prev.labeledBy) || data.labeledBy;
          if ((nextStatus === 'checked' || nextStatus === 'returned') && author && author === me.id) {
            sendError(res, 403, 'Разметку должен проверять другой участник');
            return;
          }
          data.image = data.image || rec.image;
          data.status = nextStatus;
          data.date = data.date || todayRu();
          fs.mkdirSync(gtDir, { recursive: true });
          fs.writeFileSync(paths.json, JSON.stringify(data, null, 2) + '\n', 'utf8');
          workClaims.delete(id);
          sendJson(res, 200, { ok: true, status: data.status });
        }).catch(function (e) { sendError(res, 400, e.message); });
        return;
      }

      if (kind === 'status' && method === 'POST') {
        const scan = scanImages(imgDir, inboxDir);
        if (!scan.map.has(id)) { sendError(res, 404, 'План не найден'); return; }
        const me = currentUser(req);
        readBody(req, 64 * 1024).then(function (buf) {
          let body;
          try { body = JSON.parse(buf.toString('utf8')); } catch (e) { sendError(res, 400, 'Некорректный JSON'); return; }
          const st = body && body.status;
          const comment = body && typeof body.comment === 'string' ? body.comment.trim() : '';
          if (!VALID_STATUSES[st]) { sendError(res, 400, 'Неизвестный статус'); return; }
          const prev = fs.existsSync(paths.json) ? readJsonSafe(paths.json, null) : null;
          if (!prev) {
            if (st === 'work') {
              workClaims.set(id, { by: me.id, date: todayRu() });
              sendJson(res, 200, { ok: true, status: 'work' });
              return;
            }
            if (st === 'new') {
              workClaims.delete(id);
              sendJson(res, 200, { ok: true, status: 'new' });
              return;
            }
            sendError(res, 400, 'Сначала сохраните разметку');
            return;
          }
          if ((st === 'checked' || st === 'returned') && prev.labeledBy && prev.labeledBy === me.id) {
            sendError(res, 403, 'Разметку должен проверять другой участник');
            return;
          }
          if (st === 'returned' && !comment) {
            sendError(res, 400, 'Укажите причину возврата');
            return;
          }
          const now = todayRu();
          prev.status = st;
          prev.date = now;
          if (st === 'labeled') {
            prev.labeledBy = me.id;
            prev.labeledDate = now;
            prev.comment = '';
          } else if (st === 'checked') {
            prev.checkedBy = me.id;
            prev.checkedDate = now;
            prev.comment = '';
          } else if (st === 'returned') {
            prev.checkedBy = me.id;
            prev.checkedDate = now;
            prev.comment = comment;
          } else if (st === 'work' || st === 'draft') {
            prev.labeledBy = me.id;
          }
          fs.writeFileSync(paths.json, JSON.stringify(prev, null, 2) + '\n', 'utf8');
          workClaims.delete(id);
          sendJson(res, 200, { ok: true, status: prev.status });
        }).catch(function (e) { sendError(res, 400, e.message); });
        return;
      }

      sendError(res, 405, 'Метод не поддерживается');
      return;
    }

    // ---------- Статические файлы ----------

    if (method !== 'GET' && method !== 'HEAD') {
      sendError(res, 405, 'Метод не поддерживается');
      return;
    }

    if (pathname === '/' || pathname === '/index.html') {
      sendFile(res, path.join(LABEL_DIR, 'index.html'), method);
      return;
    }

    if (pathname.indexOf('/js/') === 0) {
      const target = path.resolve(JS_DIR, pathname.slice('/js/'.length));
      if (!isInside(JS_DIR, target)) { sendError(res, 403, 'Доступ запрещён'); return; }
      sendFile(res, target, method);
      return;
    }

    if (pathname.indexOf('/models/') === 0) {
      const target = path.resolve(MODELS_DIR, pathname.slice('/models/'.length));
      if (!isInside(MODELS_DIR, target)) { sendError(res, 403, 'Доступ запрещён'); return; }
      sendFile(res, target, method);
      return;
    }

    const rel = pathname.replace(/^\/+/, '');
    const target = path.resolve(LABEL_DIR, rel);
    if (!isInside(LABEL_DIR, target)) {
      sendError(res, 403, 'Доступ запрещён');
      return;
    }
    sendFile(res, target, method);
  });

  return server;
}

function parseCli(argv) {
  const args = { port: parseInt(process.env.PORT || '8765', 10) || 8765, user: process.env.LABEL_USER || 'owner' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if ((a === '--port' || a === '-p') && i + 1 < argv.length) {
      const p = parseInt(argv[++i], 10);
      if (p > 0 && p < 65536) args.port = p;
    } else if ((a === '--user' || a === '-u') && i + 1 < argv.length) {
      args.user = argv[++i];
    }
  }
  return args;
}

if (require.main === module) {
  const cfg = parseCli(process.argv.slice(2));
  const server = createServer({ user: cfg.user });
  server.listen(cfg.port, '127.0.0.1', function () {
    const addr = server.address();
    console.log('Сервер разметки: http://127.0.0.1:' + addr.port + '/ (участник: ' + cfg.user + ')');
  });
}

module.exports = { createServer: createServer, isSafeId: isSafeId, scanImages: scanImages };
