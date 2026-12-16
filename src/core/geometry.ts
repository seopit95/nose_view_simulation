import { sanitizeAdjustments, sliderResponse, type Adjustments } from './adjustments';
export { sanitizeAdjustments, ZERO, type Adjustments } from './adjustments';
export type Point = { x: number; y: number; z?: number };
export type NoseProfile = { turn: number; tip: Point };
export type NoseRegion = { center: Point; radius: Point; visibility: number };
type BridgeWall = NoseRegion & { inner: number; taper: number; tangent: Point };
type OrbitLimit = { inner: number; bottom: number; diagonal: number };
type RimRegion = NoseRegion & { tangent: Point };
type TipShape = { domes: [NoseRegion, NoseRegion]; core: NoseRegion; slope: number };
export type NoseRegions = { tip: NoseRegion; alar: [NoseRegion, NoseRegion]; nostrils: [RimRegion, RimRegion]; aspect: number;
  bridgeWalls: [BridgeWall, BridgeWall]; orbitLimits: OrbitLimit[]; tipShape?: TipShape; openings: [NoseRegion, NoseRegion]; columella: NoseRegion; lipY: number };
export type NoseFrame = { center: Point; axis: Point; width: number; height: number; profile?: NoseProfile; regions?: NoseRegions };
export type QualityReason = 'ready' | 'missing' | 'multiple' | 'pose' | 'cropped' | 'small' | 'invalid' | 'recovering' | 'obscured';
export type Quality = { ok: boolean; reason: QualityReason; frame: NoseFrame | null; yaw: number; pitch: number; roll: number };

export const QUALITY_TEXT: Record<QualityReason, string> = {
  ready: '정면 얼굴 추적 중', missing: '얼굴을 화면 가운데에 맞춰 주세요',
  multiple: '한 분만 화면에 들어와 주세요', pose: '얼굴을 정면으로 돌려 주세요',
  cropped: '얼굴 전체가 보이도록 맞춰 주세요', small: '카메라에 조금 더 가까이 와 주세요',
  invalid: '얼굴을 다시 확인하고 있습니다',
  recovering: '얼굴 추적을 안정화하고 있습니다',
  obscured: '현재 영상에서 코 윤곽을 확인할 수 없습니다',
};

