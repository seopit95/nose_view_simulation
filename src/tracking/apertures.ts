import { evaluateFace, type NoseRegion, type Point } from '../core/geometry';

// The mesh banks can slide onto skin as the chin rises. Locate the darker
// opening within each observed wing on the same bitmap used for inference.
export function liftedOpenings(ctx: OffscreenCanvasRenderingContext2D, face: Point[], matrix: number[]): [NoseRegion, NoseRegion] | undefined {
  const pitch = Math.atan2(-matrix[9], Math.hypot(matrix[8], matrix[10])) * 180 / Math.PI;
  const yaw = Math.atan2(matrix[8], matrix[10]) * 180 / Math.PI;
  if (pitch >= -10 || pitch <= -30 || Math.abs(yaw) >= 20) return;
  const { width, height } = ctx.canvas;
  const frame = evaluateFace([face], [matrix], width, height, 'filter').frame;
  if (!frame?.regions) return;
  const { regions, axis, center } = frame;
  const local = (x: number, y: number) => ({
    x: ((x - center.x) * axis.x + (y - center.y) * axis.y) / frame.width,
    y: ((y - center.y) * axis.x - (x - center.x) * axis.y) / frame.height,
  });
  const image = (x: number, y: number) => ({
    x: center.x + x * frame.width * axis.x - y * frame.height * axis.y,
    y: center.y + x * frame.width * axis.y + y * frame.height * axis.x,
  });
  const mix = Math.min(1, (-pitch - 10) / 8, (20 - Math.abs(yaw)) / 4);
  const blend = (prior: number, observed: number) => prior + (observed - prior) * mix;

  const fit = (side: 0 | 1, inner: number, outer: number): NoseRegion => {
    const prior = regions.openings[side], wing = regions.alar[side];
    const off = { ...prior, visibility: 0 }, direction = side ? 1 : -1;
    if (!wing.visibility || ![inner, outer].every(i => {
      const p = face[i];
      return p && Number.isFinite(p.x + p.y + (p.z ?? NaN)) && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1;
    })) return off;

    const a = local(face[inner].x * width, face[inner].y * height);
    const b = local(face[outer].x * width, face[outer].y * height);
    const span = direction * (b.x - a.x), mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    if (span * frame.width < 2 || span > .5 || Math.abs(mid.y - wing.center.y) > wing.radius.y) return off;
    const base = regions.columella.center, halfWidth = Math.min(.33, 1.25 * span);
    const x0 = Math.max(mid.x - halfWidth, Math.min(base.x, wing.center.x));
    const x1 = Math.min(mid.x + halfWidth, Math.max(base.x, wing.center.x));
    const y0 = mid.y - .18, y1 = Math.min(mid.y + .18, base.y, regions.lipY - .08);
    if (x1 <= x0 || y1 <= y0) return off;

    const corners = [image(x0, y0), image(x1, y0), image(x0, y1), image(x1, y1)];
    const left = Math.floor(Math.min(...corners.map(p => p.x))), top = Math.floor(Math.min(...corners.map(p => p.y)));
    const right = Math.ceil(Math.max(...corners.map(p => p.x))), bottom = Math.ceil(Math.max(...corners.map(p => p.y)));
    if (left < 0 || top < 0 || right > width || bottom > height) return off;
    const patch = ctx.getImageData(left, top, right - left, bottom - top);
    const histogram = new Uint32Array(256), luma = new Int16Array(patch.width * patch.height);
    let count = 0;
    for (let i = 0; i < luma.length; i++) {
      const p = local(left + i % patch.width + .5, top + Math.floor(i / patch.width) + .5);
      if (p.x < x0 || p.x > x1 || p.y < y0 || p.y > y1) { luma[i] = -1; continue; }
      const j = 4 * i, rgba = patch.data;
      luma[i] = (rgba[j] + 2 * rgba[j + 1] + rgba[j + 2]) >> 2;
      histogram[luma[i]]++;
      count++;
    }
    if (count < 16) return off;
    const quantile = (fraction: number) => {
      let total = 0;
      for (let value = 0; value < 255; value++) {
        total += histogram[value];
        if (total >= count * fraction) return value;
      }
      return 255;
    };
    const dark = quantile(.05), skin = quantile(.75);
    if (skin - dark < 16) return off;
    const cutoff = dark + .40 * (skin - dark);
    let weight = 0, sumX = 0, sumY = 0, sumXX = 0, sumYY = 0;
    for (let i = 0; i < luma.length; i++) {
      if (luma[i] < 0 || luma[i] >= cutoff) continue;
      const { x, y } = local(left + i % patch.width + .5, top + Math.floor(i / patch.width) + .5);
      const mass = cutoff - luma[i];
      weight += mass;
      sumX += mass * x; sumY += mass * y;
      sumXX += mass * x * x; sumYY += mass * y * y;
    }
    const x = sumX / weight, y = sumY / weight;
    const ry = Math.min(.18, 3.5 * Math.sqrt(Math.max(0, sumYY / weight - y*y)), regions.lipY - .08 - y, base.y - y);
    const rx = Math.min(.33, 3.5 * Math.sqrt(Math.max(0, sumXX / weight - x*x)), direction * (wing.center.x - x), direction * (x - base.x), 3 * ry);
    if (rx * frame.width < 2 || ry * frame.height < 2) return off;
    if (!prior.visibility) return { center: { x, y }, radius: { x: rx, y: ry }, visibility: mix * wing.visibility };
    return {
      center: { x: blend(prior.center.x, x), y: blend(prior.center.y, y) },
      radius: { x: blend(prior.radius.x, rx), y: blend(prior.radius.y, ry) },
      visibility: wing.visibility,
    };
  };
  return [fit(0, 238, 59), fit(1, 458, 289)];
}
