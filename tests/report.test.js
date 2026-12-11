// Тесты PDF-отчёта. Запуск: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const E = require('../js/engine.js');
const P = require('../js/presets.js');
const PL = require('../js/plan.js');
const R = require('../js/report.js');
const S = require('../js/signs.js');
const { mulberry32, randomObject, randomOptions } = require('./helpers.js');

// Множество знаков шрифта отчёта (таблица cmap файла vendor/fonts/*.ttf).
function fontCoverage(fileName) {
  const buf = fs.readFileSync(path.join(__dirname, '..', 'vendor', 'fonts', fileName));
  const numTables = buf.readUInt16BE(4);
  let cmap = 0;
  for (let i = 0; i < numTables; i++) {
    const o = 12 + i * 16;
    if (buf.toString('ascii', o, o + 4) === 'cmap') cmap = buf.readUInt32BE(o + 8);
  }
  assert.ok(cmap, 'таблица cmap в ' + fileName);
  const has = new Set();
  const n = buf.readUInt16BE(cmap + 2);
  for (let i = 0; i < n; i++) {
    const t = cmap + buf.readUInt32BE(cmap + 8 + i * 8);
    const format = buf.readUInt16BE(t);
    if (format === 4) {
      const segX2 = buf.readUInt16BE(t + 6);
      const ends = t + 14, starts = ends + segX2 + 2;
      for (let s = 0; s < segX2 / 2; s++) {
        const e = buf.readUInt16BE(ends + s * 2), st = buf.readUInt16BE(starts + s * 2);
        for (let c = st; c <= e && c < 0xFFFF; c++) has.add(c);
      }
    } else if (format === 12) {
      const groups = buf.readUInt32BE(t + 12);
      for (let g = 0; g < groups; g++) {
        const a = buf.readUInt32BE(t + 16 + g * 12), b = buf.readUInt32BE(t + 20 + g * 12);
        for (let c = a; c <= b; c++) has.add(c);
      }
    }
  }
  return has;
}
const REGULAR = fontCoverage('Tinos-Regular.ttf'), BOLD = fontCoverage('Tinos-Bold.ttf');

function collectStrings(node, out) {
  if (typeof node === 'string') out.push(node);
  else if (Array.isArray(node)) node.forEach(x => collectStrings(x, out));
  else if (node && typeof node === 'object') Object.keys(node).forEach(k => { if (k !== 'qr') collectStrings(node[k], out); });
  return out;
}

function docStrings(dd) {
  const out = collectStrings(dd.content, []);
  collectStrings(dd.header(2, 3), out);
  if (dd.footer) collectStrings(dd.footer(1, 3), out);
  collectStrings(dd.info, out);
  return out;
}

// Все узлы описания документа с ключом key (например, qr).
function nodes(node, key, out) {
  out = out || [];
  if (Array.isArray(node)) node.forEach(x => nodes(x, key, out));
  else if (node && typeof node === 'object') { if (key in node) out.push(node); Object.keys(node).forEach(k => nodes(node[k], key, out)); }
  return out;
}

function missingGlyphs(strings) {
  const missing = new Set();
  strings.forEach(s => {
    for (const ch of s) {
      const cp = ch.codePointAt(0);
      if (cp === 10 || cp === 13) continue;
      if (!REGULAR.has(cp) || !BOLD.has(cp)) missing.add(ch + ' (U+' + cp.toString(16).toUpperCase() + ')');
    }
  });
  return [...missing];
}

const fixedDate = new Date(2026, 10, 11);

function inputs() {
  const business = P.EXAMPLES.business.build();
  business.building.inspector = 'Иванов И. И.';
  business.building.date = '2026-11-11';
  const factory = P.EXAMPLES.factory.build();
  // помещение с нестандартным классом пожара — чтобы в отчёт попали предупреждения
  factory.floors[0].rooms.push(Object.assign(P.blankRoom('boiler'), { name: 'Котельная', area: 90, classes: ['A', 'C'] }));
  return { business, factory, empty: { kind: 'public', floors: [] } };
}

function fullDoc(input, options, link) {
  const result = E.calculate(input, options);
  const audit = PL.audit(input, result);
  return R.buildDoc(result, { generatedAt: fixedDate, audit: audit, schemes: PL.schemes(input, result, audit), link: link });
}

test('в отчёте нет знаков, которых нет в шрифте отчёта (Tinos)', () => {
  const all = inputs();
  [[all.business, {}], [all.factory, {}], [all.factory, { rounding: 'block', onlyPowderAndCO2: false }], [all.empty, {}]].forEach(([input, options]) => {
    assert.deepEqual(missingGlyphs(docStrings(fullDoc(input, options, 'https://x.kz/#o=zAb'))), []);
  });
  // казахские буквы в адресе и названии тоже есть в шрифте
  const kz = inputs().business;
  kz.building.address = 'Петропавл қ., Нұрсұлтан Назарбаев көшесі, 181, Әлихан Бөкейхан, Ғабит Мүсірепов, Шоқан, Ұлы Дала, Үкімет, Һ';
  assert.deepEqual(missingGlyphs(docStrings(fullDoc(kz, {}))), []);
});

