// Тесты хранилища (IndexedDB, миграция из localStorage, запись изменённых объектов,
// откат на localStorage) и формата файлов .flan (объект и резервная копия).
// Запуск: node --test tests/store.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const Store = require('../js/store.js');
const Presets = require('../js/presets.js');

function fakeStorage(initial) {
  const map = Object.assign(Object.create(null), initial || {});
  return {
    data: map,
    getItem: function (k) { return Object.prototype.hasOwnProperty.call(map, k) ? map[k] : null; },
    setItem: function (k, v) { map[k] = String(v); },
    removeItem: function (k) { delete map[k]; }
  };
}

function sampleObject(id, name, area, imgKey) {
  const obj = Store.adoptObject({
    id: id,
    building: { name: name, address: 'г. Астана, ул. Тестовая, 1', kind: 'public', bin: '123456789012' },
    floors: [
      {
        name: '1 этаж',
        installedOP: 2,
        installedOU: 1,
        rooms: [
          { id: 'r1', name: 'Кабинет', purpose: 'office', area: area || 120, count: 1, category: 'PUB', classes: ['A', 'E'], length: 12, width: 10 },
          { id: 'r2', name: 'Серверная', purpose: 'server', area: 20, count: 1, category: 'PUB', classes: ['A', 'E'], sensitive: true }
        ],
        plan: {
          open: true,
          view: 'fact',
          color: true,
          pos: { 'r1:0': [1, 2] },
          ext: [{ k: 'r1:0', u: 0.25, v: 0.75, t: 'op', code: 'ОП-5' }]
        },
        blueprint: imgKey ? {
          img: imgKey,
          w: 800,
          h: 600,
          scale: 20,
          rooms: [{ id: 1, poly: [[0, 0], [100, 0], [100, 100], [0, 100]], bbox: [0, 0, 100, 100], lx: 50, ly: 50 }]
        } : null
      }
    ]
  });
  return obj;
}

const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const JPG_TINY = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0a';

test('обновление базы с версии 0 и с версии 1 сохраняет картинки в img', async () => {
  const b0 = Store.memoryBackend({ version: 0 });
  await b0.open();
  assert.equal(b0.getVersion(), 2);
  assert.deepEqual(Object.keys(b0.data).sort(), ['img', 'meta', 'objects']);

  // База версии 1: есть только хранилище img с картинкой плана.
  const b1 = Store.memoryBackend({
    version: 1,
    stores: { img: { img_old: PNG_1X1 } }
  });
  await b1.open();
  assert.equal(b1.getVersion(), 2);
  assert.deepEqual(Object.keys(b1.data).sort(), ['img', 'meta', 'objects']);
  assert.equal(await b1.get('img', 'img_old'), PNG_1X1);
});

test('миграция из localStorage v2 переносит объекты и переименовывает ключ в .migrated', async () => {
  const o1 = sampleObject('o_first', 'Школа № 1', 300);
  const o2 = sampleObject('o_second', 'Больница № 2', 500);
  const raw = JSON.stringify({
    version: 2,
    currentId: 'o_second',
    objects: [o1, o2],
    options: { rounding: 'block', poolSmallRooms: true },
    ui: { steps: true, step: 0.8 }
  });
  const ls = fakeStorage({ 'firecalc.store.v2': raw });
  const backend = Store.memoryBackend();
  const store = Store.createStore({ backend: backend, storage: ls });

  const loaded = await store.load();
  assert.equal(loaded.migrated, true);
  assert.equal(loaded.fallback, false);
  assert.equal(loaded.objects.length, 2);
  assert.deepEqual(loaded.objects.map(o => o.building.name), ['Школа № 1', 'Больница № 2']);
  assert.equal(loaded.currentId, 'o_second');
  assert.equal(loaded.options.rounding, 'block');
  assert.equal(loaded.ui.step, 0.8);

  // Старый ключ переименован в .migrated, исходные данные сохранены.
  assert.equal(ls.getItem('firecalc.store.v2'), null);
  assert.equal(ls.getItem('firecalc.store.v2.migrated'), raw);

  // Повторное сохранение не пишет в localStorage.
  loaded.objects[0].building.name = 'Школа № 1 (обновлено)';
  await store.save({ objects: loaded.objects, currentId: loaded.currentId, options: loaded.options, ui: loaded.ui });
  assert.equal(ls.getItem('firecalc.store.v2'), null);

  // Повторная загрузка читает из IndexedDB с сохранением порядка объектов.
  const store2 = Store.createStore({ backend: backend, storage: ls });
  const reloaded = await store2.load();
  assert.equal(reloaded.migrated, false);
  assert.deepEqual(reloaded.objects.map(o => o.building.name), ['Школа № 1 (обновлено)', 'Больница № 2']);
  assert.equal(reloaded.currentId, 'o_second');
});

test('миграция из старого localStorage v1 (один объект)', async () => {
  const legacyV1 = {
    building: { name: 'Старый склад', kind: 'warehouse' },
    floors: [{ name: '1 этаж', rooms: [{ name: 'Склад', purpose: 'store_solid', area: 400, count: 1 }] }],
    options: { floorMinAll: false }
  };
  const raw = JSON.stringify(legacyV1);
  const ls = fakeStorage({ 'firecalc.state.v1': raw });
  const backend = Store.memoryBackend();
  const store = Store.createStore({ backend: backend, storage: ls });

  const loaded = await store.load();
  assert.equal(loaded.migrated, true);
  assert.equal(loaded.objects.length, 1);
  assert.equal(loaded.objects[0].building.name, 'Старый склад');
  assert.equal(loaded.objects[0].building.kind, 'warehouse');
  assert.equal(loaded.options.floorMinAll, false);
  assert.equal(ls.getItem('firecalc.state.v1'), null);
  assert.equal(ls.getItem('firecalc.state.v1.migrated'), raw);
});

test('запись только изменённых объектов и удаление удалённого объекта', async () => {
  const backend = Store.memoryBackend();
  const ls = fakeStorage();
  const store = Store.createStore({ backend: backend, storage: ls });
  await store.load();

  const o1 = sampleObject('o1', 'Объект 1', 100);
  const o2 = sampleObject('o2', 'Объект 2', 200);
  const o3 = sampleObject('o3', 'Объект 3', 300);
  const state = { objects: [o1, o2, o3], currentId: 'o1', options: {}, ui: { steps: false, step: 0.75 } };

  const r1 = await store.save(state);
  assert.equal(r1.written, 3);
  assert.equal(r1.deleted, 0);
  assert.equal(r1.metaWritten, true);

  // Повторное сохранение без изменений ничего не пишет.
  backend.log.length = 0;
  const r2 = await store.save(state);
  assert.equal(r2.written, 0);
  assert.equal(r2.deleted, 0);
  assert.equal(r2.metaWritten, false);
  assert.equal(backend.log.length, 0);

  // Изменяем только один объект: записывается только он, остальные не трогаются.
  o2.building.name = 'Объект 2 изменён';
  backend.log.length = 0;
  const r3 = await store.save(state);
  assert.equal(r3.written, 1);
  assert.equal(r3.deleted, 0);
  assert.equal(r3.metaWritten, false);
  assert.deepEqual(backend.log, [{ op: 'putMany', stores: ['objects'], entries: [{ store: 'objects', key: 'o2' }] }]);

  // Удаляем один объект: удаляется его запись и обновляется meta, остальные не переписываются.
  state.objects = [o1, o2];
  backend.log.length = 0;
  const r4 = await store.save(state);
  assert.equal(r4.written, 0);
  assert.equal(r4.deleted, 1);
  assert.equal(r4.metaWritten, true);
  assert.deepEqual(backend.log, [{
    op: 'putMany',
    stores: ['objects', 'meta'],
    entries: [{ store: 'objects', key: 'o3', del: true }, { store: 'meta', key: 'state' }]
  }]);

  // Перезагрузка подтверждает удаление.
  const store2 = Store.createStore({ backend: backend, storage: ls });
  const reloaded = await store2.load();
  assert.deepEqual(reloaded.objects.map(o => o.id), ['o1', 'o2']);
  assert.equal(reloaded.objects[1].building.name, 'Объект 2 изменён');
});

