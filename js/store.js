/*
 * Хранилище объектов в IndexedDB, перенос из localStorage, файл объекта (.flan)
 * и резервная копия.
 *
 * Один модуль (UMD) работает в браузере (window.FireStore) и в тестах Node.
 * Вся логика (миграция, запись только изменённых объектов, проверка файлов)
 * работает поверх тонкого интерфейса хранилища (get, put, putMany, delete, keys),
 * у которого две реализации: IndexedDB для браузера и память для тестов.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./norms.js'), require('./presets.js'), require('./signs.js'));
  } else {
    root.FireStore = factory(root.FireNorms, root.FirePresets, root.FireSigns);
  }
}(typeof self !== 'undefined' ? self : this, function (N, P, S) {
  'use strict';

  const DB_VERSION = 2;
  const SCHEMA_VERSION = 2;
  const FILE_VERSION = 1;
  const META_KEY = 'state';
  const FORMAT_OBJECT = 'flan-object';
  const FORMAT_BACKUP = 'flan-backup';
  const MAX_FILE_BYTES = 50 * 1024 * 1024;
  const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
  const MAX_OBJECTS = 500;
  const DEFAULT_DEBOUNCE_MS = 250;

  const ERRORS = {
    NOT_FLAN: 'Файл не открыт: это не файл объекта flan.',
    CORRUPT_OR_NEW: 'Файл не открыт: он повреждён или сохранён более новой версией приложения.',
    FALLBACK: 'Хранилище браузера недоступно, данные сохраняются в ограниченной памяти. Сохраните резервную копию.',
    BLOCKED: 'Закройте другие вкладки или окна приложения и откройте его снова.',
    SAVE_FAILED: 'Изменения не сохраняются: память приложения заполнена или недоступна. Удалите ненужные объекты.'
  };

  let seq = 0;
  function uid(prefix) { seq += 1; return prefix + Date.now().toString(36) + seq; }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function today() { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function toNum(v) { const n = parseFloat(String(v === null || v === undefined ? '' : v).replace(',', '.')); return isFinite(n) && n > 0 ? n : 0; }
  function str(v, max) { return typeof v === 'string' ? v.slice(0, max || 300) : ''; }
  function isPlainObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function unit(x) { const n = Number(x); return isFinite(n) ? Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000 : 0.5; }
  function numField(v) {
    if (v === '' || v === null || v === undefined) return '';
    const n = parseFloat(String(v).replace(',', '.'));
    if (!isFinite(n) || n < 0) return '';
    return n;
  }

  function safeName(name) { return String(name || 'file').replace(/[\\/:*?"<>|]+/g, '_'); }

  function formatDateDDMMYYYY(now) {
    const d = now instanceof Date && !isNaN(now.getTime()) ? now : new Date();
    return pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear();
  }

  function objectFileName(object, now, safeNameFn) {
    const raw = object && object.building && typeof object.building.name === 'string' ? object.building.name.trim() : '';
    const base = raw ? raw.slice(0, 80) : 'Объект';
    const fn = typeof safeNameFn === 'function' ? safeNameFn : safeName;
    const cleaned = fn(base + '-' + formatDateDDMMYYYY(now) + '.flan');
    return cleaned || ('Объект-' + formatDateDDMMYYYY(now) + '.flan');
  }

  function backupFileName(now) {
    return 'flan-копия-' + formatDateDDMMYYYY(now) + '.flan';
  }

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!isFinite(n) || n < 0) return '';
    const mb = n / (1024 * 1024);
    if (mb >= 0.1) {
      const rounded = Math.round(mb * 10) / 10;
      return String(rounded).replace('.', ',') + ' МБ';
    }
    const kb = n === 0 ? 0 : Math.max(1, Math.round(n / 1024));
    return kb + ' КБ';
  }

  // ---------- нормализация объектов ----------
  // Для собственных данных приложения неизвестные поля сохраняются на каждом уровне,
  // а для импорта из файлов и ссылок (opts.newId) действует строгий список полей.

  const KNOWN_OBJECT_KEYS = { id: 1, example: 1, building: 1, floors: 1, pilot: 1 };
  const KNOWN_PILOT_KEYS = {
    startedAt: 1, firstRoomAt: 1, planUsed: 1, roomsFound: 1, roomsApplied: 1,
    roomsEditedAfterPlan: 1, pdfFirstAt: 1, pdfLastAt: 1, manualCount: 1
  };
  const KNOWN_BUILDING_KEYS = {
    name: 1, address: 1, owner: 1, inspector: 1, date: 1, kind: 1,
    autoSuppressionAll: 1, authority: 1, actNo: 1, actDate: 1, bin: 1
  };
  const KNOWN_FLOOR_KEYS = {
    id: 1, name: 1, installedOP: 1, installedOU: 1, rooms: 1, plan: 1, blueprint: 1
  };
  const KNOWN_PLAN_KEYS = { open: 1, view: 1, color: 1, pos: 1, ext: 1 };
  const KNOWN_EXT_KEYS = { id: 1, k: 1, u: 1, v: 1, t: 1, code: 1 };
  const KNOWN_BLUEPRINT_KEYS = { img: 1, w: 1, h: 1, scale: 1, rooms: 1 };
  const KNOWN_BP_ROOM_KEYS = { id: 1, poly: 1, bbox: 1, lx: 1, ly: 1 };
  const KNOWN_ROOM_KEYS = {
    id: 1, name: 1, purpose: 1, t5: 1, t5Alt: 1, category: 1, classes: 1,
    sensitive: 1, electronics: 1, autoSuppression: 1, area: 1, count: 1, units: 1,
    length: 1, width: 1, forceType: 1, more: 1, purposeSet: 1, bp: 1, autoArea: 1,
    stepsL: 1, stepsW: 1
  };

  function isUnsafeKey(k) {
    return k === '__proto__' || k === 'constructor' || k === 'prototype';
  }

  function safeCloneValue(val) {
    if (val === null || val === undefined) return val;
    const t = typeof val;
    if (t === 'boolean' || t === 'string') return val;
    if (t === 'number') return isFinite(val) ? val : null;
    if (t !== 'object') return undefined;
    if (Array.isArray(val)) {
      const arr = [];
      for (let i = 0; i < val.length; i++) {
        const item = safeCloneValue(val[i]);
        arr.push(item === undefined ? null : item);
      }
      return arr;
    }
    const out = {};
    const keys = Object.keys(val);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (isUnsafeKey(k)) continue;
      const v = safeCloneValue(val[k]);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }

  function copyUnknownFields(dst, src, knownMap) {
    if (!isPlainObject(src)) return dst;
    const keys = Object.keys(src);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (isUnsafeKey(k)) continue;
      if (knownMap && Object.prototype.hasOwnProperty.call(knownMap, k)) continue;
      if (Object.prototype.hasOwnProperty.call(dst, k)) continue;
      const v = safeCloneValue(src[k]);
      if (v !== undefined) dst[k] = v;
    }
    return dst;
  }

  function newRoom(purpose) { return Object.assign(P.blankRoom(purpose), { id: uid('r'), more: false }); }

  function newFloor(number, purpose) {
    return { id: uid('f'), name: number + ' этаж', installedOP: '', installedOU: '', rooms: [newRoom(purpose)], plan: adoptPlan(null, Object.create(null)) };
  }

  const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
  function validId(v) { return typeof v === 'string' && ID_RE.test(v); }
  function fin(v) { const n = Number(v); return isFinite(n) ? n : 0; }

  function adoptPlan(plan, idMap, opts) {
    const keepIds = !!(opts && opts.keepIds);
    const keepUnknown = !!(opts && opts.keepUnknown);
    const out = {
      open: !!(plan && plan.open),
      view: plan && plan.view === 'want' ? 'want' : 'fact',
      color: !plan || plan.color !== false,
      pos: null,
      ext: []
    };
    if (!isPlainObject(plan)) return out;
    function rekey(k) {
      const m = /^(.*):(\d+)$/.exec(String(k));
      return m && Object.prototype.hasOwnProperty.call(idMap, m[1]) ? idMap[m[1]] + ':' + m[2] : null;
    }
    if (isPlainObject(plan.pos)) {
      const pos = {};
      Object.keys(plan.pos).slice(0, 5000).forEach(function (k) {
        const key = rekey(k), p = plan.pos[k];
        if (key && Array.isArray(p)) pos[key] = [fin(p[0]), fin(p[1])];
      });
      if (Object.keys(pos).length) out.pos = pos;
    }
    const seenExt = Object.create(null);
    (Array.isArray(plan.ext) ? plan.ext : []).slice(0, 2000).forEach(function (e) {
      const key = isPlainObject(e) ? rekey(e.k) : null;
      if (!key) return;
      let eid = keepIds && validId(e.id) && !seenExt[e.id] ? e.id : uid('e');
      seenExt[eid] = true;
      const extItem = {
        id: eid, k: key, u: unit(e.u), v: unit(e.v),
        t: S.typeOf(e.t), code: typeof e.code === 'string' ? e.code.slice(0, 12) : ''
      };
      if (keepUnknown) copyUnknownFields(extItem, e, KNOWN_EXT_KEYS);
      out.ext.push(extItem);
    });
    if (keepUnknown) copyUnknownFields(out, plan, KNOWN_PLAN_KEYS);
    return out;
  }

  function nonNegInt(v) { const n = Number(v); return isFinite(n) && n >= 0 ? Math.floor(n) : 0; }

  function adoptPilot(raw, opts) {
    if (!isPlainObject(raw)) return null;
    const keepUnknown = !!(opts && opts.keepUnknown);
    const out = {
      startedAt: str(raw.startedAt, 40),
      firstRoomAt: str(raw.firstRoomAt, 40),
      planUsed: !!raw.planUsed,
      roomsFound: nonNegInt(raw.roomsFound),
      roomsApplied: nonNegInt(raw.roomsApplied),
      roomsEditedAfterPlan: nonNegInt(raw.roomsEditedAfterPlan),
      pdfFirstAt: str(raw.pdfFirstAt, 40),
      pdfLastAt: str(raw.pdfLastAt, 40),
      manualCount: numField(raw.manualCount)
    };
    if (keepUnknown) copyUnknownFields(out, raw, KNOWN_PILOT_KEYS);
    return out;
  }

  function adoptBlueprint(bp, opts) {
    const keepUnknown = !!(opts && opts.keepUnknown);
    if (!isPlainObject(bp) || !(Number(bp.scale) > 0) || !isFinite(Number(bp.scale)) || !Array.isArray(bp.rooms)) return null;
    const rooms = bp.rooms.slice(0, 2000).filter(function (r) {
      return isPlainObject(r) && Array.isArray(r.poly) && r.poly.length >= 3 && r.poly.length <= 5000 && Array.isArray(r.bbox) && r.bbox.length === 4;
    }).map(function (r) {
      const outRoom = {
        id: fin(r.id),
        poly: r.poly.map(function (p) { return Array.isArray(p) ? [fin(p[0]), fin(p[1])] : [0, 0]; }),
        bbox: [fin(r.bbox[0]), fin(r.bbox[1]), fin(r.bbox[2]), fin(r.bbox[3])],
        lx: fin(r.lx),
        ly: fin(r.ly)
      };
      if (keepUnknown) copyUnknownFields(outRoom, r, KNOWN_BP_ROOM_KEYS);
      return outRoom;
    });
    const out = {
      img: typeof bp.img === 'string' ? bp.img.slice(0, 128) : '',
      w: fin(bp.w),
      h: fin(bp.h),
      scale: Number(bp.scale),
      rooms: rooms
    };
    if (keepUnknown) copyUnknownFields(out, bp, KNOWN_BLUEPRINT_KEYS);
    return out;
  }

  function blankObject(inspector) {
    return {
      id: uid('o'), example: '',
      building: { name: '', address: '', owner: '', inspector: inspector || '', date: today(), kind: 'public', autoSuppressionAll: false, authority: '', actNo: '', actDate: '', bin: '' },
      floors: [newFloor(1, 'office')]
    };
  }

  function adoptRoom(r, idMap, seenRooms, keepIds, keepUnknown) {
    const src = isPlainObject(r) ? r : {};
    const purpose = typeof src.purpose === 'string' && P.BY_ID[src.purpose] ? src.purpose : 'custom';
    const base = P.blankRoom(purpose);
    let id = keepIds && validId(src.id) && !seenRooms[src.id] ? src.id : uid('r');
    seenRooms[id] = true;
    if (typeof src.id === 'string' && src.id) idMap[src.id] = id;

    let t5 = base.t5;
    if (src.t5 !== undefined) t5 = typeof src.t5 === 'string' && N.TABLE5[src.t5] ? src.t5 : '';

    let category = base.category;
    if (src.category !== undefined && typeof src.category === 'string' && N.CATEGORIES[src.category]) {
      category = src.category;
    }

    let classes;
    if (Array.isArray(src.classes)) {
      classes = src.classes.filter(function (k, idx, all) {
        return typeof k === 'string' && 'ABCDE'.indexOf(k) >= 0 && all.indexOf(k) === idx;
      });
    } else {
      classes = base.classes.slice();
    }

    let sensitive = base.sensitive;
    if (src.sensitive !== undefined) sensitive = !!src.sensitive;
    else if (src.electronics !== undefined) sensitive = !!src.electronics;

    let count = toNum(src.count) ? Math.min(9999, Math.max(1, Math.round(toNum(src.count)))) : 1;
    // в раннем формате число гаражей лежало в поле units
    if (!toNum(src.count) && t5 === 'garage_box' && toNum(src.units)) {
      count = Math.min(9999, Math.max(1, Math.round(toNum(src.units))));
    }

    const room = {
      id: id,
      name: str(src.name, 200),
      purpose: purpose,
      t5: t5,
      t5Alt: src.t5Alt ? 1 : 0,
      category: category,
      classes: classes,
      sensitive: sensitive,
      autoSuppression: !!src.autoSuppression,
      area: numField(src.area),
      count: count,
      length: numField(src.length),
      width: numField(src.width),
      forceType: typeof src.forceType === 'string' && /^[A-Z][A-Z0-9]{1,5}$/.test(src.forceType) ? src.forceType : '',
      more: false
    };

    if (src.purposeSet) room.purposeSet = true;
    if (src.bp !== undefined && src.bp !== null && isFinite(Number(src.bp))) room.bp = Number(src.bp);
    if (isFinite(Number(src.autoArea)) && Number(src.autoArea) > 0) room.autoArea = Number(src.autoArea);
    if (toNum(src.stepsL)) room.stepsL = numField(src.stepsL);
    if (toNum(src.stepsW)) room.stepsW = numField(src.stepsW);
    if (keepUnknown) copyUnknownFields(room, src, KNOWN_ROOM_KEYS);
    return room;
  }

  // Приводит сохранённый объект, пример или импорт из файла к чистому виду.
  // opts.newId: всегда выдаёт новые id (для импорта из файла и ссылок), очищает example
  // и оставляет только известные поля; для собственных данных неизвестные поля сохраняются.
  // opts.keepIds: сохраняет существующие id (для чтения из IndexedDB и localStorage).
  function adoptObject(data, opts) {
    const src = isPlainObject(data) ? data : {};
    const newId = !!(opts && opts.newId);
    const keepIds = !newId && !!(opts && opts.keepIds);
    const keepUnknown = !newId;
    const base = blankObject('');
    const b = isPlainObject(src.building) ? src.building : {};
    const kind = b.kind === 'industrial' || b.kind === 'warehouse' ? b.kind : 'public';
    const building = {
      name: str(b.name, 300),
      address: str(b.address, 500),
      owner: str(b.owner, 300),
      inspector: str(b.inspector, 300),
      date: typeof b.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.date) ? b.date : today(),
      kind: kind,
      autoSuppressionAll: !!b.autoSuppressionAll,
      authority: str(b.authority, 300),
      actNo: str(b.actNo, 40),
      actDate: typeof b.actDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.actDate) ? b.actDate : '',
      bin: str(b.bin, 12)
    };
    if (keepUnknown) copyUnknownFields(building, b, KNOWN_BUILDING_KEYS);

    const seenFloors = Object.create(null);
    const floors = (Array.isArray(src.floors) ? src.floors : []).slice(0, 500).map(function (f, i) {
      const fsrc = isPlainObject(f) ? f : {};
      const idMap = Object.create(null);
      const seenRooms = Object.create(null);
      const rooms = (Array.isArray(fsrc.rooms) ? fsrc.rooms : []).slice(0, 2000).map(function (r) {
        return adoptRoom(r, idMap, seenRooms, keepIds, keepUnknown);
      });
      let fid = keepIds && validId(fsrc.id) && !seenFloors[fsrc.id] ? fsrc.id : uid('f');
      seenFloors[fid] = true;
      const floor = {
        id: fid,
        name: str(fsrc.name, 200) || ((i + 1) + ' этаж'),
        installedOP: numField(fsrc.installedOP),
        installedOU: numField(fsrc.installedOU),
        rooms: rooms,
        plan: adoptPlan(fsrc.plan, idMap, { keepIds: keepIds, keepUnknown: keepUnknown }),
        blueprint: adoptBlueprint(fsrc.blueprint, { keepUnknown: keepUnknown })
      };
      if (keepUnknown) copyUnknownFields(floor, fsrc, KNOWN_FLOOR_KEYS);
      return floor;
    });

    const id = newId ? uid('o') : (validId(src.id) ? src.id : base.id);
    const example = newId ? '' : (typeof src.example === 'string' ? src.example.slice(0, 64) : '');
    const obj = {
      id: id,
      example: example,
      building: building,
      floors: floors.length ? floors : base.floors
    };
    const pilot = adoptPilot(src.pilot, { keepUnknown: keepUnknown });
    if (pilot) obj.pilot = pilot;
    if (keepUnknown) copyUnknownFields(obj, src, KNOWN_OBJECT_KEYS);
    return obj;
  }

  // ---------- схема IndexedDB и бэкенды ----------

  function hasStore(names, name) {
    if (!names) return false;
    if (typeof names.contains === 'function') return names.contains(name);
    if (typeof names.indexOf === 'function') return names.indexOf(name) >= 0;
    return Array.prototype.indexOf.call(names, name) >= 0;
  }

  // Обновление схемы базы по шагам: 0 -> 1 -> 2.
  // Новая версия добавляет очередной case без нарушения прежних данных.
  function upgradeDb(db, oldVersion) {
    const v = Number(oldVersion) || 0;
    switch (v) {
      case 0:
        if (!hasStore(db.objectStoreNames, 'img')) db.createObjectStore('img');
        // переход к шагу 1 -> 2
      case 1:
        if (!hasStore(db.objectStoreNames, 'objects')) db.createObjectStore('objects');
        if (!hasStore(db.objectStoreNames, 'meta')) db.createObjectStore('meta');
        break;
      default:
        break;
    }
  }

  // Приводит пакет записей к виду [{ store, key, value }].
  // Принимает либо (storeName, [{ key, value }]), либо ([{ store, key, value }]).
  function normalizeBatchEntries(storeOrEntries, maybeEntries) {
    let list;
    let defaultStore = '';
    if (typeof storeOrEntries === 'string') {
      defaultStore = storeOrEntries;
      list = Array.isArray(maybeEntries) ? maybeEntries : [];
    } else {
      list = Array.isArray(storeOrEntries) ? storeOrEntries : [];
    }
    return list.map(function (item) {
      if (Array.isArray(item)) {
        return defaultStore
          ? { store: defaultStore, key: item[0], value: item[1] }
          : { store: item[0], key: item[1], value: item[2] };
      }
      const out = {
        store: defaultStore || item.store,
        key: item.key,
        value: item.value
      };
      if (item.del) out.del = true;
      return out;
    });
  }

  function batchStoreNames(items) {
    const names = [];
    for (let i = 0; i < items.length; i++) {
      const s = items[i].store;
      if (names.indexOf(s) < 0) names.push(s);
    }
    return names;
  }

  // Тонкая обёртка над IndexedDB для браузера.
  function idbBackend(dbName, idbFactory, hooks) {
    const onBlockedHook = hooks && typeof hooks.onBlocked === 'function' ? hooks.onBlocked : function () {};
    const onUnblockedHook = hooks && typeof hooks.onUnblocked === 'function' ? hooks.onUnblocked : function () {};
    const blockedMs = hooks && typeof hooks.blockedMs === 'number' ? hooks.blockedMs : 10000;
    const factoryRef = idbFactory !== undefined
      ? idbFactory
      : (typeof indexedDB !== 'undefined' ? indexedDB : null);
    let opened = null;
    let cachedDb = null;

    function open() {
      if (cachedDb) return Promise.resolve(cachedDb);
      if (!opened) {
        opened = new Promise(function (resolve, reject) {
          if (!factoryRef || typeof factoryRef.open !== 'function') {
            reject(new Error('IndexedDB недоступна'));
            return;
          }
          let req;
          try {
            req = factoryRef.open(dbName, DB_VERSION);
          } catch (e) {
            reject(e);
            return;
          }
          req.onupgradeneeded = function (ev) {
            try {
              upgradeDb(req.result, ev && typeof ev.oldVersion === 'number' ? ev.oldVersion : 0);
            } catch (e) {
              if (req.transaction) { try { req.transaction.abort(); } catch (e2) { /* игнор */ } }
              reject(e);
            }
          };
          let blockedTimer = null;
          let gaveUp = false;
          req.onsuccess = function () {
            const db = req.result;
            clearTimeout(blockedTimer);
            if (blockedTimer && !gaveUp) onUnblockedHook();
            if (gaveUp) { try { db.close(); } catch (e) { /* игнор */ } return; }
            cachedDb = db;
            db.onversionchange = function () {
              try { db.close(); } catch (e) { /* игнор */ }
              if (cachedDb === db) cachedDb = null;
              opened = null;
            };
            db.onclose = function () {
              if (cachedDb === db) cachedDb = null;
              opened = null;
            };
            resolve(db);
          };
          req.onerror = function () { clearTimeout(blockedTimer); reject(req.error || new Error('Ошибка открытия IndexedDB')); };
          // Старая вкладка держит базу: ждём, пока её закроют, но не дольше blockedMs.
          req.onblocked = function () {
            if (blockedTimer) return;
            onBlockedHook();
            blockedTimer = setTimeout(function () {
              gaveUp = true;
              const err = new Error('IndexedDB заблокирована другой вкладкой');
              err.blocked = true;
              reject(err);
            }, blockedMs);
          };
        });
        opened.catch(function () { opened = null; cachedDb = null; });
      }
      return opened;
    }

    function runOn(db, storeName, mode, fn) {
      return new Promise(function (resolve, reject) {
        let tx, req;
        try {
          tx = db.transaction(storeName, mode);
          req = fn(tx.objectStore(storeName));
        } catch (e) {
          reject(e);
          return;
        }
        let settled = false;
        function fail(err) {
          if (settled) return;
          settled = true;
          reject(err || new Error('Ошибка операции IndexedDB'));
        }
        tx.oncomplete = function () {
          if (settled) return;
          settled = true;
          resolve(req ? req.result : undefined);
        };
        tx.onerror = function () { fail(tx.error || (req && req.error)); };
        tx.onabort = function () { fail(tx.error || (req && req.error) || new Error('Транзакция отменена')); };
      });
    }

    function run(storeName, mode, fn) {
      // Если база уже открыта, транзакция запускается синхронно (важно при pagehide).
      if (cachedDb) return runOn(cachedDb, storeName, mode, fn);
      return open().then(function (db) { return runOn(db, storeName, mode, fn); });
    }

    function allKeys(store) {
      if (typeof store.getAllKeys === 'function') return store.getAllKeys();
      // Запасной путь для очень старых WebView без getAllKeys.
      const out = [];
      const req = store.openCursor();
      const proxy = { result: out };
      req.onsuccess = function () {
        const cursor = req.result;
        if (cursor) { out.push(cursor.key); cursor.continue(); }
      };
      return proxy;
    }

    function putManyOn(db, items, storeNames) {
      return new Promise(function (resolve, reject) {
        let tx;
        let reqError = null;
        let settled = false;
        function fail(err) {
          if (settled) return;
          settled = true;
          reject(err || new Error('Ошибка пакетной записи IndexedDB'));
        }
        try {
          tx = db.transaction(storeNames.length === 1 ? storeNames[0] : storeNames, 'readwrite');
          for (let i = 0; i < items.length; i++) {
            const it = items[i];
            const os = tx.objectStore(it.store);
            const req = it.del ? os.delete(it.key) : os.put(it.value, it.key);
            if (req) {
              req.onerror = function () { if (!reqError) reqError = req.error; };
            }
          }
        } catch (e) {
          if (tx) { try { tx.abort(); } catch (e2) { /* игнор */ } }
          fail(e);
          return;
        }
        tx.oncomplete = function () {
          if (settled) return;
          settled = true;
          resolve();
        };
        tx.onerror = function () { fail(tx.error || reqError); };
        tx.onabort = function () { fail(tx.error || reqError || new Error('Транзакция отменена')); };
      });
    }

    function putMany(storeOrEntries, maybeEntries) {
      const items = normalizeBatchEntries(storeOrEntries, maybeEntries);
      if (!items.length) return Promise.resolve();
      const storeNames = batchStoreNames(items);
      if (cachedDb) return putManyOn(cachedDb, items, storeNames);
      return open().then(function (db) { return putManyOn(db, items, storeNames); });
    }

    return {
      open: open,
      get: function (storeName, key) { return run(storeName, 'readonly', function (s) { return s.get(key); }); },
      put: function (storeName, key, value) { return run(storeName, 'readwrite', function (s) { return s.put(value, key); }); },
      putMany: putMany,
      delete: function (storeName, key) { return run(storeName, 'readwrite', function (s) { return s.delete(key); }); },
      keys: function (storeName) { return run(storeName, 'readonly', allKeys); },
      close: function () {
        if (cachedDb) { try { cachedDb.close(); } catch (e) { /* игнор */ } }
        cachedDb = null;
        opened = null;
      }
    };
  }

  function cloneValue(v) {
    if (v === undefined || v === null || typeof v !== 'object') return v;
    return JSON.parse(JSON.stringify(v));
  }

  // Реализация хранилища в памяти для модульных тестов (поддерживает имитацию
  // обновления с версии 1, подсчёт операций и внедрение ошибок).
  function memoryBackend(opts) {
    const cfg = opts || {};
    const data = Object.create(null);
    let version = typeof cfg.version === 'number' ? cfg.version : 0;
    let upgraded = false;
    const log = [];

    if (cfg.stores && typeof cfg.stores === 'object') {
      Object.keys(cfg.stores).forEach(function (name) {
        data[name] = Object.create(null);
        const entries = cfg.stores[name] || {};
        Object.keys(entries).forEach(function (k) { data[name][k] = cloneValue(entries[k]); });
      });
    }

    const fakeDb = {
      get objectStoreNames() { return Object.keys(data); },
      createObjectStore: function (name) {
        if (Object.prototype.hasOwnProperty.call(data, name)) {
          throw new Error('Хранилище уже существует: ' + name);
        }
        data[name] = Object.create(null);
        return data[name];
      }
    };

    function maybeError(err) {
      if (!err) return null;
      if (typeof err === 'function') return err();
      if (err instanceof Error) return err;
      return new Error(String(err));
    }

    function ensureOpen() {
      const openErr = maybeError(cfg.failOpen);
      if (openErr) return Promise.reject(openErr);
      if (!upgraded) {
        if (version < DB_VERSION) {
          try {
            upgradeDb(fakeDb, version);
            version = DB_VERSION;
          } catch (e) {
            return Promise.reject(e);
          }
        }
        upgraded = true;
      }
      return Promise.resolve();
    }

    function storeOf(name) {
      if (!Object.prototype.hasOwnProperty.call(data, name)) {
        throw new Error('Нет хранилища: ' + name);
      }
      return data[name];
    }

    return {
      log: log,
      data: data,
      getVersion: function () { return version; },
      setFailure: function (op, err) { cfg['fail' + op] = err; },
      open: ensureOpen,
      get: function (storeName, key) {
        return ensureOpen().then(function () {
          const err = maybeError(cfg.failGet);
          if (err) throw err;
          log.push({ op: 'get', store: storeName, key: key });
          const s = storeOf(storeName);
          return Object.prototype.hasOwnProperty.call(s, key) ? cloneValue(s[key]) : undefined;
        });
      },
      put: function (storeName, key, value) {
        return ensureOpen().then(function () {
          const err = typeof cfg.failPut === 'function' ? cfg.failPut(storeName, key, value) : maybeError(cfg.failPut);
          if (err) throw (err instanceof Error ? err : new Error(String(err)));
          log.push({ op: 'put', store: storeName, key: key });
          storeOf(storeName)[key] = cloneValue(value);
        });
      },
      putMany: function (storeOrEntries, maybeEntries) {
        return ensureOpen().then(function () {
          const items = normalizeBatchEntries(storeOrEntries, maybeEntries);
          if (!items.length) return;
          const batchErr = typeof cfg.failPutMany === 'function' ? cfg.failPutMany(items) : maybeError(cfg.failPutMany);
          if (batchErr) throw (batchErr instanceof Error ? batchErr : new Error(String(batchErr)));
          // Имитация одной транзакции: сначала проверяем все записи, при ошибке база не меняется.
          const staged = [];
          for (let i = 0; i < items.length; i++) {
            const it = items[i];
            storeOf(it.store);
            const err = typeof cfg.failPut === 'function' ? cfg.failPut(it.store, it.key, it.value) : maybeError(cfg.failPut);
            if (err) throw (err instanceof Error ? err : new Error(String(err)));
            staged.push({ store: it.store, key: it.key, value: cloneValue(it.value), del: !!it.del });
          }
          for (let i = 0; i < staged.length; i++) {
            const st = staged[i];
            if (st.del) delete storeOf(st.store)[st.key];
            else storeOf(st.store)[st.key] = st.value;
          }
          log.push({
            op: 'putMany',
            stores: batchStoreNames(staged),
            entries: staged.map(function (st) { var e = { store: st.store, key: st.key }; if (st.del) e.del = true; return e; })
          });
        });
      },
      delete: function (storeName, key) {
        return ensureOpen().then(function () {
          const err = typeof cfg.failDelete === 'function' ? cfg.failDelete(storeName, key) : maybeError(cfg.failDelete);
          if (err) throw (err instanceof Error ? err : new Error(String(err)));
          log.push({ op: 'delete', store: storeName, key: key });
          delete storeOf(storeName)[key];
        });
      },
      keys: function (storeName) {
        return ensureOpen().then(function () {
          const err = maybeError(cfg.failKeys);
          if (err) throw err;
          log.push({ op: 'keys', store: storeName });
          return Object.keys(storeOf(storeName)).sort();
        });
      }
    };
  }

  // ---------- формат файла .flan (один объект и резервная копия) ----------

  function utf8ByteLength(text) {
    const s = String(text);
    const len = s.length;
    if (len > MAX_FILE_BYTES) return len;
    if (len * 3 <= MAX_FILE_BYTES) return len;
    let bytes = 0;
    for (let i = 0; i < len; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x80) bytes += 1;
      else if (c < 0x800) bytes += 2;
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < len) { bytes += 4; i += 1; }
      else bytes += 3;
    }
    return bytes;
  }

  // Разрешены только data URL PNG или JPEG в base64 размером до 15 МБ.
  function isValidImageDataUrl(val) {
    if (typeof val !== 'string' || val.length > MAX_IMAGE_BYTES) return false;
    let start = 0;
    if (val.indexOf('data:image/png;base64,') === 0) start = 22;
    else if (val.indexOf('data:image/jpeg;base64,') === 0) start = 23;
    else return false;
    let end = val.length;
    let padCount = 0;
    while (end > start && val.charCodeAt(end - 1) === 61 && padCount < 2) {
      end -= 1;
      padCount += 1;
    }
    if (end <= start) return false;
    for (let i = start; i < end; i++) {
      const c = val.charCodeAt(i);
      const ok = (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 43 || c === 47;
      if (!ok) return false;
    }
    return true;
  }

  function isSafeImageKey(key) {
    if (typeof key !== 'string' || !key || key.length > 128) return false;
    if (isUnsafeKey(key)) return false;
    if (/javascript:|<script|<|>|data:|https?:/i.test(key)) return false;
    return /^[A-Za-z0-9_.-]+$/.test(key);
  }

  function appTagFromConfig(cfg) {
    const c = cfg || (typeof window !== 'undefined' && window.FIRECALC_CONFIG) || (typeof self !== 'undefined' && self.FIRECALC_CONFIG) || null;
    if (!c || !c.version) return '';
    return c.build ? c.version + '-' + c.build : String(c.version);
  }

  function collectReferencedImageKeys(objects) {
    const seen = Object.create(null);
    const list = [];
    (objects || []).forEach(function (o) {
      ((o && o.floors) || []).forEach(function (f) {
        const key = f && f.blueprint && typeof f.blueprint.img === 'string' ? f.blueprint.img : '';
        if (key && !seen[key]) {
          seen[key] = true;
          list.push(key);
        }
      });
    });
    return list;
  }

  // Собирает объект JSON для файла .flan; включает только картинки, на которые
  // ссылаются blueprint.img включённых этажей.
  function buildFilePayload(objects, imagesMap, opts) {
    const cfg = opts || {};
    const format = cfg.format === FORMAT_BACKUP ? FORMAT_BACKUP : FORMAT_OBJECT;
    const now = cfg.now instanceof Date && !isNaN(cfg.now.getTime()) ? cfg.now : new Date();
    const list = (Array.isArray(objects) ? objects : []).map(function (o) {
      return JSON.parse(JSON.stringify(o));
    });
    const keys = collectReferencedImageKeys(list);
    const images = {};
    const srcImages = imagesMap || {};
    keys.forEach(function (k) {
      const val = Object.prototype.hasOwnProperty.call(srcImages, k) ? srcImages[k] : '';
      if (isValidImageDataUrl(val)) images[k] = val;
    });
    return {
      format: format,
      version: FILE_VERSION,
      app: typeof cfg.app === 'string' ? cfg.app : appTagFromConfig(cfg.config),
      saved: now.toISOString(),
      objects: list,
      images: images
    };
  }

  // Полная проверка файла .flan до изменения состояния приложения.
  // Возвращает { format, version, app, saved, objects, images }, где у каждого объекта
  // новые id, лишние поля удалены, а ключи blueprint.img переназначены на новые ключи images.
  function parseFile(rawText, opts) {
    const cfg = opts || {};
    if (typeof cfg.fileSize === 'number' && cfg.fileSize > MAX_FILE_BYTES) {
      throw new Error(ERRORS.CORRUPT_OR_NEW);
    }
    if (typeof rawText !== 'string') throw new Error(ERRORS.NOT_FLAN);
    if (rawText.length > MAX_FILE_BYTES || utf8ByteLength(rawText) > MAX_FILE_BYTES) {
      throw new Error(ERRORS.CORRUPT_OR_NEW);
    }

    const cleanText = rawText.charCodeAt(0) === 0xFEFF ? rawText.slice(1) : rawText;
    let parsed;
    try {
      parsed = JSON.parse(cleanText);
    } catch (e) {
      if (/flan-(object|backup)/.test(cleanText.slice(0, 512))) {
        throw new Error(ERRORS.CORRUPT_OR_NEW);
      }
      throw new Error(ERRORS.NOT_FLAN);
    }

    if (!isPlainObject(parsed)) throw new Error(ERRORS.NOT_FLAN);
    if (parsed.format !== FORMAT_OBJECT && parsed.format !== FORMAT_BACKUP) {
      throw new Error(ERRORS.NOT_FLAN);
    }

    if (typeof parsed.version !== 'number' || !isFinite(parsed.version) || parsed.version !== Math.floor(parsed.version) || parsed.version < 1 || parsed.version > FILE_VERSION) {
      throw new Error(ERRORS.CORRUPT_OR_NEW);
    }

    if (!Array.isArray(parsed.objects) || parsed.objects.length < 1 || parsed.objects.length > MAX_OBJECTS) {
      throw new Error(ERRORS.CORRUPT_OR_NEW);
    }

    for (let i = 0; i < parsed.objects.length; i++) {
      if (!isPlainObject(parsed.objects[i])) throw new Error(ERRORS.CORRUPT_OR_NEW);
    }

    const rawImages = Object.create(null);
    if (parsed.images !== undefined) {
      if (!isPlainObject(parsed.images)) throw new Error(ERRORS.CORRUPT_OR_NEW);
      const imgKeys = Object.keys(parsed.images);
      for (let i = 0; i < imgKeys.length; i++) {
        const k = imgKeys[i];
        if (!isSafeImageKey(k)) throw new Error(ERRORS.CORRUPT_OR_NEW);
        const val = parsed.images[k];
        if (!isValidImageDataUrl(val)) throw new Error(ERRORS.CORRUPT_OR_NEW);
        rawImages[k] = val;
      }
    }

    // Проверяем все поля blueprint.img во входных объектах до преобразования.
    for (let oi = 0; oi < parsed.objects.length; oi++) {
      const floors = parsed.objects[oi].floors;
      if (!Array.isArray(floors)) continue;
      for (let fi = 0; fi < floors.length; fi++) {
        const bp = floors[fi] && floors[fi].blueprint;
        if (!bp || typeof bp !== 'object') continue;
        if (bp.img !== undefined && bp.img !== null && bp.img !== '') {
          if (typeof bp.img !== 'string' || !isSafeImageKey(bp.img)) {
            throw new Error(ERRORS.CORRUPT_OR_NEW);
          }
        }
      }
    }

    const keyMap = Object.create(null);
    const remappedImages = Object.create(null);
    const objects = parsed.objects.map(function (rawObj) {
      const obj = adoptObject(rawObj, { newId: true });
      obj.floors.forEach(function (f) {
        if (!f.blueprint || !f.blueprint.img) return;
        const oldKey = f.blueprint.img;
        if (Object.prototype.hasOwnProperty.call(rawImages, oldKey)) {
          if (!keyMap[oldKey]) {
            const freshKey = uid('img');
            keyMap[oldKey] = freshKey;
            remappedImages[freshKey] = rawImages[oldKey];
          }
          f.blueprint.img = keyMap[oldKey];
        } else {
          // Чужой ключ без картинки в файле очищается, чтобы не сослаться на локальную картинку.
          f.blueprint.img = '';
        }
      });
      return obj;
    });

    return {
      format: parsed.format,
      version: parsed.version,
      app: typeof parsed.app === 'string' ? parsed.app : '',
      saved: typeof parsed.saved === 'string' ? parsed.saved : '',
      objects: objects,
      images: remappedImages
    };
  }

  // ---------- экземпляр хранилища ----------

  function defaultLocalStorage() {
    try {
      return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
    } catch (e) {
      return null;
    }
  }

  function safeGetItem(storage, key) {
    if (!storage) return null;
    try { return storage.getItem(key); } catch (e) { return null; }
  }

  function safeBackupBad(storage, key, raw) {
    if (!storage || !raw) return;
    try { storage.setItem(key + '.bad', raw); } catch (e) { /* копию сделать не удалось */ }
  }

  function hasStorageKey(storage, key) {
    const val = safeGetItem(storage, key);
    return val !== null && val !== undefined;
  }

  function formatMigratedStamp(now) {
    const d = now instanceof Date && !isNaN(now.getTime()) ? now : new Date();
    return pad(d.getDate()) + pad(d.getMonth() + 1) + d.getFullYear() + '-' + pad(d.getHours()) + pad(d.getMinutes());
  }

  function nextMigratedKey(storage, key, now) {
    const base = key + '.migrated';
    if (!hasStorageKey(storage, base)) return base;
    const stamped = base + '.' + formatMigratedStamp(now);
    if (!hasStorageKey(storage, stamped)) return stamped;
    let n = 2;
    while (hasStorageKey(storage, stamped + '.' + n)) {
      n += 1;
    }
    return stamped + '.' + n;
  }

  // Переносит ключ в <key>.migrated (или с отметкой времени, если копия уже есть),
  // не перезаписывая прежние копии и не теряя данные при заполненном localStorage.
  function renameToMigrated(storage, key, now) {
    if (!storage) return null;
    const raw = safeGetItem(storage, key);
    if (raw === null || raw === undefined) return null;
    const targetKey = nextMigratedKey(storage, key, now);
    try {
      storage.setItem(targetKey, raw);
      storage.removeItem(key);
      return targetKey;
    } catch (e) {
      try {
        storage.removeItem(key);
        storage.setItem(targetKey, raw);
        return targetKey;
      } catch (e2) {
        try { storage.setItem(key, raw); } catch (e3) { /* игнор */ }
        return null;
      }
    }
  }

  function readFromLocalStorage(storage, storeKey, oldKey) {
    if (!storage) return null;
    const rawV2 = safeGetItem(storage, storeKey);
    if (rawV2) {
      try {
        const d = JSON.parse(rawV2);
        if (isPlainObject(d) && Array.isArray(d.objects) && d.objects.length) {
          const seen = Object.create(null);
          const objects = d.objects.map(function (o) {
            const adopted = adoptObject(o, { keepIds: true });
            if (seen[adopted.id]) adopted.id = uid('o');
            seen[adopted.id] = true;
            return adopted;
          });
          return {
            sourceKey: storeKey,
            objects: objects,
            currentId: typeof d.currentId === 'string' ? d.currentId : '',
            options: isPlainObject(d.options) ? safeCloneValue(d.options) : undefined,
            ui: isPlainObject(d.ui) ? safeCloneValue(d.ui) : undefined
          };
        }
      } catch (e) {
        safeBackupBad(storage, storeKey, rawV2);
        return null;
      }
    }

    const rawV1 = safeGetItem(storage, oldKey);
    if (rawV1) {
      try {
        const d = JSON.parse(rawV1);
        if (isPlainObject(d)) {
          const v1Obj = {};
          Object.keys(d).forEach(function (k) {
            if (k !== 'options' && !isUnsafeKey(k)) v1Obj[k] = d[k];
          });
          return {
            sourceKey: oldKey,
            objects: [adoptObject(v1Obj, { keepIds: true })],
            currentId: '',
            options: isPlainObject(d.options) ? safeCloneValue(d.options) : undefined,
            ui: undefined
          };
        }
      } catch (e) {
        safeBackupBad(storage, oldKey, rawV1);
        return null;
      }
    }
    return null;
  }

  function mergePlainObjects(base, over) {
    const hasBase = isPlainObject(base);
    const hasOver = isPlainObject(over);
    if (!hasBase && !hasOver) return undefined;
    const out = {};
    if (hasBase) {
      Object.keys(base).forEach(function (k) {
        if (!isUnsafeKey(k)) {
          const v = safeCloneValue(base[k]);
          if (v !== undefined) out[k] = v;
        }
      });
    }
    if (hasOver) {
      Object.keys(over).forEach(function (k) {
        if (!isUnsafeKey(k)) {
          const v = safeCloneValue(over[k]);
          if (v !== undefined) out[k] = v;
        }
      });
    }
    return out;
  }

  function makeMeta(state) {
    const objects = Array.isArray(state.objects) ? state.objects : [];
    const currentId = state.currentId || (objects[0] ? objects[0].id : '');
    return {
      schema: SCHEMA_VERSION,
      currentId: currentId,
      order: objects.map(function (o) { return o.id; }),
      options: isPlainObject(state.options) ? state.options : {},
      ui: isPlainObject(state.ui) ? state.ui : {}
    };
  }

  function createStore(opts) {
    const cfg = opts || {};
    const suffix = typeof cfg.suffix === 'string' ? cfg.suffix : '';
    const dbName = 'firecalc' + suffix;
    const storeKey = 'firecalc.store.v2' + suffix;
    const oldKey = 'firecalc.state.v1' + suffix;
    const storage = cfg.storage !== undefined ? cfg.storage : defaultLocalStorage();
    const debounceMs = typeof cfg.debounceMs === 'number' ? cfg.debounceMs : DEFAULT_DEBOUNCE_MS;
    const onError = typeof cfg.onError === 'function' ? cfg.onError : function () {};

    let backend;
    if (cfg.backend !== undefined) {
      backend = cfg.backend;
    } else if (typeof indexedDB !== 'undefined' && indexedDB) {
      backend = idbBackend(dbName, indexedDB, { onBlocked: function () { onError(ERRORS.BLOCKED); }, onUnblocked: function () { onError(''); } });
    } else {
      backend = null;
    }

    let mode = backend ? 'idb' : 'localStorage';
    let savedObjects = Object.create(null);
    let savedMeta = '';
    let saveTimer = null;
    let pendingGetter = null;
    let inFlight = null;
    let queuedSnapshot = null;
    let queuedPromise = null;

    function recordSnapshots(objects, meta) {
      savedObjects = Object.create(null);
      (objects || []).forEach(function (o) {
        if (o && o.id) savedObjects[o.id] = JSON.stringify(o);
      });
      savedMeta = meta ? JSON.stringify(meta) : '';
    }

    function loadFallback() {
      mode = 'localStorage';
      const ls = readFromLocalStorage(storage, storeKey, oldKey);
      return {
        objects: ls ? ls.objects : null,
        currentId: ls ? ls.currentId : '',
        options: ls ? ls.options : undefined,
        ui: ls ? ls.ui : undefined,
        migrated: false,
        fallback: true,
        fallbackNotice: ERRORS.FALLBACK
      };
    }

    function currentNow() {
      if (typeof cfg.now === 'function') return cfg.now();
      if (cfg.now instanceof Date) return cfg.now;
      return new Date();
    }

    function writeBatch(entries) {
      if (!entries.length) return Promise.resolve();
      if (typeof backend.putMany === 'function') {
        return backend.putMany(entries);
      }
      return Promise.all(entries.map(function (e) {
        return e.del ? backend.delete(e.store, e.key) : backend.put(e.store, e.key, e.value);
      }));
    }

    // Очистку картинок нельзя начинать в сеансе после сбоя: данные могли не прочитаться.
    let cleanUnsafe = false;
    function hasBadCopy() {
      try { return !!(storage && (storage.getItem(storeKey + '.bad') || storage.getItem(oldKey + '.bad'))); } catch (e) { return false; }
    }

    function load() {
      cleanUnsafe = hasBadCopy();
      if (!backend) { cleanUnsafe = true; return Promise.resolve(loadFallback()); }
      mode = 'idb';
      return backend.keys('objects').then(function (keys) {
        if (keys && keys.length > 0) {
          return Promise.all([
            backend.get('meta', META_KEY),
            Promise.all(keys.map(function (k) { return backend.get('objects', k); }))
          ]).then(function (pair) {
            const meta = isPlainObject(pair[0]) ? pair[0] : {};
            const byId = Object.create(null);
            pair[1].forEach(function (raw, idx) {
              if (!isPlainObject(raw)) return;
              const obj = adoptObject(raw, { keepIds: true });
              if (!obj.id) obj.id = keys[idx];
              byId[obj.id] = obj;
            });

            const ordered = [];
            const used = Object.create(null);
            if (Array.isArray(meta.order)) {
              meta.order.forEach(function (id) {
                if (typeof id === 'string' && byId[id] && !used[id]) {
                  used[id] = true;
                  ordered.push(byId[id]);
                }
              });
            }
            Object.keys(byId).forEach(function (id) {
              if (!used[id]) {
                used[id] = true;
                ordered.push(byId[id]);
              }
            });

            // Если в localStorage остались объекты рядом с непустой базой,
            // это более свежие данные после сбоя миграции или резервного сеанса: объединяем.
            const legacy = readFromLocalStorage(storage, storeKey, oldKey);
            if (legacy && legacy.objects && legacy.objects.length) {
              const mergedById = Object.create(null);
              const merged = [];
              legacy.objects.forEach(function (o) {
                if (!mergedById[o.id]) {
                  mergedById[o.id] = o;
                  merged.push(o);
                }
              });
              ordered.forEach(function (o) {
                if (!mergedById[o.id]) {
                  mergedById[o.id] = o;
                  merged.push(o);
                }
              });

              let currentId = '';
              if (legacy.currentId && mergedById[legacy.currentId]) {
                currentId = legacy.currentId;
              } else if (legacy.objects[0] && mergedById[legacy.objects[0].id]) {
                currentId = legacy.objects[0].id;
              } else if (typeof meta.currentId === 'string' && mergedById[meta.currentId]) {
                currentId = meta.currentId;
              } else {
                currentId = merged[0].id;
              }

              const mergedOptions = mergePlainObjects(meta.options, legacy.options);
              const mergedUi = mergePlainObjects(meta.ui, legacy.ui);
              const stateMeta = makeMeta({
                objects: merged,
                currentId: currentId,
                options: mergedOptions,
                ui: mergedUi
              });

              const batchEntries = legacy.objects.map(function (o) {
                return { store: 'objects', key: o.id, value: JSON.parse(JSON.stringify(o)) };
              });
              batchEntries.push({ store: 'meta', key: META_KEY, value: JSON.parse(JSON.stringify(stateMeta)) });

              return writeBatch(batchEntries).then(function () {
                const now = currentNow();
                renameToMigrated(storage, storeKey, now);
                renameToMigrated(storage, oldKey, now);
                recordSnapshots(merged, stateMeta);
                return {
                  objects: merged,
                  currentId: stateMeta.currentId,
                  options: mergedOptions,
                  ui: mergedUi,
                  migrated: true,
                  fallback: false,
                  fallbackNotice: ''
                };
              });
            }

            if (!ordered.length) {
              if (keys.length) cleanUnsafe = true;
              recordSnapshots([], null);
              return {
                objects: null,
                currentId: '',
                options: isPlainObject(meta.options) ? meta.options : undefined,
                ui: isPlainObject(meta.ui) ? meta.ui : undefined,
                migrated: false,
                fallback: false,
                fallbackNotice: ''
              };
            }

            const stateMeta = makeMeta({
              objects: ordered,
              currentId: typeof meta.currentId === 'string' && byId[meta.currentId] ? meta.currentId : ordered[0].id,
              options: meta.options,
              ui: meta.ui
            });
            recordSnapshots(ordered, stateMeta);
            return {
              objects: ordered,
              currentId: stateMeta.currentId,
              options: isPlainObject(meta.options) ? meta.options : undefined,
              ui: isPlainObject(meta.ui) ? meta.ui : undefined,
              migrated: false,
              fallback: false,
              fallbackNotice: ''
            };
          });
        }

        // Хранилище objects пусто: пробуем перенести прежние данные из localStorage.
        const legacy = readFromLocalStorage(storage, storeKey, oldKey);
        if (!legacy || !legacy.objects || !legacy.objects.length) {
          return backend.get('meta', META_KEY).then(function (meta) {
            recordSnapshots([], null);
            return {
              objects: null,
              currentId: '',
              options: isPlainObject(meta) && isPlainObject(meta.options) ? meta.options : undefined,
              ui: isPlainObject(meta) && isPlainObject(meta.ui) ? meta.ui : undefined,
              migrated: false,
              fallback: false,
              fallbackNotice: ''
            };
          });
        }

        const hasLegacyCurrent = legacy.currentId && legacy.objects.some(function (o) { return o.id === legacy.currentId; });
        const stateMeta = makeMeta({
          objects: legacy.objects,
          currentId: hasLegacyCurrent ? legacy.currentId : legacy.objects[0].id,
          options: legacy.options,
          ui: legacy.ui
        });

        const batchEntries = legacy.objects.map(function (o) {
          return { store: 'objects', key: o.id, value: JSON.parse(JSON.stringify(o)) };
        });
        batchEntries.push({ store: 'meta', key: META_KEY, value: JSON.parse(JSON.stringify(stateMeta)) });

        return writeBatch(batchEntries).then(function () {
          // Переименовываем исходные ключи только после успешной записи в IndexedDB.
          const now = currentNow();
          renameToMigrated(storage, storeKey, now);
          renameToMigrated(storage, oldKey, now);
          recordSnapshots(legacy.objects, stateMeta);
          return {
            objects: legacy.objects,
            currentId: stateMeta.currentId,
            options: legacy.options,
            ui: legacy.ui,
            migrated: true,
            fallback: false,
            fallbackNotice: ''
          };
        });
      }).catch(function (err) {
        cleanUnsafe = true;
        if (err && err.blocked) {
          // База занята старой вкладкой: пустой сеанс в localStorage мог бы затереть данные, запись запрещена.
          mode = 'blocked';
          onError(ERRORS.BLOCKED);
          return { objects: null, currentId: '', options: undefined, ui: undefined, migrated: false, fallback: true, fallbackNotice: ERRORS.BLOCKED, blocked: true };
        }
        // Если IndexedDB не открылась или отказала при старте, работаем через localStorage.
        return loadFallback();
      });
    }

    function snapshotOf(state) {
      const objects = Array.isArray(state && state.objects) ? state.objects : [];
      const entries = objects.map(function (o) {
        const json = JSON.stringify(o);
        return { id: o.id, json: json };
      });
      const metaObj = makeMeta({
        objects: objects,
        currentId: state && state.currentId,
        options: state && state.options,
        ui: state && state.ui
      });
      return {
        entries: entries,
        metaJson: JSON.stringify(metaObj),
        rawState: state
      };
    }

    function saveLocalStorage(state) {
      try {
        if (!storage) throw new Error('localStorage недоступен');
        const objects = Array.isArray(state && state.objects) ? state.objects : [];
        const payload = {
          version: 2,
          currentId: (state && state.currentId) || (objects[0] ? objects[0].id : ''),
          objects: objects,
          options: (state && state.options) || {},
          ui: (state && state.ui) || {}
        };
        storage.setItem(storeKey, JSON.stringify(payload));
        onError('');
        return Promise.resolve({ written: objects.length, deleted: 0, metaWritten: true });
      } catch (e) {
        onError(ERRORS.SAVE_FAILED);
        return Promise.reject(e);
      }
    }

    function executeIdbSnapshot(snap) {
      const present = Object.create(null);
      const toPut = [];
      for (let i = 0; i < snap.entries.length; i++) {
        const e = snap.entries[i];
        present[e.id] = true;
        if (savedObjects[e.id] !== e.json) {
          toPut.push(e);
        }
      }
      const toDelete = [];
      const knownIds = Object.keys(savedObjects);
      for (let i = 0; i < knownIds.length; i++) {
        if (!present[knownIds[i]]) toDelete.push(knownIds[i]);
      }
      const metaDirty = snap.metaJson !== savedMeta;

      if (!toPut.length && !toDelete.length && !metaDirty) {
        onError('');
        return Promise.resolve({ written: 0, deleted: 0, metaWritten: false });
      }

      const batch = [];
      for (let i = 0; i < toPut.length; i++) {
        batch.push({ store: 'objects', key: toPut[i].id, value: JSON.parse(toPut[i].json) });
      }
      for (let i = 0; i < toDelete.length; i++) {
        batch.push({ store: 'objects', key: toDelete[i], del: true });
      }
      if (metaDirty) batch.push({ store: 'meta', key: META_KEY, value: JSON.parse(snap.metaJson) });

      // Всё одной транзакцией: либо записано всё, либо ничего.
      return writeBatch(batch).then(function () {
        for (let i = 0; i < toPut.length; i++) savedObjects[toPut[i].id] = toPut[i].json;
        for (let i = 0; i < toDelete.length; i++) delete savedObjects[toDelete[i]];
        if (metaDirty) savedMeta = snap.metaJson;
        onError('');
        return { written: toPut.length, deleted: toDelete.length, metaWritten: metaDirty };
      }, function (err) {
        onError(ERRORS.SAVE_FAILED);
        throw err;
      });
    }

    function drainQueued() {
      const next = queuedSnapshot;
      queuedSnapshot = null;
      queuedPromise = null;
      if (!next) return Promise.resolve({ written: 0, deleted: 0, metaWritten: false });
      return saveQueued(next);
    }

    function save(state) {
      if (mode === 'blocked') {
        onError(ERRORS.BLOCKED);
        return Promise.reject(new Error(ERRORS.BLOCKED));
      }
      if (mode !== 'idb' || !backend) return saveLocalStorage(state);
      const snap = snapshotOf(state);
      if (inFlight) {
        queuedSnapshot = snap;
        if (!queuedPromise) {
          queuedPromise = inFlight.then(drainQueued, drainQueued);
        }
        return queuedPromise;
      }
      return saveQueued(snap);
    }

    function saveQueued(snap) {
      const p = executeIdbSnapshot(snap);
      inFlight = p;
      const clear = function () { if (inFlight === p) inFlight = null; };
      p.then(clear, clear);
      return p;
    }

    function scheduleSave(getState) {
      pendingGetter = getState;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(function () {
        saveTimer = null;
        const fn = pendingGetter;
        pendingGetter = null;
        if (fn) save(fn()).catch(function () { /* сообщение уже выставлено через onError */ });
      }, debounceMs);
    }

    function flush(getState) {
      const hadTimer = !!saveTimer;
      clearTimeout(saveTimer);
      saveTimer = null;
      const fn = getState || pendingGetter;
      pendingGetter = null;
      if (!fn) return Promise.resolve({ written: 0, deleted: 0, metaWritten: false });
      if (!getState && !hadTimer) return Promise.resolve({ written: 0, deleted: 0, metaWritten: false });
      if (mode === 'blocked') return save(fn());
      if (mode !== 'idb' || !backend) return saveLocalStorage(fn());
      // Транзакция стартует сразу, даже если прошлое сохранение ещё идёт:
      // IndexedDB сама упорядочивает записи. Отложенный старый снимок отбрасывается.
      queuedSnapshot = null;
      const p = executeIdbSnapshot(snapshotOf(fn()));
      inFlight = p;
      const clear = function () { if (inFlight === p) inFlight = null; };
      p.then(clear, clear);
      return p;
    }

    function hasPending() { return !!saveTimer; }

    function requireImageBackend() {
      if (mode !== 'idb' || !backend) return Promise.reject(new Error('Хранилище картинок недоступно'));
      return Promise.resolve(backend);
    }

    function getImage(key) {
      return requireImageBackend().then(function (b) { return b.get('img', key); });
    }
    function putImage(key, value) {
      return requireImageBackend().then(function (b) { return b.put('img', key, value); });
    }
    function deleteImage(key) {
      return requireImageBackend().then(function (b) { return b.delete('img', key); });
    }
    // Ключи картинок, на которые ссылаются все объекты в IndexedDB (в том числе из других вкладок).
    function storedImageKeys() {
      if (mode !== 'idb' || !backend || cleanUnsafe) return Promise.reject(new Error('Очистка картинок отложена'));
      return backend.keys('objects').then(function (ids) {
        return Promise.all(ids.map(function (k) { return backend.get('objects', k); }));
      }).then(function (raws) {
        const list = [];
        raws.forEach(function (raw) {
          if (!isPlainObject(raw)) return;
          list.push(adoptObject(raw, { keepIds: true }));
        });
        return collectReferencedImageKeys(list);
      });
    }
    function imageKeys() {
      return requireImageBackend().then(function (b) { return b.keys('img'); });
    }

    // Собирает .flan-объект вместе с картинками планов только для переданных объектов.
    function exportObjects(objects, expOpts) {
      const options = expOpts || {};
      const cache = options.imageCache || {};
      const keys = collectReferencedImageKeys(objects);
      const imagesMap = Object.create(null);

      return Promise.all(keys.map(function (k) {
        if (Object.prototype.hasOwnProperty.call(cache, k) && cache[k]) {
          imagesMap[k] = cache[k];
          return Promise.resolve();
        }
        return getImage(k).then(function (val) {
          if (val) imagesMap[k] = val;
        }).catch(function () { /* картинки нет в хранилище */ });
      })).then(function () {
        return buildFilePayload(objects, imagesMap, options);
      });
    }

    // Проверяет текст файла .flan, сохраняет картинки под новыми ключами и возвращает объекты.
    function importFileText(text, impOpts) {
      return Promise.resolve().then(function () {
        return parseFile(text, impOpts);
      }).then(function (parsed) {
        const imgKeys = Object.keys(parsed.images);
        if (!imgKeys.length || mode !== 'idb' || !backend) return parsed;
        const written = [];
        return Promise.all(imgKeys.map(function (k) {
          return backend.put('img', k, parsed.images[k]).then(function () {
            written.push(k);
          });
        })).then(function () {
          return parsed;
        }, function (err) {
          // Откатываем частично записанные картинки, чтобы не засорять хранилище.
          written.forEach(function (k) { backend.delete('img', k).catch(function () {}); });
          throw err;
        });
      });
    }

    return {
      load: load,
      save: save,
      scheduleSave: scheduleSave,
      flush: flush,
      hasPending: hasPending,
      mode: function () { return mode; },
      getImage: getImage,
      putImage: putImage,
      deleteImage: deleteImage,
      imageKeys: imageKeys,
      storedImageKeys: storedImageKeys,
      exportObjects: exportObjects,
      importFileText: importFileText
    };
  }

  return {
    DB_VERSION: DB_VERSION,
    SCHEMA_VERSION: SCHEMA_VERSION,
    FILE_VERSION: FILE_VERSION,
    FORMAT_OBJECT: FORMAT_OBJECT,
    FORMAT_BACKUP: FORMAT_BACKUP,
    MAX_FILE_BYTES: MAX_FILE_BYTES,
    MAX_IMAGE_BYTES: MAX_IMAGE_BYTES,
    MAX_OBJECTS: MAX_OBJECTS,
    ERRORS: ERRORS,
    uid: uid,
    today: today,
    safeName: safeName,
    objectFileName: objectFileName,
    backupFileName: backupFileName,
    formatBytes: formatBytes,
    newRoom: newRoom,
    newFloor: newFloor,
    adoptPlan: adoptPlan,
    adoptBlueprint: adoptBlueprint,
    blankObject: blankObject,
    adoptObject: adoptObject,
    upgradeDb: upgradeDb,
    idbBackend: idbBackend,
    memoryBackend: memoryBackend,
    isValidImageDataUrl: isValidImageDataUrl,
    buildFilePayload: buildFilePayload,
    parseFile: parseFile,
    createStore: createStore
  };
}));
