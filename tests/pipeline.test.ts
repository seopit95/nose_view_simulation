import { afterEach, expect, it, vi } from 'vitest';
import { Pipeline } from '../src/tracking/pipeline';
import type { WorkerRequest, WorkerResponse } from '../src/tracking/messages';

// Exercise the real coordinator at the asynchronous capture/worker boundary.
// The detector itself is exercised separately by the real-model Electron test.
class Video { readyState = 2; currentTime = 1; videoWidth = 1280; videoHeight = 720; }
class Photo { complete = true; naturalWidth = 960; naturalHeight = 960; }
class WorkerHarness {
  static latest: WorkerHarness;
  onmessage: ((event: { data: WorkerResponse }) => void) | null = null;
  onerror: (() => void) | null = null;
  terminated = false;
  messages: WorkerRequest[] = [];
  constructor() { WorkerHarness.latest = this; }
  postMessage(message: WorkerRequest) { this.messages.push(message); }
  terminate() { this.terminated = true; }
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
function captureInProgress() {
  let tick: (() => void) | undefined;
  let reject: ((cause: Error) => void) | undefined;
  let resolve: ((bitmap: ImageBitmap) => void) | undefined;
  vi.stubGlobal('Worker', WorkerHarness);
  vi.stubGlobal('document', { baseURI: 'https://local.test/' });
  vi.stubGlobal('HTMLVideoElement', Video);
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { tick = callback; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  const capture = vi.fn(() => new Promise((ok, fail) => { resolve = ok; reject = fail; }));
  vi.stubGlobal('createImageBitmap', capture);
  const error = vi.fn(), ready = vi.fn(), frame = vi.fn();
  const pipeline = new Pipeline({ ready, frame, error });
  WorkerHarness.latest.onmessage!({ data: { type: 'ready', delegate: 'GPU' } });
  const video = new Video(); pipeline.setSource(video as unknown as HTMLVideoElement); tick!();
  return { pipeline, error, ready, frame, video, capture, tick: () => tick!(), resolve: (bitmap: ImageBitmap) => resolve!(bitmap),
    reject: () => reject!(new Error('Old video detached')), worker: WorkerHarness.latest };
}
it('이전 입력의 프레임 취득 실패는 새로운 입력을 중단하지 않는다', async () => {
  const state = captureInProgress();
  state.pipeline.setSource(new Photo() as unknown as HTMLImageElement);
  state.reject(); await new Promise(resolve => setImmediate(resolve));
  try { expect(state.error).not.toHaveBeenCalled(); expect(state.worker.terminated).toBe(false); }
  finally { state.pipeline.dispose(); }
});
it('현재 입력의 프레임 취득 실패는 오류로 알리고 자원을 정리한다', async () => {
  const state = captureInProgress();
  state.reject(); await new Promise(resolve => setImmediate(resolve));
  expect(state.error).toHaveBeenCalledOnce(); expect(state.worker.terminated).toBe(true);
});

const bitmap = () => ({ width: 960, height: 720, close: vi.fn() }) as unknown as ImageBitmap;
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };

// Same-frame geometry is known; these tests exercise real delivery/ownership,
// not the face model. No previous landmarks are ever assigned to a new bitmap.
const face = Array.from({ length: 478 }, () => ({ x: .5, y: .5, z: 0 }));
Object.assign(face, { 1: { x: .5, y: .53, z: -.12 }, 2: { x: .5, y: .58, z: -.06 },
  168: { x: .5, y: .4, z: -.03 }, 98: { x: .44, y: .55, z: -.05 }, 327: { x: .56, y: .55, z: -.05 },
  33: { x: .35, y: .39, z: 0 }, 263: { x: .65, y: .39, z: 0 }, 10: { x: .5, y: .16, z: 0 },
  152: { x: .5, y: .83, z: 0 }, 234: { x: .26, y: .5, z: 0 }, 454: { x: .74, y: .5, z: 0 } });
const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -50, 1];
async function deliver(state: ReturnType<typeof captureInProgress>, faces = [face], matrices = faces.map(() => matrix), flatNose = false) {
  state.resolve(bitmap()); await flush();
  const request = state.worker.messages.filter(m => m.type === 'frame').at(-1)!;
  if (request.type !== 'frame') throw new Error('Frame not submitted');
  const image = bitmap();
  state.worker.onmessage!({ data: { type: 'result', bitmap: image, ticket: request.ticket,
    timestamp: request.timestamp, inferenceMs: 1, faces, matrices, flatNose } });
  state.video.currentTime++; state.tick(); return image;
}

