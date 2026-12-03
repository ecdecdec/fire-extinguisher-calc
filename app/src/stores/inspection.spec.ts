import { nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import {
  OLD_STORE_KEY_BASE,
  STORE_KEY_BASE,
  loadFromStorage,
  useInspectionStore,
} from './inspection';
import { adoptObject } from './adopt';

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.has(key) ? data.get(key) || null : null;
    },
    key(index: number) {
      return Array.from(data.keys())[index] || null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, String(value));
    },
  };
}

describe('хранилище объектов (Pinia + localStorage)', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.useFakeTimers();
  });

  afterEach(() => {
    const store = useInspectionStore();
    store.$dispose();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('читает существующий формат firecalc.store.v2 без потери данных и идентификаторов', () => {
    const rawV2 = {
      version: 2,
      currentId: 'obj-1',
      options: {
        rounding: 'block',
        poolSmallRooms: false,
        onlyPowderAndCO2: true,
        wheeled: true,
        floorMinAll: true,
      },
      ui: {
        steps: true,
        step: 0.8,
        locale: 'kk',
        profile: {
          name: 'Сериков А. Б.',
          position: 'Старший инженер',
          department: 'УЧС района',
        },
      },
      objects: [
        {
          id: 'obj-1',
          example: '',
          building: {
            name: 'Школа № 12',
            address: 'ул. Абая, 5',
            owner: 'ГУ Школа',
            inspector: 'Сериков А. Б.',
            date: '2026-10-01',
            kind: 'public',
            autoSuppressionAll: true,
          },
          floors: [
            {
              id: 'fl-1',
              name: '1 этаж',
              installedOP: 4,
              installedOU: 1,
              rooms: [
                {
                  id: 'rm-1',
                  name: 'Кабинет 101',
                  purpose: 'office',
                  area: 48.5,
                  count: 2,
                  category: 'PUB',
                  classes: ['A', 'E'],
                  sensitive: false,
                  autoSuppression: false,
                },
              ],
              plan: {
                open: true,
                view: 'fact',
                pos: { 'rm-1:0': [1.5, 2.5] },
                ext: [{ id: 'e1', k: 'rm-1:0', u: 0.25, v: 0.75, t: 'op', code: 'ОП-5' }],
              },
            },
          ],
        },
      ],
    };

    const storage = createMemoryStorage({
      [STORE_KEY_BASE]: JSON.stringify(rawV2),
    });

    const store = useInspectionStore();
    store.init(storage);

    expect(store.objects).toHaveLength(1);
    expect(store.currentId).toBe('obj-1');
    expect(store.objects[0].building.name).toBe('Школа № 12');
    expect(store.objects[0].building.autoSuppressionAll).toBe(true);
    expect(store.objects[0].floors[0].id).toBe('fl-1');
    expect(store.objects[0].floors[0].rooms[0].id).toBe('rm-1');
    expect(store.objects[0].floors[0].plan.pos).toEqual({ 'rm-1:0': [1.5, 2.5] });
    expect(store.objects[0].floors[0].plan.ext).toHaveLength(1);
    expect(store.options.rounding).toBe('block');
    expect(store.locale).toBe('kk');
    expect(store.profile.name).toBe('Сериков А. Б.');
  });

  it('переносит старый формат firecalc.state.v1, поле units у гаражей и неизвестные назначения', () => {
    const legacyV1 = {
      building: { name: 'Гаражный кооператив', kind: 'industrial' },
      options: { rounding: 'block' },
      floors: [
        {
          name: '1 этаж',
          rooms: [
            {
              id: 'old-r1',
              name: 'Боксы',
              purpose: 't5_garage',
              t5: 'garage_box',
              units: 6,
            },
            {
              id: 'old-r2',
              name: 'Старое помещение',
              purpose: 'removed_purpose_id',
              area: 120,
              count: 1,
            },
          ],
          plan: {
            open: false,
            pos: { 'old-r2:0': [3, 4] },
            ext: [{ k: 'old-r2:0', u: 0.5, v: 0.5, t: 'op' }],
          },
        },
      ],
    };

    const storage = createMemoryStorage({
      [OLD_STORE_KEY_BASE]: JSON.stringify(legacyV1),
    });

    const loaded = loadFromStorage(storage);
    expect(loaded).not.toBeNull();
    expect(loaded!.objects).toHaveLength(1);
    const obj = loaded!.objects[0];
    expect(obj.building.name).toBe('Гаражный кооператив');
    expect(obj.building.kind).toBe('industrial');
    expect(loaded!.options.rounding).toBe('block');

    const rooms = obj.floors[0].rooms;
    expect(rooms[0].count).toBe(6);
    expect(rooms[1].purpose).toBe('custom');
    expect(obj.floors[0].plan.pos).toEqual({ [rooms[1].id + ':0']: [3, 4] });
    expect(obj.floors[0].plan.ext[0].k).toBe(rooms[1].id + ':0');
  });

  it('сохраняет копию повреждённых данных в .bad при ошибке JSON', () => {
    const storage = createMemoryStorage({
      [STORE_KEY_BASE]: '{broken json',
    });

    const store = useInspectionStore();
    store.init(storage);

    expect(store.objects).toEqual([]);
    expect(storage.getItem(STORE_KEY_BASE + '.bad')).toBe('{broken json');
  });

  it('откладывает сохранение на 250 мс и сбрасывает буфер на visibilitychange и pagehide', async () => {
    const storage = createMemoryStorage();
    const store = useInspectionStore();
    store.init(storage);

    const created = store.createObject();
    created.building.name = 'Объект 1';
    await nextTick();

    expect(storage.getItem(STORE_KEY_BASE)).toBeNull();

    vi.advanceTimersByTime(249);
    expect(storage.getItem(STORE_KEY_BASE)).toBeNull();

    vi.advanceTimersByTime(1);
    const saved1 = JSON.parse(storage.getItem(STORE_KEY_BASE) || '{}');
    expect(saved1.version).toBe(2);
    expect(saved1.objects[0].building.name).toBe('Объект 1');

    // Сброс на visibilitychange (hidden) до истечения таймера
    created.building.name = 'Объект после сворачивания';
    await nextTick();
    expect(JSON.parse(storage.getItem(STORE_KEY_BASE) || '{}').objects[0].building.name).toBe(
      'Объект 1',
    );
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });
    document.dispatchEvent(new Event('visibilitychange'));
    const saved2 = JSON.parse(storage.getItem(STORE_KEY_BASE) || '{}');
    expect(saved2.objects[0].building.name).toBe('Объект после сворачивания');

    // Сброс на pagehide до истечения таймера
    created.building.address = 'г. Алматы, ул. Сатпаева, 10';
    await nextTick();
    window.dispatchEvent(new Event('pagehide'));
    const saved3 = JSON.parse(storage.getItem(STORE_KEY_BASE) || '{}');
    expect(saved3.objects[0].building.address).toBe('г. Алматы, ул. Сатпаева, 10');
  });

  it('при пустом списке объектов в новом ключе читает старый ключ v1, как js/app.js', () => {
    const storage = createMemoryStorage({
      [STORE_KEY_BASE]: JSON.stringify({
        version: 2,
        objects: [],
        currentId: '',
        ui: { locale: 'kk' },
      }),
      [OLD_STORE_KEY_BASE]: JSON.stringify({ building: { name: 'Из старого ключа' }, floors: [] }),
    });
    const loaded = loadFromStorage(storage);
    expect(loaded).not.toBeNull();
    expect(loaded!.objects).toHaveLength(1);
    expect(loaded!.objects[0].building.name).toBe('Из старого ключа');
    expect(loaded!.ui.locale).toBe('kk');
  });

  it('пустой список объектов без старого ключа сохраняет язык и профиль', () => {
    const storage = createMemoryStorage({
      [STORE_KEY_BASE]: JSON.stringify({ version: 2, objects: [], ui: { locale: 'kk' } }),
    });
    const loaded = loadFromStorage(storage);
    expect(loaded).not.toBeNull();
    expect(loaded!.objects).toHaveLength(0);
    expect(loaded!.ui.locale).toBe('kk');
  });

  it('геттер profile не меняет состояние, даже если профиля нет', () => {
    const store = useInspectionStore();
    store.init(createMemoryStorage());
    (store.ui as unknown as { profile?: unknown }).profile = undefined;
    expect(store.profile.name).toBe('');
    expect((store.ui as unknown as { profile?: unknown }).profile).toBeUndefined();
  });

  it('устанавливает постоянную ошибку при сбое записи в хранилище', () => {
    const storage = createMemoryStorage();
    storage.setItem = () => {
      throw new Error('QuotaExceededError');
    };

    const store = useInspectionStore();
    store.init(storage);
    store.createObject();

    const ok = store.saveNow();
    expect(ok).toBe(false);
    expect(store.storeError).toBe('app.storageError');
  });

  it('подставляет профиль инспектора в новые объекты и поддерживает отмену удаления', () => {
    const storage = createMemoryStorage();
    const store = useInspectionStore();
    store.init(storage);

    store.updateProfile({
      name: 'Иванов И. И.',
      position: 'Инженер',
      department: 'УЧС района',
    });

    const obj = store.createObject();
    expect(obj.building.inspector).toBe('Иванов И. И., Инженер, УЧС района');

    const floor = store.addFloor(obj.id);
    expect(floor).not.toBeNull();
    expect(obj.floors).toHaveLength(2);

    const removedFloor = store.deleteFloor(obj.id, floor!.id);
    expect(obj.floors).toHaveLength(1);
    store.restoreFloor(obj.id, removedFloor!.removed, removedFloor!.index);
    expect(obj.floors).toHaveLength(2);

    const removedObj = store.deleteObject(obj.id);
    expect(store.objects).toHaveLength(0);
    store.restoreObject(removedObj!.removed, removedObj!.index);
    expect(store.objects).toHaveLength(1);
    expect(store.currentId).toBe(obj.id);
  });

  it('корректно нормализует пустой объект в adoptObject', () => {
    const adopted = adoptObject({}, false);
    expect(adopted.building.kind).toBe('public');
    expect(adopted.floors).toHaveLength(1);
    expect(adopted.floors[0].rooms).toHaveLength(1);
  });
});
