// Known projected landmarks on the two-channel coordinate ramp. Delta is
// inverse source sampling in pixels, relative to this same pose and slider mix.
import assert from 'node:assert/strict';
import { projectedFace } from './fixtures/continuous-pose.mjs';
import { expectedShift } from './pose-reference.mjs';

// Integer-pixel texture matches in the original 1254px synthetic portrait.
export function sillPatchMotion({ zero, value }) {
  return [[570,678],[607,696],[696,678],[659,696],[634,749]].map(([cx,cy]) => {
    let best = Infinity, shift = 0;
    for (let dy=-14; dy<=14; dy++) {
      let error = 0;
      for (let y=cy-3; y<=cy+3; y++) for (let x=cx-3; x<=cx+3; x++) {
        for (let c=0; c<3; c++) error += Math.abs(zero.data[4*(y*zero.width+x)+c] - value.data[4*((y+dy)*zero.width+x)+c]);
      }
      if (error < best) { best = error; shift = dy; }
    }
    return shift;
  });
}

export function measureSill({ probes, wings, base, lip, visible }) {
  const { sillOff: off, sillOn: on } = window.__pixels, w = on.width;
  const pixel = (im, x, y, c) => im.data[(y*w+x)*4+c];
  const shifts = probes.map(p => {
    const delta = [0, 0];
    for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) {
      const u = Math.floor(p.x*w)+x, v = Math.floor(p.y*w)+y;
      for (let c = 0; c < 2; c++) delta[c] += pixel(on,u,v,c) - pixel(off,u,v,c);
    }
    return delta.map(n => n/49);
  });
  const span = [base, ...visible.map(i => wings[i])];
  const xmin = Math.min(...span.map(p => p.x*w)), xmax = Math.max(...span.map(p => p.x*w));
  const ymin = Math.min(...span.map(p => p.y*w)), ymax = Math.max(...span.map(p => p.y*w));
  let outside = 0, lipChanges = 0, hidden = 0;
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
    const i = 4*(y*w+x);
    if (off.data[i] === on.data[i] && off.data[i+1] === on.data[i+1] && off.data[i+2] === on.data[i+2]) continue;
    if (x < xmin-30 || x > xmax+30 || y < ymin-38 || y > ymax+38) outside++;
    if (y >= Math.floor(lip.y*w)-3) lipChanges++;
    if (visible.length === 1 && (x-base.x*w)*(visible[0] ? -1 : 1) > 4) hidden++;
  }
  // Read signed cell areas across the join and outer cap, including the
  // transition into stationary pixels. Both ramp channels advance 1 level/px.
  let minArea = Infinity;
  for (let y = Math.floor(ymin)-24; y <= ymax+16; y += 4) {
    for (let x = Math.floor(xmin)-16; x <= xmax+16; x += 4) {
      const mean = (u,v,c) => {
        let sum = 0;
        for (let dy=-1; dy<=1; dy++) for (let dx=-1; dx<=1; dx++) sum += pixel(on,u+dx,v+dy,c);
        return sum/9;
      };
      const r = mean(x,y,0), g = mean(x,y,1);
      const det = (mean(x+8,y,0)-r)*(mean(x,y+8,1)-g) - (mean(x,y+8,0)-r)*(mean(x+8,y,1)-g);
      minArea = Math.min(minArea, det/64);
    }
  }
  return { shifts, outside, lipChanges, hidden, minArea };
}

export async function checkAlarSill({ page, change, pixels, slider }) {
  const rows = [];
  const mix = { width:-65, bridge:55, projection:50, tip:40, tipSize:-70, nostrilExposure:60, columella:-80, nostrilWidth:75 };
  const labels = ['콧볼 폭(외측)','콧대 폭','옆모습 콧대','코끝 상하','코끝 크기','콧구멍 윗선','비주 상하','콧볼 폭(내측)'];
  for (const yaw of [-45,-24,0,24,45]) {
    const pose = projectedFace(yaw), face = pose.faces[0];
    const visible = Math.abs(yaw) === 45 ? [pose.near] : [0,1];
    const probes = pose.samples.alarLift = [64,98,97,294,327,326].map(i => face[i]);
    await page.evaluate(pose => { window.__profile.aperturePose = pose; window.__profile.tipGrid = true; }, pose);
    await change(yaw);
    for (const combined of [false,true]) {
      const settings = combined ? mix : {};
      for (const [i,key] of Object.keys(mix).entries()) await slider(labels[i]).fill(String(settings[key] ?? 0));
      await slider('콧날개 상하').fill('0'); await pixels('sillOff');
      for (const alarLift of [-100,100]) {
        await slider('콧날개 상하').fill(String(alarLift)); await pixels('sillOn');
        const measured = await page.evaluate(measureSill, { probes, base:face[2], lip:face[0], wings:pose.probes, visible });
        const row = { yaw, combined, alarLift, ...measured };
        let maxError = 0;
        for (const [c,axis] of ['x','y'].entries()) {
          const before = expectedShift(pose,'alarLift',settings,false,960,axis);
          const after = expectedShift(pose,'alarLift',{...settings, alarLift},false,960,axis);
          after.forEach((v,i) => { maxError = Math.max(maxError, Math.abs(v-before[i]-measured.shifts[i][c])); });
        }
        const message = JSON.stringify({ ...row, maxError });
        for (const [i,shift] of measured.shifts.entries()) {
          if (visible.includes(Math.floor(i/3))) assert.ok(shift[1]*Math.sign(alarLift) > .5, message);
          else assert.deepEqual(shift, [0,0], message);
        }
        assert.ok(maxError <= 1.25 && measured.minArea > 0, message);
        assert.equal(measured.outside + measured.hidden + measured.lipChanges, 0, message);
        rows.push({ ...row, maxError });
      }
    }
  }
  await slider('콧날개 상하').fill('0');
  for (const label of labels) await slider(label).fill('0');
  await page.evaluate(() => { delete window.__profile.tipGrid; delete window.__profile.aperturePose; });
  await change(0);
  return rows;
}
