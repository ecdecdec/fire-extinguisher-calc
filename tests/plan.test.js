// Тесты схемы этажа, перечня нарушений и ссылки на расчёт. Запуск: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../js/engine.js');
const P = require('../js/presets.js');
const PL = require('../js/plan.js');
const SH = require('../js/share.js');

function room(id, name, area, extra) {
  return Object.assign({ id: id, name: name, area: area, category: 'PUB', classes: ['A', 'E'] }, extra || {});
}
function check(input, options) {
  const result = E.calculate(input, options);
  return { input: input, result: result, audit: PL.audit(input, result) };
}
function count(ext, t) { return ext.filter(e => e.t === t).length; }

// ---------- расчёт: помещения с электроникой ----------

test('в помещении с электроникой порошковый не предлагается и вручную не выбирается', () => {
  const r = E.calculate({ kind: 'public', floors: [{ rooms: [room('s', 'Серверная', 20, { sensitive: true }), room('o', 'Офис', 50)] }] });
  const server = r.floors[0].units.find(u => u.title === 'Серверная');
  assert.equal(server.lines[0].code, 'ОУ-3');
  assert.deepEqual(server.alternatives, []);
  const forced = E.calculate({ kind: 'public', floors: [{ rooms: [room('s', 'Серверная', 20, { sensitive: true, forceType: 'P5' }), room('o', 'Офис', 50)] }] });
  assert.equal(forced.floors[0].units.find(u => u.title === 'Серверная').lines[0].code, 'ОУ-3');
  assert.ok(forced.warnings.some(w => w.includes('не применяется')));
  // обычному помещению порошковый по-прежнему можно выбрать вручную
  const office = r.floors[0].units.find(u => u.title === 'Офис');
  assert.ok(office.alternatives.some(a => a.code === 'ОП-10'));
});

test('этаж только из серверных: минимум на этаж добирается углекислотным', () => {
  const r = E.calculate({ kind: 'public', floors: [{ rooms: [room('s', 'Серверная', 20, { sensitive: true })] }] });
  assert.deepEqual(r.totals.map(t => t.code + ':' + t.count), ['ОУ-3:2']);
  assert.equal(r.floors[0].portable.powder, 0);
});

test('коридор без размеров и неправдоподобная площадь дают предупреждения', () => {
  const corridor = Object.assign(P.blankRoom('corridor'), { id: 'c', name: 'Коридор', area: 120 });
  const r = E.calculate({ kind: 'public', floors: [{ rooms: [corridor] }] });
  assert.ok(r.warnings.some(w => w.includes('не проверено')));
  const withDims = E.calculate({ kind: 'public', floors: [{ rooms: [Object.assign({}, corridor, { length: 60, width: 2 })] }] });
  assert.ok(!withDims.warnings.some(w => w.includes('не проверено')));
  assert.equal(withDims.summary.portable, 2); // по площади 1, по расстоянию 2 места
  const short = E.calculate({ kind: 'public', floors: [{ rooms: [Object.assign({}, corridor, { area: 40 })] }] });
  assert.deepEqual(short.warnings, []);
  const typo = E.calculate({ kind: 'public', floors: [{ rooms: [room('z', 'Зал', 1e9)] }] });
  assert.ok(typo.warnings.some(w => w.includes('проверьте ввод')));
});

test('назначение по имени помещения: серверная не остаётся кабинетом', () => {
  const g = P.guessPurpose;
  [['Серверная', 'server'], ['серверная № 2', 'server'], ['Узел связи', 'server'], ['АТС', 'server'], ['Помещение АТС', 'server'],
    ['Архив', 'archive'], ['Выставочный зал', 'museum'], ['Электрощитовая', 'electro'], ['Щитовая', 'electro'], ['ГРЩ', 'electro'],
    ['Склад ЛВЖ', 'store_liquid'], ['Склад', 'store_solid'], ['Котельная', 'boiler'], ['Венткамера', 'vent'], ['ИТП', 'vent'],
    ['Кладовая', 'storeroom'], ['Механический цех', 'workshop'], ['Коридор 2 этажа', 'corridor'], ['Вестибюль', 'corridor'],
    ['Обеденный зал', 'canteen'], ['Торговый зал', 'shopfloor'], ['Актовый зал', 'hall'], ['Учебный класс', 'classroom'],
    ['Кабинет директора', 'office'], ['Приёмная', 'office'], ['Палата', 'ward']
  ].forEach(([name, id]) => assert.equal(g(name), id, name));
  // сокращения ищутся как отдельные слова, неизвестное и пустое имя — без догадок
  [['Статистика', null], ['Лаборатория', null], ['', null], [null, null]].forEach(([name, id]) => assert.equal(g(name), id, String(name)));
  // каждое угаданное назначение есть в справочнике, и серверная по имени считается углекислотным
  const server = Object.assign(P.blankRoom('office'), { name: 'Серверная', area: 20 });
  P.applyPurpose(server, g(server.name));
  const r = E.calculate({ kind: 'public', floors: [{ rooms: [server] }] });
  assert.deepEqual(r.totals.map(t => t.code + ':' + t.count), ['ОУ-3:2']);
});

// ---------- схема: расположение ----------

