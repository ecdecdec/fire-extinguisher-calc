// Тесты модуля журнала пилота (js/pilot.js): счётчики, расчёт времени и выгрузка CSV без ПДн.
// Запуск: node --test tests/pilot.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const Pilot = require('../js/pilot.js');

test('создание и нормализация записи пилота', () => {
  const t0 = '2026-12-11T10:00:00.000Z';
  const p = Pilot.create(t0);
  assert.deepEqual(p, {
    startedAt: t0,
    firstRoomAt: '',
    planUsed: false,
    roomsFound: 0,
    roomsApplied: 0,
    roomsEditedAfterPlan: 0,
    pdfFirstAt: '',
    pdfLastAt: '',
    manualCount: ''
  });

  // Невалидные значения приводятся к безопасным умолчаниям, ноль в manualCount сохраняется.
  const norm = Pilot.normalize({
    startedAt: 'не-дата',
    planUsed: 1,
    roomsFound: -5,
    roomsApplied: 4.9,
    roomsEditedAfterPlan: 'abc',
    manualCount: 0
  });
  assert.equal(norm.startedAt, '');
  assert.equal(norm.planUsed, true);
  assert.equal(norm.roomsFound, 0);
  assert.equal(norm.roomsApplied, 4);
  assert.equal(norm.roomsEditedAfterPlan, 0);
  assert.equal(norm.manualCount, 0);
});

test('счётчики событий: первое помещение, план, правки после плана и PDF', () => {
  const t0 = '2026-12-11T10:00:00.000Z';
  const t1 = '2026-12-11T10:01:30.000Z';
  const t2 = '2026-12-11T10:03:00.000Z';
  const t3 = '2026-12-11T10:05:30.000Z';
  const t4 = '2026-12-11T10:09:00.000Z';

  let p = Pilot.markStarted(null, t0);
  assert.equal(p.startedAt, t0);

  // Повторный markStarted не перезаписывает начальное время.
  p = Pilot.markStarted(p, t1);
  assert.equal(p.startedAt, t0);

  // Первое помещение фиксируется один раз.
  p = Pilot.markFirstRoom(p, t1);
  p = Pilot.markFirstRoom(p, t2);
  assert.equal(p.firstRoomAt, t1);

  // Применение плана накапливает найденные и применённые помещения.
  p = Pilot.markPlanApplied(p, 16, 15, t2);
  assert.equal(p.planUsed, true);
  assert.equal(p.roomsFound, 16);
  assert.equal(p.roomsApplied, 15);
  p = Pilot.markPlanApplied(p, 8, 7, t3);
  assert.equal(p.roomsFound, 24);
  assert.equal(p.roomsApplied, 22);

  // Правка помещения после плана не дублируется для одного roomId.
  const edited = Object.create(null);
  let r = Pilot.markRoomEdited(p, 'r1', edited);
  assert.equal(r.edited, true);
  p = r.pilot;
  edited.r1 = true;
  assert.equal(p.roomsEditedAfterPlan, 1);

  r = Pilot.markRoomEdited(p, 'r1', edited);
  assert.equal(r.edited, false);
  assert.equal(r.pilot.roomsEditedAfterPlan, 1);

  r = Pilot.markRoomEdited(p, 'r2', edited);
  assert.equal(r.edited, true);
  p = r.pilot;
  assert.equal(p.roomsEditedAfterPlan, 2);

  // PDF: первый и последний моменты времени.
  p = Pilot.markPdfSaved(p, t3);
  assert.equal(p.pdfFirstAt, t3);
  assert.equal(p.pdfLastAt, t3);
  p = Pilot.markPdfSaved(p, t4);
  assert.equal(p.pdfFirstAt, t3);
  assert.equal(p.pdfLastAt, t4);

  // Ручной расчёт: число или пусто.
  p = Pilot.setManualCount(p, '9', t4);
  assert.equal(p.manualCount, 9);
  p = Pilot.setManualCount(p, '', t4);
  assert.equal(p.manualCount, '');
});

test('detectPlanRoomEdit отличает реальную правку площади или назначения от неизменённых полей', () => {
  const obj = {
    floors: [{
      rooms: [
        { id: 'r1', bp: 1, area: 40, purpose: 'office' },
        { id: 'r2', bp: 2, area: 15, purpose: 'corridor' },
        { id: 'r3', area: 30, purpose: 'office' }
      ]
    }]
  };
  const base = Pilot.snapshotPlanRooms(obj);
  let p = Pilot.markPlanApplied(null, 2, 2, '2026-12-11T10:00:00.000Z');

  // Без изменений счётчик не растёт.
  let res = Pilot.detectPlanRoomEdit(p, obj.floors[0].rooms[0], base);
  assert.equal(res.edited, false);

  // Помещение не с плана (без bp) не учитывается.
  res = Pilot.detectPlanRoomEdit(p, obj.floors[0].rooms[2], base);
  assert.equal(res.edited, false);

  // Изменение площади фиксируется один раз.
  obj.floors[0].rooms[0].area = 45;
  res = Pilot.detectPlanRoomEdit(p, obj.floors[0].rooms[0], base);
  assert.equal(res.edited, true);
  p = res.pilot;
  base.r1.counted = true;
  assert.equal(p.roomsEditedAfterPlan, 1);

  // Повторная правка того же помещения (назначение) не увеличивает счётчик.
  obj.floors[0].rooms[0].purpose = 'server';
  res = Pilot.detectPlanRoomEdit(p, obj.floors[0].rooms[0], base);
  assert.equal(res.edited, false);
  assert.equal(p.roomsEditedAfterPlan, 1);

  // Изменение назначения второго помещения с плана увеличивает счётчик.
  obj.floors[0].rooms[1].purpose = 'storeroom';
  res = Pilot.detectPlanRoomEdit(p, obj.floors[0].rooms[1], base);
  assert.equal(res.edited, true);
  p = res.pilot;
  assert.equal(p.roomsEditedAfterPlan, 2);
});

