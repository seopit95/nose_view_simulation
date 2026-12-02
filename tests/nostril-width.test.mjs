import { expect, it } from 'vitest';
import { evaluateFace, inverseWarp, ZERO } from '../src/core/geometry';
import { DEFAULT_PREFERENCES, parsePreferences, serializePreferences } from '../src/core/preferences';
import { projectedFace } from './fixtures/continuous-pose.mjs';

const size = 1254;
function local(p, f) {
  const dx = p.x * size - f.center.x, dy = p.y * size - f.center.y;
  return { x: (dx * f.axis.x + dy * f.axis.y) / f.width, y: (-dx * f.axis.y + dy * f.axis.x) / f.height };
}

it.each([-45, 0, 45])('scales both banks of each visible opening around its own center at %i degrees', yaw => {
  const pose = projectedFace(yaw);
  const face = pose.faces[0], f = evaluateFace(pose.faces, [pose.matrix], size, size, 'filter').frame;
  for (const amount of [-100, 100]) {
    const sample = p => inverseWarp(p, { nostrilWidth: amount }, f.profile, f.regions);
    for (const [side, [outer, inner]] of [[59, 238], [289, 458]].entries()) {
      const a = local(face[outer], f), b = local(face[inner], f);
      const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      expect(sample(center).x).toBeCloseTo(center.x, 10);
      for (const sign of [-1, 1]) {
        const point = { x: center.x + sign * Math.abs(a.x - b.x) * .25, y: center.y };
        const src = sample(point);
        expect(src.y).toBe(point.y);
        if (yaw && side !== pose.near) expect(src).toEqual(point);
        else expect((point.x - src.x) * f.width * sign * Math.sign(amount)).toBeGreaterThan(1);
      }
    }
    for (const id of [64, 294, 1, 2, 168, 0, 13, 234]) {
      const point = local(face[id], f);
      expect(sample(point), 'protected ' + id).toEqual(point);
    }
  }
});

it.each([-27, 27])('weights the partially visible opening independently at %i degrees', yaw => {
  const pose = projectedFace(yaw);
  const frame = evaluateFace(pose.faces, [pose.matrix], size, size, 'filter').frame;
  const regions = frame.regions, far = 1 - pose.near;
  const opening = regions.openings[far];
  expect(opening.visibility).toBeGreaterThan(0);
  expect(opening.visibility).toBeLessThan(1);
  expect(regions.openings[pose.near].visibility).toBe(1);
  for (const sign of [-1, 1]) {
    const responses = regions.openings.map(r => {
      const p = { x: r.center.x + sign * r.radius.x / 4, y: r.center.y };
      const source = inverseWarp(p, { nostrilWidth: 100 }, frame.profile, regions);
      return sign * (p.x - source.x) / r.radius.x;
    });
    expect(responses[far]).toBeGreaterThan(0);
    expect(responses[far] / responses[pose.near]).toBeCloseTo(opening.visibility, 2);
  }
});

it('drops only the aperture with an invalid tracked bank', () => {
  for (const fault of ['nonfinite', 'crossed', 'misplaced']) {
    const pose = projectedFace(0), points = pose.faces[0];
    if (fault === 'nonfinite') points[238].z = NaN;
    if (fault === 'crossed') points[238].x = points[59].x - .01;
    if (fault === 'misplaced') points[238].y -= .10;
    const f = evaluateFace(pose.faces, [pose.matrix], size, size).frame;
    expect(f.regions.openings.map(r => r.visibility)).toEqual([0, 1]);
    expect(f.regions.nostrils[0].visibility).toBe(1);
  }
});

it('reads an eight-field v3 library with neutral aperture and round-trips independent inner and outer widths', () => {
  const old = { width: -65, bridge: 17, projection: -9, tip: 29, tipSize: -3, alarLift: 6, nostrilExposure: 23, columella: -11 };
  const data = { ...DEFAULT_PREFERENCES, version: 3, autoNose: true, defaultNoseId: 'B',
    nosePresets: ['A', 'B'].map((id,i) => ({ id, name: '코 ' + id, adjustments: { ...old, width: i ? 43 : -65 } })) };
  const raw = JSON.stringify(data), loaded = parsePreferences(raw);
  expect(ZERO.nostrilWidth).toBe(0);
  expect(loaded.warning).toBe('');
  expect(loaded.value.nosePresets).toEqual(data.nosePresets.map(p => ({ ...p, adjustments: { ...p.adjustments, nostrilWidth: 0 } })));
  loaded.value.nosePresets[1].adjustments.nostrilWidth = -77;
  expect(parsePreferences(serializePreferences(loaded.value))).toEqual(loaded);
  for (const invalid of [null, '19', false]) {
    data.nosePresets[0].adjustments.nostrilWidth = invalid;
    expect(parsePreferences(JSON.stringify(data)).warning).not.toBe('');
  }
});

it('rejects an opening flattened against the base and keeps extreme sampling ordered', () => {
  const pose = projectedFace(0), face = pose.faces[0];
  for (const id of [59, 238]) face[id].y = face[2].y - .00007;
  const f = evaluateFace(pose.faces, [pose.matrix], 960, 960, 'filter').frame;
  const sample = (x, y) => inverseWarp({x,y}, { tip: -100, columella: -100, nostrilExposure: -100, nostrilWidth: -100 }, f.profile, f.regions);
  const x = -.12668, y = .52925, h = .00005;
  const p = sample(x,y), dx = sample(x+h,y), dy = sample(x,y+h);
  expect(((dx.x-p.x)*(dy.y-p.y) - (dx.y-p.y)*(dy.x-p.x))/(h*h)).toBeGreaterThan(.05);
  expect(f.regions.openings.map(r => r.visibility)).toEqual([0,1]);
});
