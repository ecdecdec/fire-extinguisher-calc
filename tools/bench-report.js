/*
 * Оценка распознавания реальных планов по итогу расчёта огнетушителей и расстановки «по нормам».
 *
 * Запуск:
 *   node tools/bench-report.js [--draft] [--scale gt|auto] [--engine rules|ai] [--only id1,id2]
 *   node tools/bench-report.js --robust [--all] [--engine rules|ai] [--only id1,id2]
 *
 * Пишет таблицу в терминал, bench/vision/out/report-bench.json и bench/vision/out/report-bench.html.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');

const V = require('../js/vision.js');
const P = require('../js/presets.js');
const E = require('../js/engine.js');
const PL = require('../js/plan.js');
const PNG = require('./label/png.js');
const LM = require('./label/label-map.js');

const ROOT = path.resolve(__dirname, '..');
const BENCH_DIR = path.join(ROOT, 'bench', 'vision');
const IMG_DIR = path.join(BENCH_DIR, 'img');
const GT_DIR = path.join(BENCH_DIR, 'gt');
const OUT_DIR = path.join(BENCH_DIR, 'out');
const OUT_JSON = path.join(OUT_DIR, 'report-bench.json');
const OUT_HTML = path.join(OUT_DIR, 'report-bench.html');

function round1(x) { return Math.round(x * 10) / 10; }
function round2(x) { return Math.round(x * 100) / 100; }

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}

// ---------- чтение исходного изображения (PNG встроенно, JPEG/WebP через Python Pillow или PowerShell) ----------

function readImage(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') {
    const dec = PNG.readPngBuffer(fs.readFileSync(filePath));
    return { w: dec.w, h: dec.h, rgba: dec.rgba };
  }
  // Для JPEG/WebP (файлы из inbox): пробуем Pillow в Python, затем System.Drawing в Windows PowerShell.
  const pyCode = [
    'import sys, struct',
    'from PIL import Image, ImageOps',
    'im = ImageOps.exif_transpose(Image.open(sys.argv[1])).convert("RGBA")',
    'sys.stdout.buffer.write(struct.pack("<II", im.width, im.height))',
    'sys.stdout.buffer.write(im.tobytes())'
  ].join('\n');
  const candidates = [];
  if (process.env.LOCALAPPDATA) {
    candidates.push(path.join(process.env.LOCALAPPDATA, 'firecalc-build', 'ai-venv', 'Scripts', 'python.exe'));
  }
  candidates.push('python', 'python3');
  for (let i = 0; i < candidates.length; i++) {
    try {
      const buf = execFileSync(candidates[i], ['-c', pyCode, filePath], { maxBuffer: 128 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
      if (buf && buf.length >= 8) {
        const w = buf.readUInt32LE(0), h = buf.readUInt32LE(4);
        if (buf.length === 8 + w * h * 4) {
          return { w: w, h: h, rgba: new Uint8ClampedArray(buf.buffer, buf.byteOffset + 8, w * h * 4) };
        }
      }
    } catch (e) { /* пробуем следующий */ }
  }
  if (process.platform === 'win32') {
    const ps = [
      'Add-Type -AssemblyName System.Drawing',
      '$bmp = New-Object System.Drawing.Bitmap($args[0])',
      '$w = $bmp.Width; $h = $bmp.Height',
      '$rect = New-Object System.Drawing.Rectangle(0, 0, $w, $h)',
      '$data = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)',
      '$len = $w * $h * 4; $bytes = New-Object byte[] $len',
      '[System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $bytes, 0, $len)',
      '$bmp.UnlockBits($data); $bmp.Dispose()',
      '$out = New-Object byte[] ($len + 8)',
      '[BitConverter]::GetBytes([uint32]$w).CopyTo($out, 0)',
      '[BitConverter]::GetBytes([uint32]$h).CopyTo($out, 4)',
      'for ($i = 0; $i -lt $len; $i += 4) { $out[$i+8]=$bytes[$i+2]; $out[$i+9]=$bytes[$i+1]; $out[$i+10]=$bytes[$i]; $out[$i+11]=$bytes[$i+3] }',
      '[Console]::OpenStandardOutput().Write($out, 0, $out.Length)'
    ].join('; ');
    const buf = execFileSync('powershell', ['-NoProfile', '-Command', ps, filePath], { maxBuffer: 128 * 1024 * 1024 });
    const w = buf.readUInt32LE(0), h = buf.readUInt32LE(4);
    return { w: w, h: h, rgba: new Uint8ClampedArray(buf.buffer, buf.byteOffset + 8, w * h * 4) };
  }
  throw new Error('Не удалось прочитать изображение: ' + filePath);
}

