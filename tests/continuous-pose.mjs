// Use the production UI, pipeline and WebGL renderer. Only inference and the device are fixtures.
import assert from 'node:assert/strict';
import { _electron as electron, expect } from '@playwright/test';
import { isolatedLaunch } from './electron-launch.mjs';
import { expectedShift } from './pose-reference.mjs';
import { expandControls } from './synthetic-camera.mjs';
import { projectedFace, rimRuler, yawSequence } from './fixtures/continuous-pose.mjs';

const baseline = process.argv.includes('--baseline');
const poses = yawSequence.map(yaw => projectedFace(yaw, Math.abs(yaw) >= 39 ? 'misplaced' : undefined));
for (const fault of baseline ? [] : ['missing', 'multiple', 'crop']) poses.push(projectedFace(42, fault), projectedFace(42));
const app = await electron.launch(await isolatedLaunch());
try {
  const page = await app.firstWindow();
  await page.addInitScript(poses => {
    const w = 960, src = document.createElement('canvas'); src.width = src.height = w;
    const ctx = src.getContext('2d'), grid = ctx.createImageData(w, w);
    for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      grid.data.set([Math.max(0, Math.min(255, x - 355)), Math.max(0, Math.min(255, y - 395)), 110, 255], i);
    }
    ctx.putImageData(grid, 0, 0);
    // A binary corner tag survives video color conversion. Decode it from the actual bitmap
    // to pair the projected landmarks with that frame, including out-of-order delivery.
    const state = window.__poseTest = { poses, index: 0, last: -1, delivered: 0 };
    function draw() {
      for (let bit = 0; bit < 7; bit++) {
        ctx.fillStyle = state.index & (1 << bit) ? 'white' : 'black'; ctx.fillRect(bit * 8, 0, 8, 16);
      }
    }
    navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'videoinput', deviceId: 'synthetic', label: '합성 입력' }];
    navigator.mediaDevices.getUserMedia = async () => {
      draw(); setInterval(draw, 33); return src.captureStream(30);
    };
    const tag = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    window.Worker = class {
      postMessage(message) {
        if (message.type === 'init') {
          queueMicrotask(() => this.onmessage({ data: { type: 'ready', delegate: 'fixture' } })); return;
        }
        const bitmap = message.bitmap;
        tag.drawImage(bitmap, 0, 0, 56, 16, 0, 0, 56, 16);
        const bits = tag.getImageData(0, 8, 56, 1).data;
        let index = 0;
        for (let bit = 0; bit < 7; bit++) if (bits[(bit * 8 + 4) * 4] > 127) index |= 1 << bit;
        const pose = poses[index];
        if (!pose) throw Error('Unrecognized frame tag ' + index);
        queueMicrotask(() => {
          this.onmessage({ data: { ...message, type: 'result', faces: pose.faces, matrices: [pose.matrix], inferenceMs: 0 } });
          state.last = index; state.delivered++;
        });
      }
      terminate() {}
    };
  }, poses);
  await page.reload();
  const button = name => page.getByRole('button', { name, exact: true });
  const tab = name => page.getByRole('tab', { name, exact: true });
  const slider = name => page.getByRole('slider', { name, exact: true });
  await button('웹캠 연결').click(); await expandControls(page);
  await button('보정 없음').click(); await button('가상 보기').click();
  await button('초기화').click();
  const gpu = await page.locator('[data-testid=simulation-canvas]').evaluate(canvas => {
    const gl = canvas.getContext('webgl2'), info = gl.getExtension('WEBGL_debug_renderer_info');
    return info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
  });
  assert.ok(gpu && !/swiftshader|llvmpipe|software/i.test(gpu), 'Hardware WebGL2 required: ' + gpu);
  console.log('Renderer', gpu, 'target', process.env.NOSEVIEW_EXECUTABLE ?? 'electron .',
    'source', process.env.NOSEVIEW_SOURCE_SHA256 ?? '(development)');

  async function replay(control, amount, filter, mirror, expanded) {
    const label = { alarLift: '콧날개 상하', nostrilExposure: '콧구멍 윗선', columella: '비주 상하', tipSize: '코끝 크기' }[control];
    await tab('상담 시뮬레이션').click(); await button('초기화').click(); await slider(label).fill(String(amount));
    if (filter) {
      await tab('실시간 필터').click();
      await expect(page.locator('.filter-summary')).toContainText(label + ' ' + (amount > 0 ? '+' : '') + amount);
    }
    await page.getByLabel('거울 보기', { exact: true }).setChecked(mirror);
    if (expanded !== await button('카메라 화면 원래 크기').isVisible()) {
      await button(expanded ? '카메라 화면 확대' : '카메라 화면 원래 크기').click();
    }
    const metrics = await page.evaluate(async ({ control, amount, filter, mirror, length }) => {
      const st = window.__poseTest, canvas = document.querySelector('[data-testid=simulation-canvas]');
      const copy = document.createElement('canvas'); copy.width = canvas.width; copy.height = canvas.height;
      const ctx = copy.getContext('2d', { willReadFrequently: true }), w = canvas.width;
      const roi = { x: 300, y: 265, w: 360, h: 390 }, rows = [];
      const tick = () => new Promise(resolve => requestAnimationFrame(resolve));
      const status = () => document.querySelector('.tracking-status')?.textContent;
      for (let index = 0; index < st.poses.length; index++) {
        const pose = st.poses[index], unsafe = index >= length && (index - length) % 2 === 0;
        st.index = index;
        const start = performance.now(), previous = st.delivered;
        while (st.last !== index || st.delivered === previous || (index >= length && (
          unsafe ? !/가운데|한 분만|전체/.test(status()) : !document.querySelector('.tracking-status.valid')))) {
          if (performance.now() - start > 4000) throw Error('Frame ' + index + ': ' + status() + ' / tag ' + st.last);
          await tick();
        }
        if (index >= length && !unsafe) {
          // The status turns valid when lock returns, then the pipeline eases the
          // effect in over 120 ms. Measure a frame delivered after that ramp.
          const ready = performance.now();
          while (performance.now() - ready < 180) await tick();
          const delivered = st.delivered;
          while (st.delivered === delivered) await tick();
        }
        await tick(); await tick();
        ctx.drawImage(canvas, 0, 0);
        // Read the frame identifier from the same rendered copy as the nose pixels.
        const tag = ctx.getImageData(mirror ? w - 56 : 0, 8, 56, 1).data;
        let renderedIndex = 0;
        for (let bit = 0; bit < 7; bit++) {
          const x = bit * 8 + 4;
          if (tag[(mirror ? 55 - x : x) * 4] > 127) renderedIndex |= 1 << bit;
        }
        if (renderedIndex !== index) throw Error('Expected frame ' + index + ', rendered ' + renderedIndex);
        const data = ctx.getImageData(roi.x, roi.y, roi.w, roi.h).data;
        if (!amount) (st.neutral ??= [])[index] = data;
        const neutral = st.neutral[index];
        const anchors = pose.samples[control];
        const centers = anchors.map(p => ({ x: mirror ? w - 1 - Math.floor(p.x * w) : Math.floor(p.x * w), y: Math.floor(p.y * w) }));
        let changed = 0, leak = 0;
        const shifts = centers.map(c => {
          const sum = [0,0];
          for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) {
            const i = ((c.y - roi.y + y) * roi.w + c.x - roi.x + x) * 4 + 1;
            sum[0] += data[i-1] - neutral[i-1];
            sum[1] += data[i] - neutral[i];
          }
          return sum.map(v => v / 49);
        });
        const signed = shifts.map(d => d[1]);
        for (let i = 1; i < data.length; i += 4) {
          if (data[i] === neutral[i] && data[i - 1] === neutral[i - 1] && data[i + 1] === neutral[i + 1]) continue;
          changed++;
          const x = roi.x + (i >> 2) % roi.w, y = roi.y + Math.floor((i >> 2) / roi.w);
          if (anchors.length === 2 && Math.abs(pose.yaw) >= 39 && Math.hypot(x - centers[pose.near].x, y - centers[pose.near].y) > 40) leak++;
        }
        const input = document.getElementById('adjust-' + control);
        rows.push({ index, yaw: pose.yaw, signed, shifts, changed, leak, unsafe, near: anchors.length === 2 ? pose.near : 0,
          saved: Number(input.value), enabled: !input.disabled, exportable: !document.querySelector('.export-button').disabled });
      }
      st.index = 0;
      const end = performance.now() + 4000;
      while (st.last !== 0) {
        if (performance.now() >= end) throw Error('Frontal frame did not return');
        await tick();
      }
      await tick(); await tick();
      return rows;
    }, { control, amount, filter, mirror, length: yawSequence.length });
    if (expanded) await button('카메라 화면 원래 크기').click();
    return metrics;
  }

  const normal = new Map();
  for (const filter of [false, true]) for (const mirror of baseline ? [false] : [false, true]) {
    for (const [control, amount] of [['alarLift', 85], ['nostrilExposure', -80], ...(baseline ? [] : [['nostrilExposure', 100]]), ['columella', 90], ['tipSize', 95]]) {
      await replay(control, 0, filter, mirror, mirror);
      const rows = await replay(control, amount, filter, mirror, mirror);
      const name = JSON.stringify({ filter, mirror, expanded: mirror, control, amount });
      if (baseline) {
        // Diagnose the two independent losses in the unchanged starting package.
        for (const yaw of [-45, -24, 0, 24, 45]) {
          const r = rows.find(r => r.yaw === yaw);
          const shouldMove = yaw === 0 || (filter && Math.abs(yaw) === 24);
          assert.equal(r.changed > 0, shouldMove, 'starting package ' + name + ' ' + JSON.stringify(r));
          console.log('BASELINE', name, yaw, r.changed, r.signed);
        }
        continue;
      }
      const presentation = filter + control + amount;
      const normalized = new Map();
      if (!mirror) normal.set(presentation, rows);
      for (const [i, row] of rows.entries()) {
        const pos = name + ' ' + JSON.stringify(row);
        if (mirror) {
          for (const side of row.signed.keys()) {
            assert.ok(Math.abs(row.signed[side] - normal.get(presentation)[i].signed[side]) <= 1, 'mirror/zoom ' + pos);
          }
        }
        const expected = expectedShift(poses[i], control, amount, filter, 960);
        for (const side of row.signed.keys()) {
          // The ramp is encoded and read back in 8-bit video/color space.
          assert.ok(Math.abs(row.signed[side] - expected[side]) <= 1.25, 'CPU vs GPU: ' + expected + ' ' + pos);
        }
        if (control === 'nostrilExposure' && !row.unsafe) {
          const horizontal = expectedShift(poses[i], control, amount, filter, 960, 'x');
          for (const [s, [x]] of row.shifts.entries()) {
            assert.ok(Math.abs(x - horizontal[s]) <= 1.25, 'horizontal CPU vs GPU ' + pos);
            if (mirror) assert.ok(Math.abs(x - normal.get(presentation)[i].shifts[s][0]) <= 1, 'mirror ' + pos);
          }
          const { normal: n, gap } = rimRuler(poses[i].faces[0], row.near);
          const [x,y] = row.shifts[row.near];
          const ratio = (x*n.x + y*n.y)/(960*gap);
          assert.ok(ratio*Math.sign(amount) > .05, 'normalized visible patch ' + pos);
          if (normalized.has(-row.yaw)) {
            // Independent 7x7 samples of the two differently sized apertures.
            // Allow one quantized source pixel on each corresponding patch.
            const opposite = normalized.get(-row.yaw);
            assert.ok(Math.abs(ratio-opposite.ratio) <= (1/gap+1/opposite.gap)/960, 'opposite yaw ' + pos);
          }
          normalized.set(row.yaw, { ratio, gap });
          if (Math.abs(row.yaw) >= 39) assert.deepEqual(row.shifts[1-row.near], [0,0], pos);
        }
        assert.equal(row.saved, amount, pos);
        if (!filter) {
          assert.equal(row.exportable, !row.unsafe && Math.abs(row.yaw) <= 20, pos);
          assert.equal(row.enabled, !row.unsafe, pos);
        }
        if (row.unsafe) { assert.equal(row.changed, 0, pos); continue; }
        const visible = row.signed[row.near] * Math.sign(control === 'tipSize' ? -amount : amount);
        assert.ok(visible > .5, pos);
        if (i < yawSequence.length && row.signed.length === 2 && Math.abs(row.yaw) >= 39) {
          assert.equal(row.signed[1 - row.near], 0, pos); assert.equal(row.leak, 0, pos);
        }
        if (i && i < yawSequence.length) {
          // Each side has its own neutral and its own frontal response. Compare the
          // same anatomical side across a step, even when the sign of yaw changes.
          const previous = rows[i - 1].signed[row.near];
          assert.ok(Math.abs(row.signed[row.near] - previous) <= Math.max(1.2, .35 * Math.abs(rows[0].signed[row.near])), pos);
          if (row.yaw === rows[i - 1].yaw) assert.deepEqual(row.signed, rows[i - 1].signed, pos);
          if (row.yaw === 0) assert.deepEqual(row.signed, rows[0].signed, pos);
        }
      }
      console.log('PASS', name, rows.length, 'samples', JSON.stringify(rows.filter((r,i) => [0,45,-45].includes(r.yaw) && r.yaw !== rows[i-1]?.yaw).map(r => [r.yaw,r.signed])));
    }
  }
} finally { await app.close(); }
