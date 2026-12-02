/*
 * Сверка двух разметок одного плана (калибровка двух разметчиков).
 * Считает IoU по классам, сопоставление помещений, разницу площадей, разницу
 * требуемого количества огнетушителей и печатает участки плана с расхождениями.
 *
 * Запуск:
 *   node tools/label/agree.js <разметка_А> <разметка_Б> [--json]
 *   (путь может быть без расширения, .png или .json)
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const PNG = require('./png.js');
const LM = require('./label-map.js');
const BR = require('../bench-report.js');

const CLASS_NAMES = {
  0: 'не план (0)',
  1: 'стена (1)',
  2: 'проём (2)',
  3: 'помещение (3)'
};
const CLASSES = [0, 1, 2, 3];

function round2(x) { return Math.round(x * 100) / 100; }
function round4(x) { return Math.round(x * 10000) / 10000; }

function resolvePair(inputPath) {
  let base = inputPath;
  if (base.endsWith('.json')) base = base.slice(0, -5);
  else if (base.endsWith('.png')) base = base.slice(0, -4);
  const pngPath = base + '.png';
  const jsonPath = base + '.json';
  if (!fs.existsSync(pngPath)) throw new Error('Не найден файл карты меток: ' + pngPath);
  const dec = PNG.readPngBuffer(fs.readFileSync(pngPath));
  const labels = dec.gray || (function () {
    const g = new Uint8Array(dec.w * dec.h);
    for (let i = 0; i < g.length; i++) g[i] = dec.rgba[i * 4];
    return g;
  }());
  let json = null;
  if (fs.existsSync(jsonPath)) {
    json = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  }
  return { name: path.basename(base), labels: labels, w: dec.w, h: dec.h, json: json };
}

function sectorLabel(cx, cy, w, h) {
  const gx = cx < w / 3 ? 'лево' : (cx > (2 * w) / 3 ? 'право' : 'центр');
  const gy = cy < h / 3 ? 'верх' : (cy > (2 * h) / 3 ? 'низ' : 'середина');
  if (gx === 'центр' && gy === 'середина') return 'центр';
  return gy + '-' + gx;
}

// Связные области расхождений между двумя картами меток.
function findDiffRegions(labelsA, labelsB, w, h, maxRegions) {
  const n = w * h;
  const diff = new Uint8Array(n);
  let diffPx = 0;
  for (let i = 0; i < n; i++) {
    const a = labelsA[i], b = labelsB[i];
    if (a === 255 || b === 255) continue;
    if (a !== b) { diff[i] = 1; diffPx += 1; }
  }
  if (!diffPx) return [];

  const visited = new Uint8Array(n);
  const queue = new Int32Array(n);
  const regions = [];
  const minPx = Math.max(16, Math.round(n * 0.0001));

  for (let i = 0; i < n; i++) {
    if (!diff[i] || visited[i]) continue;
    let head = 0, tail = 0;
    visited[i] = 1;
    queue[tail++] = i;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    let sx = 0, sy = 0;
    const pairs = {};

    while (head < tail) {
      const cur = queue[head++];
      const x = cur % w, y = (cur - x) / w;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      sx += x; sy += y;
      const pk = labelsA[cur] + '->' + labelsB[cur];
      pairs[pk] = (pairs[pk] || 0) + 1;

      let j;
      if (x > 0 && diff[j = cur - 1] && !visited[j]) { visited[j] = 1; queue[tail++] = j; }
      if (x + 1 < w && diff[j = cur + 1] && !visited[j]) { visited[j] = 1; queue[tail++] = j; }
      if (y > 0 && diff[j = cur - w] && !visited[j]) { visited[j] = 1; queue[tail++] = j; }
      if (y + 1 < h && diff[j = cur + w] && !visited[j]) { visited[j] = 1; queue[tail++] = j; }
    }

    if (tail < minPx) continue;
    let topPair = '', topN = 0;
    Object.keys(pairs).forEach(function (k) {
      if (pairs[k] > topN) { topN = pairs[k]; topPair = k; }
    });
    const parts = topPair.split('->');
    const aCls = Number(parts[0]), bCls = Number(parts[1]);
    const cx = sx / tail, cy = sy / tail;
    regions.push({
      px: tail,
      sharePct: round2((tail / n) * 100),
      bbox: [x0, y0, x1 + 1, y1 + 1],
      sector: sectorLabel(cx, cy, w, h),
      fromClass: aCls,
      toClass: bCls,
      transition: (CLASS_NAMES[aCls] || aCls) + ' -> ' + (CLASS_NAMES[bCls] || bCls)
    });
  }

  regions.sort(function (a, b) { return b.px - a.px; });
  return regions.slice(0, maxRegions || 10);
}

function compareLabelings(a, b) {
  if (a.w !== b.w || a.h !== b.h) {
    throw new Error('Размеры карт меток не совпадают: ' + a.w + 'x' + a.h + ' и ' + b.w + 'x' + b.h);
  }
  const w = a.w, h = a.h, n = w * h;

  // 1. Попиксельный IoU по классам
  const inter = {};
  const uni = {};
  CLASSES.forEach(function (c) { inter[c] = 0; uni[c] = 0; });
  let validPx = 0, samePx = 0;
  for (let i = 0; i < n; i++) {
    const la = a.labels[i], lb = b.labels[i];
    if (la === 255 || lb === 255) continue;
    validPx += 1;
    if (la === lb) samePx += 1;
    for (let k = 0; k < CLASSES.length; k++) {
      const c = CLASSES[k];
      if (la === c && lb === c) { inter[c] += 1; uni[c] += 1; }
      else if (la === c || lb === c) { uni[c] += 1; }
    }
  }

  const classIou = {};
  let iouSum = 0, iouCnt = 0;
  CLASSES.forEach(function (c) {
    const v = uni[c] > 0 ? round4(inter[c] / uni[c]) : null;
    classIou[c] = v;
    if (v !== null) { iouSum += v; iouCnt += 1; }
  });
  const mIou = iouCnt > 0 ? round4(iouSum / iouCnt) : null;
  const pixelAcc = validPx > 0 ? round4(samePx / validPx) : null;

  // 2. Помещения и площади
  const scaleA = (a.json && a.json.pxPerM > 0) ? a.json.pxPerM : ((b.json && b.json.pxPerM > 0) ? b.json.pxPerM : 0);
  const scaleB = (b.json && b.json.pxPerM > 0) ? b.json.pxPerM : scaleA;

  const exA = LM.extractRooms(a.labels, w, h, { pxPerM: scaleA, minPx: 4 });
  const exB = LM.extractRooms(b.labels, w, h, { pxPerM: scaleB, minPx: 4 });
  if (a.json && Array.isArray(a.json.rooms)) LM.transferRoomMeta(a.json.rooms, exA.rooms, w, h);
  if (b.json && Array.isArray(b.json.rooms)) LM.transferRoomMeta(b.json.rooms, exB.rooms, w, h);

  const matching = LM.matchRooms(exA.rooms, exB.rooms, w, h, scaleA, scaleB, 0.5);

  const matchedA = new Set(), matchedB = new Set();
  for (let i = 0; i < matching.matches.length; i++) {
    matchedA.add(matching.matches[i].g);
    matchedB.add(matching.matches[i].p);
  }
  const onlyInA = [];
  for (let i = 0; i < exA.rooms.length; i++) {
    if (!matchedA.has(i)) {
      const r = exA.rooms[i];
      onlyInA.push({ id: r.id, areaM2: r.areaM2, px: r.px, bbox: r.bbox, sector: sectorLabel(r.lx, r.ly, w, h) });
    }
  }
  const onlyInB = [];
  for (let i = 0; i < exB.rooms.length; i++) {
    if (!matchedB.has(i)) {
      const r = exB.rooms[i];
      onlyInB.push({ id: r.id, areaM2: r.areaM2, px: r.px, bbox: r.bbox, sector: sectorLabel(r.lx, r.ly, w, h) });
    }
  }

  // 3. Разница требуемого количества огнетушителей (если задан масштаб)
  let calcDiff = null;
  if (scaleA > 0 && scaleB > 0) {
    const calcA = BR.evalRoomSet(exA.rooms, scaleA, w, h);
    const calcB = BR.evalRoomSet(exB.rooms, scaleB, w, h);
    const cmp = BR.compareCounts(calcA.byType, calcB.byType);
    calcDiff = {
      a: calcA,
      b: calcB,
      counts: cmp,
      placementDiff: calcB.placementCount - calcA.placementCount
    };
  }

  // 4. Крупнейшие области расхождений на плане
  const diffRegions = findDiffRegions(a.labels, b.labels, w, h, 10);

  return {
    w: w,
    h: h,
    pixelAcc: pixelAcc,
    mIou: mIou,
    classIou: classIou,
    scaleA: scaleA || null,
    scaleB: scaleB || null,
    rooms: {
      countA: exA.rooms.length,
      countB: exB.rooms.length,
      matched: matching.found,
      onlyInA: onlyInA,
      onlyInB: onlyInB,
      merged: matching.merged,
      splits: matching.splits,
      f1: matching.f1,
      medAreaErrPct: matching.medAreaErrPct,
      totalAreaA: matching.totalGtArea,
      totalAreaB: matching.totalPredArea,
      totalAreaDiffPct: matching.totalAreaErrPct
    },
    calcDiff: calcDiff,
    diffRegions: diffRegions
  };
}

function fmtPct(v) { return v === null || v === undefined ? '-' : (v * 100).toFixed(1) + '%'; }

function printAgreement(nameA, nameB, res) {
  console.log('=== СОГЛАСИЕ РАЗМЕТОК: ' + nameA + ' и ' + nameB + ' (' + res.w + ' x ' + res.h + ') ===');
  console.log('Совпадение пикселей: ' + fmtPct(res.pixelAcc) + ' | Средний IoU (mIoU): ' + fmtPct(res.mIou));
  CLASSES.forEach(function (c) {
    console.log('  ' + CLASS_NAMES[c] + ': IoU = ' + fmtPct(res.classIou[c]));
  });

  const rm = res.rooms;
  console.log('\nПомещения: А = ' + rm.countA + ', Б = ' + rm.countB + ', совпало (IoU >= 0,5) = ' + rm.matched +
    ', F1 = ' + fmtPct(rm.f1) + ', слито = ' + rm.merged + ', разрезано = ' + rm.splits);
  if (res.scaleA) {
    console.log('Общая площадь: А = ' + rm.totalAreaA + ' м², Б = ' + rm.totalAreaB + ' м² (разница ' +
      (rm.totalAreaDiffPct !== null ? (rm.totalAreaDiffPct > 0 ? '+' : '') + rm.totalAreaDiffPct + '%' : '-') +
      ', медиана по совпавшим: ' + (rm.medAreaErrPct !== null ? rm.medAreaErrPct + '%' : '-') + ')');
  }

  if (res.calcDiff) {
    const cd = res.calcDiff;
    const types = Object.keys(cd.counts.byType).map(function (k) {
      const t = cd.counts.byType[k];
      return k + ': А=' + t.gt + ', Б=' + t.pred + ' (' + (t.diff > 0 ? '+' : '') + t.diff + ')';
    }).join('; ');
    console.log('Огнетушители: ' + (types || '0') + ' | Расстановка: А=' + cd.a.placementCount + ', Б=' + cd.b.placementCount +
      ' (' + (cd.placementDiff > 0 ? '+' : '') + cd.placementDiff + ')');
  } else {
    console.log('Огнетушители: масштаб не задан в обеих разметках.');
  }

  if (res.diffRegions.length) {
    console.log('\nУчастки плана с наибольшими расхождениями:');
    res.diffRegions.forEach(function (d, i) {
      console.log('  ' + (i + 1) + '. [' + d.bbox.join(', ') + '] (' + d.sector + '): ' +
        d.px + ' т (' + d.sharePct + '%), ' + d.transition);
    });
  } else {
    console.log('\nСущественных участков расхождения не найдено.');
  }

  if (rm.onlyInA.length) {
    console.log('\nНесопоставленные помещения только в А (' + rm.onlyInA.length + '):');
    rm.onlyInA.forEach(function (r) {
      console.log('  #' + r.id + ' [' + r.bbox.join(', ') + '] (' + r.sector + '), ' + (r.areaM2 !== null ? r.areaM2 + ' м²' : r.px + ' т²'));
    });
  }
  if (rm.onlyInB.length) {
    console.log('\nНесопоставленные помещения только в Б (' + rm.onlyInB.length + '):');
    rm.onlyInB.forEach(function (r) {
      console.log('  #' + r.id + ' [' + r.bbox.join(', ') + '] (' + r.sector + '), ' + (r.areaM2 !== null ? r.areaM2 + ' м²' : r.px + ' т²'));
    });
  }
}

function main() {
  const argv = process.argv.slice(2);
  const asJson = argv.indexOf('--json') >= 0;
  const positional = argv.filter(function (a) { return a !== '--json'; });
  if (positional.length !== 2) {
    console.error('Использование: node tools/label/agree.js <разметка_А> <разметка_Б> [--json]');
    process.exit(1);
  }
  const a = resolvePair(positional[0]);
  const b = resolvePair(positional[1]);
  const res = compareLabelings(a, b);
  if (asJson) console.log(JSON.stringify(res, null, 2));
  else printAgreement(a.name, b.name, res);
}

if (require.main === module) {
  try { main(); } catch (e) { console.error(e.message); process.exit(1); }
}

module.exports = { compareLabelings: compareLabelings, resolvePair: resolvePair };