/** Local inverse UV deformation, in nose-width / nose-height units. No physical measurements. */
export function inverseWarp(p: Point, input: Partial<Adjustments>, profile?: NoseProfile, regions?: NoseRegions): Point {
  // Same slider response curve as the GPU; values stay in −100…100 units below.
  const raw = sanitizeAdjustments(input);
  const a = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, sliderResponse(v) * 100])) as Adjustments;
  if (profile && !Number.isFinite(profile.turn + profile.tip.x + profile.tip.y)) profile = undefined;
  const turn = profile ? Math.max(-1, Math.min(1, profile.turn)) : 0;
  const side = Math.abs(turn), tipX = (profile?.tip.x ?? 0) * side, tipY = .3 * (1 - side) + (profile?.tip.y ?? .3) * side;
  const envelope = Math.max(0, 1 - (p.x / .95) ** 2 - (p.y / .82) ** 2) ** 2;
  const lower = Math.exp(-(((p.y - .23) / .45) ** 2));
  const bridge = Math.exp(-(((p.y + .26) / .32) ** 2));
  // Before the profile blend, center the tip lift on the observed tip. Each side
  // is rescaled to the space left to its nose edge: a turned nose's far half is
  // foreshortened, so the far nostril gets a narrower field, and both fade at the edge.
  const tipShift = Math.max(-.6, Math.min(.6, profile?.tip.x ?? 0)) * (1 - side);
  const u = (p.x - tipShift) * .95 / (.95 - Math.sign(p.x - tipShift) * tipShift);
  const tip = Math.exp(-(((u - tipX) / .45) ** 2) - ((p.y - tipY) / .32) ** 2);
  const tipEnvelope = Math.min(envelope, Math.max(0, 1 - (u / .95) ** 2 - (p.y / .82) ** 2) ** 2);
  const scale = 1 + envelope * (regions ? 0 : a.width / 100 * .35 * lower) * (1 - side);
  // In profile the bridge is a silhouette. Restrict projection to a strip
  // along the observed root-tip line and taper out above the nostril rim.
  const ridgeMix = smooth((side - .6) / .4);
  const along = Math.max(0, Math.min(1, (p.y + .5) / Math.max(.001, tipY + .5)));
  const ridgeX = tipX * (1.25 * along - .25);
  const strip = (1 - smooth((Math.abs(p.x - ridgeX) - .08) / .44)) * (1 - smooth((p.y - .06) / .26));
  const projection = bridge * (1 + ridgeMix * (strip - 1));
  let q = { x: p.x / scale - turn * envelope * a.projection / 100 * .22 * projection,
    y: p.y + a.tip / 100 * .16 * tip * tipEnvelope };
  if (!regions) return q;
  const weight = (q: Point, r: NoseRegion) => Math.max(0, 1 - ((q.x - r.center.x) / r.radius.x) ** 2 - ((q.y - r.center.y) / r.radius.y) ** 2) ** 3 * r.visibility;
  // Each bounded, compact field is composed in a fixed order. A detail never
  // moves a hidden-side region or samples a previous frame's anchor.
  if (a.bridge) {
    const { aspect } = regions;
    let clearance = 1;
    for (const [i, eye] of regions.orbitLimits.entries()) {
      const inward = (i ? -1 : 1) * p.x * aspect;
      clearance = Math.min(clearance, Math.max(inward - eye.inner, p.y - eye.bottom,
        (inward + p.y) * Math.SQRT1_2 - eye.diagonal));
    }
    for (const [i, wall] of regions.bridgeWalls.entries()) {
      if (!wall.visibility) continue;
      const sign = i ? 1 : -1, n = wall.tangent;
      const dx = (p.x - wall.center.x) * aspect, dy = p.y - wall.center.y;
      const along = (dy * n.x - dx * n.y) / wall.radius.y;
      const shift = wall.taper * Math.max(-1, Math.min(1, along));
      const across = sign * (dx * n.x + dy * n.y) - shift;
      const inner = wall.inner + shift, outer = wall.radius.x * aspect - shift;
      const reach = Math.min(inner, outer, wall.radius.y);
      const lateral = 1 - smooth(Math.abs(across) / (across < 0 ? inner : outer));
      const ends = 1 - smooth((Math.abs(along) - .2) / .8);
      const travel = sign * a.bridge / 100 * .32 * reach * wall.visibility * lateral * ends * smooth(clearance / reach);
      q.x -= n.x * travel / aspect;
      q.y -= n.y * travel;
    }
  }
  for (let i = 0; i < 2; i++) {
    const r = regions.alar[i], direction = i === 0 ? -1 : 1;
    q.x -= direction * a.width / 100 * (1 - side) * r.radius.x * .28 * weight(q, r);
  }
  q.y += a.columella / 100 * regions.columella.radius.y * .28 * weight(q, regions.columella);
  for (const opening of regions.openings) {
    q.x -= (q.x - opening.center.x) * (a.nostrilWidth / 100) * .60 * weight(q, opening);
  }
  // Fade over enough space for combined tip/columella motion: a narrow final
  // blend can reverse the sampling gradient above a short nose-to-lip gap.
  const detailMask = (p: Point, lipFade = .40) => smooth((regions.lipY - .04 - p.y) / lipFade) * smooth((1 - (p.x / .95) ** 2 - (p.y / .82) ** 2) / .2);
  const mask = detailMask(p);
  q = { x: p.x + (q.x - p.x) * mask, y: p.y + (q.y - p.y) * mask };
  if (mask && a.alarLift) {
    // One field from the pinned columellar base to the lobule, with the
    // original rounded outer cap. Foreshortened sills have bounded slope.
    const base = regions.columella.center, left = q.x < base.x;
    const r = regions.alar[left ? 0 : 1], direction = left ? -1 : 1;
    const span = Math.max(0, direction * (r.center.x - base.x));
    const follow = smooth(Math.abs(q.x - base.x) / Math.max(span, .0001));
    const y = base.y + (r.center.y - base.y) * follow;
    const dx = Math.max(0, direction * (q.x - r.center.x)) / r.radius.x;
    const dy = (q.y - y) / r.radius.y;
    const lift = follow * Math.min(1, span / r.radius.x) * Math.max(0, 1 - dx * dx - dy * dy) ** 3;
    q.y += a.alarLift / 100 * r.radius.y * .28 * r.visibility * lift * detailMask(q);
  }
  // Resize in source coordinates so other controls cannot drag a protected
  // aperture or columellar boundary through the tip-size field.
  if (mask && a.tipSize && regions.tipShape) {
    const { core, domes: [left, right], slope } = regions.tipShape;
    const dy = q.y - core.center.y;
    const along = .55 * dy * weight({ x: q.x - slope * dy, y: q.y }, core);
    const across = .30 * (right.radius.x * weight(q, right) - left.radius.x * weight(q, left));
    q.x -= mask * a.tipSize / 100 * (across + slope * along);
    q.y -= mask * a.tipSize / 100 * along;
  }
  if (mask && a.nostrilExposure) {
    // Rotate in isotropic image units. The floor is stationary and positive
    // inverse sampling along its normal raises the corresponding upper edge.
    const aspect = regions.aspect;
    for (const r of regions.nostrils) {
      if (!r.visibility) continue;
      const t = r.tangent, dx = (q.x - r.center.x) * aspect, dy = q.y - r.center.y;
      const along = (dx * t.x + dy * t.y) / (r.radius.x * aspect);
      const across = (dy * t.x - dx * t.y) / r.radius.y;
      const v = across > 0 ? across / .72 : across;
      const support = Math.max(0, 1 - along * along - v * v) ** 3;
      const travel = Math.min(r.radius.x * aspect, r.radius.y) * .32 * a.nostrilExposure / 100;
      const d = travel * support * r.visibility * detailMask(q, r.radius.y);
      q.x -= t.y * d / aspect;
      q.y += t.x * d;
    }
  }
  return q;
}