test('minutesBetween считает минуты до десятых и отклоняет некорректные пары', () => {
  assert.equal(Pilot.minutesBetween('2026-12-11T10:00:00.000Z', '2026-12-11T10:05:30.000Z'), 5.5);
  assert.equal(Pilot.minutesBetween('2026-12-11T10:00:00.000Z', '2026-12-11T10:00:00.000Z'), 0);
  assert.equal(Pilot.minutesBetween('2026-12-11T10:10:00.000Z', '2026-12-11T10:05:00.000Z'), '');
  assert.equal(Pilot.minutesBetween('', '2026-12-11T10:05:00.000Z'), '');
});

test('CSV журнала пилота содержит все 14 колонок и не содержит персональных данных объекта', () => {
  const obj1 = {
    id: 'o_school_1',
    building: {
      name: 'Школа № 77 секретное название',
      address: 'г. Астана, ул. Секретная, 42',
      owner: 'ТОО Пример',
      bin: '990101300123',
      inspector: 'Иванов И. И.',
      authority: 'ДЧС г. Астаны',
      actNo: 'АКТ-999',
      kind: 'public'
    },
    floors: [
      {
        id: 'f1',
        name: '1 этаж',
        rooms: [
          { id: 'r1', name: 'Кабинет директора', purpose: 'office', area: 450, count: 1, category: 'PUB', classes: ['A', 'E'] }
        ]
      }
    ],
    pilot: {
      startedAt: '2026-12-11T09:00:00.000Z',
      firstRoomAt: '2026-12-11T09:00:30.000Z',
      planUsed: true,
      roomsFound: 10,
      roomsApplied: 9,
      roomsEditedAfterPlan: 2,
      pdfFirstAt: '2026-12-11T09:04:15.000Z',
      pdfLastAt: '2026-12-11T09:06:00.000Z',
      manualCount: 4
    }
  };
  const obj2 = {
    id: 'o_wh_2',
    building: { name: 'Склад № 5', kind: 'warehouse' },
    floors: [
      {
        id: 'f2',
        name: '1 этаж',
        rooms: [
          { id: 'r2', name: 'Зона А', purpose: 'store_solid', area: 200, count: 2, category: 'CV3', classes: ['A'] }
        ]
      }
    ]
  };

  const csv = Pilot.toCsv([obj1, obj2], { appVersion: '1.3.0' });
  const lines = csv.trim().split('\n');
  assert.equal(lines.length, 3);
  assert.equal(
    lines[0],
    'object_id,building_kind,floors,rooms,total_area_m2,required_portable,manual_count,diff,minutes_to_pdf,plan_used,rooms_found,rooms_applied,rooms_edited_after_plan,app_version'
  );

  // Объект 1: общественное, 450 м² -> 3 ОП-5, ручной 4 -> разница -1, время 4.3 мин.
  assert.equal(lines[1], 'o_school_1,public,1,1,450,3,4,-1,4.3,true,10,9,2,1.3.0');
  // Объект 2: без pilot, склад, 2 помещения по 200 м² -> 400 м², пустые manual/diff/minutes.
  const cols2 = lines[2].split(',');
  assert.equal(cols2.length, 14);
  assert.equal(cols2[0], 'o_wh_2');
  assert.equal(cols2[1], 'warehouse');
  assert.equal(cols2[2], '1');
  assert.equal(cols2[3], '2');
  assert.equal(cols2[4], '400');
  assert.equal(cols2[6], '');
  assert.equal(cols2[7], '');
  assert.equal(cols2[8], '');
  assert.equal(cols2[9], 'false');
  assert.equal(cols2[13], '1.3.0');

  // Персональные данные и названия никогда не попадают в CSV.
  ['Школа', 'секретное', 'Астана', 'Секретная', 'ТОО Пример', '990101300123', 'Иванов', 'ДЧС', 'АКТ-999', 'директора', 'Склад № 5', 'Зона А'].forEach(word => {
    assert.equal(csv.includes(word), false, 'CSV не должен содержать: ' + word);
  });

  // Имя файла и base64.
  assert.equal(Pilot.fileName(new Date(2026, 11, 11)), 'flan-pilot-11.12.2026.csv');
  assert.equal(Buffer.from(Pilot.toBase64(csv), 'base64').toString('utf8'), csv);
});
