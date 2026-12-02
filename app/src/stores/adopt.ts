// Приведение данных к рабочему виду: объекты, этажи, помещения, планы.
// Сознательная копия логики js/app.js (adoptObject, newRoom, newFloor и др.):
// после вывода старого приложения из работы этот модуль остаётся единственным источником.
// Модуль чистый: без Vue и без хранилища, поэтому проверяется отдельными тестами.
import { markRaw } from 'vue';
import {
  presets,
  signs,
  parseDecimalInput,
  type BlueprintData,
  type ExampleBuildResult,
  type FloorData,
  type FloorPlanState,
  type InspectionObject,
  type RoomData,
} from '@/engine';

let idSeq = 0;
export function uid(prefix: string): string {
  idSeq += 1;
  return prefix + Date.now().toString(36) + idSeq;
}

function pad2(n: number): string {
  return (n < 10 ? '0' : '') + n;
}

export function todayIso(): string {
  const d = new Date();
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function clampUnit(x: unknown): number {
  const n = Number(x);
  return Number.isFinite(n) ? Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000 : 0.5;
}

export function newRoom(purpose?: string): RoomData {
  return Object.assign(presets.blankRoom(purpose || 'office'), {
    id: uid('r'),
    more: false,
  });
}

export function adoptPlan(
  planData: Partial<FloorPlanState> | null | undefined,
  idMap: Record<string, string>,
): FloorPlanState {
  const out: FloorPlanState = {
    open: !!(planData && planData.open),
    view: 'fact',
    pos: null,
    ext: [],
  };
  if (!planData) return out;

  function rekey(k: unknown): string | null {
    const m = /^(.*):(\d+)$/.exec(String(k));
    if (!m) return null;
    const mapped = idMap[m[1]];
    return mapped ? mapped + ':' + m[2] : null;
  }

  if (planData.pos && typeof planData.pos === 'object') {
    const pos: Record<string, [number, number]> = {};
    for (const k of Object.keys(planData.pos)) {
      const key = rekey(k);
      const p = planData.pos[k];
      if (key && Array.isArray(p)) {
        pos[key] = [Number(p[0]) || 0, Number(p[1]) || 0];
      }
    }
    if (Object.keys(pos).length > 0) out.pos = pos;
  }

  if (Array.isArray(planData.ext)) {
    for (const e of planData.ext) {
      const key = e ? rekey(e.k) : null;
      if (!key) continue;
      out.ext.push({
        id: e.id || uid('e'),
        k: key,
        u: clampUnit(e.u),
        v: clampUnit(e.v),
        t: signs.typeOf(e.t),
        code: typeof e.code === 'string' ? e.code.slice(0, 12) : '',
      });
    }
  }

  return out;
}

export function adoptBlueprint(bp: unknown): BlueprintData | null {
  if (!bp || typeof bp !== 'object') return null;
  const raw = bp as Record<string, unknown>;
  const scale = Number(raw.scale);
  if (!(scale > 0) || !Array.isArray(raw.rooms)) return null;
  const rooms = raw.rooms
    .filter((item): item is Record<string, unknown> => {
      if (!item || typeof item !== 'object') return false;
      const r = item as Record<string, unknown>;
      return (
        Array.isArray(r.poly) && r.poly.length >= 3 && Array.isArray(r.bbox) && r.bbox.length === 4
      );
    })
    .map((r) => ({
      id: typeof r.id === 'number' || typeof r.id === 'string' ? r.id : uid('bp'),
      poly: (r.poly as unknown[]).map((p) => {
        const pair = Array.isArray(p) ? p : [0, 0];
        return [Number(pair[0]) || 0, Number(pair[1]) || 0] as [number, number];
      }),
      bbox: (r.bbox as unknown[]).map((n) => Number(n) || 0),
      lx: Number(r.lx) || 0,
      ly: Number(r.ly) || 0,
    }));
  // Контуры плана крупные и целиком заменяются при распознавании, поэтому markRaw:
  // Vue не делает их реактивными и глубокий наблюдатель автосохранения их не обходит.
  return markRaw({
    img: typeof raw.img === 'string' ? raw.img : '',
    w: Number(raw.w) || 0,
    h: Number(raw.h) || 0,
    scale,
    rooms,
  });
}

export function newFloor(number: number, purpose?: string): FloorData {
  return {
    id: uid('f'),
    name: number + ' этаж',
    installedOP: '',
    installedOU: '',
    rooms: [newRoom(purpose || 'office')],
    plan: adoptPlan(null, {}),
    blueprint: null,
  };
}

export function blankObject(inspector = ''): InspectionObject {
  return {
    id: uid('o'),
    example: '',
    building: {
      name: '',
      address: '',
      owner: '',
      inspector: inspector || '',
      date: todayIso(),
      kind: 'public',
      autoSuppressionAll: false,
    },
    floors: [newFloor(1, 'office')],
  };
}

// Приводит сохранённый объект (формата v1, v2 или пример из js/presets.js) к рабочему виду.
// preserveIds: сохраняет существующие id этажей и помещений (для стабильных URL при перезагрузке).
export function adoptObject(
  data: Record<string, unknown> | Partial<InspectionObject> | ExampleBuildResult | null | undefined,
  preserveIds = true,
): InspectionObject {
  const src = (data || {}) as Record<string, unknown>;
  const base = blankObject('');
  const rawBuilding = (src.building || {}) as Record<string, unknown>;
  const building = Object.assign({}, base.building, rawBuilding);
  if (!building.date) building.date = todayIso();
  if (
    building.kind !== 'public' &&
    building.kind !== 'industrial' &&
    building.kind !== 'warehouse'
  ) {
    building.kind = 'public';
  }
  building.autoSuppressionAll = !!building.autoSuppressionAll;

  const seenFloorIds = new Set<string>();
  const rawFloors = Array.isArray(src.floors) ? src.floors : [];
  const floors: FloorData[] = rawFloors.map((floorItem, i) => {
    const f = (floorItem || {}) as Record<string, unknown>;
    const idMap: Record<string, string> = {};
    const seenRoomIds = new Set<string>();
    const rawRooms = Array.isArray(f.rooms) ? f.rooms : [];
    const rooms: RoomData[] = rawRooms.map((roomItem) => {
      const r = (roomItem || {}) as Record<string, unknown>;
      const rawPurpose = typeof r.purpose === 'string' && r.purpose ? r.purpose : 'custom';
      const oldId = typeof r.id === 'string' && r.id ? r.id : '';
      let roomId = preserveIds && oldId && !seenRoomIds.has(oldId) ? oldId : uid('r');
      while (seenRoomIds.has(roomId)) roomId = uid('r');
      seenRoomIds.add(roomId);

      const room = Object.assign(presets.blankRoom(rawPurpose), r, {
        id: roomId,
        more: false,
      }) as RoomData & { units?: unknown };

      if (!presets.BY_ID[room.purpose]) room.purpose = 'custom';
      if (oldId) idMap[oldId] = room.id;
      room.classes = Array.isArray(room.classes) ? room.classes.slice() : [];
      if (!parseDecimalInput(r.count as string | number | undefined)) {
        const legacyUnits = parseDecimalInput(r.units as string | number | undefined);
        room.count = room.t5 === 'garage_box' && legacyUnits > 0 ? Math.round(legacyUnits) : 1;
      }
      delete room.units;
      return room;
    });

    const oldFloorId = typeof f.id === 'string' && f.id ? f.id : '';
    let floorId =
      preserveIds && oldFloorId && !seenFloorIds.has(oldFloorId) ? oldFloorId : uid('f');
    while (seenFloorIds.has(floorId)) floorId = uid('f');
    seenFloorIds.add(floorId);

    return {
      id: floorId,
      name: typeof f.name === 'string' && f.name ? f.name : i + 1 + ' этаж',
      installedOP:
        f.installedOP === undefined || f.installedOP === null
          ? ''
          : (f.installedOP as number | string),
      installedOU:
        f.installedOU === undefined || f.installedOU === null
          ? ''
          : (f.installedOU as number | string),
      rooms,
      plan: adoptPlan(f.plan as Partial<FloorPlanState> | undefined, idMap),
      blueprint: adoptBlueprint(f.blueprint),
    };
  });

  const rawId = typeof src.id === 'string' && src.id ? src.id : '';
  return {
    id: preserveIds && rawId ? rawId : base.id,
    example: typeof src.example === 'string' ? src.example : '',
    building,
    floors: floors.length > 0 ? floors : base.floors,
  };
}