it('필터의 짧은 검출 손실에는 마지막 표시를 유지하고 복구 시 현재 영상/좌표만 전달한다', async () => {
  vi.useFakeTimers(); const state = captureInProgress(); state.pipeline.setFilterMode?.(true);
  try {
    await deliver(state); expect(state.frame.mock.calls.at(-1)![0].filterQuality.ok).toBe(true);
    const missing = await deliver(state, []);
    expect(state.frame).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(150);
    const firstGood = await deliver(state);
    expect(state.frame).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(120);
    const recovered = await deliver(state);
    expect(firstGood.close).toHaveBeenCalledOnce();
    expect(state.frame.mock.calls.at(-1)![0].effectGain ?? 1).toBe(1);
    expect(missing.close).toHaveBeenCalledOnce(); expect(state.frame).toHaveBeenCalledTimes(2);
    expect(state.frame.mock.calls.at(-1)![0].bitmap).toBe(recovered);
    await vi.advanceTimersByTimeAsync(300); expect(state.frame).toHaveBeenCalledTimes(2);
  } finally { state.pipeline.dispose(); }
});

it.each(['cropped', 'invalid', 'pose'] as const)('잘림·무효 기하·과도한 회전(%s)은 이전 영상을 즉시 해제한다', async reason => {
  vi.useFakeTimers(); const state = captureInProgress(); state.pipeline.setFilterMode(true);
  try {
    await deliver(state); const points = face.map(p => ({ ...p })), rotation = [...matrix];
    if (reason === 'cropped') points[1].x = 1.1;
    if (reason === 'invalid') points[98].x = NaN;
    if (reason === 'pose') { rotation[8] = Math.sin(110 * Math.PI / 180); rotation[10] = Math.cos(110 * Math.PI / 180); }
    const unsafe = await deliver(state, [points], [rotation]); expect(state.frame).toHaveBeenCalledTimes(2);
    expect(state.frame.mock.calls.at(-1)![0].bitmap).toBe(unsafe);
    await vi.advanceTimersByTimeAsync(300);
    expect(state.frame.mock.calls.at(-1)![0].filterQuality.reason).toBe(reason);
    expect(state.frame.mock.calls.at(-1)![0].filterQuality.frame).toBeNull();
  } finally { state.pipeline.dispose(); }
});

it.each(['entry', 'resume'] as const)('%s 직후 첫 검출이 실패해도 이미 보정된 표시 화면을 유지한다', async kind => {
  vi.useFakeTimers(); const state = captureInProgress();
  try {
    if (kind === 'resume') state.pipeline.setFilterMode(true);
    await deliver(state);
    if (kind === 'entry') state.pipeline.setFilterMode(true);
    else {
      state.pipeline.setPaused(true); state.pipeline.setPaused(false);
      state.resolve(bitmap()); await flush(); state.tick(); // release cancelled capture before resuming
    }
    await deliver(state, []);
    expect(state.frame).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(300);
    expect(state.frame).toHaveBeenCalledTimes(2);
    expect(state.frame.mock.calls.at(-1)![0].filterQuality.reason).toBe('missing');
  } finally { state.pipeline.dispose(); }
});

it('새 입력의 첫 결과에는 이전 입력의 유효 표시 이력을 사용하지 않는다', async () => {
  vi.useFakeTimers(); const state = captureInProgress(); state.pipeline.setFilterMode(true);
  try {
    await deliver(state); state.pipeline.setSource(state.video as unknown as HTMLVideoElement);
    state.resolve(bitmap()); await flush(); state.tick(); await deliver(state, []);
    expect(state.frame).toHaveBeenCalledTimes(2);
    expect(state.frame.mock.calls.at(-1)![0].filterQuality.reason).toBe('missing');
  } finally { state.pipeline.dispose(); }
});

