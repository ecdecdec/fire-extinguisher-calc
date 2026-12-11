// Тесты чтения надписей на плане (js/vision-ocr.js). Запуск: node --test tests/
// Распознавание идёт через vendor/tesseract (без сети); один рабочий поток на все проверки.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const O = require('../js/vision-ocr.js');
const V = require('../js/vision.js');
const P = require('../js/presets.js');
const S = require('../tools/synth-plans.js');
const { readPng } = require('./helpers.js');
const nodeEnv = require('./ocr-node-env.js');

// ---------- разбор строк и масштаб: без распознавания ----------

test('parseArea: площади в разной записи', () => {
  assert.deepEqual(O.parseArea('15,6').area, 15.6);
  assert.deepEqual(O.parseArea('15.6').area, 15.6);
  assert.equal(O.parseArea('22 qm').area, 22);
  assert.equal(O.parseArea('14,2 м²').area, 14.2);
  assert.equal(O.parseArea('14,2 м2').area, 14.2);
  assert.equal(O.parseArea('3,3 кв.м').area, 3.3);
  const ft = O.parseArea('120 sq ft');
  assert.equal(ft.unit, 'ft2');
  assert.ok(Math.abs(ft.area - 11.15) < 0.01);
  assert.equal(O.parseArea('Кабинет'), null);
  assert.equal(O.parseArea('7'), null, 'целое число без единицы - номер помещения');
  assert.equal(O.parseArea('99999,5'), null);
});

test('scaleFromLabels: выброс отбрасывается, меньше трёх согласных - null', () => {
  const s = 20;
  const rooms = [10, 15, 20, 12, 30].map((a, i) => ({ id: i + 1, px: a * s * s }));
  const good = rooms.map((r) => ({ roomId: r.id, area: r.px / (s * s) }));
  const r1 = O.scaleFromLabels(rooms, good);
  assert.ok(Math.abs(r1.scale - s) < 1e-6);
  assert.equal(r1.inliers, 5);
  const bad = good.map((l) => Object.assign({}, l));
  bad[1].area = 51.5; // неверно прочитанная площадь
  const r2 = O.scaleFromLabels(rooms, bad);
  assert.equal(r2.inliers, 4);
  assert.ok(Math.abs(r2.scale / s - 1) < 0.01);
  assert.equal(O.scaleFromLabels(rooms, good.slice(0, 2)), null);
  const scatter = good.map((l, i) => ({ roomId: l.roomId, area: l.area * [1, 2.2, 0.4, 3.1, 0.7][i] }));
  assert.equal(O.scaleFromLabels(rooms, scatter), null);
});

test('пути tesseract: недостающие берутся из vendor, чужой адрес отклоняется', () => {
  const def = O._pathsFor({});
  ['workerPath', 'corePath', 'langPath'].forEach((k) => assert.ok(def[k] && def[k].indexOf('vendor/tesseract/') === 0, k));
  const part = O._pathsFor({ paths: { langPath: 'свой/lang' } });
  assert.equal(part.langPath, 'свой/lang');
  assert.equal(part.workerPath, def.workerPath);
  assert.equal(part.corePath, def.corePath);
  const empty = O._pathsFor({ paths: {} });
  Object.keys(empty).forEach((k) => assert.ok(empty[k], k + ' не задан'));
  assert.throws(() => O._pathsFor({ paths: { corePath: 'https://cdn.jsdelivr.net/npm/x.js' } }), /другой адрес/);
  assert.throws(() => O._pathsFor({ paths: { workerPath: '//cdn.example.com/w.js' } }), /другой адрес/);
  assert.throws(() => O._pathsFor({ base: 'http://example.com/t/' }), /другой адрес/);
  assert.doesNotThrow(() => O._pathsFor({ base: 'http://127.0.0.1:9/', allowOrigins: ['http://127.0.0.1:9'] }));
});

test('findTextBoxes: у каждого помещения синтетического плана БТИ есть строка с площадью', () => {
  const p = S.make('hollow', 1);
  const rooms = p.rooms.map((r, i) => ({ id: i + 1, poly: r.poly }));
  const boxes = O.findTextBoxes(p.rgba, p.w, p.h, rooms);
  rooms.forEach((r) => assert.ok(boxes.some((b) => b.roomId === r.id), 'нет строки в помещении ' + r.id));
  boxes.forEach((b) => assert.ok(b.box[2] > b.box[0] && b.box[3] > b.box[1]));
});