test('схема строится сама: точные и условные прямоугольники, копии, коридор посередине', () => {
  const floor = { rooms: [
    Object.assign(P.blankRoom('corridor'), { id: 'c', name: 'Коридор', area: 60, length: 30, width: 2 }),
    room('a', 'Кабинет', 18, { count: 4 }),
    room('b', 'Зал', 60, { length: 10, width: 6 }),
    room('n', 'Без площади', '')
  ] };
  const inst = PL.instances(floor, { kind: 'public' }, 0);
  assert.equal(inst.list.length, 6); // коридор + 4 кабинета + зал; помещение без площади не рисуется
  assert.deepEqual(inst.list.map(r => r.approx), [false, true, true, true, true, false]);
  inst.list.forEach(r => assert.equal(r.limit, 20));
  const cab = inst.list[1];
  assert.ok(Math.abs(cab.w * cab.h - 18) < 1e-9);
  const rects = PL.layout(inst.list, null);
  const spine = rects[0];
  assert.deepEqual([spine.x, spine.y], [0, 0]);
  // остальные примыкают к коридору сверху или снизу и не пересекаются
  rects.slice(1).forEach(r => assert.ok(Math.abs(r.y + r.h) < 1e-9 || Math.abs(r.y - spine.h) < 1e-9, r.key));
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i], b = rects[j];
      const overlap = a.x < b.x + b.w - 1e-9 && b.x < a.x + a.w - 1e-9 && a.y < b.y + b.h - 1e-9 && b.y < a.y + a.h - 1e-9;
      assert.ok(!overlap, a.key + ' и ' + b.key);
    }
  }
});

test('расположение можно закрепить; новые помещения встают ниже; перетаскивание прилипает к стенам', () => {
  const list = PL.instances({ rooms: [room('a', 'А', 100, { length: 10, width: 10 }), room('b', 'Б', 100, { length: 10, width: 10 })] }, { kind: 'public' }, 0).list;
  const pos = PL.freeze(PL.layout(list, null));
  pos['b:0'] = [40, 0];
  const more = PL.instances({ rooms: [room('a', 'А', 100, { length: 10, width: 10 }), room('b', 'Б', 100, { length: 10, width: 10 }), room('c', 'В', 25, { length: 5, width: 5 })] }, { kind: 'public' }, 0).list;
  const rects = PL.layout(more, pos);
  assert.deepEqual([rects[1].x, rects[1].y], [40, 0]);
  assert.ok(rects[2].y >= 10, 'новое помещение ниже остальных');
  // помещение Б отпущено рядом с правой стеной А — встаёт вплотную
  assert.deepEqual(PL.snap(rects, 'b:0', 10.4, 0.3), [10, 0]);
  // вдали от соседей — по сетке 0,5 м
  assert.deepEqual(PL.snap(rects, 'b:0', 70.26, 33.1), [70.5, 33]);
  assert.equal(PL.at(rects, 5, 5).key, 'a:0');
  assert.equal(PL.at(rects, 500, 500), null);
});

// ---------- схема: расстояние и нарушения ----------

test('пример «бизнес-центр»: два нарушения и рекомендация на первом этаже, второй этаж в норме', () => {
  const x = check(P.EXAMPLES.business.build());
  assert.equal(x.result.floors[0].fromPlan, true);
  assert.equal(x.audit.status, 'bad');
  assert.equal(x.audit.checked, 2);
  assert.deepEqual(x.audit.findings.map(f => f.floor), ['1 этаж', '1 этаж', '1 этаж']);
  const text = x.audit.findings.map(f => f.text).join('\n');
  assert.ok(text.includes('Недостаточно порошковых огнетушителей (ОП): установлено 3 из 4 требуемых.'));
  assert.ok(text.includes('Недостаточно углекислотных огнетушителей (ОУ): установлено 0 из 1 требуемого.'));
  assert.ok(text.includes('«Серверная»: установлен порошковый огнетушитель'));
  assert.deepEqual(x.audit.findings.map(f => f.level), ['bad', 'bad', 'note']);
  assert.ok(x.audit.findings.every(f => f.ref.startsWith('Прил. 3')));
  assert.equal(x.audit.floors[0].cover.bad, 0);
  assert.deepEqual(x.audit.floors[1].findings, []);
});

test('отмеченное на схеме заменяет вписанные числа; метки несуществующих помещений не считаются', () => {
  const input = { kind: 'public', floors: [{ installedOP: 9, installedOU: 9, rooms: [room('o', 'Офис', 200, { length: 20, width: 10 })],
    plan: { ext: [{ k: 'o:0', u: 0.5, v: 0.5, t: 'op' }, { k: 'gone:0', u: 0.5, v: 0.5, t: 'op' }, { k: 'o:7', u: 0.5, v: 0.5, t: 'ou' }] } }] };
  const x = check(input);
  assert.deepEqual([x.result.floors[0].check.installedOP, x.result.floors[0].check.installedOU], [1, 0]);
  assert.equal(x.audit.floors[0].ext.length, 1);
  // без меток работают вписанные числа
  input.floors[0].plan.ext = [];
  assert.equal(E.calculate(input).floors[0].check.installedOP, 9);
  assert.equal(E.calculate(input).floors[0].fromPlan, false);
});

