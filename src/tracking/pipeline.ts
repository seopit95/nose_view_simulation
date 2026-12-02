import { FrameGate } from '../core/frame-gate';
import { consultationPreview, evaluateFace, liveFilterStrength, type Point, type Quality } from '../core/geometry';
import type { WorkerRequest, WorkerResponse } from './messages';

export type TrackedFrame = { bitmap: ImageBitmap; quality: Quality; previewQuality: Quality; filterQuality: Quality; landmarks: Point[] | null; effectGain?: number; inferenceMs: number; processingMs: number };
type Callbacks = { hold?: () => void; ready: (delegate: string) => void; frame: (frame: TrackedFrame) => void; error: (message: string) => void };

export class Pipeline {
  private worker: Worker;
  private gate = new FrameGate();
  private source: HTMLVideoElement | HTMLImageElement | null = null;
  private ready = false;
  private disposed = false;
  private paused = false;
  private animation = 0;
  private lastVideoTime = -1;
  private imageSubmitted = false;
  private timeout: ReturnType<typeof setTimeout> | undefined;
  private filterMode = false;
  private active = false;
  private lastReadyAt = 0;
  private displayedPreviewReady = false;
  private bitmapSize = [0, 0];
  private previousGoodAt = 0;
  private restoredAt: number | null = null;
  private displayedFilterReady = false;
  private recovering = false;
  private stableSince: number | null = null;
  private heldFrame: TrackedFrame | null = null;
  private holdTimeout: ReturnType<typeof setTimeout> | undefined;