// ---------- распознавание ----------

let env = null, skipWhy = '';
const OPTS = {};

test('запуск tesseract.js в этой версии Node', { timeout: 90000 }, async (t) => {
  try {
    env = await nodeEnv.setup();
    OPTS.Tesseract = env.Tesseract;
    OPTS.guessPurpose = P.guessPurpose;
    OPTS.timeoutMs = 60000;
    OPTS.allowOrigins = [new URL(env.base).origin];
    OPTS.paths = {
      workerPath: path.join(env.vendor, 'worker.min.js'),
      corePath: path.join(env.vendor, 'core', 'tesseract-core-simd-lstm.wasm.js'),
      langPath: env.base + 'lang'
    };
    // пробное чтение пустой картинки: поток и язык стартуют
    const rgba = new Uint8ClampedArray(60 * 40 * 4).fill(255);
    await O.readLabels(rgba, 60, 40, [{ id: 1, poly: [[0, 0], [60, 0], [60, 40], [0, 40]] }], OPTS);
  } catch (e) {
    skipWhy = String(e && e.message || e);
    t.diagnostic('tesseract.js не запустился, проверки чтения пропущены: ' + skipWhy);
  }
});

function ocrTest(name, fn) {
  test(name, { timeout: 120000 }, async (t) => {
    if (!env || skipWhy) { t.skip('tesseract.js не запустился: ' + skipWhy); return; }
    await fn(t);
  });
}

ocrTest('БТИ-план (hollow): площади читаются, масштаб по ним в пределах 2 %', async (t) => {
  let total = 0, okRead = 0, ms = 0;
  for (let seed = 1; seed <= 8; seed++) {
    const p = S.make('hollow', seed);
    const rooms = p.rooms.map((r, i) => ({ id: i + 1, poly: r.poly, px: r.area * p.scale * p.scale }));
    const t0 = Date.now();
    const labels = await O.readLabels(p.rgba, p.w, p.h, rooms, OPTS);
    ms += Date.now() - t0;
    labels.forEach((l, i) => {
      total += 1;
      if (l.area !== null && l.area.toFixed(1) === p.rooms[i].area.toFixed(1)) okRead += 1;
    });
    const sc = O.scaleFromLabels(rooms, labels);
    assert.ok(sc, 'масштаб не найден, seed ' + seed);
    assert.ok(Math.abs(sc.scale / p.scale - 1) <= 0.02, 'seed ' + seed + ': ошибка масштаба ' + ((sc.scale / p.scale - 1) * 100).toFixed(2) + ' %');
  }
  t.diagnostic('прочитано верно ' + okRead + ' из ' + total + ', ' + Math.round(ms / 8) + ' мс на план');
  assert.ok(okRead / total >= 0.8, 'верно прочитано ' + okRead + ' из ' + total);
});

ocrTest('БТИ-план: помещения найдены самим распознавателем, масштаб по надписям в пределах 2 %', async (t) => {
  let checked = 0;
  for (const seed of [1, 6]) {
    const p = S.make('hollow', seed);
    const found = V.findRooms(p.rgba, p.w, p.h, {});
    if (found.rooms.length < 6) continue;
    const labels = await O.readLabels(p.rgba, p.w, p.h, found.rooms, OPTS);
    const sc = O.scaleFromLabels(found.rooms, labels);
    assert.ok(sc && sc.inliers >= 5, 'seed ' + seed);
    assert.ok(Math.abs(sc.scale / p.scale - 1) <= 0.02, 'seed ' + seed + ': ' + sc.scale + ' вместо ' + p.scale);
    checked += 1;
  }
  assert.ok(checked >= 1);
});

