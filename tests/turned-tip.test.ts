import { expect, it } from 'vitest';
import sample from './fixtures/synthetic-landmarks.json';
import { evaluateFace, inverseWarp, ZERO } from '../src/core/geometry';

const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -50, 1];

it('살짝 돌린 얼굴에서 코끝 상하는 실제 코끝을 중심으로, 반대쪽은 더 좁게 움직인다', () => {
  // About 20° of turn moves the projected tip off the nasion–subnasale midline.
  const t = .25, profile = { turn: 0, tip: { x: t, y: .3 } };
  const lift = (x: number, amount: number) => inverseWarp({ x, y: .3 }, { ...ZERO, tip: amount }, profile).y - .3;
  for (const amount of [-100, 100]) {
    // The tip itself moves fully; a frontal-like nose is unchanged.
    expect(Math.abs(lift(t, amount))).toBeGreaterThan(Math.abs(lift(t - .2, amount)));
    // The foreshortened far nostril moves less than the same image distance on the near side.
    expect(Math.abs(lift(t + .2, amount))).toBeLessThan(Math.abs(lift(t - .2, amount)));
    // The field fades to nothing at the nose edge instead of stopping at a seam.
    expect(Math.abs(lift(.949, amount))).toBeLessThan(1e-4);
    expect(Math.abs(lift(-.949, amount))).toBeLessThan(1e-4);
  }
});

it('정면 판정 프레임도 현재 영상의 코끝 위치를 전달한다', () => {
  const points = sample.points.map(p => ({ ...p }));
  const base = evaluateFace([points], [identity], 1254, 1254).frame!;
  points[1] = { ...points[1], x: points[1].x + .01 };
  const shifted = evaluateFace([points], [identity], 1254, 1254).frame!;
  expect(base.profile?.turn).toBe(0);
  expect(shifted.profile!.tip.x - base.profile!.tip.x).toBeCloseTo(.01 * 1254 / shifted.width, 6);
});
