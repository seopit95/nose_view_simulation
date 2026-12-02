import { runnerImport } from 'vite';
import { projectedFace } from './continuous-pose.mjs';
import { expectedShift } from '../pose-reference.mjs';
const { module: g } = await runnerImport('./src/core/geometry.ts');
const angles = [0, 0];
for (const target of [45, 65, 80, 90, 0, -45, -65, -80, -90, 0]) {
  while (angles.at(-1) !== target) angles.push(angles.at(-1) + Math.sign(target - angles.at(-1)) * 5);
  angles.push(target);
}
const mixed = { width: -54, bridge: 36, projection: 85, tip: 22, tipSize: -31, alarLift: 42, nostrilWidth: -27, nostrilExposure: -38, columella: 19 };
const sequence = angles.map(y => [y]);
for (const yaw of [-90, 90]) {
  sequence.push([yaw], [yaw, 'hidden-only']);
  for (const fault of ['missing', 'multiple', 'crop', 'occluded']) sequence.push([yaw, fault], [yaw]);
}
sequence.push([0]);
const poses = sequence.map(([yaw, fault]) => {
  const pose = projectedFace(yaw), p = pose.faces[0];
  pose.samples.probes = [197, 1, yaw < 0 ? 294 : 64, yaw < 0 ? 309 : 79, 0, yaw < 0 ? 329 : 100].map(i => ({ ...p[i] }));
  if (fault === 'hidden-only') p[yaw < 0 ? 79 : 309] = { ...p[yaw < 0 ? 79 : 309], y: .25 };
  if (fault === 'occluded') for (const i of [1, 2, 4, 5, 6, 64, 79, 294, 309]) p[i] = { ...p[168] };
  if (fault === 'missing') pose.faces = [];
  if (fault === 'multiple') pose.faces = [p, p];
  if (fault === 'crop') p[168].x = .98;
  const a = [pose.faces, [pose.matrix], 960, 960], capture = g.evaluateFace(...a), filter = g.evaluateFace(...a, 'filter');
  const xy = ['x', 'y'].map(axis => expectedShift(pose, 'probes', mixed, false, 960, axis));
  return {
    ...pose, probes: pose.samples.probes, fault, ok: g.consultationPreview(capture, filter).ok, capture: capture.ok,
    expected: xy[0].map((x, i) => [x, xy[1][i]])
  };
});

export { poses, mixed };