const smooth = (value: number) => { const t = Math.max(0, Math.min(1, value)); return t * t * (3 - 2 * t); };
// Profile estimates jitter across 90°. Keep a small margin, then fade before
// rejecting the pose; every anchor still comes from the current frame.
const PROFILE_YAW_FULL = 95, PROFILE_YAW_LIMIT = 100;

const ORBIT_LANDMARKS = [
  [70, 63, 105, 66, 107, 55, 133, 243, 244, 233, 128, 121, 120, 119, 118, 117, 111, 33, 230],
  [300, 293, 334, 296, 336, 285, 362, 463, 464, 453, 357, 350, 349, 348, 347, 346, 340, 263, 450],
];

/** Geometric regions, not a pixel segmentation of nostril openings. */
export function noseRegions(points: Point[], frame: NoseFrame, width: number, height: number): NoseRegions | undefined {
  const valid = (i: number) => {
    const p = points[i];
    return p && Number.isFinite(p.x + p.y + (p.z ?? NaN)) && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1;
  };
  if (![0, 1, 2, 4].every(valid)) return;
  const local = (i: number): Point => {
    const dx = points[i].x * width - frame.center.x, dy = points[i].y * height - frame.center.y;
    return { x: (dx * frame.axis.x + dy * frame.axis.y) / frame.width, y: (-dx * frame.axis.y + dy * frame.axis.x) / frame.height };
  };
  const tipTop = local(4), tipBottom = local(1), bottom = local(2), lip = local(0);
  const tip = { x: (tipTop.x + tipBottom.x) / 2, y: (tipTop.y + tipBottom.y) / 2 };
  const inNose = (p: Point) => Math.abs(p.x) <= .9 && p.y >= -.1 && p.y <= .7;
  if (!inNose(tip) || !inNose(bottom) || tip.y > bottom.y - .04 || lip.y < bottom.y + .1 || lip.y > 1.4) return;
  const region = (center: Point, rx: number, ry: number, visibility = 1): NoseRegion => ({ center, radius: { x: rx, y: ry }, visibility });
  const turn = frame.profile?.turn ?? 0;
  const aspect = frame.width / frame.height;
  // Inward, inferior and diagonal supporting lines contain the projected orbit.
  // The opposite orbit can cross the ridge on a turn. Keep both limits.
  const orbitLimits: OrbitLimit[] = [];
  for (const [side, ids] of ORBIT_LANDMARKS.entries()) {
    if (!ids.every(valid)) break;
    const inward = side ? -1 : 1, pad = .06 * aspect;
    const outline = ids.map(local);
    orbitLimits.push({
      inner: Math.max(...outline.map(p => inward * p.x * aspect)) + pad,
      bottom: Math.max(...outline.map(p => p.y)) + pad,
      diagonal: Math.max(...outline.map(p => (inward * p.x * aspect + p.y) * Math.SQRT1_2)) + pad,
    });
  }
  // Distances below use one image metric (nose-height units) on both axes.
  const bridgeWall = (upper: number, high: number, low: number, edge: number, canthus: number, trough: number, sign: number): BridgeWall => {
    const inactive = { ...region({ x: 0, y: 0 }, 1, 1, 0), inner: 1, taper: 0, tangent: { x: 1, y: 0 } };
    if (orbitLimits.length !== 2 || ![6, 197, 195, 5, upper, high, low, edge, canthus, trough].every(valid)) return inactive;
    const ridge = local(197), lower = local(195);
    const dx = (lower.x - ridge.x) * aspect, dy = lower.y - ridge.y;
    const length = Math.hypot(dx, dy);
    if (dy < .035 || Math.abs(dx) > dy) return inactive;
    const n = { x: dy / length, y: -dx / length };
    const project = (i: number) => {
      const p = local(i), x = (p.x - ridge.x) * aspect, y = p.y - ridge.y;
      return { x: sign * (n.x * x + n.y * y), y: n.x * y - n.y * x };
    };
    const start = project(6).y, end = project(5).y;
    const u = project(upper), a = project(high), b = project(low);
    if (!(start < a.y && u.y < a.y && a.y < b.y && b.y < end) || Math.min(u.x, a.x, b.x) <= 0 ||
        Math.max(u.x, a.x, b.x) > .45 * aspect || start < -.4 || end > .45) return inactive;
    const inner = (u.x + b.x) / 2, taper = (b.x - u.x) / 2;
    const outer = Math.min(...[edge, canthus, trough].map(i => project(i).x - inner), .24 * aspect);
    const clearance = inner + outer - Math.max(u.x, a.x, b.x);
    if (clearance <= 0) return inactive;
    const half = (end - start) / 2, mid = (end + start) / 2;
    const center = { x: ridge.x + (sign * inner * n.x - mid * n.y) / aspect, y: ridge.y + sign * inner * n.y + mid * n.x };
    const pixels = Math.min(u.x, a.x, b.x, clearance, half, length) * frame.height * Math.min(1, 960 / Math.max(width, height));
    return { ...region(center, outer / aspect, half, (1 - Math.abs(turn)) * smooth((pixels - 1) / 3)), inner, taper, tangent: n };
  };
  const wingRY = .22, rimRY = .13, baseRY = Math.min(.14, (lip.y - bottom.y) * .5);
  const pair = (wingId: number, rimId: number, direction: number) => {
    const measured = valid(wingId) && valid(rimId);
    // Inactive uniforms still participate in shader arithmetic: keep them finite.
    const wing = measured ? local(wingId) : { x: 0, y: 0 };
    const rim = measured ? local(rimId) : { x: 0, y: 0 };
    const gap = Math.min(direction * (wing.x - rim.x), direction * (rim.x - tip.x));
    // A rim displaced up the bridge can still fit inside the full nose box.
    // Check overlap of the actual vertical support intervals on this side.
    const adjacent = Math.abs(wing.y - bottom.y) < wingRY + baseRY && Math.abs(wing.y - rim.y) < wingRY + rimRY;
    const visible = measured && adjacent && inNose(wing) && inNose(rim)
      ? smooth((gap - .04) / .04) * (1 - Math.max(0, direction * turn)) : 0;
    return { wing: region(wing, .26, wingRY, visible), rim: region(rim, .22, rimRY, visible) };
  };
  const left = pair(64, 79, -1), right = pair(294, 309, 1);
  if (!left.wing.visibility && !right.wing.visibility) return;
  // Surface landmarks approximate the two dome shoulders and infratip break.
  // Fit supports anew in projected nose coordinates, including foreshortening.
  const tipShape = (): TipShape | undefined => {
    if (!valid(19) || !valid(94)) return;
    const lower = local(19), base = local(94), span = tipBottom.y - tipTop.y;
    if (span * frame.height < 2 || !inNose(lower) || !inNose(base) ||
        lower.y <= tipBottom.y || lower.y >= base.y || base.y > bottom.y) return;
    const slope = Math.max(-1.2, Math.min(1.2, (tipBottom.x - tipTop.x) / span));
    const ry = Math.min(.24, base.y - tip.y, 1.35 * (lower.y - tip.y));
    const rx = Math.min(.22, .8 * span * frame.height / frame.width);
    const core = region(tip, rx, ry);
    const dome = (topId: number, lowerId: number, direction: number, rim: NoseRegion) => {
      const inactive = region(tip, 1, 1, 0);
      if (!rim.visibility || !valid(topId) || !valid(lowerId)) return inactive;
      const high = local(topId), low = local(lowerId);
      const center = { x: (high.x + low.x) / 2, y: (high.y + low.y) / 2 };
      const axisX = tip.x + slope * (center.y - tip.y);
      const halfHeight = Math.min(.16, (low.y - high.y) * .60, lower.y - center.y);
      const halfWidth = Math.min(.22, direction * (center.x - axisX), direction * (rim.center.x - center.x), 2 * halfHeight);
      if (!inNose(center) || Math.abs(center.y - tip.y) > span * .5 || halfWidth <= 0 || halfHeight <= 0) return inactive;
      return region(center, halfWidth, halfHeight, rim.visibility);
    };
    return { core, slope, domes: [dome(45, 44, -1, left.rim), dome(275, 274, 1, right.rim)] };
  };
  // The banks bracket the native opening on this side. Limit support at the
  // outer wing, central tip axis and columellar base in projected coordinates.
  const opening = (outerId: number, innerId: number, direction: number, { rim, wing }: typeof left) => {
    const inactive = region(rim.center, 1, 1, 0);
    if (!rim.visibility || !valid(outerId) || !valid(innerId)) return inactive;
    const outer = local(outerId), inner = local(innerId);
    const center = { x: (outer.x + inner.x) / 2, y: (outer.y + inner.y) / 2 };
    const span = direction * (outer.x - inner.x);
    const ry = Math.min(rim.radius.y, bottom.y - center.y);
    // A thin projected band must not drive a wide horizontal displacement
    // across one row of texture when combined with vertical controls.
    const rx = Math.min(span, 3 * ry, 1.5 * rim.radius.x, direction * (wing.center.x - center.x), direction * (center.x - tip.x));
    if (!inNose(outer) || !inNose(inner) || rx * frame.width < 1 || ry * frame.height < 1 ||
        Math.abs(center.x - rim.center.x) >= rim.radius.x || Math.abs(outer.y - rim.center.y) >= rim.radius.y ||
        Math.abs(inner.y - rim.center.y) >= rim.radius.y) return inactive;
    return region(center, rx, ry, rim.visibility);
  };
  const upperRim = (a: number, b: number, direction: number, { wing, rim }: typeof left): RimRegion => {
    const inactive = { ...rim, visibility: 0, tangent: { x: 0, y: 0 } };
    if (!rim.visibility || !valid(a) || !valid(b)) return inactive;
    const start = local(a), end = local(b);
    const dx = (end.x - start.x) * aspect, dy = end.y - start.y;
    const span = Math.hypot(dx, dy);
    if (dx <= 0 || span * frame.height < 1 || !inNose(start) || !inNose(end)) return inactive;
    const t = { x: dx / span, y: dy / span };
    const along = (p: Point) => (p.x - rim.center.x) * aspect * t.x + (p.y - rim.center.y) * t.y;
    const gap = (start.y - rim.center.y) * t.x - (start.x - rim.center.x) * aspect * t.y;
    const outer = along(wing.center), inner = along(tip);
    // Fade confidence as the observed floor recedes beyond this side.
    // Extrapolate only over the longitudinal reach used for the rim support.
    const miss = Math.max(0, along(start) - Math.max(outer, inner), Math.min(outer, inner) - along(end));
    const reach = 2 * span, rx = Math.min(reach, direction * outer, -direction * inner);
    if (Math.min(gap, rx) * frame.height < 1 || gap > wingRY) return inactive;
    return { ...region(rim.center, rx / aspect, gap, rim.visibility * (1 - smooth(miss / reach))), tangent: t };
  };
  return { tip: region(tip, .32, .20),
    bridgeWalls: [bridgeWall(122, 196, 3, 174, 133, 128, -1), bridgeWall(351, 419, 248, 399, 362, 357, 1)], orbitLimits, tipShape: tipShape(), alar: [left.wing, right.wing], aspect,
    nostrils: [upperRim(75, 60, -1, left), upperRim(290, 305, 1, right)],
    openings: [opening(59, 238, -1, left), opening(289, 458, 1, right)],
    columella: region(bottom, .16, baseRY), lipY: lip.y };
}