test('п. 4 на схеме: в длинном коридоре с одним огнетушителем часть площади дальше нормы', () => {
  const corridor = Object.assign(P.blankRoom('corridor'), { id: 'c', name: 'Коридор', area: 120, length: 60, width: 2 });
  const input = { kind: 'public', floors: [{ rooms: [corridor], plan: { ext: [{ k: 'c:0', u: 0.02, v: 0.5, t: 'op' }] } }] };
  const x = check(input);
  const far = x.audit.findings.find(f => f.ref === 'Прил. 3, п. 4');
  assert.ok(far, 'есть нарушение по расстоянию');
  assert.equal(far.level, 'bad');
  assert.ok(/до ближайшего огнетушителя достигает 5\d(,\d)? м при норме не более 20 м/.test(far.text), far.text);
  assert.ok(x.audit.floors[0].cover.share > 0.6 && x.audit.floors[0].cover.share < 0.7);
  // два огнетушителя на четверти и трёх четвертях длины закрывают коридор
  input.floors[0].plan.ext = [{ k: 'c:0', u: 0.25, v: 0.5, t: 'op' }, { k: 'c:0', u: 0.75, v: 0.5, t: 'op' }];
  assert.equal(check(input).audit.floors[0].cover.bad, 0);
  // без размеров форма условная — это не нарушение, а «проверить на месте»
  const noDims = { kind: 'public', floors: [{ rooms: [Object.assign({}, corridor, { length: '', width: '' })], plan: { ext: [{ k: 'c:0', u: 0.02, v: 0.5, t: 'op' }] } }] };
  assert.equal(check(noDims).audit.findings.find(f => f.ref === 'Прил. 3, п. 4').level, 'warn');
  // пока на схеме ничего не отмечено, расстояние не проверяется
  input.floors[0].plan.ext = [];
  assert.deepEqual(check(input).audit.findings, []);
});

test('порошковый в серверной: рекомендация по п. 9, не нарушение; где табл. 1 сама требует порошковый, записи нет', () => {
  const input = { kind: 'public', floors: [{ rooms: [room('s', 'Серверная', 20, { sensitive: true }), room('o', 'Офис', 100)],
    plan: { ext: [{ k: 's:0', u: 0.5, v: 0.5, t: 'ou' }, { k: 'o:0', u: 0.5, v: 0.5, t: 'op' }] } }] };
  assert.deepEqual(check(input).audit.findings, []);
  input.floors[0].plan.ext[0].t = 'op';
  const found = check(input).audit.findings.filter(f => f.kind === 'powder');
  assert.equal(found.length, 1);
  assert.ok(found[0].text.includes('«Серверная»: установлен порошковый огнетушитель'));
  assert.deepEqual([found[0].level, found[0].ref, found[0].action], ['note', 'Прил. 3, п. 9', 'Рекомендуется заменить порошковый огнетушитель углекислотным (ОУ)']);
  // количество в норме, есть только рекомендация: проверка не даёт «не соответствует»
  input.floors[0].plan.ext.push({ k: 's:0', u: 0.2, v: 0.5, t: 'ou' });
  const onlyNote = check(input).audit;
  assert.deepEqual(onlyNote.findings.map(f => f.level), ['note']);
  assert.equal(onlyNote.status, 'ok');
  // категория Б: класс A углекислотным не закрыть — порошковый в таком помещении положен
  const b = { kind: 'industrial', floors: [{ rooms: [room('p', 'Пультовая', 50, { category: 'CB', sensitive: true })],
    plan: { ext: [{ k: 'p:0', u: 0.3, v: 0.5, t: 'op' }, { k: 'p:0', u: 0.7, v: 0.5, t: 'ou' }] } }] };
  assert.ok(!check(b).audit.findings.some(f => f.text.includes('установлен порошковый')));
});

// ---------- расстановка по нормам ----------

test('расстановка по нормам: столько, сколько по расчёту, и без мест дальше нормы', () => {
  [P.EXAMPLES.business.build(), P.EXAMPLES.factory.build()].forEach(input => {
    input.floors.forEach((f, fi) => f.rooms.forEach((r, ri) => { r.id = r.id || ('x' + fi + '_' + ri); }));
    const result = E.calculate(input);
    input.floors.forEach((floor, fi) => {
      const rects = PL.layout(PL.instances(floor, result.building, fi).list, null);
      const want = PL.scene(rects, PL.propose(rects, result.floors[fi]));
      const fr = result.floors[fi];
      const onPlan = id => rects.some(r => r.roomId === id);
      // порошковых и углекислотных — как по расчёту (кроме объектов без площади, которых нет на схеме)
      const need = { op: 0, ou: 0 };
      fr.units.forEach(u => u.lines.forEach(l => {
        if (l.kind !== 'portable' || !(u.kind === 'floorMin' || u.rooms.some(r => onPlan(r.id)))) return;
        need[l.agent === 'powder' ? 'op' : 'ou'] += l.count;
      }));
      const norm = want.ext.filter(e => !e.extra);
      assert.deepEqual({ op: count(norm, 'op'), ou: count(norm, 'ou') }, need, input.building.name + ', ' + fr.name);
      assert.equal(want.cover.bad, 0, 'всё в пределах нормы: ' + fr.name);
      // порошковый попадает в помещение с электроникой, только если так требует расчёт
      want.ext.forEach(e => {
        if (e.t !== 'op' || !e.rect.sensitive) return;
        const unit = fr.units.find(u => u.rooms.some(r => r.id === e.rect.roomId));
        assert.ok(unit.lines.some(l => l.agent === 'powder'));
      });
    });
  });
});

