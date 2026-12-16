import { expect, it } from 'vitest';
import sample from './fixtures/synthetic-landmarks.json';
import { evaluateFace, inverseWarp, ZERO } from '../src/core/geometry';

const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -50, 1];

it('살짝 돌린 얼굴에서 코끝 상하는 실제 코끝을 중심으로 좌우 대칭으로 움직인다', () => {
  // About 20° of turn moves the projected tip off the nasion–subnasale midline.
  const profile = { turn: 0, tip: { x: .25, y: .3 } };
  for (const amount of [-100, 100]) {
    const left = { x: profile.tip.x - .2, y: .3 }, right = { x: profile.tip.x + .2, y: .3 };
    const dyLeft = inverseWarp(left, { ...ZERO, tip: amount }, profile).y - left.y;
    const dyRight = inverseWarp(right, { ...ZERO, tip: amount }, profile).y - right.y;
    expect(Math.abs(dyLeft)).toBeGreaterThan(0);
    expect(dyLeft).toBeCloseTo(dyRight, 10);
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