// ---------- движок нейросети (при --engine ai) ----------

function loadAiEngine() {
  const nnPath = path.join(ROOT, 'js', 'nn.js');
  const jsonPath = path.join(ROOT, 'models', 'plan-seg.json');
  const binPath = path.join(ROOT, 'models', 'plan-seg.bin');
  const missing = [];
  if (!fs.existsSync(nnPath)) missing.push('js/nn.js');
  if (!fs.existsSync(jsonPath)) missing.push('models/plan-seg.json');
  if (!fs.existsSync(binPath)) missing.push('models/plan-seg.bin');
  if (missing.length) {
    const err = new Error('Для --engine ai не хватает файлов: ' + missing.join(', '));
    err.code = 'AI_MISSING';
    throw err;
  }
  const NN = require(nnPath);
  const spec = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const bin = fs.readFileSync(binPath);
  const ab = bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength);
  const model = NN.load(spec, ab);
  return { NN: NN, model: model, meta: { version: spec.version || '', binSha256: spec.binSha256 || '' } };
}

// ---------- распознавание плана (как recognize в tools/bench-vision.js) ----------

function runFindRooms(rgba, w, h, opts, aiCtx) {
  const o = Object.assign({}, opts || {});
  if (aiCtx) {
    const segRes = aiCtx.NN.run(aiCtx.model, rgba, w, h, {});
    o.seg = { labels: segRes.labels, w: segRes.w, h: segRes.h, model: aiCtx.meta };
  }
  return V.findRooms(rgba, w, h, o);
}

function recognize(rgba, w, h, hint, aiCtx) {
  const hnt = hint || {};
  const t0 = performance.now();
  if (hnt.scale > 0) {
    const out = runFindRooms(rgba, w, h, { scale: hnt.scale }, aiCtx);
    return { scale: hnt.scale, out: out, passes: 1, ms: Math.round(performance.now() - t0) };
  }
  if (hnt.areaM2 > 0) {
    const first = runFindRooms(rgba, w, h, { areaM2: hnt.areaM2 }, aiCtx);
    const s1 = V.scaleFromArea(first.rooms, hnt.areaM2);
    if (!(s1 > 0)) {
      return { scale: 0, out: first, passes: 1, ms: Math.round(performance.now() - t0) };
    }
    const out = runFindRooms(rgba, w, h, { scale: s1 }, aiCtx);
    const scale = V.scaleFromArea(out.rooms, hnt.areaM2) || s1;
    return { scale: scale, out: out, passes: 2, ms: Math.round(performance.now() - t0) };
  }
  const out = runFindRooms(rgba, w, h, {}, aiCtx);
  return { scale: 0, out: out, passes: 1, ms: Math.round(performance.now() - t0) };
}

// Автоматический масштаб через OCR надписей площадей (js/vision-ocr.js)
let ocrEnvPromise = null;
let ocrModule = null;

async function tryOcrScale(rgba, w, h, aiCtx) {
  const ocrPath = path.join(ROOT, 'js', 'vision-ocr.js');
  const envPath = path.join(ROOT, 'tests', 'ocr-node-env.js');
  if (!fs.existsSync(ocrPath) || !fs.existsSync(envPath)) return null;
  if (!ocrModule) ocrModule = require(ocrPath);
  if (!ocrEnvPromise) ocrEnvPromise = require(envPath).setup();
  const env = await ocrEnvPromise;
  const first = runFindRooms(rgba, w, h, {}, aiCtx);
  if (!first.rooms.length) return null;
  const labels = await ocrModule.readLabels(rgba, w, h, first.rooms, {
    Tesseract: env.Tesseract,
    base: env.base,
    guessPurpose: P.guessPurpose,
    timeoutMs: 30000
  });
  const sc = ocrModule.scaleFromLabels(first.rooms, labels);
  if (sc && sc.scale > 0) return sc.scale;
  return null;
}

