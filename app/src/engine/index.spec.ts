import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { calculateObject, engine, parseDecimalInput, presets } from './index';
import { adoptObject } from '@/stores/adopt';

const nodeRequire = createRequire(import.meta.url);
const rawEngine = nodeRequire('../../../js/engine.js');
const rawPresets = nodeRequire('../../../js/presets.js');

describe('обёртка расчётного ядра (engine)', () => {
  it('даёт те же итоги, что js/engine.js, для каждого примера из js/presets.js', () => {
    const keys = Object.keys(rawPresets.EXAMPLES);
    expect(keys.length).toBeGreaterThanOrEqual(2);

    for (const key of keys) {
      const builtRaw = rawPresets.EXAMPLES[key].build();
      const rawResult = rawEngine.calculate(builtRaw, rawEngine.DEFAULT_OPTIONS);

      const adopted = adoptObject(presets.EXAMPLES[key].build(), false);
      const wrappedResult = calculateObject(adopted, engine.DEFAULT_OPTIONS);

      expect(wrappedResult.totals).toEqual(rawResult.totals);
      expect(wrappedResult.summary).toEqual(rawResult.summary);
      expect(wrappedResult.check).toEqual(rawResult.check);
    }
  });

  it('фиксирует ожидаемые итоги каждого примера (числа получены из js/engine.js)', () => {
    const expected: Record<string, { totals: [string, number][]; portable: number }> = {
      business: {
        totals: [
          ['ОП-5', 6],
          ['ОУ-3', 1],
        ],
        portable: 7,
      },
      factory: {
        totals: [
          ['ОП-5', 19],
          ['ОУ-2', 3],
          ['ОП-10', 2],
          ['ОУ-3', 1],
          ['ОП-100', 5],
        ],
        portable: 25,
      },
    };
    expect(Object.keys(presets.EXAMPLES).sort()).toEqual(Object.keys(expected).sort());
    for (const key of Object.keys(expected)) {
      const adopted = adoptObject(presets.EXAMPLES[key].build(), false);
      const res = calculateObject(adopted, engine.DEFAULT_OPTIONS);
      expect(res.totals.map((t) => [t.code, t.count])).toEqual(expected[key].totals);
      expect(res.summary.portable).toBe(expected[key].portable);
    }
  });

  it('считает пример business точно: 6 × ОП-5 и 1 × ОУ-3', () => {
    const adopted = adoptObject(presets.EXAMPLES.business.build(), false);
    const res = calculateObject(adopted, engine.DEFAULT_OPTIONS);
    const byCode = Object.fromEntries(res.totals.map((t) => [t.code, t.count]));

    expect(byCode['ОП-5']).toBe(6);
    expect(byCode['ОУ-3']).toBe(1);
    expect(res.summary.portable).toBe(7);
  });

  it('разбирает десятичные числа с запятой и точкой', () => {
    expect(parseDecimalInput('24,5')).toBe(24.5);
    expect(parseDecimalInput('24.5')).toBe(24.5);
    expect(parseDecimalInput(' 1 200,75 ')).toBe(1200.75);
    expect(parseDecimalInput(',5')).toBe(0.5);
    expect(parseDecimalInput('.5')).toBe(0.5);
    expect(parseDecimalInput('450')).toBe(450);
    expect(parseDecimalInput('0')).toBe(0);
    expect(parseDecimalInput('-10')).toBe(0);
    expect(parseDecimalInput('abc')).toBe(0);
    expect(parseDecimalInput('')).toBe(0);
    expect(parseDecimalInput(null)).toBe(0);
  });
});
