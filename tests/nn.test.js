// Тесты движка нейросети js/nn.js. Запуск: node --test tests/nn.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const NN = require('../js/nn.js');

const FIX_DIR = path.join(__dirname, 'fixtures', 'nn');

function readFloat32(file) {
  const b = fs.readFileSync(file);
  const out = new Float32Array(b.byteLength / 4);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 0; i < out.length; i++) out[i] = dv.getFloat32(i * 4, true);
  return out;
}

function loadFixtureModel(name) {
  const spec = JSON.parse(fs.readFileSync(path.join(FIX_DIR, name + '.model.json'), 'utf8'));
  const bin = fs.readFileSync(path.join(FIX_DIR, name + '.model.bin'));
  return NN.load(spec, bin);
}

// Сборка минимальной модели в памяти для точечных проверок.
function makeTinyModel(inputCfg, layers, outputName) {
  const chunks = [];
  let offset = 0;
  function pushAligned(bytes) {
    const rem = offset % 4;
    if (rem) {
      chunks.push(Buffer.alloc(4 - rem));
      offset += 4 - rem;
    }
    const start = offset;
    chunks.push(bytes);
    offset += bytes.length;
    return start;
  }
  const graph = layers.map(function (L) {
    if (L.op !== 'conv') return L;
    const qBuf = Buffer.from(new Int8Array(L.q).buffer);
    const wsF = new Float32Array(L.ws);
    const bF = new Float32Array(L.b);
    const wsBuf = Buffer.alloc(wsF.length * 4);
    const bBuf = Buffer.alloc(bF.length * 4);
    for (let i = 0; i < wsF.length; i++) wsBuf.writeFloatLE(wsF[i], i * 4);
    for (let i = 0; i < bF.length; i++) bBuf.writeFloatLE(bF[i], i * 4);
    const wOff = pushAligned(qBuf);
    const wsOff = pushAligned(wsBuf);
    const bOff = pushAligned(bBuf);
    return {
      op: 'conv', in: L.in, out: L.out, cin: L.cin, cout: L.cout,
      k: L.k, stride: L.stride, groups: L.groups, act: L.act || 'none',
      w: { offset: wOff, length: L.q.length },
      ws: { offset: wsOff, length: L.ws.length },
      b: { offset: bOff, length: L.b.length }
    };
  });
  const bin = Buffer.concat(chunks);
  const spec = {
    format: 'firecalc-nn/1',
    name: 'tiny',
    version: '0.0.1',
    binSha256: '00',
    input: inputCfg || { size: 32, multiple: 1, mean: [0, 0, 0], std: [1, 1, 1] },
    classes: ['outside', 'wall', 'opening', 'room'],
    graph: graph,
    output: outputName
  };
  return NN.load(spec, bin);
}

test('фикстуры tests/fixtures/nn укладываются в 400 КБ', function () {
  const files = fs.readdirSync(FIX_DIR);
  let total = 0;
  for (let i = 0; i < files.length; i++) {
    total += fs.statSync(path.join(FIX_DIR, files[i])).size;
  }
  assert.ok(files.length > 0, 'есть файлы фикстур');
  assert.ok(total < 400 * 1024, 'размер фикстур ' + total + ' байт >= 400 КБ');
});