  constructor(private callbacks: Callbacks) {
    this.worker = new Worker(new URL('vendor/face-worker.js', document.baseURI));
    this.worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const msg = event.data;
      if (this.disposed) { if (msg.type === 'result') msg.bitmap.close(); return; }
      if (msg.type === 'ready') {
        if (this.ready) return;
        clearTimeout(this.timeout); this.ready = true; this.callbacks.ready(msg.delegate); return;
      }
      if (msg.type === 'fatal') { this.fail(msg.message); return; }
      if (!this.gate.isPending(msg.ticket)) { msg.bitmap.close(); return; }
      clearTimeout(this.timeout);
      const accepted = this.gate.complete(msg.ticket);
      if (this.disposed || !accepted || this.paused) { msg.bitmap.close(); return; }
      const obscured: Quality | null = msg.faces.length === 1 && msg.flatNose
        ? { ok: false, reason: 'obscured', frame: null, yaw: 0, pitch: 0, roll: 0 } : null;
      const quality = obscured ?? evaluateFace(msg.faces, msg.matrices, msg.bitmap.width, msg.bitmap.height);
      const filterQuality = obscured ?? evaluateFace(msg.faces, msg.matrices, msg.bitmap.width, msg.bitmap.height, 'filter');
      // For frontal yaw both local frames use the same eye axis and nose size.
      if (msg.liftedOpenings) for (const q of [quality, filterQuality]) {
        if (q.frame?.regions) q.frame.regions.openings = msg.liftedOpenings;
      }
      this.present({ bitmap: msg.bitmap, quality, previewQuality: consultationPreview(quality, filterQuality), filterQuality, landmarks: msg.faces.length === 1 ? msg.faces[0] : null, inferenceMs: msg.inferenceMs,
        processingMs: performance.now() - msg.timestamp });
    };
    this.worker.onerror = () => this.fail('얼굴 추적 엔진이 중단되었습니다. 앱을 다시 실행해 주세요.');
    this.send({ type: 'init', base: new URL('./', document.baseURI).href });
    this.timeout = setTimeout(() => this.fail('모델 준비 시간이 초과되었습니다. 앱을 다시 실행해 주세요.'), 30000);
    this.animation = requestAnimationFrame(this.tick);
  }

  private send(message: WorkerRequest, transfer?: Transferable[]) { this.worker.postMessage(message, transfer ?? []); }
  private clearHeldFrame() {
    clearTimeout(this.holdTimeout); this.holdTimeout = undefined;
    this.heldFrame?.bitmap.close(); this.heldFrame = null;
  }
  private resetContinuity() {
    this.clearHeldFrame(); this.active = false; this.recovering = false;
    this.stableSince = null; this.restoredAt = null;
  }
  private deliver(frame: TrackedFrame) {
    this.displayedFilterReady = liveFilterStrength(frame.filterQuality) > 0;
    this.displayedPreviewReady = liveFilterStrength(frame.previewQuality, true) > 0;
    this.callbacks.frame(frame);
  }
  setFilterMode(enabled: boolean) {
    if (this.disposed || this.filterMode === enabled) return;
    const pending = this.heldFrame, settling = this.recovering;
    this.heldFrame = null;
    this.resetContinuity(); this.filterMode = enabled; this.recovering = settling;
    if (pending) this.present(pending);
    else this.active = !settling && (enabled ? this.displayedFilterReady : this.displayedPreviewReady);
  }
  private waiting(frame: TrackedFrame): TrackedFrame {
    if (!(this.filterMode ? frame.filterQuality : frame.previewQuality).ok) return frame;
    const suppress = (q: Quality): Quality => q.ok ? { ...q, ok: false, frame: null, reason: 'recovering' } : q;
    return { ...frame, previewQuality: suppress(frame.previewQuality), filterQuality: suppress(frame.filterQuality), quality: suppress(frame.quality) };
  }
  private present(frame: TrackedFrame) {
    const now = performance.now();
    const q = this.filterMode ? frame.filterQuality : frame.previewQuality;
    const good = liveFilterStrength(q, !this.filterMode) > 0;
    if (this.bitmapSize[0] !== frame.bitmap.width || this.bitmapSize[1] !== frame.bitmap.height) {
      this.resetContinuity();
      this.bitmapSize = [frame.bitmap.width, frame.bitmap.height];
    }
    if (good && this.recovering) {
      if (this.stableSince === null || now - this.previousGoodAt > 200) this.stableSince = now;
      this.previousGoodAt = now;
    }
    if (good && (!this.recovering || now - this.stableSince! >= 120)) {
      this.clearHeldFrame();
      if (this.recovering && !this.active) this.restoredAt = now;
      this.active = true; this.recovering = false; this.stableSince = null; this.lastReadyAt = now;
      // Ease the effect back on consecutive current images after losing lock.
      if (this.restoredAt !== null) {
        const t = Math.min(1, (now - this.restoredAt) / 120);
        if (t < 1) {
          this.deliver({ ...frame, effectGain: t*t*(3-2*t), quality: this.waiting(frame).quality });
          return;
        }
        this.restoredAt = null;
      }
      this.deliver(frame); return;
    }
    if (!good) { this.stableSince = null; this.restoredAt = null; }
    this.recovering = true;
    // Missing detections and a modest manual pose boundary may keep the
    // last COMPLETE display. A crop, obstruction or invalid geometry cannot.
    const safeToHold = good || q.reason === 'missing' || (q.reason === 'pose' && frame.filterQuality.ok &&
      Math.abs(frame.filterQuality.roll) <= 22 && frame.filterQuality.pitch <= 22);
    const remaining = this.lastReadyAt + 300 - now;
    if (this.active && safeToHold && remaining > 0) {
      if (!this.heldFrame) this.callbacks.hold?.();
      this.heldFrame?.bitmap.close(); this.heldFrame = frame;
      this.holdTimeout ??= setTimeout(() => {
        const pending = this.heldFrame; this.heldFrame = null; this.holdTimeout = undefined;
        this.active = false;
        if (pending) this.deliver(this.waiting(pending));
      }, remaining);
      return;
    }
    this.clearHeldFrame(); this.active = false;
    this.deliver(this.waiting(frame));
  }
  private fail(message: string) {
    if (this.disposed) return;
    this.dispose(); this.callbacks.error(message);
  }
  setSource(source: HTMLVideoElement | HTMLImageElement | null) {
    this.resetContinuity(); this.displayedFilterReady = false; this.displayedPreviewReady = false;
    this.gate.invalidate(); this.source = source; this.lastVideoTime = -1; this.imageSubmitted = false; this.paused = false;
  }
  setPaused(paused: boolean) {
    const settling = this.recovering;
    this.resetContinuity(); this.recovering = settling;
    this.paused = paused; this.gate.invalidate();
    if (!paused) { this.lastVideoTime = -1; this.imageSubmitted = false; this.active = !settling && (this.filterMode ? this.displayedFilterReady : this.displayedPreviewReady); }
  }
  private tick = () => {
    if (this.disposed) return;
    this.animation = requestAnimationFrame(this.tick);
    if (!this.ready || this.paused || !this.source) return;
    const source = this.source;
    const video = source instanceof HTMLVideoElement;
    if (video && (source.readyState < 2 || source.currentTime === this.lastVideoTime)) return;
    if (!video && (!source.complete || this.imageSubmitted)) return;
    const ticket = this.gate.begin();
    if (!ticket) return;
    const w = video ? source.videoWidth : source.naturalWidth;
    const h = video ? source.videoHeight : source.naturalHeight;
    if (!w || !h) { this.gate.complete(ticket); return; }
    if (video) this.lastVideoTime = source.currentTime;
    else this.imageSubmitted = true;
    const scale = Math.min(1, 1920 / Math.max(w, h));
    const timestamp = performance.now();
    // Capture can hang before anything reaches the Worker. A stale capture may
    // release its own ticket, but must never clear a newer frame's watchdog.
    this.timeout = setTimeout(() => {
      if (!this.gate.isPending(ticket)) return;
      if (this.gate.complete(ticket)) this.fail('카메라 프레임 취득 시간이 초과되었습니다. 앱을 다시 불러와 주세요.');
    }, 8000);
    void createImageBitmap(source, { resizeWidth: Math.round(w * scale), resizeHeight: Math.round(h * scale), resizeQuality: 'medium' })
      .then(bitmap => {
        if (this.disposed || !this.gate.isCurrent(ticket)) {
          bitmap.close();
          if (this.gate.isPending(ticket)) { clearTimeout(this.timeout); this.gate.complete(ticket); }
          return;
        }
        clearTimeout(this.timeout);
        this.timeout = setTimeout(() => this.fail('영상 처리가 멈췄습니다. 앱을 다시 실행해 주세요.'), 8000);
        try { this.send({ type: 'frame', bitmap, timestamp, ticket }, [bitmap]); }
        catch (error) { bitmap.close(); throw error; }
      })
      .catch(() => {
        if (!this.gate.isPending(ticket)) return;
        clearTimeout(this.timeout);
        const current = this.gate.complete(ticket);
        if (!current || this.disposed) return;
        this.fail('카메라 프레임을 읽지 못했습니다. 카메라 연결을 확인해 주세요.');
      });
  };
  dispose() {
    this.resetContinuity(); this.displayedFilterReady = false; this.displayedPreviewReady = false;
    this.disposed = true; this.gate.invalidate(); this.source = null;
    clearTimeout(this.timeout); cancelAnimationFrame(this.animation); this.worker.terminate();
  }
}