test('отложенное сохранение и немедленный сброс flush', async () => {
  const backend = Store.memoryBackend();
  const store = Store.createStore({ backend: backend, storage: fakeStorage(), debounceMs: 500 });
  await store.load();

  const state = { objects: [sampleObject('o1', 'Школа', 150)], currentId: 'o1', options: {}, ui: {} };
  store.scheduleSave(() => state);
  assert.equal(store.hasPending(), true);
  assert.equal(Object.keys(backend.data.objects).length, 0);

  await store.flush(() => state);
  assert.equal(store.hasPending(), false);
  assert.deepEqual(Object.keys(backend.data.objects), ['o1']);
});

test('ошибка записи выставляет сообщение об ошибке и повторяет запись после восстановления', async () => {
  const backend = Store.memoryBackend();
  const errors = [];
  const store = Store.createStore({
    backend: backend,
    storage: fakeStorage(),
    onError: function (msg) { errors.push(msg); }
  });
  await store.load();

  const quotaErr = new Error('QuotaExceededError');
  quotaErr.name = 'QuotaExceededError';
  backend.setFailure('Put', quotaErr);

  const state = { objects: [sampleObject('o1', 'Объект', 100)], currentId: 'o1', options: {}, ui: {} };
  await assert.rejects(() => store.save(state), /QuotaExceededError/);
  assert.equal(errors[errors.length - 1], Store.ERRORS.SAVE_FAILED);

  // После освобождения места следующая запись проходит и снимает ошибку.
  backend.setFailure('Put', null);
  const res = await store.save(state);
  assert.equal(res.written, 1);
  assert.equal(errors[errors.length - 1], '');
});

test('откат на localStorage при отказе или отсутствии IndexedDB', async () => {
  const existing = JSON.stringify({
    version: 2,
    currentId: 'o_ls',
    objects: [sampleObject('o_ls', 'Из localStorage', 80)],
    options: {},
    ui: {}
  });
  const ls = fakeStorage({ 'firecalc.store.v2': existing });

  // Вариант 1: бэкенд бросает ошибку при открытии.
  const brokenBackend = Store.memoryBackend({ failOpen: new Error('SecurityError') });
  const store1 = Store.createStore({ backend: brokenBackend, storage: ls });
  const loaded1 = await store1.load();
  assert.equal(store1.mode(), 'localStorage');
  assert.equal(loaded1.fallback, true);
  assert.equal(loaded1.fallbackNotice, Store.ERRORS.FALLBACK);
  assert.equal(loaded1.objects[0].building.name, 'Из localStorage');

  // Сохранение в режиме отката продолжает писать в localStorage.
  loaded1.objects[0].building.name = 'Обновлено в localStorage';
  await store1.save({ objects: loaded1.objects, currentId: loaded1.currentId, options: {}, ui: {} });
  assert.ok(ls.getItem('firecalc.store.v2').includes('Обновлено в localStorage'));
  assert.equal(ls.getItem('firecalc.store.v2.migrated'), null);

  // Вариант 2: IndexedDB отсутствует (backend: null).
  const store2 = Store.createStore({ backend: null, storage: ls });
  const loaded2 = await store2.load();
  assert.equal(store2.mode(), 'localStorage');
  assert.equal(loaded2.fallback, true);
  assert.equal(loaded2.fallbackNotice, Store.ERRORS.FALLBACK);
  assert.equal(loaded2.objects[0].building.name, 'Обновлено в localStorage');
});

test('повреждённый JSON в localStorage сохраняется в .bad и не ломает запуск', async () => {
  const corrupt = '{"version":2,"objects":[broken';
  const ls1 = fakeStorage({ 'firecalc.store.v2': corrupt });
  const store1 = Store.createStore({ backend: Store.memoryBackend(), storage: ls1 });
  const loaded1 = await store1.load();
  assert.equal(loaded1.objects, null);
  assert.equal(loaded1.fallback, false);
  assert.equal(ls1.getItem('firecalc.store.v2.bad'), corrupt);

  // То же в режиме отката на localStorage.
  const ls2 = fakeStorage({ 'firecalc.store.v2': corrupt });
  const store2 = Store.createStore({ backend: null, storage: ls2 });
  const loaded2 = await store2.load();
  assert.equal(loaded2.objects, null);
  assert.equal(loaded2.fallback, true);
  assert.equal(ls2.getItem('firecalc.store.v2.bad'), corrupt);
});

test('adoptObject отбрасывает неизвестные поля и выдаёт новые id при newId', () => {
  const dirty = {
    id: 'o_orig',
    evilTop: 'hack',
    example: 'business',
    building: { name: 'Цех', kind: 'industrial', extraBuilding: 42 },
    floors: [{
      id: 'f_orig',
      name: '1 этаж',
      extraFloor: true,
      rooms: [{
        id: 'r_orig',
        name: 'Участок',
        purpose: 'workshop',
        area: 250,
        count: 1,
        extraRoom: 'drop-me'
      }],
      plan: {
        open: true,
        pos: { 'r_orig:0': [3, 4] },
        ext: [{ id: 'e_orig', k: 'r_orig:0', u: 0.5, v: 0.5, t: 'op', extraExt: 1 }],
        extraPlan: 'drop'
      }
    }]
  };

  const adopted = Store.adoptObject(dirty, { newId: true });
  assert.notEqual(adopted.id, 'o_orig');
  assert.equal(adopted.example, '');
  assert.equal('evilTop' in adopted, false);
  assert.equal('extraBuilding' in adopted.building, false);
  assert.equal('extraFloor' in adopted.floors[0], false);
  assert.equal('extraRoom' in adopted.floors[0].rooms[0], false);
  assert.equal('extraPlan' in adopted.floors[0].plan, false);
  assert.equal('extraExt' in adopted.floors[0].plan.ext[0], false);

  const newRoomId = adopted.floors[0].rooms[0].id;
  assert.notEqual(newRoomId, 'r_orig');
  assert.deepEqual(adopted.floors[0].plan.pos[newRoomId + ':0'], [3, 4]);
  assert.equal(adopted.floors[0].plan.ext[0].k, newRoomId + ':0');
});