test('распаковка int8 весов и активации none, relu, relu6', function () {
  // 3 выходных канала с разными знаками масштаба/квантов и смещениями.
  const m = makeTinyModel(null, [{
    op: 'conv', in: 'input', out: 'y', cin: 1, cout: 3, k: 1, stride: 1, groups: 1, act: 'none',
    q: [-127, 64, 127],
    ws: [0.02, 0.05, 0.1],
    b: [-1.0, 0.5, 2.0]
  }], 'y');
  const x = new Float32Array([1.0, -2.0, 0.5, 4.0]);
  const out = NN._runTensor(m, x, 1, 2, 2);
  assert.deepEqual([out.c, out.h, out.w], [3, 2, 2]);
  const expW = [-127 * 0.02, 64 * 0.05, 127 * 0.1];
  const expB = [-1.0, 0.5, 2.0];
  for (let c = 0; c < 3; c++) {
    for (let p = 0; p < 4; p++) {
      const want = expW[c] * x[p] + expB[c];
      assert.ok(Math.abs(out.data[c * 4 + p] - want) < 1e-5, 'канал ' + c + ' точка ' + p);
    }
  }

  // Проверка relu и relu6 на отрицательных и больших значениях.
  const mRelu = makeTinyModel(null, [{
    op: 'conv', in: 'input', out: 'y', cin: 1, cout: 1, k: 1, stride: 1, groups: 1, act: 'relu',
    q: [10], ws: [1.0], b: [0.0]
  }], 'y');
  const rOut = NN._runTensor(mRelu, new Float32Array([-1.0, 0.0, 0.3, 1.0]), 1, 1, 4);
  assert.deepEqual(Array.from(rOut.data), [0, 0, 3, 10]);

  const mRelu6 = makeTinyModel(null, [{
    op: 'conv', in: 'input', out: 'y', cin: 1, cout: 1, k: 1, stride: 1, groups: 1, act: 'relu6',
    q: [10], ws: [1.0], b: [0.0]
  }], 'y');
  const r6Out = NN._runTensor(mRelu6, new Float32Array([-1.0, 0.0, 0.3, 1.0]), 1, 1, 4);
  assert.deepEqual(Array.from(r6Out.data), [0, 0, 3, 6]);
});

test('слои против эталона numpy: conv 3x3 (нечетный stride 2), depthwise, pointwise+add, upsample+concat', function () {
  const names = ['layer-conv3-odd', 'layer-dw-odd', 'layer-pw-add', 'layer-up-concat'];
  for (let k = 0; k < names.length; k++) {
    const name = names[k];
    const model = loadFixtureModel(name);
    const io = JSON.parse(fs.readFileSync(path.join(FIX_DIR, name + '.io.json'), 'utf8'));
    const x = readFloat32(path.join(FIX_DIR, name + '.in.bin'));
    const exp = readFloat32(path.join(FIX_DIR, name + '.out.bin'));
    const got = NN._runTensor(model, x, io.inShape[0], io.inShape[1], io.inShape[2]);

    assert.deepEqual([got.c, got.h, got.w], io.outShape, name + ': форма выхода');
    let maxDiff = 0;
    for (let i = 0; i < exp.length; i++) {
      const d = Math.abs(got.data[i] - exp[i]);
      if (d > maxDiff) maxDiff = d;
    }
    assert.ok(maxDiff <= 1e-4, name + ': maxDiff=' + maxDiff);
  }
});

test('upsample x2 билинейный align_corners=False (края зажаты, 1x1 и 3x4)', function () {
  const m = makeTinyModel(null, [{ op: 'upsample', in: 'input', out: 'y' }], 'y');
  // 1x1 -> 2x2 с тем же значением
  const o1 = NN._runTensor(m, new Float32Array([7.5]), 1, 1, 1);
  assert.deepEqual([o1.c, o1.h, o1.w], [1, 2, 2]);
  assert.deepEqual(Array.from(o1.data), [7.5, 7.5, 7.5, 7.5]);

  // 3x4 -> 6x8: точные значения из torch.nn.functional.interpolate(align_corners=False)
  const inp = new Float32Array(12);
  for (let i = 0; i < 12; i++) inp[i] = i;
  const o2 = NN._runTensor(m, inp, 1, 3, 4);
  assert.deepEqual([o2.c, o2.h, o2.w], [1, 6, 8]);
  assert.deepEqual(Array.from(o2.data.subarray(0, 8)), [0, 0.25, 0.75, 1.25, 1.75, 2.25, 2.75, 3]);
  assert.deepEqual(Array.from(o2.data.subarray(8, 16)), [1, 1.25, 1.75, 2.25, 2.75, 3.25, 3.75, 4]);
  assert.deepEqual(Array.from(o2.data.subarray(40, 48)), [8, 8.25, 8.75, 9.25, 9.75, 10.25, 10.75, 11]);
});

