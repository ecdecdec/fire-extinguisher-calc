// Проверка собранного приложения для Windows (Electron):
// ничего не собирает, запускает готовый dist-desktop/win-unpacked/Ognetushiteli.exe
// из рабочей папки tools/native.js и проверяет по протоколу DevTools:
//   - приложение загружается, версия совпадает с package.json;
//   - firecalcDesktop.saveFile, openFile и print доступны как функции;
//   - заголовок Content-Security-Policy присутствует на ответах app:// (и выход за www отклонён);
//   - сетевые запросы блокируются;
//   - фоновый поток распознавания (vision.worker.js) запускается и возвращает результат;
//   - шрифты загружаются и формирование PDF работает при действующей CSP;
//   - переносная папка данных появляется в PORTABLE_EXECUTABLE_DIR (и window-state.json сохраняется);
//   - без FIRECALC_ALLOW_DEBUG ключ --remote-debugging-port отклоняется и порт не открывается;
//   - предохранитель RunAsNode не позволяет запустить EXE как обычный Node.js;
//   - сохранение файла не .pdf и не .json отклоняется, открыть несохранённый файл нельзя.
//
// Каждое ожидание ограничено по времени, общий предел работы 180 с, дочерние процессы завершаются
// в любом случае. Если приложение уже запущено, проверка не начинается (одиночный запуск не даст
// открыть второй экземпляр).
//
//   node tools/check-desktop.js
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const WIN = process.platform === 'win32';
const BUILD = process.env.FIRECALC_BUILD_DIR ||
  (WIN ? path.join(process.env.LOCALAPPDATA || os.homedir(), 'firecalc-build') : path.join(os.homedir(), '.cache', 'firecalc-build'));
const WORK = path.join(BUILD, 'work', 'native');
const EXE = path.join(WORK, 'dist-desktop', 'win-unpacked', 'Ognetushiteli.exe');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

// Все запущенные процессы приложения: завершаются при любом исходе.
const spawned = [];
function launch(args, opts) {
  const child = spawn(EXE, args, opts);
  spawned.push(child);
  return child;
}

// Ждём, пока процессы приложения действительно исчезнут (на загруженном компьютере это занимает время).
function waitGone(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end && appRunning()) spawnSync('ping', ['-n', '2', '127.0.0.1'], { stdio: 'ignore' });
}