it('손실 유지 제한은 추가 불량 결과로 연장되지 않고 최신 원본 하나만 내보낸다', async () => {
  vi.useFakeTimers(); const state = captureInProgress(); state.pipeline.setFilterMode?.(true);
  try {
    await deliver(state); const first = await deliver(state, []);
    await vi.advanceTimersByTimeAsync(250); const latest = await deliver(state, []);
    expect(first.close).toHaveBeenCalledOnce(); expect(state.frame).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(50);
    expect(state.frame).toHaveBeenCalledTimes(2); expect(state.frame.mock.calls.at(-1)![0].bitmap).toBe(latest);
    expect(state.frame.mock.calls.at(-1)![0].filterQuality.frame).toBeNull();
    await deliver(state); expect(state.frame.mock.calls.at(-1)![0].filterQuality.ok).toBe(false);
    await vi.advanceTimersByTimeAsync(80); await deliver(state, []); await deliver(state);
    expect(state.frame.mock.calls.at(-1)![0].filterQuality.ok).toBe(false);
    await vi.advanceTimersByTimeAsync(120); await deliver(state);
    expect(state.frame.mock.calls.at(-1)![0].filterQuality.ok).toBe(true);
  } finally { state.pipeline.dispose(); }
});

it('복수 얼굴은 유지 중에도 즉시 차단하고 상담 탭은 보류 원본으로 즉시 복귀한다', async () => {
  vi.useFakeTimers(); const state = captureInProgress(); state.pipeline.setFilterMode?.(true);
  try {
    await deliver(state); const missing = await deliver(state, []); await deliver(state, [face, face]);
    expect(missing.close).toHaveBeenCalledOnce(); expect(state.frame.mock.calls.at(-1)![0].filterQuality.reason).toBe('multiple');
    state.pipeline.setFilterMode?.(false); state.pipeline.setFilterMode?.(true);
    await deliver(state); const pending = await deliver(state, []);
    state.pipeline.setFilterMode?.(false);
    expect(state.frame.mock.calls.at(-1)![0].bitmap).toBe(pending);
    expect(state.frame.mock.calls.at(-1)![0].quality.ok).toBe(false);
    const calls = state.frame.mock.calls.length; await vi.advanceTimersByTimeAsync(500);
    expect(state.frame).toHaveBeenCalledTimes(calls);
  } finally { state.pipeline.dispose(); }
});

it.each(['source', 'pause', 'dispose'] as const)('연속성 보류 중 %s 전환은 bitmap/timer를 정리한다', async kind => {
  vi.useFakeTimers(); const state = captureInProgress(); state.pipeline.setFilterMode?.(true);
  try {
    await deliver(state); const pending = await deliver(state, []);
    if (kind === 'source') state.pipeline.setSource(null);
    else if (kind === 'pause') state.pipeline.setPaused(true);
    else state.pipeline.dispose();
    expect(pending.close).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(500); expect(state.frame).toHaveBeenCalledTimes(1);
  } finally { state.pipeline.dispose(); }
});

it('단일 얼굴의 현재 좌표는 윤곽 품질 실패에도 전달하고 복수 얼굴은 전달하지 않는다', async () => {
  const state = captureInProgress();
  try {
    const face = Array.from({ length: 478 }, () => ({ x: .5, y: .5 }));
    for (const faces of [[face], [face, face], []]) {
      state.resolve(bitmap()); await flush();
      const request = state.worker.messages.filter(m => m.type === 'frame').at(-1)!;
      if (request.type !== 'frame') throw new Error('Frame not submitted');
      state.worker.onmessage!({ data: { type: 'result', bitmap: bitmap(), ticket: request.ticket,
        timestamp: request.timestamp, inferenceMs: 1, faces, matrices: [] } });
      const delivered = state.frame.mock.calls.at(-1)![0];
      expect(delivered.quality.ok).toBe(false);
      expect(delivered.landmarks).toEqual(faces.length === 1 ? face : null);
      state.video.currentTime++; state.tick();
    }
  } finally { state.pipeline.dispose(); }
});

