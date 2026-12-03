/*
 * Замер скорости и памяти движка js/nn.js на эталонной архитектуре U-Net (512 x 512).
 *
 * Запуск:
 *   node tools/ai/bench-nn.js
 */
'use strict';
const { performance } = require('node:perf_hooks');
const NN = require('../../js/nn.js');

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Сборка эталонного U-Net из docs/briefs/ai-infer.md со случайными весами.
function buildReferenceModel(seed) {
  const rnd = mulberry32(seed || 1337);
  const chunks = [];
  const graph = [];
  let offset = 0;

  function align4() {
    const rem = offset % 4;
    if (rem) {
      chunks.push(Buffer.alloc(4 - rem));
      offset += 4 - rem;
    }
  }

  function addConv(inName, outName, cin, cout, k, stride, groups, act) {
    const perOut = (cin / groups) * k * k;
    const wLen = cout * perOut;
    const q = Buffer.alloc(wLen);
    for (let i = 0; i < wLen; i++) {
      q.writeInt8(Math.round((rnd() * 2 - 1) * 127), i);
    }
    const scale = 1 / Math.sqrt(Math.max(1, perOut)) / 127;
    const ws = Buffer.alloc(cout * 4);
    const b = Buffer.alloc(cout * 4);
    for (let oc = 0; oc < cout; oc++) {
      ws.writeFloatLE(scale * (0.5 + rnd()), oc * 4);
      b.writeFloatLE((rnd() - 0.5) * 0.2, oc * 4);
    }
    align4();
    const wOff = offset; chunks.push(q); offset += q.length;
    align4();
    const wsOff = offset; chunks.push(ws); offset += ws.length;
    align4();
    const bOff = offset; chunks.push(b); offset += b.length;

    graph.push({
      op: 'conv', in: inName, out: outName,
      cin: cin, cout: cout, k: k, stride: stride, groups: groups, act: act,
      w: { offset: wOff, length: wLen },
      ws: { offset: wsOff, length: cout },
      b: { offset: bOff, length: cout }
    });
  }

  function addDwPw(inName, prefix, cin, cout, stride) {
    addConv(inName, prefix + '_dw', cin, cin, 3, stride, cin, 'relu6');
    addConv(prefix + '_dw', prefix + '_pw', cin, cout, 1, 1, 1, 'relu6');
    return prefix + '_pw';
  }

  // Ствол: conv3x3 s1 (3 -> 8 @ 512), conv3x3 s2 (8 -> 16 @ 256)
  addConv('input', 's0', 3, 8, 3, 1, 1, 'relu6');
  addConv('s0', 'e0', 8, 16, 3, 2, 1, 'relu6');

  // 4 стадии энкодера: [dw s2 + pw до 24, 32, 48, 64, затем еще dw s1 + pw]
  const widths = [24, 32, 48, 64];
  const skips = [
    { name: 's0', c: 8 },
    { name: 'e0', c: 16 }
  ];
  let cur = 'e0';
  let curC = 16;
  for (let s = 0; s < widths.length; s++) {
    const wOut = widths[s];
    const t1 = addDwPw(cur, 'e' + (s + 1) + 'a', curC, wOut, 2);
    const t2 = addDwPw(t1, 'e' + (s + 1) + 'b', wOut, wOut, 1);
    cur = t2;
    curC = wOut;
    if (s < widths.length - 1) skips.push({ name: cur, c: curC });
  }

  // Декодер: на каждом уровне upsample, concat со скипом, pw к ширине скипа, dw 3x3 + pw
  for (let d = skips.length - 1; d >= 0; d--) {
    const sk = skips[d];
    const uName = 'u' + d;
    const cName = 'c' + d;
    const pName = 'dp' + d;
    graph.push({ op: 'upsample', in: cur, out: uName });
    graph.push({ op: 'concat', in: [uName, sk.name], out: cName });
    addConv(cName, pName, curC + sk.c, sk.c, 1, 1, 1, 'relu6');
    cur = addDwPw(pName, 'd' + d, sk.c, sk.c, 1);
    curC = sk.c;
  }

  // Финальный pointwise в 4 класса на полном разрешении (без активации)
  addConv(cur, 'logits', curC, 4, 1, 1, 1, 'none');

  const bin = Buffer.concat(chunks);
  const spec = {
    format: 'firecalc-nn/1',
    name: 'bench-ref-unet',
    version: '0.1.0',
    binSha256: 'bench',
    input: { size: 512, multiple: 32, mean: [0.5, 0.5, 0.5], std: [0.25, 0.25, 0.25] },
    classes: ['outside', 'wall', 'opening', 'room'],
    graph: graph,
    output: 'logits'
  };
  return { spec: spec, bin: bin };
}

function main() {
  const built = buildReferenceModel(2026);
  const model = NN.load(built.spec, built.bin);
  const w = 512, h = 512;
  const rgba = new Uint8ClampedArray(w * h * 4);
  const rnd = mulberry32(99);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = (rnd() * 256) | 0;
    rgba[i + 1] = (rnd() * 256) | 0;
    rgba[i + 2] = (rnd() * 256) | 0;
    rgba[i + 3] = 255;
  }

  const runs = 5;
  const times = [];
  const rssBefore = process.memoryUsage().rss;
  let rssPeak = rssBefore;
  let lastRes = null;

  for (let r = 0; r < runs; r++) {
    const t0 = performance.now();
    lastRes = NN.run(model, rgba, w, h);
    const dt = performance.now() - t0;
    times.push(dt);
    const curRss = process.memoryUsage().rss;
    if (curRss > rssPeak) rssPeak = curRss;
  }

  let best = times[0];
  for (let i = 1; i < times.length; i++) if (times[i] < best) best = times[i];
  const rssDeltaMb = (rssPeak - rssBefore) / (1024 * 1024);

  console.log('Модель: эталонный U-Net, слоев: ' + built.spec.graph.length +
    ', веса bin: ' + (built.bin.length / 1024).toFixed(1) + ' КБ');
  console.log('Вход: ' + w + ' x ' + h + ' -> выход: ' + lastRes.w + ' x ' + lastRes.h +
    ' (scale=' + lastRes.scale + ')');
  console.log('Прогоны (мс): ' + times.map(function (x) { return x.toFixed(1); }).join(', '));
  console.log('Лучшее из ' + runs + ': ' + best.toFixed(1) + ' мс (цель <= 1000 мс)');
  console.log('Пик памяти (дельта RSS): ' + rssDeltaMb.toFixed(1) + ' МБ (цель <= 60 МБ)');
}

if (require.main === module) {
  main();
} else {
  module.exports = { buildReferenceModel: buildReferenceModel };
}
