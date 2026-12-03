// Проверка интерфейса в настоящем браузере одной командой: запускает локальный сервер и
// Edge (или Chrome) без окна, открывает tests/ui-smoke.html и печатает результат.
//   node tools/check-ui.js        (npm run check:ui)
const C = require('./cdp.js');

(async function () {
  const port = 8800 + Math.floor(Math.random() * 100);
  const server = await C.serve(port);
  const browser = await C.launch({ port: 9400 + Math.floor(Math.random() * 100), width: 1400, height: 1000 });
  let code = 1;
  try {
    const t = await C.tab(browser, 'about:blank');
    const errors = [], csp = [];
    await t.send('Log.enable');
    await t.send('Page.addScriptToEvaluateOnNewDocument', {
      source: "window.addEventListener('securitypolicyviolation', function (e) { console.error('[CSP] ' + e.effectiveDirective + ': ' + (e.blockedURI || 'inline')); }, true);"
    });
    t.on('Runtime.exceptionThrown', p => errors.push(p.exceptionDetails.exception ? p.exceptionDetails.exception.description : p.exceptionDetails.text));
    t.on('Log.entryAdded', p => {
      if (p.entry && (p.entry.source === 'security' || /Content Security Policy|Refused to /i.test(p.entry.text || ''))) csp.push(p.entry.text);
    });
    t.on('Runtime.consoleAPICalled', p => {
      const txt = (p.args || []).map(a => a.value !== undefined ? String(a.value) : (a.description || '')).join(' ');
      if (/^\[CSP\]|Content Security Policy|Refused to /i.test(txt)) csp.push(txt);
    });
    await t.goto('http://127.0.0.1:' + port + '/tests/ui-smoke.html');
    await t.until("document.getElementById('summary') && !/Выполняется/.test(document.getElementById('summary').textContent)", 240000);
    const out = await t.eval("({ summary: document.getElementById('summary').textContent, rows: [...document.querySelectorAll('#report div')].map(d => d.textContent) })");
    out.rows.filter(r => r.startsWith('FAIL')).forEach(r => console.log(r));
    console.log(out.summary);
    if (errors.length) console.log('Ошибки на странице:\n' + errors.join('\n'));
    if (csp.length) console.log('Нарушения CSP:\n' + csp.join('\n'));
    const m = /не пройдено (\d+)/.exec(out.summary);
    code = !m || Number(m[1]) > 0 || out.rows.some(r => r.startsWith('FAIL')) || errors.length || csp.length ? 1 : 0;
    t.close();
  } catch (e) {
    console.error(e.message);
  } finally {
    await browser.close();
    server.kill();
  }
  process.exit(code);
}());
