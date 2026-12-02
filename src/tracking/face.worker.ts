import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import { liftedOpenings } from './apertures';
import type { Point } from '../core/geometry';
import type { WorkerRequest, WorkerResponse } from './messages';

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
};
let detector: FaceLandmarker | null = null;
let trackingCanvas: OffscreenCanvas | null = null;

// The landmark model can fit a nose behind a solid occluder. Reject only
// literal absence of RGB contrast across the current central ridge samples.
function flatRidge(ctx: OffscreenCanvasRenderingContext2D, face: Point[]): boolean {
  const samples = [197, 195, 5, 4].map(i => face[i]);
  const { width, height } = ctx.canvas;
  if (samples.some(p => !p || !Number.isFinite(p.x + p.y) || p.x <= 0 || p.x >= 1 || p.y <= 0 || p.y >= 1)) return false;
  const xs = samples.map(p => Math.floor(p.x * width)), ys = samples.map(p => Math.floor(p.y * height));
  const x = Math.max(0, Math.min(...xs) - 1), y = Math.max(0, Math.min(...ys) - 1);
  const w = Math.min(width, Math.max(...xs) + 2) - x, h = Math.min(height, Math.max(...ys) + 2) - y;
  const { data } = ctx.getImageData(x, y, w, h);
  for (let i = 4; i < data.length; i += 4) {
    if (data[i] !== data[0] || data[i + 1] !== data[1] || data[i + 2] !== data[2]) return false;
  }
  return true;
}

async function initialize(base: string) {
  try {
    const fileset = await FilesetResolver.forVisionTasks(new URL('vendor/wasm', base).href);
    const create = (delegate: 'GPU' | 'CPU') => FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: new URL('assets/face_landmarker.task', base).href, delegate },
      canvas: new OffscreenCanvas(1, 1), runningMode: 'VIDEO', numFaces: 2,
      minFaceDetectionConfidence: .65, minFacePresenceConfidence: .65, minTrackingConfidence: .65,
      outputFacialTransformationMatrixes: true, outputFaceBlendshapes: false,
    });
    let delegate: 'GPU' | 'CPU' = 'GPU';
    try { detector = await create('GPU'); }
    catch { delegate = 'CPU'; detector = await create('CPU'); }
    scope.postMessage({ type: 'ready', delegate });
  } catch {
    scope.postMessage({ type: 'fatal', message: '얼굴 추적 모델을 시작하지 못했습니다. 앱을 다시 실행해 주세요.' });
  }
}

scope.onmessage = event => {
  const msg = event.data;
  if (msg.type === 'init') { void initialize(msg.base); return; }
  const start = performance.now();
  try {
    if (!detector) throw new Error('Model not ready');
    // Keep the captured bitmap for display; infer from a smaller copy of this
    // exact frame, never from a later video frame.
    const scale = Math.min(1, 960 / Math.max(msg.bitmap.width, msg.bitmap.height));
    trackingCanvas ??= new OffscreenCanvas(1, 1);
    const width = Math.round(msg.bitmap.width * scale), height = Math.round(msg.bitmap.height * scale);
    if (trackingCanvas.width !== width || trackingCanvas.height !== height) {
      trackingCanvas.width = width; trackingCanvas.height = height;
    }
    const context = trackingCanvas.getContext('2d', { willReadFrequently: true })!;
    context.drawImage(msg.bitmap, 0, 0, width, height);
    const result = detector.detectForVideo(trackingCanvas, msg.timestamp);
    const face = result.faceLandmarks.length === 1 ? result.faceLandmarks[0] : null;
    const flatNose = !!face && flatRidge(context, face);
    const matrix = result.facialTransformationMatrixes[0]?.data;
    const openings = face && matrix && !flatNose ? liftedOpenings(context, face, matrix) : undefined;
    scope.postMessage({ type: 'result', bitmap: msg.bitmap, ticket: msg.ticket, timestamp: msg.timestamp,
      inferenceMs: performance.now() - start, faces: result.faceLandmarks,
      flatNose, liftedOpenings: openings,
      matrices: result.facialTransformationMatrixes.map(matrix => matrix.data) }, [msg.bitmap]);
  } catch {
    scope.postMessage({ type: 'result', bitmap: msg.bitmap, ticket: msg.ticket, timestamp: msg.timestamp,
      inferenceMs: performance.now() - start, faces: [], matrices: [], error: '추적을 잠시 사용할 수 없습니다' }, [msg.bitmap]);
  } finally {
    trackingCanvas?.getContext('2d')?.clearRect(0, 0, trackingCanvas.width, trackingCanvas.height);
  }
};