test('формат файла .flan: полный цикл сохранения и открытия с переназначением id и картинок', async () => {
  const backend = Store.memoryBackend();
  const store = Store.createStore({ backend: backend, storage: fakeStorage() });
  await store.load();

  // В хранилище две картинки: одна используется объектом, вторая лишняя.
  await store.putImage('img_used', PNG_1X1);
  await store.putImage('img_unused', JPG_TINY);

  const orig = sampleObject('o_export', 'Школа № 12', 450, 'img_used');
  const payload = await store.exportObjects([orig], {
    format: Store.FORMAT_OBJECT,
    app: '1.0.1-test1234',
    now: new Date('2026-12-03T10:00:00.000Z')
  });

  assert.equal(payload.format, 'flan-object');
  assert.equal(payload.version, 1);
  assert.equal(payload.app, '1.0.1-test1234');
  assert.equal(payload.saved, '2026-12-03T10:00:00.000Z');
  assert.equal(payload.objects.length, 1);
  assert.deepEqual(Object.keys(payload.images), ['img_used']);
  assert.equal(payload.images.img_used, PNG_1X1);

  // Добавляем посторонние поля в JSON, чтобы проверить их удаление при открытии.
  const mutated = JSON.parse(JSON.stringify(payload));
  mutated.objects[0].unknownField = 'should-be-dropped';
  mutated.objects[0].building.badField = 123;

  const imported = await store.importFileText(JSON.stringify(mutated));
  assert.equal(imported.format, 'flan-object');
  assert.equal(imported.objects.length, 1);

  const obj = imported.objects[0];
  assert.notEqual(obj.id, orig.id);
  assert.notEqual(obj.floors[0].id, orig.floors[0].id);
  assert.notEqual(obj.floors[0].rooms[0].id, orig.floors[0].rooms[0].id);
  assert.equal(obj.building.name, 'Школа № 12');
  assert.equal(obj.building.bin, '123456789012');
  assert.equal(obj.floors[0].rooms[0].area, 450);
  assert.equal(obj.floors[0].rooms[1].sensitive, true);
  assert.equal('unknownField' in obj, false);
  assert.equal('badField' in obj.building, false);

  // Ссылки на помещения в схеме перепривязаны к новым id.
  const newR1 = obj.floors[0].rooms[0].id;
  assert.equal(obj.floors[0].plan.ext[0].k, newR1 + ':0');
  assert.deepEqual(obj.floors[0].plan.pos[newR1 + ':0'], [1, 2]);

  // Картинка сохранена под новым ключом и перепривязана в blueprint.img.
  const newImgKey = obj.floors[0].blueprint.img;
  assert.ok(newImgKey && newImgKey !== 'img_used');
  assert.equal(await store.getImage(newImgKey), PNG_1X1);
});

test('формат резервной копии: несколько объектов и имена файлов', async () => {
  const backend = Store.memoryBackend();
  const store = Store.createStore({ backend: backend, storage: fakeStorage() });
  await store.load();
  await store.putImage('img_a', JPG_TINY);

  const o1 = sampleObject('o1', 'Объект А', 100, 'img_a');
  const o2 = Store.adoptObject(Presets.EXAMPLES.business.build());
  const payload = await store.exportObjects([o1, o2], { format: Store.FORMAT_BACKUP, app: '1.0.1-abc' });
  assert.equal(payload.format, 'flan-backup');
  assert.equal(payload.objects.length, 2);
  assert.deepEqual(Object.keys(payload.images), ['img_a']);

  const parsed = await store.importFileText(JSON.stringify(payload));
  assert.equal(parsed.format, 'flan-backup');
  assert.equal(parsed.objects.length, 2);
  assert.notEqual(parsed.objects[0].id, o1.id);
  assert.notEqual(parsed.objects[1].id, o2.id);
  assert.equal(parsed.objects[1].building.name, 'Бизнес-центр (пример)');

  // Проверка имён файлов и форматирования занятого места.
  const dt = new Date(2026, 11, 3);
  assert.equal(Store.objectFileName({ building: { name: 'АЗС № 1/2' } }, dt), 'АЗС № 1_2-03.12.2026.flan');
  assert.equal(Store.objectFileName({ building: { name: '' } }, dt), 'Объект-03.12.2026.flan');
  assert.equal(Store.backupFileName(dt), 'flan-копия-03.12.2026.flan');
  assert.equal(Store.formatBytes(12.4 * 1024 * 1024), '12,4 МБ');
  assert.equal(Store.formatBytes(45 * 1024), '45 КБ');
  assert.equal(Store.formatBytes(0), '0 КБ');
});

test('валидация .flan отклоняет чужой формат, новую версию, лишние объекты, превышение размера и опасные картинки', async () => {
  const backend = Store.memoryBackend();
  const store = Store.createStore({ backend: backend, storage: fakeStorage() });
  await store.load();

  function validBase() {
    return {
      format: 'flan-object',
      version: 1,
      app: '1.0.1-test',
      saved: '2026-12-03T00:00:00.000Z',
      objects: [sampleObject('o1', 'Проверка', 100)],
      images: {}
    };
  }

  // Неверный формат или не JSON.
  assert.throws(() => Store.parseFile('просто текст'), { message: Store.ERRORS.NOT_FLAN });
  assert.throws(() => Store.parseFile('{"hello":1}'), { message: Store.ERRORS.NOT_FLAN });
  const badFormat = validBase();
  badFormat.format = 'other-app';
  assert.throws(() => Store.parseFile(JSON.stringify(badFormat)), { message: Store.ERRORS.NOT_FLAN });

  // Более новая или некорректная версия.
  const newer = validBase();
  newer.version = 2;
  assert.throws(() => Store.parseFile(JSON.stringify(newer)), { message: Store.ERRORS.CORRUPT_OR_NEW });
  const zeroVer = validBase();
  zeroVer.version = 0;
  assert.throws(() => Store.parseFile(JSON.stringify(zeroVer)), { message: Store.ERRORS.CORRUPT_OR_NEW });

  // Пустой список или больше 500 объектов.
  const emptyObjs = validBase();
  emptyObjs.objects = [];
  assert.throws(() => Store.parseFile(JSON.stringify(emptyObjs)), { message: Store.ERRORS.CORRUPT_OR_NEW });
  const tooMany = validBase();
  tooMany.objects = [];
  for (let i = 0; i < 501; i++) tooMany.objects.push({ building: { name: 'Объект ' + i }, floors: [] });
  assert.throws(() => Store.parseFile(JSON.stringify(tooMany)), { message: Store.ERRORS.CORRUPT_OR_NEW });

  // Файл больше 50 МБ (по fileSize и по длине текста).
  assert.throws(() => Store.parseFile(JSON.stringify(validBase()), { fileSize: Store.MAX_FILE_BYTES + 1 }), { message: Store.ERRORS.CORRUPT_OR_NEW });
  assert.throws(() => Store.parseFile('a'.repeat(Store.MAX_FILE_BYTES + 1)), { message: Store.ERRORS.CORRUPT_OR_NEW });

  // Картинка больше 15 МБ.
  const hugeImg = validBase();
  hugeImg.images = { img1: 'data:image/png;base64,' + 'A'.repeat(Store.MAX_IMAGE_BYTES) };
  assert.throws(() => Store.parseFile(JSON.stringify(hugeImg)), { message: Store.ERRORS.CORRUPT_OR_NEW });

  // Не-картинка data URL (HTML, SVG, GIF, HTTP).
  const badDataUrls = [
    'data:text/html;base64,PGgxPmg8L2gxPg==',
    'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
    'data:image/gif;base64,R0lGODlhAQABAAAAACw=',
    'https://example.com/plan.png',
    'javascript:alert(1)',
    '<script>alert(1)</script>',
    'data:image/png;base64,AAAA<script>alert(1)</script>'
  ];
  for (let i = 0; i < badDataUrls.length; i++) {
    const f = validBase();
    f.images = { k1: badDataUrls[i] };
    assert.throws(() => Store.parseFile(JSON.stringify(f)), { message: Store.ERRORS.CORRUPT_OR_NEW }, 'images: ' + badDataUrls[i]);
  }

  // javascript: и <script в поле blueprint.img.
  const badBpImg1 = validBase();
  badBpImg1.objects[0] = sampleObject('o1', 'Тест', 100, 'img1');
  badBpImg1.objects[0].floors[0].blueprint.img = 'javascript:alert(1)';
  assert.throws(() => Store.parseFile(JSON.stringify(badBpImg1)), { message: Store.ERRORS.CORRUPT_OR_NEW });

  const badBpImg2 = validBase();
  badBpImg2.objects[0] = sampleObject('o1', 'Тест', 100, 'img1');
  badBpImg2.objects[0].floors[0].blueprint.img = '<script>alert(1)</script>';
  assert.throws(() => Store.parseFile(JSON.stringify(badBpImg2)), { message: Store.ERRORS.CORRUPT_OR_NEW });

  // Отказ при импорте не записывает ничего в хранилище картинок.
  await assert.rejects(() => store.importFileText(JSON.stringify(newer)), { message: Store.ERRORS.CORRUPT_OR_NEW });
  assert.deepEqual(await store.imageKeys(), []);

  // Неизвестный ключ blueprint.img без картинки в файле очищается, чтобы не пересечься с локальной картинкой.
  const missingImg = validBase();
  missingImg.objects[0] = sampleObject('o1', 'Без картинки', 100, 'local_secret_img');
  const parsedMissing = Store.parseFile(JSON.stringify(missingImg));
  assert.equal(parsedMissing.objects[0].floors[0].blueprint.img, '');

  // Ключ __proto__ в images отклоняется.
  const protoJson = '{"format":"flan-object","version":1,"objects":[{"building":{"name":"X"},"floors":[]}],"images":{"__proto__":"' + PNG_1X1 + '"}}';
  assert.throws(() => Store.parseFile(protoJson), { message: Store.ERRORS.CORRUPT_OR_NEW });
});