test('расстановка: большой зал закрывается местами в глубине, длинный коридор — вдоль стен', () => {
  const hall = { kind: 'public', floors: [{ rooms: [room('h', 'Зал', 2400, { length: 60, width: 40 })] }] };
  let result = E.calculate(hall);
  let rects = PL.layout(PL.instances(hall.floors[0], result.building, 0).list, null);
  let want = PL.scene(rects, PL.propose(rects, result.floors[0]));
  assert.equal(count(want.ext, 'op'), 12);
  assert.equal(want.cover.bad, 0);
  const corridor = { kind: 'public', floors: [{ rooms: [Object.assign(P.blankRoom('corridor'), { id: 'c', name: 'Коридор', area: 300, length: 100, width: 3 })] }] };
  result = E.calculate(corridor);
  rects = PL.layout(PL.instances(corridor.floors[0], result.building, 0).list, null);
  want = PL.scene(rects, PL.propose(rects, result.floors[0]));
  assert.equal(want.ext.length, 3);
  assert.equal(want.cover.bad, 0);
  // пустой этаж
  assert.deepEqual(PL.propose([], null), []);
});

test('минимум на этаж ставится в коридор, а не в серверную', () => {
  const input = { kind: 'public', floors: [{ rooms: [
    room('s', 'Серверная', 20, { sensitive: true }),
    Object.assign(P.blankRoom('corridor'), { id: 'c', name: 'Коридор', area: 30, length: 15, width: 2 })
  ] }] };
  const result = E.calculate(input);
  const rects = PL.layout(PL.instances(input.floors[0], result.building, 0).list, null);
  const want = PL.resolve(rects, PL.propose(rects, result.floors[0]));
  assert.ok(want.filter(e => e.rect.roomId === 's').every(e => e.t === 'ou'));
  assert.ok(want.some(e => e.t === 'op'));
});

test('расстановка: лишние по количеству — в коридор, огнетушитель помещения — у стены к коридору', () => {
  // шесть кабинетов по 30 м² и коридор считаются вместе (п. 7): 2 × ОП-5. Первый огнетушитель
  // закрывает всё по расстоянию, второй нужен по количеству — он тоже в коридоре, а не в углу кабинета
  const rooms = [];
  for (let i = 0; i < 6; i++) rooms.push(room('k' + i, 'Кабинет ' + (i + 1), 30, { length: 6, width: 5 }));
  rooms.push(Object.assign(P.blankRoom('corridor'), { id: 'c', name: 'Коридор', area: 72, length: 36, width: 2 }));
  rooms.push(Object.assign(P.blankRoom('storeroom'), { id: 'st', name: 'Кладовая', area: 12, length: 4, width: 3 }));
  const input = { kind: 'public', floors: [{ rooms }] };
  const result = E.calculate(input);
  const rects = PL.layout(PL.instances(input.floors[0], result.building, 0).list, null);
  const want = PL.scene(rects, PL.propose(rects, result.floors[0]));
  assert.equal(want.cover.bad, 0);
  const corridor = rects.find(r => r.corridor);
  const pooled = want.ext.filter(e => e.code === 'ОП-5' && !['st'].includes(e.rect.roomId));
  assert.ok(pooled.length >= 2 && pooled.every(e => e.rect === corridor), pooled.map(e => e.rect.name).join(', '));
  // огнетушители в коридоре разнесены, а не стоят рядом
  assert.ok(Math.abs(pooled[0].x - pooled[1].x) > corridor.w / 3, pooled.map(e => e.x.toFixed(1)).join(' и '));
  // кладовая — отдельный расчёт (другая категория): огнетушитель у стены, ближайшей к коридору
  const own = want.ext.find(e => e.rect.roomId === 'st');
  const toCorr = e => Math.hypot(Math.max(corridor.x - e.x, 0, e.x - corridor.x - corridor.w), Math.max(corridor.y - e.y, 0, e.y - corridor.y - corridor.h));
  assert.ok(own && toCorr(own) < 1, own && toCorr(own).toFixed(2));
});

test('расстановка: второй огнетушитель в помещении без коридора — у середины стены, не в углу', () => {
  // 200 м² — один огнетушитель по площади, второй по п. 5 (не менее двух на этаже)
  const input = { kind: 'public', floors: [{ rooms: [room('o', 'Офис', 200, { length: 20, width: 10 })] }] };
  const result = E.calculate(input);
  const rects = PL.layout(PL.instances(input.floors[0], result.building, 0).list, null);
  const want = PL.scene(rects, PL.propose(rects, result.floors[0]));
  assert.equal(want.ext.length, 2);
  const r = rects[0];
  want.ext.forEach(e => {
    const corner = Math.min(...[[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]].map(c => Math.hypot(e.x - c[0], e.y - c[1])));
    assert.ok(corner > 3, 'до угла ' + corner.toFixed(1) + ' м');
  });
  // и не рядом друг с другом
  assert.ok(Math.hypot(want.ext[0].x - want.ext[1].x, want.ext[0].y - want.ext[1].y) >= 9);
});