async function closeOcr() {
  if (ocrModule && typeof ocrModule.dispose === 'function') {
    try { await ocrModule.dispose(); } catch (e) { /* пропуск */ }
  }
  if (ocrEnvPromise) {
    try { const env = await ocrEnvPromise; if (env && env.close) env.close(); } catch (e) { /* пропуск */ }
    ocrEnvPromise = null;
  }
}

// ---------- расчёт огнетушителей и расстановки «по нормам» (как в js/app.js) ----------

function bboxOfPoly(poly) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < poly.length; i++) {
    const x = poly[i][0], y = poly[i][1];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}

function evalRoomSet(rooms, scale, imgW, imgH) {
  const s = scale > 0 ? scale : 0;
  const bpRooms = [];
  const floorRooms = [];

  for (let i = 0; i < rooms.length; i++) {
    const r = rooms[i];
    const poly = r.poly;
    const area = r.areaM2 > 0
      ? r.areaM2
      : (r.area > 0 ? r.area : (s > 0 && r.px > 0 ? round2(r.px / (s * s)) : 0));
    if (!(area > 0)) continue;
    const purposeId = (r.purpose && P.BY_ID[r.purpose]) ? r.purpose : 'office';
    const rid = 'r' + (i + 1);
    const bpId = r.id || (i + 1);
    const bb = r.bbox || (poly && poly.length >= 3 ? bboxOfPoly(poly) : [0, 0, Math.sqrt(area) * (s || 1), Math.sqrt(area) * (s || 1)]);
    const lx = r.lx !== undefined ? r.lx : (bb[0] + bb[2]) / 2;
    const ly = r.ly !== undefined ? r.ly : (bb[1] + bb[3]) / 2;
    const roomObj = Object.assign(P.blankRoom(purposeId), {
      id: rid,
      name: r.name || ('Помещение ' + (i + 1)),
      area: round1(area),
      count: 1
    });
    if (s > 0 && poly && poly.length >= 3) {
      roomObj.length = round1((bb[2] - bb[0]) / s);
      roomObj.width = round1((bb[3] - bb[1]) / s);
      roomObj.bp = bpId;
      bpRooms.push({ id: bpId, poly: poly, bbox: bb, lx: lx, ly: ly });
    }
    floorRooms.push(roomObj);
  }

  const floor = {
    id: 'f1',
    name: '1 этаж',
    rooms: floorRooms,
    plan: { open: true, view: 'want', pos: null, ext: [] }
  };
  if (s > 0 && bpRooms.length) {
    floor.blueprint = { w: imgW || 1000, h: imgH || 1000, scale: s, rooms: bpRooms };
  }

  const input = { building: { kind: 'public' }, floors: [floor] };
  const calc = E.calculate(input);

  const byType = {};
  let requiredTotal = 0;
  for (let i = 0; i < calc.totals.length; i++) {
    const t = calc.totals[i];
    const key = t.code;
    byType[key] = (byType[key] || 0) + t.count;
    requiredTotal += t.count;
  }

  const inst = PL.instances(floor, calc.building, 0);
  const rects = PL.layout(inst.list, null);
  const want = PL.wantScene(rects, calc.floors[0], []);
  const extPts = want.ext.filter(function (e) { return e.isExt; });
  const extraCount = extPts.filter(function (e) { return e.extra; }).length;

  return {
    roomsCount: floorRooms.length,
    totalArea: round2(calc.summary.area),
    byType: byType,
    requiredTotal: requiredTotal,
    placementCount: extPts.length,
    placementExtra: extraCount
  };
}

// Сравнение требуемого количества огнетушителей по типам (GT против предсказания).
function compareCounts(gtByType, predByType) {
  const keys = Object.keys(Object.assign({}, gtByType, predByType)).sort();
  const byType = {};
  let undercount = false;
  let overcount = false;
  let absError = 0;
  let gtTotal = 0;
  let predTotal = 0;

  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const g = gtByType[k] || 0;
    const p = predByType[k] || 0;
    const d = p - g;
    byType[k] = { gt: g, pred: p, diff: d };
    gtTotal += g;
    predTotal += p;
    absError += Math.abs(d);
    if (d < 0) undercount = true;
    else if (d > 0) overcount = true;
  }

  let verdict = 'exact';
  if (undercount) verdict = 'undercount';
  else if (overcount) verdict = 'overcount';

  return {
    verdict: verdict,
    exact: verdict === 'exact',
    undercount: undercount,
    overcount: !undercount && overcount,
    gtTotal: gtTotal,
    predTotal: predTotal,
    diffTotal: predTotal - gtTotal,
    absError: absError,
    byType: byType
  };
}

