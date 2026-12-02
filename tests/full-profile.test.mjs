import { expect, it } from 'vitest';
import { consultationPreview, evaluateFace, inverseWarp } from '../src/core/geometry';
import { projectedFace } from './fixtures/continuous-pose.mjs';

const angles = [0, 0];
for (const target of [45, 65, 80, 90, 0, -45, -65, -80, -90, 0]) {
  while (angles.at(-1) !== target) angles.push(angles.at(-1) + Math.sign(target - angles.at(-1)));
  angles.push(target);
}
const mixed = {
  width: -54, bridge: 36, projection: 85, tip: 22, tipSize: -31,
  alarLift: 42, nostrilWidth: -27, nostrilExposure: -38, columella: 19
};
function quality(pose) {
  const args = [pose.faces, [pose.matrix], 960, 960];
  const capture = evaluateFace(...args), filter = evaluateFace(...args, 'filter');
  return { capture, filter, display: consultationPreview(capture, filter) };
}
function sample(pose, frame, index, a) {
  const p = pose.faces[0][index], dx = p.x * 960 - frame.center.x, dy = p.y * 960 - frame.center.y;
  const local = { x: (dx * frame.axis.x + dy * frame.axis.y) / frame.width, y: (-dx * frame.axis.y + dy * frame.axis.x) / frame.height };
  const q = inverseWarp(local, a, frame.profile, frame.regions);
  return [(q.x - local.x) * frame.width, (q.y - local.y) * frame.height];
}

it('keeps the signed visible contour and strict capture throughout both asymmetric full turns and returns', () => {
  let previous;
  for (const yaw of angles) {
    const pose = projectedFace(yaw), { display, filter, capture } = quality(pose);
    expect(display.ok, 'manual preview ' + yaw).toBe(true);
    expect(capture.ok, 'capture ' + yaw).toBe(Math.abs(yaw) <= 20);
    const neutral = sample(pose, display.frame, 197, {}), effect = sample(pose, display.frame, 197, mixed);
    expect(neutral).toEqual([0, 0]);
    expect(effect).toEqual(sample(pose, filter.frame, 197, mixed));
    if (Math.abs(yaw) >= 45) expect(effect[0] * Math.sign(yaw), 'signed bridge ' + yaw).toBeLessThan(-1);
    if (previous) expect(Math.abs(effect[0] - previous[0]), 'step ' + yaw).toBeLessThan(1);
    if (Math.abs(yaw) >= 65) {
      const f = display.frame, far = 1 - pose.near;
      expect(f.regions.nostrils[far].visibility).toBe(0);
      expect(f.regions.openings[far].visibility).toBe(0);
      expect(f.regions.alar[far].visibility).toBe(0);
      expect(f.regions.alar[pose.near].visibility).toBeGreaterThan(0);
      expect(sample(pose, f, 0, mixed)).toEqual([0, 0]);
    }
    previous = effect;
  }
});

it.each([-90, 90])('localizes profile projection to the observed ridge at %s', yaw => {
  const pose = projectedFace(yaw), f = quality(pose).filter.frame;
  const cheek = yaw > 0 ? 100 : 329, farRim = yaw > 0 ? 309 : 79;
  for (const projection of [-100, 100]) {
    expect(sample(pose, f, 197, { projection })[0] * Math.sign(projection * yaw)).toBeLessThan(-2);
    for (const id of [cheek, farRim, 0]) expect(sample(pose, f, id, { projection }), String(id)).toEqual([0, 0]);
  }
});

it.each([-90, 90])('blocks invalid deep-profile observations and recovers from current geometry at %s', yaw => {
  for (const fault of ['missing', 'multiple', 'crop', 'small', 'tip', 'pitch', 'roll', 'cropped chin', 'contradictory tip']) {
    const pose = projectedFace(yaw, fault);
    if (fault === 'small') for (const p of pose.faces[0]) p.y = .5 + (p.y - .5) * .25;
    if (fault === 'tip') pose.faces[0][1].z = NaN;
    if (fault === 'contradictory tip') pose.faces[0][1].x = pose.faces[0][168].x - Math.sign(yaw) * .02;
    if (fault === 'pitch') pose.matrix[9] = -.47;
    if (fault === 'roll') for (const p of pose.faces[0]) p.x += .65 * (p.y - .5);
    if (fault === 'cropped chin') pose.faces[0][152].y = .99;
    const { capture, display } = quality(pose);
    expect(capture.ok, fault).toBe(false); expect(display.frame, fault).toBeNull();
    expect(quality(projectedFace(yaw)).display.ok).toBe(true);
  }
});
