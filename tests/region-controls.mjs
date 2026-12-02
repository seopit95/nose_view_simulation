import { _electron as electron, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { isolatedLaunch } from './electron-launch.mjs';
import { nativeRimEdges } from './upper-rim-pixels.mjs';
import { sillPatchMotion } from './alar-sill-pixels.mjs';
import { nativeTipMotion } from './tip-size-pixels.mjs';
import { expandControls, installSyntheticCamera, connectSyntheticCamera } from './synthetic-camera.mjs';

const report = { checkedAt: new Date().toISOString(), status: 'running', executable: process.env.NOSEVIEW_EXECUTABLE ?? 'electron .',
  sourceSha256: process.env.NOSEVIEW_SOURCE_SHA256 ?? null, kind: 'real-model-synthetic-camera', checks: [] };
const app = await electron.launch(await isolatedLaunch()), page = await app.firstWindow(); page.setDefaultTimeout(10000);
const button = name => page.getByRole('button', { name, exact: true });
const slider = name => page.getByRole('slider', { name, exact: true });
const check = (name, detail) => { report.checks.push({ name, detail }); console.log('PASS', name, detail ?? ''); };
const labels = ['콧볼 폭(외측)', '콧대 폭', '옆모습 콧대', '코끝 상하', '코끝 크기', '콧날개 상하', '콧구멍 윗선', '비주 상하', '콧볼 폭(내측)'];
async function pixels(key) {
  await page.locator('[data-testid=simulation-canvas]').evaluate(async (canvas, key) => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const copy = document.createElement('canvas'); copy.width = canvas.width; copy.height = canvas.height;
    const ctx = copy.getContext('2d'); ctx.drawImage(canvas, 0, 0);
    (window.__regionsPixels ??= {})[key] = ctx.getImageData(0, 0, copy.width, copy.height);
  }, key);
}
async function diff(a, b) {
  return page.evaluate(([a, b]) => {
    const one = window.__regionsPixels[a], two = window.__regionsPixels[b]; let changed = 0, outside = 0, lower = 0;
    for (let i = 0; i < one.data.length; i += 4) {
      if (Math.max(...[0, 1, 2].map(c => Math.abs(one.data[i + c] - two.data[i + c]))) <= 1) continue;
      changed++; const x = i / 4 % one.width, y = Math.floor(i / 4 / one.width);
      // Independent generous nose bounds from the checked-in synthetic portrait.
      if (x < one.width * .40 || x > one.width * .61 || y < one.height * .38 || y > one.height * .64) outside++;
      if (y > one.height * .62) lower++;
    }
    return { changed, outside, lower };
  }, [a, b]);
}
try {
  await installSyntheticCamera(page); await connectSyntheticCamera(page); await expandControls(page);
  await expect(slider('코끝 크기')).toBeEnabled();
  for (const name of labels) await expect(slider(name)).toBeEnabled();
  await expect(slider('콧날개 상하')).toHaveAccessibleDescription(/같은 쪽 콧구멍 바닥/);
  const widthHint = '양쪽 콧볼의 바깥 윤곽을 좁히거나 넓힙니다. 콧구멍 입구의 폭을 따로 조절하는 기능은 아닙니다.';
  await expect(slider('콧볼 폭(외측)')).toHaveAccessibleDescription(widthHint);
  await button('기본 설정').click();
  await expect(slider('프리셋 콧볼 폭(외측)')).toHaveAccessibleDescription(widthHint);
  await expect(button('프리셋 콧볼 폭(외측) 초기화')).toBeVisible();
  await button('설정 닫기').click();
  await button('보정 없음').click(); await button('가상 보기').click(); await pixels('zero');
  const changes = {};
  const nativeEdges = {}, tipMotion = {}, sillMotion = {}, rimEdges = {};
  for (const label of labels.filter(label => label !== '옆모습 콧대')) {
    for (const amount of [-100, 100]) {
      await slider(label).fill(String(amount)); await pixels('value');
      const result = await diff('zero', 'value');
      assert.ok(result.changed > 50, `${label}/${amount}: ${JSON.stringify(result)}`);
      assert.equal(result.outside, 0, label); assert.equal(result.lower, 0, `${label} changed mouth`);
      if (label === '콧구멍 윗선') {
        const images = await page.evaluateHandle(() => window.__regionsPixels);
        rimEdges[amount] = await page.evaluate(nativeRimEdges, images);
        await images.dispose();
        for (const [upper, lower] of rimEdges[amount]) {
          assert.ok(upper.reduce((a,b) => a+b,0) * Math.sign(amount) < 0, JSON.stringify(rimEdges));
          assert.ok(lower.every(y => y === 0), JSON.stringify(rimEdges));
        }
      }
      if (label === '콧날개 상하') {
        const images = await page.evaluateHandle(() => window.__regionsPixels);
        sillMotion[amount] = await page.evaluate(sillPatchMotion, images);
        await images.dispose();
        assert.ok(sillMotion[amount].slice(0,4).every(dy => dy*Math.sign(amount) < 0), JSON.stringify(sillMotion));
        assert.equal(sillMotion[amount][4], 0);
      }
      if (label === '코끝 크기') {
        const pair = await page.evaluateHandle(() => window.__regionsPixels);
        const motion = await page.evaluate(nativeTipMotion, pair);
        await pair.dispose();
        const sign = Math.sign(amount);
        assert.ok(motion.left[0]*sign < 0 && motion.right[0]*sign > 0, JSON.stringify(motion));
        assert.ok(motion.upper[1]*sign < 0 && motion.lower[1]*sign > 0, JSON.stringify(motion));
        assert.ok(motion.aperturePixels > 50 && motion.apertureChanges === 0, JSON.stringify(motion));
        tipMotion[amount] = motion;
      }
      if (label === '콧볼 폭(내측)') {
        nativeEdges[amount] = await page.evaluate(() => {
          // Independent ROIs in the checked-in 1254px portrait. Trace the
          // native dark-to-skin edges on four rows of each opening.
          const edges = (image, x0, x1) => {
            let left = 0, right = 0;
            for (let y = 680; y <= 683; y++) {
              const dark = [];
              for (let x = x0; x <= x1; x++) if (image.data[(image.width * y + x) * 4 + 1] < 80) dark.push(x);
              if (!dark.length) throw Error('Missing native opening at row ' + y);
              left += dark[0]; right += dark.at(-1);
            }
            return [left / 4, right / 4];
          };
          return [[575,625],[640,692]].map(([x0,x1]) => {
            const [left,right] = edges(window.__regionsPixels.zero, x0, x1);
            const [l,r] = edges(window.__regionsPixels.value, x0, x1);
            return { left: l-left, right: r-right, neutralWidth: right-left, width: r-l };
          });
        });
        for (const edge of nativeEdges[amount]) {
          assert.ok(edge.left * Math.sign(amount) < 0 && edge.right * Math.sign(amount) > 0, JSON.stringify(nativeEdges));
        }
        if (amount > 0) {
          await button('원본').click(); await pixels('original');
          assert.equal((await diff('zero', 'original')).changed, 0);
          await button('비교').click(); await pixels('split');
          const boundary = Number(await slider('원본 비교 경계').inputValue()) / 100;
          assert.ok(await page.evaluate(boundary => {
            const { split, zero, value } = window.__regionsPixels;
            return split.data.every((v,i) => {
              const x = (i >> 2) % split.width;
              return v === ((x + .5) / split.width < boundary ? zero : value).data[i];
            });
          }, boundary), 'split must use the same neutral and simulated pixels');
          await button('가상 보기').click(); await button('눌러서 원본').focus();
          await page.keyboard.down('Space'); await pixels('held');
          assert.equal((await diff('zero', 'held')).changed, 0);
          await page.keyboard.up('Space'); await pixels('released');
          assert.equal((await diff('value', 'released')).changed, 0);
        }
      }
      changes[`${label}/${amount}`] = result;
    }
    await button(`${label} 초기화`).click(); await pixels('reset'); assert.equal((await diff('zero', 'reset')).changed, 0);
  }
  check('Real-model portrait upper edges move in both directions while the lower edges stay pinned', rimEdges);
  check('Real-model portrait wing and floor patches move up/down on both sides while the upper lip is pinned', sillMotion);
  check('Real-model synthetic portrait pore patches track dome spacing and upper/lower tip direction with protected native openings', tipMotion);
  check('Native aperture banks move apart or together on both sides of a real-model synthetic portrait', nativeEdges);
  check('Eight frontal controls each move actual GPU pixels in both directions, preserve background/mouth, and individual reset restores source', changes);
  await slider('옆모습 콧대').fill('100'); await pixels('projectionFront');
  assert.equal((await diff('zero', 'projectionFront')).changed, 0);
  await button('옆모습 콧대 초기화').click();
  check('Independent profile projection does not change a frontal image');

  const values = ['-36', '-22', '28', '15', '-34', '41', '-45', '29', '73'];
  for (let i = 0; i < labels.length; i++) await slider(labels[i]).fill(values[i]);
  await pixels('combined'); await button('A안 저장').click();
  for (const label of labels) await button(`${label} 초기화`).click();
  await button('A안 불러오기').click();
  for (let i = 0; i < labels.length; i++) await expect(slider(labels[i])).toHaveValue(values[i]);
  await pixels('restored'); assert.equal((await diff('combined', 'restored')).changed, 0);
  await page.getByRole('tab', { name: '실시간 필터', exact: true }).click(); await pixels('filter');
  assert.equal((await diff('combined', 'filter')).changed, 0);
  for (const text of ['콧볼 폭(외측) -36', '코끝 크기 -34', '콧날개 상하 +41', '콧구멍 윗선 -45', '비주 상하 +29', '콧볼 폭(내측) +73']) await expect(page.locator('.filter-summary')).toContainText(text);
  await page.getByLabel('거울 보기', { exact: true }).check(); await pixels('mirror');
  assert.ok((await diff('filter', 'mirror')).changed > 10000);
  await page.getByLabel('거울 보기', { exact: true }).uncheck();
  await page.getByRole('tab', { name: '상담 시뮬레이션', exact: true }).click();
  check('A/B/C, paused filter tab, frozen nine values and mirror all preserve the configured look');

  await page.getByLabel('조절 영역 표시', { exact: true }).check();
  await slider('콧볼 폭(외측)').focus();
  await expect(page.getByLabel('콧볼 폭(외측) 조절 영역', { exact: true })).toHaveCount(2);
  await slider('콧볼 폭(내측)').focus();
  await expect(page.getByLabel('콧볼 폭(내측) 조절 영역', { exact: true })).toHaveCount(2);
  await slider('비주 상하').focus();
  await expect(page.locator('[data-region-guide=columella]')).toBeVisible();
  await page.screenshot({ path: 'qa/region-controls-guide.png', fullPage: true });
  await page.evaluate(() => {
    window.__exportText = [];
    const draw = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      window.__exportText.push({ text, right: args[0] + this.measureText(text).width });
      return draw.call(this, text, ...args);
    };
  });
  await button('비교 이미지 저장').click();
  await expect(button('PNG 저장')).toBeDisabled();
  const exportInfo = await page.locator('.export-preview').evaluate(img => ({ width: img.naturalWidth, height: img.naturalHeight, src: img.src }));
  assert.equal(exportInfo.width, 1600); assert.ok(exportInfo.height >= 1000);
  const printed = await page.evaluate(() => window.__exportText);
  for (const label of [...labels, '가상 시뮬레이션 · 실제 수술 결과와 다를 수 있습니다.']) {
    assert.ok(printed.some(line => line.text.includes(label) && line.right < exportInfo.width), label);
  }
  assert.ok(printed.some(line => line.text.includes('콧볼 폭(내측) +73')));
  await writeFile('qa/region-controls-export.png', Buffer.from(exportInfo.src.split(',')[1], 'base64'));
  check('Selected columella guide and nine-value comparison PNG are available with consent still required', { width: exportInfo.width, height: exportInfo.height });
} catch (error) {
  report.failure = error.stack ?? String(error); process.exitCode = 1; console.error(error);
  await page.screenshot({ path: 'qa/region-controls-failure.png', fullPage: true }).catch(() => {});
} finally {
  report.status = report.failure ? 'failed' : 'passed'; await writeFile('qa/region-controls-report.json', JSON.stringify(report, null, 2)); await app.close();
}
