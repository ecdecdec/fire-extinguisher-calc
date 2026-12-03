// Проверка страницы разметки в Edge без окна: открывает план, делает предзаполнение,
// ждёт без ошибок в консоли и сохраняет снимок в bench/vision/out/label-ui.png.
//   node tools/label/check-ui.js [id плана]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const C = require('../cdp.js');
const { createServer } = require('./serve.js');

(async function () {
  const id = process.argv[2] || 'arch-house-color';
  const port = 8900 + Math.floor(Math.random() * 90);
  const gtDir = fs.mkdtempSync(path.join(os.tmpdir(), 'firelabel-gt-'));
  const server = createServer({ gtDir: gtDir, user: 'проверка' });
  await new Promise(function (r) { server.listen(port, '127.0.0.1', r); });
  const browser = await C.launch({ port: 9500 + Math.floor(Math.random() * 90), width: 1500, height: 950 });
  let code = 1;
  try {
    const t = await C.tab(browser, 'about:blank');
    const errors = [];
    t.on('Runtime.exceptionThrown', function (p) { errors.push(p.exceptionDetails.exception ? p.exceptionDetails.exception.description : p.exceptionDetails.text); });
    t.on('Runtime.consoleAPICalled', function (p) { if (p.type === 'error') errors.push('console.error: ' + p.args.map(function (a) { return a.value || a.description; }).join(' ')); });
    t.on('Log.entryAdded', function (p) { if (p.entry.level === 'error' && (p.entry.url || '').indexOf('/api/gt/') < 0) errors.push('log: ' + p.entry.text + ' ' + (p.entry.url || '')); });
    await t.send('Log.enable');
    await t.goto('http://127.0.0.1:' + port + '/');
    await t.until('window._labelApp && window._labelApp.getState().plansCount > 0', 20000);
    await t.eval('window._labelApp.open(' + JSON.stringify(id) + ').then(function () { return 1; })', 60000);
    await t.until('window._labelApp.getState().planId === ' + JSON.stringify(id), 30000);
    await t.eval('window._labelApp.prefill("rules").then(function () { return 1; })', 120000);
    await C.sleep(1500);
    const st = await t.eval('window._labelApp.getState()');
    fs.mkdirSync(path.join(C.ROOT, 'bench', 'vision', 'out'), { recursive: true });
    const shot = path.join(C.ROOT, 'bench', 'vision', 'out', 'label-ui.png');
    await t.shot(shot);
    console.log('Состояние: ' + JSON.stringify(st));
    console.log('Снимок: ' + shot);
    console.log(errors.length ? 'Ошибки:\n' + errors.join('\n') : 'Ошибок в консоли нет');
    code = errors.length || !(st.roomsCount > 0) ? 1 : 0;
    t.close();
  } catch (e) {
    console.error(e.message);
  } finally {
    await browser.close();
    server.close();
    try { fs.rmSync(gtDir, { recursive: true, force: true }); } catch (e) { /* занят */ }
  }
  process.exit(code);
}());
