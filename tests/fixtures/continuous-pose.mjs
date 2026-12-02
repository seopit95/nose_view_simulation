// Computed yaw from the checked-in synthetic face. These are not model detections at yaw.
import { readFileSync } from 'node:fs';
const sample = JSON.parse(readFileSync(new URL('./synthetic-landmarks.json', import.meta.url))).points;

export const yawSequence = [0, 0];
for (const target of [45, 0, -45, 0]) {
  const step = 3 * Math.sign(target - yawSequence.at(-1));
  while (yawSequence.at(-1) !== target) yawSequence.push(yawSequence.at(-1) + step);
  yawSequence.push(target, target);
}

export function projectedFace(yaw, fault) {
  const angle = yaw * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
  const points = sample.map((p, i) => {
    // Deliberately offset one wing and its rim. Preserve the difference on return.
    const x = p.x - .5 - (i === 64 ? .005 : i === 79 ? .002 : 0);
    return { x: .5 + x * c - p.z * s, y: p.y + (i === 64 || i === 79 ? .002 : 0), z: x * s + p.z * c };
  });
  const near = yaw < 0 ? 1 : 0, far = 1 - near;
  const wing = [64, 294], rim = [79, 309];
  // Keep the physical test probe at its projected location even when inference is misplaced.
  const probes = wing.map(i => ({ ...points[i] }));
  const rims = rim.map(i => ({ ...points[i] }));
  if (fault === 'misplaced') points[rim[far]].y = .35;
  if (fault === 'crossed') points[rim[far]].x = points[wing[far]].x + (far ? .01 : -.01);
  if (fault === 'nonfinite') points[wing[far]].z = NaN;
  const tip = { x: (points[1].x + points[4].x) / 2, y: (points[1].y + points[4].y) / 2 };
  // Sample below the tip center to see size change on the vertical ramp.
  const samples = { alarLift: probes, nostrilExposure: rims, columella: [{ ...points[2] }],
    tipSize: [{ x: tip.x, y: tip.y + .012 }] };
  if (fault === 'crop') for (const p of points) p.x -= .5;
  const faces = fault === 'missing' ? [] : fault === 'multiple' ? [points, points] : [points];
  const matrix = [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, -50, 1];
  return { yaw, faces, matrix, near, probes, rims, samples };
}

// Independent image-space ruler. The two lower-edge samples define the projected
// floor line. Signed response is reported in units of this side's neutral gap.
export function rimRuler(face, side) {
  const [a, b, rim] = (side ? [290, 305, 309] : [75, 60, 79]).map(i => face[i]);
  const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy);
  const normal = { x: -dy / length, y: dx / length };
  return { normal, gap: (a.x - rim.x) * normal.x + (a.y - rim.y) * normal.y };
}