test('рисунок схемы для отчёта: все помещения и метки, без кругов расстояния', () => {
  const x = check(P.EXAMPLES.business.build());
  const pic = PL.svg(x.audit.floors[0], 250, 230);
  assert.ok(pic.svg.startsWith('<svg ') && pic.svg.endsWith('</svg>'));
  assert.ok(pic.width <= 250 && pic.height <= 230.01);
  // 3 огнетушителя: красный знак F04 с буквой П; выход и пожарный кран знаками.
  // Круги предельного расстояния в отчёт не рисуются, места дальше нормы закрашены.
  assert.equal((pic.svg.match(/stroke-dasharray="2 2"/g) || []).length, 0);
  assert.equal((pic.svg.match(/>П<\/text>/g) || []).length, 3);
  assert.ok(pic.svg.includes('#008351') && pic.svg.includes('#C1121C'), 'зелёный знак выхода и красные знаки');
  assert.ok(pic.svg.includes('Офисы'));
  assert.ok(!/NaN|undefined|Infinity/.test(pic.svg));
  // имя помещения с разметкой не ломает рисунок
  const odd = check({ kind: 'public', floors: [{ rooms: [room('q', '<b>&"', 400, { length: 20, width: 20 })], plan: { ext: [{ k: 'q:0', u: 0.5, v: 0.5, t: 'op' }] } }] });
  assert.ok(PL.svg(odd.audit.floors[0], 400, 230).svg.includes('&lt;b&gt;&amp;&quot;'));
});

test('подписи помещений в PDF-схеме не обрезаются и не перекрываются знаками', () => {
  // Извлекаем текстовые подписи и рамки знаков из SVG, проверяя отсутствие обрезки и наложений.
  function inspectSvg(pic) {
    const labels = [...pic.svg.matchAll(/<text ([^>]*)>([^<]*)<\/text>/g)]
      .filter(m => m[1].includes('fill="#222222"'))
      .map(m => {
        const a = m[1];
        const x = parseFloat(a.match(/x="([^"]+)"/)[1]);
        const y = parseFloat(a.match(/y="([^"]+)"/)[1]);
        const fs = parseFloat(a.match(/font-size="([^"]+)"/)[1]);
        const anchorM = a.match(/text-anchor="([^"]+)"/);
        const anchor = anchorM ? anchorM[1] : 'start';
        const text = m[2];
        const w = text.length * fs * 0.45;
        const x0 = anchor === 'middle' ? x - w / 2 : (anchor === 'end' ? x - w : x);
        return { text: text, fs: fs, x0: x0, y0: y - fs * 0.85, x1: x0 + w, y1: y + fs * 0.15 };
      });
    const signs = [...pic.svg.matchAll(/<g transform="translate\(([^ ]+) ([^)]+)\) scale\(([^)]+)\)">/g)]
      .map(m => {
        const gx = parseFloat(m[1]), gy = parseFloat(m[2]), sc = parseFloat(m[3]);
        const sz = sc * 100;
        return { x0: gx, y0: gy, x1: gx + sz, y1: gy + sz };
      });
    return { labels, signs };
  }
  function overlap(a, b) { return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1; }

  // Примеры: «Кладовая» и «Серверная» не обрезаются, знаки не закрывают подписи
  const b = check(P.EXAMPLES.business.build());
  const scs = PL.schemes(b.input, b.result, b.audit);
  [scs[0].fact, scs[0].want].forEach(sc => {
    const pic = PL.svg(sc, 240, 230);
    const { labels, signs } = inspectSvg(pic);
    assert.ok(!pic.svg.includes('Кладо.'), 'нет обрезки Кладо.');
    assert.ok(!pic.svg.includes('Серверн.'), 'нет обрезки Серверн.');
    assert.ok(labels.some(l => l.text === 'Серверная'), 'Серверная целиком');
    assert.ok(labels.some(l => l.text === 'Кладовая'), 'Кладовая целиком');
    labels.forEach(l => signs.forEach(s => assert.ok(!overlap(l, s), 'знак не перекрывает «' + l.text + '»')));
  });

  // Производственная база: две строки для длинного названия и номера с легендой для тесных помещений
  const fin = P.EXAMPLES.factory.build();
  fin.floors.forEach((f, fi) => { f.rooms.forEach((r, ri) => { r.id = 'x' + fi + '_' + ri; }); f.plan = { open: true, ext: [] }; });
  const fx = check(fin);
  const fscs = PL.schemes(fx.input, fx.result, fx.audit);
  const fpic = PL.svg(fscs[0].want, 400, 230);
  const { labels, signs } = inspectSvg(fpic);
  labels.forEach(l => {
    assert.ok(!l.text.endsWith('.'), 'слово не обрезано: ' + l.text);
    signs.forEach(s => assert.ok(!overlap(l, s), 'знак не перекрывает «' + l.text + '»'));
  });
  assert.ok(fpic.rooms.length > 0, 'тесные помещения вынесены номерами в пояснение');
  assert.ok(fpic.rooms.some(rm => rm.name === 'Электрощитовая'), 'Электрощитовая в пояснении');

  // Один знак в центре небольшого помещения: подпись и знак расходятся без наложения
  const tight = check({
    kind: 'public',
    floors: [{
      rooms: [
        room('big', 'Большой зал', 600, { length: 30, width: 20 }),
        room('srv', 'Серверная', 16, { length: 4, width: 4, sensitive: true })
      ],
      plan: { open: true, ext: [{ k: 'srv:0', u: 0.5, v: 0.5, t: 'ou' }] }
    }]
  });
  const tpic = PL.svg(tight.audit.floors[0], 240, 230);
  const ti = inspectSvg(tpic);
  ti.labels.forEach(l => {
    assert.ok(!l.text.endsWith('.'), 'нет обрезки: ' + l.text);
    ti.signs.forEach(s => assert.ok(!overlap(l, s), 'знак не перекрывает «' + l.text + '»'));
  });
});

