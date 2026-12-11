/*
 * Чтение надписей на плане этажа: площади («15,6», «22 qm», «14,2 м²», «120 sq ft») и названия
 * помещений. Работает на устройстве (tesseract.js из vendor/tesseract, без сети), в браузере,
 * в фоновом потоке и в Node. Читаются только небольшие области внутри найденных помещений,
 * весь лист не распознаётся.
 *
 * API (глобальное имя FireVisionOcr, в Node module.exports):
 *
 *   findTextBoxes(rgba, w, h, rooms, opts) -> [{ roomId, box: [x0, y0, x1, y1], h, glyphs }]
 *     Кандидаты в строки текста: мелкие тёмные пятна внутри многоугольника помещения,
 *     собранные в строки по близости и общей высоте. box в точках картинки с полями,
 *     h - высота знака, roomId - номер помещения (room.id). Не требует tesseract.
 *     rooms: результат FireVision.findRooms (нужны id и poly).
 *     opts: mask (готовая маска FireVision._inkMask), maxHeightShare (доля большей стороны
 *     картинки, по умолчанию 0,05), minHeight (по умолчанию 4 точки), maxPerRoom (6).
 *
 *   readLabels(rgba, w, h, rooms, opts) -> Promise<[{ roomId, texts, area, unit, name, purpose }]>
 *     texts: [{ text, conf, box }] - что прочитано в каждой строке;
 *     area: площадь в м2 или null, unit: 'm2' или 'ft2' (в каком виде напечатано);
 *     name: название (слово), purpose: код назначения из FirePresets.guessPurpose или null.
 *     opts:
 *       Tesseract  - объект tesseract.js (по умолчанию глобальный Tesseract; в браузере
 *                    грузится loadTesseract, в Node его даёт tests/ocr-node-env.js);
 *       base       - адрес папки vendor/tesseract/ (по умолчанию рядом со страницей);
 *       paths      - { workerPath, corePath, langPath } вместо base;
 *       langs      - 'rus' (по умолчанию), можно 'rus+kaz' (kaz.traineddata.gz - ещё 2,1 МБ);
 *       boxes      - готовый результат findTextBoxes;
 *       guessPurpose - функция названия в код назначения (по умолчанию FirePresets.guessPurpose);
 *       timeoutMs  - предел на всё чтение, по умолчанию 60000.
 *     Рабочий поток tesseract создаётся один раз и хранится; dispose() его закрывает.
 *
 *   scaleFromLabels(rooms, labels) -> { scale, inliers, total, share, spread } или null
 *     Масштаб в точках на метр: медиана sqrt(px / area) по помещениям с прочитанной площадью,
 *     выбросы отбрасываются. inliers - сколько помещений согласны, share - их доля, spread -
 *     относительный разброс согласных (0,02 = 2 %). null, если согласны меньше трёх.
 *
 *   parseArea(text) -> { area, unit, value, hasUnit } или null  (разбор одной строки)
 *   dispose() -> Promise  (закрыть рабочий поток)
 *
 * Помещения берутся из FireVision.findRooms; здесь используются его _inkMask и _components.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./vision.js'));
  else root.FireVisionOcr = factory(root.FireVision);
}(typeof self !== 'undefined' ? self : this, function (V) {
  'use strict';

  const FT2_TO_M2 = 0.09290304;
  const MIN_AREA = 0.8, MAX_AREA = 3000;

  // ---------- 1. строки текста внутри помещений ----------

  function inPoly(poly, x, y) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function polyBox(poly) {
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    poly.forEach(function (p) {
      if (p[0] < x0) x0 = p[0];
      if (p[0] > x1) x1 = p[0];
      if (p[1] < y0) y0 = p[1];
      if (p[1] > y1) y1 = p[1];
    });
    return [x0, y0, x1, y1];
  }

  function collectGlyphs(parts, minH, maxH0, ox, oy) {
    const glyphs = [];
    for (let k = 1; k <= parts.count; k++) {
      const f = parts.info[k], gw = f.x1 - f.x0 + 1, gh = f.y1 - f.y0 + 1;
      if (f.n < 3 || gh > maxH0 * 1.6 || gw > maxH0 * 1.6) continue;
      const tallThin = gh > 6 * gw + 2 && gh > minH * 2;
      const wideThin = gw > 6 * gh + 2 && gw > minH * 2;
      if (tallThin && wideThin) continue;
      const x0 = f.x0 + ox, y0 = f.y0 + oy, x1 = f.x1 + 1 + ox, y1 = f.y1 + 1 + oy;
      glyphs.push({
        x0: x0, y0: y0, x1: x1, y1: y1,
        cx: (x0 + x1) / 2, cy: (y0 + y1) / 2,
        gw: gw, gh: gh, tallThin: tallThin, wideThin: wideThin
      });
    }
    return glyphs;
  }

  // Местная маска для одного помещения: срабатывает на цветных заливках (где общий порог заливает фон)
  // и на блёклых фото (где общий порог не видит надпись).
  function localRoomGlyphs(rgba, w, h, room, bb, minH, maxH0) {
    const bx0 = Math.max(0, Math.floor(bb[0]));
    const by0 = Math.max(0, Math.floor(bb[1]));
    const bx1 = Math.min(w, Math.ceil(bb[2]));
    const by1 = Math.min(h, Math.ceil(bb[3]));
    const rw = bx1 - bx0, rh = by1 - by0;
    if (rw < 6 || rh < 6) return [];
    const poly = room.poly, n = poly.length;
    const hist = new Int32Array(256);
    const rows = new Array(rh);
    const xs = [];
    let total = 0;
    for (let ry = 0; ry < rh; ry++) {
      const y = by0 + ry, yc = y + 0.5;
      xs.length = 0;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const ay = poly[i][1], by = poly[j][1];
        if ((ay > yc) !== (by > yc)) {
          xs.push(poly[i][0] + (yc - ay) * (poly[j][0] - poly[i][0]) / (by - ay));
        }
      }
      if (xs.length < 2) continue;
      xs.sort(function (a, b) { return a - b; });
      const spans = [];
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const sx0 = Math.max(bx0, Math.ceil(xs[k] - 0.5));
        const sx1 = Math.min(bx1, Math.ceil(xs[k + 1] - 0.5));
        if (sx1 <= sx0) continue;
        spans.push(sx0, sx1);
        const rowOff = y * w;
        for (let x = sx0; x < sx1; x++) {
          const o = (rowOff + x) * 4;
          const lum = (rgba[o] * 299 + rgba[o + 1] * 587 + rgba[o + 2] * 114 + 500) / 1000 | 0;
          hist[lum < 0 ? 0 : lum > 255 ? 255 : lum] += 1;
          total += 1;
        }
      }
      if (spans.length) rows[ry] = spans;
    }
    if (total < 16) return [];
    let acc = 0, bg = 255, pDark = 0, gotDark = false;
    const tDark = Math.max(4, Math.min(24, Math.floor(total * 0.003)));
    const tBg = Math.floor(total * 0.60);
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (!gotDark && acc >= tDark) { pDark = v; gotDark = true; }
      if (acc >= tBg) { bg = v; break; }
    }
    if (bg - pDark < 18) return [];
    const delta = Math.max(24, Math.round((bg - pDark) * 0.38));
    const thr = bg - delta;
    const mask = new Uint8Array(rw * rh);
    let inkCnt = 0;
    for (let ry = 0; ry < rh; ry++) {
      const spans = rows[ry];
      if (!spans) continue;
      const y = by0 + ry, rowOff = y * w, dstOff = ry * rw;
      for (let k = 0; k < spans.length; k += 2) {
        for (let x = spans[k]; x < spans[k + 1]; x++) {
          const o = (rowOff + x) * 4;
          const r = rgba[o], g = rgba[o + 1], b = rgba[o + 2];
          if (g > r + 20 && g > b + 20 && g > 65) continue;
          const lum = (r * 299 + g * 587 + b * 114) / 1000;
          if (lum < thr) { mask[dstOff + (x - bx0)] = 1; inkCnt += 1; }
        }
      }
    }
    if (inkCnt < 6) return [];
    const parts = V._components(mask, rw, rh, true);
    return collectGlyphs(parts, minH, maxH0, bx0, by0);
  }

  // Быстрая оценка доли «чернил» в помещении по выборочным точкам: если > 30 %, значит фон цветной и залит общим порогом.
  function roomInkShare(mask, w, h, room, bb) {
    const x0 = Math.max(0, Math.floor(bb[0])), y0 = Math.max(0, Math.floor(bb[1]));
    const x1 = Math.min(w - 1, Math.ceil(bb[2])), y1 = Math.min(h - 1, Math.ceil(bb[3]));
    const step = Math.max(2, Math.floor(Math.min(x1 - x0, y1 - y0) / 18));
    let tot = 0, ink = 0;
    for (let y = y0 + 1; y < y1; y += step) {
      for (let x = x0 + 1; x < x1; x += step) {
        if (!inPoly(room.poly, x + 0.5, y + 0.5)) continue;
        tot += 1;
        if (mask[y * w + x]) ink += 1;
      }
    }
    return tot > 0 ? ink / tot : 0;
  }

  function groupRoomGlyphs(inRoom, room, bb, maxH, minH, perRoom, w, h) {
    const rw = bb[2] - bb[0], rh = bb[3] - bb[1];
    const mine = inRoom.filter(function (g) {
      return !g.tallThin && g.gh <= maxH && g.gw <= maxH * 1.6;
    }).sort(function (a, b) { return a.x0 - b.x0; });
    // сборка горизонтальных строк: знак присоединяется к строке по близости и высоте
    const lines = [];
    mine.forEach(function (g) {
      const gh = g.gh;
      let best = null, bestGap = 1e9;
      lines.forEach(function (L) {
        const lh = L.y1 - L.y0, gap = g.x0 - L.x1;
        const ov = Math.min(g.y1, L.y1) - Math.max(g.y0, L.y0);
        const strongY = ov >= 0.65 * Math.min(gh, lh);
        const maxGap = (strongY ? 1.45 : 1.15) * Math.max(lh, gh);
        if (gap > maxGap || gap < -0.5 * lh) return;
        const small = gh < 0.55 * lh;
        // запятая, точка и «й» стоят у границ строки
        const ok = small ? (g.cy > L.y0 - 0.25 * lh && g.cy < L.y1 + 0.35 * lh) : ov >= 0.5 * Math.min(gh, lh);
        if (ok && gap < bestGap) { best = L; bestGap = gap; }
      });
      if (best) {
        best.x1 = Math.max(best.x1, g.x1);
        best.y0 = Math.min(best.y0, g.y0); best.y1 = Math.max(best.y1, g.y1);
        best.n += 1;
        best.items.push(g);
        if (gh >= 0.55 * (best.y1 - best.y0)) best.big += 1;
      } else lines.push({ x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1, n: 1, big: 1, items: [g] });
    });
    const good = lines.filter(function (L) { return L.n >= 2 && L.big >= 2 && L.y1 - L.y0 >= minH; });
    // вертикальные строки (текст, повёрнутый на 90/270 градусов): ищем среди знаков,
    // не вошедших в явные горизонтальные строки, чтобы не делать лишних вызовов tesseract
    const usedH = [];
    good.forEach(function (L) {
      if ((L.x1 - L.x0) >= (L.y1 - L.y0) * 1.15) {
        for (let i = 0; i < L.items.length; i++) usedH.push(L.items[i]);
      }
    });
    const tallRoom = rh > rw * 1.25;
    const vMine = inRoom.filter(function (g) {
      return !g.wideThin && g.gw <= maxH && g.gh <= maxH * 1.6 && usedH.indexOf(g) < 0;
    }).sort(function (a, b) { return a.y0 - b.y0; });
    const goodV = [];
    if (vMine.length >= (tallRoom ? 2 : 3)) {
      const vLines = [];
      vMine.forEach(function (g) {
        const gw = g.gw;
        let best = null, bestGap = 1e9;
        vLines.forEach(function (L) {
          const lw = L.x1 - L.x0, gap = g.y0 - L.y1;
          // узкий вертикальный зазор, чтобы не прилипали номер сверху и площадь снизу
          if (gap > 0.70 * Math.max(lw, gw) || gap < -0.5 * lw) return;
          const ov = Math.min(g.x1, L.x1) - Math.max(g.x0, L.x0);
          const gSmall = gw < 0.55 * lw;
          const lSmall = lw < 0.55 * gw && L.n <= 2;
          const ok = gSmall
            ? (g.cx > L.x0 - 0.35 * lw && g.cx < L.x1 + 0.35 * lw)
            : (lSmall
              ? (L.cx > g.x0 - 0.35 * gw && L.cx < g.x1 + 0.35 * gw)
              : ov >= 0.45 * Math.min(gw, lw));
          if (ok && gap < bestGap) { best = L; bestGap = gap; }
        });
        if (best) {
          best.y1 = Math.max(best.y1, g.y1);
          best.x0 = Math.min(best.x0, g.x0); best.x1 = Math.max(best.x1, g.x1);
          best.cx = (best.x0 + best.x1) / 2;
          best.n += 1;
          best.items.push(g);
        } else {
          vLines.push({ x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1, cx: g.cx, n: 1, items: [g] });
        }
      });
      vLines.forEach(function (L) {
        const lw = L.x1 - L.x0, lh = L.y1 - L.y0;
        if (lw < minH) return;
        let big = 0;
        for (let i = 0; i < L.items.length; i++) {
          if (L.items[i].gw >= 0.50 * lw) big += 1;
        }
        const minN = tallRoom ? 2 : 3;
        const minBig = tallRoom ? 2 : 3;
        const minAspect = tallRoom ? 1.45 : 1.75;
        if (L.n >= minN && big >= minBig && lh >= lw * minAspect) {
          L.big = big;
          L.vertical = true;
          goodV.push(L);
        }
      });
    }
    // убираем слабые горизонтальные пары, целиком попавшие внутрь сильной вертикальной строки
    const usedV = [];
    goodV.forEach(function (L) {
      for (let i = 0; i < L.items.length; i++) usedV.push(L.items[i]);
    });
    const keepH = good.filter(function (L) {
      if ((L.x1 - L.x0) >= (L.y1 - L.y0) * 1.15) return true;
      let hit = 0;
      for (let i = 0; i < L.items.length; i++) if (usedV.indexOf(L.items[i]) >= 0) hit += 1;
      return hit < L.items.length;
    });
    goodV.sort(function (a, b) { return b.n - a.n; });
    const vTake = goodV.slice(0, Math.min(2, perRoom));
    const hLimit = Math.max(0, perRoom - vTake.length);
    let hTake = keepH;
    if (keepH.length > hLimit) {
      // в зашумлённом помещении с лишними значками сначала берём строки, похожие на слова (больше знаков)
      hTake = keepH.slice().sort(function (a, b) {
        const sa = (a.big >= 3 ? 100 : 0) + Math.min(a.n, 18) * 5;
        const sb = (b.big >= 3 ? 100 : 0) + Math.min(b.n, 18) * 5;
        return (sb - sa) || (a.y0 - b.y0);
      }).slice(0, hLimit);
    }
    hTake.sort(function (a, b) { return a.y0 - b.y0; });
    const chosen = hTake.concat(vTake);
    const out = [];
    chosen.forEach(function (L, idx) {
      const lh = L.vertical ? (L.x1 - L.x0) : (L.y1 - L.y0);
      const p = Math.max(2, Math.round(0.4 * lh));
      let pL = p, pR = p, pT = p, pB = p;
      // ограничиваем поля к соседней строке, чтобы в вырезку не попадали штрихи соседней строки
      for (let j = 0; j < chosen.length; j++) {
        if (j === idx) continue;
        const O = chosen[j];
        const ovX = Math.min(L.x1, O.x1) - Math.max(L.x0, O.x0);
        const ovY = Math.min(L.y1, O.y1) - Math.max(L.y0, O.y0);
        if (ovX > 0) {
          if (O.y1 <= L.y0) pT = Math.min(pT, Math.max(1, Math.floor((L.y0 - O.y1) * 0.5)));
          if (O.y0 >= L.y1) pB = Math.min(pB, Math.max(1, Math.floor((O.y0 - L.y1) * 0.5)));
        }
        if (ovY > 0) {
          if (O.x1 <= L.x0) pL = Math.min(pL, Math.max(1, Math.floor((L.x0 - O.x1) * 0.5)));
          if (O.x0 >= L.x1) pR = Math.min(pR, Math.max(1, Math.floor((O.x0 - L.x1) * 0.5)));
        }
      }
      const item = {
        roomId: room.id,
        box: [Math.max(0, L.x0 - pL), Math.max(0, L.y0 - pT), Math.min(w, L.x1 + pR), Math.min(h, L.y1 + pB)],
        ink: [L.x0, L.y0, L.x1, L.y1],
        h: lh, glyphs: L.n
      };
      if (L.vertical) item.vertical = true;
      out.push(item);
    });
    return out;
  }

  function findTextBoxes(rgba, w, h, rooms, opts) {
    const o = opts || {};
    const mask = o.mask || V._inkMask(rgba, w, h);
    const parts = V._components(mask, w, h, true);
    const minH = o.minHeight || 4;
    const maxH0 = Math.max(minH + 2, (o.maxHeightShare || 0.05) * Math.max(w, h));
    const perRoom = o.maxPerRoom || 6;
    const out = [];
    const glyphs = collectGlyphs(parts, minH, maxH0, 0, 0);
    rooms.forEach(function (room) {
      if (!room.poly || room.poly.length < 3) return;
      const bb = polyBox(room.poly);
      const roomShort = Math.min(bb[2] - bb[0], bb[3] - bb[1]);
      const maxH = Math.min(maxH0, roomShort * 0.3);
      let boxes = [];
      const flooded = !o.mask && roomInkShare(mask, w, h, room, bb) > 0.30;
      if (!flooded) {
        const inRoom = glyphs.filter(function (g) {
          return g.cx >= bb[0] && g.cx <= bb[2] && g.cy >= bb[1] && g.cy <= bb[3] && inPoly(room.poly, g.cx, g.cy);
        });
        boxes = groupRoomGlyphs(inRoom, room, bb, maxH, minH, perRoom, w, h);
      }
      if (!o.mask && (flooded || !boxes.length)) {
        const locGlyphs = localRoomGlyphs(rgba, w, h, room, bb, minH, maxH0);
        if (locGlyphs.length) {
          boxes = groupRoomGlyphs(locGlyphs, room, bb, maxH, minH, perRoom, w, h);
        }
      }
      for (let i = 0; i < boxes.length; i++) out.push(boxes[i]);
    });
    return out;
  }

  // ---------- 2. разбор строки ----------

  const UNIT_RE = '(м\\s*[2²]|м\\s*\\^\\s*2|кв\\.?\\s*м|m\\s*[2²]|sq\\.?\\s*m|sqm|qm|а[тгм]|[дгц]м|q\\.?\\s*m|sq\\.?\\s*ft|sqft|ft\\s*[2²]|кв\\.?\\s*ф)';
  // Единица измерения площади с частыми заменами верхнего индекса «²» при OCR (?, *, :, °).
  const UNIT_STRIP_RE = '(?:м\\s*[2²?*:°^]|м\\s*\\^\\s*2|кв\\.?\\s*м|m\\s*[2²]|sq\\.?\\s*m|sqm|qm|sq\\.?\\s*ft|sqft|ft\\s*[2²]|кв\\.?\\s*ф|м(?=$|[\\s,;)]))';
  const UNIT_ONLY_RE = /^(?:кв\.?\s*м|м|m|qm|sqm|sq\.?\s*m|sq\.?\s*ft|sqft|ft)$/i;

  // Буквы, которые распознаватель путает с цифрами внутри числа.
  function fixDigits(s) {
    return s.replace(/[OОоo]/g, '0').replace(/[зЗ]/g, '3').replace(/[lI|!]/g, '1').replace(/[Бб]/g, '6').replace(/[Ss]/g, '5');
  }

  function toNumber(tok) {
    const t = tok.replace(',', '.');
    const v = parseFloat(t);
    return isFinite(v) ? v : NaN;
  }

  // Строка с площадью: число с десятичной частью или с единицей измерения.
  function parseArea(text) {
    if (!text) return null;
    const s = String(text).replace(/\s+/g, ' ').replace(/[‚،]/g, ',').trim();
    // число с единицей
    const withUnit = new RegExp('([0-9OОlI|]{1,4}(?:\\s?[.,]\\s?[0-9OОlI|]{1,2})?)\\s*' + UNIT_RE, 'i').exec(s);
    let tok = null, unit = 'm2', hasUnit = false;
    if (withUnit) {
      tok = withUnit[1]; hasUnit = true;
      if (/ft|ф/i.test(withUnit[2])) unit = 'ft2';
    } else {
      const m = /(^|[^0-9])([0-9]{1,4})\s?[.,]\s?([0-9]{1,2})(?![0-9])/.exec(s);
      if (m) tok = m[2] + ',' + m[3];
    }
    if (!tok) return null;
    const value = toNumber(fixDigits(tok.replace(/\s/g, '')));
    if (!isFinite(value)) return null;
    const area = unit === 'ft2' ? value * FT2_TO_M2 : value;
    if (area < MIN_AREA || area > MAX_AREA) return null;
    return { area: Math.round(area * 100) / 100, unit: unit, value: value, hasUnit: hasUnit };
  }

  // Вырезает запись площади из строки, где название и площадь стоят вместе («Тамб. 28,4 м²», «ЛК 5-25,4»).
  function stripAreaFromText(text) {
    let s = String(text || '').replace(/\s+/g, ' ').replace(/[‚،]/g, ',').trim();
    const decRe = new RegExp('(?:^|\\s)(?:[Ss5]\\s*[=\\-]\\s*)?[0-9OОlI|]{1,4}\\s?[.,]\\s?[0-9OОlI|]{1,2}(?:\\s*' + UNIT_STRIP_RE + ')?', 'gi');
    const unitNumRe = new RegExp('(?:^|\\s)(?:[Ss5]\\s*[=\\-]\\s*)?[0-9OОlI|]{1,4}\\s*' + UNIT_RE, 'gi');
    s = s.replace(decRe, ' ').replace(unitNumRe, ' ');
    return s.replace(/\s+/g, ' ').trim();
  }

  // Название: слово из букв (не меньше трёх, либо 2-буквенное сокращение с «/»/«.» или известное), без цифр.
  function cleanName(text, allowTwo) {
    const s = String(text || '').replace(/[\n\r]+/g, ' ').replace(/[^A-Za-zА-Яа-яЁёӘәҒғҚқҢңӨөҰұҮүҺһІі\s.\-\/]/g, ' ').replace(/\s+/g, ' ').trim();
    const out = s.replace(/^[.\-\/\s]+|[.\-\/\s]+$/g, '').replace(/\s*\/\s*/g, '/');
    if (!out || UNIT_ONLY_RE.test(out)) return '';
    const letters = out.replace(/[^A-Za-zА-Яа-яЁёӘәҒғҚқҢңӨөҰұҮүҺһІі]/g, '');
    if (letters.length < 2) return '';
    if (letters.length === 2 && !allowTwo && !/[/.]/.test(out)) return '';
    return out;
  }

  // ---------- 3. рабочий поток tesseract ----------

  const state = { key: '', promise: null, worker: null, core: '' };

  function simdOk() {
    try {
      return typeof WebAssembly === 'object' && WebAssembly.validate(new Uint8Array(
        [0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
    } catch (e) { return false; }
  }

  function absUrl(p) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(p) || /^[A-Za-z]:[\\/]/.test(p) || p.charAt(0) === '/' && typeof location === 'undefined') return p;
    try {
      if (typeof location !== 'undefined' && location.href) return new URL(p, location.href).href;
    } catch (e) { /* остаётся как есть */ }
    return p;
  }

  // Адрес чужого источника (http, https или без протокола) не допускается: иначе tesseract.js
  // взял бы файлы из сети. Свой источник: тот же адрес, что у страницы, или из opts.allowOrigins.
  function checkLocal(p, o, what) {
    const s = String(p);
    const m = /^(https?:)?[/][/]([^/?#]+)/i.exec(s);
    if (!m) return s;
    const origin = (m[1] ? m[1].toLowerCase() : (typeof location !== 'undefined' && location.protocol ? location.protocol : 'https:')) + '//' + m[2].toLowerCase();
    const allow = (o.allowOrigins || []).map(function (x) { return String(x).toLowerCase().replace(/[/]$/, ''); });
    if (typeof location !== 'undefined' && location.origin && location.origin !== 'null') allow.push(location.origin.toLowerCase());
    if (allow.indexOf(origin) < 0) throw new Error('Путь ' + what + ' ведёт на другой адрес (' + origin + '): файлы распознавания берутся только из vendor/tesseract.');
    return s;
  }

  function pathsFor(o) {
    let base = o.base || 'vendor/tesseract/';
    if (!/[/\\]$/.test(base)) base += '/';
    checkLocal(base, o, 'base');
    base = absUrl(base);
    const given = o.paths || {};
    const def = {
      workerPath: base + 'worker.min.js',
      corePath: base + 'core/' + (simdOk() ? 'tesseract-core-simd-lstm.wasm.js' : 'tesseract-core-lstm.wasm.js'),
      langPath: base + 'lang'
    };
    const out = {};
    ['workerPath', 'corePath', 'langPath'].forEach(function (k) {
      out[k] = given[k] ? checkLocal(given[k], o, k) : def[k];
    });
    return out;
  }

  function getTesseract(o) {
    const T = o.Tesseract || (typeof Tesseract !== 'undefined' ? Tesseract : null);
    if (!T || !T.createWorker) throw new Error('tesseract.js не загружен: передайте opts.Tesseract или подключите vendor/tesseract/tesseract.min.js');
    return T;
  }

  function getWorker(o) {
    const langs = o.langs || 'rus', p = pathsFor(o);
    const key = langs + '|' + p.workerPath + '|' + p.corePath;
    if (state.promise && state.key === key) return state.promise;
    const T = getTesseract(o);
    state.key = key;
    state.core = String(p.corePath).split(/[/\\]/).pop();
    state.promise = T.createWorker(langs, 1, {
      workerPath: p.workerPath, workerBlobURL: false, corePath: p.corePath, langPath: p.langPath,
      gzip: true, cacheMethod: 'none', logger: function () {}
    }).then(function (wk) {
      state.worker = wk;
      return wk.setParameters({ tessedit_pageseg_mode: '7', preserve_interword_spaces: '1', user_defined_dpi: '300' }).then(function () { return wk; });
    }).catch(function (e) { state.promise = null; state.key = ''; throw e; });
    return state.promise;
  }

  function dispose() {
    const pr = state.promise;
    state.promise = null; state.key = ''; state.worker = null;
    if (!pr) return Promise.resolve();
    return pr.then(function (wk) { return wk.terminate(); }, function () {});
  }

  // Область картинки в серый PGM: увеличение до крупных знаков, растяжение контраста, белые поля.
  // rot: 0 без поворота, 90 по часовой (для текста снизу вверх), 270 против часовой (для текста сверху вниз).
  function cropPgm(rgba, w, h, box, glyphH, target, thr, rot) {
    const bx0 = Math.floor(box[0]), by0 = Math.floor(box[1]);
    const bw0 = Math.max(1, Math.ceil(box[2]) - bx0), bh0 = Math.max(1, Math.ceil(box[3]) - by0);
    const lum0 = new Float32Array(bw0 * bh0);
    const hist = new Int32Array(256);
    for (let y = 0; y < bh0; y++) {
      const sy = Math.min(h - 1, by0 + y);
      for (let x = 0; x < bw0; x++) {
        const o = (sy * w + Math.min(w - 1, bx0 + x)) * 4;
        const l = (rgba[o] * 299 + rgba[o + 1] * 587 + rgba[o + 2] * 114) / 1000;
        lum0[y * bw0 + x] = l;
        const li = l < 0 ? 0 : l > 255 ? 255 : (l + 0.5) | 0;
        hist[li] += 1;
      }
    }
    // растягиваем контраст по 3-му и 85-му процентилям, чтобы одиночный блик не затемнял фон цветных комнат
    const nPx = bw0 * bh0;
    const tLo = Math.max(1, Math.floor(nPx * 0.02));
    const tHi = Math.max(tLo + 1, Math.floor(nPx * 0.85));
    let acc = 0, lo = 0, hi = 255, gotLo = false;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (!gotLo && acc >= tLo) { lo = v; gotLo = true; }
      if (acc >= tHi) { hi = v; break; }
    }
    let lum = lum0, bw = bw0, bh = bh0;
    if (rot === 90 || rot === 270) {
      bw = bh0; bh = bw0;
      lum = new Float32Array(bw * bh);
      if (rot === 90) {
        for (let y = 0; y < bh; y++) {
          for (let x = 0; x < bw; x++) lum[y * bw + x] = lum0[(bh0 - 1 - x) * bw0 + y];
        }
      } else {
        for (let y = 0; y < bh; y++) {
          for (let x = 0; x < bw; x++) lum[y * bw + x] = lum0[x * bw0 + (bw0 - 1 - y)];
        }
      }
    }
    const f = Math.max(0.5, Math.min(6, (target || 28) / Math.max(4, glyphH)));
    const tw = Math.max(8, Math.round(bw * f)), th = Math.max(8, Math.round(bh * f)), pad = 14;
    const W = tw + 2 * pad, H = th + 2 * pad;
    const span = Math.max(30, hi - lo);
    const hdr = 'P5\n' + W + ' ' + H + '\n255\n';
    const bytes = new Uint8Array(hdr.length + W * H);
    for (let i = 0; i < hdr.length; i++) bytes[i] = hdr.charCodeAt(i);
    bytes.fill(255, hdr.length);
    for (let y = 0; y < th; y++) {
      const fy = Math.min(bh - 1, Math.max(0, (y + 0.5) / f - 0.5)), y0 = Math.floor(fy), y1 = Math.min(bh - 1, y0 + 1), ty = fy - y0;
      for (let x = 0; x < tw; x++) {
        const fx = Math.min(bw - 1, Math.max(0, (x + 0.5) / f - 0.5)), x0 = Math.floor(fx), x1 = Math.min(bw - 1, x0 + 1), tx = fx - x0;
        const a = lum[y0 * bw + x0] * (1 - tx) + lum[y0 * bw + x1] * tx;
        const b = lum[y1 * bw + x0] * (1 - tx) + lum[y1 * bw + x1] * tx;
        let v = ((a * (1 - ty) + b * ty) - lo) / span * 255;
        v = v < 0 ? 0 : v > 255 ? 255 : v;
        if (thr) v = v < thr ? 0 : 255; // жирнее тонкие штрихи
        bytes[hdr.length + (y + pad) * W + x + pad] = v | 0;
      }
    }
    return bytes;
  }

  function withTimeout(p, ms, what) {
    return new Promise(function (resolve, reject) {
      const t = setTimeout(function () { reject(new Error('Время вышло: ' + what)); }, ms);
      p.then(function (v) { clearTimeout(t); resolve(v); }, function (e) { clearTimeout(t); reject(e); });
    });
  }

  // Набор вариантов подготовки картинки: (высота знака в точках, порог жирности).
  const VARIANTS = [[28, 0], [24, 200], [36, 190], [28, 190], [36, 200], [24, 190], [20, 190], [28, 200], [36, 0], [24, 0], [20, 0], [20, 200]];

  function normVoteKey(text) {
    return String(text || '').toLowerCase().replace(/\s+/g, ' ').replace(/^[.\-\s]+|[.\-\s]+$/g, '');
  }

  // Три первых вида дали одну и ту же площадь или одно и то же слово с высокой уверенностью: хватит.
  function agree(c) {
    const a = c.map(function (x) { return parseArea(x.text); });
    if (a[0] && a[1] && a[2] && a[0].area === a[1].area && a[1].area === a[2].area && c[0].conf >= 85 && c[1].conf >= 85 && c[2].conf >= 85) {
      return true;
    }
    if (!a[0] && !a[1] && !a[2]) {
      const k0 = normVoteKey(c[0].text), k1 = normVoteKey(c[1].text), k2 = normVoteKey(c[2].text);
      const l0 = k0.replace(/[^a-zа-яёәғқңөұүһі]/g, '').length;
      if (l0 >= 2 && k0 === k1 && k1 === k2 && c[0].conf >= 82 && c[1].conf >= 82 && c[2].conf >= 82) return true;
    }
    return false;
  }

  // Четыре первых вида не дали ни площади, ни осмысленного текста: скорее всего значок или штрих.
  function isGarbage(c) {
    for (let i = 0; i < c.length; i++) {
      if (parseArea(c[i].text)) return false;
      const alnum = c[i].text.replace(/[^A-Za-zА-Яа-яЁёӘәҒғҚқҢңӨөҰұҮүҺһІі0-9]/g, '').length;
      if (alnum >= 2 && c[i].conf >= 35) return false;
    }
    return true;
  }

  const VERT_PROBE = [[28, 0], [28, 190]];
  const VERT_EXTRA = [[24, 200], [36, 190]];

  function textScore(c) {
    if (!c || !c.text) return -1;
    const letters = c.text.replace(/[^A-Za-zА-Яа-яЁёӘәҒғҚқҢңӨөҰұҮүҺһІі]/g, '').length;
    const digits = c.text.replace(/[^0-9]/g, '').length;
    const good = letters + digits;
    if (!good) return c.conf * 0.2;
    return c.conf + (letters >= 3 ? 45 : (letters >= 2 ? 30 : 0)) + (good === c.text.replace(/[\s.,/-]/g, '').length ? 15 : 0);
  }

  function readVerticalBox(wk, rgba, w, h, b) {
    const byRot = { 90: [], 270: [] };
    let chain = Promise.resolve();
    [90, 270].forEach(function (rot) {
      VERT_PROBE.forEach(function (v) {
        chain = chain.then(function () {
          return wk.recognize(cropPgm(rgba, w, h, b.box, b.h, v[0], v[1], rot)).then(function (res) {
            const d = res.data || {};
            byRot[rot].push({ text: String(d.text || '').trim(), conf: Math.round(d.confidence || 0), rot: rot });
          });
        });
      });
    });
    return chain.then(function () {
      function rotRank(list) {
        let best = null, bestS = -1;
        list.forEach(function (c) {
          const s = textScore(c);
          if (s > bestS) { bestS = s; best = c; }
        });
        const same = list.length >= 2 && list[0].text && list[0].text.toLowerCase() === list[1].text.toLowerCase();
        return { best: best, score: bestS + (same ? 20 : 0), same: same };
      }
      const r90 = rotRank(byRot[90]);
      const r270 = rotRank(byRot[270]);
      const winRot = r270.score > r90.score ? 270 : 90;
      const win = winRot === 270 ? r270 : r90;
      if (win.same && win.best && win.best.conf >= 80) {
        return { text: win.best.text, conf: win.best.conf, box: b.box.slice(), h: b.h, vertical: true, angle: winRot };
      }
      const cands = byRot[winRot].slice();
      let extra = Promise.resolve();
      VERT_EXTRA.forEach(function (v) {
        extra = extra.then(function () {
          return wk.recognize(cropPgm(rgba, w, h, b.box, b.h, v[0], v[1], winRot)).then(function (res) {
            const d = res.data || {};
            cands.push({ text: String(d.text || '').trim(), conf: Math.round(d.confidence || 0), rot: winRot });
          });
        });
      });
      return extra.then(function () {
        let pick = null, bestS = -1;
        cands.forEach(function (c) {
          const s = textScore(c);
          if (s > bestS) { bestS = s; pick = c; }
        });
        return pick && pick.text ? { text: pick.text, conf: pick.conf, box: b.box.slice(), h: b.h, vertical: true, angle: winRot } : null;
      });
    });
  }

  function readBox(wk, rgba, w, h, b) {
    if (b.vertical) return readVerticalBox(wk, rgba, w, h, b);
    const cands = [];
    let stopped = false;
    let chain = Promise.resolve();
    VARIANTS.forEach(function (v, k) {
      chain = chain.then(function () {
        if (k === 3 && agree(cands)) stopped = true;
        if (k === 4 && !stopped && isGarbage(cands)) stopped = true;
        if (stopped) return null;
        return wk.recognize(cropPgm(rgba, w, h, b.box, b.h, v[0], v[1])).then(function (res) {
          const d = res.data || {};
          cands.push({ text: String(d.text || '').trim(), conf: Math.round(d.confidence || 0) });
        });
      });
    });
    return chain.then(function () {
      const votes = {};
      cands.forEach(function (c) {
        const a = parseArea(c.text);
        if (!a) return;
        const k = a.area + a.unit;
        if (!votes[k]) votes[k] = { sum: 0, best: c };
        votes[k].sum += 100 + c.conf;
        if (c.conf > votes[k].best.conf) votes[k].best = c;
      });
      let win = null;
      Object.keys(votes).forEach(function (k) { if (!win || votes[k].sum > win.sum) win = votes[k]; });
      let pick = win ? win.best : null;
      if (!pick) {
        let bestS = -1;
        cands.forEach(function (c) {
          if (!c.text) return;
          const bad = c.text.replace(/[A-Za-zА-Яа-яЁёӘәҒғҚқҢңӨөҰұҮүҺһІі0-9\s.,/-]/g, '').length;
          const s = c.conf - bad * 12;
          if (s > bestS) { bestS = s; pick = c; }
        });
      }
      return pick ? { text: pick.text, conf: pick.conf, box: b.box.slice(), ink: b.ink ? b.ink.slice() : null, h: b.h } : null;
    });
  }

  // Проверяет, нет ли сплошной тёмной горизонтальной линии (перегородки) в зазоре между строками.
  function hasHorizontalWallBetween(rgba, w, h, topInk, botInk) {
    const x0 = Math.max(0, Math.floor(Math.max(topInk[0], botInk[0])));
    const x1 = Math.min(w - 1, Math.ceil(Math.min(topInk[2], botInk[2])));
    const span = x1 - x0;
    if (span < 6) return false;
    const yStart = Math.max(0, Math.floor(topInk[3] + 1));
    const yEnd = Math.min(h - 1, Math.ceil(botInk[1] - 1));
    if (yEnd < yStart) return false;
    // оцениваем местный фон в зазоре по 85-му процентилю яркости (работает и на тёмных фото)
    const vals = [];
    for (let y = yStart; y <= yEnd; y++) {
      for (let x = x0; x <= x1; x++) {
        const o = (y * w + x) * 4;
        vals.push((rgba[o] * 299 + rgba[o + 1] * 587 + rgba[o + 2] * 114) / 1000);
      }
    }
    if (!vals.length) return false;
    vals.sort(function (a, b) { return a - b; });
    const bg = vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.85))];
    const thr = bg - 42;
    for (let y = yStart; y <= yEnd; y++) {
      let dark = 0;
      for (let x = x0; x <= x1; x++) {
        const o = (y * w + x) * 4;
        const lum = (rgba[o] * 299 + rgba[o + 1] * 587 + rgba[o + 2] * 114) / 1000;
        if (lum < thr) dark += 1;
      }
      if (dark / (span + 1) >= 0.80) return true;
    }
    return false;
  }

  function pickRoomName(rgba, w, h, texts, guess) {
    const items = [];
    texts.forEach(function (t) {
      const a = parseArea(t.text);
      const raw = a ? stripAreaFromText(t.text) : t.text;
      let nm = cleanName(raw, false);
      if (!nm && guess) {
        const s2 = cleanName(raw, true);
        if (s2 && guess(s2)) nm = s2;
      }
      if (!nm) return;
      const th = t.h || (t.box ? (t.vertical ? (t.box[2] - t.box[0]) : (t.box[3] - t.box[1])) : 12);
      const ink = t.ink || (t.box ? t.box : null);
      items.push({ nm: nm, conf: t.conf, box: t.box, ink: ink, h: th, vertical: !!t.vertical, hasArea: !!a });
    });
    if (!items.length) return '';

    // Склеиваем соседние горизонтальные строки одного многострочного названия.
    const hor = items.filter(function (x) { return !x.vertical && x.ink; }).sort(function (a, b) {
      return a.ink[1] - b.ink[1];
    });
    const used = new Uint8Array(hor.length);
    const groups = [];
    for (let i = 0; i < hor.length; i++) {
      if (used[i]) continue;
      used[i] = 1;
      const grp = [hor[i]];
      let last = hor[i];
      for (let j = i + 1; j < hor.length; j++) {
        if (used[j]) continue;
        const cur = hor[j];
        if (last.hasArea || cur.hasArea) continue;
        if (/[./]/.test(last.nm) || /[./]/.test(cur.nm)) continue;
        // строка с заглавной буквой и выносными элементами бывает до 2,2 раз выше строчной («Обеденный» / «зал»)
        const maxH = Math.max(last.h, cur.h), minH = Math.min(last.h, cur.h);
        if (maxH > 2.25 * minH) continue;
        const rawGapY = cur.ink[1] - last.ink[3];
        const cyLast = (last.ink[1] + last.ink[3]) * 0.5;
        const cyCur = (cur.ink[1] + cur.ink[3]) * 0.5;
        if (cyCur - cyLast < 0.7 * minH) continue;
        if (rawGapY > 1.35 * maxH || rawGapY < -0.35 * minH) continue;
        const ovX = Math.min(last.ink[2], cur.ink[2]) - Math.max(last.ink[0], cur.ink[0]);
        const minW = Math.min(last.ink[2] - last.ink[0], cur.ink[2] - cur.ink[0]);
        if (ovX < 0.25 * minW) continue;
        if (hasHorizontalWallBetween(rgba, w, h, last.ink, cur.ink)) continue;
        used[j] = 1;
        grp.push(cur);
        last = cur;
        if (grp.length >= 3) break;
      }
      const joined = grp.map(function (x) { return x.nm; }).join(' ');
      let confSum = 0;
      for (let k = 0; k < grp.length; k++) confSum += grp[k].conf;
      const avgConf = confSum / grp.length;
      groups.push({ nm: joined, score: avgConf + (grp.length > 1 ? 8 : 0) });
    }
    items.forEach(function (x) {
      if (x.vertical || !x.box) groups.push({ nm: x.nm, score: x.conf });
    });

    let best = null, bestScore = -1;
    groups.forEach(function (g) {
      if (g.score > bestScore) { bestScore = g.score; best = g.nm; }
    });
    return best || '';
  }

  function readLabels(rgba, w, h, rooms, opts) {
    const o = opts || {};
    const boxes = o.boxes || findTextBoxes(rgba, w, h, rooms, o);
    const guess = o.guessPurpose || (typeof FirePresets !== 'undefined' && FirePresets.guessPurpose) || null;
    const byRoom = {};
    rooms.forEach(function (r) { byRoom[r.id] = { roomId: r.id, texts: [], area: null, unit: null, name: '', purpose: null }; });
    const job = getWorker(o).then(function (wk) {
      let chain = Promise.resolve();
      boxes.forEach(function (b) {
        chain = chain.then(function () {
          return readBox(wk, rgba, w, h, b).then(function (t) {
            if (t && byRoom[b.roomId]) byRoom[b.roomId].texts.push(t);
          });
        });
      });
      return chain;
    }).then(function () {
      return rooms.map(function (r) {
        const lab = byRoom[r.id];
        let bestArea = null, bestScore = -1;
        lab.texts.forEach(function (t) {
          const a = parseArea(t.text);
          if (a) {
            const score = t.conf + (a.hasUnit ? 30 : 0);
            if (score > bestScore) { bestScore = score; bestArea = a; }
          }
        });
        if (bestArea) { lab.area = bestArea.area; lab.unit = bestArea.unit; }
        const bestName = pickRoomName(rgba, w, h, lab.texts, guess);
        if (bestName) {
          lab.name = bestName;
          lab.purpose = guess ? guess(bestName) : null;
        }
        return lab;
      });
    });
    return withTimeout(job, o.timeoutMs || 60000, 'чтение надписей');
  }

  // ---------- 4. масштаб ----------

  function polyArea(poly) {
    let s = 0;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) s += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
    return Math.abs(s) / 2;
  }

  function median(a) {
    const s = a.slice().sort(function (x, y) { return x - y; }), n = s.length;
    return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0;
  }

  function scaleFromLabels(rooms, labels, opts) {
    const tol = (opts && opts.tol) || 0.06;
    const px = {};
    rooms.forEach(function (r) { px[r.id] = r.px > 0 ? r.px : (r.poly ? polyArea(r.poly) : 0); });
    const s = [];
    labels.forEach(function (l) {
      if (l.area > 0 && px[l.roomId] > 0) s.push(Math.sqrt(px[l.roomId] / l.area));
    });
    if (s.length < 3) return null;
    // каждое значение проверяется как кандидат: берём то, с которым согласно больше всего помещений
    let bestIn = [], bestSpread = 1e9;
    s.forEach(function (c) {
      const inl = s.filter(function (v) { return Math.abs(v / c - 1) <= tol; });
      const m = median(inl);
      const dev = median(inl.map(function (v) { return Math.abs(v - m); })) / m;
      if (inl.length > bestIn.length || (inl.length === bestIn.length && dev < bestSpread)) { bestIn = inl; bestSpread = dev; }
    });
    if (bestIn.length < 3) return null;
    const scale = median(bestIn);
    const mn = Math.min.apply(null, bestIn), mx = Math.max.apply(null, bestIn);
    return {
      scale: scale, inliers: bestIn.length, total: s.length,
      share: Math.round(bestIn.length / s.length * 1000) / 1000, spread: Math.round((mx - mn) / scale * 1000) / 1000
    };
  }

  return {
    findTextBoxes: findTextBoxes, readLabels: readLabels, scaleFromLabels: scaleFromLabels,
    parseArea: parseArea, dispose: dispose, info: function () { return { core: state.core, simd: simdOk() }; },
    // для тестов
    _cropPgm: cropPgm, _pathsFor: pathsFor, _cleanName: cleanName
  };
}));
