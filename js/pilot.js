/*
 * Журнал пилота: счётчики замеров по объекту и выгрузка сводного CSV без персональных данных.
 *
 * Чистые функции без доступа к DOM (UMD): работают в браузере (window.FirePilot) и в тестах Node.
 * В CSV не попадают название объекта, адрес, БИН, имя инспектора и названия помещений.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./engine.js'));
  } else {
    root.FirePilot = factory(root.FireEngine);
  }
}(typeof self !== 'undefined' ? self : this, function (E) {
  'use strict';

  const CSV_COLUMNS = [
    'object_id',
    'building_kind',
    'floors',
    'rooms',
    'total_area_m2',
    'required_portable',
    'manual_count',
    'diff',
    'minutes_to_pdf',
    'plan_used',
    'rooms_found',
    'rooms_applied',
    'rooms_edited_after_plan',
    'app_version'
  ];

  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function isIso(v) {
    if (typeof v !== 'string' || !v || v.length > 40) return false;
    return isFinite(Date.parse(v));
  }

  function toIso(now) {
    if (typeof now === 'string') return isIso(now) ? now : new Date().toISOString();
    if (now instanceof Date && !isNaN(now.getTime())) return now.toISOString();
    return new Date().toISOString();
  }

  function nonNegInt(v) {
    const n = Number(v);
    return isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  }

  function parseManualCount(v) {
    if (v === '' || v === null || v === undefined) return '';
    const s = String(v).trim().replace(',', '.');
    if (!s) return '';
    const n = Number(s);
    if (!isFinite(n) || n < 0) return '';
    return Math.round(n * 100) / 100;
  }

  function normalize(raw) {
    const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    return {
      startedAt: isIso(r.startedAt) ? r.startedAt : '',
      firstRoomAt: isIso(r.firstRoomAt) ? r.firstRoomAt : '',
      planUsed: !!r.planUsed,
      roomsFound: nonNegInt(r.roomsFound),
      roomsApplied: nonNegInt(r.roomsApplied),
      roomsEditedAfterPlan: nonNegInt(r.roomsEditedAfterPlan),
      pdfFirstAt: isIso(r.pdfFirstAt) ? r.pdfFirstAt : '',
      pdfLastAt: isIso(r.pdfLastAt) ? r.pdfLastAt : '',
      manualCount: parseManualCount(r.manualCount)
    };
  }

  function create(now) {
    return normalize({ startedAt: toIso(now) });
  }

  function markStarted(pilot, now) {
    const p = normalize(pilot);
    if (!p.startedAt) p.startedAt = toIso(now);
    return p;
  }

  function markFirstRoom(pilot, now) {
    const p = normalize(pilot);
    const ts = toIso(now);
    if (!p.startedAt) p.startedAt = ts;
    if (!p.firstRoomAt) p.firstRoomAt = ts;
    return p;
  }

  function markPlanApplied(pilot, found, applied, now) {
    const p = normalize(pilot);
    const ts = toIso(now);
    if (!p.startedAt) p.startedAt = ts;
    if (!p.firstRoomAt) p.firstRoomAt = ts;
    p.planUsed = true;
    p.roomsFound += nonNegInt(found);
    p.roomsApplied += nonNegInt(applied);
    return p;
  }

  function markRoomEdited(pilot, roomId, editedMap) {
    const p = normalize(pilot);
    if (!p.planUsed || !roomId) return { pilot: p, edited: false };
    if (editedMap && Object.prototype.hasOwnProperty.call(editedMap, roomId) && editedMap[roomId]) {
      return { pilot: p, edited: false };
    }
    p.roomsEditedAfterPlan += 1;
    return { pilot: p, edited: true };
  }

  function markPdfSaved(pilot, now) {
    const p = normalize(pilot);
    const ts = toIso(now);
    if (!p.startedAt) p.startedAt = ts;
    if (!p.pdfFirstAt) p.pdfFirstAt = ts;
    p.pdfLastAt = ts;
    return p;
  }

  function setManualCount(pilot, value, now) {
    const p = normalize(pilot);
    if (!p.startedAt && now !== undefined) p.startedAt = toIso(now);
    p.manualCount = parseManualCount(value);
    return p;
  }

  // Снимок исходных площадей и назначений помещений с плана (для подсчёта правок без дублей).
  function snapshotPlanRooms(obj) {
    const map = Object.create(null);
    const floors = obj && Array.isArray(obj.floors) ? obj.floors : [];
    for (let i = 0; i < floors.length; i++) {
      const rooms = floors[i] && Array.isArray(floors[i].rooms) ? floors[i].rooms : [];
      for (let j = 0; j < rooms.length; j++) {
        const r = rooms[j];
        if (!r || !r.id || r.bp === undefined || r.bp === null) continue;
        map[r.id] = {
          area: r.area === undefined || r.area === null ? '' : String(r.area),
          purpose: typeof r.purpose === 'string' ? r.purpose : '',
          counted: false
        };
      }
    }
    return map;
  }

  // Проверяет, изменены ли площадь или назначение помещения, добавленного с плана.
  function detectPlanRoomEdit(pilot, room, baselineMap) {
    const p = normalize(pilot);
    if (!p.planUsed || !room || !room.id || room.bp === undefined || room.bp === null) {
      return { pilot: p, edited: false };
    }
    const base = baselineMap && Object.prototype.hasOwnProperty.call(baselineMap, room.id) ? baselineMap[room.id] : null;
    if (base && base.counted) return { pilot: p, edited: false };
    const areaStr = room.area === undefined || room.area === null ? '' : String(room.area);
    const purposeStr = typeof room.purpose === 'string' ? room.purpose : '';
    const changed = !base || areaStr !== base.area || purposeStr !== base.purpose;
    if (!changed) return { pilot: p, edited: false };
    p.roomsEditedAfterPlan += 1;
    return { pilot: p, edited: true };
  }

  function minutesBetween(startIso, endIso) {
    if (!isIso(startIso) || !isIso(endIso)) return '';
    const a = Date.parse(startIso);
    const b = Date.parse(endIso);
    if (!isFinite(a) || !isFinite(b) || b < a) return '';
    return Math.round((b - a) / 6000) / 10;
  }

  function csvCell(val) {
    if (val === null || val === undefined) return '';
    const s = String(val);
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  // Строка журнала по одному объекту: разница = required_portable - manual_count.
  function rowForObject(obj, opts) {
    const cfg = opts || {};
    const res = E.calculate(obj || {}, cfg.calcOptions || {});
    const s = res.summary;
    const p = normalize(obj && obj.pilot);
    const hasManual = typeof p.manualCount === 'number' && isFinite(p.manualCount);
    const diff = hasManual ? Math.round((s.portable - p.manualCount) * 100) / 100 : '';
    const kind = obj && obj.building && typeof obj.building.kind === 'string' && obj.building.kind
      ? obj.building.kind
      : 'public';
    const id = obj && typeof obj.id === 'string' ? obj.id : '';
    const area = Math.round(s.area * 100) / 100;
    const mins = minutesBetween(p.startedAt, p.pdfFirstAt);
    const ver = typeof cfg.appVersion === 'string' ? cfg.appVersion : '';
    return [
      id,
      kind,
      s.floors,
      s.rooms,
      area,
      s.portable,
      hasManual ? p.manualCount : '',
      diff,
      mins,
      p.planUsed ? 'true' : 'false',
      p.roomsFound,
      p.roomsApplied,
      p.roomsEditedAfterPlan,
      ver
    ];
  }

  function toCsv(objects, opts) {
    const lines = [CSV_COLUMNS.join(',')];
    const list = Array.isArray(objects) ? objects : [];
    for (let i = 0; i < list.length; i++) {
      lines.push(rowForObject(list[i], opts).map(csvCell).join(','));
    }
    return lines.join('\n') + '\n';
  }

  function fileName(now) {
    const d = now instanceof Date && !isNaN(now.getTime()) ? now : new Date();
    return 'flan-pilot-' + pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear() + '.csv';
  }

  function toBase64(text) {
    const s = String(text);
    if (typeof Buffer === 'function') return Buffer.from(s, 'utf8').toString('base64');
    if (typeof TextEncoder === 'function') {
      const bytes = new TextEncoder().encode(s);
      const chunk = 0x8000;
      const parts = [];
      for (let i = 0; i < bytes.length; i += chunk) {
        parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunk)));
      }
      return btoa(parts.join(''));
    }
    return btoa(unescape(encodeURIComponent(s)));
  }

  return {
    CSV_COLUMNS: CSV_COLUMNS,
    normalize: normalize,
    create: create,
    markStarted: markStarted,
    markFirstRoom: markFirstRoom,
    markPlanApplied: markPlanApplied,
    markRoomEdited: markRoomEdited,
    markPdfSaved: markPdfSaved,
    setManualCount: setManualCount,
    snapshotPlanRooms: snapshotPlanRooms,
    detectPlanRoomEdit: detectPlanRoomEdit,
    minutesBetween: minutesBetween,
    csvCell: csvCell,
    rowForObject: rowForObject,
    toCsv: toCsv,
    fileName: fileName,
    toBase64: toBase64
  };
}));
