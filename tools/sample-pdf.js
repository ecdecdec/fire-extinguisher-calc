// Формирует PDF-отчёты для встроенных примеров без браузера, чтобы быстро
// посмотреть, как выглядит отчёт после правок.
//
//   node tools/sample-pdf.js [папка] [--lang ru|kk]   (по умолчанию ./out, язык ru)
//
// QR-код в образцах ведёт на example.kz: длина ссылки настоящая, адрес нет.
// В PDF, сформированном на сайте, в коде стоит адрес самого сайта.
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const pdfMake = require(path.join(root, 'vendor', 'pdfmake.min.js'));
pdfMake.vfs = require(path.join(root, 'vendor', 'vfs_report.js')).pdfMake.vfs;
const E = require(path.join(root, 'js', 'engine.js'));
const P = require(path.join(root, 'js', 'presets.js'));
const PL = require(path.join(root, 'js', 'plan.js'));
const R = require(path.join(root, 'js', 'report.js'));
const SH = require(path.join(root, 'js', 'share.js'));

const args = process.argv.slice(2);
let lang = 'ru';
let dirArg = '';
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--lang' && args[i + 1]) { lang = args[++i]; }
  else if (args[i].indexOf('--lang=') === 0) { lang = args[i].slice(7); }
  else if (!dirArg && args[i].charAt(0) !== '-') { dirArg = args[i]; }
}
const outDir = path.resolve(dirArg || path.join(root, 'out'));
fs.mkdirSync(outDir, { recursive: true });

const now = new Date();
const today = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
const suffix = lang === 'kk' ? '-kk' : '';

Object.keys(P.EXAMPLES).forEach(async function (key) {
  const input = P.EXAMPLES[key].build();
  input.building.inspector = 'Иванов И. И., инспектор';
  input.building.date = today;
  // у производственной базы схема открыта, чтобы в отчёт попала расстановка по нормам
  if (key === 'factory') input.floors.forEach(function (f, fi) { f.rooms.forEach(function (r, ri) { r.id = 'x' + fi + '_' + ri; }); f.plan = { open: true, ext: [] }; });
  const result = E.calculate(input, { lang: lang });
  const audit = PL.audit(input, result, { lang: lang });
  const link = 'https://example.kz/#o=' + await SH.encode(input);
  const meta = { lang: lang, generatedAt: now, audit: audit, schemes: PL.schemes(input, result, audit), link: link };
  const file = path.join(outDir, key + suffix + '.pdf');
  pdfMake.createPdf(R.buildDoc(result, meta), null, R.FONTS).getBuffer(function (buffer) {
    fs.writeFileSync(file, Buffer.from(buffer));
    console.log(file + ': ' + buffer.length + ' байт; итог: ' +
      result.totals.map(function (t) { return t.count + ' × ' + t.code; }).join(', '));
  });
});