it('촬영 원본은 720p를 보존하고 4K 입력만 긴 변 1920으로 제한한다', async () => {
  const state = captureInProgress();
  try {
    expect(state.capture).toHaveBeenLastCalledWith(state.video, { resizeWidth: 1280, resizeHeight: 720, resizeQuality: 'medium' });
    state.resolve(bitmap()); await flush();
    const request = state.worker.messages.find(m => m.type === 'frame')!;
    if (request.type !== 'frame') throw new Error('Frame not submitted');
    state.worker.onmessage!({ data: { type: 'result', bitmap: bitmap(), ticket: request.ticket, timestamp: request.timestamp,
      inferenceMs: 1, faces: [], matrices: [] } });
    state.video.videoWidth = 3840; state.video.videoHeight = 2160; state.video.currentTime++; state.tick();
    expect(state.capture).toHaveBeenLastCalledWith(state.video, { resizeWidth: 1920, resizeHeight: 1080, resizeQuality: 'medium' });
  } finally { state.pipeline.dispose(); }
});

it('프레임 취득 자체가 멈춰도 제한 시간 후 오류를 알린다', async () => {
  vi.useFakeTimers(); const state = captureInProgress();
  try { await vi.advanceTimersByTimeAsync(8000); expect(state.error).toHaveBeenCalledOnce(); expect(state.worker.terminated).toBe(true); }
  finally { state.pipeline.dispose(); }
});

it('이전 입력의 늦은 bitmap은 추론하지 않고 닫는다', async () => {
  const state = captureInProgress(), image = bitmap();
  state.pipeline.setSource(new Photo() as unknown as HTMLImageElement);
  state.resolve(image); await flush();
  try { expect(state.worker.messages.filter(m => m.type === 'frame')).toHaveLength(0); expect(image.close).toHaveBeenCalledOnce(); }
  finally { state.pipeline.dispose(); }
});

it('종료된 파이프라인의 늦은 ready는 앱을 다시 준비 상태로 바꾸지 않는다', () => {
  const state = captureInProgress(); state.pipeline.dispose();
  state.worker.onmessage!({ data: { type: 'ready', delegate: 'CPU' } });
  expect(state.ready).toHaveBeenCalledTimes(1);
});

it('중복된 이전 결과가 현재 프레임의 응답 제한 시간을 해제하지 않는다', async () => {
  vi.useFakeTimers(); const state = captureInProgress(), first = bitmap();
  state.resolve(first); await flush();
  const request = state.worker.messages.find(m => m.type === 'frame')!;
  if (request.type !== 'frame') throw new Error('Frame not submitted');
  const response: WorkerResponse = { type: 'result', bitmap: first, ticket: request.ticket, timestamp: request.timestamp, inferenceMs: 1, faces: [], matrices: [] };
  state.worker.onmessage!({ data: response });
  state.video.currentTime++; state.tick(); state.resolve(bitmap()); await flush();
  state.worker.onmessage!({ data: { ...response, bitmap: bitmap() } });
  try { await vi.advanceTimersByTimeAsync(8000); expect(state.error).toHaveBeenCalledOnce(); }
  finally { state.pipeline.dispose(); }
});

it('Worker 전송 실패 때 소유한 bitmap을 닫고 오류를 알린다', async () => {
  const state = captureInProgress(), image = bitmap();
  state.worker.postMessage = () => { throw new Error('Transfer failed'); };
  state.resolve(image); await flush();
  try { expect(state.error).toHaveBeenCalledOnce(); expect(image.close).toHaveBeenCalledOnce(); }
  finally { state.pipeline.dispose(); }
});


