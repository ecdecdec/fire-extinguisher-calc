/*
 * Черновой эталон плана: предзаполнение через FireVision.findRooms, правки из файла
 * и запись bench/vision/gt/<id>.{png,json} тем же кодом, что в редакторе (label-map.js).
 *
 * Запуск: node tools/label/draft.js <id> [--fix правки.json] [--scale пикселей_на_метр] [--overlay]
 * Правки: { "ops": [{ "op": "outside|wall|opening|room", "poly": [[x, y], ...] }],
 *           "keep": [poly]   // всё вне многоугольников становится классом 0
 *           "dropAt": [[x, y], ...]   // связная область класса 3 в точке становится стеной (штриховка, колонна)
 *           "scale": 24.2, "scaleSegment": [[x1, y1], [x2, y2], метров], "scaleBasis": "estimate", "names": { "<номер помещения>": ["имя", "purpose"] } }
 * С --overlay пишется bench/vision/out/draft-<id>.png: картинка с картой меток поверх.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const V = require('../../js/vision.js');
const PNG = require('./png.js');
const LM = require('./label-map.js');

const ROOT = path.resolve(__dirname, '..', '..');
const IMG_DIR = path.join(ROOT, 'bench', 'vision', 'img');
const GT_DIR = path.join(ROOT, 'bench', 'vision', 'gt');
const OUT_DIR = path.join(ROOT, 'bench', 'vision', 'out');
const CLS = LM.CLS;

function todayRu() {
  const d = new Date();
  return String(d.getDate()).padStart(2, '0') + '.' + String(d.getMonth() + 1).padStart(2, '0') + '.' + d.getFullYear();
}

function floodToWall(labels, w, h, x, y) {
  const i0 = y * w + x;
  if (labels[i0] !== CLS.ROOM) return 0;
  const stack = [i0];
  labels[i0] = CLS.WALL;
  let n = 0;
  while (stack.length) {
    const i = stack.pop();
    n++;
    const px = i % w;
    if (px > 0 && labels[i - 1] === CLS.ROOM) { labels[i - 1] = CLS.WALL; stack.push(i - 1); }
    if (px < w - 1 && labels[i + 1] === CLS.ROOM) { labels[i + 1] = CLS.WALL; stack.push(i + 1); }
    if (i >= w && labels[i - w] === CLS.ROOM) { labels[i - w] = CLS.WALL; stack.push(i - w); }
    if (i + w < labels.length && labels[i + w] === CLS.ROOM) { labels[i + w] = CLS.WALL; stack.push(i + w); }
  }
  return n;
}

// связные области класса 3 меньше minPx пикселей становятся стеной (обрывки на границах правок)
function pruneSmall(labels, w, h, minPx) {
  const seen = new Uint8Array(labels.length);
  const stack = new Int32Array(labels.length);
  const comp = [];
  for (let s0 = 0; s0 < labels.length; s0++) {
    if (labels[s0] !== CLS.ROOM || seen[s0]) continue;
    let sp = 0, n = 0;
    comp.length = 0;
    stack[sp++] = s0; seen[s0] = 1;
    while (sp) {
      const i = stack[--sp];
      comp.push(i); n++;
      const x = i % w;
      if (x > 0 && labels[i - 1] === CLS.ROOM && !seen[i - 1]) { seen[i - 1] = 1; stack[sp++] = i - 1; }
      if (x < w - 1 && labels[i + 1] === CLS.ROOM && !seen[i + 1]) { seen[i + 1] = 1; stack[sp++] = i + 1; }
      if (i >= w && labels[i - w] === CLS.ROOM && !seen[i - w]) { seen[i - w] = 1; stack[sp++] = i - w; }
      if (i + w < labels.length && labels[i + w] === CLS.ROOM && !seen[i + w]) { seen[i + w] = 1; stack[sp++] = i + w; }
    }
    if (n < minPx) for (let k = 0; k < comp.length; k++) labels[comp[k]] = CLS.WALL;
  }
}

function overlay(rgba, labels, w, h, rooms) {
  const out = new Uint8Array(rgba.length);
  const col = { 0: [120, 120, 120], 1: [220, 40, 40], 2: [250, 200, 0], 3: [40, 160, 70] };
  for (let i = 0; i < labels.length; i++) {
    const c = col[labels[i]];
    const a = labels[i] === CLS.OUTSIDE ? 0.15 : 0.45;
    for (let k = 0; k < 3; k++) out[i * 4 + k] = Math.round(rgba[i * 4 + k] * (1 - a) + c[k] * a);
    out[i * 4 + 3] = 255;
  }
  // номера помещений крупными квадратами-маркерами: цифры рисуются в 5x7 шрифте
  const digits = ['111101101101111', '010110010010111', '111001111100111', '111001111001111', '101101111001001',
    '111100111001111', '111100111101111', '111001001001001', '111101111101111', '111101111001111'];
  rooms.forEach(function (r, idx) {
    const s = String(idx + 1);
    const sc = 3;
    const ox = Math.round(r.lx) - Math.round(s.length * 4 * sc / 2);
    const oy = Math.round(r.ly) - Math.round(5 * sc / 2);
    for (let d = 0; d < s.length; d++) {
      const g = digits[+s[d]];
      for (let gy = 0; gy < 5; gy++) for (let gx = 0; gx < 3; gx++) {
        if (g[gy * 3 + gx] !== '1') continue;
        for (let yy = 0; yy < sc; yy++) for (let xx = 0; xx < sc; xx++) {
          const px = ox + (d * 4 + gx) * sc + xx;
          const py = oy + gy * sc + yy;
          if (px < 0 || py < 0 || px >= w || py >= h) continue;
          const o = (py * w + px) * 4;
          out[o] = 0; out[o + 1] = 0; out[o + 2] = 255; out[o + 3] = 255;
        }
      }
    }
  });
  return out;
}

function main(argv) {
  const id = argv[0];
  if (!id) { console.error('Укажите id плана'); process.exit(1); }
  let fixFile = null;
  let scaleArg = 0;
  let wantOverlay = false;
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '--fix') fixFile = argv[++i];
    else if (argv[i] === '--scale') scaleArg = parseFloat(argv[++i]);
    else if (argv[i] === '--overlay') wantOverlay = true;
  }
  const fix = fixFile ? JSON.parse(fs.readFileSync(fixFile, 'utf8')) : {};
  const imgName = id + '.png';
  const dec = PNG.readPngBuffer(fs.readFileSync(path.join(IMG_DIR, imgName)));
  const w = dec.w, h = dec.h;
  const expectPath = path.join(ROOT, 'bench', 'vision', 'expect.json');
  const expect = fs.existsSync(expectPath) ? JSON.parse(fs.readFileSync(expectPath, 'utf8')) : {};
  const seg = fix.scaleSegment;
  const segScale = seg ? Math.hypot(seg[1][0] - seg[0][0], seg[1][1] - seg[0][1]) / seg[2] : 0;
  const scale = segScale > 0 ? Math.round(segScale * 100) / 100 : fix.scale > 0 ? fix.scale : (scaleArg > 0 ? scaleArg : (expect[id] && expect[id].scale > 0 ? expect[id].scale : 0));

  const out = V.findRooms(dec.rgba, w, h, scale > 0 ? { scale: scale } : {});
  const labels = LM.labelsFromVisionRooms(out.rooms, w, h, {});

  const ops = fix.ops || [];
  for (let i = 0; i < ops.length; i++) {
    const cls = { outside: CLS.OUTSIDE, wall: CLS.WALL, opening: CLS.OPENING, room: CLS.ROOM }[ops[i].op];
    if (cls === undefined) throw new Error('Неизвестная правка: ' + ops[i].op);
    LM.fillPoly(labels, w, h, ops[i].poly, cls);
  }
  if (fix.keep) {
    const keepMask = new Uint8Array(w * h);
    for (let i = 0; i < fix.keep.length; i++) LM.fillPoly(keepMask, w, h, fix.keep[i], 1);
    for (let i = 0; i < labels.length; i++) if (!keepMask[i]) labels[i] = CLS.OUTSIDE;
  }
  const drops = fix.dropAt || [];
  for (let i = 0; i < drops.length; i++) floodToWall(labels, w, h, drops[i][0], drops[i][1]);

  pruneSmall(labels, w, h, fix.minPx > 0 ? fix.minPx : 300);
  const res = LM.extractRooms(labels, w, h, { pxPerM: scale, minPx: 1 });
  const names = fix.names || {};
  const rooms = res.rooms.map(function (r, idx) {
    const nm = names[String(idx + 1)] || ['', ''];
    return { poly: r.poly, areaM2: r.areaM2, name: nm[0], purpose: nm[1] };
  });
  const now = todayRu();
  const json = {
    image: imgName,
    w: w,
    h: h,
    pxPerM: scale > 0 ? scale : null,
    scaleBasis: segScale > 0 ? 'segment' : (fix.scaleBasis || 'estimate'),
    scaleSegment: segScale > 0 ? seg : null,
    floorAreaM2: null,
    rooms: rooms,
    status: 'draft',
    labeledBy: 'tool',
    labeledDate: now,
    checkedBy: null,
    checkedDate: null,
    comment: '',
    date: now
  };
  fs.mkdirSync(GT_DIR, { recursive: true });
  fs.writeFileSync(path.join(GT_DIR, id + '.png'), Buffer.from(PNG.writeGrayPng(labels, w, h)));
  fs.writeFileSync(path.join(GT_DIR, id + '.json'), JSON.stringify(json, null, 2) + '\n', 'utf8');
  console.log(id + ': ' + w + 'x' + h + ', масштаб ' + scale + ', помещений ' + rooms.length + ' (findRooms: ' + out.rooms.length + ')');
  if (wantOverlay) {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const ov = overlay(dec.rgba, labels, w, h, res.rooms);
    fs.writeFileSync(path.join(OUT_DIR, 'draft-' + id + '.png'), Buffer.from(PNG.writeRgbaPng(ov, w, h)));
  }
}

main(process.argv.slice(2));
