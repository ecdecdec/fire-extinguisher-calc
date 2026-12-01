/*
 * Разметка учителя в набор для обучения (формат docs/ai.md): снимок jpg, метки png, описание json.
 * Длинная сторона 512, снимок усредняется по площади, метки ближайшим соседом.
 *
 *   node tools/ai/teacher/to-train.js [--min-conf 0.6] [--labels папка] [--out папка] [--gt папка] [--val-every 5]
 *
 * Отложенные планы не копируются (holdout.js): стенд bench/vision/expect.json, эталон людей
 * bench/vision/gt в любом статусе, планы общей страницы разметки bench/vision/holdout.json.
 * Результат по умолчанию: %LOCALAPPDATA%\firecalc-build\ai-data\teacher-v1\{train,val}.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const io = require('./img-io.js');
const { heldOut } = require('./holdout.js');

const ROOT = path.join(__dirname, '..', '..', '..');
const IMG_DIR = path.join(ROOT, 'bench', 'vision', 'img');
const SIZE = 512;
const KINDS = {
  'evacuation-plan-photo': 'evacuation', 'evacuation-plan-flat': 'evacuation', 'photo-of-drawing': 'photo',
  'architectural-drawing': 'bti', 'colored-plan': 'colored', scan: 'scan', sketch: 'sketch'
};

function kindOf(id) {
  try {
    const all = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'vision', 'expect.json'), 'utf8'));
    if (all[id] && KINDS[all[id].kind]) return KINDS[all[id].kind];
  } catch (e) { /* нет списка: определим по имени */ }
  if (/evac|flucht|rettung|emergency|exit|safety/i.test(id)) return 'evacuation';
  if (/color|colour/i.test(id)) return 'colored';
  return 'scan';
}

// Эталон людей в любом статусе (черновик тоже станет проверочным планом).
function hasGt(gtDir, id) {
  return fs.existsSync(path.join(gtDir, id + '.json'));
}

// Детерминированное разделение: номер по порядку, каждый valEvery-й план в проверочную часть.
function convert(meta, labelsFile, imageFile, outBase, num, stem) {
  const im = io.readImage(imageFile);
  const lab = io.readMaskPng(labelsFile);
  const k = SIZE / Math.max(im.w, im.h);
  const ow = Math.max(1, Math.round(im.w * k)), oh = Math.max(1, Math.round(im.h * k));
  const rgba = io.resizeAreaRgba(im.rgba, im.w, im.h, ow, oh);
  const labels = io.resizeNearestMask(lab.labels, lab.w, lab.h, ow, oh);
  fs.mkdirSync(outBase, { recursive: true });
  io.writeJpeg(path.join(outBase, stem + '.jpg'), rgba, ow, oh, 90);
  io.writeGrayPng(path.join(outBase, stem + '.png'), labels, ow, oh);
  const sx = ow / meta.w, sy = oh / meta.h;
  const info = {
    kind: kindOf(meta.id), tags: ['teacher'], pxPerM: null,
    rooms: meta.rooms.map(function (r) {
      return { poly: r.poly.map(function (p) { return [Math.round(p[0] * sx), Math.round(p[1] * sy)]; }), areaM2: null };
    }),
    seed: num, source: meta.id, conf: meta.confidence
  };
  fs.writeFileSync(path.join(outBase, stem + '.json'), JSON.stringify(info));
  return info;
}

function main() {
  const a = process.argv.slice(2);
  const local = process.env.LOCALAPPDATA || path.join(ROOT, 'bench', 'vision', 'out');
  let minConf = 0.6, labelsDir = path.join(ROOT, 'bench', 'vision', 'out', 'teacher'), gtDir = path.join(ROOT, 'bench', 'vision', 'gt');
  let outDir = path.join(local, 'firecalc-build', 'ai-data', 'teacher-v1'), valEvery = 5;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--min-conf') minConf = Number(a[++i]);
    else if (a[i] === '--labels') labelsDir = a[++i];
    else if (a[i] === '--out') outDir = a[++i];
    else if (a[i] === '--gt') gtDir = a[++i];
    else if (a[i] === '--val-every') valEvery = Math.max(2, Number(a[++i]) || 5);
  }
  const ids = fs.readdirSync(labelsDir).filter(function (f) { return /\.json$/.test(f) && f !== 'summary.json'; }).sort();
  const counts = { train: 0, val: 0 }, kinds = {};
  let skipped = 0, gtSkipped = 0, n = 0;
  const held = heldOut();
  ids.forEach(function (f) {
    const id = f.replace(/\.json$/, '');
    const meta = JSON.parse(fs.readFileSync(path.join(labelsDir, f), 'utf8'));
    if (!meta.rooms || meta.confidence === undefined) return;
    if (held.has(id) || hasGt(gtDir, id)) { gtSkipped++; return; }
    if (meta.confidence < minConf) { skipped++; return; }
    n++;
    const part = n % valEvery === 0 ? 'val' : 'train';
    counts[part]++;
    const stem = String(counts[part]).padStart(6, '0');
    const info = convert(meta, path.join(labelsDir, id + '.png'), path.join(IMG_DIR, meta.image), path.join(outDir, part), n, stem);
    kinds[info.kind] = (kinds[info.kind] || 0) + 1;
  });
  ['train', 'val'].forEach(function (part) {
    const total = counts[part];
    const share = {};
    Object.keys(kinds).forEach(function (k) { share[k] = Math.round(kinds[k] / Math.max(1, counts.train + counts.val) * 100) / 100; });
    fs.mkdirSync(path.join(outDir, part), { recursive: true });
    fs.writeFileSync(path.join(outDir, part, 'index.json'), JSON.stringify({
      count: total, kinds: share, generator: 'teacher/1', params: { minConf: minConf, valEvery: valEvery, size: SIZE }
    }, null, 1));
  });
  console.log('train ' + counts.train + ', val ' + counts.val + ', ниже порога ' + skipped + ', отложено для проверки ' + gtSkipped + ' -> ' + outDir);
}

if (require.main === module) main();
module.exports = { convert: convert, kindOf: kindOf };
