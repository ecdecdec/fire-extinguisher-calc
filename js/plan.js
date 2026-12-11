/*
 * Схема этажа: помещения как прямоугольники в масштабе, огнетушители как точки,
 * проверка расстояния до огнетушителя (Прил. 3, п. 4) и перечень нарушений.
 *
 * Чистые функции без доступа к DOM: один и тот же код работает в интерфейсе,
 * в PDF-отчёте и в тестах Node.
 *
 * Как это устроено:
 *   — схема строится сама по введённым помещениям. Если заданы длина и ширина,
 *     прямоугольник точный; если только площадь — условный (approx);
 *   — огнетушитель привязан к помещению: ключ «id помещения:номер копии» и
 *     положение внутри него в долях (u, v). Помещения можно двигать и менять —
 *     огнетушители остаются на своих местах в них;
 *   — расстояние считается по прямой, без учёта стен и дверей (то же допущение,
 *     что и в расчёте п. 4). Фактический путь обхода может быть длиннее;
 *   — отмеченное на схеме — это фактическое наличие. Расстановку «по нормам»
 *     (propose) программа строит отдельно и с фактом не смешивает;
 *   — если план этажа загружен картинкой (floor.blueprint), помещения, найденные
 *     на нём, стоят на своих местах настоящими контурами (poly, в метрах) и не
 *     двигаются; расстояния и расстановка считаются по этим контурам;
 *   — кроме огнетушителей на схеме отмечают пожарные краны, кнопки пожарной
 *     сигнализации, телефоны, пожарные щиты и эвакуационные выходы (как на плане
 *     эвакуации, ППБ РК прил. 2). Они рисуются знаками (signs.js), но в подсчёт
 *     огнетушителей и в проверку расстояния не входят.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./norms.js'), require('./engine.js'), require('./signs.js'), require('./texts-kk.js'));
  else root.FirePlan = factory(root.FireNorms, root.FireEngine, root.FireSigns, root.FireTextsKk);
}(typeof self !== 'undefined' ? self : this, function (N, E, S, KK) {
  'use strict';

  function isKk(lang) { return lang === 'kk' && !!KK; }

  const MAX_RECTS = 150;   // больше помещений на одном этаже на схеме не рисуется
  const MAX_CELLS = 3000;  // на столько клеток делится этаж при проверке расстояния
  const INSET = 0.4;       // м от стены до огнетушителя в расчётной расстановке
  const WALL_TOL = 0.15;   // м, допуск от контура помещения до общей стены при поиске соседей
  const EPS = 1e-6;

  // 8 светлых приглушённых тонов без красного и зелёного (контраст с текстом подписи не ниже 4,5:1).
  const ROOM_COLORS = [
    '#c4daf6', '#f6eab0', '#d9d1f5', '#f0d5b2',
    '#b8e7e9', '#ebd0ea', '#e2ddd0', '#cad4e0'
  ];

  const num = E.toNumber;
  function round(x, d) { const k = Math.pow(10, d); return Math.round(x * k) / k; }
  function clamp01(x) { const n = Number(x); return isFinite(n) ? Math.min(1, Math.max(0, n)) : 0.5; }
  function fmt(x) { return E.fmt(x); }

  // ---------- помещения как прямоугольники ----------

  // Размер прямоугольника: по длине и ширине, иначе условный по площади.
  // Коридор без размеров рисуется полосой шириной 2 м.
  // Помещение без площади в расчёт не входит — нет его и на схеме.
  function sizeOf(room) {
    const L = num(room.length), W = num(room.width), S = num(room.area);
    if (!(S > 0)) return null;
    if (L > 0 && W > 0) return { w: Math.max(L, W), h: Math.min(L, W), approx: false };
    if (room.purpose === 'corridor' && S >= 8) return { w: S / 2, h: 2, approx: true };
    const w = Math.sqrt(S * 1.5);
    return { w: w, h: S / w, approx: true };
  }

  // Загруженный план этажа: { img, w, h, scale (точек на метр), rooms: [{ id, poly, bbox, lx, ly }] } в точках картинки.
  function blueprintOf(floor) {
    const bp = floor && floor.blueprint;
    return bp && bp.scale > 0 && Array.isArray(bp.rooms) ? bp : null;
  }

  // Каждая копия помещения (строка с количеством) — отдельный прямоугольник.
  // Помещение с загруженного плана — его настоящий контур на своём месте.
  function instances(floor, building, floorIndex, lang) {
    const kk = isKk(lang);
    const list = [];
    let skipped = 0, nextNo = 1;
    const bp = blueprintOf(floor), shapes = {};
    if (bp) bp.rooms.forEach(function (g) { shapes[g.id] = g; });
    ((floor && floor.rooms) || []).forEach(function (r, ri) {
      const size = sizeOf(r);
      if (!size) return;
      const t5 = N.TABLE5[r.t5] ? r.t5 : '';
      const category = t5 ? 'PUB' : (N.CATEGORIES[r.category] ? r.category : 'PUB');
      const id = r.id || ('r' + (floorIndex || 0) + '_' + ri);
      const name = (r.name || '').trim() || (r.fallbackName || '').trim() || (kk ? KK.engine.defaultRoom(ri + 1) : ('Помещение ' + (ri + 1)));
      const copies = E.countOf(r);
      const shape = bp && r.bp !== undefined && r.bp !== null ? shapes[r.bp] : null;
      for (let i = 0; i < copies; i++) {
        if (list.length >= MAX_RECTS) { skipped += 1; continue; }
        const roomNo = shape && i === 0 && shape.id ? shape.id : nextNo;
        if (roomNo >= nextNo) nextNo = roomNo + 1;
        const item = {
          key: id + ':' + i, roomId: id, idx: i, copies: copies, name: name,
          no: roomNo,
          area: num(r.area),
          w: size.w, h: size.h, approx: size.approx,
          corridor: r.purpose === 'corridor',
          sensitive: !t5 && !!(r.sensitive || r.electronics),
          limit: E.distanceLimit(category, building || { kind: 'public' }).m,
          // помещение категории Д менее 100 м² допускается не оснащать (п. 6) — расстояние не проверяется
          check: !(!t5 && category === 'CD' && num(r.area) < 100)
        };
        if (shape && i === 0) {
          const s = bp.scale;
          item.poly = shape.poly.map(function (p) { return [p[0] / s, p[1] / s]; });
          item.x = shape.bbox[0] / s;
          item.y = shape.bbox[1] / s;
          item.w = (shape.bbox[2] - shape.bbox[0]) / s;
          item.h = (shape.bbox[3] - shape.bbox[1]) / s;
          item.lx = shape.lx / s;
          item.ly = shape.ly / s;
          item.fixed = true;
          item.approx = false;
        }
        list.push(item);
      }
    });
    return { list: list, skipped: skipped };
  }

  // Точка внутри многоугольника (чётность пересечений).
  function inPoly(poly, x, y) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function contains(r, x, y) {
    if (x < r.x || x > r.x + r.w || y < r.y || y > r.y + r.h) return false;
    return r.poly ? inPoly(r.poly, x, y) : true;
  }

  function bbox(rects) {
    if (!rects.length) return { x0: 0, y0: 0, x1: 0, y1: 0, w: 0, h: 0 };
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    rects.forEach(function (r) {
      x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y);
      x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.h);
    });
    return { x0: x0, y0: y0, x1: x1, y1: y1, w: x1 - x0, h: y1 - y0 };
  }

  // Расположение по умолчанию. Если на этаже есть коридор, помещения встают по
  // обе стороны от него; иначе — рядами.
  function autoLayout(list, rowsOnly) {
    const out = {};
    if (!list.length) return out;
    let spine = null;
    if (!rowsOnly) list.forEach(function (r) { if (r.corridor && (!spine || r.w > spine.w)) spine = r; });
    if (spine && list.length > 1) {
      out[spine.key] = [0, 0];
      let top = 0, bottom = 0;
      list.forEach(function (r) {
        if (r === spine) return;
        if (top <= bottom) { out[r.key] = [top, -r.h]; top += r.w; }
        else { out[r.key] = [bottom, spine.h]; bottom += r.w; }
      });
      return out;
    }
    let total = 0, maxW = 0;
    list.forEach(function (r) { total += r.w * r.h; maxW = Math.max(maxW, r.w); });
    const target = Math.max(maxW, Math.sqrt(total * 1.8));
    let x = 0, y = 0, rowH = 0;
    list.forEach(function (r) {
      if (x > 0 && x + r.w > target + EPS) { x = 0; y += rowH; rowH = 0; }
      out[r.key] = [x, y];
      x += r.w;
      rowH = Math.max(rowH, r.h);
    });
    return out;
  }

  // pos — расположение, заданное пользователем ({ ключ: [x, y] }), или null.
  // Помещения, добавленные после того как схему начали двигать, встают рядом ниже.
  // Помещения с загруженного плана (fixed) стоят на своих местах; добавленные
  // вручную встают под планом.
  function layout(list, pos) {
    const anyFixed = list.some(function (r) { return r.fixed; });
    const auto = pos || anyFixed ? null : autoLayout(list);
    const placed = {}, loose = [];
    list.forEach(function (r) {
      const p = r.fixed ? [r.x, r.y] : (pos ? pos[r.key] : (auto ? auto[r.key] : null));
      if (p && isFinite(p[0]) && isFinite(p[1])) placed[r.key] = [Number(p[0]), Number(p[1])]; else loose.push(r);
    });
    if (loose.length) {
      const b = bbox(list.filter(function (r) { return placed[r.key]; }).map(function (r) {
        return { x: placed[r.key][0], y: placed[r.key][1], w: r.w, h: r.h };
      }));
      const gap = b.w > 0 ? 1 : 0;
      const sub = autoLayout(loose, true);
      loose.forEach(function (r) { placed[r.key] = [b.x0 + sub[r.key][0], b.y1 + gap + sub[r.key][1]]; });
    }
    const out = list.map(function (r) { return Object.assign({}, r, { x: placed[r.key][0], y: placed[r.key][1] }); });
    colorRooms(out);
    return out;
  }

  // Многоугольник помещения и его рамка для поиска общих стен.
  function polyOf(r) {
    if (r && Array.isArray(r.poly) && r.poly.length >= 3) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < r.poly.length; i++) {
        const p = r.poly[i];
        if (p[0] < x0) x0 = p[0];
        if (p[0] > x1) x1 = p[0];
        if (p[1] < y0) y0 = p[1];
        if (p[1] > y1) y1 = p[1];
      }
      return { poly: r.poly, x0: x0, y0: y0, x1: x1, y1: y1 };
    }
    const x = Number(r && r.x) || 0, y = Number(r && r.y) || 0;
    const w = Number(r && r.w) || 0, h = Number(r && r.h) || 0;
    return {
      poly: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]],
      x0: x, y0: y, x1: x + w, y1: y + h
    };
  }

  // Длина общего участка границы двух многоугольников в пределах расстояния maxGap.
  // Соприкосновение только углом имеет нулевую длину и соседством не считается.
  function sharedBorderLen(pa, pb, maxGap) {
    let shared = 0;
    for (let i = 0; i < pa.length; i++) {
      const a1 = pa[i], a2 = pa[(i + 1) % pa.length];
      const dx = a2[0] - a1[0], dy = a2[1] - a1[1], la = Math.hypot(dx, dy);
      if (la <= EPS) continue;
      const ux = dx / la, uy = dy / la, nx = -uy, ny = ux;
      for (let j = 0; j < pb.length; j++) {
        const b1 = pb[j], b2 = pb[(j + 1) % pb.length];
        const bx = b2[0] - b1[0], by = b2[1] - b1[1], lb = Math.hypot(bx, by);
        if (lb <= EPS) continue;
        const dot = (bx * ux + by * uy) / lb;
        if (Math.abs(dot) < 0.75) continue;
        const t1 = (b1[0] - a1[0]) * ux + (b1[1] - a1[1]) * uy;
        const t2 = (b2[0] - a1[0]) * ux + (b2[1] - a1[1]) * uy;
        const s0 = Math.max(0, Math.min(t1, t2)), s1 = Math.min(la, Math.max(t1, t2));
        if (s1 - s0 <= EPS || Math.abs(t2 - t1) <= EPS) continue;
        const d1 = (b1[0] - a1[0]) * nx + (b1[1] - a1[1]) * ny;
        const d2 = (b2[0] - a1[0]) * nx + (b2[1] - a1[1]) * ny;
        const h0 = d1 + (s0 - t1) / (t2 - t1) * (d2 - d1);
        const h1 = d1 + (s1 - t1) / (t2 - t1) * (d2 - d1);
        const lo = Math.min(h0, h1), hi = Math.max(h0, h1);
        if (lo > maxGap || hi < -maxGap) continue;
        const frac = hi - lo <= EPS ? 1 : (Math.min(hi, maxGap) - Math.max(lo, -maxGap)) / (hi - lo);
        if (frac > 0) shared += (s1 - s0) * frac;
      }
    }
    return shared;
  }

  // Жадная раскраска графа соседства помещений: помещения с общей стеной получают разные цвета.
  // tol: допуск (м) от контура до стены; между двумя контурами через стену на плане до 2 * tol.
  function colorRooms(rects, tol) {
    const n = Array.isArray(rects) ? rects.length : 0;
    if (!n) return [];
    const t = typeof tol === 'number' && isFinite(tol) && tol >= 0 ? tol : WALL_TOL;
    const maxGap = t * 2;
    const minLen = Math.min(0.15, Math.max(0.05, t));
    const geom = rects.map(polyOf);
    const adj = [];
    for (let i = 0; i < n; i++) adj.push([]);
    for (let i = 0; i < n; i++) {
      const a = geom[i];
      for (let j = i + 1; j < n; j++) {
        const b = geom[j];
        if (a.x1 + maxGap < b.x0 || b.x1 + maxGap < a.x0 || a.y1 + maxGap < b.y0 || b.y1 + maxGap < a.y0) continue;
        if (sharedBorderLen(a.poly, b.poly, maxGap) >= minLen || sharedBorderLen(b.poly, a.poly, maxGap) >= minLen) {
          adj[i].push(j);
          adj[j].push(i);
        }
      }
    }
    // Порядок smallest-last: вершины с меньшей степенью убираются первыми, а раскрашиваются последними.
    // Так коридор или кольцо с множеством соседей красится первым, а у каждого помещения при раскраске
    // занято не более 5 цветов из 8.
    const deg = adj.map(function (a) { return a.length; });
    const gone = new Uint8Array(n);
    const order = new Int32Array(n);
    for (let step = n - 1; step >= 0; step--) {
      let pick = -1;
      for (let i = n - 1; i >= 0; i--) {
        if (gone[i]) continue;
        if (pick < 0 || deg[i] < deg[pick] || (deg[i] === deg[pick] && adj[i].length < adj[pick].length)) pick = i;
      }
      gone[pick] = 1;
      order[step] = pick;
      for (let k = 0; k < adj[pick].length; k++) {
        const nb = adj[pick][k];
        if (!gone[nb]) deg[nb] -= 1;
      }
    }
    const C = ROOM_COLORS.length;
    const assigned = new Int32Array(n).fill(-1);
    const used = new Int32Array(C);
    for (let s = 0; s < n; s++) {
      const u = order[s];
      const forbid = new Int32Array(C);
      const hop2 = new Int32Array(C);
      for (let k = 0; k < adj[u].length; k++) {
        const v = adj[u][k], cv = assigned[v];
        if (cv >= 0) forbid[cv] += 1;
        for (let m = 0; m < adj[v].length; m++) {
          const w = adj[v][m], cw = assigned[w];
          if (w !== u && cw >= 0) hop2[cw] += 1;
        }
      }
      let best = 0;
      for (let c = 1; c < C; c++) {
        const better = forbid[c] !== forbid[best] ? forbid[c] < forbid[best]
          : (hop2[c] > 0) !== (hop2[best] > 0) ? hop2[c] === 0
            : used[c] !== used[best] ? used[c] < used[best]
              : c < best;
        if (better) best = c;
      }
      assigned[u] = best;
      used[best] += 1;
    }
    const out = [];
    for (let i = 0; i < n; i++) {
      const color = ROOM_COLORS[assigned[i]];
      rects[i].color = color;
      out.push(color);
    }
    return out;
  }

  function freeze(rects) {
    const pos = {};
    rects.forEach(function (r) { pos[r.key] = [round(r.x, 2), round(r.y, 2)]; });
    return pos;
  }

  // Верхнее помещение под точкой.
  function at(rects, x, y) {
    for (let i = rects.length - 1; i >= 0; i--) if (contains(rects[i], x, y)) return rects[i];
    return null;
  }

  // Куда встанет помещение после перетаскивания: прилипает к стенам соседей,
  // иначе — к сетке 0,5 м.
  function snap(rects, key, x, y) {
    const me = rects.filter(function (r) { return r.key === key; })[0];
    if (!me) return [x, y];
    const T = 0.75;
    let nx = Math.round(x * 2) / 2, ny = Math.round(y * 2) / 2, bx = T, by = T;
    rects.forEach(function (o) {
      if (o.key === key) return;
      if (y < o.y + o.h + T && y + me.h > o.y - T) {
        [o.x + o.w, o.x - me.w, o.x, o.x + o.w - me.w].forEach(function (c) { const d = Math.abs(x - c); if (d < bx) { bx = d; nx = c; } });
      }
      if (x < o.x + o.w + T && x + me.w > o.x - T) {
        [o.y + o.h, o.y - me.h, o.y, o.y + o.h - me.h].forEach(function (c) { const d = Math.abs(y - c); if (d < by) { by = d; ny = c; } });
      }
    });
    return [round(nx, 2), round(ny, 2)];
  }

  // ---------- огнетушители и другие отметки на схеме ----------

  // Метки → точки с координатами. Метки удалённых помещений пропускаются.
  // isExt — огнетушитель (остальное — пожарный кран, кнопка, выход и т. п.).
  function resolve(rects, ext) {
    const by = {};
    rects.forEach(function (r) { by[r.key] = r; });
    const out = [];
    (Array.isArray(ext) ? ext : []).forEach(function (e, i) {
      const r = e && by[e.k];
      if (!r) return;
      const u = clamp01(e.u), v = clamp01(e.v), t = S.typeOf(e.t);
      out.push({
        id: e.id || ('e' + i), k: e.k, u: u, v: v, t: t, isExt: S.isExt(t), code: e.code || '', extra: !!e.extra,
        x: r.x + u * r.w, y: r.y + v * r.h, rect: r
      });
    });
    return out;
  }

  function extOnly(pts) { return pts.filter(function (p) { return p.isExt; }); }

  // Отметки, которые не огнетушители (выходы, краны…): они есть и на схеме «по нормам».
  function objectsOf(ext) {
    return (Array.isArray(ext) ? ext : []).filter(function (e) { return e && !S.isExt(e.t); });
  }

  // ---------- проверка расстояния ----------

  // Клетки помещений; у контура с плана — только клетки, центр которых внутри него.
  function cellsOf(rects) {
    let area = 0;
    rects.forEach(function (r) { if (r.check) area += r.w * r.h; });
    const s = Math.max(1, Math.sqrt(area / MAX_CELLS));
    const cells = [];
    rects.forEach(function (r) {
      if (!r.check) return;
      const nx = Math.max(1, Math.round(r.w / s)), ny = Math.max(1, Math.round(r.h / s));
      const cw = r.w / nx, ch = r.h / ny;
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const x0 = r.x + i * cw, y0 = r.y + j * ch;
          if (r.poly && !inPoly(r.poly, x0 + cw / 2, y0 + ch / 2)) continue;
          cells.push({ r: r, i: i, j: j, x0: x0, y0: y0, x1: x0 + cw, y1: y0 + ch, lim2: r.limit * r.limit, done: false });
        }
      }
    });
    return cells;
  }

  // Квадрат расстояния от точки до самого дальнего угла клетки: клетка в норме,
  // если вся лежит в пределах расстояния от одного огнетушителя.
  function reach2(px, py, c) {
    const dx = Math.max(Math.abs(px - c.x0), Math.abs(px - c.x1));
    const dy = Math.max(Math.abs(py - c.y0), Math.abs(py - c.y1));
    return dx * dx + dy * dy;
  }

  // per[ключ помещения] = { area, bad, far, runs } — runs: полосы вне нормы для рисования.
  function coverage(rects, pts) {
    const cells = cellsOf(rects);
    const per = {};
    let total = 0, bad = 0, last = null;
    cells.forEach(function (c) {
      const a = (c.x1 - c.x0) * (c.y1 - c.y0);
      let best = Infinity;
      for (let k = 0; k < pts.length; k++) {
        const d = reach2(pts[k].x, pts[k].y, c);
        if (d < best) best = d;
      }
      const p = per[c.r.key] || (per[c.r.key] = { area: 0, bad: 0, far: 0, runs: [] });
      p.area += a;
      total += a;
      if (best <= c.lim2 + EPS) { last = null; return; }
      p.bad += a;
      bad += a;
      p.far = Math.max(p.far, Math.sqrt(best));
      if (last && last.r === c.r && last.j === c.j && last.i === c.i - 1) last.run.w += c.x1 - c.x0;
      else p.runs.push((last = { r: c.r, j: c.j, i: c.i, run: { x: c.x0, y: c.y0, w: c.x1 - c.x0, h: c.y1 - c.y0 } }).run);
      if (last) last.i = c.i;
    });
    return { total: total, bad: bad, share: total > 0 ? bad / total : 0, per: per };
  }

  // ---------- расстановка по нормам ----------

  // Места вдоль стен контура с плана: на каждой стене через шаг gap, отступ внутрь INSET.
  function polyCandidates(r, perWall, gap, out) {
    const P = r.poly;
    for (let k = 0; k < P.length; k++) {
      const a = P[k], b = P[(k + 1) % P.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 0.6) continue;
      const nx = -(b[1] - a[1]) / len, ny = (b[0] - a[0]) / len, cnt = Math.min(perWall, Math.max(1, Math.round(len / gap)));
      for (let t = 0; t < cnt; t++) {
        const f = (t + 0.5) / cnt, px = a[0] + (b[0] - a[0]) * f, py = a[1] + (b[1] - a[1]) * f;
        if (inPoly(P, px + nx * INSET, py + ny * INSET)) out.push({ rect: r, x: px + nx * INSET, y: py + ny * INSET });
        else if (inPoly(P, px - nx * INSET, py - ny * INSET)) out.push({ rect: r, x: px - nx * INSET, y: py - ny * INSET });
      }
    }
    if (Math.min(r.w, r.h) > r.limit) {
      const gx = Math.ceil(r.w / (1.4 * r.limit)), gy = Math.ceil(r.h / (1.4 * r.limit));
      for (let i = 0; i < gx; i++) for (let j = 0; j < gy; j++) {
        const x = r.x + r.w * (i + 0.5) / gx, y = r.y + r.h * (j + 0.5) / gy;
        if (inPoly(P, x, y)) out.push({ rect: r, x: x, y: y });
      }
    }
  }

  // Возможные места: вдоль стен, а в помещениях глубже предельного расстояния — ещё и в глубине (на колоннах).
  function candidates(rects, perWall) {
    const out = [];
    rects.forEach(function (r) {
      const ix = Math.min(INSET, r.w / 2), iy = Math.min(INSET, r.h / 2);
      const gap = Math.max(1.5, r.limit / 8); // шаг мест вдоль стены
      if (r.poly) { polyCandidates(r, perWall, gap, out); return; }
      const nx = Math.min(perWall, Math.max(1, Math.round(r.w / gap))), ny = Math.min(perWall, Math.max(1, Math.round(r.h / gap)));
      for (let i = 0; i < nx; i++) {
        const x = r.x + r.w * (i + 0.5) / nx;
        out.push({ rect: r, x: x, y: r.y + iy }, { rect: r, x: x, y: r.y + r.h - iy });
      }
      for (let j = 0; j < ny; j++) {
        const y = r.y + r.h * (j + 0.5) / ny;
        out.push({ rect: r, x: r.x + ix, y: y }, { rect: r, x: r.x + r.w - ix, y: y });
      }
      if (Math.min(r.w, r.h) > r.limit) {
        const gx = Math.ceil(r.w / (1.4 * r.limit)), gy = Math.ceil(r.h / (1.4 * r.limit));
        for (let i = 0; i < gx; i++) for (let j = 0; j < gy; j++) out.push({ rect: r, x: r.x + r.w * (i + 0.5) / gx, y: r.y + r.h * (j + 0.5) / gy });
      }
    });
    return out;
  }

  function segDist(px, py, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / len2)) : 0;
    return Math.hypot(px - a[0] - t * dx, py - a[1] - t * dy);
  }

  // Расстояние от места до ближайшего коридора: огнетушитель в помещении ставят
  // у выхода из него (п. 12), а выход обычно в коридор. В самом коридоре — 0.
  function toCorridor(c, corridors) {
    if (c.rect.corridor || !corridors.length) return 0;
    let best = Infinity;
    corridors.forEach(function (r) {
      if (r.poly) {
        for (let k = 0; k < r.poly.length; k++) best = Math.min(best, segDist(c.x, c.y, r.poly[k], r.poly[(k + 1) % r.poly.length]));
      } else {
        best = Math.min(best, Math.hypot(Math.max(r.x - c.x, 0, c.x - r.x - r.w), Math.max(r.y - c.y, 0, c.y - r.y - r.h)));
      }
    });
    return best;
  }

  // Следующее место. Берётся первая ещё не закрытая клетка и среди мест, которые
  // до неё достают, — то, что закрывает больше всего клеток (так помещение
  // проходится от края к краю без лишних огнетушителей). Место в коридоре ценится
  // выше: огнетушители ставят на путях эвакуации (п. 12).
  // Когда всё уже закрыто, а по количеству нужны ещё огнетушители: в коридоре (если он
  // есть) — самое дальнее от занятых мест, так они расходятся по коридору равномерно;
  // в помещении — у середины стены не ближе 2/3 наибольшего расстояния, а не в дальнем углу.
  // При равенстве: дальше от занятых, ближе к коридору (там выход), ближе к середине помещения.
  function pickBest(cands, cells, placed, corridors) {
    corridors = corridors || [];
    let pool = cands, open = false;
    for (let k = 0; k < cells.length; k++) {
      const anchor = cells[k];
      if (anchor.done) continue;
      open = true;
      const reachIt = cands.filter(function (c) { return reach2(c.x, c.y, anchor) <= anchor.lim2 + EPS; });
      if (reachIt.length) { pool = reachIt; break; }
    }
    const inCorridor = !open && pool.some(function (c) { return c.rect.corridor; });
    // расстояние до ближайшего занятого места с точностью до 10 см, чтобы почти равные места решала следующая примета
    const far = pool.map(function (c) {
      let d = Infinity;
      for (let k = 0; k < placed.length; k++) d = Math.min(d, Math.hypot(placed[k].x - c.x, placed[k].y - c.y));
      return Math.round(d * 10) / 10;
    });
    let cut = -1;
    if (!open && !inCorridor && placed.length) cut = 0.66 * Math.max.apply(null, far.filter(isFinite).concat([0]));
    let best = null, bestGain = -1, bestFar = -1, bestDoor = Infinity, bestMid = Infinity;
    pool.forEach(function (c, i) {
      let gain = 0;
      if (open) {
        for (let k = 0; k < cells.length; k++) {
          if (!cells[k].done && reach2(c.x, c.y, cells[k]) <= cells[k].lim2 + EPS) gain += 1;
        }
        if (c.rect.corridor) gain *= 1.25;
      } else if (inCorridor && c.rect.corridor) gain = 1;
      const away = cut >= 0 ? (far[i] >= cut ? 1 : 0) : far[i];
      const door = Math.round(toCorridor(c, corridors) * 10) / 10;
      const mx = c.x - (c.rect.x + c.rect.w / 2), my = c.y - (c.rect.y + c.rect.h / 2);
      const mid = mx * mx + my * my;
      const better = gain !== bestGain ? gain > bestGain
        : away !== bestFar ? away > bestFar
          : door !== bestDoor ? door < bestDoor
            : mid < bestMid;
      if (better) { best = c; bestGain = gain; bestFar = away; bestDoor = door; bestMid = mid; }
    });
    return best ? { c: best, gain: open ? bestGain : 0 } : null;
  }

  // Расстановка по результату расчёта этажа: столько и таких огнетушителей,
  // сколько требует норма, в своих помещениях; затем, если по расстоянию остались
  // непокрытые места, — дополнительные (extra).
  function propose(rects, floorResult) {
    if (!rects.length) return [];
    const cells = cellsOf(rects);
    const perWall = rects.length > 60 ? 2 : 40;
    const corridors = rects.filter(function (r) { return r.corridor; });
    const placed = [];
    function put(c, t, code, extra) {
      placed.push({ x: c.x, y: c.y, rect: c.rect, t: t, code: code, extra: extra });
      cells.forEach(function (cell) { if (!cell.done && reach2(c.x, c.y, cell) <= cell.lim2 + EPS) cell.done = true; });
    }
    ((floorResult && floorResult.units) || []).forEach(function (u) {
      const ids = {};
      u.rooms.forEach(function (r) { ids[r.id] = true; });
      u.lines.forEach(function (l) {
        if (l.kind !== 'portable') return;
        const t = l.agent === 'powder' ? 'op' : (l.agent === 'co2' ? 'ou' : 'x');
        let pool;
        if (u.kind === 'floorMin') {
          // общий огнетушитель этажа: в коридоре, если он есть; порошковый — не в помещении с электроникой
          pool = rects.filter(function (r) { return t !== 'op' || !r.sensitive; });
          const corridors = pool.filter(function (r) { return r.corridor; });
          if (corridors.length) pool = corridors;
        } else {
          pool = rects.filter(function (r) { return ids[r.roomId]; });
          // несколько небольших помещений одним расчётом (п. 7): общий огнетушитель можно
          // поставить в коридоре рядом с ними; помещения с электроникой — только у себя
          const sensitive = pool.length > 0 && pool.every(function (r) { return r.sensitive; });
          if (pool.length > 1 && !sensitive) corridors.forEach(function (r) { if (pool.indexOf(r) < 0) pool.push(r); });
        }
        if (!pool.length) return;
        const cands = candidates(pool, perWall);
        const own = cells.filter(function (c) { return pool.indexOf(c.r) >= 0; });
        for (let i = 0; i < Math.min(l.count, 80); i++) {
          // разносятся друг от друга огнетушители своих помещений, чужие не учитываются
          const b = pickBest(cands, own, placed.filter(function (p) { return pool.indexOf(p.rect) >= 0; }), corridors);
          if (!b) break;
          put(b.c, t, l.code, false);
        }
      });
    });
    const all = candidates(rects.filter(function (r) { return r.check; }), perWall);
    for (let extra = 0; extra < 40 && cells.some(function (c) { return !c.done; }); extra++) {
      const b = pickBest(all, cells, placed, corridors);
      if (!b || b.gain <= 0) break;
      put(b.c, b.c.rect.sensitive ? 'ou' : 'op', '', true);
    }
    return placed.map(function (p) {
      return { k: p.rect.key, u: round((p.x - p.rect.x) / p.rect.w, 3), v: round((p.y - p.rect.y) / p.rect.h, 3), t: p.t, code: p.code, extra: p.extra };
    });
  }

  // ---------- сцена этажа и перечень нарушений ----------

  function limitsText(rects) {
    const set = {};
    rects.forEach(function (r) { if (r.check) set[r.limit] = true; });
    const list = Object.keys(set).map(Number).sort(function (a, b) { return a - b; });
    return list.length ? list.join(', ') + ' м' : '';
  }

  // Поле зрения схемы с отступом. Очень вытянутая схема (длинный коридор)
  // дополняется полями, чтобы на экране не превращаться в узкую полоску.
  function view(box) {
    const pad = Math.max(1, Math.max(box.w, box.h) * 0.04);
    const v = { x: box.x0 - pad, y: box.y0 - pad, w: box.w + 2 * pad, h: box.h + 2 * pad };
    if (v.w > 4 * v.h) { const h = v.w / 4; v.y -= (h - v.h) / 2; v.h = h; }
    if (v.h > 1.4 * v.w) { const w = v.h / 1.4; v.x -= (w - v.w) / 2; v.w = w; }
    return v;
  }

  // Схемы для отчёта: этажи, где схему открывали или что-то отметили.
  // fact — как есть (если отмечено), want — расстановка по расчёту.
  function schemes(input, result, au) {
    const out = [];
    au.floors.forEach(function (fa, i) {
      const plan = input.floors[i] && input.floors[i].plan;
      if (!fa.rects.length || !(fa.hasMarks || (plan && plan.open))) return;
      out.push({ name: fa.name, fact: fa.hasMarks ? fa : null, want: wantScene(fa.rects, result.floors[i], plan && plan.ext) });
    });
    return out;
  }

  // Расстановка по расчёту; выходы, краны и прочие отмеченные предметы показываются и на ней.
  function wantScene(rects, floorResult, ext) {
    return scene(rects, propose(rects, floorResult).concat(objectsOf(ext)));
  }

  function scene(rects, ext) {
    if (rects.length && !rects[0].color) colorRooms(rects);
    const pts = resolve(rects, ext);
    return { rects: rects, ext: pts, cover: coverage(rects, extOnly(pts)), box: bbox(rects), limits: limitsText(rects) };
  }

  // Полосы «дальше нормы» для рисования. Пока на схеме не отмечено ни одного
  // огнетушителя, факт неизвестен — красным ничего не закрашивается.
  function gaps(sc) {
    const out = [];
    if (!sc.ext.some(function (e) { return e.isExt; })) return out;
    Object.keys(sc.cover.per).forEach(function (key) { sc.cover.per[key].runs.forEach(function (r) { out.push(r); }); });
    return out;
  }

  // Сколько чего на схеме: огнетушители по типам и прочие отметки по видам (items: { pk: 2, exit: 1 }).
  function tally(sc) {
    let op = 0, ou = 0, other = 0;
    const items = {};
    sc.ext.forEach(function (e) {
      if (e.t === 'op') op += 1;
      else if (e.t === 'ou') ou += 1;
      else if (e.isExt) other += 1;
      else items[e.t] = (items[e.t] || 0) + 1;
    });
    return { op: op, ou: ou, other: other, items: items };
  }

  // Виды знаков на схемах (для условных обозначений), в порядке S.ORDER.
  function kindsOf(scenes) {
    const seen = {};
    scenes.forEach(function (sc) { if (sc) sc.ext.forEach(function (e) { seen[e.t] = true; }); });
    return S.ORDER.filter(function (t) { return seen[t]; });
  }

  // Проверка объекта: по каждому этажу схема с отмеченными огнетушителями,
  // нарушения и рекомендации. level: 'bad' (нарушение), 'warn' (проверить на месте),
  // 'note' (рекомендация, не является нарушением).
  function audit(input, result, options) {
    const lang = (options && options.lang) || (result && result.options && result.options.lang) || 'ru';
    const kk = isKk(lang);
    const capRe = kk ? /^[А-ЯЁӘҒҚҢӨҰҮҺІ][а-яёәғқңөұүһі]/ : /^[А-ЯЁ][а-яё]/;
    const out = { floors: [], findings: [], checked: 0, total: 0, status: 'none' };
    const building = result.building;
    ((input && input.floors) || []).forEach(function (floor, fi) {
      const fr = result.floors[fi];
      if (!fr) return;
      const inst = instances(floor, building, fi, lang);
      const rects = layout(inst.list, floor.plan && floor.plan.pos);
      const fa = scene(rects, floor.plan && floor.plan.ext);
      fa.id = fr.id;
      fa.name = fr.name;
      fa.skipped = inst.skipped;
      // marked — отмечен хотя бы один огнетушитель (факт известен); hasMarks — отмечено хоть что-то
      fa.marked = fa.ext.some(function (e) { return e.isExt; });
      fa.hasMarks = fa.ext.length > 0;
      fa.findings = [];
      // f: level: 'bad' (нарушение), 'warn' (проверить на месте) или 'note' (рекомендация, не нарушение);
      // kind: 'deficit', 'powder', 'distance';
      // what: что выявлено; place: где («Серверная», «Офисы» (2 из 4)), пусто для этажа в целом;
      // text: то и другое одной фразой; action: что сделать; room: помещение, если запись относится к нему.
      function add(level, what, ref, extra) {
        const place = (extra && extra.place) || '';
        const text = place ? place + ': ' + (capRe.test(what) ? what.charAt(0).toLowerCase() + what.slice(1) : what) : what;
        const f = Object.assign({ level: level, floorId: fr.id, floor: fr.name, text: text, what: what, place: place, ref: ref, kind: '', action: '', room: '' }, extra || {});
        fa.findings.push(f);
        out.findings.push(f);
      }
      // типы огнетушителей одного вида, которые расчёт требует на этаже: «(ОП-5)»
      function codesOf(agent) {
        const set = {};
        fr.units.forEach(function (u) { u.lines.forEach(function (l) { if (l.kind === 'portable' && l.agent === agent) set[l.code] = true; }); });
        const list = Object.keys(set);
        return list.length ? ' (' + list.join(kk ? KK.plan.codesOr : ' или ') + ')' : '';
      }
      if (fr.units.length) out.total += 1;

      // количество — по сверке расчёта с фактом
      if (fr.check) {
        out.checked += 1;
        const c = fr.check;
        // минимум на этаж: в общественном здании — п. 5; в остальных он применён по параметру расчёта
        const min = fr.units.filter(function (u) { return u.kind === 'floorMin'; })[0];
        const ref = kk
          ? (!min ? KK.REFS.app3p3 : (min.byRules ? KK.REFS.app3p3p5 : KK.REFS.app3p3opt))
          : (!min ? 'Прил. 3, п. 3' : (min.byRules ? 'Прил. 3, п. 3 и п. 5' : 'Прил. 3, п. 3; минимум на этаж: параметр расчёта'));
        if (c.deficitOP > 0) {
          add('bad', kk
            ? KK.plan.deficitOPWhat(c.installedOP, c.requiredOP)
            : ('Недостаточно порошковых огнетушителей (ОП): установлено ' + c.installedOP + ' из ' + c.requiredOP + ' ' + E.plural(c.requiredOP, 'требуемого', 'требуемых', 'требуемых') + '.'),
          ref, {
            kind: 'deficit',
            action: kk
              ? KK.plan.deficitOPAction(c.deficitOP, codesOf('powder'))
              : ('Установить ещё ' + c.deficitOP + ' ' + E.plural(c.deficitOP, 'порошковый огнетушитель', 'порошковых огнетушителя', 'порошковых огнетушителей') + codesOf('powder'))
          });
        }
        if (c.deficitOU > 0) {
          add('bad', kk
            ? KK.plan.deficitOUWhat(c.installedOU, c.requiredOU)
            : ('Недостаточно углекислотных огнетушителей (ОУ): установлено ' + c.installedOU + ' из ' + c.requiredOU + ' ' + E.plural(c.requiredOU, 'требуемого', 'требуемых', 'требуемых') + '.'),
          ref, {
            kind: 'deficit',
            action: kk
              ? KK.plan.deficitOUAction(c.deficitOU, codesOf('co2'))
              : ('Установить ещё ' + c.deficitOU + ' ' + E.plural(c.deficitOU, 'углекислотный огнетушитель', 'углекислотных огнетушителя', 'углекислотных огнетушителей') + codesOf('co2'))
          });
        }
      }

      // порошковый в помещении с электроникой
      const seen = {};
      fa.ext.forEach(function (e) {
        if (e.t !== 'op' || !e.rect.sensitive || seen[e.rect.roomId]) return;
        const unit = fr.units.filter(function (u) { return u.rooms.some(function (r) { return r.id === e.rect.roomId; }); })[0];
        // если по табл. 1 для этого помещения порошковый нужен (углекислотный не закрывает класс пожара), рекомендация не выводится
        if (unit && unit.lines.some(function (l) { return l.agent === 'powder'; })) return;
        seen[e.rect.roomId] = true;
        add('note',
          kk ? KK.plan.powderSensitiveWhat : 'Установлен порошковый огнетушитель в помещении с электронным оборудованием.',
          kk ? KK.REFS.app3p9 : 'Прил. 3, п. 9',
          {
            kind: 'powder', room: e.rect.name, place: '«' + e.rect.name + '»',
            action: kk ? KK.plan.powderSensitiveAction : 'Рекомендуется заменить порошковый огнетушитель углекислотным (ОУ)'
          });
      });

      // расстояние до огнетушителя — только если на схеме что-то отмечено
      if (fa.marked) {
        const byRoom = {}, order = [];
        rects.forEach(function (r) {
          const p = fa.cover.per[r.key];
          if (!p || !(p.bad > 0)) return;
          let g = byRoom[r.roomId];
          if (!g) { g = byRoom[r.roomId] = { name: r.name, limit: r.limit, approx: r.approx, copies: r.copies, area: 0, bad: 0, far: 0, n: 0 }; order.push(r.roomId); }
          g.area += p.area; g.bad += p.bad; g.far = Math.max(g.far, p.far); g.n += 1;
        });
        order.forEach(function (id) {
          const g = byRoom[id];
          const pct = Math.max(1, Math.round(100 * g.bad / g.area));
          const farText = fmt(Math.ceil(g.far * 10) / 10);
          add(g.approx ? 'warn' : 'bad',
            kk
              ? KK.plan.distanceWhat(farText, g.limit, pct, g.approx)
              : ('Расстояние до ближайшего огнетушителя достигает ' + farText + ' м при норме не более ' + g.limit + ' м, вне нормы ' + pct + ' % площади.' +
                (g.approx ? ' Размеры помещения не заданы, оценка приблизительная.' : '')),
            kk ? KK.REFS.app3p4 : 'Прил. 3, п. 4', {
              kind: 'distance', room: g.name,
              place: kk ? KK.plan.distancePlace(g.name, g.n, g.copies) : ('«' + g.name + '»' + (g.copies > 1 ? ' (' + g.n + ' из ' + g.copies + ')' : '')),
              action: kk
                ? KK.plan.distanceAction(g.limit, g.approx)
                : (g.approx
                  ? 'Проверить на месте расстояние до огнетушителя (не более ' + g.limit + ' м)'
                  : 'Установить дополнительный огнетушитель или переместить имеющийся, чтобы расстояние не превышало ' + g.limit + ' м')
            });
        });
      }
      out.floors.push(fa);
    });
    if (out.findings.some(function (f) { return f.level === 'bad'; })) out.status = 'bad';
    else if (out.checked > 0) out.status = 'ok';
    return out;
  }

  // ---------- рисунок схемы для PDF ----------

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // Оценка ширины строки в шрифте Tinos (с небольшим запасом, чтобы текст не выходил за стену).
  function textWidth(str, fs) {
    let em = 0;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charAt(i);
      if (' .,;:!ilIІі1()-–'.indexOf(ch) >= 0) em += 0.33;
      else if ('ЖМФШЩЫЮWMжмфшщыюwm'.indexOf(ch) >= 0) em += 0.78;
      else if (/[A-ZА-ЯЁӘҒҚҢӨҰҮҺ]/.test(ch)) em += 0.68;
      else em += 0.54;
    }
    return em * fs * 1.06;
  }

  // Перенос названия на две строки по пробелам (слова не разрываются).
  function splitTwoLines(name) {
    const words = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (words.length < 2) return null;
    let best = null, bestW = Infinity;
    for (let i = 1; i < words.length; i++) {
      const a = words.slice(0, i).join(' ');
      const b = words.slice(i).join(' ');
      const w = Math.max(textWidth(a, 1), textWidth(b, 1));
      if (w < bestW) { bestW = w; best = [a, b]; }
    }
    return best;
  }

  function boxesOverlap(a, b) {
    return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
  }

  function signBoxAt(sx, sy, t) {
    const half = SIGN_PT / 2;
    const badge = !!S.item(t).badge;
    return {
      x0: sx - half - 1,
      y0: sy - half - 1,
      x1: sx + (badge ? SIGN_PT * 0.76 : half) + 1,
      y1: sy + (badge ? SIGN_PT * 0.76 : half) + 1
    };
  }

  // Рисунок, как в служебном документе: шрифт отчёта (Tinos), чёрные контуры, места дальше
  // нормы — серым. Цветные только знаки, как требует ГОСТ 12.4.026-2015: огнетушитель —
  // красный знак F04 с буквой типа (П — порошковый, У — углекислотный), пожарный кран,
  // кнопка, телефон, щит — красные знаки, эвакуационный выход — зелёный.
  // sc: сцена этажа (scene); width, maxHeight: в пунктах.
  // Возвращает { svg, width, height, rooms } (rooms: помещения, подписанные номером).
  function svg(sc, width, maxHeight) {
    const FONT = 'Tinos';
    const FS_STEPS = [6.5, 6.0, 5.5, 5.0, 4.5];
    const v = view(sc.box);
    let W = width, k = W / v.w;
    if (v.h * k > maxHeight) { k = maxHeight / v.h; W = v.w * k; }
    const H = v.h * k;
    function X(x) { return round((x - v.x) * k, 2); }
    function Y(y) { return round((y - v.y) * k, 2); }
    function Len(d) { return round(d * k, 2); }
    const p = [];
    p.push('<svg xmlns="http://www.w3.org/2000/svg" width="' + round(W, 2) + '" height="' + round(H, 2) + '" viewBox="0 0 ' + round(W, 2) + ' ' + round(H, 2) + '">');
    sc.rects.forEach(function (r) {
      const fill = '" fill="' + (r.sensitive ? '#eeeeee' : '#ffffff') + '" stroke="#000000" stroke-width="0.6"' + (r.approx ? ' stroke-dasharray="3 2"' : '') + '/>';
      if (r.poly) p.push('<polygon points="' + r.poly.map(function (q) { return X(q[0]) + ',' + Y(q[1]); }).join(' ') + fill);
      else p.push('<rect x="' + X(r.x) + '" y="' + Y(r.y) + '" width="' + Len(r.w) + '" height="' + Len(r.h) + fill);
    });
    gaps(sc).forEach(function (u) {
      p.push('<rect x="' + X(u.x) + '" y="' + Y(u.y) + '" width="' + Len(u.w) + '" height="' + Len(u.h) + '" fill="#000000" fill-opacity="0.22"/>');
    });

    // Позиции знаков в координатах рисунка (при пересечении с подписью знак можно сдвинуть внутри помещения).
    const marks = sc.ext.filter(function (e) { return !e.isExt; }).concat(extOnly(sc.ext)).map(function (e) {
      return { e: e, sx: X(e.x), sy: Y(e.y) };
    });

    function signBoxes(skipMark) {
      const out = [];
      for (let i = 0; i < marks.length; i++) {
        if (marks[i] === skipMark) continue;
        out.push(signBoxAt(marks[i].sx, marks[i].sy, marks[i].e.t));
      }
      return out;
    }

    function boxInRoom(r, box, rx, ry, rw, rh) {
      const m = Math.min(1.2, rw * 0.05, rh * 0.05);
      if (box.x0 < rx + m || box.x1 > rx + rw - m || box.y0 < ry + m || box.y1 > ry + rh - m) return false;
      if (!r.poly) return true;
      const xs = [box.x0, (box.x0 + box.x1) / 2, box.x1];
      const ys = [box.y0, (box.y0 + box.y1) / 2, box.y1];
      for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) {
          if (!inPoly(r.poly, v.x + xs[i] / k, v.y + ys[j] / k)) return false;
        }
      }
      return true;
    }

    function candidatesFor(r, lw, lh, rx, ry, rw, rh) {
      const pad = Math.min(2.2, rw * 0.08, rh * 0.1);
      const list = [];
      if (r.poly) {
        const cx = X(r.lx), cy = Y(r.ly);
        const dirs = [
          [0, 0], [0, -1], [0, 1], [-1, 0], [1, 0],
          [-1, -1], [1, -1], [-1, 1], [1, 1]
        ];
        const steps = [0, 0.14, 0.26, 0.36];
        for (let s = 0; s < steps.length; s++) {
          for (let d = 0; d < dirs.length; d++) {
            if (s === 0 && d > 0) break;
            if (s > 0 && d === 0) continue;
            const bx = cx + dirs[d][0] * rw * steps[s] - lw / 2;
            const by = cy + dirs[d][1] * rh * steps[s] - lh / 2;
            list.push({ x0: bx, y0: by, x1: bx + lw, y1: by + lh, align: 'middle' });
          }
        }
        return list;
      }
      const xL = rx + pad, xC = rx + (rw - lw) / 2, xR = rx + rw - pad - lw;
      const yT = ry + pad, yM = ry + (rh - lh) / 2, yB = ry + rh - pad - lh;
      const anchors = [
        [xL, yT, 'start'], [xL, yB, 'start'], [xC, yM, 'middle'],
        [xR, yT, 'end'], [xR, yB, 'end'], [xC, yT, 'middle'], [xC, yB, 'middle'],
        [xL, yM, 'start'], [xR, yM, 'end']
      ];
      anchors.forEach(function (a) { list.push({ x0: a[0], y0: a[1], x1: a[0] + lw, y1: a[1] + lh, align: a[2] }); });
      // дополнительная сетка по помещению, если опорные точки заняты знаками
      const availW = rw - 2 * pad - lw, availH = rh - 2 * pad - lh;
      if (availW >= 0 && availH >= 0) {
        for (let gy = 0; gy <= 4; gy++) {
          for (let gx = 0; gx <= 4; gx++) {
            const bx = rx + pad + availW * gx / 4;
            const by = ry + pad + availH * gy / 4;
            list.push({ x0: bx, y0: by, x1: bx + lw, y1: by + lh, align: 'middle' });
          }
        }
      }
      return list;
    }

    function placeLines(r, lines, fs, rx, ry, rw, rh, boxes) {
      let lw = 0;
      for (let i = 0; i < lines.length; i++) lw = Math.max(lw, textWidth(lines[i], fs));
      const lineStep = fs * 1.15;
      const lh = lines.length === 1 ? fs * 1.1 : fs * 1.1 + lineStep * (lines.length - 1);
      if (lw > rw - 2 || lh > rh - 1.5) return null;
      const cands = candidatesFor(r, lw, lh, rx, ry, rw, rh);
      for (let i = 0; i < cands.length; i++) {
        const box = cands[i];
        if (!boxInRoom(r, box, rx, ry, rw, rh)) continue;
        let hit = false;
        for (let j = 0; j < boxes.length; j++) {
          if (boxesOverlap(box, boxes[j])) { hit = true; break; }
        }
        if (!hit) return { lines: lines, fs: fs, box: box, lineStep: lineStep };
      }
      return null;
    }

    function tryFullName(r, rx, ry, rw, rh, boxes) {
      const name = String(r.name || '').trim();
      if (!name) return null;
      // 1. В одну строку, уменьшая кегль до минимума
      for (let i = 0; i < FS_STEPS.length; i++) {
        const fit = placeLines(r, [name], FS_STEPS[i], rx, ry, rw, rh, boxes);
        if (fit) return fit;
      }
      // 2. В две строки по словам, без разрыва слова
      const two = splitTwoLines(name);
      if (two) {
        for (let i = 0; i < FS_STEPS.length; i++) {
          const fit = placeLines(r, two, FS_STEPS[i], rx, ry, rw, rh, boxes);
          if (fit) return fit;
        }
      }
      return null;
    }

    // Попытка сдвинуть один знак внутри помещения r так, чтобы он не перекрывал подпись labelBox.
    function tryNudgeMark(r, mark, rx, ry, rw, rh, labelBox) {
      const others = signBoxes(mark);
      const pts = [];
      const inset = Math.min(2.5, rw * 0.2, rh * 0.2);
      const xs = [rx + inset, rx + rw / 2, rx + rw - inset];
      const ys = [ry + inset, ry + rh / 2, ry + rh - inset];
      for (let yi = 0; yi < ys.length; yi++) {
        for (let xi = 0; xi < xs.length; xi++) {
          pts.push([xs[xi], ys[yi]]);
        }
      }
      // сортируем от ближайшего к исходному положению знака
      pts.sort(function (a, b) {
        return Math.hypot(a[0] - mark.sx, a[1] - mark.sy) - Math.hypot(b[0] - mark.sx, b[1] - mark.sy);
      });
      for (let i = 0; i < pts.length; i++) {
        const nx = pts[i][0], ny = pts[i][1];
        if (r.poly && !inPoly(r.poly, v.x + nx / k, v.y + ny / k)) continue;
        const nb = signBoxAt(nx, ny, mark.e.t);
        if (boxesOverlap(nb, labelBox)) continue;
        let hitOther = false;
        for (let j = 0; j < others.length; j++) {
          if (boxesOverlap(nb, others[j])) { hitOther = true; break; }
        }
        if (!hitOther) {
          for (let j = 0; j < placedLabels.length; j++) {
            if (boxesOverlap(nb, placedLabels[j].box)) { hitOther = true; break; }
          }
        }
        if (!hitOther) return { sx: nx, sy: ny };
      }
      return null;
    }

    const roomsLegend = [];
    const placedLabels = [];

    sc.rects.forEach(function (r) {
      const rx = X(r.x), ry = Y(r.y), rw = Len(r.w), rh = Len(r.h);
      const boxes = signBoxes(null);
      let placed = tryFullName(r, rx, ry, rw, rh, boxes);
      let usedNumber = false;

      // Если полное название помещается в помещение, но мешает единственный знак этого помещения, сдвигаем знак.
      const ownMarks = marks.filter(function (m) { return m.e.k === r.key; });
      if (!placed && ownMarks.length === 1) {
        const freeBoxes = signBoxes(ownMarks[0]);
        const fitWithout = tryFullName(r, rx, ry, rw, rh, freeBoxes);
        if (fitWithout) {
          const moved = tryNudgeMark(r, ownMarks[0], rx, ry, rw, rh, fitWithout.box);
          if (moved) {
            ownMarks[0].sx = round(moved.sx, 2);
            ownMarks[0].sy = round(moved.sy, 2);
            placed = fitWithout;
          }
        }
      }

      // 3. Номер помещения на схеме и полное название в пояснении под схемой этажа.
      if (!placed) {
        const noText = String(r.no);
        const curBoxes = signBoxes(null);
        const numSizes = [6.5, 6.0, 5.5, 5.0, 4.5, 4.0];
        for (let i = 0; i < numSizes.length && !placed; i++) {
          placed = placeLines(r, [noText], numSizes[i], rx, ry, rw, rh, curBoxes);
        }
        if (!placed && ownMarks.length === 1) {
          const freeBoxes = signBoxes(ownMarks[0]);
          for (let i = 0; i < numSizes.length && !placed; i++) {
            const fitWithout = placeLines(r, [noText], numSizes[i], rx, ry, rw, rh, freeBoxes);
            if (fitWithout) {
              const moved = tryNudgeMark(r, ownMarks[0], rx, ry, rw, rh, fitWithout.box);
              if (moved) {
                ownMarks[0].sx = round(moved.sx, 2);
                ownMarks[0].sy = round(moved.sy, 2);
                placed = fitWithout;
              }
            }
          }
        }
        if (placed) usedNumber = true;
      }

      if (placed) {
        placedLabels.push(placed);
        if (usedNumber) roomsLegend.push({ no: r.no, name: r.name });
      }
    });

    placedLabels.forEach(function (pl) {
      const box = pl.box;
      const anchor = pl.lines.length > 1 ? 'middle' : pl.box.align;
      const tx = anchor === 'middle' ? round((box.x0 + box.x1) / 2, 2)
        : (anchor === 'end' ? round(box.x1, 2) : round(box.x0, 2));
      const anchorAttr = anchor === 'start' ? '' : (' text-anchor="' + anchor + '"');
      for (let i = 0; i < pl.lines.length; i++) {
        const ty = round(box.y0 + pl.fs * 0.9 + i * pl.lineStep, 2);
        p.push('<text x="' + tx + '" y="' + ty + '"' + anchorAttr + ' font-family="' + FONT + '" font-size="' + pl.fs + '" fill="#222222">' + esc(pl.lines[i]) + '</text>');
      }
    });

    // огнетушители поверх прочих знаков: они главное на схеме
    marks.forEach(function (m) {
      p.push(S.svgAt(m.e.t, m.sx, m.sy, SIGN_PT, FONT));
    });
    p.push('</svg>');
    return { svg: p.join(''), width: round(W, 2), height: round(H, 2), rooms: roomsLegend };
  }

  const SIGN_PT = 10.5; // сторона знака на схеме в PDF, пунктов (около 3,7 мм)

  // Условные обозначения для PDF: знаки слева, расшифровка справа, шрифт отчёта.
  // kinds — виды знаков (kindsOf); extra — строки без знака (круг, заливка). width — в пунктах.
  function legendSvg(kinds, extra, width, lang) {
    const kk = isKk(lang);
    const FONT = 'Tinos', fs = 8.5, rowH = 15, colW = width / 2;
    const rows = kinds.map(function (t) {
      const it = S.item(t);
      const text = kk
        ? KK.plan.legendItem(t, it.sign, it.badge)
        : (it.name + (it.badge ? ' (буква ' + it.badge + ')' : '') + ', знак ' + it.sign);
      return { t: t, text: text };
    }).concat((extra || []).map(function (x) { return { draw: x.draw, text: x.text }; }));
    const per = Math.ceil(rows.length / 2), H = per * rowH + 2;
    const p = ['<svg xmlns="http://www.w3.org/2000/svg" width="' + round(width, 2) + '" height="' + H + '" viewBox="0 0 ' + round(width, 2) + ' ' + H + '">'];
    rows.forEach(function (r, i) {
      const x = (i < per ? 0 : colW), y = (i % per) * rowH + rowH / 2 + 1;
      if (r.t) p.push(S.svgAt(r.t, x + 7, y, SIGN_PT, FONT));
      else if (r.draw === 'gap') p.push('<rect x="' + (x + 1.5) + '" y="' + (y - 5) + '" width="11" height="10" fill="#000000" fill-opacity="0.22" stroke="#000000" stroke-width="0.4"/>');
      p.push('<text x="' + (x + 19) + '" y="' + round(y + fs * 0.35, 2) + '" font-family="' + FONT + '" font-size="' + fs + '" fill="#000000">' + esc(r.text) + '</text>');
    });
    p.push('</svg>');
    return { svg: p.join(''), width: round(width, 2), height: H };
  }

  return {
    MAX_RECTS: MAX_RECTS, ROOM_COLORS: ROOM_COLORS,
    instances: instances, layout: layout, autoLayout: autoLayout, colorRooms: colorRooms, freeze: freeze, bbox: bbox, view: view,
    blueprintOf: blueprintOf, inPoly: inPoly,
    at: at, snap: snap, resolve: resolve, coverage: coverage, propose: propose, scene: scene, wantScene: wantScene, objectsOf: objectsOf,
    gaps: gaps, tally: tally, kindsOf: kindsOf,
    audit: audit, schemes: schemes, svg: svg, legendSvg: legendSvg
  };
}));
