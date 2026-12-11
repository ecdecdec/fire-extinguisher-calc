/*
 * План этажа → помещения и их площади. Чистые функции над пикселями (RGBA) без DOM:
 * работают в браузере в фоновом потоке (js/vision.worker.js), в Node (тесты)
 * и без сети — ничего никуда не отправляется.
 *
 * Как устроено:
 *   1. Стены и надписи — тёмные бесцветные пиксели. Цветное (зелёные стрелки
 *      эвакуации, красные знаки) стенами не считается. Порог учитывает среднюю
 *      яркость вокруг точки, поэтому читается и фото с неровным светом.
 *   2. Мелкие тёмные пятна — буквы, цифры, значки — убираются.
 *   3. Для каждой свободной точки — расстояние до ближайшей стены. Где проход уже
 *      дверного проёма, помещения разделяются: «ядро» помещения — точки дальше
 *      половины ширины двери от стен. Ядра разрастаются до стен — так находится
 *      вся площадь помещения.
 *   4. Улица — то, что соединено с краем картинки проходом шире входа в здание.
 *
 * Масштаб (точек на метр) задаёт пользователь: длиной известной стены или общей
 * площадью этажа (scaleFromArea). Без масштаба размеры дверей берутся от размера
 * картинки, площади — в точках.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FireVision = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULTS = {
    doorM: 1.2,       // типичный дверной проём, м (для подсказок; разделение — по глубине, см. tauM)
    outM: 1.5,        // вход уже 2 × outM не соединяет здание с улицей, м
    minRoomM2: 1,     // меньше — не помещение (ниша, шахта, толщина стены)
    minWideM: 0.6,    // уже — не помещение (просвет между линиями двойной стены или окна), м
    tauM: 0.2,        // помещение отделяется проёмом, если поднимается над ним хотя бы на столько, м
    openRatio: 0.75,  // проём не уже 3/4 ширины помещения — это одно помещение (арка, сужение)
    furnitureM: 3,    // отдельно стоящий предмет меньше этого (мебель, колонна, значок) — не стена, м
    thinM: 0.08,      // контур мебели у стены тоньше этого пересекается при поиске её помещения, м
    hairM: 0.06,      // линии тоньше (мебель, дуги дверей, размеры) — не стены на крупном плане, м
    furnitureM2: 10   // замкнутый контур у стены больше этого — не мебель, м²
  };
  const INF = 1e20;

  function now() { return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now(); }

  // ---------- 1. стены и надписи ----------

  function inkMask(rgba, w, h) {
    const n = w * h, lum = new Uint8Array(n), colored = new Uint8Array(n), hist = new Float64Array(256);
    for (let i = 0, o = 0; i < n; i++, o += 4) {
      const r = rgba[o], g = rgba[o + 1], b = rgba[o + 2];
      const l = (r * 299 + g * 587 + b * 114) / 1000 | 0;
      lum[i] = l;
      hist[l] += 1;
      const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
      if (mx - mn > 60) colored[i] = 1;
    }
    // общий порог по Оцу: для толстых сплошных стен, внутри которых «местный» порог не срабатывает
    let total = 0;
    for (let t = 0; t < 256; t++) total += t * hist[t];
    let sumB = 0, wB = 0, best = -1, otsu = 127;
    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (!wB) continue;
      const wF = n - wB;
      if (!wF) break;
      sumB += t * hist[t];
      const mB = sumB / wB, mF = (total - sumB) / wF, between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) { best = between; otsu = t; }
    }
    const tg = Math.min(otsu, 110);
    // местный порог: темнее средней яркости окрестности
    const W1 = w + 1, I = new Float64Array(W1 * (h + 1));
    for (let y = 0; y < h; y++) {
      let row = 0;
      for (let x = 0; x < w; x++) {
        row += lum[y * w + x];
        I[(y + 1) * W1 + x + 1] = I[y * W1 + x + 1] + row;
      }
    }
    const half = Math.max(7, Math.round(Math.max(w, h) / 80));
    const ink = new Uint8Array(n);
    for (let y = 0; y < h; y++) {
      const y0 = y - half < 0 ? 0 : y - half, y1 = y + half >= h ? h - 1 : y + half;
      for (let x = 0; x < w; x++) {
        const i = y * w + x, l = lum[i];
        if (colored[i] && l > 60) continue;
        if (l < tg) { ink[i] = 1; continue; }
        if (l >= 160) continue;
        const x0 = x - half < 0 ? 0 : x - half, x1 = x + half >= w ? w - 1 : x + half;
        const s = I[(y1 + 1) * W1 + x1 + 1] - I[y0 * W1 + x1 + 1] - I[(y1 + 1) * W1 + x0] + I[y0 * W1 + x0];
        if (l < 0.78 * s / ((x1 - x0 + 1) * (y1 - y0 + 1))) ink[i] = 1;
      }
    }
    return ink;
  }

  // ---------- связные области ----------

  // Метки 1..count для точек mask[i] === 1; info[k] — число точек и рамка области.
  function components(mask, w, h, conn8) {
    const n = w * h, labels = new Int32Array(n), stack = new Int32Array(n), info = [null];
    let count = 0;
    for (let s = 0; s < n; s++) {
      if (!mask[s] || labels[s]) continue;
      count += 1;
      let top = 0, k = 0, x0 = w, y0 = h, x1 = -1, y1 = -1;
      stack[top++] = s;
      labels[s] = count;
      while (top) {
        const i = stack[--top], x = i % w, y = (i - x) / w;
        k += 1;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if ((!dx && !dy) || (!conn8 && dx && dy)) continue;
            const nx = x + dx;
            if (nx < 0 || nx >= w) continue;
            const j = ny * w + nx;
            if (mask[j] && !labels[j]) { labels[j] = count; stack[top++] = j; }
          }
        }
      }
      info.push({ n: k, x0: x0, y0: y0, x1: x1, y1: y1 });
    }
    return { labels: labels, count: count, info: info };
  }

  // Убирает тёмные пятна меньше minLen точек по большей стороне: буквы, цифры, значки.
  function removeSmall(mask, w, h, minLen) {
    const c = components(mask, w, h, true), drop = new Uint8Array(c.count + 1);
    for (let k = 1; k <= c.count; k++) {
      const f = c.info[k];
      if (Math.max(f.x1 - f.x0, f.y1 - f.y0) + 1 < minLen) drop[k] = 1;
    }
    for (let i = 0; i < mask.length; i++) if (mask[i] && drop[c.labels[i]]) mask[i] = 0;
  }

  // ---------- расстояния ----------

  // Квадрат расстояния до ближайшей точки src[i] === 1 (точное, за линейное время).
  function edt(src, w, h) {
    const n = w * h, d = new Float64Array(n);
    for (let i = 0; i < n; i++) d[i] = src[i] ? 0 : INF;
    const m = Math.max(w, h), f = new Float64Array(m), out = new Float64Array(m), v = new Int32Array(m), z = new Float64Array(m + 1);
    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h; y++) f[y] = d[y * w + x];
      edt1(f, h, out, v, z);
      for (let y = 0; y < h; y++) d[y * w + x] = out[y];
    }
    for (let y = 0; y < h; y++) {
      const o = y * w;
      for (let x = 0; x < w; x++) f[x] = d[o + x];
      edt1(f, w, out, v, z);
      for (let x = 0; x < w; x++) d[o + x] = out[x];
    }
    return d;
  }

  function edt1(f, n, d, v, z) {
    let k = 0;
    v[0] = 0;
    z[0] = -Infinity;
    z[1] = Infinity;
    for (let q = 1; q < n; q++) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k] && k > 0) {
        k -= 1;
        s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k += 1;
      v[k] = q;
      z[k] = s;
      z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k += 1;
      const t = q - v[k];
      d[q] = t * t + f[v[k]];
    }
  }

  // ---------- контур помещения ----------

  const DX = [-1, -1, 0, 1, 1, 1, 0, -1], DY = [0, -1, -1, -1, 0, 1, 1, 1]; // по часовой, начиная с запада
  function dirOf(dx, dy) { for (let d = 0; d < 8; d++) if (DX[d] === dx && DY[d] === dy) return d; return 0; }

  // Обход границы области L (окрестность Мура). start — первая точка области при
  // построчном просмотре: слева и сверху от неё области нет.
  function trace(label, w, h, L, start) {
    const sx = start % w, sy = (start - sx) / w;
    const pts = [[sx, sy]];
    let cx = sx, cy = sy, b = 0, second = -1;
    const limit = 8 * (w + h) * 4;
    for (let step = 0; step < limit; step++) {
      let nx = -1, ny = -1, nb = 0;
      for (let k = 1; k <= 8; k++) {
        const d = (b + k) % 8, x = cx + DX[d], y = cy + DY[d];
        if (x >= 0 && y >= 0 && x < w && y < h && label[y * w + x] === L) {
          const pd = (d + 7) % 8;
          nb = dirOf(cx + DX[pd] - x, cy + DY[pd] - y);
          nx = x; ny = y;
          break;
        }
      }
      if (nx < 0) break; // одиночная точка
      const ni = ny * w + nx;
      if (second < 0) second = ni;
      else if (cx === sx && cy === sy && ni === second) break; // контур замкнулся
      cx = nx; cy = ny; b = nb;
      if (!(cx === sx && cy === sy)) pts.push([cx, cy]);
    }
    return pts;
  }

  function dist2Seg(p, a, b) {
    const vx = b[0] - a[0], vy = b[1] - a[1], wx = p[0] - a[0], wy = p[1] - a[1];
    const L2 = vx * vx + vy * vy;
    let t = L2 ? (wx * vx + wy * vy) / L2 : 0;
    t = t < 0 ? 0 : (t > 1 ? 1 : t);
    const ex = wx - t * vx, ey = wy - t * vy;
    return ex * ex + ey * ey;
  }

  // Упрощение ломаной (Дуглас — Пекер), концы сохраняются.
  function dp(pts, eps) {
    const keep = new Uint8Array(pts.length), stack = [[0, pts.length - 1]], e2 = eps * eps;
    keep[0] = keep[pts.length - 1] = 1;
    while (stack.length) {
      const seg = stack.pop(), a = seg[0], b = seg[1];
      let far = -1, fd = e2;
      for (let i = a + 1; i < b; i++) {
        const d = dist2Seg(pts[i], pts[a], pts[b]);
        if (d > fd) { fd = d; far = i; }
      }
      if (far >= 0) { keep[far] = 1; stack.push([a, far], [far, b]); }
    }
    return pts.filter(function (p, i) { return keep[i]; });
  }

  // Упрощение замкнутого контура: делится в самой дальней от начала точке.
  function simplify(pts, eps) {
    if (pts.length < 4) return pts;
    let far = 0, fd = -1;
    for (let i = 1; i < pts.length; i++) {
      const dx = pts[i][0] - pts[0][0], dy = pts[i][1] - pts[0][1], d = dx * dx + dy * dy;
      if (d > fd) { fd = d; far = i; }
    }
    const a = dp(pts.slice(0, far + 1), eps), b = dp(pts.slice(far).concat([pts[0]]), eps);
    return a.slice(0, -1).concat(b.slice(0, -1));
  }

  function round1(x) { return Math.round(x * 10) / 10; }

  // ---------- помещения по глубине ----------

  // Разбиение свободного места на помещения по глубине — расстоянию до стен.
  // Точки обходятся от самых удалённых от стен к ближним (подсчётом, с шагом 1/4 точки).
  // Каждый новый максимум начинает область; где две области встречаются (в проёме),
  // меньшая присоединяется к большей, если поднимается над проёмом меньше чем на tau
  // или проём почти так же широк, как она сама (ratio). Поэтому помещение отделяется
  // от коридора дверью любой ширины, если само заметно шире проёма, а ниши, выступы
  // и неровности стен остаются частью своего помещения. Порог не зависит от того,
  // сколько точек приходится на ширину двери, — это и важно для больших зданий,
  // снятых одной картинкой.
  function segment(free, dist2, w, h, tau, ratio) {
    const n = w * h, Q = 4, cap = Q * (w + h);
    const depth = new Float32Array(n), key = new Int32Array(n);
    let maxK = 0, total = 0;
    for (let i = 0; i < n; i++) {
      if (!free[i]) continue;
      const d = Math.sqrt(dist2[i]), k = Math.min(cap, Math.floor(d * Q));
      depth[i] = d; key[i] = k; total += 1;
      if (k > maxK) maxK = k;
    }
    const at = new Int32Array(maxK + 2);
    for (let i = 0; i < n; i++) if (free[i]) at[maxK - key[i] + 1] += 1;
    for (let k = 1; k <= maxK + 1; k++) at[k] += at[k - 1];
    const order = new Int32Array(total);
    for (let i = 0; i < n; i++) if (free[i]) order[at[maxK - key[i]]++] = i;
    const parent = key.fill(-1), peak = new Float32Array(n), sad = new Float32Array(n), roots = new Int32Array(4);
    function find(i) { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; }
    for (let t = 0; t < total; t++) {
      const p = order[t], d = depth[p], x = p % w;
      let m = 0;
      for (let s = 0; s < 4; s++) {
        let q;
        if (s === 0) { if (x === 0) continue; q = p - 1; } else if (s === 1) { if (x === w - 1) continue; q = p + 1; } else if (s === 2) { if (p < w) continue; q = p - w; } else { if (p >= n - w) continue; q = p + w; }
        if (parent[q] < 0) continue;
        const r = find(q);
        let seen = false;
        for (let k = 0; k < m; k++) if (roots[k] === r) { seen = true; break; }
        if (!seen) roots[m++] = r;
      }
      if (!m) { parent[p] = p; peak[p] = d; continue; }
      // слияние: самая глубокая из встретившихся областей забирает неглубокие
      let best = 0;
      for (let k = 1; k < m; k++) if (peak[roots[k]] > peak[roots[best]]) best = k;
      const R = roots[best];
      for (let k = 0; k < m; k++) {
        if (k === best) continue;
        const S = roots[k];
        if (peak[S] - d < tau || d >= ratio * peak[S]) {
          parent[S] = R;
          if (sad[S] > sad[R]) sad[R] = sad[S];
        } else {
          // остались разными: здесь проём между ними
          if (d > sad[S]) sad[S] = d;
          if (d > sad[R]) sad[R] = d;
        }
      }
      parent[p] = R;
    }
    // Ядро помещения — точки глубже всех его проёмов. Ядра разрастаются до стен все
    // сразу (поиск в ширину), поэтому граница проходит посередине проёма, а не уходит
    // целиком в одно помещение и не ползёт вдоль стены в соседнее.
    const label = new Int32Array(n), id = new Int32Array(n), queue = new Int32Array(total);
    let count = 0, head = 0, tail = 0;
    for (let t = 0; t < total; t++) {
      const p = order[t], r = find(p);
      if (depth[p] <= sad[r] + 0.5) continue;
      if (!id[r]) id[r] = ++count;
      label[p] = id[r];
      queue[tail++] = p;
    }
    while (head < tail) {
      const i = queue[head++], L = label[i], x = i % w;
      let j;
      if (x > 0 && free[j = i - 1] && !label[j]) { label[j] = L; queue[tail++] = j; }
      if (x < w - 1 && free[j = i + 1] && !label[j]) { label[j] = L; queue[tail++] = j; }
      if (i >= w && free[j = i - w] && !label[j]) { label[j] = L; queue[tail++] = j; }
      if (i < n - w && free[j = i + w] && !label[j]) { label[j] = L; queue[tail++] = j; }
    }
    return { labels: label, count: count };
  }

  // Тонкие линии — контуры мебели, створки и дуги дверей, размерные линии — не стены, если
  // план достаточно крупный, чтобы отличить их от стен. thinPx — толщина «тонкой» линии
  // в точках (6 см в натуре, не больше 3 точек): от 2,5 точки убираются линии в 1–2 точки,
  // от 1,5 — только в одну точку, мельче — ничего. Не включается и тогда, когда самые
  // толстые стены тоньше 6 точек или после этого осталось меньше 40 % тёмного (стены
  // нарисованы контуром из тонких линий).
  function dropThin(obst, w, h, thinPx) {
    if (!(thinPx >= 1.5)) return false;
    const n = w * h, inv = new Uint8Array(n);
    let total = 0;
    for (let i = 0; i < n; i++) { if (obst[i]) total += 1; else inv[i] = 1; }
    if (!total) return false;
    const dIn = edt(inv, w, h);
    let maxD = 0;
    for (let i = 0; i < n; i++) if (obst[i] && dIn[i] > maxD) maxD = dIn[i];
    if (maxD < 9) return false;
    const core = new Uint8Array(n);
    if (thinPx >= 2.5) {
      for (let i = 0; i < n; i++) if (obst[i] && dIn[i] >= 4) core[i] = 1; // глубже 2 точек: линия от 3 точек
    } else {
      for (let i = 0; i < n - w; i++) { // есть сплошной квадрат 2 × 2: линия от 2 точек
        if (i % w === w - 1 || !obst[i] || !obst[i + 1] || !obst[i + w] || !obst[i + w + 1]) continue;
        core[i] = core[i + 1] = core[i + w] = core[i + w + 1] = 1;
      }
    }
    const dCore = edt(core, w, h), near = thinPx >= 2.5 ? 4.5 : 1;
    let kept = 0;
    for (let i = 0; i < n; i++) if (obst[i] && dCore[i] <= near) kept += 1;
    if (kept < 0.4 * total) return false;
    for (let i = 0; i < n; i++) if (obst[i] && dCore[i] > near) obst[i] = 0;
    return true;
  }

  // Мебель у стены (кровать, шкаф, ванна, кухня) — замкнутый контур внутри помещения:
  // проёмом он ни с чем не соединён (разве что проколами в сглаженной линии), а за его
  // тонкой линией почти со всех сторон одно и то же помещение. Такая область
  // присоединяется к этому помещению вместе с линией контура (площадь под мебелью —
  // площадь помещения). reach — сколько точек линии можно пересечь: дальше — уже стена.
  // Возвращает число присоединённых областей.
  function absorbFurniture(label, count, obst, street, w, h, reach, maxPx) {
    const n = w * h, size = new Float64Array(count + 1), edgeN = new Float64Array(count + 1), touch = new Float64Array(count + 1);
    const outside = new Uint8Array(count + 1);
    const bx0 = new Int32Array(count + 1).fill(w), by0 = new Int32Array(count + 1).fill(h), bx1 = new Int32Array(count + 1).fill(-1), by1 = new Int32Array(count + 1).fill(-1);
    for (let i = 0; i < n; i++) {
      const L = label[i];
      if (!L) continue;
      size[L] += 1;
      const x = i % w, y = (i - x) / w;
      if (x < bx0[L]) bx0[L] = x;
      if (x > bx1[L]) bx1[L] = x;
      if (y < by0[L]) by0[L] = y;
      if (y > by1[L]) by1[L] = y;
      let border = false, other = false;
      for (let s = 0; s < 4; s++) {
        let j;
        if (s === 0) { if (x === 0) { border = true; continue; } j = i - 1; } else if (s === 1) { if (x === w - 1) { border = true; continue; } j = i + 1; } else if (s === 2) { if (y === 0) { border = true; continue; } j = i - w; } else { if (y === h - 1) { border = true; continue; } j = i + w; }
        if (label[j] === L) continue;
        border = true;
        if (street[j]) outside[L] = 1;
        else if (label[j]) other = true;
      }
      if (border) edgeN[L] += 1;
      if (other) touch[L] += 1;
    }
    // почти замкнута: касается соседей не больше чем десятой частью границы (проколы в линии)
    const closed = function (L) { return !outside[L] && touch[L] <= Math.max(2, 0.1 * edgeN[L]); };
    const votes = new Map(), crossed = [];
    const DXS = [-1, 1, 0, 0], DYS = [0, 0, -1, 1];
    for (let i = 0; i < n; i++) {
      const L = label[i];
      if (!L || size[L] > maxPx || !closed(L)) continue;
      const x = i % w, y = (i - x) / w;
      for (let s = 0; s < 4; s++) {
        let cx = x + DXS[s], cy = y + DYS[s];
        if (cx < 0 || cy < 0 || cx >= w || cy >= h) continue;
        const j0 = cy * w + cx;
        if (!obst[j0]) {
          // прокол: соседняя область прямо за краем — тоже голос за неё
          const M = label[j0];
          if (M && M !== L) {
            let rec = votes.get(L);
            if (!rec) { rec = { total: 0, out: 0, by: new Map() }; votes.set(L, rec); }
            rec.total += 1;
            rec.by.set(M, (rec.by.get(M) || 0) + 1);
          }
          continue;
        }
        let v = L, k = 0;
        const path = [];
        while (k <= reach) {
          if (cx < 0 || cy < 0 || cx >= w || cy >= h) { v = -2; break; }
          const j = cy * w + cx;
          if (street[j]) { v = -2; break; }
          if (!obst[j]) { v = label[j] || -1; break; }
          path.push(j);
          cx += DXS[s]; cy += DYS[s]; k += 1;
        }
        if (k > reach) v = -1; // толстая линия — стена
        if (v === L) continue; // вогнутость самого контура
        let rec = votes.get(L);
        if (!rec) { rec = { total: 0, out: 0, by: new Map() }; votes.set(L, rec); }
        rec.total += 1;
        if (v === -2) rec.out += 1;
        else if (v > 0) { rec.by.set(v, (rec.by.get(v) || 0) + 1); for (let q = 0; q < path.length; q++) crossed.push(path[q], L, v); }
      }
    }
    const map = new Int32Array(count + 1);
    for (let L = 0; L <= count; L++) map[L] = L;
    const root = function (L) { while (map[L] !== L) { map[L] = map[map[L]]; L = map[L]; } return L; };
    const cands = Array.from(votes.keys()).sort(function (a, b) { return size[a] - size[b]; });
    let merged = 0;
    // Мебель: за тонкой линией почти везде одно помещение (у стены или в углу остальное —
    // стены), сама область заметно меньше его и лежит внутри его габарита. Туалет за дверью
    // с нарисованной дугой сюда не попадает: он не внутри габарита коридора.
    cands.forEach(function (L) {
      const rec = votes.get(L);
      if (rec.out || !rec.total) return;
      let top = 0, topN = 0, labeled = 0;
      const sum = new Map();
      rec.by.forEach(function (c, M) { const r = root(M); if (r !== L) { sum.set(r, (sum.get(r) || 0) + c); labeled += c; } });
      sum.forEach(function (c, r) { if (c > topN) { topN = c; top = r; } });
      if (!top || labeled < 0.25 * rec.total || topN < 0.85 * labeled || size[L] >= 0.3 * size[top]) return;
      const t = reach + 1;
      if (bx0[L] < bx0[top] - t || by0[L] < by0[top] - t || bx1[L] > bx1[top] + t || by1[L] > by1[top] + t) return;
      map[L] = top;
      size[top] += size[L];
      merged += 1;
    });
    if (!merged) return 0;
    // Линия контура мебели отходит помещению, только если за ней то самое помещение, к которому
    // присоединилась мебель; линия к другому соседу — это стена, она остаётся стеной.
    for (let q = 0; q < crossed.length; q += 3) {
      const L = crossed[q + 1];
      if (root(L) !== L && root(crossed[q + 2]) === root(L) && !label[crossed[q]]) label[crossed[q]] = L;
    }
    for (let i = 0; i < n; i++) if (label[i]) label[i] = root(label[i]);
    return merged;
  }

  // Улица: от края картинки через проходы шире 2 × rOut, плюс полоса rOut вдоль наружных стен.
  // wall — стены, rOut2 — квадрат rOut в точках, d — квадрат расстояния до стен, если уже посчитан.
  function streetMask(wall, w, h, rOut2, d) {
    const n = w * h, wide = new Uint8Array(n), queue = new Int32Array(n);
    if (!d) d = edt(wall, w, h);
    let head = 0, tail = 0;
    function out(i) { if (!wide[i] && !wall[i] && d[i] > rOut2) { wide[i] = 1; queue[tail++] = i; } }
    for (let x = 0; x < w; x++) { out(x); out((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { out(y * w); out(y * w + w - 1); }
    while (head < tail) {
      const i = queue[head++], x = i % w;
      if (x > 0) out(i - 1);
      if (x < w - 1) out(i + 1);
      if (i >= w) out(i - w);
      if (i < n - w) out(i + w);
    }
    const dOut = edt(wide, w, h), street = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (!wall[i] && dOut[i] <= rOut2) street[i] = 1;
    return street;
  }

  // Место, которое было улицей по основным стенам (street0) и стало внутренним из-за остальных
  // линий, снова становится улицей, если граничит с улицей больше чем седьмой частью своей
  // границы. Коридор вдоль наружной стены выходит на улицу только дверями и остаётся внутри.
  function openPockets(street, street0, wall, w, h) {
    const n = w * h, pocket = new Uint8Array(n);
    let any = false;
    for (let i = 0; i < n; i++) if (street0[i] && !street[i] && !wall[i]) { pocket[i] = 1; any = true; }
    if (!any) return;
    const parts = components(pocket, w, h, false), K = parts.count;
    const edge = new Float64Array(K + 1), open = new Float64Array(K + 1);
    for (let i = 0; i < n; i++) {
      const k = parts.labels[i];
      if (!k) continue;
      const x = i % w;
      for (let s = 0; s < 4; s++) {
        let j;
        if (s === 0) { if (x === 0) continue; j = i - 1; } else if (s === 1) { if (x === w - 1) continue; j = i + 1; } else if (s === 2) { if (i < w) continue; j = i - w; } else { if (i >= n - w) continue; j = i + w; }
        if (pocket[j]) continue;
        edge[k] += 1;
        if (street[j]) open[k] += 1;
      }
    }
    for (let i = 0; i < n; i++) {
      const k = parts.labels[i];
      if (k && open[k] > edge[k] / 7) street[i] = 1;
    }
  }

  // ---------- чистка маски классов нейросети (до построения помещений) ----------

  // Рабочая память чистки: один набор буферов на все вызовы labelClass.
  function segWork(n) { return { ids: new Int32Array(n), stack: new Int32Array(n) }; }

  // Связные области класса cls (и alt, если задан): ids (0 - не этот класс), sizes, ext. conn8 - с диагоналями.
  // ids и stack берутся из ws: результат действует до следующего вызова с тем же ws.
  function labelClass(lab, w, h, cls, conn8, alt, ws) {
    const n = w * h;
    const work = ws || segWork(n);
    const ids = work.ids, stack = work.stack;
    ids.fill(0);
    const a2 = alt === undefined ? -1 : alt;
    const sizes = [0], ext = [0];
    let count = 0;
    for (let s = 0; s < n; s++) {
      const vs = lab[s];
      if ((vs !== cls && vs !== a2) || ids[s]) continue;
      count += 1;
      let sp = 0, size = 0, ex0 = w, ex1 = -1, ey0 = h, ey1 = -1;
      stack[sp++] = s;
      ids[s] = count;
      while (sp) {
        const i = stack[--sp];
        size += 1;
        const x = i % w, y = (i - x) / w;
        if (x < ex0) ex0 = x;
        if (x > ex1) ex1 = x;
        if (y < ey0) ey0 = y;
        if (y > ey1) ey1 = y;
        const l = x > 0, r = x < w - 1, u = y > 0, d = y < h - 1;
        let j;
        if (l) { j = i - 1; if (!ids[j] && (lab[j] === cls || lab[j] === a2)) { ids[j] = count; stack[sp++] = j; } }
        if (r) { j = i + 1; if (!ids[j] && (lab[j] === cls || lab[j] === a2)) { ids[j] = count; stack[sp++] = j; } }
        if (u) { j = i - w; if (!ids[j] && (lab[j] === cls || lab[j] === a2)) { ids[j] = count; stack[sp++] = j; } }
        if (d) { j = i + w; if (!ids[j] && (lab[j] === cls || lab[j] === a2)) { ids[j] = count; stack[sp++] = j; } }
        if (conn8) {
          if (l && u) { j = i - w - 1; if (!ids[j] && (lab[j] === cls || lab[j] === a2)) { ids[j] = count; stack[sp++] = j; } }
          if (r && u) { j = i - w + 1; if (!ids[j] && (lab[j] === cls || lab[j] === a2)) { ids[j] = count; stack[sp++] = j; } }
          if (l && d) { j = i + w - 1; if (!ids[j] && (lab[j] === cls || lab[j] === a2)) { ids[j] = count; stack[sp++] = j; } }
          if (r && d) { j = i + w + 1; if (!ids[j] && (lab[j] === cls || lab[j] === a2)) { ids[j] = count; stack[sp++] = j; } }
        }
      }
      sizes.push(size);
      ext.push(Math.max(ex1 - ex0, ey1 - ey0) + 1);
    }
    return { ids: ids, sizes: sizes, ext: ext, count: count };
  }

  // Запоминает до двух разных помещений, которых касается область c.
  function seeRoom(r1, r2, c, r) {
    if (!r1[c]) r1[c] = r;
    else if (r1[c] !== r && !r2[c]) r2[c] = r;
  }

  // Области с флагом bad[c] переходят в самый частый из соседних классов 0..3 (кроме skipA и skipB).
  // Класс 255 (ignore) не голосует и не создаётся. Ничья в пользу стены.
  // rids (метки связных помещений): область, касающаяся двух разных помещений, становится стеной,
  // иначе помещения слились бы.
  function mergeFlagged(lab, w, h, ids, bad, skipA, skipB, rids) {
    const nc = bad.length;
    const votes = new Int32Array(nc * 4);
    const r1 = rids ? new Int32Array(nc) : null, r2 = rids ? new Int32Array(nc) : null;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x, c = ids[i];
        if (!c || !bad[c]) continue;
        let v;
        if (x > 0) { v = lab[i - 1]; if (v < 4) votes[c * 4 + v] += 1; if (r1 && v === 3) seeRoom(r1, r2, c, rids[i - 1]); }
        if (x < w - 1) { v = lab[i + 1]; if (v < 4) votes[c * 4 + v] += 1; if (r1 && v === 3) seeRoom(r1, r2, c, rids[i + 1]); }
        if (y > 0) { v = lab[i - w]; if (v < 4) votes[c * 4 + v] += 1; if (r1 && v === 3) seeRoom(r1, r2, c, rids[i - w]); }
        if (y < h - 1) { v = lab[i + w]; if (v < 4) votes[c * 4 + v] += 1; if (r1 && v === 3) seeRoom(r1, r2, c, rids[i + w]); }
      }
    }
    const to = new Uint8Array(nc);
    for (let c = 1; c < nc; c++) {
      if (!bad[c]) continue;
      let best = 0, bv = 0;
      for (let k = 0; k < 4; k++) {
        if (k === skipA || k === skipB) continue;
        const v = votes[c * 4 + k];
        if (v > bv || (v === bv && v > 0 && k === 1)) { bv = v; best = k; }
      }
      to[c] = (r2 && r2[c]) ? 1 : best;
    }
    const n = w * h;
    for (let i = 0; i < n; i++) {
      const c = ids[i];
      if (c && bad[c]) lab[i] = to[c];
    }
  }

  // Мелкие области класса cls (площадь до maxArea или протяжённость меньше maxExt) уходят в соседний класс.
  // С alt область считается вместе с классом alt: стена, упирающаяся в проём, не пятно.
  // ws2 (если задан): метки помещений; пятно, касающееся двух разных помещений, не убирается (стена остаётся стеной).
  function mergeSpecks(lab, w, h, cls, maxArea, conn8, maxExt, alt, ws, ws2) {
    const rids = ws2 ? labelClass(lab, w, h, 3, false, undefined, ws2).ids : null;
    const cc = labelClass(lab, w, h, cls, !!conn8, alt, ws);
    if (!cc.count) return;
    const bad = new Uint8Array(cc.count + 1);
    let any = false;
    for (let c = 1; c <= cc.count; c++) {
      if (cc.sizes[c] <= maxArea || (maxExt > 0 && cc.ext[c] < maxExt)) { bad[c] = 1; any = true; }
    }
    if (any) mergeFlagged(lab, w, h, cc.ids, bad, cls, alt === undefined ? -1 : alt, rids);
  }

  // Параметры по умолчанию; doorPx - ширина двери в точках маски.
  // holeRoomFrac: доля помещения в границе дыры (меньше 0 - дыры не заделываются).
  const SEG_CLEAN = { holeRoomFrac: 0.25, wallSpeckDoor: 1.0, minSides: 3, leakDist: 1.5, speckDoor2: 0.1, wallExt: 1.5, openingSpeck: true };

  // Чистка маски: дыры, протечки наружу, мелкие пятна, лишние проёмы. Возвращает новую маску.
  // Заделанный двор становится помещением: лишний огнетушитель безопаснее пропущенного.
  function cleanSeg(labels, w, h, doorPx, params) {
    const p = Object.assign({}, SEG_CLEAN, params || {});
    const n = w * h;
    const lab = new Uint8Array(labels.subarray ? labels.subarray(0, n) : labels);
    const door = Math.max(3, doorPx || 8);
    const speckA = Math.max(6, Math.round(door * door * p.speckDoor2));
    const ws = segWork(n), ws2 = segWork(n);
    let i, x, y;

    // 0. Пятна помещения убираются до заделки дыр: иначе пятно в поле листа превращает всё поле в помещение.
    mergeSpecks(lab, w, h, 3, speckA, false, 0, undefined, ws);

    // 1. Дыры: области "вне", не достающие до края снимка, с заметной долей помещения в границе, становятся помещением.
    // Область между рамкой листа и зданием граничит со стенами, помещения в её границе почти нет.
    // outside: точки "вне", которые не заделаны (внешний мир для шага 2, включая поле между рамкой и зданием).
    const outside = new Uint8Array(n);
    {
      const out = labelClass(lab, w, h, 0, false, undefined, ws);
      const ids = out.ids;
      const touch = new Uint8Array(out.count + 1);
      const nb = new Int32Array((out.count + 1) * 2); // 0 - соседей-не-"вне", 1 - из них помещение
      for (y = 0; y < h; y++) {
        for (x = 0; x < w; x++) {
          i = y * w + x;
          const c = ids[i];
          if (!c) continue;
          if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touch[c] = 1;
          let v;
          if (x > 0) { v = lab[i - 1]; if (v !== 0 && v < 4) { nb[c * 2] += 1; if (v === 3) nb[c * 2 + 1] += 1; } }
          if (x < w - 1) { v = lab[i + 1]; if (v !== 0 && v < 4) { nb[c * 2] += 1; if (v === 3) nb[c * 2 + 1] += 1; } }
          if (y > 0) { v = lab[i - w]; if (v !== 0 && v < 4) { nb[c * 2] += 1; if (v === 3) nb[c * 2 + 1] += 1; } }
          if (y < h - 1) { v = lab[i + w]; if (v !== 0 && v < 4) { nb[c * 2] += 1; if (v === 3) nb[c * 2 + 1] += 1; } }
        }
      }
      const fill = new Uint8Array(out.count + 1);
      for (let c = 1; c <= out.count; c++) {
        if (!touch[c] && p.holeRoomFrac >= 0 && nb[c * 2 + 1] > 0 && nb[c * 2 + 1] >= p.holeRoomFrac * nb[c * 2]) fill[c] = 1;
      }
      for (i = 0; i < n; i++) {
        const c = ids[i];
        if (!c) continue;
        if (fill[c]) lab[i] = 3;
        else outside[i] = 1;
      }
    }

    // 2. Протечки: помещение должно иметь стену минимум в minSides из 4 сторон (лучи по строке и столбцу).
    // Стеной считаются только крупные куски стены, бумажная фактура и надписи не в счёт.
    // Режутся только такие точки, связанные с внешним миром, и только не зажатые стенами с двух противоположных сторон:
    // помещение со стеной напротив стены (широкое помещение с разрывами, обрезанное краем снимка) остаётся помещением.
    if (p.minSides > 0) {
      const wc = labelClass(lab, w, h, 1, true, undefined, ws);
      const minWall = Math.max(4, Math.round(door * p.wallSpeckDoor));
      const dirs = new Uint8Array(n);
      for (y = 0; y < h; y++) {
        let seen = false;
        const row = y * w;
        for (x = 0; x < w; x++) {
          const c = wc.ids[row + x];
          if (c && wc.sizes[c] >= minWall) seen = true;
          if (seen) dirs[row + x] |= 1;
        }
        seen = false;
        for (x = w - 1; x >= 0; x--) {
          const c = wc.ids[row + x];
          if (c && wc.sizes[c] >= minWall) seen = true;
          if (seen) dirs[row + x] |= 2;
        }
      }
      for (x = 0; x < w; x++) {
        let seen = false;
        for (y = 0; y < h; y++) {
          const c = wc.ids[y * w + x];
          if (c && wc.sizes[c] >= minWall) seen = true;
          if (seen) dirs[y * w + x] |= 4;
        }
        seen = false;
        for (y = h - 1; y >= 0; y--) {
          const c = wc.ids[y * w + x];
          if (c && wc.sizes[c] >= minWall) seen = true;
          if (seen) dirs[y * w + x] |= 8;
        }
      }
      // Расстояние до крупной стены (скос 3-4): у стены разрыв в стене не повод считать помещение протечкой.
      let wd = null;
      if (p.leakDist > 0) {
        wd = new Uint16Array(n);
        const INF = 60000;
        for (i = 0; i < n; i++) wd[i] = (wc.ids[i] && wc.sizes[wc.ids[i]] >= minWall) ? 0 : INF;
        for (y = 0; y < h; y++) {
          for (x = 0; x < w; x++) {
            i = y * w + x;
            let v = wd[i];
            if (x > 0 && wd[i - 1] + 3 < v) v = wd[i - 1] + 3;
            if (y > 0) {
              if (wd[i - w] + 3 < v) v = wd[i - w] + 3;
              if (x > 0 && wd[i - w - 1] + 4 < v) v = wd[i - w - 1] + 4;
              if (x < w - 1 && wd[i - w + 1] + 4 < v) v = wd[i - w + 1] + 4;
            }
            wd[i] = v;
          }
        }
        for (y = h - 1; y >= 0; y--) {
          for (x = w - 1; x >= 0; x--) {
            i = y * w + x;
            let v = wd[i];
            if (x < w - 1 && wd[i + 1] + 3 < v) v = wd[i + 1] + 3;
            if (y < h - 1) {
              if (wd[i + w] + 3 < v) v = wd[i + w] + 3;
              if (x < w - 1 && wd[i + w + 1] + 4 < v) v = wd[i + w + 1] + 4;
              if (x > 0 && wd[i + w - 1] + 4 < v) v = wd[i + w - 1] + 4;
            }
            wd[i] = v;
          }
        }
      }
      const farD = p.leakDist * door * 3;
      const bits = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];
      // cand: помещение или проём без стены с нужного числа сторон и без пары противоположных стен, далеко от стены.
      // Заливка от внешнего мира (4 связности) по cand: отрезается только то, что с ним связано.
      const cand = new Uint8Array(n);
      const stack = ws.stack;
      let sp = 0;
      for (i = 0; i < n; i++) {
        if ((lab[i] === 3 || lab[i] === 2) && bits[dirs[i]] < p.minSides && (dirs[i] & 3) !== 3 && (dirs[i] & 12) !== 12 && (!wd || wd[i] > farD)) cand[i] = 1;
      }
      for (i = 0; i < n; i++) {
        if (!cand[i]) continue;
        x = i % w; y = (i - x) / w;
        if ((x > 0 && outside[i - 1]) || (x < w - 1 && outside[i + 1]) || (y > 0 && outside[i - w]) || (y < h - 1 && outside[i + w])) {
          cand[i] = 2;
          stack[sp++] = i;
        }
      }
      while (sp) {
        const k = stack[--sp];
        lab[k] = 0;
        x = k % w; y = (k - x) / w;
        if (x > 0 && cand[k - 1] === 1) { cand[k - 1] = 2; stack[sp++] = k - 1; }
        if (x < w - 1 && cand[k + 1] === 1) { cand[k + 1] = 2; stack[sp++] = k + 1; }
        if (y > 0 && cand[k - w] === 1) { cand[k - w] = 2; stack[sp++] = k - w; }
        if (y < h - 1 && cand[k + w] === 1) { cand[k + w] = 2; stack[sp++] = k + w; }
      }
    }

    // 3. Мелкие пятна стены, помещения и проёма уходят в соседний класс.
    // Кусок стены, упирающийся в проём (простенок между дверями), считается вместе с проёмом.
    if (p.wallExt > 0) mergeSpecks(lab, w, h, 1, 2, true, p.wallExt * door, 2, ws, ws2);
    mergeSpecks(lab, w, h, 3, speckA, false, 0, undefined, ws);
    if (p.openingSpeck) mergeSpecks(lab, w, h, 2, speckA, false, 0, undefined, ws, ws2);

    // 4. Проём должен упираться в стену с двух противоположных сторон, иначе это не дверь.
    if (p.openingSpeck) {
      const rids = labelClass(lab, w, h, 3, false, undefined, ws2).ids;
      const oc = labelClass(lab, w, h, 2, false, undefined, ws);
      if (oc.count) {
        const side = new Uint8Array(oc.count + 1);
        for (y = 0; y < h; y++) {
          for (x = 0; x < w; x++) {
            i = y * w + x;
            const c = oc.ids[i];
            if (!c) continue;
            if (x > 0 && lab[i - 1] === 1) side[c] |= 1;
            if (x < w - 1 && lab[i + 1] === 1) side[c] |= 2;
            if (y > 0 && lab[i - w] === 1) side[c] |= 4;
            if (y < h - 1 && lab[i + w] === 1) side[c] |= 8;
          }
        }
        const bad = new Uint8Array(oc.count + 1);
        let any = false;
        for (let c = 1; c <= oc.count; c++) {
          if ((side[c] & 3) !== 3 && (side[c] & 12) !== 12) { bad[c] = 1; any = true; }
        }
        if (any) mergeFlagged(lab, w, h, oc.ids, bad, 2, -1, rids);
      }
    }
    return lab;
  }

  // ---------- распознавание по маске классов нейросети (opts.seg) ----------

  // Деление по границам заливки (только путь с нейросетью). На цветных планах коридор и
  // помещения могут отличаться только цветом заливки, без линии: сеть тогда видит одно
  // большое помещение. Берём ровные бледные точки, растим области одного цвета и там, где
  // две крупные области разного цвета разделены щелью до 4 точек, ставим стену. Короткие
  // границы (значки, текст, штриховка) отбрасываются. free/barrier правятся на месте.
  function splitByFill(rgba, w0, h0, w, pad, free, barrier, minPx, minLen) {
    const n0 = w0 * h0;
    if (!rgba || rgba.length < n0 * 4) return 0;
    const FLAT = 12, TOL = 30, DIFF = 30, GAP = 4, PALE_MIN = 170, PALE_CHROMA = 70;
    const flat = new Uint8Array(n0);
    // ровная точка: близка к четырём соседям; бледная: светлая и не насыщенная
    for (let y = 1; y < h0 - 1; y++) {
      for (let x = 1; x < w0 - 1; x++) {
        const i = y * w0 + x, q = i * 4;
        const r = rgba[q], g = rgba[q + 1], b = rgba[q + 2];
        const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
        if (mn < PALE_MIN) continue;
        const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
        if (mx - mn > PALE_CHROMA) continue;
        if (!free[(y + pad) * w + x + pad]) continue;
        let ok = 1;
        for (let k = 0; k < 4 && ok; k++) {
          const j = k === 0 ? q - 4 : k === 1 ? q + 4 : k === 2 ? q - w0 * 4 : q + w0 * 4;
          const d = Math.abs(rgba[j] - r) + Math.abs(rgba[j + 1] - g) + Math.abs(rgba[j + 2] - b);
          if (d > FLAT) ok = 0;
        }
        flat[i] = ok;
      }
    }
    const lab = new Int32Array(n0);
    const stack = new Int32Array(n0);
    const size = [0], mr = [0], mg = [0], mb = [0];
    let cnt = 0;
    for (let s = 0; s < n0; s++) {
      if (!flat[s] || lab[s]) continue;
      cnt++;
      const q0 = s * 4, sr = rgba[q0], sg = rgba[q0 + 1], sb = rgba[q0 + 2];
      let sp = 0, sz = 0, ar = 0, ag = 0, ab = 0;
      stack[sp++] = s; lab[s] = cnt;
      while (sp) {
        const i = stack[--sp], q = i * 4, x = i % w0;
        sz++; ar += rgba[q]; ag += rgba[q + 1]; ab += rgba[q + 2];
        for (let k = 0; k < 4; k++) {
          let j;
          if (k === 0) { if (x === 0) continue; j = i - 1; }
          else if (k === 1) { if (x === w0 - 1) continue; j = i + 1; }
          else if (k === 2) { j = i - w0; if (j < 0) continue; }
          else { j = i + w0; if (j >= n0) continue; }
          if (!flat[j] || lab[j]) continue;
          const t = j * 4;
          if (Math.abs(rgba[t] - sr) + Math.abs(rgba[t + 1] - sg) + Math.abs(rgba[t + 2] - sb) > TOL) continue;
          lab[j] = cnt; stack[sp++] = j;
        }
      }
      size.push(sz); mr.push(ar / sz); mg.push(ag / sz); mb.push(ab / sz);
    }
    if (cnt < 2) return 0;
    const big = new Uint8Array(cnt + 1);
    let nb = 0;
    for (let c = 1; c <= cnt; c++) if (size[c] >= minPx) { big[c] = 1; nb++; }
    if (nb < 2) return 0;
    // Различие считается по цветности (без яркости): серый водяной знак на белом не граница.
    const far = function (a, b) {
      const ua = mr[a] - mb[a], ub = mr[b] - mb[b];
      const va = mg[a] - (mr[a] + mb[a]) / 2, vb = mg[b] - (mr[b] + mb[b]) / 2;
      return Math.abs(ua - ub) + Math.abs(va - vb) >= DIFF;
    };
    const cand = new Uint8Array(n0);
    let any = 0;
    const mark = function (i) { cand[i] = 1; any = 1; };
    // по строкам
    for (let y = 0; y < h0; y++) {
      let lastId = 0, lastX = 0;
      const row = y * w0;
      for (let x = 0; x < w0; x++) {
        const i = row + x;
        if (!free[(y + pad) * w + x + pad]) { lastId = 0; continue; }
        const L = lab[i];
        if (L && big[L]) {
          if (lastId && lastId !== L && x - lastX - 1 <= GAP && far(lastId, L)) {
            for (let k = lastX; k <= x; k++) mark(row + k);
          }
          lastId = L; lastX = x;
        } else if (lastId && x - lastX > GAP) lastId = 0;
      }
    }
    // по столбцам
    const cId = new Int32Array(w0), cY = new Int32Array(w0);
    for (let y = 0; y < h0; y++) {
      for (let x = 0; x < w0; x++) {
        const i = y * w0 + x;
        if (!free[(y + pad) * w + x + pad]) { cId[x] = 0; continue; }
        const L = lab[i];
        if (L && big[L]) {
          const a = cId[x];
          if (a && a !== L && y - cY[x] - 1 <= GAP && far(a, L)) {
            for (let k = cY[x]; k <= y; k++) mark(k * w0 + x);
          }
          cId[x] = L; cY[x] = y;
        } else if (cId[x] && y - cY[x] > GAP) cId[x] = 0;
      }
    }
    if (!any) return 0;
    // оставляем только длинные связные границы
    const seen = new Uint8Array(n0);
    let walls = 0;
    for (let s = 0; s < n0; s++) {
      if (!cand[s] || seen[s]) continue;
      let sp = 0, cntc = 0;
      let bx0 = w0, bx1 = -1, by0 = h0, by1 = -1;
      stack[sp++] = s; seen[s] = 1;
      const list = [];
      while (sp) {
        const i = stack[--sp], x = i % w0, y = (i - x) / w0;
        list.push(i); cntc++;
        if (x < bx0) bx0 = x;
        if (x > bx1) bx1 = x;
        if (y < by0) by0 = y;
        if (y > by1) by1 = y;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h0) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w0) continue;
            const j = yy * w0 + xx;
            if (cand[j] && !seen[j]) { seen[j] = 1; stack[sp++] = j; }
          }
        }
      }
      if (Math.max(bx1 - bx0, by1 - by0) + 1 < minLen) continue;
      for (let k = 0; k < list.length; k++) {
        const i = list[k], x = i % w0, y = (i - x) / w0;
        const o = (y + pad) * w + x + pad;
        free[o] = 0; barrier[o] = 1;
      }
      walls += list.length;
    }
    return walls;
  }

  // Классы (docs/ai.md): 0 - вне здания, 1 - стена, 2 - проем, 3 - помещение, 255 - граница ignore.
  // Стены и проемы разделяют помещения; точки класса 0 никогда не становятся помещениями.
  function findRoomsFromSeg(w0, h0, o, t0, rgba) {
    const seg = o.seg;
    const sw = seg.w | 0;
    const sh = seg.h | 0;
    const n0 = w0 * h0, big = Math.max(w0, h0);
    let scale = o.scale > 0 ? o.scale : 0;
    let segLabels = seg.labels;
    if (o.segClean !== false) {
      const doorPx = (scale ? o.doorM * scale : big * 0.016) * sw / w0;
      segLabels = cleanSeg(segLabels, sw, sh, doorPx, o.segClean);
    }
    const pad = 1;
    const w = w0 + 2 * pad, h = h0 + 2 * pad, n = w * h;
    const free = new Uint8Array(n);
    const barrier = new Uint8Array(n);
    barrier.fill(1);

    // Масштабирование маски классов до рабочего разрешения ближайшим соседом.
    const xMap = new Int32Array(w0);
    for (let x = 0; x < w0; x++) {
      let sx = Math.floor((x + 0.5) * sw / w0);
      if (sx >= sw) sx = sw - 1;
      xMap[x] = sx;
    }
    let roomPx = 0;
    for (let y = 0; y < h0; y++) {
      let sy = Math.floor((y + 0.5) * sh / h0);
      if (sy >= sh) sy = sh - 1;
      const sRow = sy * sw;
      const dRow = (y + pad) * w + pad;
      for (let x = 0; x < w0; x++) {
        if (segLabels[sRow + xMap[x]] === 3) {
          free[dRow + x] = 1;
          barrier[dRow + x] = 0;
          roomPx += 1;
        }
      }
    }

    if (!scale && o.areaM2 > 0 && roomPx > 0) scale = Math.sqrt(roomPx / o.areaM2);
    const rDoor = scale ? o.doorM * scale / 2 : big * 0.008;
    if (rgba && roomPx && o.colorSplit !== false) {
      const minPx0 = scale ? o.minRoomM2 * scale * scale : n0 * 0.0008;
      splitByFill(rgba, w0, h0, w, pad, free, barrier, minPx0, Math.max(scale ? 1.5 * scale : 0, 0.03 * big));
    }
    const modelInfo = seg.model
      ? { version: seg.model.version || null, binSha256: seg.model.binSha256 || null }
      : null;

    if (!roomPx) {
      return {
        w: w0, h: h0, scale: scale, rooms: [], doorPx: rDoor * 2,
        ms: Math.round(now() - t0), engine: 'ai', model: modelInfo
      };
    }

    const dist = edt(barrier, w, h);
    const tau = scale ? Math.max(2, o.tauM * scale) : Math.max(2, big * 0.002);
    const parts = segment(free, dist, w, h, tau, o.openRatio);
    const label = parts.labels;
    const K = parts.count;

    const cnt = new Float64Array(K + 1), x0 = new Int32Array(K + 1).fill(w), y0 = new Int32Array(K + 1).fill(h);
    const x1 = new Int32Array(K + 1).fill(-1), y1 = new Int32Array(K + 1).fill(-1);
    const first = new Int32Array(K + 1).fill(-1), best = new Float64Array(K + 1).fill(-1), bestI = new Int32Array(K + 1);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x, L = label[i];
        if (!L) continue;
        if (first[L] < 0) first[L] = i;
        cnt[L] += 1;
        if (x < x0[L]) x0[L] = x;
        if (x > x1[L]) x1[L] = x;
        if (y < y0[L]) y0[L] = y;
        if (y > y1[L]) y1[L] = y;
        if (dist[i] > best[L]) { best[L] = dist[i]; bestI[L] = i; }
      }
    }

    const minPx = scale ? o.minRoomM2 * scale * scale : n0 * 0.0008;
    const eps = Math.max(1, scale ? 0.15 * scale : big * 0.002);
    const halfW = scale ? o.minWideM * scale / 2 : big * 0.003, halfW2 = halfW * halfW;
    const rooms = [];
    for (let L = 1; L <= K; L++) {
      if (cnt[L] < minPx || best[L] < halfW2) continue;
      const poly = simplify(trace(label, w, h, L, first[L]), eps).map(function (p) { return [p[0] + 0.5 - pad, p[1] + 0.5 - pad]; });
      const lx = bestI[L] % w, ly = (bestI[L] - lx) / w;
      rooms.push({
        px: cnt[L], area: scale ? round1(cnt[L] / (scale * scale)) : 0,
        bbox: [x0[L] - pad, y0[L] - pad, x1[L] + 1 - pad, y1[L] + 1 - pad], lx: lx + 0.5 - pad, ly: ly + 0.5 - pad, poly: poly
      });
    }

    const row = Math.max(1, h0 * 0.05);
    rooms.sort(function (a, b) { return (Math.round(a.bbox[1] / row) - Math.round(b.bbox[1] / row)) || (a.bbox[0] - b.bbox[0]); });
    rooms.forEach(function (r, i) { r.id = i + 1; });
    return {
      w: w0, h: h0, scale: scale, rooms: rooms, doorPx: rDoor * 2,
      ms: Math.round(now() - t0), engine: 'ai', model: modelInfo
    };
  }

  // ---------- главное ----------

  // rgba — Uint8ClampedArray (w × h × 4). options.scale — точек на метр (если известен);
  // options.areaM2 — общая площадь этажа, если масштаб неизвестен: тогда масштаб для
  // первого прохода оценивается по габариту здания на картинке (около 85 % габарита —
  // помещения), а точный подбирается по найденным помещениям (scaleFromArea).
  function findRooms(rgba, w0, h0, options) {
    const t0 = now();
    const o = Object.assign({}, DEFAULTS, options || {});
    if (o.seg && o.seg.labels && o.seg.w > 0 && o.seg.h > 0) {
      return findRoomsFromSeg(w0, h0, o, t0, rgba);
    }
    const n0 = w0 * h0, big = Math.max(w0, h0);
    let scale = o.scale > 0 ? o.scale : 0;
    const ink0 = inkMask(rgba, w0, h0);
    removeSmall(ink0, w0, h0, Math.max(6, Math.round(big * 0.015)));

    // Белые поля вокруг картинки: план, обрезанный впритык к стенам (скриншот, скан без полей),
    // обрабатывается как план с полями. Без них улица не обходит здание, а помещение с выходом
    // наружу сливается с полоской у края и выбрасывается. Пороги ниже считаются от исходной картинки.
    const pad = Math.ceil(Math.max(2 * o.outM * scale, big * 0.06)) + 2;
    const w = w0 + 2 * pad, h = h0 + 2 * pad, n = w * h;
    const ink = new Uint8Array(n);
    for (let y = 0; y < h0; y++) ink.set(ink0.subarray(y * w0, (y + 1) * w0), (y + pad) * w + pad);

    // Стены здания — крупные тёмные линии. Надписи, линейка, условные обозначения и
    // рамка листа улицу не загораживают. Рамка — линия у всех четырёх краёв картинки, середина
    // внутри неё пустая (штамп и легенда жмутся к краям). Стены плана, обрезанного впритык, тоже
    // доходят до краёв, но перегородки проходят и через середину: это здание, а не рамка.
    const parts = components(ink, w, h, true), keep = new Uint8Array(parts.count + 1);
    const frame = new Uint8Array(parts.count + 1), middle = new Float64Array(parts.count + 1);
    const mx = w0 * 0.03, my = h0 * 0.03;
    for (let k = 1; k <= parts.count; k++) {
      const f = parts.info[k];
      if (f.x0 <= pad + mx && f.y0 <= pad + my && f.x1 >= pad + w0 - 1 - mx && f.y1 >= pad + h0 - 1 - my) frame[k] = 2;
    }
    for (let i = 0; i < n; i++) {
      const k = parts.labels[i];
      if (!k || frame[k] !== 2) continue;
      const f = parts.info[k], x = i % w, y = (i - x) / w, ix = (f.x1 - f.x0) * 0.2, iy = (f.y1 - f.y0) * 0.2;
      if (x > f.x0 + ix && x < f.x1 - ix && y > f.y0 + iy && y < f.y1 - iy) middle[k] += 1;
    }
    for (let k = 1; k <= parts.count; k++) if (frame[k] === 2) frame[k] = middle[k] < 0.1 * parts.info[k].n ? 1 : 0;
    const nearAll = function (k) { return frame[k] === 1; };
    let largest = 0;
    for (let k = 1; k <= parts.count; k++) if (!nearAll(k) && parts.info[k].n > largest) largest = parts.info[k].n;
    const shell = new Uint8Array(n);
    let sx0 = w, sy0 = h, sx1 = -1, sy1 = -1;
    for (let k = 1; k <= parts.count; k++) {
      const f = parts.info[k];
      if (nearAll(k) || f.n < largest * 0.2) continue;
      keep[k] = 1;
      sx0 = Math.min(sx0, f.x0); sy0 = Math.min(sy0, f.y0); sx1 = Math.max(sx1, f.x1); sy1 = Math.max(sy1, f.y1);
    }
    for (let i = 0; i < n; i++) if (ink[i] && keep[parts.labels[i]]) shell[i] = 1;
    if (!scale && o.areaM2 > 0 && sx1 > sx0 && sy1 > sy0) scale = Math.sqrt((sx1 - sx0 + 1) * (sy1 - sy0 + 1) * 0.85 / o.areaM2);
    // без масштаба пороги берутся от размера картинки
    const rDoor = scale ? o.doorM * scale / 2 : big * 0.008;
    const rOut = scale ? o.outM * scale : big * 0.02;
    const distShell = edt(shell, w, h);

    // Препятствия — стены. Отдельно стоящие мелкие предметы (мебель, колонна, значок, надпись),
    // не связанные со стенами здания, стенами не считаются: их площадь — площадь помещения.
    // Но кусок стены между дверями, отделённый от остальных стен просветом в точку-другую,
    // и прямая перегородка — стены: такой кусок почти касается стен здания или вытянут в линию.
    const floatMax = scale ? o.furnitureM * scale : big * 0.04;
    const nearShell = new Float64Array(parts.count + 1).fill(INF);
    for (let i = 0; i < n; i++) {
      if (!ink[i] || keep[parts.labels[i]]) continue;
      const k = parts.labels[i];
      if (distShell[i] < nearShell[k]) nearShell[k] = distShell[i];
    }
    const wallish = new Uint8Array(parts.count + 1);
    for (let k = 1; k <= parts.count; k++) {
      const f = parts.info[k], a = f.x1 - f.x0 + 1, b = f.y1 - f.y0 + 1;
      wallish[k] = !nearAll(k) && (keep[k] || Math.max(a, b) >= floatMax || nearShell[k] <= 2.25 || Math.max(a, b) >= 6 * Math.min(a, b)) ? 1 : 0;
    }
    const obst = new Uint8Array(n), foreign = new Uint8Array(parts.count + 1);
    for (let i = 0; i < n; i++) if (ink[i] && wallish[parts.labels[i]]) obst[i] = 1;
    // Улицу останавливают не только основные стены, но и остальные: наружная стена, разорванная
    // окнами и выходами на отдельные куски (на планах эвакуации её часто рисуют другим цветом),
    // тоже замыкает коридор. Место, замкнутое только остальными линиями, остаётся внутри, если
    // почти со всех сторон закрыто (openPockets): карман между стеной и размерной линией или
    // надписью открыт к улице широко. И кроме кусков, которые замыкают больше своего, чем места
    // у основных стен (схема-ориентир, рамки легенды): щель между схемой и зданием — не помещение.
    // Область — связное через проёмы место внутри стен; atMain — область примыкает к основным стенам.
    const rOut2 = rOut * rOut, street0 = streetMask(shell, w, h, rOut2, distShell);
    const distObst = edt(obst, w, h);
    let street = streetMask(obst, w, h, rOut2, distObst);
    openPockets(street, street0, obst, w, h);
    const inside = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (!obst[i] && !street[i]) inside[i] = 1;
    const reg = components(inside, w, h, false), R = reg.count, atMain = new Uint8Array(R + 1);
    for (let i = 0; i < n; i++) if (reg.labels[i] && distShell[i] <= 4) atMain[reg.labels[i]] = 1;
    {
      const seen = new Set(), last = new Int32Array(parts.count + 1), inA = new Float64Array(parts.count + 1), outA = new Float64Array(parts.count + 1);
      for (let i = 0; i < n; i++) {
        if (!obst[i] || shell[i]) continue;
        const k = parts.labels[i], x = i % w;
        for (let s = 0; s < 4; s++) {
          let j;
          if (s === 0) { if (x === 0) continue; j = i - 1; } else if (s === 1) { if (x === w - 1) continue; j = i + 1; } else if (s === 2) { if (i < w) continue; j = i - w; } else { if (i >= n - w) continue; j = i + w; }
          const r = reg.labels[j];
          if (!r || r === last[k]) continue;
          last[k] = r;
          if (seen.has(k * (R + 1) + r)) continue;
          seen.add(k * (R + 1) + r);
          if (atMain[r]) inA[k] += reg.info[r].n; else outA[k] += reg.info[r].n;
        }
      }
      // улицу пересчитывать, только если такой кусок примыкает к месту у основных стен
      let any = false;
      for (let k = 1; k <= parts.count; k++) {
        if (!wallish[k] || keep[k] || outA[k] <= inA[k]) continue;
        foreign[k] = 1;
        if (inA[k] > 0) any = true;
      }
      if (any) {
        const bar = new Uint8Array(n);
        for (let i = 0; i < n; i++) if (obst[i] && !foreign[parts.labels[i]]) bar[i] = 1;
        street = streetMask(bar, w, h, rOut2, null);
        openPockets(street, street0, bar, w, h);
        for (let i = 0; i < n; i++) if (obst[i]) street[i] = 0;
      }
    }

    const dist = dropThin(obst, w, h, scale ? Math.min(3, o.hairM * scale) : 0) ? edt(obst, w, h) : distObst;

    // помещения по глубине (segment), затем мебель у стен присоединяется к своим помещениям
    const free = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (!obst[i] && !street[i]) free[i] = 1;
    const tau = scale ? Math.max(2, o.tauM * scale) : Math.max(2, big * 0.002);
    const seg = segment(free, dist, w, h, tau, o.openRatio);
    const label = seg.labels;
    const reach = scale ? Math.max(2, Math.round(o.thinM * scale)) : 2;
    absorbFurniture(label, seg.count, obst, street, w, h, reach, scale ? o.furnitureM2 * scale * scale : n0 * 0.01);

    // сведения о помещениях
    const K = seg.count;
    const cnt = new Float64Array(K + 1), x0 = new Int32Array(K + 1).fill(w), y0 = new Int32Array(K + 1).fill(h);
    const x1 = new Int32Array(K + 1).fill(-1), y1 = new Int32Array(K + 1).fill(-1), edge = new Uint8Array(K + 1), inMain = new Uint8Array(K + 1);
    const first = new Int32Array(K + 1).fill(-1), best = new Float64Array(K + 1).fill(-1), bestI = new Int32Array(K + 1);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x, L = label[i];
        if (!L) continue;
        if (first[L] < 0) first[L] = i;
        cnt[L] += 1;
        if (x < x0[L]) x0[L] = x;
        if (x > x1[L]) x1[L] = x;
        if (y < y0[L]) y0[L] = y;
        if (y > y1[L]) y1[L] = y;
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1) edge[L] = 1;
        if (dist[i] > best[L]) { best[L] = dist[i]; bestI[L] = i; }
        const r = reg.labels[i];
        if (r && atMain[r]) inMain[L] = 1;
      }
    }
    const minPx = scale ? o.minRoomM2 * scale * scale : n0 * 0.0008;
    const eps = Math.max(1, scale ? 0.15 * scale : big * 0.002);
    // Рамка здания: основные стены и крупные куски других стен (наружная стена, разорванная окнами).
    let bx0 = sx0, by0 = sy0, bx1 = sx1, by1 = sy1;
    for (let k = 1; k <= parts.count; k++) {
      const f = parts.info[k];
      if (!wallish[k] || keep[k] || foreign[k] || f.n < largest * 0.05) continue;
      bx0 = Math.min(bx0, f.x0); by0 = Math.min(by0, f.y0); bx1 = Math.max(bx1, f.x1); by1 = Math.max(by1, f.y1);
    }
    // кандидаты: не у края картинки, не меньше ниши, не уже minWideM, в области у основных стен,
    // внутри рамки здания
    const halfW = scale ? o.minWideM * scale / 2 : big * 0.003, halfW2 = halfW * halfW;
    const cand = [];
    for (let L = 1; L <= K; L++) {
      if (edge[L] || cnt[L] < minPx || best[L] < halfW2 || !inMain[L]) continue;
      const lx = bestI[L] % w, ly = (bestI[L] - lx) / w;
      if (lx < bx0 || lx > bx1 || ly < by0 || ly > by1) continue;
      cand.push(L);
    }
    // область, рамка которой охватывает все остальные, — поле вокруг здания (например, внутри рамки листа)
    const surrounds = function (L) {
      let ux0 = w, uy0 = h, ux1 = -1, uy1 = -1, others = 0;
      cand.forEach(function (M) {
        if (M === L) return;
        others += 1;
        ux0 = Math.min(ux0, x0[M]); uy0 = Math.min(uy0, y0[M]); ux1 = Math.max(ux1, x1[M]); uy1 = Math.max(uy1, y1[M]);
      });
      return others >= 3 && x0[L] <= ux0 && y0[L] <= uy0 && x1[L] >= ux1 && y1[L] >= uy1;
    };
    const rooms = [];
    cand.forEach(function (L) {
      if (surrounds(L)) return;
      // координаты — в точках исходной картинки, без полей
      const poly = simplify(trace(label, w, h, L, first[L]), eps).map(function (p) { return [p[0] + 0.5 - pad, p[1] + 0.5 - pad]; });
      const lx = bestI[L] % w, ly = (bestI[L] - lx) / w;
      rooms.push({
        px: cnt[L], area: scale ? round1(cnt[L] / (scale * scale)) : 0,
        bbox: [x0[L] - pad, y0[L] - pad, x1[L] + 1 - pad, y1[L] + 1 - pad], lx: lx + 0.5 - pad, ly: ly + 0.5 - pad, poly: poly
      });
    });
    // порядок чтения: ряд за рядом, слева направо
    const row = Math.max(1, h0 * 0.05);
    rooms.sort(function (a, b) { return (Math.round(a.bbox[1] / row) - Math.round(b.bbox[1] / row)) || (a.bbox[0] - b.bbox[0]); });
    rooms.forEach(function (r, i) { r.id = i + 1; });
    return { w: w0, h: h0, scale: scale, rooms: rooms, doorPx: rDoor * 2, ms: Math.round(now() - t0), engine: 'rules', model: null };
  }

  // Масштаб по общей площади этажа: сумма площадей найденных помещений = areaM2.
  function scaleFromArea(rooms, areaM2) {
    const px = rooms.reduce(function (s, r) { return s + r.px; }, 0);
    return px > 0 && areaM2 > 0 ? Math.sqrt(px / areaM2) : 0;
  }

  // Пороги сверки найденной площади с площадью этажа по техпаспорту: найденные помещения
  // не включают стены (как и площадь этажа в техпаспорте), ошибка площади на синтетических
  // планах стенда составляет от 2 до 3 %, поэтому допуск 10 % оставляет запас на погрешность
  // чертежа и ловит пропущенные помещения (например, 77 % на плане мечети).
  const AREA_RATIO_MIN = 0.9;
  const AREA_RATIO_MAX = 1.1;

  // Сверка найденной площади помещений с площадью этажа по техпаспорту.
  function checkFloorArea(foundM2, floorM2) {
    if (typeof foundM2 !== 'number' || typeof floorM2 !== 'number' || !isFinite(foundM2) || !isFinite(floorM2) || foundM2 <= 0 || floorM2 <= 0) {
      return null;
    }
    const ratio = foundM2 / floorM2;
    return { ratio: ratio, low: ratio < AREA_RATIO_MIN, high: ratio > AREA_RATIO_MAX };
  }

  // Площади помещений в м² с точностью 0,1, сумма которых равна округлённой общей площади
  // (метод наибольших остатков). При округлении каждой площади отдельно сумма по списку
  // расходится с общей площадью на 0,1–0,5 м², и итог этажа не совпадает с введённым.
  function roundAreas(rooms, scale) {
    const s2 = scale * scale;
    const exact = rooms.map(function (r) { return r.px / s2 * 10; });
    const out = exact.map(function (x) { return Math.floor(x + 1e-9); });
    let rest = Math.round(exact.reduce(function (a, b) { return a + b; }, 0)) - out.reduce(function (a, b) { return a + b; }, 0);
    const order = exact.map(function (x, i) { return i; })
      .sort(function (a, b) { return (exact[b] - out[b]) - (exact[a] - out[a]) || a - b; });
    for (let k = 0; k < order.length && rest > 0; k++, rest--) out[order[k]] += 1;
    return out.map(function (x) { return x / 10; });
  }

  // Масштаб по отрезку известной длины.
  function scaleFromLength(a, b, meters) {
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return d > 0 && meters > 0 ? d / meters : 0;
  }

  // Похоже на коридор: вытянутое и узкое.
  // Сумма маски в окне (2r+1) x (2r+1), окно обрезается краем снимка. Два прохода по строкам и столбцам.
  function boxSum(m, w, h, r, tmp, out) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let s = 0;
      for (let x = 0; x <= r && x < w; x++) s += m[row + x];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = s;
        const add = x + r + 1, sub = x - r;
        if (add < w) s += m[row + add];
        if (sub >= 0) s -= m[row + sub];
      }
    }
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let y = 0; y <= r && y < h; y++) s += tmp[y * w + x];
      for (let y = 0; y < h; y++) {
        out[y * w + x] = s;
        const add = y + r + 1, sub = y - r;
        if (add < h) s += tmp[add * w + x];
        if (sub >= 0) s -= tmp[sub * w + x];
      }
    }
    return out;
  }

  // Пути эвакуации на плане рисуют зелёным, стены чёрным. Без цвета сеть путает пунктир пути вдоль коридора
  // с пунктиром стен между дверями и режет коридор. Перед сетью тонкие насыщенно-зелёные штрихи (линии,
  // стрелки, подписи) заменяются цветом соседей; заливки (толстое зелёное) остаются. Возвращает новый
  // массив RGBA или исходный, если таких штрихов нет.
  function stripRouteInk(rgba, w, h) {
    const n = w * h;
    const green = new Uint8Array(n);
    let ng = 0;
    for (let i = 0; i < n; i++) {
      const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
      if (g < 50 || g < r || g < b) continue;
      const d = g - (r < b ? r : b);
      if (d === 0 || d < g * 0.35) continue;
      const hue = 60 * (2 + (b - r) / d);
      if (hue >= 80 && hue <= 170) { green[i] = 1; ng++; }
    }
    if (!ng) return rgba;
    const rad = Math.max(2, Math.round(Math.max(w, h) / 256));
    const full = (2 * rad + 1) * (2 * rad + 1);
    const tmp = new Uint16Array(n), cnt = new Uint16Array(n);
    boxSum(green, w, h, rad, tmp, cnt);
    // толстое зелёное: всё окно зелёное; тонкое: зелёное, рядом с которым нет толстого
    const core = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (green[i] && cnt[i] === full) core[i] = 1;
    boxSum(core, w, h, rad, tmp, cnt);
    let todo = [];
    const known = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (green[i] && cnt[i] === 0) todo.push(i); else known[i] = 1;
    }
    if (!todo.length) return rgba;
    const out = new Uint8ClampedArray(rgba);
    // заполнение слоями от краёв штриха: среднее известных соседей (8-связность)
    for (let pass = 0; pass < 64 && todo.length; pass++) {
      const next = [], done = [];
      for (let k = 0; k < todo.length; k++) {
        const i = todo[k], x = i % w, y = (i - x) / w;
        let sr = 0, sg = 0, sb = 0, c = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if ((dx === 0 && dy === 0) || xx < 0 || xx >= w) continue;
            const j = yy * w + xx;
            if (!known[j]) continue;
            sr += out[j * 4]; sg += out[j * 4 + 1]; sb += out[j * 4 + 2]; c++;
          }
        }
        if (c) done.push(i, sr / c, sg / c, sb / c); else next.push(i);
      }
      if (!done.length) break;
      for (let k = 0; k < done.length; k += 4) {
        const i = done[k];
        out[i * 4] = done[k + 1]; out[i * 4 + 1] = done[k + 2]; out[i * 4 + 2] = done[k + 3];
        known[i] = 1;
      }
      todo = next;
    }
    for (let k = 0; k < todo.length; k++) {
      const i = todo[k];
      out[i * 4] = 255; out[i * 4 + 1] = 255; out[i * 4 + 2] = 255;
    }
    return out;
  }

  // ---------- распознавание с нейросетью ----------

  // Маленький снимок (скриншот плана с сайта или из документа, длинная сторона меньше 900 точек)
  // перед сетью увеличивается вдвое, а сеть получает 768 точек вместо 512: иначе перегородки
  // толщиной в одну точку пропадают на входе сети и соседние помещения сливаются.
  // Планы стенда не меньше 983 точек, для них ничего не меняется.
  const SMALL_SIDE = 900, SMALL_K = 2, SMALL_NET = 768;

  // Билинейное увеличение RGBA вдвое по центрам точек.
  function upscale2(rgba, w, h) {
    const W = w * 2, H = h * 2, out = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) {
      let sy = (y + 0.5) / 2 - 0.5;
      if (sy < 0) sy = 0;
      if (sy > h - 1) sy = h - 1;
      const y0 = Math.floor(sy), y1 = y0 + 1 < h ? y0 + 1 : y0, fy = sy - y0;
      for (let x = 0; x < W; x++) {
        let sx = (x + 0.5) / 2 - 0.5;
        if (sx < 0) sx = 0;
        if (sx > w - 1) sx = w - 1;
        const x0 = Math.floor(sx), x1 = x0 + 1 < w ? x0 + 1 : x0, fx = sx - x0;
        const a = (y0 * w + x0) * 4, b = (y0 * w + x1) * 4, c = (y1 * w + x0) * 4, d = (y1 * w + x1) * 4, o = (y * W + x) * 4;
        for (let ch = 0; ch < 4; ch++) {
          const top = rgba[a + ch] + (rgba[b + ch] - rgba[a + ch]) * fx;
          const bot = rgba[c + ch] + (rgba[d + ch] - rgba[c + ch]) * fx;
          out[o + ch] = top + (bot - top) * fy;
        }
      }
    }
    return out;
  }

  // Результат по увеличенному снимку в координатах исходного: площади в м² не меняются,
  // масштаб (точек на метр), точки и контуры делятся на k.
  function unscaleResult(out, k) {
    out.w = Math.round(out.w / k);
    out.h = Math.round(out.h / k);
    out.scale = out.scale / k;
    out.doorPx = out.doorPx / k;
    out.rooms.forEach(function (r) {
      r.px = Math.round(r.px / (k * k));
      r.bbox = r.bbox.map(function (v) { return v / k; });
      r.lx = r.lx / k;
      r.ly = r.ly / k;
      r.poly = r.poly.map(function (p) { return [p[0] / k, p[1] / k]; });
    });
    out.upscaled = k;
    return out;
  }

  // Распознавание с нейросетью: зелёные пути эвакуации убираются, маленький снимок
  // увеличивается, сеть размечает классы, помещения находятся по разметке.
  // NN: модуль FireNN, model: результат FireNN.load. Результат в координатах исходного снимка.
  function findRoomsAi(NN, model, rgba, w, h, options) {
    const o = options || {};
    let img = stripRouteInk(rgba, w, h), W = w, H = h, k = 1;
    if (Math.max(w, h) < SMALL_SIDE) {
      img = upscale2(img, w, h);
      W = w * SMALL_K;
      H = h * SMALL_K;
      k = SMALL_K;
    }
    const saved = model.input;
    if (k > 1) model.input = Object.assign({}, saved, { size: Math.max(saved.size || 512, SMALL_NET) });
    let seg;
    try {
      seg = NN.run(model, img, W, H);
    } finally {
      model.input = saved;
    }
    const opts = Object.assign({}, o, {
      seg: { labels: seg.labels, w: seg.w, h: seg.h, model: { version: model.version || null, binSha256: model.binSha256 || null } }
    });
    if (k > 1 && o.scale > 0) opts.scale = o.scale * k;
    const out = findRooms(img, W, H, opts);
    out.nnMs = seg.ms;
    return k > 1 ? unscaleResult(out, k) : out;
  }

  function looksLikeCorridor(room, scale) {
    const bw = room.bbox[2] - room.bbox[0], bh = room.bbox[3] - room.bbox[1];
    const long = Math.max(bw, bh), short = Math.min(bw, bh);
    return short > 0 && long / short >= 3.5 && (!scale || short / scale <= 4.5);
  }

  return {
    DEFAULTS: DEFAULTS, findRooms: findRooms, scaleFromArea: scaleFromArea, checkFloorArea: checkFloorArea, scaleFromLength: scaleFromLength,
    roundAreas: roundAreas, looksLikeCorridor: looksLikeCorridor, stripRouteInk: stripRouteInk, findRoomsAi: findRoomsAi,
    SMALL_SIDE: SMALL_SIDE, _upscale2: upscale2,
    // для тестов
    cleanSeg: cleanSeg, _inkMask: inkMask, _edt: edt, _components: components
  };
}));
