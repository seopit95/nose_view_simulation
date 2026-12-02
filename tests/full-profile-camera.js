// Test page only, before the byte-identical packaged React entry. No camera,
// IPC, filesystem or network API is exposed to production code by this test.
(() => {
  const phases = window.__qaPhases ?? ['real-warm', 'real-cold-minus', 'real-cold-plus', 'injected'];
  const phaseKey = 'noseview.qa.phase.' + location.pathname;
  const phase = phases[Number(sessionStorage.getItem(phaseKey) || 0)];
  if (!phase) return;
  const injected = phase === 'injected';
  const angles = window.__qaAngles ?? Array.from({ length: 37 }, (_, i) => i * 5 - 90);
  const front = angles.indexOf(0), right = angles.length - 1;
  const st = { index: phase === 'real-cold-minus' ? 0 : phase === 'real-cold-plus' ? right : front, delivered: 0, samples: [], delegate: null };
  if (injected) st.index = 0;
  const report = { phase, renderer: null, rows: [], failures: [] };
  const config = window.__qaConfig ? Promise.resolve(window.__qaConfig) : fetch('qa/config.json').then(r => r.json());
  const tag = new OffscreenCanvas(56, 8).getContext('2d', { willReadFrequently: true });
  function readTag(bitmap, mirror = false) {
    tag.drawImage(bitmap, mirror ? bitmap.width - 56 : 0, 0, 56, 8, 0, 0, 56, 8);
    const bytes = tag.getImageData(0, 4, 56, 1).data;
    let n = 0;
    for (let i = 0; i < 7; i++)if (bytes[(mirror ? 55 - (i * 8 + 4) : i * 8 + 4) * 4] > 127) n |= 1 << i;
    return n;
  }
  if (injected) {
    window.Worker = class {
      async postMessage(msg) {
        if (msg.type === 'init') { queueMicrotask(() => this.onmessage({ data: { type: 'ready', delegate: 'fixture' } })); return; }
        const c = await config, id = readTag(msg.bitmap), pose = c.poses[id];
        this.onmessage({ data: { ...msg, type: 'result', faces: pose.faces, matrices: [pose.matrix], inferenceMs: 0 } });
        st.last = id; st.delivered++;
      }
      terminate() { }
    };
  } else {
    window.Worker = class extends window.Worker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', ({ data }) => {
          if (data.type === 'ready') st.delegate = data.delegate;
          if (data.type !== 'result') return;
          const id = readTag(data.bitmap), m = data.matrices[0];
          const regions = window.__qaMeasureRegions?.(data, id);
          st.samples.push({ id, n: data.faces.length, flatNose: data.flatNose === true, yaw: m ? Math.atan2(m[8], m[10]) * 180 / Math.PI : null, error: data.error, regions });
          st.last = id; st.delivered++;
        });
      }
    };
  }
  navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'videoinput', deviceId: 'fixture', label: '합성 시험 영상' }];
  navigator.mediaDevices.getUserMedia = async () => {
    const size = injected ? 960 : 640, canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    const frames = [], scenario = await config;
    if (injected) {
      const data = ctx.createImageData(size, size);
      for (let y = 0; y < size; y++)for (let x = 0; x < size; x++) {
        const k = (y * size + x) * 4;
        data.data[k] = x - 355; data.data[k + 1] = y - 395; data.data[k + 2] = 110; data.data[k + 3] = 255;
      }
      ctx.putImageData(data, 0, 0);
    } else {
      await Promise.all(Array.from({ length: angles.length }, async (_, i) => {
        const image = new Image(); image.src = window.__qaImages?.[i] ?? 'qa/turn/' + angles[i] + '.png'; await image.decode(); frames[i] = image;
      }));
    }
    function draw() {
      if (!injected) {
        const id = st.index, fault = id - angles.length;
        if (fault < 0) ctx.drawImage(frames[id], 0, 0);
        else {
          ctx.fillStyle = '#cac7c2'; ctx.fillRect(0, 0, size, size);
          if (fault === 1) for (const x of [-68, 260]) ctx.drawImage(frames[front], x, 75, 440, 440);
          if (fault === 2) ctx.drawImage(frames[front], size * .49, 0);
          if (fault === 3) {
            ctx.drawImage(frames[angles.indexOf(60)], 0, 0);
            const pts = scenario.anchors[60], marks = [168, 2, 1, 4, 64, 294].map(i => pts[i]);
            const xs = marks.map(p => p[0]), ys = marks.map(p => p[1]);
            ctx.fillStyle = '#454449'; ctx.fillRect(Math.min(...xs) - 14, Math.min(...ys) - 9, Math.max(...xs) - Math.min(...xs) + 28, Math.max(...ys) - Math.min(...ys) + 20);
          }
        }
      }
      for (let i = 0; i < 7; i++) { ctx.fillStyle = st.index & (1 << i) ? 'white' : 'black'; ctx.fillRect(i * 8, 0, 8, 8); }
    }
    draw(); setInterval(draw, 33); return canvas.captureStream(30);
  };
  const tick = () => new Promise(r => requestAnimationFrame(r));
  const status = () => document.querySelector('.tracking-status')?.textContent;
  const btn = name => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === name);
  const slider = k => document.getElementById('adjust-' + k);
  async function wait(fn, why, limit = 12000) {
    const start = performance.now();
    while (!fn()) { if (performance.now() - start > limit) throw Error(why + ' / ' + status()); await tick(); }
  }
  async function click(b) {
    if (!b || b.disabled) throw Error('Control unavailable ' + (b?.textContent ?? 'missing'));
    b.click(); await tick(); await tick();
  }
  async function setValue(key, v) {
    const el = slider(key);
    if (!el || el.disabled) throw Error('Disabled ' + key);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true })); await tick();
    if (Number(el.value) !== v) throw Error('Slider value ' + key);
  }
  const mirror = () => [...document.querySelectorAll('label')].find(l => l.textContent.trim() === '거울 보기').querySelector('input');
  const canvas = () => document.querySelector('[data-testid=simulation-canvas]');
  async function visit(id, n = 1) {
    const start = st.samples.length, prev = st.delivered; st.index = id;
    await wait(() => st.last === id && (injected ? st.delivered > prev : st.samples.slice(start).filter(s => s.id === id).length >= n), 'input tag ' + id);
    await tick(); await tick();
    await wait(() => readTag(canvas(), mirror().checked) === id, 'rendered tag ' + id);
    return st.samples.slice(start).filter(s => s.id === id);
  }
  const flags = () => ({
    save: !document.querySelector('.export-button').disabled, preset: !document.querySelector('.preset-apply').disabled,
    slots: [...document.querySelectorAll('.slot button')].some(b => !b.disabled)
  });
  function check(ok, text) { if (!ok) report.failures.push(text); }
  function image() {
    const c = canvas(), ctx = new OffscreenCanvas(c.width, c.height).getContext('2d', { willReadFrequently: true });
    ctx.drawImage(c, 0, 0); return ctx.getImageData(0, 0, c.width, c.height);
  }
  function diff(before, after, angle, points) {
    const w = before.width, b = before.data, a = after.data, s = Math.sign(angle);
    function edge(data, y) {
      const start = (y * w + (s > 0 ? w - 1 : 0)) * 4;
      const bg = b.subarray(start, start + 3);
      for (let x = s > 0 ? w - 1 : 0; x >= 0 && x < w; x -= s) {
        const i = (y * w + x) * 4;
        if (bg.reduce((v, c, j) => v + Math.abs(c - data[i + j]), 0) > 40) return x;
      }
    }
    let pixels = 0, lip = 0, remote = 0, rim = 0;
    const far = points[s > 0 ? '309' : '79'];
    for (let i = 0; i < a.length; i += 4) {
      if ([0, 1, 2].every(j => a[i + j] === b[i + j])) continue;
      pixels++;
      const x = (i / 4 % w) * 640 / w, y = Math.floor(i / 4 / w) * 640 / w;
      if (y >= points['0'][1]) lip++;
      if (Math.abs(x - points['6'][0]) > 90 || y < points['168'][1] - 35) remote++;
      if (Math.hypot(x - far[0], y - far[1]) < 3) rim++;
    }
    // Compare a strip of the actual silhouette on the same frozen frame.
    const ridge = [0, .25, .5, .75, 1].map(t => {
      const y = Math.round((points['6'][1] * (1 - t) + points['5'][1] * t) * w / 640);
      return (edge(a, y) - edge(b, y)) * s;
    });
    return { pixels, lip, remote, rim, outward: ridge[0], ridge };
  }
  function roundTrip() {
    const ids = [front];
    for (const target of [right, front, 0, front]) {
      while (ids.at(-1) !== target) ids.push(ids.at(-1) + Math.sign(target - ids.at(-1)));
    }
    return ids;
  }
  async function real(c) {
    report.delegate = st.delegate;
    const ids = phase === 'real-warm' ? roundTrip() : [st.index];
    for (const [i, id] of ids.entries()) {
      const yaw = angles[id];
      const samples = await visit(id, id === 0 || id === front || id === right ? 12 : 4);
      const row = {
        yaw, detected: samples.filter(s => s.n === 1).length, total: samples.length,
        modelYaw: samples.at(-1).yaw, editable: !slider('projection').disabled, status: status(), value: Number(slider('projection').value), ...flags()
      };
      report.rows.push(row);
      check(samples.every(s => !s.error), 'inference error ' + yaw);
      check(row.editable && samples.every(s => s.n === 1), 'continuous tracking ' + yaw);
      if (i === 0 && phase === 'real-warm') {
        await click(btn('초기화')); await setValue('projection', 35);
      } else if (phase === 'real-warm') check(row.value === 35, 'lost setting ' + yaw);
      if (Math.abs(yaw) >= 45) check(!row.save && !row.preset && !row.slots, 'capture unlocked ' + yaw);
      if (![60, 64, 65, 66, 70, 80, 85, 90].includes(Math.abs(yaw))) continue;
      if (!row.editable) {
        row.hold = '편집 비활성';
        await click(btn('일시정지'));
        await click(btn('원본')); const neutral = image();
        await click(btn('가상 보기')); row.untracked = diff(neutral, image(), yaw, c.anchors[yaw]);
        check(row.untracked.pixels === 0, 'stale effect on untracked frame ' + yaw);
        await click(btn('다시 재생')); await visit(id, 2);
        check(Math.abs(yaw) !== 90, 'full-profile acquisition ' + yaw); continue;
      }
      const original = Number(slider('projection').value);
      row.hold = [];
      for (const amount of [0, 35, 50]) {
        await setValue('projection', amount); await visit(id, 4);
        await click(btn('일시정지')); await click(btn('원본')); const neutral = image();
        await click(btn('가상 보기')); const adjusted = image();
        row.hold.push({ amount, ...diff(neutral, adjusted, yaw, c.anchors[yaw]) });
        await click(btn('다시 재생')); await visit(id, 2);
      }
      await setValue('projection', original);
      check(row.hold[0].pixels === 0 && row.hold[1].pixels > 0 && row.hold[2].pixels !== row.hold[1].pixels, 'slider response ' + yaw);
      check(row.hold.slice(1).every(h => !h.lip && !h.remote && !h.rim), 'protected field ' + yaw);
      check(row.hold.slice(1).every(h => h.ridge.every(d => d >= 0) && h.ridge.some(d => d > 0)), 'visible side silhouette ' + yaw);
      if (Math.abs(yaw) === 90) check(row.hold.slice(1).every(h => h.outward > 0), 'side silhouette ' + yaw);
    }
    if (phase === 'real-warm') {
      check(report.rows.at(-1).editable && report.rows.at(-1).save, 'return to frontal');
      report.invalid = [];
      for (const [i, fault] of ['missing', 'multiple', 'cropped', 'covered nose'].entries()) {
        const samples = await visit(angles.length + i, 8);
        const row = { fault, counts: samples.map(s => s.n), flat: samples.map(s => s.flatNose), editable: !slider('projection').disabled, status: status(), ...flags() };
        report.invalid.push(row);
        check(!row.editable && !row.save && !row.preset && !row.slots, 'negative input ' + fault);
        await visit(front, 4);
        check(!slider('projection').disabled && Number(slider('projection').value) === 35, 'reacquire after ' + fault);
      }
    }
  }
  async function realFilter(c) {
    report.delegate = st.delegate;
    const ids = roundTrip(), neutral = new Map();
    for (const adjusted of [false, true]) {
      await visit(front, 6);
      await click(btn('초기화'));
      if (adjusted) for (const [key, value] of Object.entries(c.mixed)) await setValue(key, value);
      await click(document.getElementById('filter-tab'));
      for (const [i, id] of ids.entries()) {
        const yaw = angles[id], samples = await visit(id, Math.abs(yaw) === 90 ? 13 : 5);
        const detected = samples.filter(s => s.n === 1).length;
        const active = !!document.querySelector('.tracking-status.valid');
        const row = { yaw, adjusted, detected, total: samples.length, active, status: status(), regions: samples.at(-1)?.regions };
        report.rows.push(row);
        check(samples.every(s => !s.error), 'filter inference error ' + yaw);
        check(active && detected === samples.length, 'filter continuous tracking ' + yaw);
        if (![45, 60, 64, 65, 66, 70, 80, 85, 90].includes(Math.abs(yaw))) continue;
        if (!adjusted) { neutral.set(i, image()); continue; }
        row.change = diff(neutral.get(i), image(), yaw, c.anchors[yaw]);
        if (!active) check(row.change.pixels === 0, 'filter stale effect ' + yaw);
        if (active && Math.abs(yaw) >= 60) {
          check(row.change.ridge.some(d => d > 0), 'filter visible ridge ' + yaw);
          check(row.change.lip === 0 && row.change.remote === 0, 'filter protected field ' + yaw);
        }
      }
      await click(document.getElementById('consultation-tab'));
      check(Object.entries(c.mixed).every(([key, value]) => Number(slider(key).value) === (adjusted ? value : 0)), 'filter settings on return');
    }
  }
  function colors(c, probes, reflected) {
    const ctx = tag; const out = [];
    for (const p of probes) {
      const x = Math.floor(p.x * c.width), y = Math.floor(p.y * c.height);
      ctx.drawImage(c, (reflected ? c.width - 1 - x : x) - 3, y - 3, 7, 7, 0, 0, 7, 7);
      const b = ctx.getImageData(0, 0, 7, 7).data; let r = 0, g = 0;
      for (let i = 0; i < b.length; i += 4) { r += b[i]; g += b[i + 1]; }
      out.push([r / 49, g / 49]);
    }
    return out;
  }
  async function geometry(c) {
    const baseline = new Map();
    const mode = (filter) => document.querySelector(filter ? '#filter-tab' : '#consultation-tab');
    for (const filter of [false, true]) for (const reflected of [false, true]) {
      const records = [];
      for (const active of [false, true]) {
        await click(mode(false)); await visit(0);
        await click(btn('초기화'));
        if (active) for (const [key, value] of Object.entries(c.mixed)) await setValue(key, value);
        if (filter) await click(mode(true));
        if (mirror().checked !== reflected) await click(mirror());
        const expanded = !!btn('카메라 화면 원래 크기');
        if (reflected !== expanded) await click(btn(reflected ? '카메라 화면 확대' : '카메라 화면 원래 크기'));
        for (const [id, p] of c.poses.entries()) {
          await visit(id);
          await wait(() => Boolean(document.querySelector('.tracking-status.valid')) === p.ok, 'quality recovery ' + id);
          const now = colors(canvas(), p.probes, reflected);
          if (!active) { records[id] = now; continue; }
          const shifts = now.map(([r, g], j) => [r - records[id][j][0], g - records[id][j][1]]);
          const error = Math.max(...shifts.flatMap((xy, j) => xy.map((v, k) => Math.abs(v - p.expected[j][k]))));
          const row = { filter, reflected, id, yaw: p.yaw, fault: p.fault, error, shifts };
          report.rows.push(row);
          const key = filter + '-' + id;
          if (reflected) check(shifts.every((xy, j) => xy.every((v, k) => Math.abs(v - baseline.get(key)[j][k]) <= 1)), 'mirror / resize ' + id);
          else baseline.set(key, shifts);
          if (id && !p.fault && !c.poses[id - 1].fault && Math.abs(p.yaw - c.poses[id - 1].yaw) <= 5) {
            const previous = report.rows.at(-2);
            const expectedStep = p.expected[0][0] - c.poses[id - 1].expected[0][0];
            check(Math.abs(shifts[0][0] - previous.shifts[0][0] - expectedStep) <= 2, 'ridge continuity ' + id);
          }
          check(error <= 1.25, 'CPU/GPU ' + JSON.stringify([filter, reflected, id, error]));
          if (!filter) {
            const locked = flags(); check([locked.save, locked.preset, locked.slots].every(v => v === p.capture), 'strict capture ' + id);
            check(!slider('projection').disabled === p.ok, 'display gate ' + id);
            check(Object.entries(c.mixed).every(([k, v]) => Number(slider(k).value) === v), 'settings ' + id);
          }
          if (!p.ok) check(shifts.flat().every(v => v === 0), 'invalid geometry ' + id);
          if (p.ok && Math.abs(p.yaw) >= 45) check(shifts[0][0] * Math.sign(p.yaw) < -1, 'visible ridge ' + id);
          if (p.fault === 'hidden-only') {
            const prev = report.rows.at(-2); check(JSON.stringify(shifts) === JSON.stringify(prev.shifts), 'hidden-side leak ' + id);
          }
        }
        await visit(0);
      }
    }
  }
  async function run() {
    const c = await config;
    await wait(() => btn('웹캠 연결') && !btn('웹캠 연결').disabled, 'engine ready', 40000);
    await click(btn('웹캠 연결')); await visit(st.index, 4);
    for (const s of ['.nose-details', '.beauty-details']) {
      const el = document.querySelector(s); if (el && !el.open) await click(el.querySelector('summary'));
    }
    if (mirror().checked) await click(mirror());
    await click(btn('보정 없음')); await click(btn('가상 보기'));
    const gl = canvas().getContext('webgl2'), info = gl?.getExtension('WEBGL_debug_renderer_info');
    report.renderer = info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
    if (!report.renderer || /software|swiftshader/i.test(report.renderer)) throw Error('Hardware WebGL required ' + report.renderer);
    if (injected) await geometry(c);
    else if (phase === 'real-filter') await realFilter(c);
    else await real(c);
  }
  window.addEventListener('DOMContentLoaded', async () => {
    try { await run(); } catch (e) { report.failures.push(String(e.stack || e)); }
    window.__reportQA?.(report);
    console.log('NOSEVIEW_QA ' + JSON.stringify(report));
    const index = phases.indexOf(phase) + 1;
    if (index < phases.length) { sessionStorage.setItem(phaseKey, String(index)); location.reload(); }
    else { const h = document.createElement('h2'); h.textContent = 'Goal 07 QA finished'; document.body.prepend(h); }
  });
})();
