// Independent image probes for the checked-in portrait and its projected surface.
import assert from 'node:assert/strict';
import { projectedFace } from './fixtures/continuous-pose.mjs';
import { expectedShift } from './pose-reference.mjs';

export function nativeTipMotion({zero, value}) {
  // Find where original pores moved. Coordinates refer to the 1254px portrait.
  const track = (cx, cy) => {
    let best = Infinity, shift;
    for (let dy = -6; dy <= 6; dy++) for (let dx = -7; dx <= 7; dx++) {
      let error = 0;
      for (let y = cy-3; y <= cy+3; y++) for (let x = cx-3; x <= cx+3; x++) {
        const a = 4*(y*zero.width+x), b = 4*((y+dy)*zero.width+x+dx);
        for (let c=0; c<3; c++) error += Math.abs(zero.data[a+c]-value.data[b+c]);
      }
      if (error < best) { best = error; shift = [dx, dy]; }
    }
    return shift;
  };
  let aperturePixels = 0, apertureChanges = 0;
  for (let y = 668; y <= 696; y++) for (let x=575; x<=695; x++) {
    const i = 4*(y*zero.width+x);
    if (zero.data[i+1] < 95) {
      aperturePixels++;
      if ([0,1,2].some(c => Math.abs(zero.data[i+c]-value.data[i+c]) > 1)) apertureChanges++;
    }
  }
  return { left: track(615,664), right: track(652,664), upper: track(633,653), lower: track(634,677),
    aperturePixels, apertureChanges };
}

export async function checkTipGrid({ page, change, pixels, slider }) {
  const results = [];
  const labels = ['콧볼 폭(외측)', '콧대 폭', '옆모습 콧대', '코끝 상하', '코끝 크기', '콧날개 상하', '콧구멍 윗선', '비주 상하', '콧볼 폭(내측)'];
  const set = async values => {
    for (const [i, value] of values.entries()) await slider(labels[i]).fill(String(value));
  };
  for (const yaw of [0, 45, -45]) {
    const pose = projectedFace(yaw), p = pose.faces[0];
    const mid = (a,b) => ({ x: (a.x+b.x)/2, y: (a.y+b.y)/2 });
    const apex = mid(p[1],p[4]);
    const probes = [mid(p[44],p[45]), mid(p[274],p[275]), p[4], mid(p[1],p[19]), apex];
    pose.samples.tipSize = probes;
    const sides = yaw ? [pose.near] : [0,1];
    const guard = [p[5],p[2],p[0], ...sides.flatMap(s => (s ? [294,309,289,458,326] : [64,79,59,238,97]).map(i => p[i]))];
    await page.evaluate(pose => { window.__profile.aperturePose = pose; window.__profile.tipGrid = true; }, pose);
    await change(yaw); await set(labels.map(() => 0)); await pixels('tipNeutral');
    const measure = (key, guard) => page.evaluate(({probes,guard,key}) => {
      const off = window.__pixels.tipNeutral, on = window.__pixels[key], w = on.width;
      function patch(point, radius, fn) {
        const cx=Math.floor(point.x*w), cy=Math.floor(point.y*w);
        for (let y=cy-radius; y<=cy+radius; y++) for (let x=cx-radius; x<=cx+radius; x++) fn(4*(y*w+x));
      }
      const shifts = probes.map(pt => {
        const sum=[0,0];
        patch(pt,3,i => { for(let c=0;c<2;c++) sum[c]+=on.data[i+c]-off.data[i+c]; });
        return sum.map(n => n/49);
      });
      let maxProtected = 0;
      for (const pt of guard) patch(pt,1,i => {
        for (let c=0;c<3;c++) maxProtected = Math.max(maxProtected,Math.abs(on.data[i+c]-off.data[i+c]));
      });
      return { shifts, maxProtected };
    }, { probes, guard, key });
    for (const amount of [-100,100]) {
      await slider('코끝 크기').fill(String(amount)); await pixels('tipOn');
      const measured = await measure('tipOn', guard);
      const sign = Math.sign(amount), shifts = measured.shifts, context = JSON.stringify({yaw,amount,...measured});
      for (const s of sides) assert.ok(shifts[s][0] * sign * (s ? -1 : 1) > 1, context);
      assert.ok(shifts[2][1]*sign > .5 && shifts[3][1]*sign < -.5, context);
      assert.ok(Math.hypot(...shifts[4]) < .6 && measured.maxProtected <= 1, context);
      for (const [c,axis] of ['x','y'].entries()) {
        expectedShift(pose,'tipSize',amount,false,960,axis).forEach((v,i) => assert.ok(Math.abs(v-shifts[i][c]) <= 1.25, context));
      }
      results.push({ yaw, amount, ...measured });
    }
    for (const sign of [-1,1]) {
      const values = [100,-100,-100,100,100,-100,100,-100,100].map(n => n*sign);
      const keys = ['width','bridge','projection','tip','tipSize','alarLift','nostrilExposure','columella','nostrilWidth'];
      const adjustments = Object.fromEntries(keys.map((key,i) => [key,values[i]]));
      await set(values);
      await pixels('combinedTip');
      const minimum = await page.evaluate(apex => {
        const im=window.__pixels.combinedTip, w=im.width;
        const avg = (x,y,c) => {
          let sum=0;
          for(let j=-1;j<=1;j++) for(let i=-1;i<=1;i++) sum+=im.data[((y+j)*w+x+i)*4+c];
          return sum/9;
        };
        let minimum=Infinity;
        for(let dy=-24;dy<=24;dy+=4) for(let dx=-24;dx<=24;dx+=4) {
          const x=Math.floor(apex.x*w)+dx, y=Math.floor(apex.y*w)+dy, r=avg(x,y,0), g=avg(x,y,1);
          minimum=Math.min(minimum,((avg(x+8,y,0)-r)*(avg(x,y+8,1)-g)-(avg(x,y+8,0)-r)*(avg(x+8,y,1)-g))/64);
        }
        return minimum;
      },apex);
      assert.ok(minimum>0, JSON.stringify({yaw,sign,minimum}));
      const {shifts} = await measure('combinedTip', []);
      let maxError = 0;
      for (const [c,axis] of ['x','y'].entries()) {
        const predicted = expectedShift(pose,'tipSize',adjustments,false,960,axis);
        predicted.forEach((v,i) => { maxError = Math.max(maxError,Math.abs(v-shifts[i][c])); });
      }
      assert.ok(maxError <= 1.25, JSON.stringify({yaw,sign,shifts,maxError}));
      results.push({yaw, combinedSign:sign, minGridArea:minimum, maxError});
      await set(labels.map(() => 0));
    }
  }
  await page.evaluate(() => { delete window.__profile.tipGrid; delete window.__profile.aperturePose; });
  await change(0);
  return results;
}
