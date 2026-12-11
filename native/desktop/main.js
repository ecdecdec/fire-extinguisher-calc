// Приложение flan для Windows (Electron).
//
// Внутри — те же файлы, что у сайта (папка www, её собирает tools/native.js). Они отдаются
// по адресу app://firecalc/… прямо из приложения: сеть не нужна и не используется (запросы
// в сеть отклоняются), объекты и картинки планов хранятся на этом компьютере (папка данных
// Windows «Огнетушители» по прежнему названию приложения, у переносной версии — папка рядом с EXE).
// PDF сохраняется через окно «Сохранить как».
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, screen, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const WEB = path.join(__dirname, 'www');
const ORIGIN = 'app://firecalc/';
const DEV = !app.isPackaged; // запуск из исходников: есть инструменты разработчика и перезагрузка

// В готовой сборке отладка по сети и ключи V8 отклоняются: иначе любой процесс на компьютере
// подключился бы к окну и менял расчёт. Для проверки сборки: FIRECALC_ALLOW_DEBUG=1.
if (!DEV && process.env.FIRECALC_ALLOW_DEBUG !== '1') {
  const blockedArg = process.argv.some(function (a) { return /^--?(remote-debugging|inspect|js-flags)/i.test(a); });
  const blockedSwitch = ['remote-debugging-port', 'remote-debugging-pipe', 'inspect', 'inspect-brk', 'inspect-port', 'js-flags']
    .some(function (s) { return app.commandLine.hasSwitch(s); });
  if (blockedArg || blockedSwitch) process.exit(2);
}

// Отключаем фоновые сетевые проверки движка Chromium (DNS-пробы, обновления компонентов и т. п.).
app.commandLine.appendSwitch('disable-background-networking');

// Политика содержимого для всех ответов app://. 'unsafe-eval' нужен старому приложению: Vue
// собирает шаблоны страницы во время работы. В новом приложении шаблоны собираются заранее,
// и 'unsafe-eval' из этой строки убирается.
const CSP = "default-src 'self'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' data: blob:; worker-src 'self' blob:; " +
  "object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

// Переносная версия (…-portable.exe) хранит данные рядом с собой: с флешкой переезжают и объекты,
// а на компьютере, где её запускали, служебные данные не остаются. Задаётся до запуска.
if (process.env.PORTABLE_EXECUTABLE_DIR) {
  try { app.setPath('userData', path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'Огнетушители-данные')); } catch (e) { /* остаётся папка по умолчанию */ }
} else {
  // Приложение переименовано в flan (02.12.2026), а папка данных Windows по умолчанию берётся из названия.
  // Прежняя папка %APPDATA%\Огнетушители сохраняется, иначе объекты, сохранённые до переименования, не откроются.
  try { app.setPath('userData', path.join(app.getPath('appData'), 'Огнетушители')); } catch (e) { /* остаётся папка по умолчанию */ }
}

// Свой адрес вместо file://: у приложения постоянное хранилище, работают фоновый поток
// распознавания плана и загрузка шрифтов.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }
]);

app.setAppUserModelId('kz.firecalc.app');

let win = null;
const saved = new Set(); // открыть можно только файл, сохранённый в этом сеансе

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.gz': 'application/gzip'
};

function serveFiles() {
  const notFound = function () {
    return new Response('Не найдено', {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff' }
    });
  };
  protocol.handle('app', async function (request) {
    let url, rel;
    try {
      url = new URL(request.url);
      rel = decodeURIComponent(url.pathname);
    } catch (e) {
      return notFound();
    }
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.normalize(path.join(WEB, rel));
    // только файлы приложения, без выхода за папку www и без отдачи каталогов
    if (url.host !== 'firecalc' || !file.startsWith(WEB + path.sep)) return notFound();
    try {
      const st = await fs.promises.stat(file);
      if (!st.isFile()) return notFound();
      const body = await fs.promises.readFile(file);
      const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
      return new Response(body, {
        status: 200,
        headers: { 'Content-Type': type, 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff' }
      });
    } catch (e) {
      return notFound();
    }
  });
}

// Размер, положение и «развёрнуто» окна запоминаются между запусками.
const STATE_FILE = function () { return path.join(app.getPath('userData'), 'window-state.json'); };

function loadState() {
  const def = { width: 1366, height: 900 };
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE(), 'utf8'));
    const num = function (v) { return typeof v === 'number' && isFinite(v); };
    if (!s || !num(s.width) || !num(s.height) || s.width < 360 || s.height < 520 || s.width > 10000 || s.height > 10000) return def;
    const r = { width: Math.round(s.width), height: Math.round(s.height), maximized: s.maximized === true };
    if (num(s.x) && num(s.y)) {
      // окно должно быть видно хотя бы на одном экране
      const seen = screen.getAllDisplays().some(function (d) {
        const b = d.workArea;
        return s.x + 100 < b.x + b.width && s.x + s.width - 100 > b.x && s.y >= b.y - 10 && s.y + 60 < b.y + b.height;
      });
      if (seen) { r.x = Math.round(s.x); r.y = Math.round(s.y); }
    }
    return r;
  } catch (e) {
    return def;
  }
}

