import norms from '../../../js/norms.js';
import signs from '../../../js/signs.js';
import engine from '../../../js/engine.js';
import presets from '../../../js/presets.js';
import plan from '../../../js/plan.js';
import library from '../../../js/library.js';
import report from '../../../js/report.js';
import share from '../../../js/share.js';
import vision from '../../../js/vision.js';

import type {
  AuditResult,
  CalcInput,
  CalcOptions,
  CalcResult,
  CalcTotal,
  FloorData,
  InspectionObject,
  RoomData,
  SignType,
} from './types';

export * from './types';

export { norms, signs, engine, presets, plan, library, report, share, vision };

// Системный шрифт для букв на знаках ГОСТ (П, У).
export const UI_SIGN_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

// Разбор десятичного числа из текстового поля: принимает запятую и точку.
export function parseDecimalInput(raw: string | number | null | undefined): number {
  if (raw === null || raw === undefined || raw === '') return 0;
  const normalized = String(raw).trim().replace(/\s+/g, '').replace(',', '.');
  if (!/^\d*\.?\d+$/.test(normalized)) return 0;
  const n = Number(normalized);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// Форматирование десятичного числа с запятой (docs/style.md).
export function formatNumber(value: number | string): string {
  return engine.fmt(value);
}

// Подготавливает данные объекта для передачи в engine.calculate и plan.audit:
// подставляет fallbackName из справочника назначений без изменения исходного объекта.
export function prepareCalculationInput(obj: InspectionObject): CalcInput {
  return {
    building: obj.building,
    floors: obj.floors.map((floor) => ({
      ...floor,
      rooms: floor.rooms.map((room) => ({
        ...room,
        fallbackName: presets.shortName(room.purpose),
      })),
    })),
  };
}

export function calculateObject(
  obj: InspectionObject,
  options?: Partial<CalcOptions>,
): CalcResult {
  return engine.calculate(prepareCalculationInput(obj), options);
}

export function auditObject(
  obj: InspectionObject,
  calcResult?: CalcResult,
  options?: Partial<CalcOptions>,
): { result: CalcResult; audit: AuditResult } {
  const result = calcResult || calculateObject(obj, options);
  const audit = plan.audit(prepareCalculationInput(obj), result);
  return { result, audit };
}

export interface ObjectVerdict {
  status: 'none' | 'ok' | 'bad';
  violationCount: number;
  roomsCount: number;
  totalArea: number;
  extTotal: number;
}

// Вычисляет сводку и статус соответствия для карточки объекта в списке.
export function computeObjectVerdict(
  obj: InspectionObject,
  options?: Partial<CalcOptions>,
): ObjectVerdict {
  const { result, audit } = auditObject(obj, undefined, options);
  const badFindings = audit.findings.filter((f) => f.level === 'bad');
  let status: 'none' | 'ok' | 'bad' = 'none';
  if (badFindings.length > 0 || (result.check && !result.check.ok)) {
    status = 'bad';
  } else if (result.check && result.check.ok) {
    status = 'ok';
  }
  let roomsCount = 0;
  let totalArea = 0;
  for (const floor of obj.floors) {
    for (const room of floor.rooms) {
      const area = parseDecimalInput(room.area);
      const cnt = engine.countOf(room);
      if (area > 0 || room.t5) {
        roomsCount += cnt;
        totalArea += area * cnt;
      }
    }
  }
  return {
    status,
    violationCount: badFindings.length,
    roomsCount,
    totalArea,
    extTotal: result.summary.portable + result.summary.wheeled,
  };
}

export function totalSignType(total: CalcTotal): SignType {
  if (total.kind === 'shield') return 'post';
  if (total.agent === 'powder') return 'op';
  if (total.agent === 'co2') return 'ou';
  return 'x';
}

export function totalSignIcon(total: CalcTotal, size = 28): string {
  return signs.icon(totalSignType(total), size, UI_SIGN_FONT);
}

export function roomNeedsArea(room: Pick<RoomData, 't5'>): boolean {
  if (!room.t5) return true;
  const entry = norms.TABLE5[room.t5];
  if (!entry) return true;
  return entry.basis === 'per100' || entry.basis === 'upTo100';
}

export function floorRoomCount(floor: FloorData): number {
  let total = 0;
  for (const room of floor.rooms) {
    total += engine.countOf(room);
  }
  return total;
}

export function floorTotalArea(floor: FloorData): number {
  let total = 0;
  for (const room of floor.rooms) {
    total += parseDecimalInput(room.area) * engine.countOf(room);
  }
  return total;
}

export function formatIsoDate(value: string): string {
  return report.formatDate(value);
}
