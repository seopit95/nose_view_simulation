import { expect, it } from 'vitest';
import * as geometry from '../src/core/geometry';
import { projectedFace, yawSequence } from './fixtures/continuous-pose.mjs';

function qualities(pose) {
  const args = [pose.faces, [pose.matrix], 960, 960];
  const capture = geometry.evaluateFace(...args), filter = geometry.evaluateFace(...args, 'filter');
  return { capture, filter };
}

for (const fault of ['misplaced', 'nonfinite', 'crossed']) {
  it(`keeps only the measured side when the other pair is ${fault}`, () => {
    for (const yaw of [-45, -18, 0, 18, 45]) {
      const damaged = projectedFace(yaw, fault), good = qualities(projectedFace(yaw)).filter.frame;
      const frame = qualities(damaged).filter.frame, side = damaged.near;
      expect(frame.regions, 'remaining regions at ' + yaw).toBeDefined();
      for (const [type, key] of [['alar', 'alarLift'], ['nostrils', 'nostrilExposure']]) {
        const r = frame.regions[type][side];
        expect(r).toEqual(good.regions[type][side]);
        expect(frame.regions[type][1 - side].visibility).toBe(0);
        expect(geometry.inverseWarp(r.center, { [key]: 80 }, frame.profile, frame.regions).y).toBeGreaterThan(r.center.y);
      }
      expect(frame.regions.tip).toEqual(good.regions.tip);
      expect(frame.regions.columella).toEqual(good.regions.columella);
    }
  });
}

it('uses the current projected frame for display and the strict frontal frame for capture', () => {
  for (const yaw of yawSequence) {
    const { capture, filter } = qualities(projectedFace(yaw, Math.abs(yaw) >= 39 ? 'misplaced' : undefined));
    const display = geometry.consultationPreview(capture, filter);
    expect(display.ok, 'display at ' + yaw).toBe(true);
    expect(display.frame.regions).toBeDefined();
    expect(capture.ok).toBe(Math.abs(yaw) <= 20);
  }
});

it('only extends display yaw, preserving single-face, crop, size, pitch and roll gates', () => {
  for (const fault of ['missing', 'multiple', 'crop', 'cheek', 'small', 'pitch', 'roll', 'beyond']) {
    const pose = projectedFace(fault === 'beyond' ? 101 : 42, fault);
    if (fault === 'pitch') pose.matrix[9] = -.43;
    if (fault === 'roll') pose.faces[0][263].y += .16;
    if (fault === 'cheek') pose.faces[0][454].x = .99;
    if (fault === 'small') for (const p of pose.faces[0]) p.x = .5 + (p.x - .5) * .25;
    const { capture, filter } = qualities(pose);
    expect(geometry.consultationPreview(capture, filter).frame, fault).toBeNull();
    expect(capture.frame, fault).toBeNull();
  }
});

it('rejects a cropped deformation ellipse even with the rest of the face in bounds', () => {
  for (const yaw of [0, 39]) {
    const pose = projectedFace(yaw);
    for (const i of [0, 1, 2, 4, 64, 79, 294, 309, 98, 327, 168]) pose.faces[0][i].x -= .44;
    const { capture, filter } = qualities(pose);
    expect(filter.frame).toBeNull();
    expect(geometry.consultationPreview(capture, filter).frame).toBeNull();
    expect(capture.frame).toBeNull();
  }
});

it('rejects a far rim above its wing even when it falls inside the overall nose box', () => {
  for (const yaw of [-24, 24]) {
    const pose = projectedFace(yaw), far = 1 - pose.near;
    pose.faces[0][[79, 309][far]].y = .482;
    const frame = qualities(pose).filter.frame;
    expect(frame.regions.alar[pose.near].visibility).toBe(1);
    expect(frame.regions.nostrils[far].visibility).toBe(0);
  }
});

it('preserves signed displacement at the measured sides throughout the round trip', () => {
  const front = new Map(), previous = new Map();
  for (const yaw of yawSequence) {
    const pose = projectedFace(yaw, Math.abs(yaw) >= 39 ? 'misplaced' : undefined);
    const { capture, filter } = qualities(pose);
    for (const [mode, q] of [['preview', geometry.consultationPreview(capture, filter)], ['filter', filter]]) {
      const f = q.frame;
      for (const [control, anchors] of [['alarLift', pose.probes], ['nostrilExposure', pose.rims]]) {
        for (const amount of [-85, 85]) {
          const signed = anchors.map(p => {
            const dx = p.x * 960 - f.center.x, dy = p.y * 960 - f.center.y;
            const local = { x: (dx * f.axis.x + dy * f.axis.y) / f.width, y: (-dx * f.axis.y + dy * f.axis.x) / f.height };
            const on = geometry.inverseWarp(local, { [control]: amount }, f.profile, f.regions);
            const off = geometry.inverseWarp(local, geometry.ZERO, f.profile, f.regions);
            return (on.y - off.y) * f.height;
          });
          const key = mode + control + amount, near = pose.near;
          if (!front.has(key)) front.set(key, signed);
          expect(signed[near] * Math.sign(amount)).toBeGreaterThan(.5);
          if (Math.abs(yaw) >= 39) expect(signed[1 - near]).toBe(0);
          if (previous.has(key)) expect(Math.abs(signed[near] - previous.get(key)[near])).toBeLessThan(.35 * Math.abs(front.get(key)[near]));
          if (yaw === 0) expect(signed).toEqual(front.get(key));
          previous.set(key, signed);
        }
      }
    }
  }
});

it('blocks a cropped tip even when the nose-base ellipse remains in the image', () => {
  const pose = projectedFace(0);
  pose.faces[0][1].x = .985;
  const { capture, filter } = qualities(pose);
  expect(filter.reason).toBe('cropped');
  expect(capture.reason).toBe('cropped');
  expect(geometry.consultationPreview(capture, filter).frame).toBeNull();
});