test('первая миграция пишет объекты и meta одной транзакцией и не оставляет частичных записей при сбое', async () => {
  const o1 = sampleObject('o1', 'Объект 1', 150);
  const o2 = sampleObject('o2', 'Объект 2', 250);
  const raw = JSON.stringify({
    version: 2,
    currentId: 'o2',
    objects: [o1, o2],
    options: { rounding: 'block' },
    ui: { steps: true, step: 0.8 }
  });
  const ls = fakeStorage({ 'firecalc.store.v2': raw });

  // Сбой на втором объекте: пакетная запись putMany не оставляет полузаписанных данных.
  const backend = Store.memoryBackend({
    failPut: function (storeName, key) {
      return storeName === 'objects' && key === 'o2' ? new Error('QuotaExceededError') : null;
    }
  });
  const store1 = Store.createStore({ backend: backend, storage: ls });
  const loaded1 = await store1.load();
  assert.equal(loaded1.fallback, true);
  assert.equal(loaded1.objects.length, 2);
  assert.equal(ls.getItem('firecalc.store.v2'), raw);
  assert.equal(ls.getItem('firecalc.store.v2.migrated'), null);
  assert.deepEqual(Object.keys(backend.data.objects), []);
  assert.deepEqual(Object.keys(backend.data.meta), []);

  // После устранения ошибки перезагрузка переносит все объекты и meta одной операцией putMany.
  backend.setFailure('Put', null);
  backend.log.length = 0;
  const store2 = Store.createStore({ backend: backend, storage: ls });
  const loaded2 = await store2.load();
  assert.equal(loaded2.migrated, true);
  assert.equal(loaded2.fallback, false);
  assert.deepEqual(loaded2.objects.map(o => o.id), ['o1', 'o2']);
  assert.equal(loaded2.currentId, 'o2');
  assert.equal(loaded2.options.rounding, 'block');
  assert.equal(loaded2.ui.step, 0.8);
  assert.equal(ls.getItem('firecalc.store.v2'), null);
  assert.equal(ls.getItem('firecalc.store.v2.migrated'), raw);

  const batchOps = backend.log.filter(x => x.op === 'putMany');
  const singlePuts = backend.log.filter(x => x.op === 'put');
  assert.equal(batchOps.length, 1);
  assert.equal(singlePuts.length, 0);
  assert.deepEqual(batchOps[0].stores, ['objects', 'meta']);
  assert.equal(batchOps[0].entries.length, 3);
});

test('после обрыва миграции на полпути перезагрузка восстанавливает все объекты из localStorage', async () => {
  const o1 = sampleObject('o1', 'Первый объект', 100);
  const o2 = sampleObject('o2', 'Второй объект', 200);
  const raw = JSON.stringify({
    version: 2,
    currentId: 'o2',
    objects: [o1, o2],
    options: { rounding: 'block' },
    ui: { steps: true, step: 0.85 }
  });
  const ls = fakeStorage({ 'firecalc.store.v2': raw });

  // Имитируем старую частичную миграцию без putMany: o1 успел записаться, o2 упал.
  const baseBackend = Store.memoryBackend({
    failPut: function (storeName, key) {
      return storeName === 'objects' && key === 'o2' ? new Error('QuotaExceededError') : null;
    }
  });
  const partialBackend = {
    open: baseBackend.open,
    get: baseBackend.get,
    put: baseBackend.put,
    delete: baseBackend.delete,
    keys: baseBackend.keys
  };
  const store1 = Store.createStore({ backend: partialBackend, storage: ls });
  const loaded1 = await store1.load();
  assert.equal(loaded1.fallback, true);
  assert.deepEqual(Object.keys(baseBackend.data.objects), ['o1']);
  assert.equal(ls.getItem('firecalc.store.v2'), raw);

  // На следующем запуске база не пуста (есть o1), но ключ localStorage остался: все объекты видны.
  baseBackend.setFailure('Put', null);
  const store2 = Store.createStore({ backend: baseBackend, storage: ls });
  const loaded2 = await store2.load();
  assert.equal(loaded2.migrated, true);
  assert.equal(loaded2.fallback, false);
  assert.deepEqual(loaded2.objects.map(o => o.id), ['o1', 'o2']);
  assert.deepEqual(loaded2.objects.map(o => o.building.name), ['Первый объект', 'Второй объект']);
  assert.equal(loaded2.currentId, 'o2');
  assert.equal(loaded2.options.rounding, 'block');
  assert.equal(loaded2.ui.step, 0.85);
  assert.equal(ls.getItem('firecalc.store.v2'), null);
  assert.equal(ls.getItem('firecalc.store.v2.migrated'), raw);

  // Повторная загрузка из IndexedDB видит оба объекта.
  const store3 = Store.createStore({ backend: baseBackend, storage: ls });
  const loaded3 = await store3.load();
  assert.equal(loaded3.migrated, false);
  assert.deepEqual(loaded3.objects.map(o => o.id), ['o1', 'o2']);
});

