/*
 * Работа с картой меток плана этажа (классы из docs/ai.md):
 *   0 outside, 1 wall, 2 opening, 3 room, 255 ignore.
 *
 * Чистые функции над типизированными массивами (UMD: браузер, Web Worker, Node).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FireLabelMap = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CLS = { OUTSIDE: 0, WALL: 1, OPENING: 2, ROOM: 3, IGNORE: 255 };

  function round1(x) { return Math.round(x * 10) / 10; }
  function round2(x) { return Math.round(x * 100) / 100; }
  function round4(x) { return Math.round(x * 10000) / 10000; }

  // ---------- упрощение замкнутого контура (Дуглас - Пекер) ----------

  function dist2Seg(p, a, b) {
    const vx = b[0] - a[0], vy = b[1] - a[1], wx = p[0] - a[0], wy = p[1] - a[1];
    const L2 = vx * vx + vy * vy;
    let t = L2 ? (wx * vx + wy * vy) / L2 : 0;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    const ex = wx - t * vx, ey = wy - t * vy;
    return ex * ex + ey * ey;
  }

  function dpOpen(pts, eps) {
    if (pts.length <= 2) return pts.slice();
    const keep = new Uint8Array(pts.length);
    const stack = [[0, pts.length - 1]];
    const e2 = eps * eps;
    keep[0] = keep[pts.length - 1] = 1;
    while (stack.length) {
      const seg = stack.pop();
      const a = seg[0], b = seg[1];
      let far = -1, fd = e2;
      for (let i = a + 1; i < b; i++) {
        const d = dist2Seg(pts[i], pts[a], pts[b]);
        if (d > fd) { fd = d; far = i; }
      }
      if (far >= 0) {
        keep[far] = 1;
        stack.push([a, far], [far, b]);
      }
    }
    const out = [];
    for (let i = 0; i < pts.length; i++) if (keep[i]) out.push(pts[i]);
    return out;
  }

  function simplifyClosed(pts, eps) {
    if (!(eps > 0) || pts.length < 4) return pts;
    let far = 0, fd = -1;
    for (let i = 1; i < pts.length; i++) {
      const dx = pts[i][0] - pts[0][0], dy = pts[i][1] - pts[0][1];
      const d = dx * dx + dy * dy;
      if (d > fd) { fd = d; far = i; }
    }
    const a = dpOpen(pts.slice(0, far + 1), eps);
    const b = dpOpen(pts.slice(far).concat([pts[0]]), eps);
    const res = a.slice(0, -1).concat(b.slice(0, -1));
    return res.length >= 3 ? res : pts;
  }

  // ---------- обход внешнего контура связной области по рёбрам сетки ----------

  const EDGE_DX = [1, 0, -1, 0];
  const EDGE_DY = [0, 1, 0, -1];
  // Смещения левого и правого пикселей впереди вершины для каждого направления (E, S, W, N).
  const AL_X = [0, 0, -1, -1], AL_Y = [-1, 0, 0, -1];
  const AR_X = [0, -1, -1, 0], AR_Y = [0, 0, -1, -1];

  function traceOuterPoly(comp, w, h, cid, startX, startY, eps) {
    let vx = startX, vy = startY, dir = 0;
    const pts = [];
    const limit = 4 * (w + h) * 8 + 16;

    function inC(px, py) {
      return px >= 0 && py >= 0 && px < w && py < h && comp[py * w + px] === cid;
    }

    for (let step = 0; step < limit; step++) {
      vx += EDGE_DX[dir];
      vy += EDGE_DY[dir];
      const leftIn = inC(vx + AL_X[dir], vy + AL_Y[dir]);
      const rightIn = inC(vx + AR_X[dir], vy + AR_Y[dir]);
      let nd;
      if (leftIn) nd = (dir + 3) & 3;
      else if (rightIn) nd = dir;
      else nd = (dir + 1) & 3;
      if (nd !== dir) pts.push([vx, vy]);
      dir = nd;
      if (vx === startX && vy === startY && dir === 0) break;
    }

    if (pts.length < 3) {
      return [[startX, startY], [startX + 1, startY], [startX + 1, startY + 1], [startX, startY + 1]];
    }
    return simplifyClosed(pts, eps);
  }

  // Глубочайшая внутренняя точка области (2-проходное расстояние до границы внутри bbox).
  function labelPoint(comp, w, h, cid, x0, y0, x1, y1) {
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const dist = new Int32Array(bw * bh);
    const INF = bw + bh + 2;
    for (let ry = 0; ry < bh; ry++) {
      const y = y0 + ry;
      for (let rx = 0; rx < bw; rx++) {
        const x = x0 + rx;
        if (comp[y * w + x] !== cid) continue;
        const left = rx > 0 ? dist[ry * bw + rx - 1] : 0;
        const top = ry > 0 ? dist[(ry - 1) * bw + rx] : 0;
        const border = (x === 0 || y === 0 || x === w - 1 || y === h - 1);
        const d = (left < top ? left : top) + 1;
        dist[ry * bw + rx] = border ? 1 : d;
      }
    }
    let bestD = -1, bestX = x0, bestY = y0;
    for (let ry = bh - 1; ry >= 0; ry--) {
      const y = y0 + ry;
      for (let rx = bw - 1; rx >= 0; rx--) {
        const idx = ry * bw + rx;
        let d = dist[idx];
        if (!d) continue;
        const right = rx + 1 < bw ? dist[idx + 1] : 0;
        const bot = ry + 1 < bh ? dist[idx + bw] : 0;
        const d2 = (right < bot ? right : bot) + 1;
        if (d2 < d) d = d2;
        dist[idx] = d;
        if (d > bestD && d < INF) {
          bestD = d;
          bestX = x0 + rx;
          bestY = y0 + ry;
        }
      }
    }
    return [bestX + 0.5, bestY + 0.5];
  }

  // ---------- извлечение помещений (связные области класса 3) ----------

  function extractRooms(labels, w, h, opts) {
    const o = opts || {};
    const pxPerM = o.pxPerM > 0 ? o.pxPerM : 0;
    const minPx = o.minPx > 0 ? o.minPx : 1;
    const eps = o.eps !== undefined ? o.eps : 0.75;
    const n = w * h;
    const comp = new Int32Array(n);
    const queue = new Int32Array(n);
    const raw = [];
    let nextId = 0;

    for (let i = 0; i < n; i++) {
      if (labels[i] !== CLS.ROOM || comp[i] !== 0) continue;
      nextId += 1;
      const cid = nextId;
      let head = 0, tail = 0;
      comp[i] = cid;
      queue[tail++] = i;
      const sx = i % w, sy = (i - sx) / w;
      let x0 = sx, y0 = sy, x1 = sx, y1 = sy, px = 0;
      while (head < tail) {
        const cur = queue[head++];
        px += 1;
        const cx = cur % w, cy = (cur - cx) / w;
        if (cx < x0) x0 = cx;
        if (cx > x1) x1 = cx;
        if (cy < y0) y0 = cy;
        if (cy > y1) y1 = cy;
        let j;
        if (cx > 0 && labels[j = cur - 1] === CLS.ROOM && comp[j] === 0) { comp[j] = cid; queue[tail++] = j; }
        if (cx + 1 < w && labels[j = cur + 1] === CLS.ROOM && comp[j] === 0) { comp[j] = cid; queue[tail++] = j; }
        if (cy > 0 && labels[j = cur - w] === CLS.ROOM && comp[j] === 0) { comp[j] = cid; queue[tail++] = j; }
        if (cy + 1 < h && labels[j = cur + w] === CLS.ROOM && comp[j] === 0) { comp[j] = cid; queue[tail++] = j; }
      }
      if (px < minPx) continue;
      raw.push({ cid: cid, sx: sx, sy: sy, px: px, x0: x0, y0: y0, x1: x1, y1: y1 });
    }

    const rowH = Math.max(1, h * 0.05);
    raw.sort(function (a, b) {
      return (Math.round(a.y0 / rowH) - Math.round(b.y0 / rowH)) || (a.x0 - b.x0) || (a.y0 - b.y0);
    });

    const remap = new Int32Array(nextId + 1);
    const rooms = [];
    for (let k = 0; k < raw.length; k++) {
      const r = raw[k];
      const rid = k + 1;
      remap[r.cid] = rid;
      const poly = traceOuterPoly(comp, w, h, r.cid, r.sx, r.sy, eps);
      const lp = labelPoint(comp, w, h, r.cid, r.x0, r.y0, r.x1, r.y1);
      rooms.push({
        id: rid,
        px: r.px,
        areaM2: pxPerM > 0 ? round2(r.px / (pxPerM * pxPerM)) : null,
        bbox: [r.x0, r.y0, r.x1 + 1, r.y1 + 1],
        lx: round1(lp[0]),
        ly: round1(lp[1]),
        poly: poly,
        name: '',
        purpose: ''
      });
    }

    const compMap = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const c = comp[i];
      if (c && remap[c]) compMap[i] = remap[c];
    }

    return { rooms: rooms, compMap: compMap, count: rooms.length };
  }

  // ---------- растеризация полигона и сопоставление помещений ----------

  function rasterizePoly(poly, w, h) {
    if (!poly || poly.length < 3 || w <= 0 || h <= 0) {
      return { minX: 0, minY: 0, maxX: -1, maxY: -1, y0: 0, rows: [], px: 0 };
    }
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let i = 0; i < poly.length; i++) {
      const x = poly[i][0], y = poly[i][1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const yStart = Math.max(0, Math.floor(minY));
    const yEnd = Math.min(h - 1, Math.ceil(maxY) - 1);
    if (yStart > yEnd || maxX <= 0 || minX >= w) {
      return { minX: 0, minY: 0, maxX: -1, maxY: -1, y0: 0, rows: [], px: 0 };
    }
    const rows = new Array(yEnd - yStart + 1);
    const xs = [];
    let px = 0;
    let rMinX = w, rMaxX = -1;
    const n = poly.length;
    for (let y = yStart; y <= yEnd; y++) {
      const yc = y + 0.5;
      xs.length = 0;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const ay = poly[i][1], by = poly[j][1];
        if ((ay > yc) !== (by > yc)) {
          const ax = poly[i][0], bx = poly[j][0];
          xs.push(ax + (yc - ay) * (bx - ax) / (by - ay));
        }
      }
      if (xs.length < 2) { rows[y - yStart] = null; continue; }
      xs.sort(function (a, b) { return a - b; });
      const spans = [];
      for (let k = 0; k + 1 < xs.length; k += 2) {
        let ix0 = Math.ceil(xs[k] - 0.5);
        let ix1 = Math.ceil(xs[k + 1] - 0.5);
        if (ix0 < 0) ix0 = 0;
        if (ix1 > w) ix1 = w;
        if (ix1 > ix0) {
          spans.push(ix0, ix1);
          px += ix1 - ix0;
          if (ix0 < rMinX) rMinX = ix0;
          if (ix1 > rMaxX) rMaxX = ix1;
        }
      }
      rows[y - yStart] = spans.length ? spans : null;
    }
    return { minX: rMinX, minY: yStart, maxX: rMaxX, maxY: yEnd, y0: yStart, rows: rows, px: px };
  }

  function intersectRasters(a, b) {
    if (!a.px || !b.px) return 0;
    if (a.maxX <= b.minX || b.maxX <= a.minX || a.maxY < b.minY || b.maxY < a.minY) return 0;
    const yStart = a.minY > b.minY ? a.minY : b.minY;
    const yEnd = a.maxY < b.maxY ? a.maxY : b.maxY;
    let inter = 0;
    for (let y = yStart; y <= yEnd; y++) {
      const ra = a.rows[y - a.y0], rb = b.rows[y - b.y0];
      if (!ra || !rb) continue;
      let ia = 0, ib = 0;
      while (ia < ra.length && ib < rb.length) {
        const a0 = ra[ia], a1 = ra[ia + 1], b0 = rb[ib], b1 = rb[ib + 1];
        const lo = a0 > b0 ? a0 : b0;
        const hi = a1 < b1 ? a1 : b1;
        if (hi > lo) inter += hi - lo;
        if (a1 < b1) ia += 2; else ib += 2;
      }
    }
    return inter;
  }

  function fillPoly(arr, w, h, poly, val) {
    const r = rasterizePoly(poly, w, h);
    if (!r.px) return;
    for (let y = r.minY; y <= r.maxY; y++) {
      const spans = r.rows[y - r.y0];
      if (!spans) continue;
      const off = y * w;
      for (let k = 0; k < spans.length; k += 2) {
        arr.fill(val, off + spans[k], off + spans[k + 1]);
      }
    }
  }

  function percentile(values, p) {
    if (!values.length) return null;
    const sorted = values.slice().sort(function (a, b) { return a - b; });
    const pos = (sorted.length - 1) * p;
    const lo = Math.floor(pos), hi = Math.ceil(pos);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }

  // ---------- предзаполнение карты меток из результата FireVision.findRooms ----------

  // 2-проходное манхэттенское расстояние от ненулевых (или нулевых) точек.
  function manhattanDist(mask, w, h, targetNonZero) {
    const n = w * h;
    const INF = w + h + 4;
    const d = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const isSeed = targetNonZero ? (mask[i] !== 0) : (mask[i] === 0);
      d[i] = isSeed ? 0 : INF;
    }
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const i = row + x;
        let v = d[i];
        if (!v) continue;
        if (x > 0 && d[i - 1] + 1 < v) v = d[i - 1] + 1;
        if (y > 0 && d[i - w] + 1 < v) v = d[i - w] + 1;
        d[i] = v;
      }
    }
    for (let y = h - 1; y >= 0; y--) {
      const row = y * w;
      for (let x = w - 1; x >= 0; x--) {
        const i = row + x;
        let v = d[i];
        if (!v) continue;
        if (x + 1 < w && d[i + 1] + 1 < v) v = d[i + 1] + 1;
        if (y + 1 < h && d[i + w] + 1 < v) v = d[i + w] + 1;
        d[i] = v;
      }
    }
    return d;
  }

  function labelsFromVisionRooms(rooms, w, h, opts) {
    const o = opts || {};
    const n = w * h;
    const labels = new Uint8Array(n); // 0 outside
    if (!rooms || !rooms.length) return labels;

    const rid = new Int32Array(n);
    for (let k = 0; k < rooms.length; k++) {
      const poly = rooms[k].poly;
      if (poly && poly.length >= 3) fillPoly(rid, w, h, poly, k + 1);
    }

    const shortSide = Math.min(w, h);
    const wallR = o.wallR > 0 ? o.wallR : Math.max(3, Math.round(shortSide * 0.008));
    const closeR = o.closeR > 0 ? o.closeR : Math.max(wallR + 4, Math.round(shortSide * 0.025));

    // Замыкание контура здания: расширение на closeR, затем сужение на (closeR - wallR).
    const dOut = manhattanDist(rid, w, h, true);
    const dilated = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (dOut[i] <= closeR) dilated[i] = 1;
    const dIn = manhattanDist(dilated, w, h, false);
    const shrink = closeR - wallR;

    for (let i = 0; i < n; i++) {
      if (rid[i] > 0) {
        // Если рядом пиксель другого помещения, ставим границу (проём/стена), чтобы помещения не слились.
        const x = i % w, me = rid[i];
        let touchesOther = false;
        if (x + 1 < w && rid[i + 1] > 0 && rid[i + 1] !== me) touchesOther = true;
        else if (i + w < n && rid[i + w] > 0 && rid[i + w] !== me) touchesOther = true;
        labels[i] = touchesOther ? CLS.WALL : CLS.ROOM;
      } else if (dIn[i] > shrink) {
        labels[i] = CLS.WALL;
      } else {
        labels[i] = CLS.OUTSIDE;
      }
    }
    return labels;
  }

  // ---------- перенос имён и назначений при пересчёте помещений ----------

  function transferRoomMeta(prevRooms, newRooms, w, h) {
    if (!prevRooms || !prevRooms.length || !newRooms || !newRooms.length) return newRooms;
    const prevRast = prevRooms.map(function (r) { return rasterizePoly(r.poly, w, h); });
    const newRast = newRooms.map(function (r) { return rasterizePoly(r.poly, w, h); });
    const pairs = [];
    for (let i = 0; i < prevRooms.length; i++) {
      if (!prevRooms[i].name && !prevRooms[i].purpose) continue;
      for (let j = 0; j < newRooms.length; j++) {
        const ov = intersectRasters(prevRast[i], newRast[j]);
        if (!ov) continue;
        const uni = prevRast[i].px + newRast[j].px - ov;
        const iou = uni > 0 ? ov / uni : 0;
        if (iou >= 0.2) pairs.push({ i: i, j: j, iou: iou });
      }
    }
    pairs.sort(function (a, b) { return b.iou - a.iou; });
    const usedPrev = new Uint8Array(prevRooms.length);
    const usedNew = new Uint8Array(newRooms.length);
    for (let k = 0; k < pairs.length; k++) {
      const p = pairs[k];
      if (usedPrev[p.i] || usedNew[p.j]) continue;
      usedPrev[p.i] = 1;
      usedNew[p.j] = 1;
      newRooms[p.j].name = prevRooms[p.i].name || '';
      newRooms[p.j].purpose = prevRooms[p.i].purpose || '';
    }
    return newRooms;
  }

  // ---------- сопоставление эталонных и найденных помещений ----------

  function areaOfRoom(r, rast, scale) {
    if (r.areaM2 > 0) return r.areaM2;
    if (r.area > 0) return r.area;
    const px = r.px > 0 ? r.px : rast.px;
    return scale > 0 ? px / (scale * scale) : 0;
  }

  function matchRooms(gtRooms, predRooms, w, h, gtScale, predScale, iouThreshold) {
    const thr = iouThreshold > 0 ? iouThreshold : 0.5;
    const G = gtRooms.length, P = predRooms.length;
    const gtRast = gtRooms.map(function (r) { return rasterizePoly(r.poly, w, h); });
    const predRast = predRooms.map(function (r) { return rasterizePoly(r.poly, w, h); });

    const inter = new Int32Array(G * P);
    const candidates = [];
    for (let g = 0; g < G; g++) {
      const gr = gtRast[g];
      for (let p = 0; p < P; p++) {
        const ov = intersectRasters(gr, predRast[p]);
        if (!ov) continue;
        inter[g * P + p] = ov;
        const uni = gr.px + predRast[p].px - ov;
        const iou = uni > 0 ? ov / uni : 0;
        if (iou >= thr) candidates.push({ g: g, p: p, iou: iou });
      }
    }
    candidates.sort(function (a, b) { return (b.iou - a.iou) || (a.g - b.g) || (a.p - b.p); });

    const gtUsed = new Uint8Array(G), predUsed = new Uint8Array(P);
    const matches = [];
    const absErrsPct = [];
    let iouSum = 0;
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      if (gtUsed[c.g] || predUsed[c.p]) continue;
      gtUsed[c.g] = 1;
      predUsed[c.p] = 1;
      const gtArea = areaOfRoom(gtRooms[c.g], gtRast[c.g], gtScale);
      const predArea = areaOfRoom(predRooms[c.p], predRast[c.p], predScale);
      const rel = gtArea > 0 ? (predArea - gtArea) / gtArea : 0;
      const errPct = Math.abs(rel) * 100;
      absErrsPct.push(errPct);
      iouSum += c.iou;
      matches.push({
        g: c.g, p: c.p, iou: round4(c.iou),
        gtArea: round2(gtArea), predArea: round2(predArea),
        errPct: round2(errPct)
      });
    }

    let splits = 0;
    for (let g = 0; g < G; g++) {
      const gPx = gtRast[g].px;
      if (!gPx) continue;
      let parts = 0;
      for (let p = 0; p < P; p++) {
        if (inter[g * P + p] >= 0.20 * gPx) parts += 1;
      }
      if (parts >= 2) splits += 1;
    }

    let mergeEvents = 0;
    const mergedGt = new Uint8Array(G);
    for (let p = 0; p < P; p++) {
      const covered = [];
      for (let g = 0; g < G; g++) {
        const gPx = gtRast[g].px;
        if (gPx && inter[g * P + p] >= 0.20 * gPx) covered.push(g);
      }
      if (covered.length >= 2) {
        mergeEvents += 1;
        for (let k = 0; k < covered.length; k++) mergedGt[covered[k]] = 1;
      }
    }
    let merged = 0;
    for (let g = 0; g < G; g++) if (mergedGt[g]) merged += 1;

    let totalGtArea = 0, totalPredArea = 0;
    for (let g = 0; g < G; g++) totalGtArea += areaOfRoom(gtRooms[g], gtRast[g], gtScale);
    for (let p = 0; p < P; p++) totalPredArea += areaOfRoom(predRooms[p], predRast[p], predScale);
    const totalAreaErrPct = totalGtArea > 0 ? round2(((totalPredArea - totalGtArea) / totalGtArea) * 100) : null;

    const found = matches.length;
    const missed = G - found;
    const extra = P - found;
    const precision = P > 0 ? found / P : (G === 0 ? 1 : 0);
    const recall = G > 0 ? found / G : (P === 0 ? 1 : 0);
    const f1 = (precision + recall) > 0 ? 2 * precision * recall / (precision + recall) : 0;

    return {
      gtCount: G,
      predCount: P,
      found: found,
      missed: missed,
      extra: extra,
      merged: merged,
      mergeEvents: mergeEvents,
      splits: splits,
      precision: round4(precision),
      recall: round4(recall),
      f1: round4(f1),
      meanIou: found > 0 ? round4(iouSum / found) : null,
      medAreaErrPct: absErrsPct.length ? round2(percentile(absErrsPct, 0.5)) : null,
      totalGtArea: round2(totalGtArea),
      totalPredArea: round2(totalPredArea),
      totalAreaErrPct: totalAreaErrPct,
      matches: matches
    };
  }

  return {
    CLS: CLS,
    extractRooms: extractRooms,
    labelsFromVisionRooms: labelsFromVisionRooms,
    transferRoomMeta: transferRoomMeta,
    rasterizePoly: rasterizePoly,
    intersectRasters: intersectRasters,
    fillPoly: fillPoly,
    matchRooms: matchRooms,
    percentile: percentile
  };
}));
