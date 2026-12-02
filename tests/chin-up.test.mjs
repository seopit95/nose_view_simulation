import { it, expect } from 'vitest';
import { consultationPreview, evaluateFace, inverseWarp, liveFilterStrength } from '../src/core/geometry';
import { bridgePose } from './fixtures/bridge-pose.mjs';

it.each([-18,-22,-25,-28])('visible aperture remains adjustable with a lifted chin at %i degrees', pitch => {
  const {faces,matrix} = bridgePose(0,pitch), p=faces[0], size=1254;
  const args=[faces,[matrix],size,size], capture=evaluateFace(...args), filter=evaluateFace(...args,'filter');
  const preview=consultationPreview(capture,filter);
  expect(filter.frame.regions.openings.every(r=>r.visibility === 1)).toBe(true);
  expect(capture.ok).toBe(Math.abs(pitch)<=20);
  expect(preview.ok).toBe(true);
  const f=preview.frame;
  const local = i => {
    const dx=p[i].x*size-f.center.x, dy=p[i].y*size-f.center.y;
    return {x:(dx*f.axis.x+dy*f.axis.y)/f.width,y:(dy*f.axis.x-dx*f.axis.y)/f.height};
  };
  for (const amount of [-100,100]) {
    const shift = i => {
      const pt=local(i), q=inverseWarp(pt,{nostrilWidth:amount*liveFilterStrength(preview,true)},f.profile,f.regions);
      return (q.x-pt.x)*f.width;
    };
    for (const [l,r] of [[59,238],[458,289]]) {
      expect(shift(l)*Math.sign(amount)).toBeGreaterThan(0);
      expect(shift(r)*Math.sign(amount)).toBeLessThan(0);
    }
    expect(shift(0)).toBe(0);
  }
});
it.each([-38,-31,33])('keeps excessive pitch %i outside manual preview', pitch => {
  const {faces,matrix} = bridgePose(0,pitch), args=[faces,[matrix],960,960];
  expect(consultationPreview(evaluateFace(...args),evaluateFace(...args,'filter')).frame).toBeNull();
});
