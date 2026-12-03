import { describe, expect, it } from 'vitest';
import { isReactive, reactive } from 'vue';
import {
  adoptBlueprint,
  adoptObject,
  adoptPlan,
  blankObject,
  newFloor,
  newRoom,
  uid,
} from './adopt';

describe('приведение данных (adopt)', () => {
  it('uid выдаёт разные значения с заданным префиксом', () => {
    const a = uid('r');
    const b = uid('r');
    expect(a).not.toBe(b);
    expect(a.startsWith('r')).toBe(true);
  });

  it('newRoom и newFloor создают помещение и этаж с нужным назначением', () => {
    const room = newRoom('corridor');
    expect(room.purpose).toBe('corridor');
    expect(room.id).toMatch(/^r/);
    const floor = newFloor(3, 'office');
    expect(floor.name).toBe('3 этаж');
    expect(floor.rooms).toHaveLength(1);
    expect(floor.blueprint).toBeNull();
    expect(floor.plan.ext).toEqual([]);
  });

  it('blankObject подставляет инспектора и общественное здание', () => {
    const obj = blankObject('Иванов И. И.');
    expect(obj.building.inspector).toBe('Иванов И. И.');
    expect(obj.building.kind).toBe('public');
    expect(obj.floors).toHaveLength(1);
  });

  it('adoptObject сохраняет id при preserveIds и выдаёт новые без него', () => {
    const src = {
      id: 'o1',
      building: { name: 'X', kind: 'warehouse' },
      floors: [{ id: 'f1', name: 'Подвал', rooms: [{ id: 'r1', purpose: 'office', area: 10 }] }],
    };
    const kept = adoptObject(src, true);
    expect(kept.id).toBe('o1');
    expect(kept.floors[0].id).toBe('f1');
    expect(kept.floors[0].rooms[0].id).toBe('r1');
    expect(kept.building.kind).toBe('warehouse');

    const fresh = adoptObject(src, false);
    expect(fresh.id).not.toBe('o1');
    expect(fresh.floors[0].id).not.toBe('f1');
    expect(fresh.floors[0].rooms[0].id).not.toBe('r1');
  });

  it('adoptObject разводит повторяющиеся id помещений и чинит неизвестный вид здания', () => {
    const obj = adoptObject(
      {
        building: { kind: 'unknown' },
        floors: [
          {
            rooms: [
              { id: 'dup', purpose: 'office' },
              { id: 'dup', purpose: 'office' },
            ],
          },
        ],
      },
      true,
    );
    expect(obj.building.kind).toBe('public');
    const ids = obj.floors[0].rooms.map((r) => r.id);
    expect(new Set(ids).size).toBe(2);
  });

  it('adoptPlan переносит позиции и знаки на новые id помещений и ограничивает координаты', () => {
    const plan = adoptPlan(
      {
        open: true,
        pos: { 'old:0': [1, 2], 'gone:0': [5, 5] },
        ext: [
          { id: 'e1', k: 'old:0', u: 2, v: -1, t: 'op', code: 'ОП-5' },
          { id: 'e2', k: 'gone:1', u: 0.5, v: 0.5, t: 'op', code: '' },
        ],
      },
      { old: 'new' },
    );
    expect(plan.open).toBe(true);
    expect(plan.pos).toEqual({ 'new:0': [1, 2] });
    expect(plan.ext).toHaveLength(1);
    expect(plan.ext[0].k).toBe('new:0');
    expect(plan.ext[0].u).toBe(1);
    expect(plan.ext[0].v).toBe(0);
  });

  it('adoptBlueprint отбрасывает неверные данные и не делает контуры реактивными', () => {
    expect(adoptBlueprint(null)).toBeNull();
    expect(adoptBlueprint({ scale: 0, rooms: [] })).toBeNull();
    const bp = adoptBlueprint({
      img: 'k',
      w: 10,
      h: 10,
      scale: 2,
      rooms: [
        {
          id: 1,
          poly: [
            [0, 0],
            [1, 0],
            [1, 1],
          ],
          bbox: [0, 0, 1, 1],
          lx: 0,
          ly: 0,
        },
        { id: 2, poly: [[0, 0]], bbox: [0, 0, 1, 1] },
      ],
    });
    expect(bp).not.toBeNull();
    expect(bp?.rooms).toHaveLength(1);
    // Крупные контуры не обходятся глубоким наблюдателем автосохранения
    const holder = reactive({ blueprint: bp });
    expect(isReactive(holder.blueprint)).toBe(false);
  });
});