ocrTest('round-house-areas.png: что прочитано («22 qm» и другие)', async (t) => {
  const file = path.join(__dirname, '..', 'bench', 'vision', 'img', 'round-house-areas.png');
  if (!fs.existsSync(file)) { t.skip('нет bench/vision/img/round-house-areas.png'); return; }
  const img = readPng(file);
  // помещения круглого дома не отделены проёмами, поэтому берём прямоугольники вокруг надписей
  const R = [[450, 470, 800, 640], [1000, 620, 1260, 780], [330, 870, 620, 1020], [980, 920, 1250, 1060], [850, 1150, 1050, 1290], [570, 1210, 780, 1340]];
  const want = [22, 16, 14.2, 10, 3.3, 2.4];
  const rooms = R.map((r, i) => ({ id: i + 1, px: 1, poly: [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]] }));
  const t0 = Date.now();
  const labels = await O.readLabels(img.rgba, img.w, img.h, rooms, OPTS);
  const got = labels.map((l) => l.area);
  const ok = got.filter((a, i) => a === want[i]).length;
  t.diagnostic('прочитано ' + JSON.stringify(got) + ' вместо ' + JSON.stringify(want) + ', верно ' + ok + ' из 6, ' + (Date.now() - t0) + ' мс');
  assert.ok(ok >= 4);
});

test('название помещения: очистка слова, сокращения и назначение', () => {
  assert.equal(O._cleanName('Серверная 12'), 'Серверная');
  assert.equal(O._cleanName('15,6'), '');
  assert.equal(O._cleanName('Л/кл'), 'Л/кл');
  assert.equal(O._cleanName('С/У'), 'С/У');
  assert.equal(O._cleanName('кв.м'), '');
  assert.equal(P.guessPurpose(O._cleanName('Коридор')), 'corridor');
});

test('guessPurpose: сокращения БТИ, официальные казахские термины и границы слов', () => {
  const g = P.guessPurpose;
  // сокращения БТИ
  [
    ['Кор.', 'corridor'], ['Кор. 2', 'corridor'], ['Л/кл', 'corridor'], ['Л кл', 'corridor'],
    ['ЛК', 'corridor'], ['ЛК-1', 'corridor'], ['Тамб.', 'corridor'], ['Вест.', 'corridor'], ['Лестн.', 'corridor'],
    ['Подс.', 'storeroom'], ['Подс. пом.', 'storeroom'], ['Клад.', 'storeroom'],
    ['Скл.', 'store_solid'], ['Каб.', 'office'], ['Каб. 14', 'office'], ['Бух.', 'office'], ['Бухг.', 'office'],
    ['Ауд.', 'classroom'], ['Вент.', 'vent'], ['Эл. щит.', 'electro'], ['ЭЩ', 'electro'],
    ['Ж.К.', 'ward'], ['ЖК', 'ward']
  ].forEach(([name, id]) => assert.equal(g(name), id, name));
  // официальные казахские термины из js/library-kk.js (и их частые OCR-замены букв)
  [
    ['Дәліз', 'corridor'], ['ДӘЛІЗ', 'corridor'], ['Дэлиз', 'corridor'],
    ['Қойма', 'storeroom'], ['Койма', 'storeroom'],
    ['Мұрағат', 'archive'], ['Мурагат', 'archive']
  ].forEach(([name, id]) => assert.equal(g(name), id, name));
  // слова, которые НЕ должны срабатывать (границы слов и ложные совпадения)
  [
    'Короб', 'Корпус', 'Декор', 'Скорая',
    'Полка', 'Раздевалка', 'Балка',
    'Тамбов', 'Известный', 'Повестка', 'Шелест',
    'Доклад', 'Оклад', 'Вклад', 'Накладная', 'Склейка', 'Склон',
    'Кабель', 'Кабина', 'Декабрь', 'Бухта', 'Аудит', 'Аудио',
    'Вентиль', 'Конвенция', 'Защита', 'Ножка', 'Книжка',
    'Санузел', 'Самузел', 'Залог', 'Заливка', 'С/У', 'Кухня'
  ].forEach((name) => assert.equal(g(name), null, 'не должно определяться: ' + name));
  // составное название с «музей» по-прежнему распознаётся
  assert.equal(g('Музей'), 'museum');
  assert.equal(g('Киномузей'), 'museum');
});