function noseIsCropped(frame: NoseFrame, width: number, height: number): boolean {
  const rx = Math.hypot(.95 * frame.width * frame.axis.x, .82 * frame.height * frame.axis.y);
  const ry = Math.hypot(.95 * frame.width * frame.axis.y, .82 * frame.height * frame.axis.x);
  return frame.center.x - rx < width * .025 || frame.center.x + rx > width * .975 ||
    frame.center.y - ry < height * .025 || frame.center.y + ry > height * .975;
}

/** Current-frame, depth-aware local geometry. This is a directional image warp,
 * not a reconstructed 3D nose: hidden skin/background surfaces are not invented. */
function evaluateFilter(p: Point[], m: number[], width: number, height: number): Quality {
  const pixel = (i: number) => ({ x: p[i].x * width, y: p[i].y * height });
  const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  const top = pixel(168), bottom = pixel(2), tip = pixel(1), left = pixel(33), right = pixel(263);
  const yaw = Math.atan2(m[8], m[10]) * 180 / Math.PI;
  const pitch = Math.atan2(-m[9], Math.hypot(m[8], m[10])) * 180 / Math.PI;
  const blend = smooth((Math.abs(yaw) - 20) / 45);
  const noseHeight = distance(top, bottom), eyeSpan = distance(left, right);
  const eyeRoll = Math.atan2(right.y - left.y, right.x - left.x);
  const noseRoll = Math.atan2(top.x - bottom.x, bottom.y - top.y);
  const rollRadians = eyeRoll * (1 - blend) + noseRoll * blend;
  const roll = rollRadians * 180 / Math.PI;
  const fail = (reason: QualityReason): Quality => ({ ok: false, reason, frame: null, yaw, pitch, roll });
  const pass = (frame: NoseFrame): Quality => {
    // A projected hidden cheek may leave the image in profile. Check the
    // actual deformation ellipse instead; never warp a nose cut by the image.
    if (noseIsCropped(frame, width, height)) return fail('cropped');
    return { ok: true, reason: 'ready', yaw, pitch, roll, frame };
  };
  if (Math.abs(yaw) >= PROFILE_YAW_LIMIT || Math.abs(pitch) > 30 || Math.abs(roll) > 50) return fail('pose');
  if ([1, 2, 168, ...(blend === 0 ? [10, 152, 234, 454] : [])].some(i => p[i].x < .025 || p[i].x > .975 || p[i].y < .025 || p[i].y > .975)) return fail('cropped');
  const faceHeight = distance(pixel(10), pixel(152)), inferenceScale = Math.min(1, 960 / Math.max(width, height));
  if (faceHeight * inferenceScale < 150 || faceHeight / height < .23) return fail('small');
  const projectedWidth = distance(pixel(98), pixel(327));
  if (noseHeight < 12 || noseHeight > faceHeight * .5 || (blend === 0 && (eyeSpan < 8 || projectedWidth < 8 || projectedWidth > eyeSpan || noseHeight > eyeSpan * 1.5))) return fail('invalid');
  const center = { x: (top.x + bottom.x) / 2, y: (top.y + bottom.y) / 2 };
  if (blend === 0) {
    const axis = { x: (right.x - left.x) / eyeSpan, y: (right.y - left.y) / eyeSpan };
    return pass({ center, axis, width: projectedWidth, height: noseHeight, profile: frontalProfile(tip, center, axis, projectedWidth, noseHeight) });
  }
  if ([1, 2, 168, 98, 327].some(i => !Number.isFinite(p[i].z))) return fail('invalid');
  const depthWidth = Math.hypot((p[98].x - p[327].x) * width, (p[98].y - p[327].y) * height, (p[98].z! - p[327].z!) * width);
  if (depthWidth < 8 || depthWidth > faceHeight * .4) return fail('invalid');
  const axis = { x: Math.cos(rollRadians), y: Math.sin(rollRadians) };
  const tipOffset = (tip.x - center.x) * axis.x + (tip.y - center.y) * axis.y;
  // At full side weighting a tip on the opposite side of the base cannot
  // support the signed silhouette. A subpixel span supplies no image support.
  if (blend === 1 && Math.sign(yaw) * tipOffset * inferenceScale < 1) return fail('invalid');
  // Bound against independent face/nose dimensions before normalizing by the tip itself.
  if (Math.abs(tipOffset) > Math.min(noseHeight, faceHeight * .22)) return fail('invalid');
  const profileWidth = Math.max(depthWidth, noseHeight * .55, Math.abs(tipOffset) * 1.8);
  if (profileWidth > faceHeight * .4) return fail('invalid');
  const noseWidth = projectedWidth * (1 - blend) + profileWidth * blend;
  if (noseWidth < 8) return fail('invalid');
  center.x += axis.x * tipOffset * .2 * blend; center.y += axis.y * tipOffset * .2 * blend;
  // Hidden cheek estimates can cross the tip in profile. Use the same current
  // pose that gates the frame so neither projection nor visible-side selection flips.
  const localTip = { x: ((tip.x - center.x) * axis.x + (tip.y - center.y) * axis.y) / noseWidth,
    y: (-(tip.x - center.x) * axis.y + (tip.y - center.y) * axis.x) / noseHeight };
  if (Math.abs(localTip.x) > .8 || Math.abs(localTip.y) > .7) return fail('invalid');
  return pass({ center, axis, width: noseWidth, height: noseHeight,
    profile: { turn: Math.sign(yaw) * blend, tip: localTip } });
}