test('полный граф против эталона numpy (уменьшение, белые поля, обрезка)', function () {
  const name = 'graph-mini-unet';
  const model = loadFixtureModel(name);
  const io = JSON.parse(fs.readFileSync(path.join(FIX_DIR, name + '.io.json'), 'utf8'));
  const rgba = fs.readFileSync(path.join(FIX_DIR, name + '.rgba.bin'));
  const expLogits = readFloat32(path.join(FIX_DIR, name + '.logits.bin'));
  const expLabels = fs.readFileSync(path.join(FIX_DIR, name + '.labels.bin'));

  const res = NN.run(model, rgba, io.w, io.h, { returnLogits: true });
  assert.equal(res.w, io.outW);
  assert.equal(res.h, io.outH);
  assert.ok(Math.abs(res.scale - io.scale) < 1e-6);
  assert.equal(res.labels.length, io.outW * io.outH);

  let maxDiff = 0;
  for (let i = 0; i < expLogits.length; i++) {
    const d = Math.abs(res.logits[i] - expLogits[i]);
    if (d > maxDiff) maxDiff = d;
  }
  assert.ok(maxDiff <= 1e-3, 'max abs diff логитов ' + maxDiff + ' > 1e-3');

  let same = 0;
  for (let i = 0; i < expLabels.length; i++) {
    if (res.labels[i] === expLabels[i]) same += 1;
  }
  const share = same / expLabels.length;
  assert.ok(share >= 0.999, 'совпадение меток ' + (share * 100).toFixed(2) + '% < 99.9%');
});

test('полный граф против эталона PyTorch (torch-golden)', function () {
  const name = 'torch-golden';
  const model = loadFixtureModel(name);
  const io = JSON.parse(fs.readFileSync(path.join(FIX_DIR, name + '.io.json'), 'utf8'));
  const rgba = fs.readFileSync(path.join(FIX_DIR, name + '.rgba.bin'));
  const expLogits = readFloat32(path.join(FIX_DIR, name + '.logits.bin'));
  const expLabels = fs.readFileSync(path.join(FIX_DIR, name + '.labels.bin'));

  const res = NN.run(model, rgba, io.w, io.h, { returnLogits: true });
  assert.equal(res.w, io.outW);
  assert.equal(res.h, io.outH);
  assert.ok(Math.abs(res.scale - io.scale) < 1e-6);

  let maxDiff = 0;
  for (let i = 0; i < expLogits.length; i++) {
    const d = Math.abs(res.logits[i] - expLogits[i]);
    if (d > maxDiff) maxDiff = d;
  }
  assert.ok(maxDiff <= 1e-3, 'PyTorch max abs diff логитов ' + maxDiff + ' > 1e-3');

  let same = 0;
  for (let i = 0; i < expLabels.length; i++) {
    if (res.labels[i] === expLabels[i]) same += 1;
  }
  const share = same / expLabels.length;
  assert.ok(share >= 0.999, 'PyTorch совпадение меток ' + (share * 100).toFixed(2) + '% < 99.9%');
});