function watchState(w) {
  let timer = null;
  const save = function () {
    clearTimeout(timer);
    if (w.isDestroyed()) return;
    const b = w.isMaximized() || w.isFullScreen() ? w.getNormalBounds() : w.getBounds();
    try {
      const target = STATE_FILE();
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, JSON.stringify({ x: b.x, y: b.y, width: b.width, height: b.height, maximized: w.isMaximized() }));
    } catch (e) { /* папка недоступна: окно просто не запомнится */ }
  };
  const later = function () { clearTimeout(timer); timer = setTimeout(save, 500); };
  w.on('resize', later);
  w.on('move', later);
  w.on('maximize', later);
  w.on('unmaximize', later);
  w.on('close', save);
}

function menu() {
  // строка меню скрыта (Alt показывает её), сочетания клавиш работают: масштаб, во весь экран
  const file = (DEV ? [{ role: 'reload', label: 'Обновить' }, { type: 'separator' }] : []).concat([{ role: 'quit', label: 'Выход' }]);
  const view = [{ role: 'zoomIn', label: 'Крупнее' }, { role: 'zoomOut', label: 'Мельче' }, { role: 'resetZoom', label: 'Обычный размер' }, { type: 'separator' }, { role: 'togglefullscreen', label: 'Во весь экран' }]
    .concat(DEV ? [{ role: 'toggleDevTools', label: 'Инструменты разработчика' }] : []);
  return Menu.buildFromTemplate([
    { label: 'Файл', submenu: file },
    { label: 'Правка', submenu: [{ role: 'undo', label: 'Отменить' }, { role: 'redo', label: 'Повторить' }, { type: 'separator' }, { role: 'cut', label: 'Вырезать' }, { role: 'copy', label: 'Копировать' }, { role: 'paste', label: 'Вставить' }, { role: 'selectAll', label: 'Выделить всё' }] },
    { label: 'Вид', submenu: view }
  ]);
}

function createWindow() {
  const st = loadState();
  win = new BrowserWindow({
    width: st.width, height: st.height, x: st.x, y: st.y, minWidth: 360, minHeight: 520,
    title: 'flan', backgroundColor: '#ffffff', show: false, autoHideMenuBar: true,
    icon: path.join(__dirname, 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, devTools: DEV,
      webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, navigateOnDragDrop: false,
      nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false, enableBlinkFeatures: ''
    }
  });
  if (st.maximized) win.maximize();
  watchState(win);
  // Заголовок окна задаёт сама страница (приложение ставит название объекта); пустой заголовок игнорируется.
  win.on('page-title-updated', function (event, title) {
    if (!title || !String(title).trim()) event.preventDefault();
  });
  win.once('ready-to-show', function () { win.show(); });
  // Внешние ссылки и всплывающие окна запрещены: приложению сеть и браузер не нужны.
  win.webContents.setWindowOpenHandler(function () {
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', function (event, url) {
    if (url.startsWith(ORIGIN)) return;
    event.preventDefault();
  });
  win.webContents.on('will-redirect', function (event, url) {
    if (url.startsWith(ORIGIN)) return;
    event.preventDefault();
  });
  win.loadURL(ORIGIN + 'index.html');
}