test('сеанс в резервном localStorage объединяется с IndexedDB и сохраняет прежние копии .migrated', async () => {
  const keepObj = sampleObject('o_idb', 'Только в IndexedDB', 300);
  const oldEdited = sampleObject('o_shared', 'Старая версия', 150);
  const backend = Store.memoryBackend({
    version: 2,
    stores: {
      img: {},
      objects: {
        o_idb: keepObj,
        o_shared: oldEdited
      },
      meta: {
        state: {
          schema: 2,
          currentId: 'o_idb',
          order: ['o_idb', 'o_shared'],
          options: { rounding: 'proportional', floorMinAll: false },
          ui: { steps: false, step: 0.75 }
        }
      }
    }
  });
  const oldMigratedRaw = '{"version":2,"objects":[{"id":"o_ancient","building":{"name":"Архив"},"floors":[]}]}';
  const ls = fakeStorage({ 'firecalc.store.v2.migrated': oldMigratedRaw });

  // Резервный сеанс: IndexedDB временно не открывается, инспектор правит и добавляет объекты в localStorage.
  backend.setFailure('Open', new Error('SecurityError'));
  const fallbackStore = Store.createStore({ backend: backend, storage: ls });
  const fbLoaded = await fallbackStore.load();
  assert.equal(fbLoaded.fallback, true);
  assert.equal(fallbackStore.mode(), 'localStorage');

  const updatedShared = sampleObject('o_shared', 'Обновлено в localStorage', 180);
  const createdInFallback = sampleObject('o_new', 'Новый из резервного режима', 90);
  await fallbackStore.save({
    objects: [createdInFallback, updatedShared],
    currentId: 'o_new',
    options: { rounding: 'block', floorMinAll: true },
    ui: { steps: true, step: 0.85 }
  });
  const firstFallbackRaw = ls.getItem('firecalc.store.v2');
  assert.ok(firstFallbackRaw);

  // IndexedDB снова открылась: правки и новый объект видны, объект только из IndexedDB на месте.
  backend.setFailure('Open', null);
  const stampDate = new Date(2026, 11, 3, 14, 25);
  const recoveredStore = Store.createStore({ backend: backend, storage: ls, now: stampDate });
  const recLoaded = await recoveredStore.load();
  assert.equal(recLoaded.migrated, true);
  assert.equal(recLoaded.fallback, false);
  assert.equal(recLoaded.objects.length, 3);
  assert.deepEqual(recLoaded.objects.map(o => o.id), ['o_new', 'o_shared', 'o_idb']);
  assert.equal(recLoaded.objects.find(o => o.id === 'o_shared').building.name, 'Обновлено в localStorage');
  assert.equal(recLoaded.objects.find(o => o.id === 'o_new').building.name, 'Новый из резервного режима');
  assert.equal(recLoaded.objects.find(o => o.id === 'o_idb').building.name, 'Только в IndexedDB');
  assert.equal(recLoaded.currentId, 'o_new');
  assert.equal(recLoaded.options.rounding, 'block');
  assert.equal(recLoaded.options.floorMinAll, true);
  assert.equal(recLoaded.ui.steps, true);
  assert.equal(recLoaded.ui.step, 0.85);

  // Исходный .migrated не перезаписан, новая копия сохранена с отметкой времени.
  assert.equal(ls.getItem('firecalc.store.v2'), null);
  assert.equal(ls.getItem('firecalc.store.v2.migrated'), oldMigratedRaw);
  assert.equal(ls.getItem('firecalc.store.v2.migrated.03122026-1425'), firstFallbackRaw);

  // Второй перенос в ту же минуту тоже не перезаписывает предыдущую копию.
  const secondFallbackRaw = JSON.stringify({
    version: 2,
    currentId: 'o_new2',
    objects: [sampleObject('o_new2', 'Ещё один объект', 60)],
    options: { rounding: 'proportional' },
    ui: { steps: false, step: 0.75 }
  });
  ls.setItem('firecalc.store.v2', secondFallbackRaw);
  const recoveredStore2 = Store.createStore({ backend: backend, storage: ls, now: stampDate });
  const recLoaded2 = await recoveredStore2.load();
  assert.equal(recLoaded2.migrated, true);
  assert.equal(recLoaded2.objects.length, 4);
  assert.equal(ls.getItem('firecalc.store.v2'), null);
  assert.equal(ls.getItem('firecalc.store.v2.migrated'), oldMigratedRaw);
  assert.equal(ls.getItem('firecalc.store.v2.migrated.03122026-1425'), firstFallbackRaw);
  assert.equal(ls.getItem('firecalc.store.v2.migrated.03122026-1425.2'), secondFallbackRaw);

  // Повторная загрузка из IndexedDB подтверждает сохранность всех 4 объектов.
  const reloadStore = Store.createStore({ backend: backend, storage: ls });
  const reloaded = await reloadStore.load();
  assert.equal(reloaded.migrated, false);
  assert.deepEqual(reloaded.objects.map(o => o.id), ['o_new2', 'o_new', 'o_shared', 'o_idb']);
});

test('объединение ключа v1 с непустой IndexedDB и пакетная запись putMany в обоих бэкендах', async () => {
  const dbObj = sampleObject('o_db', 'В базе', 200);
  const backend = Store.memoryBackend({
    version: 2,
    stores: {
      img: {},
      objects: { o_db: dbObj },
      meta: { state: { schema: 2, currentId: 'o_db', order: ['o_db'], options: { rounding: 'block' }, ui: { steps: true, step: 0.8 } } }
    }
  });
  const v1Raw = JSON.stringify({
    building: { name: 'Объект v1', kind: 'warehouse' },
    floors: [{ name: '1 этаж', rooms: [{ name: 'Склад', purpose: 'store_solid', area: 300, count: 1 }] }],
    options: { floorMinAll: false }
  });
  const ls = fakeStorage({
    'firecalc.state.v1': v1Raw,
    'firecalc.state.v1.migrated': '{"old":true}'
  });

  const store = Store.createStore({ backend: backend, storage: ls, now: new Date(2026, 11, 3, 9, 5) });
  const loaded = await store.load();
  assert.equal(loaded.migrated, true);
  assert.equal(loaded.objects.length, 2);
  assert.ok(loaded.objects.some(o => o.building.name === 'Объект v1'));
  assert.ok(loaded.objects.some(o => o.building.name === 'В базе'));
  assert.equal(loaded.options.floorMinAll, false);
  assert.equal(loaded.ui.step, 0.8);
  assert.equal(ls.getItem('firecalc.state.v1'), null);
  assert.equal(ls.getItem('firecalc.state.v1.migrated'), '{"old":true}');
  assert.equal(ls.getItem('firecalc.state.v1.migrated.03122026-0905'), v1Raw);

  // Проверка putMany(storeName, entries) в memoryBackend.
  await backend.putMany('objects', [
    { key: 'o_batch_1', value: sampleObject('o_batch_1', 'Пакет 1', 50) },
    { key: 'o_batch_2', value: sampleObject('o_batch_2', 'Пакет 2', 60) }
  ]);
  assert.equal((await backend.get('objects', 'o_batch_1')).building.name, 'Пакет 1');
  assert.equal((await backend.get('objects', 'o_batch_2')).building.name, 'Пакет 2');

  // Проверка idbBackend.putMany: одна транзакция сразу на objects и meta.
  const txCalls = [];
  const fakeStores = { objects: {}, meta: {} };
  const fakeFactory = {
    open: function () {
      const req = {};
      setTimeout(function () {
        req.result = {
          objectStoreNames: ['img', 'objects', 'meta'],
          transaction: function (names, mode) {
            txCalls.push({ names: names, mode: mode });
            const tx = {
              objectStore: function (storeName) {
                return {
                  put: function (val, key) {
                    fakeStores[storeName][key] = val;
                    return {};
                  }
                };
              }
            };
            setTimeout(function () { if (tx.oncomplete) tx.oncomplete(); }, 0);
            return tx;
          },
          close: function () {}
        };
        if (req.onsuccess) req.onsuccess();
      }, 0);
      return req;
    }
  };
  const idb = Store.idbBackend('firecalc.test', fakeFactory);
  await idb.putMany([
    { store: 'objects', key: 'o1', value: { id: 'o1' } },
    { store: 'objects', key: 'o2', value: { id: 'o2' } },
    { store: 'meta', key: 'state', value: { schema: 2 } }
  ]);
  assert.equal(txCalls.length, 1);
  assert.deepEqual(txCalls[0], { names: ['objects', 'meta'], mode: 'readwrite' });
  assert.deepEqual(Object.keys(fakeStores.objects), ['o1', 'o2']);
  assert.deepEqual(fakeStores.meta.state, { schema: 2 });
  idb.close();
});