// ---------- оценка одного размеченного плана ----------

function resolvePlanImage(id, gtJson) {
  const candidates = [];
  if (gtJson && gtJson.image) candidates.push(path.join(IMG_DIR, gtJson.image));
  candidates.push(path.join(IMG_DIR, id + '.png'));
  candidates.push(path.join(IMG_DIR, id + '.jpg'));
  candidates.push(path.join(IMG_DIR, 'inbox', id + '.png'));
  candidates.push(path.join(IMG_DIR, 'inbox', id + '.jpg'));
  for (let i = 0; i < candidates.length; i++) {
    if (fs.existsSync(candidates[i])) return candidates[i];
  }
  return null;
}

async function evaluatePlan(id, gtDir, opts, aiCtx) {
  const jsonPath = path.join(gtDir, id + '.json');
  const pngPath = path.join(gtDir, id + '.png');
  const gt = readJson(jsonPath, null);
  if (!gt || !fs.existsSync(pngPath)) return null;

  const imgPath = resolvePlanImage(id, gt);
  if (!imgPath) {
    return { id: id, skipped: true, reason: 'no_image', status: gt.status || 'draft' };
  }

  const labelDec = PNG.readPngBuffer(fs.readFileSync(pngPath));
  const labelMap = labelDec.gray || (function () {
    const g = new Uint8Array(labelDec.w * labelDec.h);
    for (let i = 0; i < g.length; i++) g[i] = labelDec.rgba[i * 4];
    return g;
  }());

  const gtScale = gt.pxPerM > 0 ? gt.pxPerM : 0;
  if (!(gtScale > 0)) {
    return { id: id, skipped: true, reason: 'no_scale', status: gt.status || 'draft' };
  }

  const extracted = LM.extractRooms(labelMap, labelDec.w, labelDec.h, { pxPerM: gtScale, minPx: 4 });
  if (Array.isArray(gt.rooms) && gt.rooms.length) {
    LM.transferRoomMeta(gt.rooms, extracted.rooms, labelDec.w, labelDec.h);
  }
  const gtRooms = extracted.rooms;

  const pic = readImage(imgPath);
  let predRes = null;
  let predScale = 0;
  let scaleSource = '';

  if (opts.scaleMode === 'gt') {
    predRes = recognize(pic.rgba, pic.w, pic.h, { scale: gtScale }, aiCtx);
    predScale = predRes.scale;
    scaleSource = 'gt';
  } else {
    if (gt.floorAreaM2 > 0) {
      predRes = recognize(pic.rgba, pic.w, pic.h, { areaM2: gt.floorAreaM2 }, aiCtx);
      predScale = predRes.scale;
      scaleSource = 'floorAreaM2';
    } else {
      const ocrScale = await tryOcrScale(pic.rgba, pic.w, pic.h, aiCtx);
      if (ocrScale > 0) {
        predRes = recognize(pic.rgba, pic.w, pic.h, { scale: ocrScale }, aiCtx);
        predScale = predRes.scale;
        scaleSource = 'ocr';
      } else {
        return { id: id, skipped: true, reason: 'no_scale', status: gt.status || 'draft' };
      }
    }
  }

  if (!(predScale > 0)) {
    return { id: id, skipped: true, reason: 'no_scale', status: gt.status || 'draft' };
  }

  const predAreas = V.roundAreas(predRes.out.rooms, predScale);
  const predRooms = predRes.out.rooms.map(function (r, idx) {
    return {
      id: r.id,
      px: r.px,
      areaM2: predAreas[idx],
      bbox: r.bbox,
      lx: r.lx,
      ly: r.ly,
      poly: r.poly,
      name: '',
      purpose: ''
    };
  });

  const matching = LM.matchRooms(gtRooms, predRooms, pic.w, pic.h, gtScale, predScale, 0.5);

  // Переносим назначение из эталона на сопоставленные помещения (если в эталоне задано особое назначение).
  for (let i = 0; i < matching.matches.length; i++) {
    const m = matching.matches[i];
    if (gtRooms[m.g] && gtRooms[m.g].purpose) {
      predRooms[m.p].purpose = gtRooms[m.g].purpose;
    }
  }

  const gtCalc = evalRoomSet(gtRooms, gtScale, pic.w, pic.h);
  const predCalc = evalRoomSet(predRooms, predScale, pic.w, pic.h);
  const counts = compareCounts(gtCalc.byType, predCalc.byType);

  return {
    id: id,
    skipped: false,
    status: gt.status || 'draft',
    image: gt.image || path.relative(IMG_DIR, imgPath).replace(/\\/g, '/'),
    w: pic.w,
    h: pic.h,
    gtScale: round2(gtScale),
    predScale: round2(predScale),
    scaleSource: scaleSource,
    ms: predRes.ms,
    gt: gtCalc,
    pred: predCalc,
    counts: counts,
    placementDiff: predCalc.placementCount - gtCalc.placementCount,
    matching: {
      gtCount: matching.gtCount,
      predCount: matching.predCount,
      found: matching.found,
      missed: matching.missed,
      extra: matching.extra,
      merged: matching.merged,
      splits: matching.splits,
      medAreaErrPct: matching.medAreaErrPct,
      totalGtArea: matching.totalGtArea,
      totalPredArea: matching.totalPredArea,
      totalAreaErrPct: matching.totalAreaErrPct
    },
    gtPolys: gtRooms.map(function (r) { return { id: r.id, poly: r.poly, lx: r.lx, ly: r.ly, area: r.areaM2 }; }),
    predPolys: predRooms.map(function (r) { return { id: r.id, poly: r.poly, lx: r.lx, ly: r.ly, area: r.areaM2 }; })
  };
}

