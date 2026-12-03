import { defineStore } from 'pinia';
import { ref, computed, watch, onScopeDispose } from 'vue';
import {
  engine,
  presets,
  type AppLocale,
  type BuildingKind,
  type CalcOptions,
  type FloorData,
  type InspectionObject,
  type InspectorProfile,
  type PersistedStoreV2,
  type RoomData,
  type StoreUiState,
} from '@/engine';
import { adoptObject, blankObject, newFloor, newRoom } from './adopt';

export const STORE_KEY_BASE = 'firecalc.store.v2';
export const OLD_STORE_KEY_BASE = 'firecalc.state.v1';
const DEFAULT_STEP = 0.75;
const SAVE_DEBOUNCE_MS = 250;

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
    let v2Empty: LoadedStoreData | null = null;
    const raw = storage.getItem(storeKey);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed && Array.isArray(parsed.objects)) {
        const objects = parsed.objects.map((o) => adoptObject(o as Record<string, unknown>, true));
        const loaded: LoadedStoreData = {
          objects,
          currentId: typeof parsed.currentId === 'string' ? parsed.currentId : '',
          options: Object.assign(
            {},
            engine.DEFAULT_OPTIONS,
            (parsed.options as Partial<CalcOptions>) || {},
          ),
          ui: adoptUi(parsed.ui),
        };
        if (objects.length > 0) return loaded;
        // Пустой список не считается данными: как в js/app.js, дальше смотрим старый ключ.
        // Язык и профиль из нового ключа при этом сохраняются.
        v2Empty = loaded;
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
        ui: v2Empty ? v2Empty.ui : defaultUi(),
      };
    }
    if (v2Empty) return v2Empty;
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

  const profile = computed<InspectorProfile>(
    () => ui.value.profile || { name: '', position: '', department: '' },
  );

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

  // Слушатели снимаются вместе с хранилищем (store.$dispose(), тесты).
  onScopeDispose(detachPersistenceListeners);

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
  // Наблюдатель глубокий, но срабатывает один раз за тик (не на каждое присваивание),
  // а крупные картинки плана (blueprint) помечены markRaw и в обход не попадают.
  // Событие visibilitychange или pagehide приходит отдельной задачей, после сброса очереди
  // наблюдателей, поэтому отложенная запись успевает попасть в flushPendingSave.
  watch(
    [objects, currentId, options, ui],
    () => {
      if (!initialized.value || isHydrating) return;
      scheduleSave();
    },
    { deep: true },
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
    attachPersistenceListeners,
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
