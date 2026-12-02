/*
 * Движок нейросети сегментации плана этажа (формат firecalc-nn/1, docs/ai.md).
 * Чистый JS (Float32Array), без WebAssembly, WebGL и сторонних библиотек:
 * работает в браузере, в Web Worker и в Node.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FireNN = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const ACT_NONE = 0;
  const ACT_RELU = 1;
  const ACT_RELU6 = 2;

  function now() {
    return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
  }

  function parseAct(name) {
    if (!name || name === 'none') return ACT_NONE;
    if (name === 'relu') return ACT_RELU;
    if (name === 'relu6') return ACT_RELU6;
    throw new Error('Неизвестная активация: ' + name);
  }

  function applyActScalar(v, act) {
    if (act === ACT_RELU) return v > 0 ? v : 0;
    if (act === ACT_RELU6) return v <= 0 ? 0 : (v >= 6 ? 6 : v);
    return v;
  }

  function applyActRange(arr, start, end, act) {
    if (act === ACT_NONE) return;
    if (act === ACT_RELU) {
      for (let i = start; i < end; i++) {
        if (arr[i] < 0) arr[i] = 0;
      }
    } else if (act === ACT_RELU6) {
      for (let i = start; i < end; i++) {
        const v = arr[i];
        if (v < 0) arr[i] = 0;
        else if (v > 6) arr[i] = 6;
      }
    }
  }

  // ---------- загрузка модели и распаковка весов ----------

  function load(json, arrayBuffer) {
    const spec = typeof json === 'string' ? JSON.parse(json) : json;
    if (!spec || spec.format !== 'firecalc-nn/1') {
      throw new Error('Неподдерживаемый формат модели: ' + (spec ? spec.format : 'пусто'));
    }
    if (!spec.input || !Array.isArray(spec.input.mean) || !Array.isArray(spec.input.std) ||
        spec.input.mean.length !== 3 || spec.input.std.length !== 3) {
      throw new Error('Некорректное описание входа модели');
    }
    if (!Array.isArray(spec.graph) || spec.graph.length === 0 || !spec.output) {
      throw new Error('Пустой граф модели');
    }

    let ab = null;
    let baseOffset = 0;
    let byteLen = 0;
    if (arrayBuffer instanceof ArrayBuffer) {
      ab = arrayBuffer;
      byteLen = arrayBuffer.byteLength;
    } else if (ArrayBuffer.isView(arrayBuffer)) {
      ab = arrayBuffer.buffer;
      baseOffset = arrayBuffer.byteOffset;
      byteLen = arrayBuffer.byteLength;
    } else {
      throw new Error('Ожидался ArrayBuffer с весами модели');
    }

    const dv = new DataView(ab, baseOffset, byteLen);
    const layers = [];
    const lastUse = {};

    function markUse(name, step) {
      if (lastUse[name] === undefined || step > lastUse[name]) lastUse[name] = step;
    }

    for (let i = 0; i < spec.graph.length; i++) {
      const g = spec.graph[i];
      if (!g || !g.op || !g.out) throw new Error('Некорректный слой #' + i);

      if (g.op === 'conv') {
        const cin = g.cin | 0;
        const cout = g.cout | 0;
        const k = g.k | 0;
        const stride = g.stride | 0;
        const groups = g.groups === undefined ? 1 : (g.groups | 0);
        if (cin <= 0 || cout <= 0) throw new Error('Некорректные каналы в слое ' + g.out);
        if (k !== 1 && k !== 3) throw new Error('Неподдерживаемое ядро k=' + k + ' в слое ' + g.out);
        if (stride !== 1 && stride !== 2) throw new Error('Неподдерживаемый шаг stride=' + stride + ' в слое ' + g.out);
        if (groups !== 1 && !(groups === cin && cout === cin)) {
          throw new Error('Неподдерживаемое число групп groups=' + groups + ' в слое ' + g.out);
        }
        const act = parseAct(g.act);
        const perOut = (cin / groups) * k * k;
        const expectW = cout * perOut;
        if (!g.w || !g.ws || !g.b) throw new Error('Не заданы веса слоя ' + g.out);
        if (g.w.length !== expectW || g.ws.length !== cout || g.b.length !== cout) {
          throw new Error('Неверная длина весов слоя ' + g.out);
        }
        if (g.w.offset < 0 || g.w.offset + g.w.length > byteLen ||
            g.ws.offset < 0 || g.ws.offset + g.ws.length * 4 > byteLen ||
            g.b.offset < 0 || g.b.offset + g.b.length * 4 > byteLen) {
          throw new Error('Выход за границы файла весов в слое ' + g.out);
        }

        const qArr = new Int8Array(ab, baseOffset + g.w.offset, g.w.length);
        const w = new Float32Array(expectW);
        const b = new Float32Array(cout);
        const wsOff = g.ws.offset;
        const bOff = g.b.offset;
        for (let oc = 0; oc < cout; oc++) {
          const sc = dv.getFloat32(wsOff + oc * 4, true);
          b[oc] = dv.getFloat32(bOff + oc * 4, true);
          const off = oc * perOut;
          for (let j = 0; j < perOut; j++) {
            w[off + j] = qArr[off + j] * sc;
          }
        }
        markUse(g.in, i);
        layers.push({
          op: 'conv',
          inName: g.in,
          outName: g.out,
          cin: cin,
          cout: cout,
          k: k,
          stride: stride,
          groups: groups,
          act: act,
          w: w,
          b: b
        });
      } else if (g.op === 'upsample') {
        if (typeof g.in !== 'string') throw new Error('Некорректный вход upsample ' + g.out);
        markUse(g.in, i);
        layers.push({ op: 'upsample', inName: g.in, outName: g.out, fuseConcat: false });
      } else if (g.op === 'concat') {
        if (!Array.isArray(g.in) || g.in.length < 1) throw new Error('Некорректный вход concat ' + g.out);
        for (let j = 0; j < g.in.length; j++) markUse(g.in[j], i);
        layers.push({ op: 'concat', inNames: g.in.slice(), outName: g.out });
      } else if (g.op === 'add') {
        if (!Array.isArray(g.in) || g.in.length < 2) throw new Error('Некорректный вход add ' + g.out);
        for (let j = 0; j < g.in.length; j++) markUse(g.in[j], i);
        layers.push({ op: 'add', inNames: g.in.slice(), outName: g.out });
      } else {
        throw new Error('Неизвестный слой: ' + g.op);
      }
    }

    lastUse[spec.output] = layers.length;

    // Слияние upsample -> concat: записываем результат upsample сразу в срез буфера concat,
    // что экономит буфер и копирование на больших картах (до 16 МБ на 512 x 512).
    for (let i = 0; i + 1 < layers.length; i++) {
      if (layers[i].op === 'upsample' && layers[i + 1].op === 'concat') {
        const uName = layers[i].outName;
        if (uName !== spec.output && lastUse[uName] === i + 1) {
          const ins = layers[i + 1].inNames;
          let count = 0;
          for (let j = 0; j < ins.length; j++) if (ins[j] === uName) count += 1;
          if (count === 1) layers[i].fuseConcat = true;
        }
      }
    }

    return {
      format: spec.format,
      name: spec.name || '',
      version: spec.version || '',
      binSha256: spec.binSha256 || '',
      input: {
        size: spec.input.size | 0,
        multiple: (spec.input.multiple | 0) || 1,
        mean: [Number(spec.input.mean[0]), Number(spec.input.mean[1]), Number(spec.input.mean[2])],
        std: [Number(spec.input.std[0]), Number(spec.input.std[1]), Number(spec.input.std[2])]
      },
      classes: Array.isArray(spec.classes) ? spec.classes.slice() : [],
      layers: layers,
      output: spec.output,
      lastUse: lastUse,
      _arena: null,
      _planKey: '',
      _plan: null
    };
  }

  // ---------- предобработка изображения ----------

  function computeInputDims(w, h, inputCfg) {
    let inW = w;
    let inH = h;
    const target = inputCfg.size;
    const longest = w > h ? w : h;
    if (target > 0 && longest > target) {
      if (w >= h) {
        inW = target;
        inH = Math.max(1, Math.round(h * target / w));
      } else {
        inH = target;
        inW = Math.max(1, Math.round(w * target / h));
      }
    }
    const mult = inputCfg.multiple > 1 ? inputCfg.multiple : 1;
    const padW = mult > 1 ? Math.ceil(inW / mult) * mult : inW;
    const padH = mult > 1 ? Math.ceil(inH / mult) * mult : inH;
    return { inW: inW, inH: inH, padW: padW, padH: padH, scale: inW / w };
  }

  // Уменьшение с усреднением по площади (box filter), дополнение белым справа и снизу,
  // нормировка (v / 255 - mean) / std в раскладку CHW.
  function preprocess(rgba, w, h, inputCfg, dims, out) {
    const inW = dims.inW, inH = dims.inH, padW = dims.padW, padH = dims.padH;
    const padHW = padW * padH;
    const c1 = padHW, c2 = padHW * 2;
    const m0 = inputCfg.mean[0], m1 = inputCfg.mean[1], m2 = inputCfg.mean[2];
    const is0 = 1 / inputCfg.std[0], is1 = 1 / inputCfg.std[1], is2 = 1 / inputCfg.std[2];
    const inv255 = 1 / 255;
    const wp0 = (1 - m0) * is0, wp1 = (1 - m1) * is1, wp2 = (1 - m2) * is2;

    if (inW === w && inH === h) {
      for (let y = 0; y < inH; y++) {
        const sRow = y * w * 4;
        const dRow = y * padW;
        for (let x = 0; x < inW; x++) {
          const s = sRow + x * 4;
          const d = dRow + x;
          out[d] = (rgba[s] * inv255 - m0) * is0;
          out[c1 + d] = (rgba[s + 1] * inv255 - m1) * is1;
          out[c2 + d] = (rgba[s + 2] * inv255 - m2) * is2;
        }
        for (let x = inW; x < padW; x++) {
          const d = dRow + x;
          out[d] = wp0; out[c1 + d] = wp1; out[c2 + d] = wp2;
        }
      }
    } else {
      // Потоковое разделимое усреднение по площади: один проход по исходному снимку.
      out.fill(0, 0, padHW * 3);
      const sx = w / inW, sy = h / inH;
      const invSx = 1 / sx, invSy = 1 / sy;
      const xDst0 = new Int32Array(w);
      const xW0 = new Float32Array(w);
      const xW1 = new Float32Array(w);
      for (let ix = 0; ix < w; ix++) {
        let dx0 = Math.floor(ix * invSx);
        if (dx0 >= inW) dx0 = inW - 1;
        xDst0[ix] = dx0;
        const edge = (dx0 + 1) * sx;
        if (dx0 + 1 < inW && ix + 1 > edge) {
          const wl = (edge - ix) * invSx;
          xW0[ix] = wl;
          xW1[ix] = invSx - wl;
        } else {
          xW0[ix] = invSx;
          xW1[ix] = 0;
        }
      }

      const rowR = new Float32Array(inW);
      const rowG = new Float32Array(inW);
      const rowB = new Float32Array(inW);

      for (let iy = 0; iy < h; iy++) {
        rowR.fill(0);
        rowG.fill(0);
        rowB.fill(0);
        const sRow = iy * w * 4;
        for (let ix = 0; ix < w; ix++) {
          const s = sRow + ix * 4;
          const r = rgba[s], g = rgba[s + 1], b = rgba[s + 2];
          const dx0 = xDst0[ix], w0 = xW0[ix], w1 = xW1[ix];
          rowR[dx0] += r * w0;
          rowG[dx0] += g * w0;
          rowB[dx0] += b * w0;
          if (w1 > 0) {
            const dx1 = dx0 + 1;
            rowR[dx1] += r * w1;
            rowG[dx1] += g * w1;
            rowB[dx1] += b * w1;
          }
        }

        let dy0 = Math.floor(iy * invSy);
        if (dy0 >= inH) dy0 = inH - 1;
        const yEdge = (dy0 + 1) * sy;
        let wy0 = invSy, wy1 = 0;
        if (dy0 + 1 < inH && iy + 1 > yEdge) {
          wy0 = (yEdge - iy) * invSy;
          wy1 = invSy - wy0;
        }

        const dRow0 = dy0 * padW;
        for (let dx = 0; dx < inW; dx++) {
          const d = dRow0 + dx;
          out[d] += rowR[dx] * wy0;
          out[c1 + d] += rowG[dx] * wy0;
          out[c2 + d] += rowB[dx] * wy0;
        }
        if (wy1 > 0) {
          const dRow1 = (dy0 + 1) * padW;
          for (let dx = 0; dx < inW; dx++) {
            const d = dRow1 + dx;
            out[d] += rowR[dx] * wy1;
            out[c1 + d] += rowG[dx] * wy1;
            out[c2 + d] += rowB[dx] * wy1;
          }
        }
      }

      for (let y = 0; y < inH; y++) {
        const dRow = y * padW;
        for (let x = 0; x < inW; x++) {
          const d = dRow + x;
          out[d] = (out[d] * inv255 - m0) * is0;
          out[c1 + d] = (out[c1 + d] * inv255 - m1) * is1;
          out[c2 + d] = (out[c2 + d] * inv255 - m2) * is2;
        }
        for (let x = inW; x < padW; x++) {
          const d = dRow + x;
          out[d] = wp0; out[c1 + d] = wp1; out[c2 + d] = wp2;
        }
      }
    }

    for (let y = inH; y < padH; y++) {
      const dRow = y * padW;
      out.fill(wp0, dRow, dRow + padW);
      out.fill(wp1, c1 + dRow, c1 + dRow + padW);
      out.fill(wp2, c2 + dRow, c2 + dRow + padW);
    }
  }

  // ---------- слои ----------

  // 1x1 свертка (pointwise): матричное произведение с разбиением пространственной оси на плитки
  // по 256 точек (помещается в кэш L1) и блокировкой 2 выходных x 4 входных канала.
  function convPointwise(inp, out, cin, cout, inH, inW, stride, w, b, act) {
    if (stride === 2) {
      const outH = (inH + 1) >> 1;
      const outW = (inW + 1) >> 1;
      const inHW = inH * inW;
      const outHW = outH * outW;
      for (let oc = 0; oc < cout; oc++) {
        const oBase = oc * outHW;
        const wOff = oc * cin;
        const bc = b[oc];
        for (let oy = 0; oy < outH; oy++) {
          const iyRow = oy * 2 * inW;
          const oRow = oBase + oy * outW;
          for (let ox = 0; ox < outW; ox++) {
            const pIn = iyRow + ox * 2;
            let sum = bc;
            for (let ic = 0; ic < cin; ic++) {
              sum += w[wOff + ic] * inp[ic * inHW + pIn];
            }
            out[oRow + ox] = applyActScalar(sum, act);
          }
        }
      }
      return;
    }

    const hw = inH * inW;
    const TILE = 256;
    let oc = 0;

    // Основной цикл: по 2 выходных канала и по 4 входных за проход.
    for (; oc + 1 < cout; oc += 2) {
      const o0 = oc * hw;
      const o1 = (oc + 1) * hw;
      const w0Off = oc * cin;
      const w1Off = (oc + 1) * cin;
      const b0 = b[oc];
      const b1 = b[oc + 1];

      for (let p0 = 0; p0 < hw; p0 += TILE) {
        const p1 = p0 + TILE < hw ? p0 + TILE : hw;
        let ic = 0;

        if (cin >= 4) {
          const w00 = w[w0Off], w01 = w[w0Off + 1], w02 = w[w0Off + 2], w03 = w[w0Off + 3];
          const w10 = w[w1Off], w11 = w[w1Off + 1], w12 = w[w1Off + 2], w13 = w[w1Off + 3];
          const i1 = hw, i2 = hw * 2, i3 = hw * 3;
          for (let p = p0; p < p1; p++) {
            const x0 = inp[p], x1 = inp[i1 + p], x2 = inp[i2 + p], x3 = inp[i3 + p];
            out[o0 + p] = b0 + w00 * x0 + w01 * x1 + w02 * x2 + w03 * x3;
            out[o1 + p] = b1 + w10 * x0 + w11 * x1 + w12 * x2 + w13 * x3;
          }
          ic = 4;
        } else {
          out.fill(b0, o0 + p0, o0 + p1);
          out.fill(b1, o1 + p0, o1 + p1);
        }

        for (; ic + 3 < cin; ic += 4) {
          const w00 = w[w0Off + ic], w01 = w[w0Off + ic + 1], w02 = w[w0Off + ic + 2], w03 = w[w0Off + ic + 3];
          const w10 = w[w1Off + ic], w11 = w[w1Off + ic + 1], w12 = w[w1Off + ic + 2], w13 = w[w1Off + ic + 3];
          const i0 = ic * hw, i1 = i0 + hw, i2 = i1 + hw, i3 = i2 + hw;
          for (let p = p0; p < p1; p++) {
            const x0 = inp[i0 + p], x1 = inp[i1 + p], x2 = inp[i2 + p], x3 = inp[i3 + p];
            out[o0 + p] += w00 * x0 + w01 * x1 + w02 * x2 + w03 * x3;
            out[o1 + p] += w10 * x0 + w11 * x1 + w12 * x2 + w13 * x3;
          }
        }

        for (; ic < cin; ic++) {
          const w00 = w[w0Off + ic];
          const w10 = w[w1Off + ic];
          const i0 = ic * hw;
          for (let p = p0; p < p1; p++) {
            const x0 = inp[i0 + p];
            out[o0 + p] += w00 * x0;
            out[o1 + p] += w10 * x0;
          }
        }

        if (act !== ACT_NONE) {
          applyActRange(out, o0 + p0, o0 + p1, act);
          applyActRange(out, o1 + p0, o1 + p1, act);
        }
      }
    }

    // Нечетный остаток по выходным каналам.
    for (; oc < cout; oc++) {
      const o0 = oc * hw;
      const w0Off = oc * cin;
      const b0 = b[oc];
      for (let p0 = 0; p0 < hw; p0 += TILE) {
        const p1 = p0 + TILE < hw ? p0 + TILE : hw;
        let ic = 0;
        if (cin >= 4) {
          const w00 = w[w0Off], w01 = w[w0Off + 1], w02 = w[w0Off + 2], w03 = w[w0Off + 3];
          const i1 = hw, i2 = hw * 2, i3 = hw * 3;
          for (let p = p0; p < p1; p++) {
            out[o0 + p] = b0 + w00 * inp[p] + w01 * inp[i1 + p] + w02 * inp[i2 + p] + w03 * inp[i3 + p];
          }
          ic = 4;
        } else {
          out.fill(b0, o0 + p0, o0 + p1);
        }
        for (; ic + 3 < cin; ic += 4) {
          const w00 = w[w0Off + ic], w01 = w[w0Off + ic + 1], w02 = w[w0Off + ic + 2], w03 = w[w0Off + ic + 3];
          const i0 = ic * hw, i1 = i0 + hw, i2 = i1 + hw, i3 = i2 + hw;
          for (let p = p0; p < p1; p++) {
            out[o0 + p] += w00 * inp[i0 + p] + w01 * inp[i1 + p] + w02 * inp[i2 + p] + w03 * inp[i3 + p];
          }
        }
        for (; ic < cin; ic++) {
          const w00 = w[w0Off + ic];
          const i0 = ic * hw;
          for (let p = p0; p < p1; p++) {
            out[o0 + p] += w00 * inp[i0 + p];
          }
        }
        if (act !== ACT_NONE) applyActRange(out, o0 + p0, o0 + p1, act);
      }
    }
  }

  // Точка 3x3 с проверкой границ (общая для краев depthwise и обычной 3x3).
  function conv3x3PixelBorder(inp, cBase, inH, inW, iy, ix, w, wOff) {
    let sum = 0;
    for (let ky = -1; ky <= 1; ky++) {
      const y = iy + ky;
      if (y < 0 || y >= inH) continue;
      const rBase = cBase + y * inW;
      const kw = wOff + (ky + 1) * 3;
      if (ix > 0) sum += w[kw] * inp[rBase + ix - 1];
      sum += w[kw + 1] * inp[rBase + ix];
      if (ix + 1 < inW) sum += w[kw + 2] * inp[rBase + ix + 1];
    }
    return sum;
  }

  // Depthwise 3x3 свертка со скользящим окном без проверок границ внутри кадра.
  function convDepthwise3x3(inp, out, cin, inH, inW, stride, w, b, act) {
    const outH = stride === 1 ? inH : ((inH + 1) >> 1);
    const outW = stride === 1 ? inW : ((inW + 1) >> 1);
    const inHW = inH * inW;
    const outHW = outH * outW;

    if (inH < 3 || inW < 3) {
      for (let c = 0; c < cin; c++) {
        const cBase = c * inHW;
        const oBase = c * outHW;
        const wOff = c * 9;
        const bc = b[c];
        for (let oy = 0; oy < outH; oy++) {
          const iy = oy * stride;
          const oRow = oBase + oy * outW;
          for (let ox = 0; ox < outW; ox++) {
            const v = bc + conv3x3PixelBorder(inp, cBase, inH, inW, iy, ox * stride, w, wOff);
            out[oRow + ox] = applyActScalar(v, act);
          }
        }
      }
      return;
    }

    if (stride === 1) {
      for (let c = 0; c < cin; c++) {
        const cBase = c * inHW;
        const oBase = c * outHW;
        const wOff = c * 9;
        const w0 = w[wOff], w1 = w[wOff + 1], w2 = w[wOff + 2];
        const w3 = w[wOff + 3], w4 = w[wOff + 4], w5 = w[wOff + 5];
        const w6 = w[wOff + 6], w7 = w[wOff + 7], w8 = w[wOff + 8];
        const bc = b[c];

        // Верхняя строка (oy = 0).
        for (let ox = 0; ox < outW; ox++) {
          out[oBase + ox] = applyActScalar(bc + conv3x3PixelBorder(inp, cBase, inH, inW, 0, ox, w, wOff), act);
        }

        // Внутренние строки.
        for (let oy = 1; oy < inH - 1; oy++) {
          const r0 = cBase + (oy - 1) * inW;
          const r1 = r0 + inW;
          const r2 = r1 + inW;
          const oRow = oBase + oy * outW;

          // Левый край (ox = 0).
          const vl = bc + w1 * inp[r0] + w2 * inp[r0 + 1] +
            w4 * inp[r1] + w5 * inp[r1 + 1] +
            w7 * inp[r2] + w8 * inp[r2 + 1];
          out[oRow] = applyActScalar(vl, act);

          let a0 = inp[r0], b0 = inp[r0 + 1];
          let a1 = inp[r1], b1 = inp[r1 + 1];
          let a2 = inp[r2], b2 = inp[r2 + 1];

          if (act === ACT_RELU6) {
            for (let ox = 1; ox < inW - 1; ox++) {
              const c0 = inp[r0 + ox + 1];
              const c1 = inp[r1 + ox + 1];
              const c2 = inp[r2 + ox + 1];
              let v = bc + w0 * a0 + w1 * b0 + w2 * c0 + w3 * a1 + w4 * b1 + w5 * c1 + w6 * a2 + w7 * b2 + w8 * c2;
              if (v < 0) v = 0; else if (v > 6) v = 6;
              out[oRow + ox] = v;
              a0 = b0; b0 = c0; a1 = b1; b1 = c1; a2 = b2; b2 = c2;
            }
          } else if (act === ACT_RELU) {
            for (let ox = 1; ox < inW - 1; ox++) {
              const c0 = inp[r0 + ox + 1];
              const c1 = inp[r1 + ox + 1];
              const c2 = inp[r2 + ox + 1];
              let v = bc + w0 * a0 + w1 * b0 + w2 * c0 + w3 * a1 + w4 * b1 + w5 * c1 + w6 * a2 + w7 * b2 + w8 * c2;
              out[oRow + ox] = v > 0 ? v : 0;
              a0 = b0; b0 = c0; a1 = b1; b1 = c1; a2 = b2; b2 = c2;
            }
          } else {
            for (let ox = 1; ox < inW - 1; ox++) {
              const c0 = inp[r0 + ox + 1];
              const c1 = inp[r1 + ox + 1];
              const c2 = inp[r2 + ox + 1];
              out[oRow + ox] = bc + w0 * a0 + w1 * b0 + w2 * c0 + w3 * a1 + w4 * b1 + w5 * c1 + w6 * a2 + w7 * b2 + w8 * c2;
              a0 = b0; b0 = c0; a1 = b1; b1 = c1; a2 = b2; b2 = c2;
            }
          }

          // Правый край (ox = inW - 1).
          const vr = bc + w0 * a0 + w1 * b0 + w3 * a1 + w4 * b1 + w6 * a2 + w7 * b2;
          out[oRow + inW - 1] = applyActScalar(vr, act);
        }

        // Нижняя строка (oy = inH - 1).
        const oLast = oBase + (inH - 1) * outW;
        for (let ox = 0; ox < outW; ox++) {
          out[oLast + ox] = applyActScalar(bc + conv3x3PixelBorder(inp, cBase, inH, inW, inH - 1, ox, w, wOff), act);
        }
      }
      return;
    }

    // Depthwise 3x3 с шагом 2.
    const yInnerEnd = (inH - 2) >> 1;
    const xInnerEnd = (inW - 2) >> 1;

    for (let c = 0; c < cin; c++) {
      const cBase = c * inHW;
      const oBase = c * outHW;
      const wOff = c * 9;
      const w0 = w[wOff], w1 = w[wOff + 1], w2 = w[wOff + 2];
      const w3 = w[wOff + 3], w4 = w[wOff + 4], w5 = w[wOff + 5];
      const w6 = w[wOff + 6], w7 = w[wOff + 7], w8 = w[wOff + 8];
      const bc = b[c];

      // Верхняя строка (oy = 0, iy = 0).
      for (let ox = 0; ox < outW; ox++) {
        out[oBase + ox] = applyActScalar(bc + conv3x3PixelBorder(inp, cBase, inH, inW, 0, ox * 2, w, wOff), act);
      }

      // Внутренние строки (1 <= oy * 2 <= inH - 2).
      for (let oy = 1; oy <= yInnerEnd; oy++) {
        const iy = oy * 2;
        const r0 = cBase + (iy - 1) * inW;
        const r1 = r0 + inW;
        const r2 = r1 + inW;
        const oRow = oBase + oy * outW;

        // Левый край (ox = 0, ix = 0).
        const vl = bc + w1 * inp[r0] + w2 * inp[r0 + 1] +
          w4 * inp[r1] + w5 * inp[r1 + 1] +
          w7 * inp[r2] + w8 * inp[r2 + 1];
        out[oRow] = applyActScalar(vl, act);

        if (act === ACT_RELU6) {
          for (let ox = 1; ox <= xInnerEnd; ox++) {
            const ix = ox * 2;
            let v = bc +
              w0 * inp[r0 + ix - 1] + w1 * inp[r0 + ix] + w2 * inp[r0 + ix + 1] +
              w3 * inp[r1 + ix - 1] + w4 * inp[r1 + ix] + w5 * inp[r1 + ix + 1] +
              w6 * inp[r2 + ix - 1] + w7 * inp[r2 + ix] + w8 * inp[r2 + ix + 1];
            if (v < 0) v = 0; else if (v > 6) v = 6;
            out[oRow + ox] = v;
          }
        } else if (act === ACT_RELU) {
          for (let ox = 1; ox <= xInnerEnd; ox++) {
            const ix = ox * 2;
            let v = bc +
              w0 * inp[r0 + ix - 1] + w1 * inp[r0 + ix] + w2 * inp[r0 + ix + 1] +
              w3 * inp[r1 + ix - 1] + w4 * inp[r1 + ix] + w5 * inp[r1 + ix + 1] +
              w6 * inp[r2 + ix - 1] + w7 * inp[r2 + ix] + w8 * inp[r2 + ix + 1];
            out[oRow + ox] = v > 0 ? v : 0;
          }
        } else {
          for (let ox = 1; ox <= xInnerEnd; ox++) {
            const ix = ox * 2;
            out[oRow + ox] = bc +
              w0 * inp[r0 + ix - 1] + w1 * inp[r0 + ix] + w2 * inp[r0 + ix + 1] +
              w3 * inp[r1 + ix - 1] + w4 * inp[r1 + ix] + w5 * inp[r1 + ix + 1] +
              w6 * inp[r2 + ix - 1] + w7 * inp[r2 + ix] + w8 * inp[r2 + ix + 1];
          }
        }

        // Правый край (только при нечетной ширине inW).
        for (let ox = xInnerEnd + 1; ox < outW; ox++) {
          out[oRow + ox] = applyActScalar(bc + conv3x3PixelBorder(inp, cBase, inH, inW, iy, ox * 2, w, wOff), act);
        }
      }

      // Нижняя строка (при нечетной высоте inH).
      for (let oy = yInnerEnd + 1; oy < outH; oy++) {
        const iy = oy * 2;
        const oRow = oBase + oy * outW;
        for (let ox = 0; ox < outW; ox++) {
          out[oRow + ox] = applyActScalar(bc + conv3x3PixelBorder(inp, cBase, inH, inW, iy, ox * 2, w, wOff), act);
        }
      }
    }
  }

  // Накопление одной внутренней строки 3x3 (stride 1) в выходную строку (в кэше L1).
  function accRow3x3S1(inp, r0, r1, r2, inW, out, oRow, w, wOff, initVal, isFirst) {
    const w0 = w[wOff], w1 = w[wOff + 1], w2 = w[wOff + 2];
    const w3 = w[wOff + 3], w4 = w[wOff + 4], w5 = w[wOff + 5];
    const w6 = w[wOff + 6], w7 = w[wOff + 7], w8 = w[wOff + 8];
    const vl = w1 * inp[r0] + w2 * inp[r0 + 1] +
      w4 * inp[r1] + w5 * inp[r1 + 1] +
      w7 * inp[r2] + w8 * inp[r2 + 1];
    let a0 = inp[r0], b0 = inp[r0 + 1];
    let a1 = inp[r1], b1 = inp[r1 + 1];
    let a2 = inp[r2], b2 = inp[r2 + 1];

    if (isFirst) {
      out[oRow] = initVal + vl;
      for (let ox = 1; ox < inW - 1; ox++) {
        const c0 = inp[r0 + ox + 1];
        const c1 = inp[r1 + ox + 1];
        const c2 = inp[r2 + ox + 1];
        out[oRow + ox] = initVal + w0 * a0 + w1 * b0 + w2 * c0 + w3 * a1 + w4 * b1 + w5 * c1 + w6 * a2 + w7 * b2 + w8 * c2;
        a0 = b0; b0 = c0; a1 = b1; b1 = c1; a2 = b2; b2 = c2;
      }
      out[oRow + inW - 1] = initVal + w0 * a0 + w1 * b0 + w3 * a1 + w4 * b1 + w6 * a2 + w7 * b2;
    } else {
      out[oRow] += vl;
      for (let ox = 1; ox < inW - 1; ox++) {
        const c0 = inp[r0 + ox + 1];
        const c1 = inp[r1 + ox + 1];
        const c2 = inp[r2 + ox + 1];
        out[oRow + ox] += w0 * a0 + w1 * b0 + w2 * c0 + w3 * a1 + w4 * b1 + w5 * c1 + w6 * a2 + w7 * b2 + w8 * c2;
        a0 = b0; b0 = c0; a1 = b1; b1 = c1; a2 = b2; b2 = c2;
      }
      out[oRow + inW - 1] += w0 * a0 + w1 * b0 + w3 * a1 + w4 * b1 + w6 * a2 + w7 * b2;
    }
  }

  // Накопление одной внутренней строки 3x3 (stride 2) в выходную строку (в кэше L1).
  function accRow3x3S2(inp, r0, r1, r2, inW, out, oRow, outW, xInnerEnd, w, wOff, initVal, isFirst) {
    const w0 = w[wOff], w1 = w[wOff + 1], w2 = w[wOff + 2];
    const w3 = w[wOff + 3], w4 = w[wOff + 4], w5 = w[wOff + 5];
    const w6 = w[wOff + 6], w7 = w[wOff + 7], w8 = w[wOff + 8];
    const vl = w1 * inp[r0] + w2 * inp[r0 + 1] +
      w4 * inp[r1] + w5 * inp[r1 + 1] +
      w7 * inp[r2] + w8 * inp[r2 + 1];

    if (isFirst) {
      out[oRow] = initVal + vl;
      for (let ox = 1; ox <= xInnerEnd; ox++) {
        const ix = ox * 2;
        out[oRow + ox] = initVal +
          w0 * inp[r0 + ix - 1] + w1 * inp[r0 + ix] + w2 * inp[r0 + ix + 1] +
          w3 * inp[r1 + ix - 1] + w4 * inp[r1 + ix] + w5 * inp[r1 + ix + 1] +
          w6 * inp[r2 + ix - 1] + w7 * inp[r2 + ix] + w8 * inp[r2 + ix + 1];
      }
      for (let ox = xInnerEnd + 1; ox < outW; ox++) {
        const ix = ox * 2;
        out[oRow + ox] = initVal +
          w0 * inp[r0 + ix - 1] + w1 * inp[r0 + ix] +
          w3 * inp[r1 + ix - 1] + w4 * inp[r1 + ix] +
          w6 * inp[r2 + ix - 1] + w7 * inp[r2 + ix];
      }
    } else {
      out[oRow] += vl;
      for (let ox = 1; ox <= xInnerEnd; ox++) {
        const ix = ox * 2;
        out[oRow + ox] +=
          w0 * inp[r0 + ix - 1] + w1 * inp[r0 + ix] + w2 * inp[r0 + ix + 1] +
          w3 * inp[r1 + ix - 1] + w4 * inp[r1 + ix] + w5 * inp[r1 + ix + 1] +
          w6 * inp[r2 + ix - 1] + w7 * inp[r2 + ix] + w8 * inp[r2 + ix + 1];
      }
      for (let ox = xInnerEnd + 1; ox < outW; ox++) {
        const ix = ox * 2;
        out[oRow + ox] +=
          w0 * inp[r0 + ix - 1] + w1 * inp[r0 + ix] +
          w3 * inp[r1 + ix - 1] + w4 * inp[r1 + ix] +
          w6 * inp[r2 + ix - 1] + w7 * inp[r2 + ix];
      }
    }
  }

  // Обычная 3x3 свертка (groups = 1): построчная обработка без доп. памяти (im2col не нужен).
  function conv3x3Generic(inp, out, cin, cout, inH, inW, stride, w, b, act) {
    const outH = stride === 1 ? inH : ((inH + 1) >> 1);
    const outW = stride === 1 ? inW : ((inW + 1) >> 1);
    const inHW = inH * inW;
    const outHW = outH * outW;
    const xInnerEnd = (inW - 2) >> 1;

    for (let oy = 0; oy < outH; oy++) {
      const iy = oy * stride;
      const isInnerY = inH >= 3 && inW >= 3 && iy >= 1 && iy <= inH - 2;

      for (let oc = 0; oc < cout; oc++) {
        const oRow = oc * outHW + oy * outW;
        const wOcOff = oc * cin * 9;
        const bc = b[oc];

        if (isInnerY) {
          const rowOff = (iy - 1) * inW;
          if (stride === 1) {
            for (let ic = 0; ic < cin; ic++) {
              const r0 = ic * inHW + rowOff;
              accRow3x3S1(inp, r0, r0 + inW, r0 + inW * 2, inW, out, oRow, w, wOcOff + ic * 9, bc, ic === 0);
            }
          } else {
            for (let ic = 0; ic < cin; ic++) {
              const r0 = ic * inHW + rowOff;
              accRow3x3S2(inp, r0, r0 + inW, r0 + inW * 2, inW, out, oRow, outW, xInnerEnd, w, wOcOff + ic * 9, bc, ic === 0);
            }
          }
          if (act !== ACT_NONE) applyActRange(out, oRow, oRow + outW, act);
        } else {
          for (let ox = 0; ox < outW; ox++) {
            const ix = ox * stride;
            let sum = bc;
            for (let ic = 0; ic < cin; ic++) {
              sum += conv3x3PixelBorder(inp, ic * inHW, inH, inW, iy, ix, w, wOcOff + ic * 9);
            }
            out[oRow + ox] = applyActScalar(sum, act);
          }
        }
      }
    }
  }

  // Билинейное увеличение в 2 раза (align_corners = false, края зажаты).
  // Разделимый проход по строкам: сначала по X (веса 0.75 / 0.25), затем по Y.
  function upsample2x(inp, out, cCount, inH, inW) {
    const outH = inH * 2;
    const outW = inW * 2;
    const inHW = inH * inW;
    const outHW = outH * outW;
    let cur = new Float32Array(outW);
    let nxt = new Float32Array(outW);

    function hUp(srcBase, dst) {
      dst[0] = inp[srcBase];
      for (let x = 0; x < inW - 1; x++) {
        const a = inp[srcBase + x];
        const b = inp[srcBase + x + 1];
        dst[x * 2 + 1] = 0.75 * a + 0.25 * b;
        dst[x * 2 + 2] = 0.25 * a + 0.75 * b;
      }
      dst[outW - 1] = inp[srcBase + inW - 1];
    }

    for (let c = 0; c < cCount; c++) {
      const iBase = c * inHW;
      const oBase = c * outHW;
      hUp(iBase, cur);
      out.set(cur, oBase);

      for (let iy = 0; iy < inH - 1; iy++) {
        hUp(iBase + (iy + 1) * inW, nxt);
        const oRow1 = oBase + (iy * 2 + 1) * outW;
        const oRow2 = oRow1 + outW;
        for (let ox = 0; ox < outW; ox++) {
          const a = cur[ox];
          const b = nxt[ox];
          out[oRow1 + ox] = 0.75 * a + 0.25 * b;
          out[oRow2 + ox] = 0.25 * a + 0.75 * b;
        }
        const tmp = cur; cur = nxt; nxt = tmp;
      }

      out.set(cur, oBase + (outH - 1) * outW);
    }
  }

  // Depthwise 1x1 свертка (на случай k = 1 и groups = cin > 1).
  function convDepthwise1x1(inp, out, cin, inH, inW, stride, w, b, act) {
    const outH = stride === 1 ? inH : ((inH + 1) >> 1);
    const outW = stride === 1 ? inW : ((inW + 1) >> 1);
    const inHW = inH * inW;
    const outHW = outH * outW;
    if (stride === 1) {
      for (let c = 0; c < cin; c++) {
        const base = c * inHW;
        const wc = w[c], bc = b[c];
        for (let p = 0; p < inHW; p++) {
          out[base + p] = applyActScalar(bc + wc * inp[base + p], act);
        }
      }
      return;
    }
    for (let c = 0; c < cin; c++) {
      const iBase = c * inHW, oBase = c * outHW;
      const wc = w[c], bc = b[c];
      for (let oy = 0; oy < outH; oy++) {
        const iRow = iBase + oy * 2 * inW;
        const oRow = oBase + oy * outW;
        for (let ox = 0; ox < outW; ox++) {
          out[oRow + ox] = applyActScalar(bc + wc * inp[iRow + ox * 2], act);
        }
      }
    }
  }

  // ---------- планировщик единой арены буферов ----------

  // Статический расчет смещений в едином буфере Float32Array (best-fit со слиянием
  // свободных интервалов): устраняет фрагментацию и повторные выделения памяти.
  function planArena(model, padC, padH, padW, ownInput) {
    const layers = model.layers;
    const lastUse = model.lastUse;
    const freeList = [];
    const live = {};
    let arenaLen = 0;

    function allocSlice(len) {
      const alen = (len + 3) & ~3;
      let bestIdx = -1;
      let bestSize = Infinity;
      for (let i = 0; i < freeList.length; i++) {
        const sz = freeList[i].end - freeList[i].start;
        if (sz >= alen && sz < bestSize) {
          bestSize = sz;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0) {
        const iv = freeList[bestIdx];
        const start = iv.start;
        if (iv.end - iv.start === alen) freeList.splice(bestIdx, 1);
        else iv.start = start + alen;
        return { start: start, end: start + alen };
      }
      if (freeList.length > 0 && freeList[freeList.length - 1].end === arenaLen) {
        const tail = freeList.pop();
        const start = tail.start;
        arenaLen = start + alen;
        return { start: start, end: arenaLen };
      }
      const start = arenaLen;
      arenaLen += alen;
      return { start: start, end: arenaLen };
    }

    function freeSlice(slot) {
      let s = slot.start, e = slot.end;
      let pos = 0;
      while (pos < freeList.length && freeList[pos].end < s) pos += 1;
      if (pos < freeList.length && freeList[pos].end === s) {
        s = freeList[pos].start;
        freeList.splice(pos, 1);
      }
      if (pos < freeList.length && freeList[pos].start === e) {
        e = freeList[pos].end;
        freeList.splice(pos, 1);
      }
      freeList.splice(pos, 0, { start: s, end: e });
    }

    function releaseName(name) {
      const t = live[name];
      if (!t) return;
      delete live[name];
      if (t.slot) freeSlice(t.slot);
    }

    const inputLen = padC * padH * padW;
    const inputSlot = ownInput ? allocSlice(inputLen) : null;
    live.input = { c: padC, h: padH, w: padW, len: inputLen, slot: inputSlot };

    const steps = new Array(layers.length);
    for (let i = 0; i < layers.length; i++) {
      const L = layers[i];
      if (L.op === 'conv') {
        const src = live[L.inName];
        if (!src) throw new Error('Не найден тензор ' + L.inName);
        if (src.c !== L.cin) throw new Error('Несовпадение каналов в слое ' + L.outName);
        const outH = L.stride === 1 ? src.h : ((src.h + 1) >> 1);
        const outW = L.stride === 1 ? src.w : ((src.w + 1) >> 1);
        const outLen = L.cout * outH * outW;
        const slot = allocSlice(outLen);
        steps[i] = { outOffset: slot.start, outLen: outLen, outC: L.cout, outH: outH, outW: outW };
        if (L.inName !== L.outName && lastUse[L.inName] === i) releaseName(L.inName);
        live[L.outName] = { c: L.cout, h: outH, w: outW, len: outLen, slot: slot };
        if (lastUse[L.outName] === undefined) releaseName(L.outName);
      } else if (L.op === 'upsample' && L.fuseConcat) {
        const nextL = layers[i + 1];
        const src = live[L.inName];
        if (!src) throw new Error('Не найден тензор ' + L.inName);
        const upH = src.h * 2;
        const upW = src.w * 2;
        let totalC = 0;
        for (let j = 0; j < nextL.inNames.length; j++) {
          const nm = nextL.inNames[j];
          if (nm === L.outName) {
            totalC += src.c;
          } else {
            const t = live[nm];
            if (!t) throw new Error('Не найден тензор ' + nm);
            if (t.h !== upH || t.w !== upW) throw new Error('Несовпадение размеров в concat ' + nextL.outName);
            totalC += t.c;
          }
        }
        const outLen = totalC * upH * upW;
        const slot = allocSlice(outLen);
        steps[i] = { outOffset: slot.start, outLen: outLen, outC: totalC, outH: upH, outW: upW };
        if (L.inName !== nextL.outName && lastUse[L.inName] <= i + 1) releaseName(L.inName);
        for (let j = 0; j < nextL.inNames.length; j++) {
          const nm = nextL.inNames[j];
          if (nm !== L.outName && nm !== nextL.outName && lastUse[nm] <= i + 1) releaseName(nm);
        }
        live[nextL.outName] = { c: totalC, h: upH, w: upW, len: outLen, slot: slot };
        if (lastUse[nextL.outName] === undefined) releaseName(nextL.outName);
        i += 1;
      } else if (L.op === 'upsample') {
        const src = live[L.inName];
        if (!src) throw new Error('Не найден тензор ' + L.inName);
        const outH = src.h * 2;
        const outW = src.w * 2;
        const outLen = src.c * outH * outW;
        const slot = allocSlice(outLen);
        steps[i] = { outOffset: slot.start, outLen: outLen, outC: src.c, outH: outH, outW: outW };
        if (L.inName !== L.outName && lastUse[L.inName] === i) releaseName(L.inName);
        live[L.outName] = { c: src.c, h: outH, w: outW, len: outLen, slot: slot };
        if (lastUse[L.outName] === undefined) releaseName(L.outName);
      } else if (L.op === 'concat') {
        const first = live[L.inNames[0]];
        if (!first) throw new Error('Не найден тензор ' + L.inNames[0]);
        const h = first.h, w = first.w;
        let totalC = 0;
        for (let j = 0; j < L.inNames.length; j++) {
          const t = live[L.inNames[j]];
          if (!t) throw new Error('Не найден тензор ' + L.inNames[j]);
          if (t.h !== h || t.w !== w) throw new Error('Несовпадение размеров в concat ' + L.outName);
          totalC += t.c;
        }
        const outLen = totalC * h * w;
        const slot = allocSlice(outLen);
        steps[i] = { outOffset: slot.start, outLen: outLen, outC: totalC, outH: h, outW: w };
        for (let j = 0; j < L.inNames.length; j++) {
          if (L.inNames[j] !== L.outName && lastUse[L.inNames[j]] === i) releaseName(L.inNames[j]);
        }
        live[L.outName] = { c: totalC, h: h, w: w, len: outLen, slot: slot };
        if (lastUse[L.outName] === undefined) releaseName(L.outName);
      } else if (L.op === 'add') {
        const a = live[L.inNames[0]];
        if (!a) throw new Error('Не найден тензор ' + L.inNames[0]);
        for (let j = 1; j < L.inNames.length; j++) {
          const t = live[L.inNames[j]];
          if (!t || t.c !== a.c || t.h !== a.h || t.w !== a.w) {
            throw new Error('Несовпадение размеров в add ' + L.outName);
          }
        }
        const slot = allocSlice(a.len);
        steps[i] = { outOffset: slot.start, outLen: a.len, outC: a.c, outH: a.h, outW: a.w };
        for (let j = 0; j < L.inNames.length; j++) {
          if (L.inNames[j] !== L.outName && lastUse[L.inNames[j]] === i) releaseName(L.inNames[j]);
        }
        live[L.outName] = { c: a.c, h: a.h, w: a.w, len: a.len, slot: slot };
        if (lastUse[L.outName] === undefined) releaseName(L.outName);
      }
    }

    if (!live[model.output]) throw new Error('Выходной тензор не вычислен: ' + model.output);
    return {
      arenaLen: arenaLen,
      inputOffset: inputSlot ? inputSlot.start : -1,
      inputLen: inputLen,
      steps: steps
    };
  }

  function getPlanAndArena(model, padC, padH, padW, ownInput) {
    const key = padC + 'x' + padH + 'x' + padW + ':' + (ownInput ? 1 : 0);
    let plan = model._planKey === key ? model._plan : null;
    if (!plan) {
      plan = planArena(model, padC, padH, padW, ownInput);
      model._planKey = key;
      model._plan = plan;
    }
    if (!model._arena || model._arena.length < plan.arenaLen) {
      model._arena = new Float32Array(plan.arenaLen);
    }
    return { plan: plan, arena: model._arena };
  }

  // ---------- исполнение графа на единой арене ----------

  function runGraph(model, plan, arena, externalInput, padC, padH, padW) {
    const live = {};
    if (plan.inputOffset >= 0) {
      live.input = {
        c: padC, h: padH, w: padW,
        data: arena.subarray(plan.inputOffset, plan.inputOffset + plan.inputLen)
      };
    } else {
      live.input = { c: padC, h: padH, w: padW, data: externalInput };
    }

    const layers = model.layers;
    const steps = plan.steps;
    const lastUse = model.lastUse;

    for (let i = 0; i < layers.length; i++) {
      const L = layers[i];
      const st = steps[i];
      const outData = arena.subarray(st.outOffset, st.outOffset + st.outLen);

      if (L.op === 'conv') {
        const src = live[L.inName];
        if (L.k === 1) {
          if (L.groups === 1) {
            convPointwise(src.data, outData, L.cin, L.cout, src.h, src.w, L.stride, L.w, L.b, L.act);
          } else {
            convDepthwise1x1(src.data, outData, L.cin, src.h, src.w, L.stride, L.w, L.b, L.act);
          }
        } else if (L.groups === L.cin && L.cout === L.cin) {
          convDepthwise3x3(src.data, outData, L.cin, src.h, src.w, L.stride, L.w, L.b, L.act);
        } else {
          conv3x3Generic(src.data, outData, L.cin, L.cout, src.h, src.w, L.stride, L.w, L.b, L.act);
        }
        if (L.inName !== L.outName && lastUse[L.inName] === i) delete live[L.inName];
        live[L.outName] = { c: st.outC, h: st.outH, w: st.outW, data: outData };
      } else if (L.op === 'upsample' && L.fuseConcat) {
        const nextL = layers[i + 1];
        const src = live[L.inName];
        const hw = st.outH * st.outW;
        let cOff = 0;
        for (let j = 0; j < nextL.inNames.length; j++) {
          const nm = nextL.inNames[j];
          if (nm === L.outName) {
            const slice = outData.subarray(cOff * hw, (cOff + src.c) * hw);
            upsample2x(src.data, slice, src.c, src.h, src.w);
            cOff += src.c;
          } else {
            const t = live[nm];
            outData.set(t.data, cOff * hw);
            cOff += t.c;
          }
        }
        if (L.inName !== nextL.outName && lastUse[L.inName] <= i + 1) delete live[L.inName];
        for (let j = 0; j < nextL.inNames.length; j++) {
          const nm = nextL.inNames[j];
          if (nm !== L.outName && nm !== nextL.outName && lastUse[nm] <= i + 1) delete live[nm];
        }
        live[nextL.outName] = { c: st.outC, h: st.outH, w: st.outW, data: outData };
        i += 1;
      } else if (L.op === 'upsample') {
        const src = live[L.inName];
        upsample2x(src.data, outData, src.c, src.h, src.w);
        if (L.inName !== L.outName && lastUse[L.inName] === i) delete live[L.inName];
        live[L.outName] = { c: st.outC, h: st.outH, w: st.outW, data: outData };
      } else if (L.op === 'concat') {
        let off = 0;
        for (let j = 0; j < L.inNames.length; j++) {
          const t = live[L.inNames[j]];
          outData.set(t.data, off);
          off += t.data.length;
        }
        for (let j = 0; j < L.inNames.length; j++) {
          if (L.inNames[j] !== L.outName && lastUse[L.inNames[j]] === i) delete live[L.inNames[j]];
        }
        live[L.outName] = { c: st.outC, h: st.outH, w: st.outW, data: outData };
      } else if (L.op === 'add') {
        const a = live[L.inNames[0]];
        const b0 = live[L.inNames[1]];
        const ad = a.data, bd = b0.data;
        const len = st.outLen;
        for (let p = 0; p < len; p++) outData[p] = ad[p] + bd[p];
        for (let j = 2; j < L.inNames.length; j++) {
          const td = live[L.inNames[j]].data;
          for (let p = 0; p < len; p++) outData[p] += td[p];
        }
        for (let j = 0; j < L.inNames.length; j++) {
          if (L.inNames[j] !== L.outName && lastUse[L.inNames[j]] === i) delete live[L.inNames[j]];
        }
        live[L.outName] = { c: st.outC, h: st.outH, w: st.outW, data: outData };
      }
    }

    return live[model.output];
  }

  // ---------- публичный запуск ----------

  function run(model, rgba, w, h, opts) {
    const t0 = now();
    if (!model || !model.layers) throw new Error('Некорректная модель');
    if (!rgba || !(w > 0) || !(h > 0)) throw new Error('Некорректное изображение');
    const dims = computeInputDims(w | 0, h | 0, model.input);
    const pa = getPlanAndArena(model, 3, dims.padH, dims.padW, true);
    const inputSlice = pa.arena.subarray(pa.plan.inputOffset, pa.plan.inputOffset + pa.plan.inputLen);
    preprocess(rgba, w | 0, h | 0, model.input, dims, inputSlice);

    const outTensor = runGraph(model, pa.plan, pa.arena, null, 3, dims.padH, dims.padW);
    const C = outTensor.c;
    const outPadH = outTensor.h;
    const outPadW = outTensor.w;
    const cropH = dims.inH < outPadH ? dims.inH : outPadH;
    const cropW = dims.inW < outPadW ? dims.inW : outPadW;
    const padHW = outPadH * outPadW;
    const data = outTensor.data;
    const labels = new Uint8Array(cropW * cropH);

    if (C === 4) {
      const o1 = padHW, o2 = padHW * 2, o3 = padHW * 3;
      for (let y = 0; y < cropH; y++) {
        const sRow = y * outPadW;
        const dRow = y * cropW;
        for (let x = 0; x < cropW; x++) {
          const p = sRow + x;
          let bestC = 0, bestV = data[p];
          let v = data[o1 + p]; if (v > bestV) { bestV = v; bestC = 1; }
          v = data[o2 + p]; if (v > bestV) { bestV = v; bestC = 2; }
          v = data[o3 + p]; if (v > bestV) { bestV = v; bestC = 3; }
          labels[dRow + x] = bestC;
        }
      }
    } else {
      for (let y = 0; y < cropH; y++) {
        const sRow = y * outPadW;
        const dRow = y * cropW;
        for (let x = 0; x < cropW; x++) {
          const p = sRow + x;
          let bestC = 0, bestV = data[p];
          for (let c = 1; c < C; c++) {
            const v = data[c * padHW + p];
            if (v > bestV) { bestV = v; bestC = c; }
          }
          labels[dRow + x] = bestC;
        }
      }
    }

    const res = {
      labels: labels,
      w: cropW,
      h: cropH,
      scale: dims.scale,
      ms: Math.round(now() - t0)
    };

    if (opts && opts.returnLogits) {
      const cropped = new Float32Array(C * cropH * cropW);
      const cropHW = cropH * cropW;
      for (let c = 0; c < C; c++) {
        const sc = c * padHW;
        const dc = c * cropHW;
        for (let y = 0; y < cropH; y++) {
          cropped.set(data.subarray(sc + y * outPadW, sc + y * outPadW + cropW), dc + y * cropW);
        }
      }
      res.logits = cropped;
      res.c = C;
    }

    return res;
  }

  // Прямой прогон по готовому тензору CHW (для модульных тестов отдельных слоев).
  function runTensor(model, inputData, c, h, w) {
    const pa = getPlanAndArena(model, c, h, w, false);
    const out = runGraph(model, pa.plan, pa.arena, inputData, c, h, w);
    const copy = new Float32Array(out.data.length);
    copy.set(out.data);
    return { c: out.c, h: out.h, w: out.w, data: copy };
  }

  return {
    load: load,
    run: run,
    _runTensor: runTensor,
    _computeInputDims: computeInputDims
  };
}));