test('схемы для отчёта: этажи с отметками или открытой схемой', () => {
  const b = check(P.EXAMPLES.business.build());
  const s = PL.schemes(b.input, b.result, b.audit);
  assert.deepEqual(s.map(x => [x.name, !!x.fact]), [['1 этаж', true], ['2 этаж', true]]);
  assert.equal(count(s[0].want.ext, 'ou'), 1);
  const f = check(P.EXAMPLES.factory.build());
  assert.deepEqual(PL.schemes(f.input, f.result, f.audit), []);
});

// ---------- этаж по загруженному плану ----------

test('этаж по плану с картинки: контуры на своих местах, расстановка по ним, PDF-рисунок', () => {
  const V = require('../js/vision.js');
  const { readPng } = require('./helpers.js');
  const dir = require('node:path').join(__dirname, '..', 'examples');
  const meta = JSON.parse(require('node:fs').readFileSync(dir + '/plan-school.json', 'utf8'));
  const img = readPng(dir + '/plan-school.png');
  const found = V.findRooms(img.rgba, img.w, img.h, { scale: meta.scale });
  const blueprint = { img: 'k', w: img.w, h: img.h, scale: meta.scale, rooms: found.rooms.map(r => ({ id: r.id, poly: r.poly, bbox: r.bbox, lx: r.lx, ly: r.ly })) };
  const rooms = found.rooms.map((r, i) => {
    const purpose = meta.rooms[i].name === 'Серверная' ? 'server' : (V.looksLikeCorridor(r, meta.scale) ? 'corridor' : 'office');
    return Object.assign(P.blankRoom(purpose), { id: 'p' + r.id, name: meta.rooms[i].name, area: r.area, length: 1, width: 1, bp: r.id });
  });
  rooms.push(Object.assign(P.blankRoom('storeroom'), { id: 'extra', name: 'Склад во дворе', area: 20 })); // добавлено вручную
  const input = { kind: 'public', floors: [{ rooms, blueprint, plan: { open: true, ext: [] } }] };
  const result = E.calculate(input);
  const fa = PL.audit(input, result).floors[0];
  const planned = fa.rects.filter(r => r.fixed);
  assert.equal(planned.length, 16);
  assert.ok(planned.every(r => r.poly && r.poly.length >= 4 && !r.approx));
  // помещение стоит там же, где на картинке (в метрах)
  assert.ok(Math.abs(planned[0].x - found.rooms[0].bbox[0] / meta.scale) < 1e-9);
  assert.ok(Math.abs(planned[0].y - found.rooms[0].bbox[1] / meta.scale) < 1e-9);
  // добавленное вручную — под планом, не поверх него
  const extra = fa.rects.find(r => !r.fixed);
  assert.ok(extra.y >= Math.max(...planned.map(r => r.y + r.h)), 'вручную добавленное — ниже плана');
  // попадание в контур: точка внутри рамки, но вне контура L-образного помещения не считается
  const corridor = planned.find(r => r.corridor);
  assert.equal(PL.at(fa.rects, corridor.lx, corridor.ly).key, corridor.key);
  // расстановка по нормам: все места внутри своих контуров, мест дальше нормы нет
  const want = PL.scene(fa.rects, PL.propose(fa.rects, result.floors[0]));
  assert.equal(want.cover.bad, 0);
  want.ext.forEach(e => assert.ok(!e.rect.poly || PL.inPoly(e.rect.poly, e.x, e.y), 'место внутри контура: ' + e.rect.name));
  // в серверной — только углекислотный, в коридоре стоит хотя бы один огнетушитель
  assert.ok(want.ext.filter(e => e.rect.name === 'Серверная').every(e => e.t === 'ou'));
  assert.ok(want.ext.some(e => e.rect.corridor), 'огнетушитель в коридоре');
  // рисунок для отчёта: 16 контуров многоугольниками и одно помещение прямоугольником
  const pic = PL.svg(want, 400, 230);
  assert.equal((pic.svg.match(/<polygon /g) || []).length, 16);
  assert.ok(!/NaN|undefined/.test(pic.svg));
  // без картинки плана (например, открыто по ссылке) схема строится обычным способом
  const noPlan = { kind: 'public', floors: [{ rooms, plan: { open: true, ext: [] } }] };
  assert.ok(PL.audit(noPlan, E.calculate(noPlan)).floors[0].rects.every(r => !r.fixed));
});

// ---------- раскраска помещений на схеме ----------

