import { expect, it } from 'vitest';
import { evaluateFace, inverseWarp } from '../src/core/geometry';
import { projectedFace, rimRuler, yawSequence } from './fixtures/continuous-pose.mjs';

const size = 960;
function sample(pose, amount) {
  const frame = evaluateFace(pose.faces, [pose.matrix], size, size, 'filter').frame;
  const shift = point => {
    const { axis, height, width, center } = frame;
    const dx = point.x * size - center.x, dy = point.y * size - center.y;
    const p = { x: (dx*axis.x + dy*axis.y)/width, y: (dy*axis.x - dx*axis.y)/height };
    const q = inverseWarp(p, { nostrilExposure: amount }, frame.profile, frame.regions);
    const x = (q.x-p.x)*width/size, y = (q.y-p.y)*height/size;
    return { x: x*axis.x-y*axis.y, y: x*axis.y+y*axis.x };
  };
  return shift;
}

it.each([-100, 100])('moves along each visible aperture normal at comparable fractions of its own gap (%i)', amount => {
  const byAngle = new Map();
  for (const yaw of [...yawSequence, 60, -60]) {
    const pose = projectedFace(yaw), face = pose.faces[0], side = pose.near;
    const shift = sample(pose, amount), { normal, gap } = rimRuler(face, side);
    const d = shift(pose.rims[side]);
    const signed = (d.x*normal.x + d.y*normal.y)/gap;
    expect(signed*Math.sign(amount), 'visible '+yaw).toBeGreaterThan(.10);
    expect(Math.abs(d.y*normal.x-d.x*normal.y)/gap, 'tangential slide '+yaw).toBeLessThan(1e-6);
    if (byAngle.has(-yaw)) expect(signed, 'normalized response '+yaw).toBeCloseTo(byAngle.get(-yaw), 2);
    byAngle.set(yaw, signed);
    // Beyond the consultation range the occluded floor can project onto the
    // visible aperture; only visible texture has an independent pixel contract.
    const banks = [[75,60,64,98,97], [305,290,294,327,326]];
    const protectedPoints = Math.abs(yaw) > 45 ? banks[side] : banks.flat();
    for (const i of [...protectedPoints, 0, 13]) {
      expect(shift(face[i]), 'protected '+i+' at '+yaw).toEqual({ x:0, y:0 });
    }
    if (Math.abs(yaw)>=39) expect(shift(pose.rims[1-side])).toEqual({ x:0, y:0 });
  }
});

it('suppresses only the affected rim when its projected floor is missing, inverted or collapsed', () => {
  for (const fault of ['missing','inverted','collapsed','opposite']) {
    const pose = projectedFace(0), face = pose.faces[0];
    if (fault === 'missing') face[75].z = NaN;
    if (fault === 'inverted') for (const i of [60,75]) face[i].y = face[79].y - .001;
    if (fault === 'collapsed') face[60] = { ...face[75] };
    if (fault === 'opposite') {
      const slope = (face[60].y-face[75].y)/(face[60].x-face[75].x);
      for (const i of [60,75]) { face[i].x += .068; face[i].y += .068*slope; }
    }
    const shift = sample(pose,100);
    expect(shift(face[79]),fault).toEqual({ x:0,y:0 });
    expect(shift(face[309]).y).toBeGreaterThan(.001);
  }
});

it('follows the local normal with perspective depth and camera roll', () => {
  for (const yaw of [-60,-45,-18,0,18,45,60]) {
    const pose = projectedFace(yaw);
    const angle = .15;
    for (const p of pose.faces[0]) {
      const scale = 1.35/(1.35+p.z), x = (p.x-.5)*scale, y = (p.y-.5)*scale;
      p.x = .5+x*Math.cos(angle)-y*Math.sin(angle);
      p.y = .5+x*Math.sin(angle)+y*Math.cos(angle);
    }
    const face = pose.faces[0], { normal, gap } = rimRuler(face, pose.near);
    const d = sample(pose, 100)(face[[79,309][pose.near]]);
    expect(Math.abs(d.y*normal.x-d.x*normal.y)/gap).toBeLessThan(1e-6);
    expect((d.x*normal.x+d.y*normal.y)/gap).toBeCloseTo(.32, 2);
  }
});

it('keeps the inverse sampling grid oriented around both rims with combined endpoint settings', () => {
  for (const yaw of [-60,-45,-27,0,27,45,60]) {
    const pose = projectedFace(yaw);
    const f = evaluateFace(pose.faces,[pose.matrix],size,size,'filter').frame;
    let minimum = Infinity;
    for (const rim of f.regions.nostrils.filter(r => r.visibility > 0)) {
      for (let bits=0; bits<512; bits++) {
        const keys = ['width','bridge','projection','tip','tipSize','alarLift','columella','nostrilWidth','nostrilExposure'];
        const settings = Object.fromEntries(keys.map((k,i) => [k,bits & (1<<i) ? 100 : -100]));
        const warp = (x,y) => inverseWarp({x,y}, settings, f.profile, f.regions);
        for (let u=-1; u<=1; u+=.25) for (let v=-1; v<=1; v+=.25) {
          const x = rim.center.x + u*rim.radius.x, y = rim.center.y + v*rim.radius.y, h=.0001;
          const p=warp(x,y), dx=warp(x+h,y), dy=warp(x,y+h);
          minimum=Math.min(minimum, ((dx.x-p.x)*(dy.y-p.y)-(dx.y-p.y)*(dy.x-p.x))/(h*h));
        }
      }
    }
    expect(minimum,'minimum determinant at '+yaw).toBeGreaterThan(.05);
  }
});

it('fades a receding but still observed rim continuously into occlusion', () => {
  let previous;
  for (let yaw=-45; yaw<=45; yaw++) {
    const pose=projectedFace(yaw), shift=sample(pose,100);
    const offsets=pose.rims.map(p=>shift(p));
    if (previous) offsets.forEach((d,i) => {
      expect(size*Math.hypot(d.x-previous[i].x,d.y-previous[i].y), 'side '+i+' yaw '+yaw).toBeLessThan(.5);
    });
    previous=offsets;
  }
});
