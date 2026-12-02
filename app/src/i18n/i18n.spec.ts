import { describe, expect, it } from 'vitest';
import ru from './ru';
import kk from './kk';

function collectLeafKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  const keys: string[] = [];
  for (const key of Object.keys(obj)) {
    const full = prefix ? prefix + '.' + key : key;
    const val = obj[key];
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      keys.push(...collectLeafKeys(val as Record<string, unknown>, full));
    } else {
      keys.push(full);
    }
  }
  return keys.sort();
}

function collectLeafValues(obj: Record<string, unknown>): string[] {
  const values: string[] = [];
  for (const key of Object.keys(obj)) {
    const val = obj[key];
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      values.push(...collectLeafValues(val as Record<string, unknown>));
    } else if (typeof val === 'string') {
      values.push(val);
    }
  }
  return values;
}

describe('локализация (ru и kk)', () => {
  it('имеет одинаковый набор ключей в ru и kk', () => {
    const ruKeys = collectLeafKeys(ru as unknown as Record<string, unknown>);
    const kkKeys = collectLeafKeys(kk as unknown as Record<string, unknown>);

    expect(ruKeys.length).toBeGreaterThan(50);
    expect(kkKeys).toEqual(ruKeys);
  });

  it('не содержит пустых строк, длинного тире и средней точки', () => {
    const allStrings = [
      ...collectLeafValues(ru as unknown as Record<string, unknown>),
      ...collectLeafValues(kk as unknown as Record<string, unknown>),
    ];

    for (const s of allStrings) {
      expect(s.trim().length).toBeGreaterThan(0);
      expect(s.includes('\u2014')).toBe(false);
      expect(s.includes('\u00B7')).toBe(false);
    }
  });
});