// Небольшой растровый шрифт для синтетического теста повёрнутого текста (без внешних файлов).
const MINI_FONT = {
  'К': ['##...##', '##..##.', '##.##..', '####...', '###....', '####...', '##.##..', '##..##.', '##...##'],
  'О': ['.#####.', '##...##', '##...##', '##...##', '##...##', '##...##', '##...##', '##...##', '.#####.'],
  'Р': ['######.', '##...##', '##...##', '##...##', '######.', '##.....', '##.....', '##.....', '##.....'],
  'И': ['##...##', '##...##', '##..###', '##.##.#', '####.##', '###..##', '##...##', '##...##', '##...##'],
  'Д': ['..####.', '..#..#.', '..#..#.', '.#...#.', '.#...#.', '.#...#.', '#######', '#.....#', '#.....#'],
  'С': ['.#####.', '##...##', '##.....', '##.....', '##.....', '##.....', '##.....', '##...##', '.#####.'],
  'Л': ['..#####', '..##.##', '..##.##', '.##..##', '.##..##', '.##..##', '##...##', '##...##', '##...##'],
  'А': ['...#...', '..###..', '.##.##.', '.#...#.', '##...##', '#######', '##...##', '##...##', '##...##']
};

function makeRotatedSample() {
  const W = 380, H = 300;
  const rgba = new Uint8ClampedArray(W * H * 4).fill(255);
  function put(x, y) {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const o = (y * W + x) * 4;
    rgba[o] = rgba[o + 1] = rgba[o + 2] = 15;
  }
  function drawWord(word, ox, oy, scale, angle) {
    const gw = 7, gh = 9, step = 9;
    const rawW = word.length * step - 2, rawH = gh;
    for (let i = 0; i < word.length; i++) {
      const bmp = MINI_FONT[word[i]];
      if (!bmp) continue;
      for (let r = 0; r < gh; r++) {
        for (let c = 0; c < gw; c++) {
          if (bmp[r][c] !== '#') continue;
          const u = i * step + c, v = r;
          let dx, dy;
          if (angle === 90) { // снизу вверх (90 против часовой)
            dx = v; dy = rawW - 1 - u;
          } else if (angle === 270) { // сверху вниз (90 по часовой)
            dx = rawH - 1 - v; dy = u;
          } else {
            dx = u; dy = v;
          }
          for (let sy = 0; sy < scale; sy++) {
            for (let sx = 0; sx < scale; sx++) put(ox + dx * scale + sx, oy + dy * scale + sy);
          }
        }
      }
    }
  }
  // 3 помещения: узкий вертикальный коридор (90), узкий вертикальный коридор (270) и обычный склад (0)
  const rooms = [
    { id: 1, poly: [[10, 10], [100, 10], [100, 290], [10, 290]] },
    { id: 2, poly: [[115, 10], [205, 10], [205, 290], [115, 290]] },
    { id: 3, poly: [[220, 60], [370, 60], [370, 220], [220, 220]] }
  ];
  drawWord('КОРИДОР', 46, 85, 2, 90);
  drawWord('КОРИДОР', 150, 85, 2, 270);
  drawWord('СКЛАД', 250, 130, 2, 0);
  return { rgba: rgba, w: W, h: H, rooms: rooms };
}

test('findTextBoxes: вертикальные строки находятся отдельно от горизонтальных', () => {
  const s = makeRotatedSample();
  const boxes = O.findTextBoxes(s.rgba, s.w, s.h, s.rooms);
  const b1 = boxes.filter((b) => b.roomId === 1);
  const b2 = boxes.filter((b) => b.roomId === 2);
  const b3 = boxes.filter((b) => b.roomId === 3);
  assert.ok(b1.some((b) => b.vertical), 'в помещении 1 должна найтись вертикальная строка');
  assert.ok(b2.some((b) => b.vertical), 'в помещении 2 должна найтись вертикальная строка');
  assert.ok(b3.length >= 1 && b3.every((b) => !b.vertical), 'в помещении 3 должна быть только горизонтальная строка');
});

ocrTest('вертикальные надписи (90 и 270 градусов) читаются и дают назначение corridor', async (t) => {
  const s = makeRotatedSample();
  const labels = await O.readLabels(s.rgba, s.w, s.h, s.rooms, OPTS);
  t.diagnostic(JSON.stringify(labels.map((l) => ({ id: l.roomId, name: l.name, purpose: l.purpose }))));
  assert.equal(labels[0].purpose, 'corridor', 'помещение 1 (90 град.): ' + labels[0].name);
  assert.equal(labels[1].purpose, 'corridor', 'помещение 2 (270 град.): ' + labels[1].name);
  assert.equal(labels[2].purpose, 'store_solid', 'помещение 3 (0 град.): ' + labels[2].name);
});

test('закрытие рабочего потока', async () => {
  await O.dispose();
  if (env) env.close();
});
