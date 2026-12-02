import { expect, it } from 'vitest';
import { BEAUTY_PRESETS } from '../src/core/beauty';
import { DEFAULT_PREFERENCES, parsePreferences, serializePreferences } from '../src/core/preferences';

const requested = { smoothing: 100, brightness: 38, warmth: -43,
  contrast: -29, saturation: -5, tint: 20, shadows: 100, highlights: 29 };

it('starts with all eight requested skin-tone values and restores them when no settings can be read', () => {
  expect(parsePreferences(null).value.beauty).toEqual(requested);
  expect(parsePreferences('{bad').value.beauty).toEqual(requested);
});

it('preserves saved values, original natural/off presets and nose preferences', () => {
  const customized = { ...DEFAULT_PREFERENCES, beauty: { ...requested, brightness: -9 } };
  expect(parsePreferences(serializePreferences(customized)).value).toEqual(customized);
  expect(BEAUTY_PRESETS.natural.brightness).toBe(12);
  expect(Object.values(BEAUTY_PRESETS.off).every(value => value === 0)).toBe(true);
});
