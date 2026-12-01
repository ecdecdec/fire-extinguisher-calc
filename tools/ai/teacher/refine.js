/*
 * Учитель: подсказки большой модели (рамки, точки в помещениях) плюс пиксели картинки дают
 * точную карту классов по docs/ai.md (0 вне плана, 1 стена, 2 проём, 3 помещение, 255 не уверены).
 *
 *   node tools/ai/teacher/refine.js <id> [--hints папка] [--out папка]
 *
 * Идея: стены ищутся по пикселям (тёмные линии, локальный контраст, мелкий текст убирается),
 * помещения растут из точек-подсказок по карте расстояний до стен (водораздел с маркерами),
 * внешняя область тоже маркер. Где две области встречаются в узком месте, там проём.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const io = require('./img-io.js');

const ROOT = path.join(__dirname, '..', '..', '..');
const IMG_DIR = path.join(ROOT, 'bench', 'vision', 'img');
const MAX_SIDE = 1400;
// Отношение высоты седловины к пику области: выше значит одно пространство (коридор с двумя точками).
const MERGE_RATIO = 0.88;
// Две области одного вида (коридор, зал): сливаем и при заметном сужении.
const MERGE_RATIO_BIG = 0.4;

// ---------- Вспомогательное ----------

// Расстояние до ближайшего нулевого пикселя (Felzenszwalb), free = 1 свободно, 0 препятствие.
function edtFree(free, w, h) {
  const INF = 1e12;
  const g = new Float64Array(w * h);
  for (let i = 0; i < g.length; i++) g[i] = free[i] ? INF : 0;
  const n = Math.max(w, h);
  const f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  function pass(len, get, put) {
    for (let i = 0; i < len; i++) f[i] = get(i);
    let k = 0;
    v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < len; q++) {
      let s;
      for (;;) {
        const p = v[k];
        s = ((f[q] + q * q) - (f[p] + p * p)) / (2 * q - 2 * p);
        if (s <= z[k] && k > 0) k--; else break;
      }
      k++; v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < len; q++) {
      while (z[k + 1] < q) k++;
      const p = v[k];
      d[q] = (q - p) * (q - p) + f[p];
    }
    for (let i = 0; i < len; i++) put(i, d[i]);
  }
  for (let x = 0; x < w; x++) pass(h, function (y) { return g[y * w + x]; }, function (y, val) { g[y * w + x] = val; });
  for (let y = 0; y < h; y++) pass(w, function (x) { return g[y * w + x]; }, function (x, val) { g[y * w + x] = val; });
  const out = new Float32Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = g[i] >= INF / 2 ? 1e4 : Math.sqrt(g[i]);
  return out;
}

function boxToPx(b, w, h) {
  const y0 = Math.max(0, Math.floor(b[0] / 1000 * h)), x0 = Math.max(0, Math.floor(b[1] / 1000 * w));
  const y1 = Math.min(h, Math.ceil(b[2] / 1000 * h)), x1 = Math.min(w, Math.ceil(b[3] / 1000 * w));
  return { x0: x0, y0: y0, x1: x1, y1: y1 };
}

function fillBox(mask, w, bx, val) {
  for (let y = bx.y0; y < bx.y1; y++) for (let x = bx.x0; x < bx.x1; x++) mask[y * w + x] = val;
}

function otsu(hist, total) {
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sb = 0, wb = 0, best = 0, thr = 128;
  for (let i = 0; i < 256; i++) {
    wb += hist[i];
    if (!wb) continue;
    const wf = total - wb;
    if (!wf) break;
    sb += i * hist[i];
    const mb = sb / wb, mf = (sum - sb) / wf;
    const bv = wb * wf * (mb - mf) * (mb - mf);
    if (bv > best) { best = bv; thr = i; }
  }
  return thr;
}

// Среднее в окне радиуса r (интегральное изображение).
function boxMean(gray, w, h, r) {
  const W = w + 1;
  const ii = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += gray[y * w + x];
      ii[(y + 1) * W + x + 1] = ii[y * W + x + 1] + row;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const s = ii[y1 * W + x1] - ii[y0 * W + x1] - ii[y1 * W + x0] + ii[y0 * W + x0];
      out[y * w + x] = s / ((x1 - x0) * (y1 - y0));
    }
  }
  return out;
}

// Замыкание 3x3 (закрывает разрывы в 1 px от скана).
function close3(m, w, h) {
  const t = new Uint8Array(m.length), o = new Uint8Array(m.length);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    t[i] = (m[i] || m[i - 1] || m[i + 1] || m[i - w] || m[i + w] || m[i - w - 1] || m[i - w + 1] || m[i + w - 1] || m[i + w + 1]) ? 1 : 0;
  }
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    o[i] = (t[i] && t[i - 1] && t[i + 1] && t[i - w] && t[i + w] && t[i - w - 1] && t[i - w + 1] && t[i + w - 1] && t[i + w + 1]) ? 1 : 0;
  }
  for (let i = 0; i < m.length; i++) if (m[i]) o[i] = 1;
  return o;
}

// Связные компоненты бинарной маски (8 связей): метки 1..n и рамки.
function components(mask, w, h) {
  const lab = new Int32Array(w * h), q = new Int32Array(w * h), comps = [];
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || lab[s]) continue;
    const id = comps.length + 1;
    let qh = 0, qt = 0, x0 = w, y0 = h, x1 = 0, y1 = 0;
    q[qt++] = s; lab[s] = id;
    while (qh < qt) {
      const p = q[qh++], px = p % w, py = (p - px) / w;
      if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = px + dx, ny = py + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const k = ny * w + nx;
        if (mask[k] && !lab[k]) { lab[k] = id; q[qt++] = k; }
      }
    }
    comps.push({ id: id, area: qt, x0: x0, y0: y0, x1: x1, y1: y1 });
  }
  return { lab: lab, comps: comps };
}

function dpSimplify(pts, eps) {
  if (pts.length < 4) return pts;
  function rec(a, b, keep) {
    let best = 0, bi = -1;
    const ax = pts[a][0], ay = pts[a][1], dx = pts[b][0] - ax, dy = pts[b][1] - ay, len = Math.hypot(dx, dy) || 1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / len;
      if (d > best) { best = d; bi = i; }
    }
    if (best > eps) { keep[bi] = 1; rec(a, bi, keep); rec(bi, b, keep); }
  }
  // Делим замкнутый контур на две половины по самой далёкой точке.
  let far = 1, fd = -1;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]);
    if (d > fd) { fd = d; far = i; }
  }
  const keep = new Uint8Array(pts.length);
  keep[0] = 1; keep[far] = 1;
  rec(0, far, keep);
  const tail = pts.slice(far).concat([pts[0]]);
  const tk = new Uint8Array(tail.length);
  (function () {
    const save = pts;
    pts = tail;
    rec(0, tail.length - 1, tk);
    pts = save;
  })();
  const out = [];
  for (let i = 0; i < far; i++) if (keep[i]) out.push(pts[i]);
  out.push(pts[far]);
  for (let i = 1; i < tail.length - 1; i++) if (tk[i]) out.push(tail[i]);
  return out;
}

// Внешний контур компоненты (обход границы по Муру).
function traceOuter(mem, w, h, id, start) {
  const dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  function inside(x, y) { return x >= 0 && y >= 0 && x < w && y < h && mem[y * w + x] === id; }
  const sx = start % w, sy = (start - sx) / w;
  const pts = [[sx, sy]];
  let cx = sx, cy = sy, back = 4, guard = 0;
  for (;;) {
    let moved = false;
    for (let k = 1; k <= 8; k++) {
      const d = (back + k) % 8;
      const nx = cx + dirs[d][0], ny = cy + dirs[d][1];
      if (inside(nx, ny)) {
        cx = nx; cy = ny; back = (d + 4) % 8; moved = true; break;
      }
    }
    if (!moved) break;
    if (cx === sx && cy === sy) break;
    pts.push([cx, cy]);
    if (++guard > 4000000) break;
  }
  return pts;
}

// ---------- Основная функция ----------

function refine(rgba, W0, H0, hints, opts) {
  opts = opts || {};
  hints = hints || {};
  const scale = Math.min(1, (opts.maxSide || MAX_SIDE) / Math.max(W0, H0));
  const w = Math.max(1, Math.round(W0 * scale)), h = Math.max(1, Math.round(H0 * scale));
  const px = scale < 1 ? io.resizeAreaRgba(rgba, W0, H0, w, h) : rgba;
  const n = w * h;
  const gray = new Uint8Array(n);
  for (let i = 0; i < n; i++) gray[i] = (px[i * 4] * 77 + px[i * 4 + 1] * 150 + px[i * 4 + 2] * 29) >> 8;

  // Здание и внешние области.
  const bmask = new Uint8Array(n);
  const blds = hints.building || [];
  let bb = { x0: w, y0: h, x1: 0, y1: 0 };
  if (blds.length) {
    blds.forEach(function (b) {
      const bx = boxToPx(b, w, h);
      fillBox(bmask, w, bx, 1);
      bb.x0 = Math.min(bb.x0, bx.x0); bb.y0 = Math.min(bb.y0, bx.y0); bb.x1 = Math.max(bb.x1, bx.x1); bb.y1 = Math.max(bb.y1, bx.y1);
    });
  } else {
    bb = hints.sheet ? boxToPx(hints.sheet, w, h) : { x0: 0, y0: 0, x1: w, y1: h };
    fillBox(bmask, w, bb, 1);
  }
  const bldMax = Math.max(8, Math.max(bb.x1 - bb.x0, bb.y1 - bb.y0));
  const om = new Uint8Array(n);
  const seedsIn = (hints.rooms || []).map(function (r, i) {
    return { idx: i, x: Math.round(r.seed[1] / 1000 * w), y: Math.round(r.seed[0] / 1000 * h), kind: r.kind || 'room', label: r.label || '' };
  });
  const OPENABLE = { text: 1, other: 1, dimension: 1 };
  (hints.outside || []).forEach(function (o) {
    const bx = boxToPx(o.box, w, h);
    // Небольшие надписи и знаки внутри здания не считаются внешней областью.
    if (OPENABLE[o.what]) {
      let inB = 0, tot = 0;
      for (let y = bx.y0; y < bx.y1; y += 2) for (let x = bx.x0; x < bx.x1; x += 2) { tot++; inB += bmask[y * w + x]; }
      if (tot && inB / tot > 0.5) return;
    }
    // Рамка, в которую попала точка помещения, ошибочна.
    for (let i = 0; i < seedsIn.length; i++) {
      const s = seedsIn[i];
      if (s.x >= bx.x0 && s.x < bx.x1 && s.y >= bx.y0 && s.y < bx.y1) return;
    }
    fillBox(om, w, bx, 1);
  });

  // Тёмный фон (синька, негатив): стены светлые.
  let hist = new Float64Array(256), cnt = 0, sum = 0;
  for (let i = 0; i < n; i++) if (bmask[i] && !om[i]) { hist[gray[i]]++; cnt++; sum += gray[i]; }
  if (!cnt) { for (let i = 0; i < n; i++) { hist[gray[i]]++; cnt++; sum += gray[i]; } }
  let inverted = false;
  if (sum / cnt < 95) {
    inverted = true;
    for (let i = 0; i < n; i++) gray[i] = 255 - gray[i];
    hist = new Float64Array(256);
    for (let i = 0; i < n; i++) if (bmask[i] && !om[i]) hist[gray[i]]++;
  }
  let T = otsu(hist, cnt);
  T = Math.max(70, Math.min(160, T));
  const R = Math.max(6, Math.round(bldMax * 0.03));
  const lm = boxMean(gray, w, h, R);

  // Чернила: очень тёмное или заметно темнее окрестности.
  const ink = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (!bmask[i] || om[i]) continue;
    const g = gray[i];
    if (g < T * 0.55 || (g < T && g < lm[i] - 20)) ink[i] = 1;
  }
  // Толстые цветные или серые заливки (тёмный пол, коридор на знаке) не стены: вычитаем целиком.
  const thr = Math.max(7, bldMax * 0.012);
  const ink2 = close3(close3(ink, w, h), w, h);
  const iedt = edtFree(ink2, w, h);
  const stack = [];
  for (let i = 0; i < n; i++) {
    if (!ink2[i] || iedt[i] < thr || iedt[i] > 1e3) continue;
    const mx = Math.max(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]), mn = Math.min(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]);
    const sat = mx ? (mx - mn) / mx : 0;
    if (gray[i] > 45 || sat > 0.3) stack.push(i);
  }
  const fake = new Uint8Array(n);
  stack.forEach(function (i) { fake[i] = 1; });
  while (stack.length) {
    const p = stack.pop(), x = p % w;
    const nbs = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p >= w ? p - w : -1, p + w < n ? p + w : -1];
    for (let k = 0; k < 4; k++) {
      const q = nbs[k];
      if (q < 0 || !ink2[q] || fake[q]) continue;
      if (iedt[q] < iedt[p]) { fake[q] = 1; stack.push(q); }
    }
  }
  // Колонны и толстые стены остаются: заливкой считается только крупное пятно.
  const fc = components(fake, w, h);
  const fakeBig = new Uint8Array(fc.comps.length + 1);
  fc.comps.forEach(function (c) { if (c.area >= bldMax * bldMax * 0.006) fakeBig[c.id] = 1; });
  for (let i = 0; i < n; i++) if (fake[i] && fakeBig[fc.lab[i]]) ink[i] = 0;
  // Мелкие пятна (текст, знаки, штрихи мебели) убираем, колонны и толстые пятна оставляем.
  const cc = components(ink, w, h);
  const Lmin = Math.max(10, bldMax * 0.05);
  const keepComp = new Uint8Array(cc.comps.length + 1);
  cc.comps.forEach(function (c) {
    const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1;
    const long = Math.max(bw, bh);
    const fill = c.area / (bw * bh);
    // Слово из слипшихся букв: узкая рамка, много пустого места.
    const textLike = Math.min(bw, bh) <= bldMax * 0.035 && fill < 0.6 && long < bldMax * 0.4;
    if (textLike) return;
    if (long >= Lmin && (c.area >= Lmin * 1.5 || fill > 0.5)) keepComp[c.id] = 1;
    else if (fill > 0.7 && Math.min(bw, bh) >= 5 && c.area >= 30) keepComp[c.id] = 1;
  });
  let wall = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (ink[i] && keepComp[cc.lab[i]]) wall[i] = 1;
  wall = close3(wall, w, h);
  for (let i = 0; i < n; i++) if (!bmask[i] || om[i]) wall[i] = 0;

  // Расстояние до стены по всему кадру.
  const freeM = new Uint8Array(n);
  for (let i = 0; i < n; i++) freeM[i] = wall[i] ? 0 : 1;
  const edt = edtFree(freeM, w, h);
  // Толщина стены: расстояние до свободного внутри стены, по хребтам.
  const wallFree = new Uint8Array(n);
  for (let i = 0; i < n; i++) wallFree[i] = wall[i] ? 1 : 0;
  const wedt = edtFree(wallFree, w, h);
  const ridge = [];
  for (let y = 1; y < h - 1; y += 2) for (let x = 1; x < w - 1; x += 2) {
    const i = y * w + x;
    if (!wall[i]) continue;
    const v = wedt[i];
    if (v >= wedt[i - 1] && v >= wedt[i + 1] && v >= wedt[i - w] && v >= wedt[i + w]) ridge.push(v);
  }
  ridge.sort(function (a, b) { return a - b; });
  const wallT = ridge.length ? Math.max(1, 2 * ridge[ridge.length >> 1]) : 2;
  const rO = Math.max(2, Math.ceil(wallT * 0.75));

  // Точки: привязка к свободному месту и подъём к вершине расстояния.
  const seeds = [];
  const dropped = [];
  const seedPix = new Map();
  const searchR = Math.max(6, Math.round(bldMax * 0.04));
  seedsIn.forEach(function (s) {
    let x = Math.min(w - 1, Math.max(0, s.x)), y = Math.min(h - 1, Math.max(0, s.y));
    const i0 = y * w + x;
    if (!bmask[i0] || om[i0]) { dropped.push({ idx: s.idx, why: 'вне здания' }); return; }
    let onWall = !!wall[i0];
    if (onWall) {
      let found = -1;
      for (let r = 1; r <= searchR && found < 0; r++) {
        for (let dy = -r; dy <= r && found < 0; dy++) for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const k = ny * w + nx;
          if (!wall[k] && bmask[k] && !om[k]) { found = k; break; }
        }
      }
      if (found < 0) { dropped.push({ idx: s.idx, why: 'на стене' }); return; }
      x = found % w; y = (found - x) / w;
    }
    for (let it = 0; it < 4000; it++) {
      let bx = x, by = y, bv = edt[y * w + x];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const k = ny * w + nx;
        if (!bmask[k] || om[k]) continue;
        if (edt[k] > bv) { bv = edt[k]; bx = nx; by = ny; }
      }
      if (bx === x && by === y) break;
      x = bx; y = by;
    }
    const k = y * w + x;
    const move = Math.hypot(x - s.x, y - s.y);
    if (seedPix.has(k)) { seeds[seedPix.get(k)].dups.push(s.idx); return; }
    seedPix.set(k, seeds.length);
    seeds.push({ idx: s.idx, x: x, y: y, kind: s.kind, label: s.label, onWall: onWall, move: move, dups: [] });
  });

  // Водораздел с маркерами: области помещений и внешняя.
  const N = seeds.length;
  const OUT = N + 1;
  const lab = new Int32Array(n);
  let maxE = 0;
  for (let i = 0; i < n; i++) if (!wall[i] && edt[i] < 1e3 && edt[i] > maxE) maxE = edt[i];
  const NB = Math.ceil(maxE * 4) + 3;
  const head = new Int32Array(NB).fill(-1), next = new Int32Array(n);
  function bucket(p) { const e = edt[p]; return Math.min(NB - 1, Math.round((e > 1e3 ? maxE : e) * 4)); }
  function push(p) { const b = bucket(p); next[p] = head[b]; head[b] = p; return b; }
  for (let i = 0; i < n; i++) {
    if (!bmask[i] || om[i]) {
      lab[i] = OUT;
      push(i);
    }
  }
  seeds.forEach(function (s, k) { const p = s.y * w + s.x; lab[p] = k + 1; push(p); });
  let b = NB - 1;
  while (b >= 0) {
    const p = head[b];
    if (p < 0) { b--; continue; }
    head[b] = next[p];
    const x = p % w, y = (p - x) / w, L = lab[p];
    const nbs = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1];
    for (let k = 0; k < 4; k++) {
      const q = nbs[k];
      if (q < 0 || lab[q] || wall[q]) continue;
      lab[q] = L;
      const nb = push(q);
      if (nb > b) b = nb;
    }
  }

  // Контакты областей и пики.
  const peak = new Float32Array(N + 2);
  for (let i = 0; i < n; i++) {
    const L = lab[i];
    if (L && L !== OUT && edt[i] > peak[L]) peak[L] = edt[i];
  }
  const pairs = new Map();
  function contact(p, q) {
    let a = lab[p], b = lab[q];
    if (!a || !b || a === b) return;
    let pp = p, qq = q;
    if (a > b) { const t = a; a = b; b = t; pp = q; qq = p; }
    const key = a * (N + 2) + b;
    let r = pairs.get(key);
    if (!r) { r = { a: a, b: b, cnt: 0, neck: 0, pix: [] }; pairs.set(key, r); }
    r.cnt++;
    r.pix.push(p, q);
    const m = Math.min(edt[p], edt[q]);
    if (m > r.neck) r.neck = m;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if (!lab[p]) continue;
    if (x + 1 < w) contact(p, p + 1);
    if (y + 1 < h) contact(p, p + w);
  }
  // Объединение и проёмы.
  const par = new Int32Array(N + 2);
  for (let i = 0; i < par.length; i++) par[i] = i;
  function find(a) { while (par[a] !== a) { par[a] = par[par[a]]; a = par[a]; } return a; }
  const big = function (k) { return k === 'corridor' || k === 'hall'; };
  const opens = [];
  const leakOut = new Uint8Array(N + 2);
  pairs.forEach(function (r) {
    if (r.cnt < 2) return;
    const isOut = r.b === OUT;
    const pk = isOut ? peak[r.a] : Math.min(peak[r.a], peak[r.b]);
    const ratio = pk > 0 ? r.neck / pk : 1;
    r.ratio = ratio;
    const ba = !isOut && big(seeds[r.a - 1].kind), bbg = !isOut && big(seeds[r.b - 1].kind);
    if (!isOut && ba === bbg && ratio >= (ba ? MERGE_RATIO_BIG : MERGE_RATIO)) {
      par[find(r.a)] = find(r.b);
      return;
    }
    if (isOut && ratio >= MERGE_RATIO) leakOut[r.a] = 1;
    opens.push(r);
  });

  // Метки классов.
  const out = new Uint8Array(n);
  const rid = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    if (wall[i]) { out[i] = (bmask[i] && !om[i]) ? 1 : 0; continue; }
    const L = lab[i];
    if (L === OUT || !bmask[i] || om[i]) out[i] = 0;
    else if (L) { out[i] = 3; rid[i] = find(L); }
    else out[i] = 255;
  }
  // Проёмы поперёк толщины стены.
  const openCount = new Int32Array(N + 2);
  opens.forEach(function (r) {
    if (r.b !== OUT && find(r.a) === find(r.b)) return;
    const lim = r.neck + 1.0;
    for (let t = 0; t < r.pix.length; t++) {
      const c = r.pix[t], cx = c % w, cy = (c - cx) / w;
      for (let dy = -rO; dy <= rO; dy++) for (let dx = -rO; dx <= rO; dx++) {
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const k = ny * w + nx;
        if (out[k] === 3 && lab[k] && edt[k] <= lim) { out[k] = 2; rid[k] = 0; }
      }
    }
    openCount[find(r.a)] += r.cnt;
    if (r.b !== OUT) openCount[find(r.b)] += r.cnt;
  });
  // Свободные области без точки: помещение, если крупная.
  const unseeded = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (out[i] === 255) unseeded[i] = 1;
  const uc = components(unseeded, w, h);
  const seededAreas = [];
  const areaByRoot = new Map();
  for (let i = 0; i < n; i++) if (rid[i]) areaByRoot.set(rid[i], (areaByRoot.get(rid[i]) || 0) + 1);
  areaByRoot.forEach(function (a) { seededAreas.push(a); });
  seededAreas.sort(function (a, b) { return a - b; });
  const minSeeded = seededAreas.length ? seededAreas[0] : bldMax * bldMax * 0.002;
  const freeLabels = new Int32Array(N + 2 + uc.comps.length + 1);
  const extraRooms = [];
  uc.comps.forEach(function (c) {
    if (c.area >= Math.max(minSeeded, bldMax * bldMax * 0.004)) extraRooms.push(c);
  });
  const extraId = new Int32Array(uc.comps.length + 1);
  extraRooms.forEach(function (c, k) { extraId[c.id] = N + 10 + k; });
  for (let i = 0; i < n; i++) {
    if (out[i] === 255 && extraId[uc.lab[i]]) { out[i] = 3; rid[i] = extraId[uc.lab[i]]; }
  }
  void freeLabels;

  // Помещения: компоненты класса 3 с одним номером области.
  const rooms = [];
  const seen = new Uint8Array(n);
  const q = new Int32Array(n);
  const minArea = Math.max(20, bldMax * bldMax * 0.0003);
  const wallNear = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (wall[i]) wallNear[i] = 1;
  for (let s = 0; s < n; s++) {
    if (out[s] !== 3 || seen[s]) continue;
    const id = rid[s];
    let qh = 0, qt = 0, sumx = 0, sumy = 0, wb = 0;
    q[qt++] = s; seen[s] = 1;
    let top = s;
    while (qh < qt) {
      const p = q[qh++], x = p % w, y = (p - x) / w;
      sumx += x; sumy += y;
      if (edt[p] > edt[top]) top = p;
      const nbs = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1];
      for (let k = 0; k < 4; k++) {
        const nq = nbs[k];
        if (nq < 0) continue;
        if (wallNear[nq]) { wb++; continue; }
        if (out[nq] === 3 && rid[nq] === id && !seen[nq]) { seen[nq] = 1; q[qt++] = nq; }
      }
    }
    if (qt < minArea) {
      for (let k = 0; k < qt; k++) { const p = q[k]; out[p] = 255; rid[p] = 0; }
      continue;
    }
    const members = [];
    for (let k = 0; k < qt; k++) members.push(q[k]);
    rooms.push({ id: id, area: qt, wallEdge: wb, top: top, members: members });
  }
  // Многоугольники, засевающие точки, достоверность.
  const roomOut = [];
  const mark = new Int32Array(n);
  rooms.forEach(function (rm, ri) {
    const tag = ri + 1;
    rm.members.forEach(function (p) { mark[p] = tag; });
    let start = rm.members[0];
    for (let k = 1; k < rm.members.length; k++) if (rm.members[k] < start) start = rm.members[k];
    const poly = dpSimplify(traceOuter(mark, w, h, tag, start), Math.max(1.2, bldMax * 0.0015));
    const mySeeds = seeds.filter(function (s) { return find(seeds.indexOf(s) + 1) === rm.id && mark[s.y * w + s.x] === tag; });
    const kinds = mySeeds.length ? mySeeds[0].kind : 'room';
    const label = mySeeds.map(function (s) { return s.label; }).filter(function (t) { return t; }).join(' / ');
    let conf = 1;
    const oc = rm.id <= N + 1 ? openCount[rm.id] : 0;
    const frac = oc / (oc + rm.wallEdge + 1);
    conf -= Math.min(0.6, frac * 1.5);
    if (!mySeeds.length) conf = Math.min(conf, 0.45);
    else {
      if (mySeeds.some(function (s) { return s.move > bldMax * 0.03; })) conf -= 0.15;
      if (mySeeds.some(function (s) { return s.onWall; })) conf -= 0.1;
    }
    if (rm.id <= N + 1 && leakOut[rm.id]) conf -= 0.3;
    if (rm.area < bldMax * bldMax * 0.0008) conf -= 0.1;
    conf = Math.max(0, Math.min(1, conf));
    const sd = mySeeds.length ? mySeeds[0] : { x: rm.top % w, y: (rm.top - rm.top % w) / w };
    roomOut.push({
      poly: poly.map(function (pt) { return [Math.round(pt[0] / scale), Math.round(pt[1] / scale)]; }),
      seed: [Math.round(sd.x / scale), Math.round(sd.y / scale)],
      kind: kinds, label: label, hintIdx: mySeeds.map(function (s) { return s.idx; }),
      areaPx: Math.round(rm.area / (scale * scale)), conf: Math.round(conf * 100) / 100,
      seeded: mySeeds.length > 0
    });
  });
  // Всё, что осталось 255 и мелкое внутри здания, считаем стеной, если рядом стена.
  let confPlan = 0, areaSum = 0;
  roomOut.forEach(function (r) { confPlan += r.conf * r.areaPx; areaSum += r.areaPx; });
  confPlan = areaSum ? confPlan / areaSum : 0;
  const hintCount = (hints.rooms || []).length;
  const foundSeeded = roomOut.filter(function (r) { return r.seeded; }).length;
  const cover = hintCount ? Math.min(foundSeeded, hintCount) / Math.max(foundSeeded, hintCount, 1) : 0;
  const planConf = Math.round(confPlan * (0.4 + 0.6 * cover) * 100) / 100;
  return {
    labels: out, w: w, h: h, scale: scale, rooms: roomOut, confidence: planConf,
    seeds: seeds.map(function (s) { return { x: s.x, y: s.y, idx: s.idx }; }), dropped: dropped,
    stats: {
      hintRooms: hintCount, found: roomOut.length, foundSeeded: foundSeeded, seedsKept: N, seedsDropped: dropped.length,
      inverted: inverted, threshold: T, wallThickness: Math.round(wallT * 10) / 10, openings: opens.length
    },
    pixels: px
  };
}

// ---------- Предпросмотр ----------

function hsvToRgb(hh, s, v) {
  const i = Math.floor(hh * 6), f = hh * 6 - i, p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
  const m = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i % 6];
  return [m[0] * 255, m[1] * 255, m[2] * 255];
}

// Картинка, маска классов: помещения разными цветами, вне плана затемнено, проёмы оранжевые.
function preview(res) {
  const w = res.w, h = res.h, n = w * h;
  const out = new Uint8ClampedArray(n * 4);
  const rid = new Int32Array(n);
  const colors = [];
  const roomAt = new Int32Array(n).fill(-1);
  // Номера помещений по связным областям класса 3 (по рамкам многоугольников не восстановить: красим по компонентам).
  let nextId = 0;
  const lab = res.labels, q = new Int32Array(n);
  for (let s = 0; s < n; s++) {
    if (lab[s] !== 3 || rid[s]) continue;
    const id = ++nextId;
    let qh = 0, qt = 0;
    q[qt++] = s; rid[s] = id;
    while (qh < qt) {
      const p = q[qh++], x = p % w;
      if (x > 0 && lab[p - 1] === 3 && !rid[p - 1]) { rid[p - 1] = id; q[qt++] = p - 1; }
      if (x < w - 1 && lab[p + 1] === 3 && !rid[p + 1]) { rid[p + 1] = id; q[qt++] = p + 1; }
      if (p >= w && lab[p - w] === 3 && !rid[p - w]) { rid[p - w] = id; q[qt++] = p - w; }
      if (p + w < n && lab[p + w] === 3 && !rid[p + w]) { rid[p + w] = id; q[qt++] = p + w; }
    }
    colors[id] = hsvToRgb(((id * 0.618034) % 1), 0.55, 1);
  }
  void roomAt;
  const px = res.pixels;
  for (let i = 0; i < n; i++) {
    let r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
    const c = lab[i];
    if (c === 0) { r = r * 0.35 + 40; g = g * 0.35 + 40; b = b * 0.35 + 40; }
    else if (c === 3) { const k = colors[rid[i]]; r = r * 0.45 + k[0] * 0.55; g = g * 0.45 + k[1] * 0.55; b = b * 0.45 + k[2] * 0.55; }
    else if (c === 2) { r = 255; g = 140; b = 0; }
    else if (c === 255) { r = r * 0.5 + 128; g = g * 0.5; b = b * 0.5 + 128; }
    out[i * 4] = r; out[i * 4 + 1] = g; out[i * 4 + 2] = b; out[i * 4 + 3] = 255;
  }
  function dot(x, y, col) {
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const o = (ny * w + nx) * 4;
      out[o] = col[0]; out[o + 1] = col[1]; out[o + 2] = col[2];
    }
  }
  res.seeds.forEach(function (s) { dot(s.x, s.y, [0, 0, 255]); });
  return out;
}

// ---------- Файлы ----------

function findHint(id, hintsDir) {
  const f = path.join(hintsDir, id + '.json');
  return fs.existsSync(f) ? f : null;
}

function refineFile(hintFile, outDir) {
  const rec = JSON.parse(fs.readFileSync(hintFile, 'utf8'));
  const id = path.basename(hintFile, '.json');
  const im = io.readImage(path.join(IMG_DIR, rec.image));
  const t0 = Date.now();
  const res = refine(im.rgba, im.w, im.h, rec.hints, {});
  const ms = Date.now() - t0;
  fs.mkdirSync(outDir, { recursive: true });
  const full = io.resizeNearestMask(res.labels, res.w, res.h, im.w, im.h);
  io.writeGrayPng(path.join(outDir, id + '.png'), full, im.w, im.h);
  const meta = {
    id: id, image: rec.image, w: im.w, h: im.h, status: 'draft', labeledBy: 'teacher', pxPerM: null,
    confidence: res.confidence, stats: res.stats, dropped: res.dropped, notes: (rec.hints && rec.hints.notes) || '',
    rooms: res.rooms
  };
  fs.writeFileSync(path.join(outDir, id + '.json'), JSON.stringify(meta));
  const pv = preview(res);
  io.writeJpeg(path.join(outDir, id + '.jpg'), pv, res.w, res.h, 82);
  return { id: id, meta: meta, ms: ms };
}

function main() {
  const a = process.argv.slice(2);
  let hintsDir = path.join(ROOT, 'bench', 'vision', 'teacher'), outDir = path.join(ROOT, 'bench', 'vision', 'out', 'teacher'), id = null;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--hints') hintsDir = a[++i];
    else if (a[i] === '--out') outDir = a[++i];
    else id = a[i];
  }
  if (!id) { console.log('refine.js <id> [--hints папка] [--out папка]'); return; }
  const f = findHint(id, hintsDir);
  if (!f) { console.log('нет подсказок: ' + id); process.exit(1); }
  const r = refineFile(f, outDir);
  console.log(id + ': помещений ' + r.meta.stats.hintRooms + ' -> ' + r.meta.stats.found + ', уверенность ' + r.meta.confidence + ', ' + r.ms + ' мс');
}

module.exports = { refine: refine, refineFile: refineFile, preview: preview, edtFree: edtFree };
if (require.main === module) main();
