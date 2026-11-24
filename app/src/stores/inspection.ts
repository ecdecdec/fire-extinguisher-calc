import { defineStore } from 'pinia';
import { ref, computed, watch } from 'vue';
import {
  engine,
  presets,
  signs,
  parseDecimalInput,
  type AppLocale,
  type BlueprintData,
  type BuildingKind,
  type CalcOptions,
  type ExampleBuildResult,
  type FloorData,
  type FloorPlanState,
  type InspectionObject,
  type InspectorProfile,
  type PersistedStoreV2,
  type RoomData,
  type StoreUiState,
} from '@/engine';

export const STORE_KEY_BASE = 'firecalc.store.v2';
export const OLD_STORE_KEY_BASE = 'firecalc.state.v1';
const DEFAULT_STEP = 0.75;
const SAVE_DEBOUNCE_MS = 250;

let idSeq = 0;
function uid(prefix: string): string {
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

export function getStoreKeys(): { storeKey: string; oldKey: string } {
  let suffix = '';
  if (typeof window !== 'undefined' && window.location && window.location.search) {
    const ns = new URLSearchParams(window.location.search).get('ns');
    if (ns) suffix = '.' + ns.replace(/[^A-Za-z0-9_-]/g, '');
  }
  return {
    storeKey: STORE_KEY_BASE + suffix,
    oldKey: OLD_STORE_KEY_BASE + suffix,
  };
}

export function formatInspectorLine(profile: InspectorProfile): string {
  return [profile.name.trim(), profile.position.trim(), profile.department.trim()]
    .filter(Boolean)
    .join(', ');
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
  return {
    img: typeof raw.img === 'string' ? raw.img : '',
    w: Number(raw.w) || 0,
    h: Number(raw.h) || 0,
    scale,
    rooms,
  };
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

function defaultUi(): StoreUiState {
  return {
    steps: false,
    step: DEFAULT_STEP,
    locale: 'ru',
    profile: { name: '', position: '', department: '' },
  };
}

function adoptUi(raw: unknown): StoreUiState {
  const base = defaultUi();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, unknown>;
  const rawProfile =
    r.profile && typeof r.profile === 'object' ? (r.profile as Record<string, unknown>) : {};
  return {
    steps: Boolean(r.steps),
    step: Number(r.step) > 0 ? Number(r.step) : DEFAULT_STEP,
    locale: r.locale === 'kk' ? 'kk' : 'ru',
    profile: {
      name: typeof rawProfile.name === 'string' ? rawProfile.name : '',
      position: typeof rawProfile.position === 'string' ? rawProfile.position : '',
      department: typeof rawProfile.department === 'string' ? rawProfile.department : '',
    },
  };
}

export interface LoadedStoreData {
  objects: InspectionObject[];
  currentId: string;
  options: CalcOptions;
  ui: StoreUiState;
}

export function loadFromStorage(storage: Storage): LoadedStoreData | null {
  const { storeKey, oldKey } = getStoreKeys();
  try {
    const raw = storage.getItem(storeKey);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed && Array.isArray(parsed.objects)) {
        const objects = parsed.objects.map((o) => adoptObject(o as Record<string, unknown>, true));
        return {
          objects,
          currentId: typeof parsed.currentId === 'string' ? parsed.currentId : '',
          options: Object.assign(
            {},
            engine.DEFAULT_OPTIONS,
            (parsed.options as Partial<CalcOptions>) || {},
          ),
          ui: adoptUi(parsed.ui),
        };
      }
    }
    const oldRaw = storage.getItem(oldKey);
    if (oldRaw) {
      const parsed = JSON.parse(oldRaw) as Record<string, unknown>;
      const migrated = adoptObject(parsed, false);
      return {
        objects: [migrated],
        currentId: migrated.id,
        options: Object.assign(
          {},
          engine.DEFAULT_OPTIONS,
          (parsed.options as Partial<CalcOptions>) || {},
        ),
        ui: defaultUi(),
      };
    }
  } catch {
    // Повреждённые данные копируем в .bad, чтобы следующая запись не стёрла их без следа.
    try {
      const raw = storage.getItem(storeKey);
      if (raw) storage.setItem(storeKey + '.bad', raw);
    } catch {
      // Копию сделать не удалось.
    }
  }
  return null;
}