test('служебный документ: заголовок, разделы, распределение по этажам, сверка, вывод, подписи, приложения', () => {
  const all = inputs();
  const result = E.calculate(all.business);
  const dd = R.buildDoc(result, { generatedAt: fixedDate });
  const text = docStrings(dd).join('\n');
  ['РАСЧЁТ', 'необходимого количества первичных средств пожаротушения (огнетушителей)', 'г. Астана', '11.11.2026',
    '1. Сведения об объекте', 'Государственный орган, назначивший проверку/профилактического контроля с посещением субъекта (объекта) контроля и надзора',
    'Акт о назначении проверки/профилактического контроля с посещением субъекта (объекта) контроля и надзора (№, дата)',
    'Наименование субъекта (объекта) контроля и надзора', '(Индивидуальный идентификационный номер), бизнес-идентификационный номер субъекта (объекта) контроля и надзора', 'Адрес места нахождения',
    'Бизнес-центр (пример)', 'Общественное здание', '2 этажа, 8 помещений, 720 м²',
    '2. Требуемое количество огнетушителей', 'ОП-5, порошковый, заряд ABC(E)', 'ОУ-3, углекислотный', 'Итого огнетушителей',
    '3. Сверка с фактическим наличием', 'Порошковые (ОП)', 'недостаёт', 'На этажах со схемой',
    '4. Вывод', 'Приложение 3 к совместному приказу МВД РК от 30.10.2018 № 758 и МНЭ РК от 30.10.2018 № 31, п. 51',
    'Наличие требуемого количества исправных и прошедших техническое обслуживание первичных средств пожаротушения. Осуществление эксплуатации и технического обслуживания огнетушителей в соответствии с требованиями документов по стандартизации',
    'не соответствует', 'Степень нарушения: значительное (приложение 1 к тому же приказу, строка 57)', 'Не хватает: 1 порошкового (ОП) и 1 углекислотного (ОУ).',
    'Должностное (ые) лицо (а)', 'Руководитель субъекта контроля и надзора', 'должность', 'подпись', 'фамилия, имя, отчество (при наличии)', 'Иванов И. И.',
    'Приложение 1', 'к расчёту от 11.11.2026', 'Расчёт по помещениям', '450 м² × 4 шт. / 800 м² = 2,25, с округлением вверх 3 шт.',
    'Приложение 2', 'Требования к размещению, принятые допущения и нормативные документы', 'СТ РК 1487-2006', 'Прил. 3, п. 7', 'Прил. 3, п. 5'
  ].forEach(x => assert.ok(text.includes(x), 'есть «' + x + '»'));
  assert.equal(dd.pageSize, 'A4');
  assert.equal(dd.defaultStyle.font, 'Tinos');
  // распределение по этажам: ОП-5 — 4 на первом, 2 на втором, всего 6
  const need = nodes(dd.content, 'table').find(t => JSON.stringify(t.table.body[0]).includes('Тип огнетушителя'));
  const op5 = need.table.body.find(r => typeof r[1] === 'string' && r[1].startsWith('ОП-5'));
  assert.deepEqual(op5.slice(2).map(c => c.text), ['4', '2', '6']);
  // строка нормы и формула — в таблице, а не повторяются в пояснениях
  assert.ok(!text.includes('Помещение общественного назначения: строка'));
  // каждое приложение начинается с новой страницы; номер страницы сверху со второй
  assert.equal(nodes(dd.content, 'pageBreak').filter(n => n.pageBreak === 'before').length, 2);
  assert.equal(dd.header(1, 3), null);
  assert.equal(dd.header(2, 3).text, '2');
  // без ссылки QR-кода нет
  assert.equal(nodes(dd.content, 'qr').length, 0);
  // без фактических данных — расчёт потребности, без сверки
  const noCheck = all.business;
  noCheck.floors.forEach(f => { f.installedOP = ''; f.installedOU = ''; f.plan = null; });
  const text2 = docStrings(R.buildDoc(E.calculate(noCheck), { generatedAt: fixedDate })).join('\n');
  assert.ok(text2.includes('Для объекта требуется 7 переносных огнетушителей (раздел 2). Фактическое наличие огнетушителей не проверялось.'));
  assert.ok(!text2.includes('Сверка с фактическим наличием'));
  // замечания к исходным данным — строкой на первой странице и списком в приложении
  const text3 = docStrings(R.buildDoc(E.calculate(all.factory), { generatedAt: fixedDate })).join('\n');
  assert.ok(text3.includes('Замечания к исходным данным (') && text3.includes('Замечания к исходным данным\n'));
});

