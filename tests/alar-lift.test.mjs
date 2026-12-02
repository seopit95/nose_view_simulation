import { it, expect } from 'vitest';
import { consultationPreview, evaluateFace, inverseWarp } from '../src/core/geometry';
import { projectedFace } from './fixtures/continuous-pose.mjs';

const mixed = { width: -65, tip: 40, bridge: 55, columella: -80, nostrilWidth: 75,
  nostrilExposure: 60, tipSize: -70, projection: 50 };

function fixture(yaw, fault) {
  const pose = projectedFace(yaw, fault);
  const args = [pose.faces, [pose.matrix], 960, 960];
  const f = consultationPreview(evaluateFace(...args), evaluateFace(...args, 'filter')).frame;
  const at = id => {
    const dx = pose.faces[0][id].x * 960 - f.center.x, dy = pose.faces[0][id].y * 960 - f.center.y;
    return { x: (dx*f.axis.x + dy*f.axis.y)/f.width, y: (-dx*f.axis.y + dy*f.axis.x)/f.height };
  };
  const warp = (p, controls) => inverseWarp(p, controls, f.profile, f.regions);
  return { at, warp, f, near: pose.near };
}

it('lifts and lowers the visible wing and floor relative to their own neutral pose and sliders', () => {
  for (let yaw = -45; yaw <= 45; yaw += 3) {
    const { at, warp, f, near } = fixture(yaw);
    for (const other of [{}, mixed]) for (const amount of [-100, 100]) {
      for (const side of yaw ? [near] : [0,1]) {
        for (const id of side ? [294, 327, 326] : [64, 98, 97]) {
          const p = at(id);
          const effect = (warp(p, { ...other, alarLift: amount }).y - warp(p, other).y) * f.height;
          expect(effect * Math.sign(amount), JSON.stringify({ yaw, id, amount, other })).toBeGreaterThan(.5);
        }
      }
      for (const p of [at(5), at(0), { x: -.4, y: f.regions.lipY }, { x: .4, y: f.regions.lipY }, { x: .95, y: .4 }]) {
        expect(warp(p, { ...other, alarLift: amount })).toEqual(warp(p, other));
      }
    }
  }
});

it('tapers continuously to the columellar base without a second peak at the join', () => {
  for (const yaw of [-45, -24, 0, 24, 45]) {
    const { at, warp, near, f } = fixture(yaw);
    for (const side of yaw ? [near] : [0,1]) {
      const base = at(2), wing = at(side ? 294 : 64);
      let last = 0;
      for (let i = 0; i <= 100; i++) {
        const t = i / 100;
        const p = { x: base.x + t*(wing.x-base.x), y: base.y + t*(wing.y-base.y) };
        const q = warp(p, { alarLift: 100 }), shift = (q.y-p.y)*f.height;
        expect(q.x).toBe(p.x);
        if (!i) expect(shift).toBe(0);
        expect(shift).toBeGreaterThanOrEqual(last - .001);
        expect(shift - last).toBeLessThan(.4);
        if (i === 50) expect(shift).toBeGreaterThan(1);
        last = shift;
      }
    }
  }
});

it('isolates a missing side, including its floor, under mixed controls', () => {
  for (const yaw of [-45, -24, 0, 24, 45]) {
    const { warp, near } = fixture(yaw, 'misplaced'), good = fixture(yaw);
    for (const [side, ids] of [[64, 98, 97], [294, 327, 326]].entries()) {
      for (const id of ids) {
        const p = good.at(id);
        for (const alarLift of [-100, 100]) {
          const on = { ...mixed, alarLift };
          if (side !== near) expect(warp(p, on)).toEqual(warp(p, mixed));
          else expect(warp(p, on)).toEqual(good.warp(p, on));
        }
      }
    }
  }
});

it('keeps sampling ordered where a lifted outer wing meets the nose mask with width and tip at their limits', () => {
  let minimum = Infinity;
  for (let yaw = -45; yaw <= 45; yaw += 3) {
    const { warp, near, at } = fixture(yaw);
    const wing = at(near ? 294 : 64);
    for (const alarLift of [-100, 100]) for (const width of [-100, 100]) for (const tip of [-100, 100]) {
      const settings = { ...mixed, width, tip, alarLift };
      const h = .0001;
      for (let x = wing.x - .22; x <= wing.x + .22; x += .012) for (let y = wing.y - .15; y <= wing.y + .16; y += .012) {
        const q = warp({ x, y }, settings), dx = warp({ x: x+h, y }, settings), dy = warp({ x, y: y+h }, settings);
        minimum = Math.min(minimum, ((dx.x-q.x)*(dy.y-q.y) - (dy.x-q.x)*(dx.y-q.y)) / (h*h));
      }
    }
  }
  expect(minimum).toBeGreaterThan(.05);
});