export const useInspectionStore = defineStore('inspection', () => {
  const objects = ref<InspectionObject[]>([]);
  const currentId = ref<string>('');
  const options = ref<CalcOptions>(Object.assign({}, engine.DEFAULT_OPTIONS));
  const ui = ref<StoreUiState>(defaultUi());
  const storeError = ref<string>('');
  const initialized = ref<boolean>(false);

  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let listenersAttached = false;
  let isHydrating = false;
  let storageRef: Storage | null =
    typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;

  const currentObject = computed<InspectionObject | null>(() => {
    if (!objects.value.length) return null;
    const found = objects.value.find((o) => o.id === currentId.value);
    return found || objects.value[0] || null;
  });

  const locale = computed<AppLocale>(() => (ui.value.locale === 'kk' ? 'kk' : 'ru'));

  const profile = computed<InspectorProfile>(() => {
    if (!ui.value.profile) {
      ui.value.profile = { name: '', position: '', department: '' };
    }
    return ui.value.profile;
  });

  function hasPendingSave(): boolean {
    return saveTimer !== null;
  }

  function serialize(): PersistedStoreV2 {
    return {
      version: 2,
      currentId: currentObject.value ? currentObject.value.id : '',
      objects: objects.value,
      options: options.value,
      ui: ui.value,
    };
  }

  function saveNow(): boolean {
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (!storageRef) return false;
    const { storeKey } = getStoreKeys();
    try {
      storageRef.setItem(storeKey, JSON.stringify(serialize()));
      storeError.value = '';
      return true;
    } catch {
      storeError.value = 'app.storageError';
      return false;
    }
  }

  function scheduleSave(): void {
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveNow();
    }, SAVE_DEBOUNCE_MS);
  }

  function flushPendingSave(): void {
    if (saveTimer !== null) {
      saveNow();
    }
  }

  function onVisibilityChange(): void {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      flushPendingSave();
    }
  }

  function onPageHide(): void {
    flushPendingSave();
  }

  function attachPersistenceListeners(): void {
    if (listenersAttached || typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    listenersAttached = true;
  }

  function detachPersistenceListeners(): void {
    if (!listenersAttached || typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pagehide', onPageHide);
    listenersAttached = false;
  }

  function init(customStorage?: Storage): void {
    if (customStorage) storageRef = customStorage;
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    storeError.value = '';
    isHydrating = true;
    try {
      const loaded = storageRef ? loadFromStorage(storageRef) : null;
      if (loaded) {
        objects.value = loaded.objects;
        currentId.value = loaded.currentId || (loaded.objects[0] ? loaded.objects[0].id : '');
        options.value = loaded.options;
        ui.value = loaded.ui;
      } else {
        objects.value = [];
        currentId.value = '';
        options.value = Object.assign({}, engine.DEFAULT_OPTIONS);
        ui.value = defaultUi();
      }
      initialized.value = true;
    } finally {
      isHydrating = false;
    }
    attachPersistenceListeners();
  }

  // Автосохранение с задержкой при любых изменениях состояния.
  // flush: 'sync' гарантирует, что отложенная запись успеет попасть в flushPendingSave
  // даже при немедленном сворачивании страницы (visibilitychange / pagehide).
  watch(
    [objects, currentId, options, ui],
    () => {
      if (!initialized.value || isHydrating) return;
      scheduleSave();
    },
    { deep: true, flush: 'sync' },
  );

  // ---------- Действия с объектами ----------

  function getObjectById(id: string): InspectionObject | null {
    return objects.value.find((o) => o.id === id) || null;
  }

  function selectObject(id: string): void {
    if (objects.value.some((o) => o.id === id)) {
      currentId.value = id;
    }
  }

  function createObject(): InspectionObject {
    const inspector = formatInspectorLine(profile.value);
    const obj = blankObject(inspector);
    objects.value.unshift(obj);
    currentId.value = obj.id;
    return objects.value[0];
  }

  function openExample(key: string): InspectionObject | null {
    const def = presets.EXAMPLES[key];
    if (!def) return null;
    const existing = objects.value.find((o) => o.example === key);
    if (existing) {
      currentId.value = existing.id;
      return existing;
    }
    const obj = adoptObject(def.build(), false);
    obj.example = key;
    const inspector = formatInspectorLine(profile.value);
    if (inspector && !obj.building.inspector) {
      obj.building.inspector = inspector;
    }
    objects.value.unshift(obj);
    currentId.value = obj.id;
    return objects.value[0];
  }

  function deleteObject(id: string): { removed: InspectionObject; index: number } | null {
    const index = objects.value.findIndex((o) => o.id === id);
    if (index < 0) return null;
    const removed = objects.value.splice(index, 1)[0];
    if (currentId.value === id) {
      const next = objects.value[Math.min(index, objects.value.length - 1)];
      currentId.value = next ? next.id : '';
    }
    return { removed, index };
  }

  function restoreObject(obj: InspectionObject, index: number): void {
    const targetIndex = Math.max(0, Math.min(index, objects.value.length));
    objects.value.splice(targetIndex, 0, obj);
    currentId.value = obj.id;
  }

  function setBuildingKind(objectId: string, kind: BuildingKind): void {
    const obj = getObjectById(objectId);
    if (!obj) return;
    obj.building.kind = kind;
  }

  // ---------- Этажи ----------

  function getFloorById(objectId: string, floorId: string): FloorData | null {
    const obj = getObjectById(objectId);
    if (!obj) return null;
    return obj.floors.find((f) => f.id === floorId) || null;
  }

  function nextFloorNumber(obj: InspectionObject): number {
    let max = 0;
    for (const f of obj.floors) {
      const m = /^(\d+)/.exec(f.name || '');
      if (m) max = Math.max(max, parseInt(m[1], 10));
    }
    return Math.max(max, obj.floors.length) + 1;
  }

  function defaultPurposeForObject(obj: InspectionObject): string {
    const def = presets.BUILDING_KINDS.find((k) => k.id === obj.building.kind);
    return def ? def.purpose : 'office';
  }

  function addFloor(objectId: string): FloorData | null {
    const obj = getObjectById(objectId);
    if (!obj) return null;
    const floor = newFloor(nextFloorNumber(obj), defaultPurposeForObject(obj));
    obj.floors.push(floor);
    return obj.floors[obj.floors.length - 1];
  }

  function deleteFloor(
    objectId: string,
    floorId: string,
  ): { removed: FloorData; index: number } | null {
    const obj = getObjectById(objectId);
    if (!obj || obj.floors.length <= 1) return null;
    const index = obj.floors.findIndex((f) => f.id === floorId);
    if (index < 0) return null;
    const removed = obj.floors.splice(index, 1)[0];
    return { removed, index };
  }

  function restoreFloor(objectId: string, floor: FloorData, index: number): void {
    const obj = getObjectById(objectId);
    if (!obj) return;
    const targetIndex = Math.max(0, Math.min(index, obj.floors.length));
    obj.floors.splice(targetIndex, 0, floor);
  }

  // ---------- Помещения ----------

  function addRoom(objectId: string, floorId: string, purpose?: string): RoomData | null {
    const obj = getObjectById(objectId);
    if (!obj) return null;
    const floor = obj.floors.find((f) => f.id === floorId);
    if (!floor) return null;
    const room = newRoom(purpose || defaultPurposeForObject(obj));
    floor.rooms.push(room);
    return floor.rooms[floor.rooms.length - 1];
  }

  function deleteRoom(
    objectId: string,
    floorId: string,
    roomId: string,
  ): { removed: RoomData; index: number } | null {
    const floor = getFloorById(objectId, floorId);
    if (!floor) return null;
    const index = floor.rooms.findIndex((r) => r.id === roomId);
    if (index < 0) return null;
    const removed = floor.rooms.splice(index, 1)[0];
    return { removed, index };
  }

  function restoreRoom(objectId: string, floorId: string, room: RoomData, index: number): void {
    const floor = getFloorById(objectId, floorId);
    if (!floor) return;
    const targetIndex = Math.max(0, Math.min(index, floor.rooms.length));
    floor.rooms.splice(targetIndex, 0, room);
  }

  // ---------- Настройки и профиль ----------

  function setLocale(next: AppLocale): void {
    ui.value.locale = next === 'kk' ? 'kk' : 'ru';
  }

  function updateProfile(patch: Partial<InspectorProfile>): void {
    const current = profile.value;
    ui.value.profile = {
      name: patch.name !== undefined ? patch.name : current.name,
      position: patch.position !== undefined ? patch.position : current.position,
      department: patch.department !== undefined ? patch.department : current.department,
    };
  }

  return {
    objects,
    currentId,
    currentObject,
    options,
    ui,
    locale,
    profile,
    storeError,
    initialized,
    init,
    saveNow,
    scheduleSave,
    flushPendingSave,
    hasPendingSave,
    attachPersistenceListeners,
    detachPersistenceListeners,
    getObjectById,
    selectObject,
    createObject,
    openExample,
    deleteObject,
    restoreObject,
    setBuildingKind,
    getFloorById,
    addFloor,
    deleteFloor,
    restoreFloor,
    addRoom,
    deleteRoom,
    restoreRoom,
    setLocale,
    updateProfile,
  };
});