/** Frontal frames carry no side turn, only the observed tip in nose units, clamped like the profile tip. */
function frontalProfile(tip: Point, center: Point, axis: Point, width: number, height: number): NoseProfile {
  const x = ((tip.x - center.x) * axis.x + (tip.y - center.y) * axis.y) / width;
  const y = (-(tip.x - center.x) * axis.y + (tip.y - center.y) * axis.x) / height;
  return { turn: 0, tip: { x: Math.max(-.8, Math.min(.8, x)), y: Math.max(-.7, Math.min(.7, y)) } };
}

/** Conservative preview gates; this is not a calibrated medical pose/occlusion estimator. */
export function evaluateFace(faces: Point[][], matrices: number[][], width: number, height: number, purpose: 'consultation' | 'filter' = 'consultation'): Quality {
  const fail = (reason: QualityReason): Quality => ({ ok: false, reason, frame: null, yaw: 0, pitch: 0, roll: 0 });
  if (faces.length === 0) return fail('missing');
  if (faces.length !== 1) return fail('multiple');
  const p = faces[0], m = matrices[0];
  const indices = [1, 2, 168, 98, 327, 33, 263, 10, 152, 234, 454];
  if (p.length < 468 || !m || m.length !== 16 || !m.every(Number.isFinite) ||
    indices.some(i => !p[i] || !Number.isFinite(p[i].x) || !Number.isFinite(p[i].y)) ||
    width <= 0 || height <= 0 || !Number.isFinite(width + height)) return fail('invalid');
  if (purpose === 'filter') {
    const q = evaluateFilter(p, m, width, height);
    if (q.frame) q.frame.regions = noseRegions(p, q.frame, width, height);
    return q;
  }
  const pixel = (i: number) => ({ x: p[i].x * width, y: p[i].y * height });
  const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  const le = pixel(33), re = pixel(263);
  const eyeSpan = distance(le, re);
  const inferenceScale = Math.min(1, 960 / Math.max(width, height));
  if ([1, 2, 168, 10, 152, 234, 454].some(i => p[i].x < .025 || p[i].x > .975 || p[i].y < .025 || p[i].y > .975)) return fail('cropped');
  if (eyeSpan * inferenceScale < 65 || eyeSpan / width < .12) return fail('small');
  // MediaPipe facial transformation data uses the column-major OpenGL layout.
  const yaw = Math.atan2(m[8], m[10]) * 180 / Math.PI;
  const pitch = Math.atan2(-m[9], Math.hypot(m[8], m[10])) * 180 / Math.PI;
  const roll = Math.atan2(re.y - le.y, re.x - le.x) * 180 / Math.PI;
  const limits = [20, 20, 20];
  if (Math.abs(yaw) > limits[0] || Math.abs(pitch) > limits[1] || Math.abs(roll) > limits[2]) return { ...fail('pose'), yaw, pitch, roll };
  const top = pixel(168), bottom = pixel(2);
  const noseWidth = distance(pixel(98), pixel(327));
  const noseHeight = distance(top, bottom);
  if (noseWidth < 8 || noseHeight < 12 || noseWidth > eyeSpan || noseHeight > eyeSpan * 1.5) return fail('invalid');
  const center = { x: (top.x + bottom.x) / 2, y: (top.y + bottom.y) / 2 }, axis = { x: (re.x - le.x) / eyeSpan, y: (re.y - le.y) / eyeSpan };
  const frame: NoseFrame = { center, axis, width: noseWidth, height: noseHeight, profile: frontalProfile(pixel(1), center, axis, noseWidth, noseHeight) };
  if (noseIsCropped(frame, width, height)) return fail('cropped');
  frame.regions = noseRegions(p, frame, width, height);
  return {
    ok: true, reason: 'ready', yaw, pitch, roll,
    frame,
  };
}