test('откат записанных картинок при ошибке записи во время импорта .flan', async () => {
  let putCount = 0;
  const backend = Store.memoryBackend({
    failPut: function (storeName) {
      if (storeName === 'img') {
        putCount += 1;
        if (putCount === 2) return new Error('QuotaExceededError');
      }
      return null;
    }
  });
  const store = Store.createStore({ backend: backend, storage: fakeStorage() });
  await store.load();

  const o1 = sampleObject('o1', 'Объект 1', 100, 'k1');
  const o2 = sampleObject('o2', 'Объект 2', 120, 'k2');
  const payload = Store.buildFilePayload([o1, o2], { k1: PNG_1X1, k2: JPG_TINY }, { format: Store.FORMAT_BACKUP });

  await assert.rejects(() => store.importFileText(JSON.stringify(payload)), /QuotaExceededError/);
  // Дожидаемся асинхронного отката первой картинки.
  await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(await store.imageKeys(), []);
});

test('неизвестные поля собственных данных переживают IndexedDB и миграцию из localStorage, но отбрасываются для файла', async () => {
  function rawWithExtras(id) {
    return {
      id: id,
      customObj: { tag: 'v3', flags: [1, 2] },
      building: {
        name: 'Школа будущего',
        kind: 'invalid_kind',
        date: 'not-a-date',
        customBuilding: 'район Есиль'
      },
      floors: [{
        id: 'f_ext',
        name: '1 этаж',
        customFloor: 3.5,
        rooms: [{
          id: 'r_ext',
          name: 'Кабинет',
          purpose: 'office',
          area: '120,5',
          count: 1,
          classes: ['A', 'Z', 'A'],
          electronics: true,
          purposeSet: false,
          autoArea: 0,
          customRoom: 'высокий потолок'
        }],
        plan: {
          open: true,
          pos: { 'r_ext:0': [2, 3] },
          ext: [{ id: 'e_ext', k: 'r_ext:0', u: 0.4, v: 0.6, t: 'op', code: 'ОП-5', customExt: 'ser-77' }],
          customPlan: { grid: true }
        },
        blueprint: {
          img: 'img_ext',
          w: 800,
          h: 600,
          scale: 20,
          customBp: 'scan-2',
          rooms: [{ id: 1, poly: [[0, 0], [50, 0], [50, 50], [0, 50]], bbox: [0, 0, 50, 50], lx: 25, ly: 25, customBpRoom: 'ok' }]
        }
      }]
    };
  }

  function assertExtrasKept(obj) {
    assert.deepEqual(obj.customObj, { tag: 'v3', flags: [1, 2] });
    assert.equal(obj.building.customBuilding, 'район Есиль');
    assert.equal(obj.floors[0].customFloor, 3.5);
    assert.deepEqual(obj.floors[0].plan.customPlan, { grid: true });
    assert.equal(obj.floors[0].plan.ext[0].customExt, 'ser-77');
    assert.equal(obj.floors[0].blueprint.customBp, 'scan-2');
    assert.equal(obj.floors[0].blueprint.rooms[0].customBpRoom, 'ok');
    assert.equal(obj.floors[0].rooms[0].customRoom, 'высокий потолок');
    // Известные поля при этом нормализуются, а устаревшие и пустые известные поля не возвращаются.
    assert.equal(obj.building.kind, 'public');
    assert.match(obj.building.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(obj.floors[0].rooms[0].area, 120.5);
    assert.deepEqual(obj.floors[0].rooms[0].classes, ['A']);
    assert.equal(obj.floors[0].rooms[0].sensitive, true);
    assert.equal('electronics' in obj.floors[0].rooms[0], false);
    assert.equal('purposeSet' in obj.floors[0].rooms[0], false);
    assert.equal('autoArea' in obj.floors[0].rooms[0], false);
  }

  // 1. Загрузка из IndexedDB сохраняет неизвестные поля на всех уровнях.
  const idbBackend = Store.memoryBackend({
    version: 2,
    stores: {
      img: { img_ext: PNG_1X1 },
      objects: { o_idb_ext: rawWithExtras('o_idb_ext') },
      meta: { state: { schema: 2, currentId: 'o_idb_ext', order: ['o_idb_ext'], options: {}, ui: {} } }
    }
  });
  const idbStore = Store.createStore({ backend: idbBackend, storage: fakeStorage() });
  const idbLoaded = await idbStore.load();
  assertExtrasKept(idbLoaded.objects[0]);

  // 2. Миграция из localStorage v2 сохраняет неизвестные поля (и после повторной загрузки из IndexedDB).
  const lsV2 = fakeStorage({
    'firecalc.store.v2': JSON.stringify({
      version: 2,
      currentId: 'o_ls_ext',
      objects: [rawWithExtras('o_ls_ext')],
      options: {},
      ui: {}
    })
  });
  const migBackend = Store.memoryBackend();
  const migStore = Store.createStore({ backend: migBackend, storage: lsV2 });
  const migLoaded = await migStore.load();
  assert.equal(migLoaded.migrated, true);
  assertExtrasKept(migLoaded.objects[0]);

  const migReload = await Store.createStore({ backend: migBackend, storage: lsV2 }).load();
  assert.equal(migReload.migrated, false);
  assertExtrasKept(migReload.objects[0]);

  // 3. Миграция из localStorage v1 тоже сохраняет неизвестные поля, не копируя options в объект.
  const v1Data = rawWithExtras('o_v1_ext');
  v1Data.options = { floorMinAll: false };
  const lsV1 = fakeStorage({ 'firecalc.state.v1': JSON.stringify(v1Data) });
  const v1Store = Store.createStore({ backend: Store.memoryBackend(), storage: lsV1 });
  const v1Loaded = await v1Store.load();
  assertExtrasKept(v1Loaded.objects[0]);
  assert.equal('options' in v1Loaded.objects[0], false);
  assert.equal(v1Loaded.options.floorMinAll, false);

  // 4. При открытии из файла .flan (и при adoptObject с newId) все неизвестные поля отбрасываются.
  const payload = await idbStore.exportObjects([idbLoaded.objects[0]], { format: Store.FORMAT_OBJECT });
  const fromFile = await idbStore.importFileText(JSON.stringify(payload));
  const imported = fromFile.objects[0];
  assert.equal('customObj' in imported, false);
  assert.equal('customBuilding' in imported.building, false);
  assert.equal('customFloor' in imported.floors[0], false);
  assert.equal('customPlan' in imported.floors[0].plan, false);
  assert.equal('customExt' in imported.floors[0].plan.ext[0], false);
  assert.equal('customBp' in imported.floors[0].blueprint, false);
  assert.equal('customBpRoom' in imported.floors[0].blueprint.rooms[0], false);
  assert.equal('customRoom' in imported.floors[0].rooms[0], false);
});

test('опасные ключи __proto__, constructor и prototype никогда не копируются при чтении своих данных', async () => {
  const maliciousJson = JSON.stringify({
    version: 2,
    currentId: 'o_safe',
    objects: [JSON.parse(
      '{' +
        '"id":"o_safe",' +
        '"__proto__":{"pollutedObj":1},' +
        '"constructor":{"pollutedCtor":1},' +
        '"prototype":{"pollutedProto":1},' +
        '"nestedExtra":{"__proto__":{"pollutedNested":1},"constructor":1,"prototype":1,"ok":"yes"},' +
        '"building":{"name":"Объект","__proto__":{"p":1},"constructor":1,"prototype":1,"bExtra":7},' +
        '"floors":[{' +
          '"id":"f1","name":"1 этаж","__proto__":{"p":1},"constructor":1,"prototype":1,"fExtra":8,' +
          '"rooms":[{"id":"r1","name":"Кабинет","purpose":"office","area":50,"count":1,"__proto__":{"p":1},"constructor":1,"prototype":1,"rExtra":9}],' +
          '"plan":{"open":false,"__proto__":{"p":1},"constructor":1,"prototype":1,"pExtra":10}' +
        '}]' +
      '}'
    )],
    options: {},
    ui: {}
  });

  assert.ok(maliciousJson.includes('"__proto__"'));
  const ls = fakeStorage({ 'firecalc.store.v2': maliciousJson });
  const backend = Store.memoryBackend();
  const store = Store.createStore({ backend: backend, storage: ls });
  const loaded = await store.load();

  function assertSafeObject(obj) {
    function assertNoUnsafeOwnKeys(target, label) {
      assert.equal(Object.prototype.hasOwnProperty.call(target, '__proto__'), false, label + ' __proto__');
      assert.equal(Object.prototype.hasOwnProperty.call(target, 'constructor'), false, label + ' constructor');
      assert.equal(Object.prototype.hasOwnProperty.call(target, 'prototype'), false, label + ' prototype');
    }

    assertNoUnsafeOwnKeys(obj, 'object');
    assertNoUnsafeOwnKeys(obj.nestedExtra, 'nestedExtra');
    assertNoUnsafeOwnKeys(obj.building, 'building');
    assertNoUnsafeOwnKeys(obj.floors[0], 'floor');
    assertNoUnsafeOwnKeys(obj.floors[0].rooms[0], 'room');
    assertNoUnsafeOwnKeys(obj.floors[0].plan, 'plan');

    assert.equal(({}).pollutedObj, undefined);
    assert.equal(({}).pollutedNested, undefined);
    assert.equal(obj.nestedExtra.ok, 'yes');
    assert.equal(obj.building.bExtra, 7);
    assert.equal(obj.floors[0].fExtra, 8);
    assert.equal(obj.floors[0].rooms[0].rExtra, 9);
    assert.equal(obj.floors[0].plan.pExtra, 10);
  }

  assertSafeObject(loaded.objects[0]);

  // То же при прямом чтении из IndexedDB.
  const rawFromJson = JSON.parse(maliciousJson).objects[0];
  assert.equal(Object.prototype.hasOwnProperty.call(rawFromJson, '__proto__'), true);
  const idbOnly = Store.memoryBackend({
    version: 2,
    stores: {
      img: {},
      objects: { o_safe: rawFromJson },
      meta: { state: { schema: 2, currentId: 'o_safe', order: ['o_safe'], options: {}, ui: {} } }
    }
  });
  const idbLoaded = await Store.createStore({ backend: idbOnly, storage: fakeStorage() }).load();
  assertSafeObject(idbLoaded.objects[0]);
});

test('сохранение одной транзакцией: при сбое удаление и meta не применяются', async () => {
  const backend = Store.memoryBackend();
  const store = Store.createStore({ backend: backend, storage: fakeStorage() });
  await store.load();
  const o1 = sampleObject('o1', 'А', 1), o2 = sampleObject('o2', 'Б', 2);
  const state = { objects: [o1, o2], currentId: 'o1', options: {}, ui: {} };
  await store.save(state);
  state.objects = [o1];
  backend.setFailure('PutMany', new Error('сбой'));
  await assert.rejects(store.save(state));
  assert.ok(backend.data.objects.o2);
  backend.setFailure('PutMany', null);
  await store.save(state);
  assert.ok(!backend.data.objects.o2);
});

test('flush стартует сразу, не дожидаясь прошлого сохранения, и старый снимок не затирает новый', async () => {
  const backend = Store.memoryBackend();
  const store = Store.createStore({ backend: backend, storage: fakeStorage() });
  await store.load();
  const o1 = sampleObject('o1', 'А', 1);
  const state = { objects: [o1], currentId: 'o1', options: {}, ui: {} };
  const p1 = store.save(state);
  o1.building.name = 'второй';
  const p2 = store.save(state);
  o1.building.name = 'третий';
  const p3 = store.flush(function () { return state; });
  await Promise.all([p1, p2, p3]);
  assert.equal(backend.data.objects.o1.building.name, 'третий');
});

test('storedImageKeys: картинки объектов из базы (другая вкладка) считаются используемыми', async () => {
  const backend = Store.memoryBackend();
  const store = Store.createStore({ backend: backend, storage: fakeStorage() });
  await store.load();
  await store.save({ objects: [sampleObject('o1', 'А', 1, 'img1')], currentId: 'o1', options: {}, ui: {} });
  // другая вкладка записала объект с другой картинкой
  backend.data.objects.o9 = JSON.parse(JSON.stringify(sampleObject('o9', 'Б', 2, 'img9')));
  const keys = await store.storedImageKeys();
  assert.ok(keys.indexOf('img1') >= 0 && keys.indexOf('img9') >= 0);
});

test('storedImageKeys: после восстановления из .bad и в запасном режиме очистка отказывает', async () => {
  const bad = Store.createStore({ backend: Store.memoryBackend(), storage: fakeStorage({ 'firecalc.store.v2.bad': '{' }) });
  await bad.load();
  await assert.rejects(bad.storedImageKeys());
  const fb = Store.createStore({ backend: Store.memoryBackend({ failOpen: new Error('x') }), storage: fakeStorage() });
  await fb.load();
  await assert.rejects(fb.storedImageKeys());
});

test('заблокированная база: сообщение, ожидание и запрет записи в пустой сеанс', async () => {
  let errors = [];
  let blockedReq = null;
  const factory = { open: function () { blockedReq = {}; setTimeout(function () { blockedReq.onblocked(); }, 0); return blockedReq; } };
  const idb = Store.idbBackend('x', factory, { blockedMs: 30, onBlocked: function () { errors.push('blocked'); } });
  const store = Store.createStore({ backend: idb, storage: fakeStorage(), onError: function (m) { errors.push(m); } });
  const r = await store.load();
  assert.equal(r.blocked, true);
  assert.equal(r.fallbackNotice, Store.ERRORS.BLOCKED);
  assert.equal(store.mode(), 'blocked');
  await assert.rejects(store.save({ objects: [sampleObject('o1', 'А', 1)], currentId: 'o1', options: {}, ui: {} }));
  assert.ok(errors.indexOf(Store.ERRORS.BLOCKED) >= 0);
});

test('заблокированная база: открытие, успевшее до таймера, работает как обычное', async () => {
  const fakeDb = { close: function () {}, objectStoreNames: [], transaction: function () { throw new Error('нет'); } };
  const req = { result: fakeDb };
  const factory = { open: function () { setTimeout(function () { req.onblocked(); setTimeout(function () { req.onsuccess(); }, 5); }, 0); return req; } };
  const idb = Store.idbBackend('x', factory, { blockedMs: 500 });
  const db = await idb.open();
  assert.equal(db, fakeDb);
  assert.equal(typeof fakeDb.onversionchange, 'function');
});

test('проверка файла: опасные ключи, нечисловые значения и лимиты', () => {
  const room = { id: '__proto__', name: 'А', area: 10 };
  const o = Store.adoptObject({
    id: 'bad id!', floors: [{
      id: 'a b', rooms: [room, { id: 'r2', name: 'Б' }],
      plan: { pos: { '__proto__:0': [1, 2], 'r2:0': [Infinity, NaN] }, ext: [{ k: 'r2:0', id: 'x y' }] },
      blueprint: { scale: Infinity, rooms: [] }
    }]
  }, { keepIds: true });
  assert.ok(/^o/.test(o.id));
  assert.ok(/^f/.test(o.floors[0].id));
  assert.equal(o.floors[0].rooms[0].id, '__proto__'); // допустимый id, карты без прототипа безопасны
  assert.equal(Object.getPrototypeOf(o.floors[0].rooms[0]), Object.prototype);
  assert.equal(o.floors[0].blueprint, null);
  assert.deepEqual(o.floors[0].plan.pos['r2:0'], [0, 0]);
  assert.ok(/^e/.test(o.floors[0].plan.ext[0].id));
  assert.equal(({}).polluted, undefined);

  const bp = Store.adoptBlueprint({ scale: 1, w: Infinity, rooms: [
    { id: 1, poly: [[0, 0], [Infinity, 1], [1, 1]], bbox: [0, 0, NaN, 1] },
    { id: 2, poly: new Array(5001).fill([0, 0]), bbox: [0, 0, 1, 1] }
  ] });
  assert.equal(bp.w, 0);
  assert.equal(bp.rooms.length, 1);
  assert.deepEqual(bp.rooms[0].poly[1], [0, 1]);
  assert.deepEqual(bp.rooms[0].bbox, [0, 0, 0, 1]);

  const many = [];
  for (let i = 0; i < 2100; i++) many.push({ k: 'r2:' + i });
  const o2 = Store.adoptObject({ floors: [{ rooms: [{ id: 'r2' }], plan: { ext: many } }] });
  assert.equal(o2.floors[0].plan.ext.length, 2000);
});

function loadPlatform(desktop) {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const path = require('node:path');
  const win = { addEventListener: function () {}, firecalcDesktop: desktop, location: { protocol: 'file:' }, FIRECALC_CONFIG: {} };
  const ctx = vm.createContext({ window: win, navigator: { userAgent: '' }, document: {}, console: console });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js', 'platform.js'), 'utf8'), ctx);
  return win.FirePlatform;
}

test('Windows: ошибка моста отклоняет сохранение, «Открыть» только для PDF', async () => {
  const opened = [];
  const bridge = { openFile: function (p) { opened.push(p); }, saveFile: null };
  bridge.saveFile = function () { return Promise.resolve({ saved: false, error: 'диск защищён' }); };
  let pf = loadPlatform(bridge);
  await assert.rejects(pf.saveFile('a.pdf', 'AA=='), /диск защищён/);

  bridge.saveFile = function () { return Promise.resolve({ saved: false }); };
  pf = loadPlatform(bridge);
  assert.equal((await pf.saveFile('a.pdf', 'AA==')).cancelled, true);

  bridge.saveFile = function (name) { return Promise.resolve({ saved: true, path: 'C:/x/' + name }); };
  pf = loadPlatform(bridge);
  const pdf = await pf.saveFile('a.pdf', 'AA==');
  assert.equal(typeof pdf.open, 'function');
  const flan = await pf.saveFile('a.flan', 'AA==');
  assert.equal(flan.open, null);
});

test('данные пилота (pilot) сохраняются при записи, чтении, экспорте и импорте файла и резервной копии', async () => {
  const backend = Store.memoryBackend();
  const store = Store.createStore({ backend: backend, storage: fakeStorage() });
  await store.load();

  const pilotData = {
    startedAt: '2026-12-11T08:00:00.000Z',
    firstRoomAt: '2026-12-11T08:01:00.000Z',
    planUsed: true,
    roomsFound: 14,
    roomsApplied: 12,
    roomsEditedAfterPlan: 3,
    pdfFirstAt: '2026-12-11T08:05:00.000Z',
    pdfLastAt: '2026-12-11T08:06:30.000Z',
    manualCount: 5
  };
  const obj = sampleObject('o_pilot', 'Объект пилота', 300);
  obj.pilot = Object.assign({}, pilotData);

  // 1. Сохранение и повторная загрузка из IndexedDB.
  await store.save({ objects: [obj], currentId: obj.id, options: { pilotMode: true }, ui: {} });
  const reloaded = await Store.createStore({ backend: backend, storage: fakeStorage() }).load();
  assert.deepEqual(reloaded.objects[0].pilot, pilotData);
  assert.equal(reloaded.options.pilotMode, true);

  // 2. Экспорт и импорт файла объекта (.flan): pilot сохраняется, посторонние ключи внутри pilot отбрасываются.
  const objPayload = await store.exportObjects([reloaded.objects[0]], { format: Store.FORMAT_OBJECT });
  objPayload.objects[0].pilot.evilExtra = 'drop';
  const importedObj = await store.importFileText(JSON.stringify(objPayload));
  assert.deepEqual(importedObj.objects[0].pilot, pilotData);
  assert.equal('evilExtra' in importedObj.objects[0].pilot, false);

  // 3. Экспорт и импорт резервной копии (включая manualCount = 0).
  const objZero = sampleObject('o_pilot_zero', 'Объект 2', 100);
  objZero.pilot = Object.assign({}, pilotData, { planUsed: false, roomsFound: 0, roomsApplied: 0, roomsEditedAfterPlan: 0, manualCount: 0 });
  const bakPayload = await store.exportObjects([obj, objZero], { format: Store.FORMAT_BACKUP });
  const importedBak = await store.importFileText(JSON.stringify(bakPayload));
  assert.deepEqual(importedBak.objects[0].pilot, pilotData);
  assert.equal(importedBak.objects[1].pilot.manualCount, 0);
  assert.equal(importedBak.objects[1].pilot.planUsed, false);
});