test('прямоугольные снимки: верные w, h, scale и обрезка белых полей', function () {
  // Простая 1x1 сеть, которая по цвету выбирает класс:
  // белый (255,255,255) -> класс 0, красный (255,0,0) -> класс 1,
  // зеленый (0,255,0) -> класс 2, синий (0,0,255) -> класс 3.
  // При mean=[0,0,0], std=[1,1,1] входные каналы лежат в [0, 1].
  const m = makeTinyModel(
    { size: 64, multiple: 32, mean: [0, 0, 0], std: [1, 1, 1] },
    [{
      op: 'conv', in: 'input', out: 'logits', cin: 3, cout: 4, k: 1, stride: 1, groups: 1, act: 'none',
      // Строки весов для 4 классов:
      // c0 (белый): +1*R +1*G +1*B - 2.0 (для белого = 1.0, для чистых цветов = -1.0)
      // c1 (красный): +2*R -1*G -1*B - 0.5
      // c2 (зеленый): -1*R +2*G -1*B - 0.5
      // c3 (синий):   -1*R -1*G +2*B - 0.5
      q: [
        10, 10, 10,
        20, -10, -10,
        -10, 20, -10,
        -10, -10, 20
      ],
      ws: [0.1, 0.1, 0.1, 0.1],
      b: [-2.0, -0.5, -0.5, -0.5]
    }],
    'logits'
  );

  // Альбомный снимок 128 x 70 -> уменьшается до 64 x 35, дополняется до 64 x 64, обрезается до 64 x 35.
  const w1 = 128, h1 = 70;
  const rgba1 = new Uint8ClampedArray(w1 * h1 * 4);
  for (let i = 0; i < w1 * h1; i++) {
    rgba1[i * 4] = 0; rgba1[i * 4 + 1] = 255; rgba1[i * 4 + 2] = 0; rgba1[i * 4 + 3] = 255;
  }
  const r1 = NN.run(m, rgba1, w1, h1);
  assert.equal(r1.w, 64);
  assert.equal(r1.h, 35);
  assert.equal(r1.scale, 64 / 128);
  assert.equal(r1.labels.length, 64 * 35);
  assert.equal(r1.logits, undefined, 'без opts.returnLogits логиты не возвращаются');
  for (let i = 0; i < r1.labels.length; i++) assert.equal(r1.labels[i], 2);

  // Портретный снимок 60 x 120 -> уменьшается до 32 x 64, дополняется до 32 x 64, scale = 32 / 60.
  const w2 = 60, h2 = 120;
  const rgba2 = new Uint8ClampedArray(w2 * h2 * 4);
  for (let i = 0; i < w2 * h2; i++) {
    rgba2[i * 4] = 0; rgba2[i * 4 + 1] = 0; rgba2[i * 4 + 2] = 255; rgba2[i * 4 + 3] = 255;
  }
  const r2 = NN.run(m, rgba2, w2, h2);
  assert.equal(r2.w, 32);
  assert.equal(r2.h, 64);
  assert.ok(Math.abs(r2.scale - 32 / 60) < 1e-6);
  for (let i = 0; i < r2.labels.length; i++) assert.equal(r2.labels[i], 3);

  // Маленький снимок 20 x 15 (меньше size = 64): не растягивается, дополняется до 32 x 32 и обрезается обратно.
  const w3 = 20, h3 = 15;
  const rgba3 = new Uint8ClampedArray(w3 * h3 * 4);
  for (let i = 0; i < w3 * h3; i++) {
    rgba3[i * 4] = 255; rgba3[i * 4 + 1] = 0; rgba3[i * 4 + 2] = 0; rgba3[i * 4 + 3] = 255;
  }
  const r3 = NN.run(m, rgba3, w3, h3);
  assert.equal(r3.w, 20);
  assert.equal(r3.h, 15);
  assert.equal(r3.scale, 1);
  for (let i = 0; i < r3.labels.length; i++) assert.equal(r3.labels[i], 1);
});

test('белое дополнение справа и снизу действительно белое (влияет на 3x3 свертку у края)', function () {
  // 3x3 свертка с единичным ядром в правом соседе: на последнем столбце x = w-1
  // правый сосед лежит в дополнении (белый = 1.0 при mean=0, std=1), а вход черный (0.0).
  const q = new Array(27).fill(0);
  // канал 0 (R), позиция (ky=1, kx=2) -> индекс 5: вес +1
  q[5] = 100;
  const m = makeTinyModel(
    { size: 16, multiple: 8, mean: [0, 0, 0], std: [1, 1, 1] },
    [{
      op: 'conv', in: 'input', out: 'y', cin: 3, cout: 1, k: 3, stride: 1, groups: 1, act: 'none',
      q: q, ws: [0.01], b: [0]
    }],
    'y'
  );
  // Черная картинка 5 x 4 (дополняется до 8 x 8 белым)
  const rgba = new Uint8ClampedArray(5 * 4 * 4);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  const res = NN.run(m, rgba, 5, 4, { returnLogits: true });
  assert.equal(res.w, 5);
  assert.equal(res.h, 4);
  // Для x < 4 правый сосед черный -> 0; для x = 4 правый сосед в белом поле -> 1.0
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) assert.ok(Math.abs(res.logits[y * 5 + x]) < 1e-6);
    assert.ok(Math.abs(res.logits[y * 5 + 4] - 1.0) < 1e-6, 'белое дополнение на правом краю');
  }
});

