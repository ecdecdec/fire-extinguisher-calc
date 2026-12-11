/*
 * Замер чтения надписей на планах (js/vision-ocr.js) на синтетическом и реальном наборах.
 *
 * Запуск:
 *   node tools/bench-ocr.js --set synth|real|all [--rooms gt|found] [--langs rus|rus+kaz] [--limit N]
 *
 * По умолчанию:
 *   --set all
 *   --rooms: для синтетики gt (замер чистого чтения), для реальных found (нейросеть + findRooms)
 *   --langs rus
 *
 * Пишет bench/vision/out/ocr.json и печатает краткую таблицу.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');

const V = require('../js/vision.js');
const O = require('../js/vision-ocr.js');
const P = require('../js/presets.js');
const NN = require('../js/nn.js');
const PNG = require('./label/png.js');
const nodeEnv = require('../tests/ocr-node-env.js');

const ROOT = path.resolve(__dirname, '..');
const BENCH_DIR = path.join(ROOT, 'bench', 'vision');
const IMG_DIR = path.join(BENCH_DIR, 'img');
const SYNTH_DIR = path.join(BENCH_DIR, 'ocr-synth');
const REAL_GT_DIR = path.join(BENCH_DIR, 'text-gt');
const OUT_DIR = path.join(BENCH_DIR, 'out');
const OUT_JSON = path.join(OUT_DIR, 'ocr.json');
const DEFAULT_MODEL = path.join(ROOT, 'models', 'plan-seg');

function round1(x) { return Math.round(x * 10) / 10; }
function round2(x) { return Math.round(x * 100) / 100; }
function round4(x) { return Math.round(x * 10000) / 10000; }

function readImage(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') {
    const dec = PNG.readPngBuffer(fs.readFileSync(filePath));
    return { w: dec.w, h: dec.h, rgba: dec.rgba };
  }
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
      const buf = execFileSync(candidates[i], ['-c', pyCode, filePath], {
        maxBuffer: 128 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore']
      });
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

function loadAiModel(prefix) {
  const base = prefix || DEFAULT_MODEL;
  const jsonPath = base + '.json';
  const binPath = base + '.bin';
  if (!fs.existsSync(jsonPath) || !fs.existsSync(binPath)) {
    throw new Error('Не найдены файлы модели: ' + jsonPath + ' и ' + binPath);
  }
  const spec = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const bin = fs.readFileSync(binPath);
  const ab = bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength);
  return NN.load(spec, ab);
}

// ---------- геометрия и сравнение строк ----------

function polyBox(poly) {
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (let i = 0; i < poly.length; i++) {
    const x = poly[i][0], y = poly[i][1];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}

function polyArea(poly) {
  let s = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    s += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  }
  return Math.abs(s) / 2;
}

function inPoly(poly, x, y) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function normName(s) {
  return String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[\s.]+/g, '');
}

function editDistance(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = new Int32Array(n + 1);
  let cur = new Int32Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const d1 = prev[j] + 1;
      const d2 = cur[j - 1] + 1;
      const d3 = prev[j - 1] + cost;
      cur[j] = d1 < d2 ? (d1 < d3 ? d1 : d3) : (d2 < d3 ? d2 : d3);
    }
    const tmp = prev; prev = cur; cur = tmp;
  }
  return prev[n];
}

function median(arr) {
  if (!arr.length) return null;
  const s = arr.slice().sort(function (a, b) { return a - b; });
  const n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

function findContainingRoom(rooms, cx, cy) {
  let best = null;
  let bestPx = Infinity;
  for (let i = 0; i < rooms.length; i++) {
    const r = rooms[i];
    if (!r.poly || r.poly.length < 3) continue;
    const bb = r.bbox || polyBox(r.poly);
    if (cx < bb[0] || cx > bb[2] || cy < bb[1] || cy > bb[3]) continue;
    if (inPoly(r.poly, cx, cy)) {
      const px = r.px > 0 ? r.px : polyArea(r.poly);
      if (px < bestPx) { bestPx = px; best = r; }
    }
  }
  return best;
}

// ---------- разбор аргументов ----------

function parseArgs(argv) {
  const args = {
    set: 'all',
    rooms: null,
    langs: 'rus',
    limit: 0,
    synthDir: SYNTH_DIR,
    realDir: REAL_GT_DIR,
    out: OUT_JSON,
    model: DEFAULT_MODEL
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--set' && argv[i + 1]) args.set = argv[++i];
    else if (a === '--rooms' && argv[i + 1]) args.rooms = argv[++i];
    else if (a === '--langs' && argv[i + 1]) args.langs = argv[++i];
    else if (a === '--limit' && argv[i + 1]) args.limit = Math.max(0, parseInt(argv[++i], 10) || 0);
    else if (a === '--synth-dir' && argv[i + 1]) args.synthDir = path.resolve(argv[++i]);
    else if (a === '--real-dir' && argv[i + 1]) args.realDir = path.resolve(argv[++i]);
    else if (a === '--out' && argv[i + 1]) args.out = path.resolve(argv[++i]);
    else if (a === '--model' && argv[i + 1]) args.model = path.resolve(argv[++i]);
  }
  return args;
}

// ---------- сбор списка планов ----------

function loadSynthPlans(dir, limit) {
  if (!fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir).filter(function (f) { return f.endsWith('.json'); }).sort();
  const list = [];
  for (let i = 0; i < files.length; i++) {
    const stem = files[i].slice(0, -5);
    const png = path.join(dir, stem + '.png');
    if (!fs.existsSync(png)) continue;
    const meta = JSON.parse(fs.readFileSync(path.join(dir, files[i]), 'utf8'));
    list.push({ id: meta.id || stem, imgPath: png, meta: meta, isSynth: true });
    if (limit > 0 && list.length >= limit) break;
  }
  return list;
}

function loadRealPlans(dir, limit) {
  if (!fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir).filter(function (f) { return f.endsWith('.json'); }).sort();
  const list = [];
  for (let i = 0; i < files.length; i++) {
    const stem = files[i].slice(0, -5);
    const meta = JSON.parse(fs.readFileSync(path.join(dir, files[i]), 'utf8'));
    const imgPath = path.join(IMG_DIR, meta.image);
    if (!fs.existsSync(imgPath)) continue;
    list.push({ id: stem, imgPath: imgPath, meta: meta, isSynth: false });
    if (limit > 0 && list.length >= limit) break;
  }
  return list;
}

// ---------- оценка одного набора ----------

function makeStats(setName, roomsMode) {
  return {
    set: setName,
    roomsMode: roomsMode,
    plans: 0,
    rooms: 0,
    ocrMsTotal: 0,
    findMsTotal: 0,
    namesTotal: 0,
    namesInFoundRoom: 0,
    namesExact: 0,
    namesDist1: 0,
    namesRotTotal: 0,
    namesRotExact: 0,
    namesRotDist1: 0,
    purposeRoomsTotal: 0,
    purposeCorrect: 0,
    wrongPurposes: [],
    corrGtTotal: 0,
    corrOcrTp: 0,
    corrShapeTp: 0,
    otherRoomsTotal: 0,
    corrOcrFp: 0,
    corrShapeFp: 0,
    areasTotal: 0,
    areasInFoundRoom: 0,
    areasExact: 0,
    areasWrong: 0,
    areasFalseOnEmpty: 0,
    nameMisses: [],
    areaMisses: [],
    scalePlansEligible: 0,
    scalePlansFound: 0,
    scalePlansWithin2: 0,
    scaleErrsPct: [],
    scaleFalseOnNoArea: 0,
    perPlan: []
  };
}

function summarizeStats(st) {
  const pct = function (a, b) { return b > 0 ? round4(a / b) : null; };
  return {
    set: st.set,
    roomsMode: st.roomsMode,
    plans: st.plans,
    rooms: st.rooms,
    time: {
      ocrMsTotal: Math.round(st.ocrMsTotal),
      msPerPlan: st.plans > 0 ? Math.round(st.ocrMsTotal / st.plans) : 0,
      msPerRoom: st.rooms > 0 ? round1(st.ocrMsTotal / st.rooms) : 0,
      findMsPerPlan: st.plans > 0 ? Math.round(st.findMsTotal / st.plans) : 0
    },
    names: {
      total: st.namesTotal,
      inFoundRoom: st.namesInFoundRoom,
      exact: st.namesExact,
      exactShare: pct(st.namesExact, st.namesTotal),
      dist1: st.namesDist1,
      dist1Share: pct(st.namesDist1, st.namesTotal),
      exactOrDist1Share: pct(st.namesExact + st.namesDist1, st.namesTotal),
      rotatedTotal: st.namesRotTotal,
      rotatedExact: st.namesRotExact,
      rotatedExactShare: pct(st.namesRotExact, st.namesRotTotal),
      rotatedDist1: st.namesRotDist1
    },
    purpose: {
      total: st.purposeRoomsTotal,
      correct: st.purposeCorrect,
      share: pct(st.purposeCorrect, st.purposeRoomsTotal),
      wrongCount: st.wrongPurposes.length,
      wrongCases: st.wrongPurposes
    },
    corridors: {
      gtTotal: st.corrGtTotal,
      ocrTp: st.corrOcrTp,
      ocrTpShare: pct(st.corrOcrTp, st.corrGtTotal),
      otherTotal: st.otherRoomsTotal,
      ocrFp: st.corrOcrFp,
      ocrFpShare: pct(st.corrOcrFp, st.otherRoomsTotal),
      shapeTp: st.corrShapeTp,
      shapeTpShare: pct(st.corrShapeTp, st.corrGtTotal),
      shapeFp: st.corrShapeFp,
      shapeFpShare: pct(st.corrShapeFp, st.otherRoomsTotal)
    },
    areas: {
      total: st.areasTotal,
      inFoundRoom: st.areasInFoundRoom,
      exact: st.areasExact,
      exactShare: pct(st.areasExact, st.areasTotal),
      wrong: st.areasWrong,
      wrongShare: pct(st.areasWrong, st.areasTotal),
      falseOnNonAreaRooms: st.areasFalseOnEmpty
    },
    scale: {
      eligiblePlans: st.scalePlansEligible,
      foundPlans: st.scalePlansFound,
      foundShare: pct(st.scalePlansFound, st.scalePlansEligible),
      within2Pct: st.scalePlansWithin2,
      medErrPct: st.scaleErrsPct.length ? round2(median(st.scaleErrsPct)) : null,
      maxErrPct: st.scaleErrsPct.length ? round2(Math.max.apply(null, st.scaleErrsPct)) : null,
      falseOnNoAreaPlans: st.scaleFalseOnNoArea
    },
    perPlan: st.perPlan,
    nameMisses: st.nameMisses,
    areaMisses: st.areaMisses
  };
}

async function runSet(setName, plans, roomsMode, aiModel, ocrOpts) {
  const st = makeStats(setName, roomsMode);
  for (let pi = 0; pi < plans.length; pi++) {
    const plan = plans[pi];
    const meta = plan.meta;
    const pic = readImage(plan.imgPath);
    const w = pic.w, h = pic.h, rgba = pic.rgba;

    let rooms = [];
    let findMs = 0;
    let foundScale = 0;

    if (roomsMode === 'gt' && plan.isSynth) {
      rooms = (meta.rooms || []).map(function (r) {
        return {
          id: r.id,
          poly: r.poly,
          bbox: polyBox(r.poly),
          px: polyArea(r.poly),
          gtArea: r.area,
          gtPurpose: r.purpose !== undefined ? r.purpose : null
        };
      });
      foundScale = meta.scale || 0;
    } else {
      const tf0 = performance.now();
      const rec = V.findRoomsAi(NN, aiModel, rgba, w, h, {});
      findMs = performance.now() - tf0;
      rooms = rec.rooms || [];
      foundScale = rec.scale || 0;
    }

    const to0 = performance.now();
    const labels = await O.readLabels(rgba, w, h, rooms, ocrOpts);
    const ocrMs = performance.now() - to0;

    st.plans += 1;
    st.rooms += rooms.length;
    st.ocrMsTotal += ocrMs;
    st.findMsTotal += findMs;

    const labByRoom = {};
    for (let i = 0; i < labels.length; i++) labByRoom[labels[i].roomId] = labels[i];

    // Готовим эталонные метки в координатах картинки (px).
    const gtRoomById = {};
    if (plan.isSynth) {
      (meta.rooms || []).forEach(function (r) { gtRoomById[r.id] = r; });
    }
    const gtLabels = (meta.labels || []).map(function (lb) {
      const b = lb.box;
      const pxBox = plan.isSynth
        ? [b[0], b[1], b[2], b[3]]
        : [b[0] * w / 1000, b[1] * h / 1000, b[2] * w / 1000, b[3] * h / 1000];
      const cx = (pxBox[0] + pxBox[2]) * 0.5;
      const cy = (pxBox[1] + pxBox[3]) * 0.5;
      let expectedPurpose = null;
      if (lb.kind === 'name') {
        if (plan.isSynth && lb.roomId !== undefined && gtRoomById[lb.roomId]) {
          expectedPurpose = gtRoomById[lb.roomId].purpose !== undefined ? gtRoomById[lb.roomId].purpose : null;
        } else {
          expectedPurpose = P.guessPurpose(lb.text);
        }
      }
      return {
        roomId: lb.roomId,
        text: lb.text,
        kind: lb.kind,
        angle: lb.angle || 0,
        box: pxBox,
        cx: cx,
        cy: cy,
        expectedPurpose: expectedPurpose
      };
    });

    // Привязываем каждую GT-метку к помещению (для gt по roomId, для found по центру бокса).
    const roomGtNames = {};
    const roomGtAreas = {};
    const roomById = {};
    for (let i = 0; i < rooms.length; i++) roomById[rooms[i].id] = rooms[i];

    let planNames = 0, planNamesExact = 0, planNamesDist1 = 0;
    let planAreas = 0, planAreasExact = 0, planAreasWrong = 0;

    for (let i = 0; i < gtLabels.length; i++) {
      const gl = gtLabels[i];
      let target = null;
      if (roomsMode === 'gt' && plan.isSynth && gl.roomId !== undefined) {
        target = roomById[gl.roomId] || null;
      } else {
        target = findContainingRoom(rooms, gl.cx, gl.cy);
      }

      if (gl.kind === 'name') {
        st.namesTotal += 1;
        planNames += 1;
        const isRot = gl.angle === 90 || gl.angle === 270;
        if (isRot) st.namesRotTotal += 1;
        if (target) {
          st.namesInFoundRoom += 1;
          if (!roomGtNames[target.id]) roomGtNames[target.id] = [];
          roomGtNames[target.id].push(gl);
          const pred = labByRoom[target.id];
          const ng = normName(gl.text);
          const np = pred ? normName(pred.name) : '';
          if (np && np === ng) {
            st.namesExact += 1;
            planNamesExact += 1;
            if (isRot) st.namesRotExact += 1;
          } else if (np && editDistance(ng, np) === 1) {
            st.namesDist1 += 1;
            planNamesDist1 += 1;
            if (isRot) st.namesRotDist1 += 1;
            st.nameMisses.push({
              plan: plan.id, roomId: target.id, gt: gl.text, angle: gl.angle,
              pred: pred ? pred.name : '', dist: 1,
              texts: pred ? pred.texts.map(function (t) { return t.text; }) : []
            });
          } else {
            st.nameMisses.push({
              plan: plan.id, roomId: target.id, gt: gl.text, angle: gl.angle,
              pred: pred ? pred.name : '', dist: np ? editDistance(ng, np) : -1,
              texts: pred ? pred.texts.map(function (t) { return t.text; }) : []
            });
          }
        }
      } else if (gl.kind === 'area') {
        st.areasTotal += 1;
        planAreas += 1;
        const parsedGt = O.parseArea(gl.text);
        const gtVal = parsedGt ? parsedGt.area : (plan.isSynth && gtRoomById[gl.roomId] ? gtRoomById[gl.roomId].area : null);
        if (target) {
          st.areasInFoundRoom += 1;
          if (!roomGtAreas[target.id]) roomGtAreas[target.id] = [];
          roomGtAreas[target.id].push(gtVal);
          const pred = labByRoom[target.id];
          if (pred && pred.area !== null && gtVal !== null) {
            if (Math.abs(pred.area - gtVal) <= 0.1001) {
              st.areasExact += 1;
              planAreasExact += 1;
            } else {
              st.areasWrong += 1;
              planAreasWrong += 1;
              st.areaMisses.push({
                plan: plan.id, roomId: target.id, gtText: gl.text, gt: gtVal, pred: pred.area,
                texts: pred.texts.map(function (t) { return t.text; })
              });
            }
          } else {
            st.areaMisses.push({
              plan: plan.id, roomId: target.id, gtText: gl.text, gt: gtVal, pred: null,
              texts: pred ? pred.texts.map(function (t) { return t.text; }) : []
            });
          }
        }
      }
    }

    // Помещения: назначение, ошибочные назначения, коридоры (OCR против looksLikeCorridor), ложные площади.
    const sc = O.scaleFromLabels(rooms, labels);
    const shapeScale = (plan.isSynth && meta.scale > 0) ? meta.scale : (foundScale || (sc ? sc.scale : 0));

    for (let i = 0; i < rooms.length; i++) {
      const r = rooms[i];
      const pred = labByRoom[r.id] || { name: '', purpose: null, area: null, texts: [] };
      const gNames = roomGtNames[r.id] || [];
      const gAreas = roomGtAreas[r.id] || [];

      // Определяем эталонное назначение помещения.
      // В синтетике при слиянии нескольких комнат в одну найденную берём множество назначений, чтобы не штрафовать за совпадение с одной из слитых.
      const gtPurposes = [];
      for (let k = 0; k < gNames.length; k++) {
        if (gNames[k].expectedPurpose && gtPurposes.indexOf(gNames[k].expectedPurpose) < 0) {
          gtPurposes.push(gNames[k].expectedPurpose);
        }
      }
      const primaryGtPurpose = gtPurposes.length === 1 ? gtPurposes[0] : (gtPurposes.length > 1 ? gtPurposes[0] : null);
      const gtNameJoined = gNames.map(function (x) { return x.text; }).join(' | ');

      if (gtPurposes.length > 0) {
        st.purposeRoomsTotal += 1;
        if (pred.purpose && gtPurposes.indexOf(pred.purpose) >= 0) {
          st.purposeCorrect += 1;
        }
      }

      if (pred.purpose !== null && gtPurposes.indexOf(pred.purpose) < 0) {
        st.wrongPurposes.push({
          plan: plan.id,
          roomId: r.id,
          gtName: gtNameJoined,
          gtPurpose: primaryGtPurpose,
          predName: pred.name,
          predPurpose: pred.purpose,
          texts: pred.texts.map(function (t) { return t.text; })
        });
      }

      // Коридоры: OCR против looksLikeCorridor.
      const isGtCorr = gtPurposes.indexOf('corridor') >= 0;
      const ocrCorr = pred.purpose === 'corridor';
      const shapeCorr = V.looksLikeCorridor(r, shapeScale);
      if (isGtCorr) {
        st.corrGtTotal += 1;
        if (ocrCorr) st.corrOcrTp += 1;
        if (shapeCorr) st.corrShapeTp += 1;
      } else {
        st.otherRoomsTotal += 1;
        if (ocrCorr) st.corrOcrFp += 1;
        if (shapeCorr) st.corrShapeFp += 1;
      }

      // Ложная площадь в помещении без площади на плане.
      if (!gAreas.length && pred.area !== null) {
        st.areasFalseOnEmpty += 1;
      }
    }

    // Масштаб по прочитанным площадям.
    const hasAreas = planAreas >= 3;
    let scaleErrPct = null;
    if (plan.isSynth && meta.scale > 0) {
      if (hasAreas) {
        st.scalePlansEligible += 1;
        if (sc) {
          st.scalePlansFound += 1;
          scaleErrPct = round2(Math.abs(sc.scale / meta.scale - 1) * 100);
          st.scaleErrsPct.push(scaleErrPct);
          if (scaleErrPct <= 2.0) st.scalePlansWithin2 += 1;
        }
      } else if (sc) {
        st.scaleFalseOnNoArea += 1;
      }
    } else if (!hasAreas && sc) {
      st.scaleFalseOnNoArea += 1;
    }

    st.perPlan.push({
      id: plan.id,
      style: meta.style || 'real',
      rooms: rooms.length,
      ocrMs: Math.round(ocrMs),
      findMs: Math.round(findMs),
      names: planNames,
      namesExact: planNamesExact,
      namesDist1: planNamesDist1,
      areas: planAreas,
      areasExact: planAreasExact,
      areasWrong: planAreasWrong,
      scaleFound: sc ? round2(sc.scale) : null,
      scaleTrue: meta.scale || null,
      scaleErrPct: scaleErrPct
    });
  }
  return summarizeStats(st);
}

// ---------- печать таблицы ----------

function padR(s, n) { const t = String(s); return t.length >= n ? t : t + ' '.repeat(n - t.length); }
function padL(s, n) { const t = String(s); return t.length >= n ? t : ' '.repeat(n - t.length) + t; }
function fmtPct(v) { return v === null || v === undefined ? '-' : (v * 100).toFixed(1) + '%'; }

function printSummary(results, langs) {
  console.log('\n=== ЗАМЕР OCR (языки: ' + langs + ') ===');
  const head =
    padR('набор', 14) +
    padL('план', 5) +
    padL('комн', 5) +
    padL('имена', 8) +
    padL('d=1', 6) +
    padL('повор', 8) +
    padL('назн', 8) +
    padL('ошНазн', 7) +
    padL('корTP', 7) +
    padL('корFP', 7) +
    padL('формTP', 7) +
    padL('формFP', 7) +
    padL('площ', 8) +
    padL('ошПл', 6) +
    padL('масшт', 8) +
    padL('мс/пл', 7) +
    padL('мс/км', 6);
  console.log(head);
  console.log('-'.repeat(head.length));

  results.forEach(function (r) {
    const label = r.set + '(' + r.roomsMode + ')';
    console.log(
      padR(label, 14) +
      padL(r.plans, 5) +
      padL(r.rooms, 5) +
      padL(fmtPct(r.names.exactShare), 8) +
      padL(r.names.dist1, 6) +
      padL(fmtPct(r.names.rotatedExactShare), 8) +
      padL(fmtPct(r.purpose.share), 8) +
      padL(r.purpose.wrongCount, 7) +
      padL(fmtPct(r.corridors.ocrTpShare), 7) +
      padL(r.corridors.ocrFp, 7) +
      padL(fmtPct(r.corridors.shapeTpShare), 7) +
      padL(r.corridors.shapeFp, 7) +
      padL(fmtPct(r.areas.exactShare), 8) +
      padL(r.areas.wrong, 6) +
      padL(fmtPct(r.scale.foundShare), 8) +
      padL(r.time.msPerPlan, 7) +
      padL(r.time.msPerRoom, 6)
    );
  });

  results.forEach(function (r) {
    console.log('\n[' + r.set + ' / ' + r.roomsMode + ']');
    console.log('  Имена: ' + r.names.exact + '/' + r.names.total + ' (' + fmtPct(r.names.exactShare) + '), dist=1: ' + r.names.dist1 +
      ', повёрнутые: ' + r.names.rotatedExact + '/' + r.names.rotatedTotal + ' (' + fmtPct(r.names.rotatedExactShare) + ', dist=1: ' + r.names.rotatedDist1 + ')' +
      (r.roomsMode === 'found' ? ', попали в найденные: ' + r.names.inFoundRoom + '/' + r.names.total : ''));
    console.log('  Назначения: ' + r.purpose.correct + '/' + r.purpose.total + ' (' + fmtPct(r.purpose.share) + '), ошибочных: ' + r.purpose.wrongCount);
    console.log('  Коридоры (OCR): TP ' + r.corridors.ocrTp + '/' + r.corridors.gtTotal + ' (' + fmtPct(r.corridors.ocrTpShare) + '), FP ' + r.corridors.ocrFp + '/' + r.corridors.otherTotal + ' (' + fmtPct(r.corridors.ocrFpShare) + ')');
    console.log('  Коридоры (форма): TP ' + r.corridors.shapeTp + '/' + r.corridors.gtTotal + ' (' + fmtPct(r.corridors.shapeTpShare) + '), FP ' + r.corridors.shapeFp + '/' + r.corridors.otherTotal + ' (' + fmtPct(r.corridors.shapeFpShare) + ')');
    console.log('  Площади: верно ' + r.areas.exact + '/' + r.areas.total + ' (' + fmtPct(r.areas.exactShare) + '), неверно ' + r.areas.wrong + '/' + r.areas.total + ' (' + fmtPct(r.areas.wrongShare) + '), ложные без площади: ' + r.areas.falseOnNonAreaRooms);
    if (r.scale.eligiblePlans > 0) {
      console.log('  Масштаб: найден на ' + r.scale.foundPlans + '/' + r.scale.eligiblePlans + ' (' + fmtPct(r.scale.foundShare) + '), в пределах 2%: ' + r.scale.within2Pct + ', мед. ошибка: ' + (r.scale.medErrPct !== null ? r.scale.medErrPct + '%' : '-') + ', макс: ' + (r.scale.maxErrPct !== null ? r.scale.maxErrPct + '%' : '-'));
    }
    console.log('  Время OCR: ' + r.time.msPerPlan + ' мс/план, ' + r.time.msPerRoom + ' мс/комн (всего ' + r.time.ocrMsTotal + ' мс)' +
      (r.roomsMode === 'found' ? ', поиск комнат: ' + r.time.findMsPerPlan + ' мс/план' : ''));
    if (r.purpose.wrongCases.length) {
      console.log('  Ошибочные назначения (' + r.purpose.wrongCases.length + '):');
      r.purpose.wrongCases.forEach(function (wc) {
        console.log('    ' + wc.plan + ' #' + wc.roomId + ': GT="' + wc.gtName + '" (' + (wc.gtPurpose || 'null') + ') -> OCR="' + wc.predName + '" (' + wc.predPurpose + ')');
      });
    }
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const wantSynth = args.set === 'synth' || args.set === 'all';
  const wantReal = args.set === 'real' || args.set === 'all';

  const synthRoomsMode = args.rooms === 'found' ? 'found' : 'gt';
  const realRoomsMode = 'found';
  const needAi = (wantSynth && synthRoomsMode === 'found') || wantReal;
  const aiModel = needAi ? loadAiModel(args.model) : null;

  const env = await nodeEnv.setup();
  const ocrOpts = {
    Tesseract: env.Tesseract,
    guessPurpose: P.guessPurpose,
    langs: args.langs,
    timeoutMs: 120000,
    allowOrigins: [new URL(env.base).origin],
    paths: {
      workerPath: path.join(env.vendor, 'worker.min.js'),
      corePath: path.join(env.vendor, 'core', 'tesseract-core-simd-lstm.wasm.js'),
      langPath: env.base + 'lang'
    }
  };

  // Прогрев рабочего потока tesseract, чтобы время инициализации не искажало первый план.
  const tw0 = performance.now();
  const blank = new Uint8ClampedArray(60 * 40 * 4).fill(255);
  await O.readLabels(blank, 60, 40, [{ id: 1, poly: [[0, 0], [60, 0], [60, 40], [0, 40]] }], ocrOpts);
  const warmupMs = Math.round(performance.now() - tw0);

  const results = [];
  try {
    if (wantSynth) {
      const synthPlans = loadSynthPlans(args.synthDir, args.limit);
      if (!synthPlans.length) {
        throw new Error('Не найдены синтетические планы в ' + args.synthDir + '. Запустите tools/ocr/synth_text.py');
      }
      results.push(await runSet('synth', synthPlans, synthRoomsMode, aiModel, ocrOpts));
    }
    if (wantReal) {
      const realPlans = loadRealPlans(args.realDir, args.limit);
      if (!realPlans.length) {
        throw new Error('Не найдены реальные планы с разметкой в ' + args.realDir);
      }
      results.push(await runSet('real', realPlans, realRoomsMode, aiModel, ocrOpts));
    }
  } finally {
    await O.dispose();
    env.close();
  }

  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  const payload = {
    date: new Date().toISOString(),
    langs: args.langs,
    warmupMs: warmupMs,
    results: results
  };
  fs.writeFileSync(args.out, JSON.stringify(payload, null, 2), 'utf8');
  printSummary(results, args.langs);
  console.log('\nСохранено: ' + path.relative(ROOT, args.out) + ' (прогрев tesseract: ' + warmupMs + ' мс)');
}

main().catch(function (err) {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