function summarize(results) {
  const evaluated = results.filter(function (r) { return r && !r.skipped; });
  const noScale = results.filter(function (r) { return r && r.skipped && r.reason === 'no_scale'; }).length;
  const noImage = results.filter(function (r) { return r && r.skipped && r.reason === 'no_image'; }).length;

  let exact = 0, undercount = 0, overcount = 0;
  let absCountErrSum = 0;
  const absTotalAreaErrs = [];

  for (let i = 0; i < evaluated.length; i++) {
    const r = evaluated[i];
    if (r.counts.verdict === 'exact') exact += 1;
    else if (r.counts.verdict === 'undercount') undercount += 1;
    else overcount += 1;
    absCountErrSum += r.counts.absError;
    if (r.matching.totalAreaErrPct !== null && isFinite(r.matching.totalAreaErrPct)) {
      absTotalAreaErrs.push(Math.abs(r.matching.totalAreaErrPct));
    }
  }

  return {
    plans: evaluated.length,
    noScale: noScale,
    noImage: noImage,
    exact: exact,
    undercount: undercount,
    overcount: overcount,
    meanAbsCountErr: evaluated.length ? round2(absCountErrSum / evaluated.length) : null,
    medianTotalAreaErrPct: absTotalAreaErrs.length ? round2(LM.percentile(absTotalAreaErrs, 0.5)) : null
  };
}

// ---------- вывод таблицы в терминал и HTML-страницы ----------

function padL(s, n) { const t = String(s); return t.length >= n ? t : ' '.repeat(n - t.length) + t; }
function padR(s, n) { const t = String(s); return t.length >= n ? t : t + ' '.repeat(n - t.length); }
function fmtTypes(byType) {
  const keys = Object.keys(byType).sort();
  if (!keys.length) return '0';
  return keys.map(function (k) { return byType[k] + ' ' + k; }).join(', ');
}
function fmtDiffTypes(compByType) {
  const keys = Object.keys(compByType).sort();
  if (!keys.length) return '0';
  return keys.map(function (k) {
    const d = compByType[k].diff;
    return (d > 0 ? '+' : '') + d + ' ' + k;
  }).join(', ');
}

function sortPlansUndercountFirst(evaluated) {
  const order = { undercount: 0, overcount: 1, exact: 2 };
  return evaluated.slice().sort(function (a, b) {
    return (order[a.counts.verdict] - order[b.counts.verdict]) ||
      (b.counts.absError - a.counts.absError) ||
      a.id.localeCompare(b.id);
  });
}