test('не похоже на сгенерированное: без длинных тире и «·», цвет только у знаков на схемах, без надписей заглавными над разделами', () => {
  const all = inputs();
  [all.business, all.factory].forEach(input => {
    const dd = fullDoc(input, {}, 'https://x.kz/#o=zAb');
    const strings = docStrings(dd);
    const text = strings.join('\n');
    assert.ok(!text.includes('·'), 'разделитель «·»');
    const dashes = strings.filter(s => !s.startsWith('<svg') && s.includes('—'));
    assert.deepEqual(dashes, [], 'длинные тире');
    // цвета: только чёрный и тёмно-серый, на схемах — без красного
    const colors = new Set();
    nodes(dd, 'color').forEach(n => colors.add(String(n.color).toLowerCase()));
    nodes(dd.styles, 'color').forEach(n => colors.add(String(n.color).toLowerCase()));
    colors.add(String(dd.defaultStyle.color).toLowerCase());
    assert.deepEqual([...colors].filter(c => !['#000000', '#333333'].includes(c)), [], 'цвета');
    assert.equal(nodes(dd.content, 'fillColor').length, 0, 'заливки');
    // на схемах цветные только знаки безопасности: сигнальные цвета ГОСТ 12.4.026-2015
    const allowed = new Set(['#000000', '#ffffff', '#222222', '#eeeeee', '#8a8a8a', '#c9c9c9'].concat(Object.values(S.COLORS).map(c => c.toLowerCase())));
    const svgs = strings.filter(s => s.startsWith('<svg'));
    if (input === all.business) assert.ok(svgs.length > 0, 'у примера «бизнес-центр» есть схемы');
    svgs.forEach(s => {
      const used = (s.match(/#[0-9a-f]{6}/gi) || []).map(c => c.toLowerCase());
      assert.deepEqual(used.filter(c => !allowed.has(c)), [], 'цвет на схеме');
      assert.ok(!s.includes('Roboto') && s.includes('font-family="Tinos"'));
    });
    // знак огнетушителя красный (F04), а не чёрно-белый кружок, как раньше
    if (svgs.length) assert.ok(svgs.some(s => s.includes(S.COLORS.red)), 'красный знак F04');
    // надписи заглавными: только сам заголовок «РАСЧЁТ»
    const caps = strings.filter(s => s.length > 3 && s === s.toUpperCase() && /[А-ЯЁ]{4,}/.test(s));
    assert.deepEqual(caps, ['РАСЧЁТ']);
  });
});

test('отчёт на 300 случайных объектах: строится, все знаки есть в шрифте, без длинных тире и «·»', () => {
  const rnd = mulberry32(55);
  for (let i = 0; i < 300; i++) {
    const input = randomObject(rnd, i), opts = randomOptions(rnd);
    // часть этажей — как после осмотра: отметки на схеме или вписанные числа
    input.floors.forEach(f => {
      if (rnd() < 0.5) f.plan = { open: true, ext: f.rooms.filter(() => rnd() < 0.5).map(r => ({ k: r.id + ':0', u: rnd(), v: rnd(), t: rnd() < 0.7 ? 'op' : 'ou' })) };
      else if (rnd() < 0.5) { f.installedOP = Math.floor(rnd() * 6); f.installedOU = Math.floor(rnd() * 3); }
    });
    const link = rnd() < 0.5 ? 'https://x.kz/#o=' + 'a'.repeat(Math.floor(rnd() * 900)) : undefined;
    const strings = docStrings(fullDoc(input, opts, link));
    assert.deepEqual(missingGlyphs(strings), [], 'объект ' + i);
    assert.deepEqual(strings.filter(s => !s.startsWith('<svg') && (s.includes('—') || s.includes('·'))), [], 'объект ' + i);
  }
});

test('имя файла без запрещённых знаков', () => {
  const result = E.calculate(inputs().business);
  const name = R.fileName(result, fixedDate);
  assert.equal(name, 'Расчёт_огнетушителей_Бизнес-центр_(пример)_2026-11-11.pdf');
  assert.ok(!/[\\/:*?"<>|]/.test(name));
  assert.equal(R.fileName(E.calculate({}), fixedDate), 'Расчёт_огнетушителей_объект_2026-11-11.pdf');
});

test('пустой расчёт формирует отчёт без ошибок', () => {
  const dd = R.buildDoc(E.calculate(inputs().empty), { generatedAt: fixedDate });
  assert.ok(docStrings(dd).join('\n').includes('Помещения не введены'));
});

test('отчёт проверки: нарушения и меры, схемы «фактическое» и «по расчёту», небольшой QR-код со ссылкой', () => {
  const input = inputs().business;
  const link = 'https://fire-extinguisher-calc.vercel.app/#o=' + 'z'.repeat(400);
  const dd = fullDoc(input, {}, link);
  const strings = docStrings(dd);
  const text = strings.join('\n');
  ['4. Выявленные нарушения и меры по их устранению', 'Установить ещё 1 порошковый огнетушитель (ОП-5)', 'Установить ещё 1 углекислотный огнетушитель (ОУ-3)',
    '5. Рекомендуемые меры', '1 этаж, «Серверная»', 'Рекомендуется заменить порошковый огнетушитель углекислотным (ОУ)', 'Рекомендуемых мер: 1.',
    'Приложение 1', 'Схемы размещения огнетушителей', 'а) фактическое размещение, отмечено при осмотре: ОП 3, ОУ 0', 'б) размещение по расчёту: ОП 4, ОУ 1',
    'Условные обозначения', 'Приложение 2', 'Расчёт по помещениям', 'Приложение 3', 'Электронная версия расчёта'
  ].forEach(x => assert.ok(text.includes(x), 'есть «' + x + '»'));
  const qr = nodes(dd.content, 'qr');
  assert.equal(qr.length, 1);
  assert.equal(qr[0].qr, link);
  // QR небольшой: 2–4 см, клетка не меньше 1 pt (pdfmake округляет её вниз до целого пункта)
  assert.ok(qr[0].fit >= 60 && qr[0].fit <= 115, 'сторона ' + qr[0].fit);
  [10, 100, 450, 1000].forEach(n => { const side = R.qrSide('https://x.kz/#o=' + 'a'.repeat(n)); assert.ok(side >= 49 && side <= 115, n + ': ' + side); });
  assert.equal(strings.filter(x => x.startsWith('<svg ')).length, 5); // два этажа по две схемы и условные обозначения
  assert.deepEqual(missingGlyphs(strings), []);
  assert.ok(!text.includes('п. 9; СТ РК 1487-2006') && !text.includes('Нарушений размещения'), 'порошковый в серверной не считается нарушением');
  // количество в норме, есть только рекомендация по п. 9: вывод «соответствует», рекомендация отдельным разделом
  const placed = { kind: 'public', floors: [{ rooms: [
    Object.assign(P.blankRoom('server'), { id: 's', name: 'Серверная', area: 20 }),
    Object.assign(P.blankRoom('office'), { id: 'o', name: 'Офис', area: 100 })
  ], plan: { ext: [{ k: 's:0', u: 0.5, v: 0.5, t: 'op' }, { k: 's:0', u: 0.2, v: 0.5, t: 'ou' }] } }] };
  const r2 = E.calculate(placed);
  assert.equal(r2.check.ok, true);
  const t2 = docStrings(R.buildDoc(r2, { generatedAt: fixedDate, audit: PL.audit(placed, r2) })).join('\n');
  assert.ok(t2.includes('соответствует') && !t2.includes('не соответствует'), t2.slice(0, 400));
  assert.ok(t2.includes('Рекомендуемые меры') && t2.includes('Рекомендуемых мер: 1.') && !t2.includes('Выявленные нарушения'));
  // количество в норме, а огнетушители дальше 20 м: вывод «не соответствует»
  const far = { kind: 'public', floors: [{ rooms: [
    Object.assign(P.blankRoom('office'), { id: 'o', name: 'Офис', area: 400, length: 40, width: 10 })
  ], plan: { ext: [{ k: 'o:0', u: 0.02, v: 0.3, t: 'op' }, { k: 'o:0', u: 0.02, v: 0.7, t: 'op' }] } }] };
  const r3 = E.calculate(far);
  assert.equal(r3.check.ok, true);
  const t3 = docStrings(R.buildDoc(r3, { generatedAt: fixedDate, audit: PL.audit(far, r3) })).join('\n');
  assert.ok(t3.includes('не соответствует') && t3.includes('Нарушений размещения: 1.'), t3.slice(0, 400));
});

test('шапка проверочного листа, вывод по п. 51, подписи и нижний колонтитул с версией и редакцией норм', () => {
  const N = require('../js/norms.js');
  const input = inputs().business;
  // пустые поля шапки: пустые строки для записи от руки, а не прочерки
  const emptyDoc = R.buildDoc(E.calculate(input), { generatedAt: fixedDate });
  const emptyObjTable = nodes(emptyDoc.content, 'table')[0].table.body;
  assert.deepEqual(emptyObjTable.slice(0, 5).map(r => r[0]), [
    'Государственный орган, назначивший проверку/профилактического контроля с посещением субъекта (объекта) контроля и надзора',
    'Акт о назначении проверки/профилактического контроля с посещением субъекта (объекта) контроля и надзора (№, дата)',
    'Наименование субъекта (объекта) контроля и надзора',
    '(Индивидуальный идентификационный номер), бизнес-идентификационный номер субъекта (объекта) контроля и надзора',
    'Адрес места нахождения'
  ]);
  assert.equal(emptyObjTable[0][1], '');
  assert.equal(emptyObjTable[1][1], '');
  assert.equal(emptyObjTable[3][1], '');
  emptyObjTable.forEach(r => assert.ok(r[1] !== '-' && r[1] !== '\u2014', 'нет прочерка в поле «' + r[0] + '»'));

  // заполненные поля шапки и должность инспектора через запятую
  input.building.authority = 'ДЧС г. Астаны МЧС РК';
  input.building.actNo = '145/2026';
  input.building.actDate = '2026-11-10';
  input.building.bin = '180540001234';
  input.building.inspector = 'Иванов И. И., старший инспектор';
  const dd = R.buildDoc(E.calculate(input), { generatedAt: fixedDate, appVersion: '1.0.1 (сборка 009014ff79)' });
  const objTable = nodes(dd.content, 'table')[0].table.body;
  assert.equal(objTable[0][1], 'ДЧС г. Астаны МЧС РК');
  assert.equal(objTable[1][1], '№ 145/2026 от 10.11.2026');
  assert.equal(objTable[2][1], 'ТОО «Пример», Бизнес-центр (пример)');
  assert.equal(objTable[3][1], '180540001234');
  assert.equal(objTable[4][1], 'г. Астана, ул. Примерная, 1');

  const text = docStrings(dd).join('\n');
  assert.ok(text.includes('старший инспектор'));
  assert.ok(text.includes('Иванов И. И.'));
  assert.ok(text.includes('Должностное (ые) лицо (а)'));
  assert.ok(text.includes('Руководитель субъекта контроля и надзора'));

  // колонтитул на каждой странице: версия приложения со сборкой и редакция норм
  [1, 2, 3].forEach(page => {
    const f = collectStrings(dd.footer(page, 3), []).join(' ');
    assert.ok(f.includes('1.0.1 (сборка 009014ff79)'), 'версия и сборка на стр. ' + page);
    assert.ok(f.includes(N.VERSION), 'редакция норм на стр. ' + page);
  });
  assert.ok(dd.info.creator.includes('1.0.1 (сборка 009014ff79)'));
  assert.ok(dd.info.subject.includes(N.VERSION));

  // при соответствии степень нарушения не приписывается
  input.floors.forEach(f => { f.plan = null; f.installedOP = 10; f.installedOU = 5; });
  const okText = docStrings(R.buildDoc(E.calculate(input), { generatedAt: fixedDate })).join('\n');
  assert.ok(okText.includes('п. 51: Наличие требуемого количества исправных и прошедших техническое обслуживание первичных средств пожаротушения. Осуществление эксплуатации и технического обслуживания огнетушителей в соответствии с требованиями документов по стандартизации'));
  assert.ok(okText.includes('\nсоответствует\n'));
  assert.ok(!okText.includes('Степень нарушения'));
});

test('номер и дата акта, наименование субъекта: пустые и неполные значения', () => {
  assert.equal(R.actText({}), '');
  assert.equal(R.actText({ actNo: '  ', actDate: '' }), '');
  assert.equal(R.actText({ actNo: '7' }), '№ 7');
  assert.equal(R.actText({ actNo: '№ 7' }), '№ 7');
  assert.equal(R.actText({ actDate: '2026-11-10' }), 'от 10.11.2026');
  assert.equal(R.actText({ actNo: '7', actDate: '2026-11-10' }), '№ 7 от 10.11.2026');
  assert.equal(R.subjectText({}), '');
  assert.equal(R.subjectText({ owner: ' ТОО «А» ' }), 'ТОО «А»');
  assert.equal(R.subjectText({ name: 'Склад' }), 'Склад');
  assert.equal(R.subjectText({ owner: 'ТОО «А»', name: 'Склад' }), 'ТОО «А», Склад');
});

test('версия в колонтитуле берётся из package.json, если её не передали', () => {
  const dd = R.buildDoc(E.calculate(inputs().business), { generatedAt: fixedDate });
  const v = require('../package.json').version;
  assert.ok(collectStrings(dd.footer(1, 1), []).join(' ').includes('версия ' + v));
});

test('встроенный шрифт vendor/vfs_report.js содержит все казахские буквы (непустые глифы)', () => {
  const vfs = require('../vendor/vfs_report.js').pdfMake.vfs;
  const kkLetters = 'ӘәҒғҚқҢңӨөҰұҮүҺһІі';
  function glyphId(buf, cp) {
    const numTables = buf.readUInt16BE(4);
    const tbl = {};
    for (let i = 0; i < numTables; i++) {
      const o = 12 + i * 16;
      tbl[buf.toString('ascii', o, o + 4)] = buf.readUInt32BE(o + 8);
    }
    const n = buf.readUInt16BE(tbl.cmap + 2);
    let gid = 0;
    for (let i = 0; i < n && !gid; i++) {
      const t = tbl.cmap + buf.readUInt32BE(tbl.cmap + 8 + i * 8);
      if (buf.readUInt16BE(t) !== 4) continue;
      const segX2 = buf.readUInt16BE(t + 6), segs = segX2 / 2;
      const ends = t + 14, starts = ends + segX2 + 2, deltas = starts + segX2, roffs = deltas + segX2;
      for (let s = 0; s < segs; s++) {
        const e = buf.readUInt16BE(ends + s * 2), st = buf.readUInt16BE(starts + s * 2);
        if (cp >= st && cp <= e) {
          const d = buf.readInt16BE(deltas + s * 2), r = buf.readUInt16BE(roffs + s * 2);
          gid = r === 0 ? ((cp + d) & 0xFFFF) : ((buf.readUInt16BE(roffs + s * 2 + r + (cp - st) * 2) + d) & 0xFFFF);
          break;
        }
      }
    }
    if (!gid) return 0;
    const locFmt = buf.readInt16BE(tbl.head + 50);
    const a = locFmt ? buf.readUInt32BE(tbl.loca + gid * 4) : buf.readUInt16BE(tbl.loca + gid * 2) * 2;
    const b = locFmt ? buf.readUInt32BE(tbl.loca + (gid + 1) * 4) : buf.readUInt16BE(tbl.loca + (gid + 1) * 2) * 2;
    return b > a ? gid : 0;
  }
  ['Tinos-Regular.ttf', 'Tinos-Bold.ttf'].forEach(name => {
    assert.ok(vfs[name], 'в vfs есть ' + name);
    const buf = Buffer.from(vfs[name], 'base64');
    for (const ch of kkLetters) {
      assert.ok(glyphId(buf, ch.codePointAt(0)) > 0, name + ': есть глиф ' + ch);
    }
  });
});

test('казахский отчёт для каждого примера: официальные тексты приказа 758/31 и нет русских служебных слов', () => {
  const req51Kk = 'Жарамды және техникалық қызмет көрсетуден өткен алғашқы өрт сөндіру құралдарының талап етілетін санының болуы. Стандарттау жөніндегі құжаттардың талаптарына сәйкес өрт сөндіргіштерді пайдалануды және оларға техникалық қызмет көрсетуді жүзеге асыру';
  const signLabelsKk = [
    'Лауазымды адам (-дар)',
    'Лауазымы',
    '(қолы)',
    'тегі, аты, әкесінің аты (бар болған жағдайда)',
    'Бақылау және қадағалау субъектісінің басшысы'
  ];
  const headerLabelsKk = [
    'Бақылау және қадағалау субъектісіне (объектісіне) тексеруді/бару арқылы профилактикалық бақылауды тағайындаған мемлекеттік орган',
    'Бақылау және қадағалау субъектісіне (объектісіне) тексеруді/бару арқылы профилактикалық бақылауды тағайындау туралы акт (№, күні)',
    'Бақылау және қадағалау субъектісінің (объектісінің) атауы',
    'Бақылау және қадағалау субъектісінің (объектісінің) (жеке сәйкестендіру нөмірі), бизнес сәйкестендіру нөмірі',
    'Орналасқан мекенжайы'
  ];
  const forbiddenRu = ['огнетушител', 'помещени', 'этаж', 'требуется', 'Приложение', 'нарушени'];
  const stdTitlesRu = [
    '«Техника пожарная. Огнетушители. Требования к эксплуатации»',
    '«ССБТ. Цвета сигнальные, знаки безопасности и разметка сигнальная»',
    '«Пожарная техника. Огнетушители, установки пожаротушения и пожарной сигнализации. Обозначения условные графические»'
  ];

  Object.keys(P.EXAMPLES).forEach(key => {
    const input = P.EXAMPLES[key].build();
    input.building.date = '2026-11-11';
    input.building.inspector = 'Иванов И. И., инспектор';
    if (key === 'factory') {
      input.floors.forEach((f, fi) => {
        f.rooms.forEach((r, ri) => { r.id = 'x' + fi + '_' + ri; });
        f.plan = { open: true, ext: [] };
        f.installedOP = 0;
        f.installedOU = 0;
      });
    }
    const result = E.calculate(input, { lang: 'kk' });
    const audit = PL.audit(input, result, { lang: 'kk' });
    const dd = R.buildDoc(result, {
      lang: 'kk',
      generatedAt: fixedDate,
      audit: audit,
      schemes: PL.schemes(input, result, audit),
      link: 'https://example.kz/#o=kk_' + key
    });
    const strings = docStrings(dd);
    const text = strings.join('\n');
    assert.ok(text.includes(req51Kk), key + ': официальный текст требования 51');
    assert.ok(text.includes('Талаптарға сәйкес емес'), key + ': статус несоответствия');
    assert.ok(text.includes('елеулі'), key + ': степень елеулі при несоответствии');
    signLabelsKk.forEach(s => assert.ok(text.includes(s), key + ': подпись «' + s + '»'));
    headerLabelsKk.forEach(s => assert.ok(text.includes(s), key + ': шапка «' + s + '»'));
    forbiddenRu.forEach(w => assert.ok(!text.includes(w), key + ': не должно быть «' + w + '»'));
    // Без учёта русских названий ГОСТ/СТ РК в кавычках запрещённых слов нет и без учёта регистра
    let stripped = text;
    stdTitlesRu.forEach(t => { stripped = stripped.split(t).join(''); });
    forbiddenRu.forEach(w => assert.ok(!stripped.toLowerCase().includes(w.toLowerCase()), key + ' (ci): «' + w + '»'));
    assert.deepEqual(missingGlyphs(strings), [], key + ': все знаки есть в Tinos');
    assert.deepEqual(strings.filter(s => !s.startsWith('<svg') && (s.includes('—') || s.includes('·'))), [], key + ': без длинных тире и «·»');
    // при соответствии: «Талаптарға сәйкес» и без «елеулі»
    const okInput = P.EXAMPLES[key].build();
    okInput.floors.forEach(f => { f.plan = null; f.installedOP = 50; f.installedOU = 20; });
    const okRes = E.calculate(okInput, { lang: 'kk' });
    const okAud = PL.audit(okInput, okRes, { lang: 'kk' });
    const okText = docStrings(R.buildDoc(okRes, { lang: 'kk', generatedAt: fixedDate, audit: okAud })).join('\n');
    assert.ok(okText.includes(req51Kk), key + ' (ok): требование 51');
    assert.ok(okText.includes('Талаптарға сәйкес') && !okText.includes('Талаптарға сәйкес емес'), key + ' (ok): соответствует');
    assert.ok(!okText.includes('елеулі'), key + ' (ok): нет степени елеулі');
  });
});

test('казахский отчёт: порошковый в серверной идёт в «Ұсынылатын шаралар», вывод «Талаптарға сәйкес»', () => {
  const input = { kind: 'public', floors: [{ rooms: [
    Object.assign(P.blankRoom('server'), { id: 's', name: 'Серверная', area: 20 }),
    Object.assign(P.blankRoom('office'), { id: 'o', name: 'Офис', area: 100 })
  ], plan: { ext: [{ k: 's:0', u: 0.5, v: 0.5, t: 'op' }, { k: 's:0', u: 0.2, v: 0.5, t: 'ou' }, { k: 'o:0', u: 0.5, v: 0.5, t: 'op' }] } }] };
  const result = E.calculate(input, { lang: 'kk' });
  const audit = PL.audit(input, result, { lang: 'kk' });
  const text = docStrings(R.buildDoc(result, { lang: 'kk', generatedAt: fixedDate, audit: audit })).join('\n');
  ['Ұсынылатын шаралар', 'Ұсынылатын шаралар: 1.', 'Ұнтақты өрт сөндіргішті көмірқышқыл өрт сөндіргішке (ОУ) ауыстыру ұсынылады', '3-қосымша, 9-т.'].forEach(x => assert.ok(text.includes(x), 'есть «' + x + '»'));
  assert.ok(text.includes('Талаптарға сәйкес') && !text.includes('Талаптарға сәйкес емес'));
  assert.ok(!text.includes('Анықталған бұзушылықтар') && !text.includes('елеулі'));
});

test('казахские ключи и тексты полные: нет undefined и пустых строк на примерах и 40 случайных объектах', () => {
  const N = require('../js/norms.js');
  const KK = require('../js/texts-kk.js');
  // Проверка покрытия всех таблиц и справочников из norms.js и signs.js
  Object.keys(N.CATEGORIES).forEach(k => assert.ok(KK.CATEGORIES[k], 'CATEGORIES.' + k));
  Object.keys(N.PORTABLE_TYPES).forEach(k => assert.ok(KK.PORTABLE_NAMES[k], 'PORTABLE_NAMES.' + k));
  Object.keys(N.WHEELED_TYPES).forEach(k => assert.ok(KK.WHEELED_NAMES[k], 'WHEELED_NAMES.' + k));
  Object.keys(N.TABLE1).forEach(k => assert.ok(KK.TABLE1_TITLES[k], 'TABLE1_TITLES.' + k));
  Object.keys(N.TABLE2).forEach(k => assert.ok(KK.TABLE2_TITLES[k], 'TABLE2_TITLES.' + k));
  Object.keys(N.TABLE5).forEach(k => assert.ok(KK.TABLE5_TITLES[k], 'TABLE5_TITLES.' + k));
  assert.equal(KK.SOURCES.length, N.SOURCES.length);
  KK.SOURCES.forEach(s => assert.ok(s.id && s.title, 'SOURCES ' + s.id));
  S.ORDER.forEach(t => assert.ok(KK.plan.signNames[t], 'signNames.' + t));
  Object.keys(R.KIND_LABEL).forEach(k => assert.ok(KK.report.kindLabel[k], 'kindLabel.' + k));
  // Все строковые ключи в texts-kk непустые
  function checkTree(obj, prefix) {
    Object.keys(obj).forEach(k => {
      const v = obj[k], p = prefix ? prefix + '.' + k : k;
      if (typeof v === 'string') assert.ok(v.length > 0 && !/undefined|NaN/.test(v), 'пустая строка: ' + p);
      else if (v && typeof v === 'object' && !Array.isArray(v)) checkTree(v, p);
    });
  }
  checkTree(KK, 'KK');

  // Проверка methodology на kk
  [{}, { rounding: 'block', floorMinAll: true, onlyPowderAndCO2: false }].forEach(opts => {
    const ruM = E.methodology(opts, { kind: 'public' });
    const kkM = E.methodology(Object.assign({}, opts, { lang: 'kk' }), { kind: 'public' });
    assert.equal(kkM.length, ruM.length, 'methodology length');
    kkM.forEach((s, idx) => assert.ok(typeof s === 'string' && s.trim().length > 0 && !/undefined|NaN/.test(s), 'methodology ' + idx));
  });

  // Все примеры + 40 случайных объектов: сверка полноты расчёта, нарушений и отчёта
  const cases = Object.keys(P.EXAMPLES).map(k => ({ name: k, input: P.EXAMPLES[k].build(), opts: {} }));
  const rnd = mulberry32(20261211);
  for (let i = 0; i < 40; i++) {
    const input = randomObject(rnd, i), opts = randomOptions(rnd);
    input.floors.forEach(f => {
      if (rnd() < 0.5) f.plan = { open: true, ext: f.rooms.filter(() => rnd() < 0.5).map(r => ({ k: r.id + ':0', u: rnd(), v: rnd(), t: rnd() < 0.7 ? 'op' : 'ou' })) };
      else if (rnd() < 0.5) { f.installedOP = Math.floor(rnd() * 6); f.installedOU = Math.floor(rnd() * 3); }
    });
    cases.push({ name: 'random-' + i, input: input, opts: opts });
  }
  const forbiddenRu = ['огнетушител', 'помещени', 'этаж', 'требуется', 'Приложение', 'нарушени'];
  cases.forEach(c => {
    const ruRes = E.calculate(c.input, c.opts);
    const kkRes = E.calculate(c.input, Object.assign({}, c.opts, { lang: 'kk' }));
    // Числа и состав огнетушителей не меняются от языка
    assert.deepEqual(kkRes.summary, ruRes.summary, c.name + ': summary');
    assert.deepEqual(kkRes.totals.map(t => [t.kind, t.code, t.charge, t.count]), ruRes.totals.map(t => [t.kind, t.code, t.charge, t.count]), c.name + ': totals');
    // Все шаги, пояснения, замечания, допущения и требования непустые и без undefined
    assert.equal(kkRes.assumptions.length, ruRes.assumptions.length, c.name + ': assumptions count');
    assert.equal(kkRes.placement.length, ruRes.placement.length, c.name + ': placement count');
    assert.equal(kkRes.warnings.length, ruRes.warnings.length, c.name + ': warnings count');
    kkRes.assumptions.concat(kkRes.placement, kkRes.warnings).forEach(s => assert.ok(s && !/undefined|NaN/.test(s), c.name));
    kkRes.floors.forEach((f, fi) => {
      assert.ok(f.name && !/undefined/.test(f.name), c.name + ' floor ' + fi);
      f.units.forEach(u => {
        assert.ok(u.title && u.norm && !/undefined/.test(u.norm), c.name);
        u.steps.forEach(st => assert.ok(st.ref && st.text && !/undefined|NaN/.test(st.ref + st.text), c.name));
        u.lines.forEach(l => assert.ok(l.basis && !/undefined|NaN/.test(l.basis), c.name));
        u.notes.forEach(n => assert.ok(n && !/undefined|NaN/.test(n), c.name));
      });
    });
    const ruAud = PL.audit(c.input, ruRes);
    const kkAud = PL.audit(c.input, kkRes, { lang: 'kk' });
    assert.equal(kkAud.findings.length, ruAud.findings.length, c.name + ': findings count');
    kkAud.findings.forEach(f => assert.ok(f.floor && f.what && f.action && f.ref && !/undefined|NaN/.test(f.text + f.action + f.ref), c.name));
    const dd = R.buildDoc(kkRes, {
      lang: 'kk',
      generatedAt: fixedDate,
      audit: kkAud,
      schemes: PL.schemes(c.input, kkRes, kkAud),
      link: 'https://example.kz/#o=' + c.name
    });
    const strings = docStrings(dd);
    const joined = strings.join('\n');
    assert.ok(!/undefined|NaN/.test(joined), c.name + ': нет undefined/NaN в отчёте');
    assert.deepEqual(missingGlyphs(strings), [], c.name + ': все знаки в шрифте');
    forbiddenRu.forEach(w => assert.ok(!joined.includes(w), c.name + ': нет «' + w + '»'));
  });
});