test('раскраска помещений: палитра из 8 цветов, контраст не ниже 4,5:1, без красного и зелёного', () => {
  assert.equal(PL.ROOM_COLORS.length, 8);
  function lum(hex) {
    const n = parseInt(hex.slice(1), 16);
    const rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => {
      const c = v / 255;
      return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  }
  function hue(hex) {
    const n = parseInt(hex.slice(1), 16);
    const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (d === 0) return 0;
    let h = max === r ? ((g - b) / d + (g < b ? 6 : 0)) : (max === g ? (b - r) / d + 2 : (r - g) / d + 4);
    return h * 60;
  }
  const labelLum = lum('#525252'); // цвет текста подписи (--ink-2)
  function rgbOf(hex) { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  PL.ROOM_COLORS.forEach((c, i) => {
    const ratio = (lum(c) + 0.05) / (labelLum + 0.05);
    assert.ok(ratio >= 4.5, c + ': контраст ' + ratio.toFixed(2));
    const h = hue(c);
    assert.ok(!(h < 20 || h > 340), c + ': не красный, тон ' + h.toFixed(0));
    assert.ok(!(h >= 80 && h <= 165), c + ': не зелёный, тон ' + h.toFixed(0));
    for (let j = i + 1; j < PL.ROOM_COLORS.length; j++) {
      const a = rgbOf(c), b = rgbOf(PL.ROOM_COLORS[j]);
      const dist = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      assert.ok(dist >= 20, c + ' и ' + PL.ROOM_COLORS[j] + ' различимы: ' + dist.toFixed(1));
    }
  });
});

test('раскраска помещений: сетка, кольцо вокруг двора и помещения вдоль изогнутого коридора', () => {
  // 1. Сетка помещений 4x4 (с зазором стены 0,12 м между соседями)
  const grid = [];
  const G = 4, side = 4, gap = 0.12;
  for (let r = 0; r < G; r++) {
    for (let c = 0; c < G; c++) {
      grid.push({ key: r + '_' + c, x: c * (side + gap), y: r * (side + gap), w: side, h: side });
    }
  }
  const gridColors = PL.colorRooms(grid);
  assert.equal(gridColors.length, G * G);
  gridColors.forEach(c => assert.ok(PL.ROOM_COLORS.includes(c)));
  for (let r = 0; r < G; r++) {
    for (let c = 0; c < G; c++) {
      const idx = r * G + c;
      if (c + 1 < G) assert.notEqual(gridColors[idx], gridColors[idx + 1], 'сетка по горизонтали ' + r + ',' + c);
      if (r + 1 < G) assert.notEqual(gridColors[idx], gridColors[idx + G], 'сетка по вертикали ' + r + ',' + c);
    }
  }

  // 2. Кольцо из 7 помещений вокруг внутреннего двора (многоугольники-трапеции по кругу)
  const ringN = 7, rIn = 4, rOut = 8;
  const ring = [];
  for (let k = 0; k < ringN; k++) {
    const a0 = (2 * Math.PI * k) / ringN, a1 = (2 * Math.PI * (k + 1)) / ringN;
    ring.push({
      poly: [
        [rIn * Math.cos(a0), rIn * Math.sin(a0)],
        [rOut * Math.cos(a0), rOut * Math.sin(a0)],
        [rOut * Math.cos(a1), rOut * Math.sin(a1)],
        [rIn * Math.cos(a1), rIn * Math.sin(a1)]
      ]
    });
  }
  const ringColors = PL.colorRooms(ring);
  for (let k = 0; k < ringN; k++) {
    const next = (k + 1) % ringN;
    assert.notEqual(ringColors[k], ringColors[next], 'кольцо вокруг двора: ' + k + ' и ' + next);
  }

  // 3. Помещения вдоль изогнутого коридора (дуга из 6 секций, помещения снаружи и внутри дуги)
  const segs = 6, rInnerRoom = 5, rCorrIn = 8, rCorrOut = 10, rOuterRoom = 14;
  const angles = [];
  for (let k = 0; k <= segs; k++) angles.push((Math.PI * 0.75 * k) / segs);
  const corrPoly = [];
  for (let k = 0; k <= segs; k++) corrPoly.push([rCorrIn * Math.cos(angles[k]), rCorrIn * Math.sin(angles[k])]);
  for (let k = segs; k >= 0; k--) corrPoly.push([rCorrOut * Math.cos(angles[k]), rCorrOut * Math.sin(angles[k])]);
  const curved = [{ poly: corrPoly }]; // 0: изогнутый коридор
  for (let k = 0; k < segs; k++) {
    const a0 = angles[k], a1 = angles[k + 1];
    // внешнее помещение вдоль дуги коридора
    curved.push({
      poly: [
        [rCorrOut * Math.cos(a0), rCorrOut * Math.sin(a0)],
        [rOuterRoom * Math.cos(a0), rOuterRoom * Math.sin(a0)],
        [rOuterRoom * Math.cos(a1), rOuterRoom * Math.sin(a1)],
        [rCorrOut * Math.cos(a1), rCorrOut * Math.sin(a1)]
      ]
    });
  }
  for (let k = 0; k < segs; k++) {
    const a0 = angles[k], a1 = angles[k + 1];
    // внутреннее помещение вдоль дуги коридора
    curved.push({
      poly: [
        [rInnerRoom * Math.cos(a0), rInnerRoom * Math.sin(a0)],
        [rCorrIn * Math.cos(a0), rCorrIn * Math.sin(a0)],
        [rCorrIn * Math.cos(a1), rCorrIn * Math.sin(a1)],
        [rInnerRoom * Math.cos(a1), rInnerRoom * Math.sin(a1)]
      ]
    });
  }
  const curvedColors = PL.colorRooms(curved);
  const corrColor = curvedColors[0];
  for (let k = 0; k < segs; k++) {
    const outIdx = 1 + k, inIdx = 1 + segs + k;
    assert.notEqual(curvedColors[outIdx], corrColor, 'внешнее помещение ' + k + ' и изогнутый коридор');
    assert.notEqual(curvedColors[inIdx], corrColor, 'внутреннее помещение ' + k + ' и изогнутый коридор');
    if (k + 1 < segs) {
      assert.notEqual(curvedColors[outIdx], curvedColors[outIdx + 1], 'соседние внешние помещения ' + k);
      assert.notEqual(curvedColors[inIdx], curvedColors[inIdx + 1], 'соседние внутренние помещения ' + k);
    }
  }

  // 4. Одни и те же входные данные всегда дают те же самые цвета, а допуск tol учитывается
  const copyGrid = grid.map(r => ({ key: r.key, x: r.x, y: r.y, w: r.w, h: r.h }));
  const copyRing = ring.map(r => ({ poly: r.poly.map(p => p.slice()) }));
  const copyCurved = curved.map(r => ({ poly: r.poly.map(p => p.slice()) }));
  assert.deepEqual(PL.colorRooms(copyGrid), gridColors);
  assert.deepEqual(PL.colorRooms(copyRing), ringColors);
  assert.deepEqual(PL.colorRooms(copyCurved), curvedColors);

  // 5. На распознанном плане школы используются все 8 цветов и соседи не совпадают по цвету
  const V = require('../js/vision.js');
  const { readPng } = require('./helpers.js');
  const dir = require('node:path').join(__dirname, '..', 'examples');
  const img = readPng(dir + '/plan-school.png');
  const found = V.findRooms(img.rgba, img.w, img.h, { scale: 20 });
  const school = found.rooms.map(r => ({ poly: r.poly.map(p => [p[0] / 20, p[1] / 20]) }));
  const schoolColors = PL.colorRooms(school);
  assert.equal(new Set(schoolColors).size, 8);
  for (let i = 0; i < 7; i++) assert.notEqual(schoolColors[i], schoolColors[i + 1], 'верхний ряд школы ' + i);
  for (let i = 9; i < 15; i++) assert.notEqual(schoolColors[i], schoolColors[i + 1], 'нижний ряд школы ' + i);
  for (let i = 0; i < 16; i++) if (i !== 8) assert.notEqual(schoolColors[i], schoolColors[8], 'коридор и помещение ' + i);
});

// ---------- ссылка на расчёт ----------

test('ссылка: объект упаковывается и восстанавливается с тем же расчётом и теми же нарушениями', async () => {
  const src = P.EXAMPLES.business.build();
  src.building.inspector = 'Иванов И. И.';
  src.building.date = '2026-11-12';
  src.building.authority = 'ДЧС г. Астаны';
  src.building.actNo = '145';
  src.building.actDate = '2026-11-10';
  src.building.bin = '123456789012';
  src.floors[0].plan.pos = { 'b1:0': [0, 0], 'b2:0': [0, 15], 'b3:2': [12.5, 15] };
  const code = await SH.encode(src);
  assert.match(code, /^[zj][A-Za-z0-9_-]+$/);
  assert.ok(code.length < 900, 'ссылка помещается в QR-код: ' + code.length);
  const back = await SH.decode(code);
  assert.equal(back.building.name, 'Бизнес-центр (пример)');
  assert.equal(back.building.inspector, 'Иванов И. И.');
  assert.equal(back.building.authority, 'ДЧС г. Астаны');
  assert.equal(back.building.actNo, '145');
  assert.equal(back.building.actDate, '2026-11-10');
  assert.equal(back.building.bin, '123456789012');
  assert.equal(back.floors[0].rooms[2].count, 4);
  assert.equal(back.floors[0].rooms[1].sensitive, true);
  assert.deepEqual(back.floors[0].plan.pos, { 's0_0:0': [0, 0], 's0_1:0': [0, 15], 's0_2:2': [12.5, 15] });
  // расчёт тот же (помещениям после восстановления нужны назначения из справочника)
  back.floors.forEach(f => { f.rooms = f.rooms.map(r => Object.assign(P.blankRoom(r.purpose), r)); });
  const a = check(src), b = check(back);
  assert.deepEqual(b.result.totals, a.result.totals);
  assert.deepEqual(b.audit.findings.map(f => f.text), a.audit.findings.map(f => f.text));
  assert.equal(SH.codeFromHash('#o=' + code), code);
  assert.equal(SH.codeFromHash('#other'), '');
});

test('ссылка: повреждённые и чужие данные не открываются и не ломают разбор', async () => {
  await assert.rejects(SH.decode(''));
  await assert.rejects(SH.decode('zAAAA'));
  await assert.rejects(SH.decode('j' + Buffer.from('{"a":1}').toString('base64url')));
  await assert.rejects(SH.decode('z' + 'A'.repeat(20000)));
  assert.throws(() => SH.unpack([2, [], []]));
  // лишние и неверные поля отбрасываются; старые ссылки без полей проверочного листа получают пустые строки
  const odd = SH.unpack([1, ['Объект', 5, null, '', 'вчера', 9, 1], [['Этаж', 'x', -1, [['Комната', 'нет такого назначения', '12,5', 5000, 'ZZ', 'AEEQ', 7, 'a', null, 'p5']], 1, [[0, 0, 1, 2], [9, 0, 1, 1]], [[0, 0, 5, -1, 99], [0, 4999, 0, 0, 0]]]]]);
  assert.deepEqual(odd.building, { name: 'Объект', address: '', owner: '', inspector: '', date: '', kind: 'public', autoSuppressionAll: true, authority: '', actNo: '', actDate: '', bin: '' });
  const r = odd.floors[0].rooms[0];
  assert.deepEqual([r.area, r.count, r.category, r.classes, r.forceType, r.length], [12.5, 999, 'PUB', ['A', 'E'], '', '']);
  assert.deepEqual(odd.floors[0].plan.pos, { 's0_0:0': [1, 2] });
  assert.deepEqual(odd.floors[0].plan.ext, [{ k: 's0_0:0', u: 1, v: 0, t: 'x', code: '' }]); // неизвестный вид отметки — «другой огнетушитель»
  assert.equal(odd.floors[0].installedOU, '');
});
