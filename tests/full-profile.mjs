// The default run checks known geometry on the real Electron GPU. With --real,
// only capture is substituted and every detection comes from the packaged worker.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { _electron as electron } from '@playwright/test';
import { isolatedLaunch } from './electron-launch.mjs';
import { poses, mixed } from './fixtures/full-profile.mjs';

const real = process.argv.includes('--real');
const phases = real ? ['real-warm', 'real-cold-minus', 'real-cold-plus', 'real-filter'] : ['injected'];
const report = {
  checkedAt: new Date().toISOString(), status: 'running',
  executable: process.env.NOSEVIEW_EXECUTABLE ?? 'electron .',
  sourceSha256: process.env.NOSEVIEW_SOURCE_SHA256 ?? null,
  kind: real ? 'offline-model-multiview' : 'injected-real-gpu', checks: [],
};
const output = join('qa', real ? 'full-profile-model-report.json' : 'full-profile-report.json');
const save = () => writeFileSync(output, JSON.stringify(report, null, 2));
// A Playwright driver startup failure can terminate Node before launch rejects.
process.once('uncaughtExceptionMonitor', error => {
  report.status = 'failed';
  report.error = error.message;
  save();
});
save();
let app;
try {
  const config = { poses, mixed }, images = [];
  let angles;
  if (real) {
    const dir = process.argv[process.argv.indexOf('--real') + 1];
    config.anchors = JSON.parse(readFileSync(join(dir, 'anchors.json')));
    angles = Object.keys(config.anchors).map(Number).sort((a, b) => a - b);
    for (const a of angles) images.push('data:image/png;base64,' + readFileSync(join(dir, a + '.png')).toString('base64'));
  }
  app = await electron.launch(await isolatedLaunch());
  const page = await app.firstWindow();
  page.on('console', msg => {
    if (msg.text().startsWith('NOSEVIEW_QA ')) report.checks.push(JSON.parse(msg.text().slice(12)));
  });
  const inputs = { __qaConfig: config, __qaAngles: angles, __qaPhases: phases, __qaImages: images };
  const setup = 'Object.assign(window,' + JSON.stringify(inputs) + ');';
  await page.addInitScript({ content: setup + readFileSync(new URL('full-profile-camera.js', import.meta.url), 'utf8') });
  await page.reload();
  await page.getByRole('heading', { name: 'Goal 07 QA finished' }).waitFor({ timeout: 240000 });
  assert.deepEqual(report.checks.map(r => r.phase), phases);
  for (const r of report.checks) {
    assert.ok(r.rows.length, 'Missing samples in ' + r.phase);
    assert.deepEqual(r.failures, [], r.phase);
  }
  report.status = 'passed';
  console.log('PASS', report.kind, report.checks.map(r => [r.phase, r.rows.length, r.renderer]));
} catch (error) {
  report.status = 'failed';
  report.error = error.message;
  throw error;
} finally {
  save();
  await app?.close();
}
