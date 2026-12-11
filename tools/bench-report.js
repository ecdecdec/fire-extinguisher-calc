/*
 * Оценка распознавания реальных планов по итогу расчёта огнетушителей и расстановки «по нормам».
 *
 * Запуск:
 *   node tools/bench-report.js [--draft] [--scale gt|auto] [--engine rules|ai] [--model путь/без/расширения] [--only id1,id2]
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

function loadAiEngine(modelPrefix) {
  // modelPrefix: путь к модели без расширения (по умолчанию models/plan-seg)
  const prefix = modelPrefix || path.join(ROOT, 'models', 'plan-seg');
  const nnPath = path.join(ROOT, 'js', 'nn.js');
  const jsonPath = prefix + '.json';
  const binPath = prefix + '.bin';
  const missing = [];
  if (!fs.existsSync(nnPath)) missing.push('js/nn.js');
  if (!fs.existsSync(jsonPath)) missing.push(jsonPath);
  if (!fs.existsSync(binPath)) missing.push(binPath);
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
    // как в js/vision.worker.js: зелёные пути эвакуации убираются перед сетью
    rgba = V.stripRouteInk(rgba, w, h);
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

// ---------- искажения для проверки устойчивости (--robust) ----------

function clampByte(v) { return v < 0 ? 0 : (v > 255 ? 255 : Math.round(v)); }

function tfRotate90(rgba, w, h) {
  const nw = h, nh = w;
  const out = new Uint8ClampedArray(nw * nh * 4);
  for (let y = 0; y < h; y++) {
    const dx = h - 1 - y;
    for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4;
      const d = (x * nw + dx) * 4;
      out[d] = rgba[s]; out[d + 1] = rgba[s + 1]; out[d + 2] = rgba[s + 2]; out[d + 3] = rgba[s + 3];
    }
  }
  return { rgba: out, w: nw, h: nh, scaleMult: 1 };
}

function tfScale(rgba, w, h, factor) {
  const nw = Math.max(8, Math.round(w * factor));
  const nh = Math.max(8, Math.round(h * factor));
  const out = new Uint8ClampedArray(nw * nh * 4);
  for (let y = 0; y < nh; y++) {
    const sy = ((y + 0.5) * h / nh) - 0.5;
    const y0 = Math.max(0, Math.min(h - 1, Math.floor(sy)));
    const y1 = Math.min(h - 1, y0 + 1);
    const fy = Math.max(0, Math.min(1, sy - y0));
    for (let x = 0; x < nw; x++) {
      const sx = ((x + 0.5) * w / nw) - 0.5;
      const x0 = Math.max(0, Math.min(w - 1, Math.floor(sx)));
      const x1 = Math.min(w - 1, x0 + 1);
      const fx = Math.max(0, Math.min(1, sx - x0));
      const i00 = (y0 * w + x0) * 4, i10 = (y0 * w + x1) * 4;
      const i01 = (y1 * w + x0) * 4, i11 = (y1 * w + x1) * 4;
      const d = (y * nw + x) * 4;
      for (let c = 0; c < 3; c++) {
        const top = rgba[i00 + c] + (rgba[i10 + c] - rgba[i00 + c]) * fx;
        const bot = rgba[i01 + c] + (rgba[i11 + c] - rgba[i01 + c]) * fx;
        out[d + c] = Math.round(top + (bot - top) * fy);
      }
      out[d + 3] = 255;
    }
  }
  return { rgba: out, w: nw, h: nh, scaleMult: nw / w };
}

// Решение СЛАУ 8x8 методом Гаусса для гомографии (dst -> src).
function solveHomography(dstPts, srcPts) {
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const x = dstPts[i][0], y = dstPts[i][1];
    const u = srcPts[i][0], v = srcPts[i][1];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const n = 8;
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    }
    const tmpA = A[col]; A[col] = A[piv]; A[piv] = tmpA;
    const tmpB = b[col]; b[col] = b[piv]; b[piv] = tmpB;
    const div = A[col][col] || 1e-12;
    for (let j = col; j < n; j++) A[col][j] /= div;
    b[col] /= div;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = A[r][col];
      for (let j = col; j < n; j++) A[r][j] -= f * A[col][j];
      b[r] -= f * b[col];
    }
  }
  return [b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], 1];
}

// Перспективный наклон около 10 градусов (как фото со стены снизу).
function tfPerspective10(rgba, w, h) {
  const insetX = w * 0.055;
  const insetY = h * 0.03;
  // Целевой четырёхугольник (выходные углы, в которые попадает исходный прямоугольник).
  const dstQuad = [
    [insetX, insetY],
    [w - 1 - insetX, insetY],
    [w - 1, h - 1],
    [0, h - 1]
  ];
  const srcQuad = [[0, 0], [w - 1, 0], [w - 1, h - 1], [0, h - 1]];
  const H = solveHomography(dstQuad, srcQuad);
  const out = new Uint8ClampedArray(w * h * 4);
  out.fill(255);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const denom = H[6] * x + H[7] * y + H[8];
      const sx = (H[0] * x + H[1] * y + H[2]) / denom;
      const sy = (H[3] * x + H[4] * y + H[5]) / denom;
      if (sx < 0 || sy < 0 || sx > w - 1 || sy > h - 1) continue;
      const x0 = Math.floor(sx), y0 = Math.floor(sy);
      const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
      const fx = sx - x0, fy = sy - y0;
      const i00 = (y0 * w + x0) * 4, i10 = (y0 * w + x1) * 4;
      const i01 = (y1 * w + x0) * 4, i11 = (y1 * w + x1) * 4;
      const d = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const top = rgba[i00 + c] + (rgba[i10 + c] - rgba[i00 + c]) * fx;
        const bot = rgba[i01 + c] + (rgba[i11 + c] - rgba[i01 + c]) * fx;
        out[d + c] = Math.round(top + (bot - top) * fy);
      }
      out[d + 3] = 255;
    }
  }
  return { rgba: out, w: w, h: h, scaleMult: 0.96 };
}

function tfBrightness(rgba, w, h, mult) {
  const out = new Uint8ClampedArray(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    out[i] = clampByte(rgba[i] * mult);
    out[i + 1] = clampByte(rgba[i + 1] * mult);
    out[i + 2] = clampByte(rgba[i + 2] * mult);
    out[i + 3] = 255;
  }
  return { rgba: out, w: w, h: h, scaleMult: 1 };
}

function tfWarmWhiteBalance(rgba, w, h) {
  const out = new Uint8ClampedArray(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    out[i] = clampByte(rgba[i] * 1.12);
    out[i + 1] = clampByte(rgba[i + 1] * 1.02);
    out[i + 2] = clampByte(rgba[i + 2] * 0.80);
    out[i + 3] = 255;
  }
  return { rgba: out, w: w, h: h, scaleMult: 1 };
}

function tfGaussianBlur(rgba, w, h, sigma) {
  const rad = Math.max(1, Math.ceil(sigma * 3));
  const ker = new Float32Array(rad * 2 + 1);
  let sum = 0;
  for (let i = -rad; i <= rad; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    ker[i + rad] = v;
    sum += v;
  }
  for (let i = 0; i < ker.length; i++) ker[i] /= sum;

  const tmp = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0;
      for (let k = -rad; k <= rad; k++) {
        const xx = x + k < 0 ? 0 : (x + k >= w ? w - 1 : x + k);
        const s = (row + xx) * 4;
        const wk = ker[k + rad];
        r += rgba[s] * wk;
        g += rgba[s + 1] * wk;
        b += rgba[s + 2] * wk;
      }
      const d = (row + x) * 3;
      tmp[d] = r; tmp[d + 1] = g; tmp[d + 2] = b;
    }
  }

  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0;
      for (let k = -rad; k <= rad; k++) {
        const yy = y + k < 0 ? 0 : (y + k >= h ? h - 1 : y + k);
        const s = (yy * w + x) * 3;
        const wk = ker[k + rad];
        r += tmp[s] * wk;
        g += tmp[s + 1] * wk;
        b += tmp[s + 2] * wk;
      }
      const d = (y * w + x) * 4;
      out[d] = clampByte(r);
      out[d + 1] = clampByte(g);
      out[d + 2] = clampByte(b);
      out[d + 3] = 255;
    }
  }
  return { rgba: out, w: w, h: h, scaleMult: 1 };
}

// Стандартные таблицы квантования JPEG (Annex K) для качества 50.
const JPEG_Q_LUMA = new Float32Array([
  16, 11, 10, 16, 24, 40, 51, 61,
  12, 12, 14, 19, 26, 58, 60, 55,
  14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77,
  24, 35, 55, 64, 81, 104, 113, 92,
  49, 64, 78, 87, 103, 121, 120, 101,
  72, 92, 95, 98, 112, 100, 103, 99
]);
const JPEG_Q_CHROMA = new Float32Array([
  17, 18, 24, 47, 99, 99, 99, 99,
  18, 21, 26, 66, 99, 99, 99, 99,
  24, 26, 56, 99, 99, 99, 99, 99,
  47, 66, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99
]);
const DCT_C = new Float32Array(64);
for (let u = 0; u < 8; u++) {
  const au = u === 0 ? Math.sqrt(1 / 8) : Math.sqrt(2 / 8);
  for (let x = 0; x < 8; x++) {
    DCT_C[u * 8 + x] = au * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
  }
}

function quantDctPlane(plane, pw, ph, qTable) {
  const blk = new Float32Array(64);
  const tmp = new Float32Array(64);
  const out = new Float32Array(pw * ph);
  for (let by = 0; by < ph; by += 8) {
    for (let bx = 0; bx < pw; bx += 8) {
      for (let y = 0; y < 8; y++) {
        const sy = Math.min(ph - 1, by + y) * pw;
        for (let x = 0; x < 8; x++) {
          blk[y * 8 + x] = plane[sy + Math.min(pw - 1, bx + x)] - 128;
        }
      }
      // 2D FDCT: tmp = C * blk, coeff = tmp * C^T
      for (let u = 0; u < 8; u++) {
        const u8 = u * 8;
        for (let x = 0; x < 8; x++) {
          let s = 0;
          for (let y = 0; y < 8; y++) s += DCT_C[u8 + y] * blk[y * 8 + x];
          tmp[u8 + x] = s;
        }
      }
      for (let u = 0; u < 8; u++) {
        const u8 = u * 8;
        for (let v = 0; v < 8; v++) {
          const v8 = v * 8;
          let s = 0;
          for (let x = 0; x < 8; x++) s += tmp[u8 + x] * DCT_C[v8 + x];
          const q = qTable[u8 + v];
          blk[u8 + v] = Math.round(s / q) * q;
        }
      }
      // 2D IDCT: tmp = C^T * blk, rec = tmp * C
      for (let y = 0; y < 8; y++) {
        for (let v = 0; v < 8; v++) {
          let s = 0;
          for (let u = 0; u < 8; u++) s += DCT_C[u * 8 + y] * blk[u * 8 + v];
          tmp[y * 8 + v] = s;
        }
      }
      for (let y = 0; y < 8; y++) {
        const dy = by + y;
        if (dy >= ph) continue;
        const y8 = y * 8;
        const row = dy * pw;
        for (let x = 0; x < 8; x++) {
          const dx = bx + x;
          if (dx >= pw) continue;
          let s = 0;
          for (let v = 0; v < 8; v++) s += tmp[y8 + v] * DCT_C[v * 8 + x];
          out[row + dx] = s + 128;
        }
      }
    }
  }
  return out;
}

// Имитация потерь JPEG с качеством 50 (YCbCr 4:2:0 + 8x8 DCT + таблицы Annex K).
function tfJpegQ50(rgba, w, h) {
  const n = w * h;
  const cw = Math.ceil(w / 2), ch = Math.ceil(h / 2);
  const Y = new Float32Array(n);
  const Cb = new Float32Array(cw * ch);
  const Cr = new Float32Array(cw * ch);
  const cnt = new Uint8Array(cw * ch);

  for (let y = 0; y < h; y++) {
    const cy = y >> 1;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const o = i * 4;
      const r = rgba[o], g = rgba[o + 1], b = rgba[o + 2];
      Y[i] = 0.299 * r + 0.587 * g + 0.114 * b;
      const ci = cy * cw + (x >> 1);
      Cb[ci] += -0.168736 * r - 0.331264 * g + 0.5 * b + 128;
      Cr[ci] += 0.5 * r - 0.418688 * g - 0.081312 * b + 128;
      cnt[ci] += 1;
    }
  }
  for (let i = 0; i < cw * ch; i++) {
    if (cnt[i] > 1) { Cb[i] /= cnt[i]; Cr[i] /= cnt[i]; }
  }

  const qY = quantDctPlane(Y, w, h, JPEG_Q_LUMA);
  const qCb = quantDctPlane(Cb, cw, ch, JPEG_Q_CHROMA);
  const qCr = quantDctPlane(Cr, cw, ch, JPEG_Q_CHROMA);

  const out = new Uint8ClampedArray(n * 4);
  for (let y = 0; y < h; y++) {
    const cy = y >> 1;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const ci = cy * cw + (x >> 1);
      const yv = qY[i];
      const cb = qCb[ci] - 128;
      const cr = qCr[ci] - 128;
      const o = i * 4;
      out[o] = clampByte(yv + 1.402 * cr);
      out[o + 1] = clampByte(yv - 0.344136 * cb - 0.714136 * cr);
      out[o + 2] = clampByte(yv + 1.772 * cb);
      out[o + 3] = 255;
    }
  }
  return { rgba: out, w: w, h: h, scaleMult: 1 };
}

const ROBUST_TRANSFORMS = [
  { id: 'rot90', label: 'Поворот 90°', fn: tfRotate90 },
  { id: 'scale07', label: 'Масштаб 0,7', fn: function (r, w, h) { return tfScale(r, w, h, 0.7); } },
  { id: 'perspective10', label: 'Перспектива 10°', fn: tfPerspective10 },
  { id: 'bright_m30', label: 'Яркость -30%', fn: function (r, w, h) { return tfBrightness(r, w, h, 0.7); } },
  { id: 'warm_wb', label: 'Тёплый ББ', fn: tfWarmWhiteBalance },
  { id: 'blur_1_5', label: 'Размытие 1,5 px', fn: function (r, w, h) { return tfGaussianBlur(r, w, h, 1.5); } },
  { id: 'jpeg_q50', label: 'JPEG качество 50', fn: tfJpegQ50 }
];

function runRobustPlan(id, imgPath, hint, aiCtx) {
  const pic = readImage(imgPath);
  const baseRec = recognize(pic.rgba, pic.w, pic.h, hint, aiCtx);
  const baseScale = baseRec.scale > 0 ? baseRec.scale : (hint && hint.scale > 0 ? hint.scale : 25);
  const baseAreas = V.roundAreas(baseRec.out.rooms, baseScale);
  const baseRooms = baseRec.out.rooms.map(function (r, idx) {
    return { id: r.id, px: r.px, areaM2: baseAreas[idx], bbox: r.bbox, lx: r.lx, ly: r.ly, poly: r.poly };
  });
  const baseCalc = evalRoomSet(baseRooms, baseScale, pic.w, pic.h);

  const transforms = {};
  let changedCount = 0;
  for (let i = 0; i < ROBUST_TRANSFORMS.length; i++) {
    const tf = ROBUST_TRANSFORMS[i];
    const tPic = tf.fn(pic.rgba, pic.w, pic.h);
    const tHint = {};
    if (hint && hint.scale > 0) tHint.scale = hint.scale * tPic.scaleMult;
    else if (hint && hint.areaM2 > 0) tHint.areaM2 = hint.areaM2;
    const tRec = recognize(tPic.rgba, tPic.w, tPic.h, tHint, aiCtx);
    const tScale = tRec.scale > 0 ? tRec.scale : (baseScale * tPic.scaleMult);
    const tAreas = V.roundAreas(tRec.out.rooms, tScale);
    const tRooms = tRec.out.rooms.map(function (r, idx) {
      return { id: r.id, px: r.px, areaM2: tAreas[idx], bbox: r.bbox, lx: r.lx, ly: r.ly, poly: r.poly };
    });
    const tCalc = evalRoomSet(tRooms, tScale, tPic.w, tPic.h);
    const comp = compareCounts(baseCalc.byType, tCalc.byType);
    const changed = !comp.exact;
    if (changed) changedCount += 1;
    transforms[tf.id] = {
      changed: changed,
      verdict: comp.verdict,
      baseTotal: baseCalc.requiredTotal,
      predTotal: tCalc.requiredTotal,
      diffTotal: comp.diffTotal,
      absError: comp.absError
    };
  }

  return {
    id: id,
    baseRequired: baseCalc.byType,
    baseTotal: baseCalc.requiredTotal,
    changed: changedCount,
    total: ROBUST_TRANSFORMS.length,
    transforms: transforms
  };
}

function runRobustSuite(planSpecs, aiCtx) {
  const perPlan = [];
  const byTransform = {};
  for (let i = 0; i < ROBUST_TRANSFORMS.length; i++) {
    const tf = ROBUST_TRANSFORMS[i];
    byTransform[tf.id] = { id: tf.id, label: tf.label, total: 0, changed: 0, undercount: 0, overcount: 0, changeRate: 0 };
  }
  let totalChecks = 0, totalChanged = 0, totalUnder = 0;

  for (let i = 0; i < planSpecs.length; i++) {
    const sp = planSpecs[i];
    if (!fs.existsSync(sp.imgPath)) continue;
    const r = runRobustPlan(sp.id, sp.imgPath, sp.hint, aiCtx);
    perPlan.push(r);
    for (let j = 0; j < ROBUST_TRANSFORMS.length; j++) {
      const id = ROBUST_TRANSFORMS[j].id;
      const tr = r.transforms[id];
      const agg = byTransform[id];
      agg.total += 1;
      totalChecks += 1;
      if (tr.changed) {
        agg.changed += 1;
        totalChanged += 1;
        if (tr.verdict === 'undercount') { agg.undercount += 1; totalUnder += 1; }
        else if (tr.verdict === 'overcount') agg.overcount += 1;
      }
    }
  }

  Object.keys(byTransform).forEach(function (k) {
    const a = byTransform[k];
    a.changeRate = a.total > 0 ? Math.round((a.changed / a.total) * 10000) / 10000 : 0;
  });

  return {
    plans: perPlan,
    summary: {
      plans: perPlan.length,
      totalChecks: totalChecks,
      totalChanged: totalChanged,
      totalUndercount: totalUnder,
      changeRate: totalChecks > 0 ? Math.round((totalChanged / totalChecks) * 10000) / 10000 : 0,
      byTransform: byTransform
    }
  };
}

function printRobustTable(robust) {
  const s = robust.summary;
  console.log('\n=== УСТОЙЧИВОСТЬ К ИСКАЖЕНИЯМ (' + s.plans + ' планов x ' + ROBUST_TRANSFORMS.length + ' искажений) ===');
  const head = padR('искажение', 22) + padL('измен.', 10) + padL('доля', 8) + padL('заниж.', 8) + padL('завыш.', 8);
  console.log(head);
  console.log('-'.repeat(head.length));
  for (let i = 0; i < ROBUST_TRANSFORMS.length; i++) {
    const t = s.byTransform[ROBUST_TRANSFORMS[i].id];
    console.log(
      padR(t.label, 22) +
      padL(t.changed + '/' + t.total, 10) +
      padL((t.changeRate * 100).toFixed(1) + '%', 8) +
      padL(t.undercount, 8) +
      padL(t.overcount, 8)
    );
  }
  console.log('-'.repeat(head.length));
  console.log('Всего изменилось: ' + s.totalChanged + ' / ' + s.totalChecks +
    ' (' + (s.changeRate * 100).toFixed(1) + '%), из них занижение: ' + s.totalUndercount);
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
    else if (a === '--model' && i + 1 < argv.length) args.modelPrefix = argv[++i];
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
      aiCtx = loadAiEngine(args.modelPrefix);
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

  if (args.robust) {
    const specs = [];
    const seen = new Set();
    if (args.all) {
      const expect = readJson(path.join(BENCH_DIR, 'expect.json'), {});
      Object.keys(expect).sort().forEach(function (id) {
        const e = expect[id];
        if (!e || e.plan === false) return;
        if (onlySet && onlySet.size > 0 && !onlySet.has(id)) return;
        const imgPath = path.join(IMG_DIR, id + '.png');
        if (!fs.existsSync(imgPath)) return;
        const gt = readJson(path.join(GT_DIR, id + '.json'), null);
        const hint = (gt && gt.pxPerM > 0)
          ? { scale: gt.pxPerM }
          : (e.scale > 0 ? { scale: e.scale } : (e.areaM2 > 0 ? { areaM2: e.areaM2 } : { scale: 25 }));
        specs.push({ id: id, imgPath: imgPath, hint: hint });
        seen.add(id);
      });
    }
    for (let i = 0; i < evaluated.length; i++) {
      const r = evaluated[i];
      if (seen.has(r.id)) continue;
      const imgPath = path.join(IMG_DIR, r.image);
      if (!fs.existsSync(imgPath)) continue;
      specs.push({ id: r.id, imgPath: imgPath, hint: { scale: r.gtScale } });
      seen.add(r.id);
    }
    report.robust = runRobustSuite(specs, aiCtx);
    printRobustTable(report.robust);
  }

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
  parseArgs: parseArgs,
  ROBUST_TRANSFORMS: ROBUST_TRANSFORMS,
  runRobustPlan: runRobustPlan,
  runRobustSuite: runRobustSuite
};