/** The frontal capture result is authoritative for storage. Deep-profile
 * display uses face height because even an ample face has little interocular
 * width when side-on. Cropping and invalid observations remain terminal. */
export function consultationPreview(capture: Quality, filter: Quality): Quality {
  if (capture.reason === 'pose' || (capture.reason === 'small' && Math.abs(filter.yaw) > 45)) {
    if (!filter.ok) return filter;
    // In the model's pose convention a lifted chin has negative pitch.
    // Keep capture strict and use only regions measurable on this frame.
    const roll = Math.abs(filter.yaw) > 45 ? filter.roll : capture.roll;
    if (filter.pitch > -30 && filter.pitch <= 20 && Math.abs(roll) <= 20) return filter;
    return { ...filter, ok: false, frame: null, reason: 'pose' };
  }
  return capture;
}

/** Keep full profiles stable; fade the estimation margin before the pose gate. */
export function liveFilterStrength(quality: Quality | null, manualPreview = false): number {
  if (!quality?.ok || !quality.frame || ![quality.yaw, quality.pitch, quality.roll].every(Number.isFinite)) return 0;
  const pitchFull = manualPreview && quality.pitch < 0 ? 28 : 20;
  const t = Math.max((Math.abs(quality.yaw) - PROFILE_YAW_FULL) / (PROFILE_YAW_LIMIT - PROFILE_YAW_FULL),
    (Math.abs(quality.pitch) - pitchFull) / (30 - pitchFull), (Math.abs(quality.roll) - 30) / 20);
  return 1 - smooth(t);
}