test('повторные запуски и смена размера на одной модели дают тождественный результат', function () {
  const name = 'torch-golden';
  const model = loadFixtureModel(name);
  const io = JSON.parse(fs.readFileSync(path.join(FIX_DIR, name + '.io.json'), 'utf8'));
  const rgbaA = fs.readFileSync(path.join(FIX_DIR, name + '.rgba.bin'));

  const r1 = NN.run(model, rgbaA, io.w, io.h, { returnLogits: true });
  // Прогон на картинке другого размера и цвета, чтобы перезаписать всю арену.
  const wB = 24, hB = 30;
  const rgbaB = new Uint8ClampedArray(wB * hB * 4).fill(120);
  const rB = NN.run(model, rgbaB, wB, hB);
  assert.equal(rB.w, wB);
  assert.equal(rB.h, hB);
  // Повторный прогон на исходной картинке: логиты и метки бит-в-бит те же.
  const r2 = NN.run(model, rgbaA, io.w, io.h, { returnLogits: true });
  assert.deepEqual(Array.from(r2.labels), Array.from(r1.labels));
  assert.deepEqual(Array.from(r2.logits), Array.from(r1.logits));
});

test('проверка ошибок при загрузке битой модели', function () {
  assert.throws(function () { NN.load({ format: 'bad' }, new ArrayBuffer(16)); });
  assert.throws(function () {
    NN.load({
      format: 'firecalc-nn/1',
      input: { size: 32, multiple: 32, mean: [0, 0, 0], std: [1, 1, 1] },
      graph: [{ op: 'unknown', in: 'input', out: 'y' }],
      output: 'y'
    }, new ArrayBuffer(16));
  });
  assert.throws(function () {
    NN.load({
      format: 'firecalc-nn/1',
      input: { size: 32, multiple: 32, mean: [0, 0, 0], std: [1, 1, 1] },
      graph: [{
        op: 'conv', in: 'input', out: 'y', cin: 3, cout: 4, k: 1, stride: 1, groups: 1, act: 'none',
        w: { offset: 0, length: 12 }, ws: { offset: 12, length: 4 }, b: { offset: 1000, length: 4 }
      }],
      output: 'y'
    }, new ArrayBuffer(32));
  });
});

test('выгруженная модель (tools/ai/golden) против эталона numpy', function () {
  const dir = path.join(__dirname, '..', 'tools', 'ai', 'golden');
  const name = 'plan-seg-tiny';
  const spec = JSON.parse(fs.readFileSync(path.join(dir, name + '.model.json'), 'utf8'));
  const model = NN.load(spec, fs.readFileSync(path.join(dir, name + '.model.bin')));
  const io = JSON.parse(fs.readFileSync(path.join(dir, name + '.io.json'), 'utf8'));
  const rgba = fs.readFileSync(path.join(dir, name + '.rgba.bin'));
  const expLogits = readFloat32(path.join(dir, name + '.logits.bin'));
  const expLabels = fs.readFileSync(path.join(dir, name + '.labels.bin'));

  const res = NN.run(model, rgba, io.w, io.h, { returnLogits: true });
  assert.equal(res.w, io.outW);
  assert.equal(res.h, io.outH);
  let maxDiff = 0;
  for (let i = 0; i < expLogits.length; i++) {
    const d = Math.abs(res.logits[i] - expLogits[i]);
    if (d > maxDiff) maxDiff = d;
  }
  assert.ok(maxDiff <= 1e-3, 'максимальное расхождение логитов ' + maxDiff + ' > 1e-3');
  let same = 0;
  for (let i = 0; i < expLabels.length; i++) if (res.labels[i] === expLabels[i]) same += 1;
  assert.ok(same / expLabels.length >= 0.999, 'совпадение меток ниже 99,9 %');
  assert.deepEqual(spec.classes, ['outside', 'wall', 'opening', 'room']);
  assert.ok(spec.train && spec.binSha256, 'в описании есть train и binSha256');
});
