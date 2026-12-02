import { _electron as electron, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { isolatedLaunch } from './electron-launch.mjs';
import { projectedFace } from './fixtures/continuous-pose.mjs';
import { checkAlarSill } from './alar-sill-pixels.mjs';
import { measureUpperRim } from './upper-rim-pixels.mjs';
import { checkTipGrid } from './tip-size-pixels.mjs';
import { expectedShift } from './pose-reference.mjs';
import { expandControls } from './synthetic-camera.mjs';

// Rendering/state boundary test: replace inference with known rotated 3D points.
// This does NOT assert that MediaPipe detects a human at these angles. The normal
// E2E suite runs the real model; physical profile tracking is separately verified.
const report = { checkedAt: new Date().toISOString(), status: 'running', executable: process.env.NOSEVIEW_EXECUTABLE ?? 'electron .',
  sourceSha256: process.env.NOSEVIEW_SOURCE_SHA256 ?? null, kind: 'known-landmarks-real-gpu', checks: [] };
const app = await electron.launch(await isolatedLaunch()); const page = await app.firstWindow(); page.setDefaultTimeout(10000);
const button = name => page.getByRole('button', { name, exact: true });
const tab = name => page.getByRole('tab', { name, exact: true });
const slider = name => page.getByRole('slider', { name, exact: true });
const check = (name, detail) => { report.checks.push({ name, detail }); console.log('PASS', name, detail ?? ''); };
await page.addInitScript(sample => {
  const base = Array.from({ length: 478 }, () => ({ x: .5, y: .5, z: 0 }));
  Object.assign(base, { 1: { x: .5, y: .53, z: -.12 }, 2: { x: .5, y: .58, z: -.06 },
    168: { x: .5, y: .4, z: -.03 }, 98: { x: .44, y: .55, z: -.05 }, 327: { x: .56, y: .55, z: -.05 },
    33: { x: .35, y: .39, z: 0 }, 263: { x: .65, y: .39, z: 0 }, 10: { x: .5, y: .16, z: 0 },
    152: { x: .5, y: .83, z: 0 }, 234: { x: .26, y: .5, z: 0 }, 454: { x: .74, y: .5, z: 0 } });
  window.__profile = { yaw: 0, faces: 1, delivered: 0, pixel: 0 };
  window.Worker = class {
    onmessage = null; stopped = false;
    postMessage(message) {
      if (message.type === 'init') { queueMicrotask(() => this.onmessage?.({ data: { type: 'ready', delegate: 'GPU' } })); return; }
      const state = window.__profile, rad = state.yaw * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad);
      const face = (state.detailed ? sample : base).map(p => ({ x: .5 + (p.x - .5) * c - p.z * s, y: p.y, z: (p.x - .5) * s + p.z * c }));
      if (state.cheekX !== undefined) face[state.yaw > 0 ? 454 : 234].x = state.cheekX;
      if (state.invalidRegion) face[4].x = NaN; // Shared tip anchor; a single lateral failure is tested separately.
      if (state.shortLip) Object.assign(face[0], { x: .505384814542362, y: .571635533285865 });
      const data = { ...message, type: 'result', faces: Array.from({ length: state.faces }, () => face),
        matrices: [[c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, -50, 1]], inferenceMs: 0 };
      if (state.aperturePose) {
        data.faces = state.aperturePose.faces; data.matrices = [state.aperturePose.matrix];
      }
      queueMicrotask(() => { if (this.stopped) message.bitmap.close(); else { state.delivered++; state.lastFaces = data.faces.length; this.onmessage?.({ data }); } });
    }
    terminate() { this.stopped = true; }
  };
  navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'videoinput', deviceId: 'profile-fixture', groupId: '', label: '프로필 GPU 검사' }];
  navigator.mediaDevices.getUserMedia = async () => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 960; const ctx = canvas.getContext('2d');
    const ramp = ctx.createImageData(960, 960), tipGrid = ctx.createImageData(960, 960);
    const flat = ctx.createImageData(960, 960), textured = ctx.createImageData(960, 960);
    for (let y = 0; y < 960; y++) for (let x = 0; x < 960; x++) {
      const i = (y * 960 + x) * 4, noise = ((x + y) % 2 ? 15 : -15);
      const grey = Math.max(0, Math.min(255, x - 355));
      ramp.data.set([grey, grey, grey, 255], i);
      tipGrid.data.set([grey, y - 395, 110, 255], i);
      flat.data.set([Math.round(x / 959 * 255), Math.round(y / 959 * 255), 100, 255], i);
      textured.data.set([Math.round(x / 959 * 255) + noise, Math.round(y / 959 * 255) + noise, 100 + noise, 255], i);
    }
    const draw = () => ctx.putImageData(window.__profile.tipGrid ? tipGrid : window.__profile.aperturePose ? ramp : window.__profile.texture ? textured : flat, 0, 0);
    draw(); window.__profile.timer = setInterval(draw, 33); return canvas.captureStream(30);
  };
}, JSON.parse(await readFile(new URL('./fixtures/synthetic-landmarks.json', import.meta.url), 'utf8')).points);
async function pixels(key) {
  await page.locator('[data-testid=simulation-canvas]').evaluate(async (canvas, key) => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const copy = document.createElement('canvas'); copy.width = canvas.width; copy.height = canvas.height;
    const ctx = copy.getContext('2d'); ctx.drawImage(canvas, 0, 0);
    (window.__pixels ??= {})[key] = ctx.getImageData(0, 0, copy.width, copy.height);
  }, key);
}
async function change(yaw, faces = 1) {
  const n = await page.evaluate(([yaw, faces]) => { Object.assign(window.__profile, { yaw, faces }); return window.__profile.delivered; }, [yaw, faces]);
  await expect.poll(() => page.evaluate(() => window.__profile.delivered)).toBeGreaterThan(n + 2);
}
async function difference(a, b, channel = 0) {
  return page.evaluate(([a, b, channel]) => {
    const one = window.__pixels[a], two = window.__pixels[b]; let changed = 0, signed = 0, outside = 0;
    for (let i = 0; i < one.data.length; i += 4) {
      const d = two.data[i + channel] - one.data[i + channel]; if (Math.abs(d) <= (channel === 1 ? 0 : 1)) continue;
      changed++; signed += d; const x = i / 4 % one.width, y = Math.floor(i / 4 / one.width);
      if (x < one.width * .2 || x > one.width * .8 || y < one.height * .25 || y > one.height * .7) outside++;
    }
    return { changed, signed, outside };
  }, [a, b, channel]);
}
try {
  await page.reload(); await expect(page.getByText('로컬 엔진 준비 완료', { exact: true })).toBeVisible();
  await button('웹캠 연결').click(); await expect(slider('콧볼 폭(외측)')).toBeEnabled(); await expandControls(page);
  await page.getByLabel('거울 보기', { exact: true }).uncheck(); await button('보정 없음').click();
  await slider('옆모습 콧대').fill('100'); await tab('실시간 필터').click();
  const output = {};
  for (const yaw of [-90, -60, 60, 90]) {
    await change(yaw); await expect(page.locator('.tracking-status')).toHaveText('실시간 필터 적용 중');
    await pixels('modified'); await tab('상담 시뮬레이션').click(); await expect(slider('옆모습 콧대')).toBeEnabled();
    await expect(button('비교 이미지 저장')).toBeDisabled(); await button('원본').click(); await pixels('original');
    const result = await difference('original', 'modified'); output[yaw] = result;
    assert.ok(result.changed > 1000, JSON.stringify(result)); assert.equal(result.outside, 0);
    assert.equal(Math.sign(result.signed), -Math.sign(yaw), `Profile projection direction ${yaw}`);
    await tab('실시간 필터').click();
  }
  check('Known ±60/90° landmarks keep actual GPU deformation local, project bridge contour in opposite directions, and preserve strict consultation/export gates', output);

  const jitter = {};
  for (const direction of [-1, 1]) {
    for (const angle of [89.8, 90.2, 89.9, 90.1, 94.5]) {
      const yaw = angle * direction;
      await change(yaw); await expect(page.locator('.tracking-status')).toHaveText('실시간 필터 적용 중');
      await pixels('jitterModified'); await tab('상담 시뮬레이션').click();
      await expect(button('비교 이미지 저장')).toBeDisabled(); await button('원본').click(); await pixels('jitterSource');
      const delta = await difference('jitterSource', 'jitterModified');
      assert.ok(delta.changed > 1000, `profile jitter ${yaw}: ${JSON.stringify(delta)}`);
      assert.equal(Math.sign(delta.signed), -direction); assert.equal(delta.outside, 0);
      jitter[yaw] = delta; await tab('실시간 필터').click();
    }
  }
  check('Current-frame GPU warp remains applied across repeated ±90° estimation crossings while frontal export stays blocked', jitter);

  const cheekStability = {};
  await page.evaluate(() => { window.__profile.detailed = true; });
  for (const mirror of [false, true]) {
    await page.getByLabel('거울 보기', { exact: true }).setChecked(mirror);
    for (const yaw of [-90.1, -90, -89.9, 89.9, 90, 90.1]) {
      await page.evaluate(() => { delete window.__profile.cheekX; });
      await change(yaw); await pixels('cheekBaseline');
      await page.evaluate(yaw => { window.__profile.cheekX = yaw > 0 ? .9 : .1; }, yaw);
      await change(yaw); await pixels('cheekShifted');
      const unchanged = await page.evaluate(() => window.__pixels.cheekBaseline.data.every((v, i) => v === window.__pixels.cheekShifted.data[i]));
      assert.equal(unchanged, true, `cheek jitter at ${yaw}°, mirror ${mirror}`);
      cheekStability[`${yaw}/${mirror}`] = unchanged;
    }
  }
  await page.evaluate(() => { delete window.__profile.cheekX; window.__profile.detailed = false; });
  await page.getByLabel('거울 보기', { exact: true }).uncheck();
  check('Cheek-only landmark jitter across ±90° preserves exact current-frame GPU pixels with mirror on/off', cheekStability);

  await change(0); await tab('상담 시뮬레이션').click(); await slider('옆모습 콧대').fill('0');
  const tipResults = {};
  for (const amount of [-100, 100]) {
    await slider('코끝 상하').fill(String(amount)); await tab('실시간 필터').click();
    for (const yaw of [-90, -60, 0, 60, 90]) {
      await change(yaw); await pixels('tip'); await tab('상담 시뮬레이션').click();
      await button('원본').click(); await pixels('tipSource');
      const horizontal = await difference('tipSource', 'tip'), vertical = await difference('tipSource', 'tip', 1);
      assert.equal(horizontal.changed, 0, `tip up/down must not project outward at ${yaw}°`);
      assert.ok(vertical.changed > 100, JSON.stringify(vertical));
      assert.equal(Math.sign(vertical.signed), Math.sign(amount)); assert.equal(vertical.outside, 0);
      tipResults[`${amount}/${yaw}`] = { horizontal, vertical };
      await tab('실시간 필터').click();
    }
    await change(0); await tab('상담 시뮬레이션').click();
  }
  await slider('코끝 상하').fill('0');
  check('Tip up/down changes only vertical GPU samples in both directions at0/±60/90° without adding projection', tipResults);

  await change(0); await tab('상담 시뮬레이션').click(); await slider('옆모습 콧대').fill('0'); await slider('화면 밝기').fill('25');
  await tab('실시간 필터').click(); await change(90); await pixels('zeroFilter');
  await tab('상담 시뮬레이션').click(); await button('원본').click(); await pixels('zeroOriginal');
  assert.equal((await difference('zeroFilter', 'zeroOriginal')).changed, 0);
  await page.getByLabel('거울 보기', { exact: true }).check(); await pixels('mirrorOriginal');
  await tab('실시간 필터').click(); await pixels('mirrorFilter');
  assert.equal((await difference('mirrorOriginal', 'mirrorFilter')).changed, 0);
  check('Zero profile adjustment preserves corrected source pixels across modes and mirror');

  await change(0); await tab('상담 시뮬레이션').click(); await slider('피부 보정 강도').fill('100');
  await page.evaluate(() => { window.__profile.texture = true; });
  await tab('실시간 필터').click(); await change(45); await pixels('skinFilter');
  await tab('상담 시뮬레이션').click(); await button('원본').click(); await pixels('skinOriginal');
  assert.equal(await page.evaluate(() => window.__pixels.skinFilter.data.every((v, i) => v === window.__pixels.skinOriginal.data[i])), true);
  await slider('피부 보정 강도').fill('0'); await pixels('skinOff');
  assert.ok((await difference('skinOff', 'skinOriginal')).changed > 1000);
  check('At known45° active skin smoothing changes textured pixels and stays exactly equal across zero-warp modes');
  await page.evaluate(() => { window.__profile.texture = false; });

  await change(0); await tab('상담 시뮬레이션').click(); await slider('옆모습 콧대').fill('100');
  await tab('실시간 필터').click();
  await change(90); await expect(page.locator('.tracking-status')).toHaveText('실시간 필터 적용 중');
  const continuity = await page.evaluate(async () => {
    const canvas = document.querySelector('[data-testid=simulation-canvas]');
    const copy = document.createElement('canvas'); copy.width = copy.height = 64; const ctx = copy.getContext('2d');
    const signature = () => { ctx.drawImage(canvas, 0, 0, 64, 64); return ctx.getImageData(0, 0, 64, 64).data; };
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const baseline = signature(), start = performance.now(); let missingAt = null, recovered = false, checked = 0, changes = 0, misses = 0;
    window.__profile.faces = 0;
    while (performance.now() - start < 260) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      if (window.__profile.lastFaces === 0) { missingAt ??= performance.now(); misses++; }
      if (missingAt !== null && performance.now() - missingAt >= 65) window.__profile.faces = 1;
      if (missingAt !== null && window.__profile.lastFaces === 1) recovered = true;
      const current = signature(); checked++;
      if (current.some((value, i) => value !== baseline[i])) changes++;
    }
    window.__profile.faces = 1;
    return { checked, changes, misses, recovered, duration: performance.now() - start };
  });
  assert.ok(continuity.misses > 0 && continuity.recovered, JSON.stringify(continuity));
  assert.equal(continuity.changes, 0, JSON.stringify(continuity));
  check('Brief real Pipeline delivery losses keep the exact corrected GPU image and recover without an off frame', continuity);
  for (const faces of [0, 2]) {
    await change(90, faces);
    await expect(page.locator('.tracking-status')).toHaveText(faces === 0 ? '얼굴을 화면 가운데에 맞춰 주세요' : '한 분만 화면에 들어와 주세요');
    await pixels('blocked'); await tab('상담 시뮬레이션').click(); await button('원본').click(); await pixels('source');
    assert.equal((await difference('source', 'blocked')).changed, 0); await tab('실시간 필터').click();
  }
  await change(90, 1); await expect(page.locator('.tracking-status')).toHaveText('실시간 필터 적용 중');
  await pixels('recovered'); await tab('상담 시뮬레이션').click(); await button('원본').click(); await pixels('source');
  assert.ok((await difference('source', 'recovered')).changed > 1000);
  await change(0); await button('초기화').click(); await button('보정 없음').click();
  await page.getByLabel('거울 보기', { exact: true }).uncheck();
  await page.evaluate(() => { window.__profile.detailed = true; }); await change(0);
  // Known asymmetric pose + a one-level-per-column ramp makes horizontal
  // texture sampling observable independently of the CPU reference.
  const banks = {};
  const renderer = await page.getByTestId('simulation-canvas').evaluate(canvas => {
    const gl = canvas.getContext('webgl2'), info = gl.getExtension('WEBGL_debug_renderer_info');
    return info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
  });
  assert.ok(renderer && !/swiftshader|llvmpipe|software/i.test(renderer), 'Hardware WebGL2 required: ' + renderer);
  for (const yaw of [0, 45, -45]) {
    const pose = projectedFace(yaw);
    const face = pose.faces[0];
    const centers = [[59,238],[289,458]].map(([a,b]) => ({
      x: (face[a].x + face[b].x) / 2, y: (face[a].y + face[b].y) / 2,
      quarterSpan: Math.abs(face[a].x - face[b].x) / 4
    }));
    const probes = pose.samples.nostrilWidth = centers.flatMap(c => [-1,1].map(sign => ({ x: c.x + sign * c.quarterSpan, y: c.y })));
    await page.evaluate(pose => { window.__profile.aperturePose = pose; }, pose);
    await change(yaw); await button('가상 보기').click();
    await slider('콧볼 폭(내측)').fill('0'); await pixels('neutral');
    await expect(button('비교 이미지 저장')).toBeEnabled({ enabled: !yaw });
    for (const amount of [-100, 100]) {
      await slider('콧볼 폭(내측)').fill(String(amount));
      for (const filter of [false, true]) {
        if (filter) await tab('실시간 필터').click();
        await pixels('aperture');
        const result = await page.evaluate(({probes, centers, visible}) => {
          const source = window.__pixels.neutral, out = window.__pixels.aperture, w = out.width;
          const delta = (x,y) => out.data[(y*w+x)*4] - source.data[(y*w+x)*4];
          const shifts = probes.map(p => {
            let sum = 0;
            for (let y=-3; y<=3; y++) for (let x=-3; x<=3; x++) sum += delta(Math.floor(p.x*w)+x, Math.floor(p.y*w)+y);
            return sum/49;
          });
          let outside = 0;
          for (let y=0; y<w; y++) for (let x=0; x<w; x++) {
            if (delta(x,y) && !visible.some(side => Math.abs(x-centers[side].x*w)<34 && Math.abs(y-centers[side].y*w)<19)) outside++;
          }
          return { shifts, outside };
        }, { probes, centers, visible: yaw ? [pose.near] : [0,1] });
        const predicted = expectedShift(pose, 'nostrilWidth', amount, filter, 960, 'x');
        const key = [yaw, amount, filter ? 'filter' : 'preview'].join('/');
        for (const [i, shift] of result.shifts.entries()) {
          const context = key + ' ' + JSON.stringify({ i, ...result, predicted });
          assert.ok(Math.abs(shift - predicted[i]) <= 1.25, context);
          if (yaw && Math.floor(i/2) !== pose.near) assert.equal(shift, 0, context);
          else assert.ok(shift * (i%2 ? -1 : 1) * Math.sign(amount) > .5, context);
        }
        assert.equal(result.outside, 0, key);
        banks[key] = result.shifts;
        if (filter) await tab('상담 시뮬레이션').click();
      }
    }
  }
  await slider('콧볼 폭(내측)').fill('0');
  await page.evaluate(() => { delete window.__profile.aperturePose; }); await change(0);
  check('Each visible aperture expands and contracts horizontally at 0/±45 on the GPU, matching CPU sampling; hidden side and surrounding pixels stay fixed', { renderer, banks });
  check('Dome and infratip texture sampling at 0/±45 matches CPU direction, protects adjacent regions and keeps mixed-extreme grid cells oriented',
    { renderer, rows: await checkTipGrid({ page, change, pixels, slider }) });
  check('Alar and same-side floor move together through both 45° poses with protected lip, ordered cells and mixed controls',
    { renderer, rows: await checkAlarSill({ page, change, pixels, slider }) });
  const rimRows = [];
  const mix = [['콧볼 폭(내측)','nostrilWidth',75], ['코끝 크기','tipSize',-65], ['콧날개 상하','alarLift',50], ['비주 상하','columella',-50]];
  for (const yaw of [-45,-24,0,24,45]) {
    const pose=projectedFace(yaw), face=pose.faces[0];
    await page.evaluate(pose => { Object.assign(window.__profile,{ aperturePose:pose, tipGrid:true }); },pose);
    await change(yaw);
    for (const combined of [false,true]) {
      const values={};
      for (const [label,key,v] of mix) {
        values[key]=combined ? v : 0;
        await slider(label).fill(String(values[key]));
      }
      await slider('콧구멍 윗선').fill('0'); await pixels('rimOff');
      for (const amount of [-100,100]) {
        await slider('콧구멍 윗선').fill(String(amount)); await pixels('rimOn');
        const result=await page.evaluate(measureUpperRim,{ rims:pose.rims, wings:pose.probes, lip:face[0],
          floor:[75,60,305,290,98,97,327,326].map(i=>face[i]), isolated:!combined });
        let maxError=0;
        for (const [c,axis] of ['x','y'].entries()) {
          const before=expectedShift(pose,'nostrilExposure',values,false,960,axis);
          const after=expectedShift(pose,'nostrilExposure',{...values,nostrilExposure:amount},false,960,axis);
          after.forEach((v,i)=>{ maxError=Math.max(maxError,Math.abs(v-before[i]-result.shifts[i][c])); });
        }
        const row={yaw,combined,amount,maxError,...result}, msg=JSON.stringify(row);
        assert.ok(maxError<=1.25 && result.minArea>0,msg);
        assert.equal(result.protectedPixels,0,msg);
        assert.ok(result.shifts[pose.near][1]*Math.sign(amount)>.5,msg);
        if (Math.abs(yaw)===45) assert.deepEqual(result.shifts[1-pose.near],[0,0],msg);
        rimRows.push(row);
      }
    }
  }
  for (const [label] of mix) await slider(label).fill('0');
  await slider('콧구멍 윗선').fill('0');
  await page.evaluate(() => { delete window.__profile.tipGrid; delete window.__profile.aperturePose; });
  await change(0);
  check('Projected upper rims match both CPU displacement channels with pinned floor, wing and lip and positive rendered cell areas', {renderer, rows:rimRows});
  const detailResults = {};
  for (const label of ['콧날개 상하', '콧구멍 윗선', '비주 상하']) {
    for (const amount of [-100, 100]) {
      await change(0); await slider(label).fill(String(amount)); await tab('실시간 필터').click();
      for (const yaw of [-90, -42, -36, 0, 36, 42, 90]) {
        await change(yaw); await pixels('detail'); await tab('상담 시뮬레이션').click(); await button('원본').click(); await pixels('source');
        const delta = await difference('source', 'detail', 1);
        assert.ok(delta.changed > 30, `${label}/${amount}/${yaw}: ${JSON.stringify(delta)}`);
        assert.equal(Math.sign(delta.signed), Math.sign(amount), `${label}/${amount}/${yaw} vertical direction`);
        assert.equal(delta.outside, 0);
        detailResults[`${label}/${amount}/${yaw}`] = delta;
        await tab('실시간 필터').click();
      }
      await change(0); await tab('상담 시뮬레이션').click(); await slider(label).fill('0');
    }
  }
  check('Known full-face landmarks drive both directions of alar, nostril and columella GPU movement at0/±36/42/90° without leaving the nose region', detailResults);
  await slider('비주 상하').fill('100'); await tab('실시간 필터').click(); await change(0); await pixels('detailValid');
  await page.evaluate(() => { window.__profile.invalidRegion = true; }); await change(0); await pixels('invalidDetail');
  await tab('상담 시뮬레이션').click(); await expect(slider('비주 상하')).toBeDisabled(); await button('원본').click(); await pixels('source');
  assert.equal((await difference('source', 'invalidDetail', 1)).changed, 0);
  await page.evaluate(() => { window.__profile.invalidRegion = false; }); await change(0); await expect(slider('비주 상하')).toBeEnabled();
  await tab('실시간 필터').click(); await pixels('detailRecovery');
  assert.equal((await difference('detailValid', 'detailRecovery', 1)).changed, 0); await tab('상담 시뮬레이션').click();
  check('Invalid detail landmarks suppress the detail shader and controls; current-frame recovery restores the exact filter');
  await page.evaluate(() => { window.__profile.shortLip = true; }); await change(0);
  await slider('코끝 상하').fill('100'); await slider('비주 상하').fill('100'); await tab('실시간 필터').click(); await pixels('shortLip');
  await tab('상담 시뮬레이션').click(); await button('원본').click(); await pixels('shortSource');
  const protectedGap = await page.evaluate(() => {
    const image = window.__pixels.shortLip, source = window.__pixels.shortSource;
    let reversals = 0, lipChanges = 0;
    for (let x = Math.floor(image.width * .48); x < image.width * .53; x++) {
      for (let y = Math.floor(image.height * .5); y < image.height * .62; y++) {
        const i = (y * image.width + x) * 4;
        if (image.data[i + 1] < image.data[i - image.width * 4 + 1]) reversals++;
        if (y > image.height * .572 && image.data[i + 1] !== source.data[i + 1]) lipChanges++;
      }
    }
    return { reversals, lipChanges };
  });
  assert.equal(protectedGap.reversals, 0); assert.equal(protectedGap.lipChanges, 0);
  assert.ok((await difference('shortSource', 'shortLip', 1)).changed > 100);
  check('Combined maximum tip and columella movement keeps GPU sampling ordered above a short lip gap and protects the lip', protectedGap);
  await button('새 상담').click(); await button('새 상담 시작').click();
  await expect(page.locator('.tracking-status')).toHaveText('카메라 연결 대기');
  await expect(page.locator('.photo-stage')).not.toHaveClass(/has-frame/);
  check('Sustained no-face responses clear profile warp after bounded holding, multiple faces block immediately, recovery reapplies current settings, and new consultation clears the preview');
} catch (error) {
  report.failure = error.stack ?? String(error); process.exitCode = 1; console.error(error);
  await page.screenshot({ path: 'qa/profile-filter-failure.png', fullPage: true }).catch(() => {});
} finally {
  report.status = report.failure ? 'failed' : 'passed'; await writeFile('qa/profile-filter-report.json', JSON.stringify(report, null, 2)); await app.close();
}