function killAll() {
  spawned.forEach(function (c) {
    if (c.pid && c.exitCode === null) {
      try { spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F'], { stdio: 'ignore', timeout: 10000 }); } catch (e) { /* игнорируем */ }
    }
  });
}

// Ограничение любого ожидания: по истечении срока ошибка с понятным сообщением.
function within(promise, ms, what) {
  return new Promise(function (resolve, reject) {
    const t = setTimeout(function () { reject(new Error('превышено время ожидания (' + Math.round(ms / 1000) + ' с): ' + what)); }, ms);
    promise.then(function (v) { clearTimeout(t); resolve(v); }, function (e) { clearTimeout(t); reject(e); });
  });
}

// HTTP-запрос к порту отладки с коротким сроком: порт может принять соединение и не ответить.
function httpGet(url, ms) {
  return fetch(url, { signal: AbortSignal.timeout(ms || 2000) });
}

function appRunning() {
  const r = spawnSync('tasklist', ['/FI', 'IMAGENAME eq Ognetushiteli.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8', timeout: 15000 });
  return /Ognetushiteli\.exe/i.test(r.stdout || '');
}

let failed = 0;
function ok(name, cond, detail) {
  if (cond) console.log('PASS  ' + name);
  else { failed += 1; console.log('FAIL  ' + name + (detail ? ' (' + detail + ')' : '')); }
}

function killProc(child) {
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise(function (resolve) {
    let done = false;
    const fin = function () { if (!done) { done = true; resolve(); } };
    child.once('exit', fin);
    try { child.kill(); } catch (e) { fin(); return; }
    setTimeout(function () {
      if (done) return;
      if (WIN && child.pid) {
        try { spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (e) { /* игнорируем */ }
      } else {
        try { child.kill('SIGKILL'); } catch (e) { /* игнорируем */ }
      }
      setTimeout(fin, 500);
    }, 3000);
  });
}

async function waitForPageTarget(port, timeoutMs) {
  const end = Date.now() + (timeoutMs || 25000);
  while (Date.now() < end) {
    try {
      const r = await httpGet('http://127.0.0.1:' + port + '/json/list');
      if (r.ok) {
        const list = await r.json();
        const page = list.find(function (t) { return t.type === 'page' && t.webSocketDebuggerUrl && /^app:\/\/firecalc\//.test(t.url || ''); });
        if (page) return page;
      }
    } catch (e) { /* ещё запускается */ }
    await sleep(150);
  }
  throw new Error('окно приложения app://firecalc/ не появилось на порту ' + port);
}

async function connectTarget(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await within(new Promise(function (res, rej) { ws.onopen = res; ws.onerror = function () { rej(new Error('ошибка соединения DevTools')); }; }), 10000, 'подключение к DevTools');
  let seq = 0;
  const waiting = new Map();
  const handlers = {};
  ws.onmessage = function (m) {
    const msg = JSON.parse(m.data);
    if (msg.id && waiting.has(msg.id)) {
      const w = waiting.get(msg.id);
      waiting.delete(msg.id);
      if (msg.error) w.rej(new Error(msg.error.message));
      else w.res(msg.result);
    } else if (msg.method && handlers[msg.method]) {
      handlers[msg.method].forEach(function (fn) { fn(msg.params); });
    }
  };
  const c = {
    send: function (method, params) {
      const id = ++seq;
      ws.send(JSON.stringify({ id: id, method: method, params: params || {} }));
      return within(new Promise(function (res, rej) { waiting.set(id, { res: res, rej: rej }); }), 45000, 'ответ DevTools на ' + method);
    },
    on: function (event, fn) { (handlers[event] = handlers[event] || []).push(fn); },
    eval: async function (expr) {
      const out = await c.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (out.exceptionDetails) {
        throw new Error((out.exceptionDetails.exception && out.exceptionDetails.exception.description) || out.exceptionDetails.text);
      }
      return out.result.value;
    },
    until: async function (expr, ms) {
      const end = Date.now() + (ms || 20000);
      while (Date.now() < end) {
        try { const v = await c.eval(expr); if (v) return v; } catch (e) { /* страница ещё грузится */ }
        await sleep(150);
      }
      throw new Error('не дождался: ' + expr);
    },
    close: function () { try { ws.close(); } catch (e) { /* уже закрыто */ } }
  };
  // Page.enable не нужен; иногда на медленном запуске ответа нет: тогда connectPage подключается заново
  await within(c.send('Runtime.enable'), 12000, 'Runtime.enable');
  return c;
}

async function connectPage(port, timeoutMs) {
  const end = Date.now() + (timeoutMs || 30000);
  let lastErr = null;
  while (Date.now() < end) {
    try {
      const target = await waitForPageTarget(port, Math.max(1000, end - Date.now()));
      return await connectTarget(target.webSocketDebuggerUrl);
    } catch (e) {
      lastErr = e;
      await sleep(200);
    }
  }
  throw lastErr || new Error('не удалось подключиться к окну приложения на порту ' + port);
}

async function runWithDebug(portableDir) {
  const port = 9500 + Math.floor(Math.random() * 90);
  const env = Object.assign({}, process.env, {
    FIRECALC_ALLOW_DEBUG: '1',
    PORTABLE_EXECUTABLE_DIR: portableDir
  });
  const child = launch(['--remote-debugging-port=' + port], { env: env, stdio: 'ignore' });
  let c = null;
  try {
    c = await connectPage(port, 60000);
    const errors = [];
    c.on('Runtime.exceptionThrown', function (p) {
      errors.push((p.exceptionDetails.exception && p.exceptionDetails.exception.description) || p.exceptionDetails.text);
    });

    await c.until("window.FirePlatform && window.FirePlatform.kind === 'desktop' && !document.querySelector('.boot')", 20000);
    const info = await c.eval("({ url: location.href, title: document.title, kind: window.FirePlatform.kind, version: window.FirePlatform.version, cfgVersion: (window.FIRECALC_CONFIG || {}).version, hasSave: typeof (window.firecalcDesktop && window.firecalcDesktop.saveFile) === 'function', hasOpen: typeof (window.firecalcDesktop && window.firecalcDesktop.openFile) === 'function', hasPrint: typeof (window.firecalcDesktop && window.firecalcDesktop.print) === 'function' })");
    ok('приложение загрузилось по схеме app://firecalc/', /^app:\/\/firecalc\//.test(info.url) && info.kind === 'desktop', JSON.stringify(info));
    ok('версия совпадает с package.json (' + PKG.version + ')', info.version === PKG.version && info.cfgVersion === PKG.version, JSON.stringify([info.version, info.cfgVersion]));
    ok('firecalcDesktop.saveFile/openFile/print являются функциями', info.hasSave && info.hasOpen && info.hasPrint, JSON.stringify(info));
    ok('заголовок страницы установлен', typeof info.title === 'string' && info.title.trim().length > 0, info.title);

    // Проверка заголовка Content-Security-Policy и отклонения выхода за папку www
    const cspCheck = await c.eval("(async function () { const r1 = await fetch('app://firecalc/index.html'); const r2 = await fetch('app://firecalc/..%2Fpackage.json'); return { s1: r1.status, csp1: r1.headers.get('content-security-policy') || '', s2: r2.status, csp2: r2.headers.get('content-security-policy') || '' }; })()");
    const hasDirectives = cspCheck.csp1.indexOf("default-src 'self'") >= 0 &&
      cspCheck.csp1.indexOf("object-src 'none'") >= 0 &&
      cspCheck.csp1.indexOf("base-uri 'none'") >= 0 &&
      cspCheck.csp1.indexOf("frame-ancestors 'none'") >= 0 &&
      cspCheck.csp1.indexOf("worker-src 'self' blob:") >= 0;
    ok('заголовок CSP присутствует на ответах app://', cspCheck.s1 === 200 && hasDirectives, cspCheck.csp1);
    ok('путь за пределами www отклонён с кодом 404 и CSP', cspCheck.s2 === 404 && cspCheck.csp2.indexOf("default-src 'self'") >= 0, JSON.stringify(cspCheck));

    // Проверка блокировки сетевых запросов (включая живой локальный порт DevTools)
    const netCheck = await c.eval("(async function () { const test = function (u) { return fetch(u).then(function (r) { return 'ok:' + r.status; }, function (e) { return 'blocked:' + (e && e.message ? e.message : e); }); }; return { localHttp: await test('http://127.0.0.1:" + port + "/json/version'), extHttps: await test('https://example.com/') }; })()");
    ok('сетевые запросы блокируются (локальный HTTP и внешний HTTPS)', netCheck.localHttp.indexOf('blocked:') === 0 && netCheck.extHttps.indexOf('blocked:') === 0, JSON.stringify(netCheck));

    // Проверка запуска фонового потока распознавания плана при действующей CSP
    const workerCheck = await c.eval("(new Promise(function (resolve) { const w = 64, h = 64, buf = new Uint8ClampedArray(w * h * 4); buf.fill(255); for (let x = 8; x < 56; x++) { for (let d = 0; d < 2; d++) { const i1 = ((8 + d) * w + x) * 4, i2 = ((54 + d) * w + x) * 4; buf[i1] = buf[i1+1] = buf[i1+2] = 0; buf[i2] = buf[i2+1] = buf[i2+2] = 0; } } for (let y = 8; y < 56; y++) { for (let d = 0; d < 2; d++) { const i1 = (y * w + (8 + d)) * 4, i2 = (y * w + (54 + d)) * 4; buf[i1] = buf[i1+1] = buf[i1+2] = 0; buf[i2] = buf[i2+1] = buf[i2+2] = 0; } } const worker = new Worker('js/vision.worker.js'); const t = setTimeout(function () { worker.terminate(); resolve({ ok: false, error: 'timeout' }); }, 10000); worker.onmessage = function (e) { clearTimeout(t); worker.terminate(); resolve({ ok: !!(e.data && e.data.ok), rooms: e.data && e.data.out && e.data.out.rooms ? e.data.out.rooms.length : -1, error: e.data && e.data.error }); }; worker.onerror = function (e) { clearTimeout(t); worker.terminate(); resolve({ ok: false, error: e.message || 'worker error' }); }; worker.postMessage({ id: 1, w: w, h: h, buffer: buf.buffer, opts: {} }, [buf.buffer]); }))");
    ok('фоновый поток распознавания (vision.worker.js) запускается и работает', workerCheck.ok === true && workerCheck.rooms >= 0, JSON.stringify(workerCheck));

    // Проверка шрифтов и генерации PDF при действующей CSP
    const pdfCheck = await c.eval("(async function () { await document.fonts.ready; const loadedFonts = Array.from(document.fonts).filter(function (f) { return f.status === 'loaded'; }).length; const loadScript = function (src) { return new Promise(function (res, rej) { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); }); }; if (!window.pdfMake) await loadScript('vendor/pdfmake.min.js'); if (!window.pdfMake.vfs) await loadScript('vendor/vfs_report.js'); const b64 = await new Promise(function (res, rej) { try { window.pdfMake.createPdf({ defaultStyle: { font: 'Tinos' }, content: ['Проверка PDF'] }, null, window.FireReport.FONTS).getBase64(res); } catch (e) { rej(e); } }); return { loadedFonts: loadedFonts, pdfLen: b64 ? b64.length : 0, isPdf: b64 && atob(b64.slice(0, 8)).indexOf('%PDF-') === 0 }; })()");
    ok('шрифты загружены и PDF формируется при действующей CSP', pdfCheck.loadedFonts > 0 && pdfCheck.isPdf && pdfCheck.pdfLen > 200, JSON.stringify(pdfCheck));

    // Правила обмена с главным процессом: чужие расширения и несохранённые файлы отклоняются без окон
    const ipc = await c.eval("(async function () { const a = await window.firecalcDesktop.saveFile('x.bat', 'AA=='); const b = await window.firecalcDesktop.saveFile('..//..//x.txt', 'AA=='); const o1 = await window.firecalcDesktop.openFile('C://Windows//notepad.exe'); const o2 = await window.firecalcDesktop.openFile('C://no-such//unsaved.pdf'); return { a: a, b: b, o1: o1, o2: o2 }; })()");
    ok('сохранение x.bat отклонено', ipc.a && ipc.a.saved === false && !!ipc.a.error, JSON.stringify(ipc.a));
    ok('сохранение файла с чужим расширением (.txt) отклонено', ipc.b && ipc.b.saved === false && !!ipc.b.error, JSON.stringify(ipc.b));
    ok('открытие несохранённого файла отклонено (исполняемый и PDF)', ipc.o1 === false && ipc.o2 === false, JSON.stringify([ipc.o1, ipc.o2]));

    // Папка данных переносной версии рядом с EXE (PORTABLE_EXECUTABLE_DIR)
    const dataDir = path.join(portableDir, 'Огнетушители-данные');
    ok('папка данных переносной версии создана в PORTABLE_EXECUTABLE_DIR', fs.existsSync(dataDir), dataDir);

    ok('на странице нет неперехваченных ошибок', errors.length === 0, errors.join(' | '));

    // Закрываем окно штатно, чтобы проверить сохранение window-state.json
    // (Browser.close по протоколу DevTools закрывает окна так же, как кнопка закрытия)
    c.close();
    c = null;
    try {
      const v = await (await httpGet('http://127.0.0.1:' + port + '/json/version', 3000)).json();
      const bws = new WebSocket(v.webSocketDebuggerUrl);
      await within(new Promise(function (res, rej) { bws.onopen = res; bws.onerror = rej; }), 5000, 'подключение к браузеру DevTools');
      bws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
    } catch (e) { /* закроем принудительно ниже */ }
    const waitExit = new Promise(function (res) {
      if (child.exitCode !== null) return res(true);
      child.once('exit', function () { res(true); });
      setTimeout(function () { res(false); }, 10000);
    });
    const exitedClean = await waitExit;
    const stateFile = path.join(dataDir, 'window-state.json');
    let stateValid = false;
    if (fs.existsSync(stateFile)) {
      try {
        const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        stateValid = typeof st.width === 'number' && typeof st.height === 'number';
      } catch (e) { /* повреждён */ }
    }
    ok('состояние окна сохранено в window-state.json при закрытии', exitedClean && stateValid, stateFile);
  } finally {
    if (c) c.close();
    await killProc(child);
  }
}

async function runWithoutDebug(portableDir) {
  const port = 9600 + Math.floor(Math.random() * 90);
  const env = Object.assign({}, process.env, { PORTABLE_EXECUTABLE_DIR: portableDir });
  delete env.FIRECALC_ALLOW_DEBUG;
  const child = launch(['--remote-debugging-port=' + port], { env: env, stdio: 'ignore' });
  try {
    let exited = false;
    let exitCode = null;
    child.once('exit', function (code) { exited = true; exitCode = code; });

    let portOpened = false;
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      try {
        const r = await httpGet('http://127.0.0.1:' + port + '/json/version');
        if (r.ok) { portOpened = true; break; }
      } catch (e) { /* порт закрыт */ }
      if (exited) break;
      await sleep(150);
    }
    // Если процесс завершился, ещё раз убедимся, что порт не отвечает
    if (!portOpened) {
      try {
        const r = await httpGet('http://127.0.0.1:' + port + '/json/version');
        if (r.ok) portOpened = true;
      } catch (e) { /* порт закрыт */ }
    }
    ok('без FIRECALC_ALLOW_DEBUG порт отладки не открывается и процесс завершается', !portOpened && exited && exitCode !== 0, 'exited=' + exited + ', code=' + exitCode + ', portOpened=' + portOpened);
  } finally {
    await killProc(child);
  }
}

async function runAsNodeBlocked(portableDir) {
  const env = Object.assign({}, process.env, {
    ELECTRON_RUN_AS_NODE: '1',
    PORTABLE_EXECUTABLE_DIR: portableDir
  });
  delete env.FIRECALC_ALLOW_DEBUG;
  // Если RunAsNode включён, EXE работает как Node.js: печатает NODE_OK и сразу завершается.
  // Если выключен, Electron игнорирует переменную и запускается как приложение: маркера нет, процесс остаётся жить.
  const child = launch(['-e', "console.log('NODE_OK')"], { env: env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', function (d) { out += d.toString('utf8'); });
  child.stderr.on('data', function (d) { out += d.toString('utf8'); });
  try {
    const done = await new Promise(function (res) {
      child.once('exit', function (code) { res({ exited: true, code: code }); });
      setTimeout(function () { res({ exited: false, code: null }); }, 5000);
    });
    ok('RunAsNode выключен: EXE не выполняет код Node.js (нет NODE_OK)', out.indexOf('NODE_OK') < 0, JSON.stringify(out));
    ok('RunAsNode выключен: процесс запустился как приложение, а не завершился как Node.js', !done.exited, 'exited=' + done.exited + ', code=' + done.code);
  } finally {
    await killProc(child);
  }
}

(async function () {
  if (!WIN) {
    console.error('Проверка предназначена для Windows.');
    process.exit(1);
  }
  if (!fs.existsSync(EXE)) {
    console.error('Не найден файл приложения: ' + EXE + '\nСначала соберите приложение: node tools/native.js windows');
    process.exit(1);
  }
  if (appRunning()) {
    console.error('Приложение Ognetushiteli.exe уже запущено: закройте его (или завершите процесс) и повторите проверку.');
    process.exit(1);
  }
  const watchdog = setTimeout(function () {
    console.log('FAIL  общий предел времени проверки (180 с) исчерпан');
    killAll();
    process.exit(1);
  }, 180000);
  const dir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'firecalc-desk1-'));
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'firecalc-desk2-'));
  const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'firecalc-desk3-'));
  try {
    await runWithDebug(dir1);
    await runWithoutDebug(dir2);
    await runAsNodeBlocked(dir3);
  } catch (e) {
    failed += 1;
    console.log('FAIL  ' + e.message);
  } finally {
    clearTimeout(watchdog);
    killAll();
    waitGone(15000);
    [dir1, dir2, dir3].forEach(function (d) {
      try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* файлы ещё освобождаются */ }
    });
  }
  console.log(failed ? 'Не пройдено: ' + failed : 'Все проверки приложения для Windows пройдены');
  process.exit(failed ? 1 : 0);
}());
