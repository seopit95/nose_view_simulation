import { expect, it } from 'vitest';
import { sliderResponse } from '../src/core/adjustments';

it('작은 슬라이더 이동도 크게 반응하고 최대치와 0, 부호는 그대로 유지한다', () => {
  expect(sliderResponse(0)).toBe(0);
  expect(sliderResponse(100)).toBe(1);
  expect(sliderResponse(-100)).toBe(-1);
  expect(sliderResponse(20)).toBeCloseTo(.488, 3);
  expect(sliderResponse(-20)).toBeCloseTo(-.488, 3);
  for (let v = 0; v < 100; v++) {
    expect(sliderResponse(v + 1)).toBeGreaterThan(sliderResponse(v));
    expect(sliderResponse(v)).toBeGreaterThanOrEqual(v / 100);
  }
});
