// Compare the WebGL readback of a one-level-per-pixel ramp to the CPU inverse
// sampling displacement (source pixels), averaged over the same 7x7 patch.
import { runnerImport } from 'vite';
const { module: geometry } = await runnerImport('./src/core/geometry.ts');

export function expectedShift(pose, control, amount, filter, size, axis = 'y') {
  const settings = typeof amount === 'number' ? { [control]: amount } : amount;
  const args = [pose.faces, [pose.matrix], size, size];
  const profile = geometry.evaluateFace(...args, 'filter');
  const q = filter ? profile : geometry.consultationPreview(geometry.evaluateFace(...args), profile);
  const f = q.frame;
  const probes = pose.samples[control];
  return probes.map(probe => {
    if (!f) return 0;
    let shift = 0;
    for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) {
      const dx = Math.floor(probe.x * size) + x + .5 - f.center.x;
      const dy = Math.floor(probe.y * size) + y + .5 - f.center.y;
      const p = { x: (dx * f.axis.x + dy * f.axis.y) / f.width, y: (-dx * f.axis.y + dy * f.axis.x) / f.height };
      const warped = geometry.inverseWarp(p, settings, f.profile, f.regions);
      const dxLocal = (warped.x - p.x) * f.width, dyLocal = (warped.y - p.y) * f.height;
      shift += axis === 'x' ? dxLocal * f.axis.x - dyLocal * f.axis.y : dxLocal * f.axis.y + dyLocal * f.axis.x;
    }
    return shift / 49;
  });
}