function printReportTable(report) {
  const ordered = sortPlansUndercountFirst(report.plans);
  console.log('\n=== ОЦЕНКА ПО ИТОГУ РАСЧЁТА (' + report.summary.plans + ' планов, движок: ' + report.engine + ', масштаб: ' + report.scaleMode + ') ===');
  if (!ordered.length) {
    console.log('Нет подходящих планов для оценки (нет масштаба: ' + report.summary.noScale + ').');
    return;
  }
  const head = padR('id', 26) + padR('итог', 11) + padR('GT огнетуш.', 16) + padR('Пр. огнетуш.', 16) +
    padR('разница', 14) + padL('расст.', 9) + padL('S err%', 8) + padL('fnd/gt', 8) +
    padL('mis', 4) + padL('ext', 4) + padL('mrg', 4) + padL('spl', 4) + padL('med%', 7);
  console.log(head);
  console.log('-'.repeat(head.length));

  const verdictRu = { undercount: 'ЗАНИЖЕНИЕ', overcount: 'завышение', exact: 'точно' };
  for (let i = 0; i < ordered.length; i++) {
    const r = ordered[i];
    const m = r.matching;
    const areaErr = m.totalAreaErrPct !== null ? ((m.totalAreaErrPct > 0 ? '+' : '') + m.totalAreaErrPct.toFixed(1)) : '-';
    const medErr = m.medAreaErrPct !== null ? m.medAreaErrPct.toFixed(1) : '-';
    console.log(
      padR(r.id.slice(0, 25), 26) +
      padR(verdictRu[r.counts.verdict] || r.counts.verdict, 11) +
      padR(fmtTypes(r.gt.byType), 16) +
      padR(fmtTypes(r.pred.byType), 16) +
      padR(fmtDiffTypes(r.counts.byType), 14) +
      padL(r.gt.placementCount + '/' + r.pred.placementCount, 9) +
      padL(areaErr, 8) +
      padL(m.found + '/' + m.gtCount, 8) +
      padL(m.missed, 4) +
      padL(m.extra, 4) +
      padL(m.merged, 4) +
      padL(m.splits, 4) +
      padL(medErr, 7)
    );
  }

  const s = report.summary;
  console.log('-'.repeat(head.length));
  console.log('Точно по количеству: ' + s.exact + ' | Занижение (опасно): ' + s.undercount + ' | Завышение: ' + s.overcount + ' | Нет масштаба: ' + s.noScale);
  console.log('Средняя абс. ошибка количества: ' + (s.meanAbsCountErr !== null ? s.meanAbsCountErr : '-') +
    ' | Медиана ошибки общей площади: ' + (s.medianTotalAreaErrPct !== null ? s.medianTotalAreaErrPct + '%' : '-'));
}

function escHtml(s) {
  return String(s || '').replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
  });
}

const COLORS = ['#1f77b4', '#d62728', '#2ca02c', '#9467bd', '#8c564b', '#e377c2', '#17becf', '#bcbd22', '#ff7f0e', '#7f7f7f'];

function overlaySvg(polys, w, h) {
  const font = Math.max(10, Math.round(Math.max(w, h) / 65));
  const items = (polys || []).map(function (r, i) {
    const pts = r.poly.map(function (p) { return p[0] + ',' + p[1]; }).join(' ');
    const col = COLORS[i % COLORS.length];
    const lbl = r.id + (r.area ? ' (' + r.area + ')' : '');
    return '<polygon points="' + pts + '" fill="' + col + '" fill-opacity="0.32" stroke="' + col + '" stroke-width="' + Math.max(1, font / 6) + '"/>' +
      '<text x="' + r.lx + '" y="' + r.ly + '" font-size="' + font + '" text-anchor="middle" paint-order="stroke" stroke="#fff" stroke-width="' + (font / 4) + '">' + escHtml(lbl) + '</text>';
  }).join('');
  return '<svg viewBox="0 0 ' + w + ' ' + h + '">' + items + '</svg>';
}

