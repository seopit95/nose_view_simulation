import { expect, it } from 'vitest';
import { evaluateFace, inverseWarp, ZERO } from '../src/core/geometry';
import { projectedFace } from './fixtures/continuous-pose.mjs';

const size = 960;
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
function fixture(yaw, edit) {
  const pose = projectedFace(yaw), points = pose.faces[0];
  edit?.(points);
  const f = evaluateFace(pose.faces, [pose.matrix], size, size, 'filter').frame;
  const move = (point, settings) => {
    const dx = point.x * size - f.center.x, dy = point.y * size - f.center.y;
    const p = { x: (dx*f.axis.x + dy*f.axis.y)/f.width, y: (-dx*f.axis.y + dy*f.axis.x)/f.height };
    const q = inverseWarp(p, settings, f.profile, f.regions);
    const x = (q.x-p.x)*f.width, y = (q.y-p.y)*f.height;
    return { x: x*f.axis.x-y*f.axis.y, y: x*f.axis.y+y*f.axis.x };
  };
  return { points, move, near: pose.near };
}

it.each([0, 45, -45])('separates visible dome texture, shapes the lower tip and pins the aperture at %i degrees', yaw => {
  const { points: p, move, near } = fixture(yaw);
  const left = mid(p[44], p[45]), right = mid(p[274], p[275]), apex = mid(p[1], p[4]);
  const lower = mid(p[1], p[19]);
  for (const tipSize of [-100, 100]) {
    const sign = Math.sign(tipSize), effect = point => move(point, { tipSize });
    for (const side of yaw ? [near] : [0,1]) {
      expect(effect([left,right][side]).x * sign * (side ? -1 : 1)).toBeGreaterThan(1);
      for (const id of (side ? [289,458,309,294,327,326] : [59,238,79,64,98,97])) {
        expect(effect(p[id]), 'adjacent landmark ' + id).toEqual({ x: 0, y: 0 });
      }
    }
    expect(effect(lower).y * -sign, 'infratip').toBeGreaterThan(.5);
    expect(effect(p[4]).y * sign, 'upper tip').toBeGreaterThan(.5);
    expect(Math.hypot(...Object.values(effect(apex))), 'pinned center').toBeLessThan(.1);
    for (const id of [5, 94, 2, 0]) expect(effect(p[id]), 'bridge/base/lip ' + id).toEqual({ x: 0, y: 0 });
  }
});

it('follows a single changed dome and the measured infratip break on the current frame', () => {
  const front = fixture(0);
  const narrow = fixture(0, p => {
    p[44].x = (p[44].x + p[1].x) / 2;
    p[45].x = (p[45].x + p[4].x) / 2;
    p[19].y = (p[19].y + p[1].y) / 2;
  });
  const p = front.points, left = mid(p[44],p[45]), right = mid(p[274],p[275]), low = mid(p[1],p[19]);
  const effect = (f, point) => f.move(point, { tipSize: 100 });
  expect(effect(front,left).x - effect(narrow,left).x).toBeGreaterThan(1);
  expect(effect(narrow,right).x).toBeCloseTo(effect(front,right).x, 4);
  expect(Math.abs(effect(narrow,low).y)).toBeLessThan(Math.abs(effect(front,low).y) - .2);
});

it.each([-45,45])('keeps source cells ordered through the oblique tip at mixed slider extremes (%i)', yaw => {
  const { points, move } = fixture(yaw);
  const tip = mid(points[1],points[4]);
  let minimum = Infinity;
  for (let bits = 0; bits < 512; bits++) {
    const settings = Object.fromEntries(Object.keys(ZERO).map((key,i) => [key, bits & (1<<i) ? 100 : -100]));
    for (let x=-32; x<=32; x+=4) for (let y=-28; y<=28; y+=4) {
      const p = { x: tip.x+x/size, y: tip.y+y/size };
      const a = move(p,settings), b = move({ ...p,x:p.x+1/size },settings), c = move({ ...p,y:p.y+1/size },settings);
      minimum = Math.min(minimum,(1+b.x-a.x)*(1+c.y-a.y)-(c.x-a.x)*(b.y-a.y));
    }
  }
  expect(minimum).toBeGreaterThan(.05); // Same sampling-order guard as the frontal grid.
});

it('drops an invalid dome independently and blocks tip size alone when the lower transition is missing', () => {
  const front = fixture(0), p = front.points;
  const left = mid(p[44],p[45]), right = mid(p[274],p[275]);
  const oneSide = fixture(0, pts => { pts[44].z = NaN; });
  expect(oneSide.move(left,{ tipSize:100 }).x).toBeCloseTo(0, 2);
  expect(oneSide.move(right,{ tipSize:100 })).toEqual(front.move(right,{ tipSize:100 }));
  const missing = fixture(0, pts => { pts[19].y = NaN; });
  expect(missing.move(right,{ tipSize:100 })).toEqual({x:0,y:0});
  expect(missing.move(p[79],{ nostrilExposure:-100 })).toEqual(front.move(p[79],{ nostrilExposure:-100 }));
});

it('varies continuously across poses while all nine controls are at mixed extremes', () => {
  for (const sign of [-1,1]) {
    const settings = { width:100, bridge:-100, projection:100, tip:-100, tipSize:100*sign,
      alarLift:-100, nostrilExposure:100, columella:100, nostrilWidth:-100 };
    let previous;
    for (let yaw=-45; yaw<=45; yaw+=.5) {
      const {points:p,move} = fixture(yaw);
      const motions = [mid(p[44],p[45]),mid(p[274],p[275]),p[4],mid(p[1],p[19])].map(pt => move(pt,settings));
      if (previous) for (const [i,pt] of motions.entries()) {
        expect(Math.hypot(pt.x-previous[i].x,pt.y-previous[i].y), 'step at '+yaw).toBeLessThan(1);
      }
      previous=motions;
    }
  }
});

it('protects the columellar base where the other eight controls actually sample it', () => {
  const { points, move } = fixture(0);
  const combined = { width:-100, bridge:100, projection:-100, tip:-100, alarLift:-100,
    nostrilExposure:-100, columella:100, nostrilWidth:-100 };
  let samples = 0;
  for (let dy=-24; dy<=28; dy++) {
    const p = { x:points[94].x, y:points[94].y+dy/size };
    const base = move(p,combined), sourceY = p.y*size + base.y;
    if (sourceY < points[94].y*size || sourceY > points[2].y*size+1) continue;
    for (const tipSize of [-100,100]) expect(move(p,{...combined,tipSize})).toEqual(base);
    samples++;
  }
  expect(samples).toBeGreaterThan(0);
});
