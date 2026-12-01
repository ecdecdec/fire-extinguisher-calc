/*
 * Разметка по подсказкам для всех планов: запуск refine, страница bench/vision/out/teacher/index.html
 * (карточка на план: предпросмотр, число помещений по подсказкам и найденных, уверенность, заметки)
 * и итоговая строка. Если есть эталон bench/vision/gt, считается IoU по классам и F1 помещений.
 *
 *   node tools/ai/teacher/refine-all.js [--hints папка] [--out папка] [--only id] [--no-rules]
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const io = require('./img-io.js');
const refine = require('./refine.js');

const ROOT = path.join(__dirname, '..', '..', '..');
const IMG_DIR = path.join(ROOT, 'bench', 'vision', 'img');
const GT_DIR = path.join(ROOT, 'bench', 'vision', 'gt');

function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

function expectFor(id) {
  try {
    const all = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'vision', 'expect.json'), 'utf8'));
    return all[id] || null;
  } catch (e) { return null; }
}

// Число помещений у распознавания по правилам (как в приложении без сети и без подсказок).
function rulesCount(imageFile) {
  try {
    const V = require(path.join(ROOT, 'js', 'vision.js'));
    const im = io.readImage(imageFile);
    const out = V.findRooms(im.rgba, im.w, im.h, {});
    return out.rooms.length;
  } catch (e) { return null; }
}

// Сравнение с эталоном человека, если он есть: IoU по классам и сопоставление помещений по IoU.
function compareGt(id, labels, w, h, rooms) {
  const f = path.join(GT_DIR, id + '.png');
  if (!fs.existsSync(f)) return null;
  const gt = io.readMaskPng(f);
  const lab = gt.w === w && gt.h === h ? labels : io.resizeNearestMask(labels, w, h, gt.w, gt.h);
  const inter = [0, 0, 0, 0], uni = [0, 0, 0, 0];
  for (let i = 0; i < lab.length; i++) {
    const a = gt.labels[i], b = lab[i];
    if (a === 255) continue;
    for (let c = 0; c < 4; c++) {
      const ia = a === c, ib = b === c;
      if (ia && ib) inter[c]++;
      if (ia || ib) uni[c]++;
    }
  }
  return { iou: inter.map(function (v, c) { return uni[c] ? Math.round(v / uni[c] * 100) / 100 : null; }), rooms: rooms.length };
}

function main() {
  const a = process.argv.slice(2);
  let hintsDir = path.join(ROOT, 'bench', 'vision', 'teacher'), outDir = path.join(ROOT, 'bench', 'vision', 'out', 'teacher'), only = null, rules = true;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--hints') hintsDir = a[++i];
    else if (a[i] === '--out') outDir = a[++i];
    else if (a[i] === '--only') only = a[++i];
    else if (a[i] === '--no-rules') rules = false;
  }
  const files = fs.readdirSync(hintsDir).filter(function (f) { return /\.json$/.test(f) && (!only || f === only + '.json'); }).sort();
  const rows = [];
  files.forEach(function (f) {
    const file = path.join(hintsDir, f);
    let r;
    try { r = refine.refineFile(file, outDir); } catch (e) { console.log('ошибка ' + f + ': ' + e.message); return; }
    const m = r.meta;
    const ex = expectFor(r.id);
    const row = {
      id: r.id, hint: m.stats.hintRooms, found: m.found = m.rooms.length, conf: m.confidence, notes: m.notes,
      expect: ex && ex.roomsRange ? ex.roomsRange.join('–') : (ex && ex.rooms ? String(ex.rooms) : ''),
      rules: rules ? rulesCount(path.join(IMG_DIR, m.image)) : null, ms: r.ms,
      dropped: m.stats.seedsDropped, openings: m.stats.openings,
      lowRooms: m.rooms.filter(function (q) { return q.conf < 0.5; }).length
    };
    try {
      const lab = io.readMaskPng(path.join(outDir, r.id + '.png'));
      row.gt = compareGt(r.id, lab.labels, lab.w, lab.h, m.rooms);
    } catch (e) { row.gt = null; }
    rows.push(row);
    console.log(r.id + ': подсказки ' + row.hint + ', найдено ' + row.found + ', правила ' + row.rules + ', уверенность ' + row.conf);
  });
  const cards = rows.map(function (r) {
    return '<div class="c"><a href="' + esc(r.id) + '.jpg"><img src="' + esc(r.id) + '.jpg" loading="lazy"></a><div class="t"><b>' + esc(r.id) + '</b><br>' +
      'помещений: подсказки ' + r.hint + ', найдено ' + r.found + (r.rules !== null ? ', правила ' + r.rules : '') + (r.expect ? ', ожидается ' + esc(r.expect) : '') + '<br>' +
      'уверенность ' + r.conf + ', слабых помещений ' + r.lowRooms + ', точек отброшено ' + r.dropped + ', проёмов ' + r.openings +
      (r.gt ? '<br>IoU по классам ' + r.gt.iou.join(' / ') : '') + '<br><i>' + esc(r.notes) + '</i></div></div>';
  }).join('\n');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'index.html'),
    '<!doctype html><meta charset="utf-8"><title>Учитель: разметка по подсказкам</title>' +
    '<style>body{font:14px sans-serif;margin:12px;background:#222;color:#eee}.g{display:flex;flex-wrap:wrap;gap:12px}' +
    '.c{width:560px;background:#333;padding:8px}.c img{width:100%}.t{padding-top:6px}</style><h1>Учитель: разметка по подсказкам</h1><div class="g">' + cards + '</div>');
  let sumConf = 0, sumHint = 0, sumFound = 0;
  rows.forEach(function (r) { sumConf += r.conf; sumHint += r.hint; sumFound += r.found; });
  console.log('планов: ' + rows.length + ', средняя уверенность ' + (rows.length ? (sumConf / rows.length).toFixed(2) : '0') +
    ', помещений по подсказкам ' + sumHint + ', найдено ' + sumFound);
  fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(rows, null, 1));
}

main();