function writeHtmlReport(report) {
  const ordered = sortPlansUndercountFirst(report.plans);
  const verdictRu = { undercount: 'Занижение', overcount: 'Завышение', exact: 'Точно' };
  const s = report.summary;
  const sections = ordered.map(function (r) {
    const m = r.matching;
    const imgSrc = '../img/' + r.image.split('/').map(encodeURIComponent).join('/');
    return '<section>' +
      '<h2>' + escHtml(r.id) + ' (' + escHtml(verdictRu[r.counts.verdict] || r.counts.verdict) + ', ' + escHtml(r.status) + ')</h2>' +
      '<p>Огнетушители: GT = ' + escHtml(fmtTypes(r.gt.byType)) + ', прогноз = ' + escHtml(fmtTypes(r.pred.byType)) +
        ', разница = ' + escHtml(fmtDiffTypes(r.counts.byType)) +
        '. Расстановка по нормам: GT = ' + r.gt.placementCount + ', прогноз = ' + r.pred.placementCount + '.</p>' +
      '<p>Площадь: GT = ' + m.totalGtArea + ' м², прогноз = ' + m.totalPredArea + ' м² (' +
        (m.totalAreaErrPct !== null ? m.totalAreaErrPct + '%' : '-') + '). Помещения: найдено ' + m.found + ' из ' + m.gtCount +
        ', пропущено ' + m.missed + ', лишних ' + m.extra + ', слито ' + m.merged + ', разрезано ' + m.splits +
        ', медиана ошибки площади ' + (m.medAreaErrPct !== null ? m.medAreaErrPct + '%' : '-') + '.</p>' +
      '<div class="pair">' +
        '<figure><figcaption>Эталон (GT)</figcaption><div class="pic"><img src="' + imgSrc + '" alt="">' + overlaySvg(r.gtPolys, r.w, r.h) + '</div></figure>' +
        '<figure><figcaption>Распознавание (' + escHtml(report.engine) + ')</figcaption><div class="pic"><img src="' + imgSrc + '" alt="">' + overlaySvg(r.predPolys, r.w, r.h) + '</div></figure>' +
      '</div>' +
    '</section>';
  }).join('\n');

  let robustHtml = '';
  if (report.robust && report.robust.summary) {
    const rs = report.robust.summary;
    const rows = Object.keys(rs.byTransform).map(function (k) {
      const t = rs.byTransform[k];
      return '<tr><td>' + escHtml(k) + '</td><td>' + t.changed + ' / ' + t.total + '</td><td>' + (t.changeRate * 100).toFixed(1) + '%</td></tr>';
    }).join('');
    robustHtml = '<section><h2>Устойчивость к искажениям (' + rs.plans + ' планов)</h2>' +
      '<p>Всего проверок: ' + rs.totalChecks + ', изменилось число огнетушителей: ' + rs.totalChanged + ' (' + (rs.changeRate * 100).toFixed(1) + '%).</p>' +
      '<table><thead><tr><th>Искажение</th><th>Изменилось</th><th>Доля</th></tr></thead><tbody>' + rows + '</tbody></table></section>';
  }

  const html = '<!doctype html><html lang="ru"><meta charset="utf-8"><title>Оценка по итогу расчёта</title>' +
    '<style>body{font:14px/1.4 system-ui,sans-serif;margin:16px;color:#111}section{margin:0 0 28px;border-bottom:1px solid #ddd;padding-bottom:16px}' +
    'h1{font-size:20px}h2{font-size:16px;margin:0 0 6px}.pair{display:grid;grid-template-columns:1fr 1fr;gap:12px;max-width:1400px}' +
    'figure{margin:0}figcaption{font-size:12px;color:#555;margin-bottom:4px}.pic{position:relative}.pic img{display:block;width:100%}' +
    '.pic svg{position:absolute;inset:0;width:100%;height:100%}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:4px 8px;text-align:left}</style>' +
    '<h1>Оценка по итогу расчёта (' + escHtml(report.engine) + ', масштаб: ' + escHtml(report.scaleMode) + ')</h1>' +
    '<p>Планов: ' + s.plans + ', точно: ' + s.exact + ', занижение: ' + s.undercount + ', завышение: ' + s.overcount +
    ', нет масштаба: ' + s.noScale + ', средняя абс. ошибка: ' + (s.meanAbsCountErr !== null ? s.meanAbsCountErr : '-') +
    ', медиана ошибки общей площади: ' + (s.medianTotalAreaErrPct !== null ? s.medianTotalAreaErrPct + '%' : '-') + '.</p>' +
    sections + robustHtml + '</html>';

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT_HTML, html, 'utf8');
}