it('현재 코 영상이 단색이면 즉시 막고 탭 전환 뒤에도 안정된 재검출을 기다린다', async () => {
  vi.useFakeTimers(); const state = captureInProgress();
  try {
    state.pipeline.setFilterMode(true);
    await deliver(state);
    const current = await deliver(state, [face], [matrix], true);
    const observed = state.frame.mock.lastCall![0];
    expect(observed.bitmap).toBe(current);
    for (const q of [observed.quality, observed.previewQuality, observed.filterQuality])
      expect(q).toMatchObject({ ok: false, reason: 'obscured', frame: null });
    state.pipeline.setFilterMode(false);
    await deliver(state);
    expect(state.frame.mock.lastCall![0].previewQuality.reason).toBe('recovering');
    await vi.advanceTimersByTimeAsync(120); await deliver(state);
    expect(state.frame.mock.lastCall![0].previewQuality.ok).toBe(true);
  } finally { state.pipeline.dispose(); }
});

it.each([false, true])('100ms intermittent turn detection expires once and requires consecutive results (filter=%s)', async filter => {
  vi.useFakeTimers(); const state=captureInProgress(), turns=[...matrix];
  turns[8]=.6; turns[10]=.8; // atan2(.6,.8) = 36.87°
  state.pipeline.setFilterMode(filter);
  type Event = [number, string, number];
  const actual: Event[] = [];
  const images: ImageBitmap[] = [];
  try {
    const start=performance.now();
    for (const valid of [true,false,true,false,true,false,true,false,true,true,true]) {
      if (images.length) await vi.advanceTimersByTimeAsync(100);
      images.push(await deliver(state,valid?[face]:[],valid?[turns]:[]));
      const shown=state.frame.mock.calls.at(-1)![0];
      const quality=filter?shown.filterQuality:shown.previewQuality;
      actual.push([performance.now()-start, quality.reason, images.indexOf(shown.bitmap)]);
      expect(shown.quality.ok).toBe(false);
    }
    console.log(JSON.stringify({filter,actual}));
    expect(actual).toEqual([[0,'ready',0],[100,'ready',0],[200,'ready',0],[300,'missing',3],
      [400,'recovering',4],[500,'missing',5],[600,'recovering',6],[700,'missing',7],
      [800,'recovering',8],[900,'recovering',9],[1000,'ready',10]]);
  } finally {state.pipeline.dispose();}
});

it('20° roll jitter holds one complete preview and recovery cannot span a gap in observations', async () => {
  vi.useFakeTimers(); const state=captureInProgress(), start=performance.now();
  const tilted=(degrees:number)=>{
    const points=face.map(p=>({...p}));
    points[263].y=points[33].y+(points[263].x-points[33].x)*960/720*Math.tan(degrees*Math.PI/180);
    return points;
  };
  try {
    const levels=[];
    for(const [time,angle] of [[0,19.8],[100,20.2],[200,19.8],[300,20.2],[400,19.8],[610,19.8],[710,19.8],[750,19.8],[810,19.8],[870,19.8]]) {
      await vi.advanceTimersByTimeAsync(start+time-performance.now());
      await deliver(state,[tilted(angle)]);
      const shown=state.frame.mock.calls.at(-1)![0];
      levels.push(shown.previewQuality.ok?(shown.effectGain??1):0);
    }
    expect(levels).toEqual([1,1,1,0,0,0,0,0,.5,1]);
  } finally {state.pipeline.dispose();}
});

it('a source resolution change breaks a pending hold even when the new frame is missing',async()=>{
  vi.useFakeTimers();const state=captureInProgress();
  try {
    await deliver(state);const pending=await deliver(state,[]);
    expect(state.frame).toHaveBeenCalledTimes(1);
    state.resolve(bitmap());await flush();
    const req=state.worker.messages.filter(m=>m.type==='frame').at(-1)!;
    const image={width:640,height:480,close:vi.fn()} as unknown as ImageBitmap;
    state.worker.onmessage!({data:{type:'result',ticket:req.ticket,timestamp:req.timestamp,bitmap:image,inferenceMs:1,faces:[],matrices:[]}});
    expect(pending.close).toHaveBeenCalledOnce();
    expect(state.frame.mock.lastCall![0]).toMatchObject({bitmap:image,quality:{ok:false},previewQuality:{reason:'missing'}});
    await vi.advanceTimersByTimeAsync(400);
    expect(state.frame).toHaveBeenCalledTimes(2);
  } finally {state.pipeline.dispose();}
});
