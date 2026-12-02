import { expect, it } from 'vitest';
import { evaluateFace, inverseWarp } from '../src/core/geometry';
import { bridgePose } from './fixtures/bridge-pose.mjs';

const size = 960;
const mix = (a, b, t) => ({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
const pixels = p => ({ x: p.x * size, y: p.y * size });

function projected(yaw, pitch, roll, scale, offset) {
  const { faces, matrix } = bridgePose(yaw, pitch, roll);
  const face = faces[0].map(p => ({ x: .5 + (p.x - .5) * scale + offset,
    y: .5 + (p.y - .5) * scale - offset, z: p.z * scale }));
  const f = evaluateFace([face], [matrix], size, size, 'filter').frame;
  const local = p => {
    const x = p.x - f.center.x, y = p.y - f.center.y;
    return { x: (x*f.axis.x + y*f.axis.y) / f.width, y: (y*f.axis.x - x*f.axis.y) / f.height };
  };
  const source = (p, settings) => {
    const q = inverseWarp(local(p), settings, f.profile, f.regions);
    return { x: f.center.x + q.x*f.width*f.axis.x - q.y*f.height*f.axis.y,
      y: f.center.y + q.x*f.width*f.axis.y + q.y*f.height*f.axis.x };
  };
  return { f, points: face.map(pixels), source };
}

for (const [yaw, pitch, roll, scale, offset] of [[0,0,0,1,0], [0,0,16,.55,.09], [28,-7,13,.8,.04], [-28,6,-11,1,0]]) {
  it('moves a continuous dorsal contour across its own axis ' + [yaw, pitch, roll, scale], () => {
    const { points: p, source } = projected(yaw, pitch, roll, scale, offset);
    // Measure in the image, independently of the nose frame, support and uniforms.
    const dx = p[195].x-p[197].x, dy = p[195].y-p[197].y, length = Math.hypot(dx,dy);
    const normal = { x: dy/length, y: -dx/length };
    for (const [side,upper,mid,lower] of [[-1,122,196,3],[1,351,419,248]]) {
      if (yaw * side > 0) continue; // Far wall may have no measurable image support.
      const upperSection = mix(p[upper], p[mid], .4);
      const section = mix(p[mid],p[lower],.5), ridge = mix(p[197],p[195],.5);
      for (const bridge of [-100,-50,50,100]) {
        for (const [level, point] of [['upper', upperSection], ['middle', p[mid]], ['lower', p[lower]], ['inside', mix(ridge, section, .55)]]) {
          const q = source(point,{bridge});
          const x = q.x-point.x, y = q.y-point.y;
          const across = (x*normal.x+y*normal.y)*(-side)*Math.sign(bridge);
          expect(across, level+' signed inverse motion in px').toBeGreaterThan(.5*scale*Math.abs(bridge)/100);
          expect(Math.abs(x*dx/length+y*dy/length), level+' longitudinal drift').toBeLessThan(1e-8);
        }
      }
    }
  });
}

it('requires the upper boundary on each side of the observed ridge', () => {
  for (const [upper, side] of [[122,0],[351,1]]) {
    const { faces, matrix } = bridgePose();
    faces[0][upper] = { ...faces[0][6], x: NaN };
    const { frame } = evaluateFace(faces,[matrix],size,size,'filter');
    expect(frame.regions.bridgeWalls[side].visibility).toBe(0);
    expect(frame.regions.bridgeWalls[1 - side].visibility).toBe(1);
  }
});

it('pins ridge, root, lateral base and lower nose with other controls at their endpoints', () => {
  for (const yaw of [-30, 0, 30]) {
    const { points: p, source } = projected(yaw,-3,8,.8,.05);
    const fixed = [6, 5, 168, 197, 195, 174, 399, 4, 1, 2, 98, 327, 64, 294, 75, 290, 79, 309, 0, 8, 10, 152];
    const points = fixed.map(i=>p[i]);
    for (let t=0; t<=1; t+=.05) points.push(mix(p[197],p[195],t));
    const other = ['width','projection','tip','tipSize','alarLift','nostrilExposure','nostrilWidth','columella'];
    for (let mask=0; mask<256; mask++) {
      const base = Object.fromEntries(other.map((key,i)=>[key, mask & (1<<i) ? 100 : -100]));
      for (const pos of points) {
        const q=source(pos,base);
        for (const bridge of [-100,100]) {
          const m=source(pos,{...base,bridge});
          expect(Math.hypot(m.x-q.x,m.y-q.y)).toBeLessThan(1e-8);
        }
      }
    }
  }
});

it('keeps both extreme width mappings ordered and recovers the same source contour on a return turn', () => {
  const seen = new Map();
  for (const yaw of [0,15,30,45,65,45,30,15,0,-15,-30,-45,-65,-45,-30,-15,0]) {
    const { points:p,source }=projected(yaw,0,10,.7,.05);
    const dx=p[195].x-p[197].x,dy=p[195].y-p[197].y,len=Math.hypot(dx,dy);
    const n={x:dy/len,y:-dx/len}, samples=[];
    for (const bridge of [-100,100]) for(const level of [-.5,.25,.75,1.25]) {
      const center=mix(p[197],p[195],level);
      let previous=-Infinity;
      for(let d=-30;d<=30;d+=.25){
        const point={x:center.x+d*n.x,y:center.y+d*n.y};
        const q=source(point,{bridge});
        const mapped=(q.x-center.x)*n.x+(q.y-center.y)*n.y;
        expect((mapped-previous)/.25).toBeGreaterThan(.25);
        previous=mapped;
        samples.push(mapped);
      }
    }
    if (seen.has(yaw)) expect(samples).toEqual(seen.get(yaw));
    seen.set(yaw,samples);
  }
});

it('preserves the local sampling grid at mixed slider limits on both turns', () => {
  const keys = ['bridge','width','projection','tip','tipSize','alarLift','nostrilWidth','nostrilExposure','columella'];
  for (const yaw of [-39,-24,0,24,39]) {
    const { source, points:p }=projected(yaw,3,9,.75,0);
    const step=.05;
    let minimum=Infinity;
    for (let bits=0; bits<512; bits++) {
      const settings=Object.fromEntries(keys.map((key,i)=>[key,bits & (1<<i) ? 100 : -100]));
      for(const t of [.1,.3,.5,.7,.9]){
        const ridge=mix(p[6],p[5],t);
        for(const edge of [p[174],p[399]]) for(const u of [.15,.35,.55,.75,.95]){
          const pt={x:ridge.x+(edge.x-p[197].x)*u,y:ridge.y+(edge.y-p[197].y)*u};
          const q=source(pt,settings), x=source({x:pt.x+step,y:pt.y},settings), y=source({x:pt.x,y:pt.y+step},settings);
          minimum=Math.min(minimum,((x.x-q.x)*(y.y-q.y)-(x.y-q.y)*(y.x-q.x))/(step*step));
        }
      }
    }
    console.log('bridge minimum sampled Jacobian',yaw,minimum);
    expect(minimum).toBeGreaterThan(.05);
  }
});