// ---------- разбор аргументов и запуск ----------

function parseArgs(argv) {
  const args = { draft: false, scaleMode: 'gt', engine: 'rules', robust: false, all: false, only: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--draft') args.draft = true;
    else if (a === '--robust') args.robust = true;
    else if (a === '--all') args.all = true;
    else if (a === '--scale' && i + 1 < argv.length) args.scaleMode = argv[++i];
    else if (a.indexOf('--scale=') === 0) args.scaleMode = a.slice(8);
    else if (a === '--engine' && i + 1 < argv.length) args.engine = argv[++i];
    else if (a.indexOf('--engine=') === 0) args.engine = a.slice(9);
    else if (a === '--only' && i + 1 < argv.length) {
      argv[++i].split(',').forEach(function (x) { if (x.trim()) args.only.push(x.trim()); });
    } else if (a.indexOf('--only=') === 0) {
      a.slice(7).split(',').forEach(function (x) { if (x.trim()) args.only.push(x.trim()); });
    } else {
      throw new Error('Неизвестный аргумент: ' + a);
    }
  }
  if (args.scaleMode !== 'gt' && args.scaleMode !== 'auto') {
    throw new Error('Неверное значение --scale: ' + args.scaleMode + ' (нужно gt или auto)');
  }
  if (args.engine !== 'rules' && args.engine !== 'ai') {
    throw new Error('Неверное значение --engine: ' + args.engine + ' (нужно rules или ai)');
  }
  return args;
}

function listGtIds(gtDir, includeDraft, onlySet) {
  if (!fs.existsSync(gtDir)) return [];
  return fs.readdirSync(gtDir)
    .filter(function (f) { return f.endsWith('.json'); })
    .map(function (f) { return f.slice(0, -5); })
    .sort()
    .filter(function (id) {
      if (onlySet && onlySet.size > 0 && !onlySet.has(id)) return false;
      const gt = readJson(path.join(gtDir, id + '.json'), null);
      if (!gt) return false;
      if (includeDraft) return true;
      return gt.status === 'checked';
    });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  let aiCtx = null;
  if (args.engine === 'ai') {
    try {
      aiCtx = loadAiEngine();
    } catch (e) {
      console.error(e.message);
      process.exit(2);
    }
  }

  const onlySet = args.only.length ? new Set(args.only) : null;
  const gtIds = listGtIds(GT_DIR, args.draft, onlySet);
  const rawResults = [];

  for (let i = 0; i < gtIds.length; i++) {
    const res = await evaluatePlan(gtIds[i], GT_DIR, args, aiCtx);
    if (res) rawResults.push(res);
  }

  await closeOcr();

  const evaluated = rawResults.filter(function (r) { return !r.skipped; });
  const summary = summarize(rawResults);
  const report = {
    version: 1,
    generatedAt: new Date().toISOString(),
    engine: args.engine,
    scaleMode: args.scaleMode,
    includeDraft: args.draft,
    summary: summary,
    plans: evaluated,
    skipped: rawResults.filter(function (r) { return r.skipped; }),
    robust: null
  };

  printReportTable(report);

  fs.mkdirSync(OUT_DIR, { recursive: true });
  // В JSON убираем подробные полигоны, чтобы файл отчёта оставался компактным.
  const compact = Object.assign({}, report, {
    plans: report.plans.map(function (p) {
      const c = Object.assign({}, p);
      delete c.gtPolys;
      delete c.predPolys;
      return c;
    })
  });
  fs.writeFileSync(OUT_JSON, JSON.stringify(compact, null, 2) + '\n', 'utf8');
  writeHtmlReport(report);
  console.log('JSON: ' + OUT_JSON);
  console.log('HTML: ' + OUT_HTML);
}

if (require.main === module) {
  main().catch(function (err) {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
  });
}

module.exports = {
  readImage: readImage,
  recognize: recognize,
  evalRoomSet: evalRoomSet,
  compareCounts: compareCounts,
  evaluatePlan: evaluatePlan,
  summarize: summarize,
  parseArgs: parseArgs
};