// Сохранение файла (PDF, JSON) через окно «Сохранить как». Ответ странице: { saved, path, error }.
function handleFiles() {
  // Вызов принимается только от главного окна и только со страницы приложения; нет данных об отправителе: отказ.
  const fromApp = function (event) {
    if (!event || !event.senderFrame || !event.sender || !win || win.isDestroyed()) return false;
    if (event.sender !== win.webContents) return false;
    return String(event.senderFrame.url || '').startsWith(ORIGIN);
  };
  ipcMain.handle('firecalc:save-file', async function (event, name, base64) {
    if (!fromApp(event)) return { saved: false, error: 'Источник вызова не разрешён' };
    if (typeof base64 !== 'string' || base64.length > 80 * 1024 * 1024) return { saved: false, error: 'Недопустимые данные' };
    // без разделителей путей, управляющих и зарезервированных символов Windows
    const safe = String(name || 'file').replace(/[\x00-\x1f\\/:*?"<>|]+/g, '_').replace(/^[\s.]+|[\s.]+$/g, '').slice(0, 150);
    // .flan: файл объекта и резервная копия (JSON внутри); .csv: журнал пилота
    const ext = (/\.(pdf|json|flan|csv)$/i.exec(safe) || [])[1];
    if (!ext) return { saved: false, error: 'Разрешены только файлы .pdf, .json, .flan и .csv' };
    const filter = { pdf: { name: 'Документ PDF', extensions: ['pdf'] }, json: { name: 'Файл JSON', extensions: ['json'] }, flan: { name: 'Файл объекта flan', extensions: ['flan'] }, csv: { name: 'Таблица CSV', extensions: ['csv'] } }[ext.toLowerCase()];
    try {
      const r = await dialog.showSaveDialog(win, {
        title: 'Сохранить файл',
        defaultPath: path.join(app.getPath('documents'), safe),
        filters: [filter]
      });
      if (r.canceled || !r.filePath) return { saved: false };
      await fs.promises.writeFile(r.filePath, Buffer.from(base64, 'base64'));
      saved.add(r.filePath);
      return { saved: true, path: r.filePath };
    } catch (e) {
      return { saved: false, error: String((e && e.message) || e) };
    }
  });
  // Печать страницы через системное окно печати (страница вызывает firecalcDesktop.print())
  ipcMain.handle('firecalc:print', function (event) {
    if (!fromApp(event) || event.sender.isDestroyed()) return Promise.resolve(false);
    return new Promise(function (resolve) {
      event.sender.print({ silent: false, printBackground: true }, function (ok) { resolve(!!ok); });
    });
  });
  // Открыть можно только PDF, сохранённый в этом сеансе
  ipcMain.handle('firecalc:open-file', async function (event, filePath) {
    if (!fromApp(event) || typeof filePath !== 'string' || !saved.has(filePath) || !/\.pdf$/i.test(filePath)) return false;
    try { return (await shell.openPath(filePath)) === ''; } catch (e) { return false; }
  });
}

function start() {
  app.whenReady().then(function () {
    serveFiles();
    handleFiles();
    Menu.setApplicationMenu(menu());
    // приложению сеть не нужна: разрешены только локальная схема app://firecalc/, data: и blob:
    session.defaultSession.webRequest.onBeforeRequest(function (details, callback) {
      const u = details.url || '';
      const allowed = u.startsWith(ORIGIN) || u.startsWith('data:') || u.startsWith('blob:') ||
        (DEV && u.startsWith('devtools://'));
      callback({ cancel: !allowed });
    });
    // скачивание (если страница всё же скачивает файл): окно «Сохранить как», по умолчанию — в «Документы»
    session.defaultSession.on('will-download', function (event, item) {
      item.setSaveDialogOptions({ title: 'Сохранить файл', defaultPath: path.join(app.getPath('documents'), item.getFilename()) });
    });
    // разрешения сайта (камера, уведомления и т. п.) приложению не нужны
    session.defaultSession.setPermissionRequestHandler(function (wc, permission, callback) {
      callback(permission === 'clipboard-sanitized-write' || permission === 'persistent-storage');
    });
    // запросы и проверки разрешений: только запись в буфер обмена и постоянное хранилище
    session.defaultSession.setPermissionCheckHandler(function (wc, permission) {
      return permission === 'clipboard-sanitized-write' || permission === 'persistent-storage';
    });
    createWindow();
  });

  app.on('second-instance', function () {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
  });

  app.on('window-all-closed', function () { if (process.platform !== 'darwin') app.quit(); });
  app.on('activate', function () { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
}

// второй запуск только передаёт управление уже открытому окну
if (!app.requestSingleInstanceLock()) app.quit();
else start();
