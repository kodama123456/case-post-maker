/**
 * 術前・術後ペアの描画。
 *  配置: 術前は目の高さと「目〜顎先」で大きさを決め、術後は顔の特徴点で術前に重ねる（大きさ・傾き・位置）
 *  → 色合わせ（暗い方を明るい方の肌の明るさ・色味に合わせる）
 *  → 背景を真っ黒に（任意。顔の明るさは変えない）
 *  → 目元ぼかし → BEFORE / AFTER の表記
 */
import { rgbToLab, type Analysis, type Ellipse, type SkinStats } from './detect';
import { kindOf, type Angle, type Shot } from './classify';

export type Layout = 'lr' | 'tb';

/**
 * 書き出しの既定サイズ。lr = 表紙（左右並び）、tb = 解説・価格ページ（上下並び）。
 * head = 「頭頂部〜顎先」が枠の高さに占める割合、top = 頭頂部の位置（枠の上からの比）。
 *   頭全体の高さは顔の向きでほとんど変わらないので、正面・斜め・横で顔の大きさがそろう。
 * face / eye = 「目の中心〜顎先」の割合と目の高さ。頭頂部が写らないあおりと、頭頂部が取れない写真に使う。
 */
export const LAYOUT: Record<
  Layout,
  {
    label: string; w: number; h: number; cols: number;
    head: number; top: number; face: number; eye: number; faceAori: number; eyeAori: number;
  }
> = {
  // Canva テンプレート 1枚目の写真欄（1080×1350 のうち、上の帯を除いた部分）に合わせた大きさ
  lr: { label: '左右（表紙用）', w: 1080, h: 1012, cols: 2, head: 0.6, top: 0.08, face: 0.3, eye: 0.36, faceAori: 0.26, eyeAori: 0.26 },
  // 2・3枚目の写真欄（上下に2段）
  tb: { label: '上下（解説・価格ページ用）', w: 1080, h: 1080, cols: 1, head: 0.8, top: 0.06, face: 0.4, eye: 0.4, faceAori: 0.34, eyeAori: 0.26 },
};

/** 向きごとの顔の大きさの補正（1 = そのまま）。あとで設定画面から変えられるようにする */
export type Kind = 'front' | 'oblique' | 'profile' | 'aori';
export const ANGLE_SCALE: Record<Kind, number> = { front: 1, oblique: 1, profile: 1, aori: 1 };

/** BEFORE / AFTER の表記の見た目 */
export interface LabelStyle {
  /** 大きさ（1 = 標準） */
  scale: number;
  color: string;
  /** auto = 左右並びは左下、上下並びは左上 */
  position: 'auto' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
  font: string;
  shadow: boolean;
  /** text = 文字だけ / pill = 角丸の地に文字（新宿の BEFORE・AFTER（術後6ヶ月）など） */
  shape?: 'text' | 'pill';
  /** pill の地の色 */
  pillColor?: string;
}
export const DEFAULT_LABEL: LabelStyle = {
  scale: 1,
  color: '#ffffff',
  position: 'auto',
  font: '"Times New Roman", "Hiragino Mincho ProN", serif',
  shadow: true,
};

/** 画像のまわりの枠線（太さは書き出し画像の px） */
export interface Border {
  width: number;
  color: string;
}

export interface Adjust {
  zoom: number;
  dx: number;
  dy: number;
  /** 傾き（度）。＋で時計回り */
  rot?: number;
}
export const NO_ADJUST: Adjust = { zoom: 1, dx: 0, dy: 0, rot: 0 };

export interface Side {
  shot: Shot;
  adj: Record<Layout, Adjust>;
  blurs: Ellipse[];
}

export interface Options {
  blurOn: boolean;
  blurStrength: number;
  blurSize: number;
  blackBg: boolean;
  colorMatch: number; // 0〜1
  labels: boolean;
  afterLabel: string; // 例: 'AFTER 6M'
  // ---- 以下は今後の機能用（省略時は今までと同じ見た目） ----
  /** 背景を透過する（人物の輪郭で切り抜く。PNG で書き出す） */
  transparent?: boolean;
  /** 書き出しサイズ（ペア全体の幅・高さ）。省略時は LAYOUT の既定 */
  size?: { w: number; h: number };
  /** 向きごとの顔の大きさの補正。省略時は ANGLE_SCALE */
  angleScale?: Partial<Record<Kind, number>>;
  /** BEFORE / AFTER の表記の見た目（一部だけ指定可） */
  labelStyle?: Partial<LabelStyle>;
  /** 1枚ごとのまわりの枠線 */
  border?: Border | null;
  /** 背景の黒さ（0 = 写真のまま、1 = 黒幕を真っ黒に）。blackBg のときだけ効く。省略時は 1 */
  blackLevel?: number;
  /** 術前の表記。省略時は BEFORE */
  beforeLabel?: string;
  /** 目隠しの種類: ellipse = 目ごとのぼかし（今まで） / mosaic = 両目を覆う四角いモザイク */
  maskStyle?: 'ellipse' | 'mosaic';
  /** 寄る部位（目元・口元・鼻・顎下）。省略時は顔全体 */
  part?: Part | null;
}

/** 寄る部位 */
export type Part = 'eyes' | 'mouth' | 'nose' | 'chin';
export const PART_LABEL: Record<Part, string> = { eyes: '目元', mouth: '口元', nose: '鼻', chin: '顎下・フェイスライン' };
/** 部位ごとに範囲を決める顔ランドマーク（478点の番号） */
const PART_LM: Record<Part, number[]> = {
  eyes: [33, 133, 362, 263, 70, 105, 300, 334, 159, 145, 386, 374],
  mouth: [61, 291, 0, 17, 2, 164, 206, 426, 152],
  nose: [168, 6, 1, 2, 98, 327, 48, 278, 129, 358],
  chin: [152, 148, 377, 172, 397, 58, 288, 136, 365, 14],
};

/** 透過のときは PNG、それ以外は JPEG */
export const fileTypeOf = (opt: Options) => (opt.transparent ? 'image/png' : 'image/jpeg');

export function newSide(shot: Shot): Side {
  return { shot, adj: { lr: { ...NO_ADJUST }, tb: { ...NO_ADJUST } }, blurs: shot.a.eyes.map((e) => ({ ...e })) };
}

/** ペア全体のサイズ（指定があればそれ） */
export function pairSize(layout: Layout, size?: { w: number; h: number }) {
  const L = LAYOUT[layout];
  return { w: Math.round(size?.w ?? L.w), h: Math.round(size?.h ?? L.h) };
}
/** 1枚分の枠のサイズ */
function cellSize(layout: Layout, size?: { w: number; h: number }) {
  const L = LAYOUT[layout];
  const { w, h } = pairSize(layout, size);
  return L.cols === 2 ? { CW: Math.round(w / 2), CH: h } : { CW: w, CH: Math.round(h / 2) };
}

// ---------- 座標変換（アフィン行列） ----------
/** x' = m[0]x + m[2]y + m[4],  y' = m[1]x + m[3]y + m[5]（canvas の setTransform と同じ並び） */
export type Mat = [number, number, number, number, number, number];
export const I: Mat = [1, 0, 0, 1, 0, 0];
/** A∘B（B をかけてから A） */
export function mul(A: Mat, B: Mat): Mat {
  return [
    A[0] * B[0] + A[2] * B[1],
    A[1] * B[0] + A[3] * B[1],
    A[0] * B[2] + A[2] * B[3],
    A[1] * B[2] + A[3] * B[3],
    A[0] * B[4] + A[2] * B[5] + A[4],
    A[1] * B[4] + A[3] * B[5] + A[5],
  ];
}
export const apply = (m: Mat, x: number, y: number) => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });
export const scaleOf = (m: Mat) => Math.hypot(m[0], m[1]);
/** 画面上の移動量 → 元写真上の移動量 */
export function invDelta(m: Mat, dx: number, dy: number) {
  const det = m[0] * m[3] - m[1] * m[2];
  return { x: (m[3] * dx - m[2] * dy) / det, y: (-m[1] * dx + m[0] * dy) / det };
}
const T = (x: number, y: number): Mat => [1, 0, 0, 1, x, y];
const S = (k: number): Mat => [k, 0, 0, k, 0, 0];
const Rot = (r: number): Mat => [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0];

type P = { x: number; y: number };

/** 対応点の組から、大きさ・回転・移動をそろえる変換（相似変換・最小二乗） */
function similarity(src: P[], dst: P[]): Mat | null {
  const n = src.length;
  if (n < 2) return null;
  let sx = 0, sy = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) (sx += src[i].x, sy += src[i].y, dx += dst[i].x, dy += dst[i].y);
  sx /= n; sy /= n; dx /= n; dy /= n;
  let a = 0, b = 0, ss = 0;
  for (let i = 0; i < n; i++) {
    const px = src[i].x - sx, py = src[i].y - sy, qx = dst[i].x - dx, qy = dst[i].y - dy;
    a += px * qx + py * qy;
    b += px * qy - py * qx;
    ss += px * px + py * py;
  }
  if (ss < 1e-6) return null;
  const c = a / ss, d = b / ss; // c = k cosθ, d = k sinθ
  return [c, d, -d, c, dx - (c * sx - d * sy), dy - (d * sx + c * sy)];
}

/** 位置合わせに使う顔ランドマーク（目尻・目頭・鼻・口・顎など、髪型の影響を受けない点） */
const ALIGN_IDX = [33, 133, 362, 263, 168, 6, 197, 1, 2, 98, 327, 61, 291, 13, 14, 152, 199];
const lmPt = (a: Analysis, i: number): P => ({ x: a.lm![i * 2], y: a.lm![i * 2 + 1] });

/** 術後（src）を術前（dst）に重ねる変換。特徴点が足りなければ null */
export function alignMatrix(src: Analysis, dst: Analysis): Mat | null {
  if (src.lm && dst.lm) return similarity(ALIGN_IDX.map((i) => lmPt(src, i)), ALIGN_IDX.map((i) => lmPt(dst, i)));
  // 片方でも顔ランドマークが取れない: 顔検出の6点は横顔では不正確で大きさがずれるため、重ね合わせはしない
  // （それぞれ頭の高さ（頭頂部〜顎先）で大きさをそろえる）
  return null;
}

/** 目の中心・顎先・顔の左右の範囲（元写真の座標） */
function faceFrame(a: Analysis) {
  if (a.lm) {
    const pts = [33, 133, 362, 263].map((i) => lmPt(a, i));
    const eye = { x: pts.reduce((v, p) => v + p.x, 0) / 4, y: pts.reduce((v, p) => v + p.y, 0) / 4 };
    let x0 = Infinity, x1 = -Infinity;
    for (let i = 0; i < a.lm.length; i += 2) (x0 = Math.min(x0, a.lm[i]), x1 = Math.max(x1, a.lm[i]));
    const l = lmPt(a, 33), r = lmPt(a, 263);
    return { eye, chin: lmPt(a, 152), x0, x1, roll: Math.atan2(r.y - l.y, r.x - l.x) };
  }
  if (a.kp.length >= 4) {
    const eye = { x: (a.kp[0].x + a.kp[1].x) / 2, y: (a.kp[0].y + a.kp[1].y) / 2 };
    return { eye, chin: { x: a.cx, y: a.chin }, x0: a.box.x, x1: a.box.x + a.box.w, roll: 0 };
  }
  return null;
}

/**
 * 頭頂部の高さ。顔に寄って撮った写真で頭の上が写真の外に切れているときは、写真の上端を頭頂部とすると
 * 頭を小さく見積もって大きく写ってしまうので、顔の大きさから見積もる。
 * 頭頂部〜顎先は、目の中心〜顎先のおよそ 2.1 倍、顔の枠の幅のおよそ 1.5 倍（横顔は 1.6 倍）で、向きによらずほぼ一定。
 */
function headTop(a: Analysis, kind: Kind): number {
  if (a.top > a.h * 0.01) return a.top;
  let est = 0;
  if (a.lm) {
    const e = { x: (lmPt(a, 33).x + lmPt(a, 263).x) / 2, y: (lmPt(a, 33).y + lmPt(a, 263).y) / 2 };
    const c = lmPt(a, 152);
    est = Math.hypot(c.x - e.x, c.y - e.y) * 2.1;
  } else if (a.faceFound) est = a.box.w * (kind === 'profile' ? 1.6 : 1.52);
  return est > 0 ? Math.min(a.top, a.chin - est) : a.top;
}

/**
 * 1枚目（術前）の基本の配置。
 *  正面・斜め・横: 頭全体（頭頂部〜顎先）の高さで大きさを決め、頭頂部の位置をそろえる（向きで大きさが変わりにくい）。
 *  あおり・頭頂部が取れない写真: 目の高さと「目〜顎先」の長さで決める。
 * 正面・あおりは目の傾きを水平に直す。angleScale で向きごとの大きさを補正できる。
 */
function baseMatrix(
  a: Analysis,
  angle: Angle,
  layout: Layout,
  CW: number,
  CH: number,
  angleScale?: Partial<Record<Kind, number>>,
): Mat {
  const L = LAYOUT[layout];
  const kind = kindOf(angle) as Kind;
  const f = faceFrame(a);
  if (!f) {
    const k = Math.max(CW / a.w, CH / a.h);
    return [k, 0, 0, k, (CW - a.w * k) / 2, (CH - a.h * k) / 2];
  }
  const adjK = angleScale?.[kind] ?? ANGLE_SCALE[kind];
  const level = kind === 'front' || kind === 'aori' ? -Math.max(-0.17, Math.min(0.17, f.roll)) : 0;
  const cx = (f.x0 + f.x1) / 2;
  const fitW = (k: number) => Math.min(k, (0.9 * CW) / Math.max(1, f.x1 - f.x0));
  const top = headTop(a, kind);
  const headH = a.chin - top;
  if (kind !== 'aori' && a.faceFound && headH > 10) {
    // 頭頂部（の真上の顔の中心）を軸に回転 → 拡大 → 頭頂部を所定の位置へ
    const k = fitW(((L.head * CH) / headH) * adjK);
    const toTop = mul(Rot(level), T(-cx, -top));
    return mul(T(CW / 2, L.top * CH), mul(S(k), toTop));
  }
  const faceH = Math.hypot(f.chin.x - f.eye.x, f.chin.y - f.eye.y);
  const k = fitW((((kind === 'aori' ? L.faceAori : L.face) * CH) / Math.max(1, faceH)) * adjK);
  const eyeY = kind === 'aori' ? L.eyeAori : L.eye;
  const toEye = mul(Rot(level), T(-f.eye.x, -f.eye.y));
  const c = apply(toEye, cx, f.eye.y);
  return mul(T(CW / 2, eyeY * CH), mul(S(k), mul(T(-c.x, 0), toEye)));
}

/**
 * 部位に寄る配置: 部位の点を囲む範囲（少し余白を足す）が枠に収まるように拡大し、中央に置く。
 * ランドマークが取れない写真（横顔など）は、顔検出の点と顔の枠から範囲を見積もる。取れなければ null。
 */
function partMatrix(a: Analysis, part: Part, CW: number, CH: number): Mat | null {
  let pts: P[] = [];
  if (a.lm) pts = PART_LM[part].map((i) => lmPt(a, i));
  else if (a.kp.length >= 4) {
    const [re, le, nose, mouth] = a.kp;
    const eyeY = (re.y + le.y) / 2, w = a.box.w;
    const byPart: Record<Part, P[]> = {
      eyes: [re, le, { x: re.x, y: eyeY - w * 0.18 }, { x: le.x, y: eyeY + w * 0.12 }],
      mouth: [mouth, nose, { x: mouth.x - w * 0.28, y: mouth.y + w * 0.22 }, { x: mouth.x + w * 0.28, y: mouth.y }],
      nose: [nose, { x: nose.x, y: eyeY }, { x: nose.x - w * 0.2, y: nose.y + w * 0.08 }, { x: nose.x + w * 0.2, y: nose.y }],
      chin: [mouth, { x: a.cx, y: a.chin }, { x: a.box.x, y: a.chin }, { x: a.box.x + a.box.w, y: mouth.y }],
    };
    pts = byPart[part];
  }
  if (pts.length < 2) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const q of pts) (x0 = Math.min(x0, q.x), y0 = Math.min(y0, q.y), x1 = Math.max(x1, q.x), y1 = Math.max(y1, q.y));
  // 部位のまわりの余白（範囲の幅・高さに対する割合）
  const PAD: Record<Part, [number, number]> = { eyes: [0.08, 0.7], mouth: [0.25, 0.3], nose: [0.3, 0.15], chin: [0.1, 0.25] };
  const [px, py] = PAD[part];
  const bw = Math.max(10, (x1 - x0) * (1 + px * 2)), bh = Math.max(10, (y1 - y0) * (1 + py * 2));
  const k = Math.min(CW / bw, CH / bh);
  const f = faceFrame(a);
  const kind = f && a.lm ? Math.abs(a.yaw) < 25 : false;
  const level = kind && f ? -Math.max(-0.17, Math.min(0.17, f.roll)) : 0;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  return mul(T(CW / 2, CH / 2), mul(S(k), mul(Rot(level), T(-cx, -cy))));
}

/** 手動調整（枠の中央を基準に回転・拡大し、移動） */
function adjMatrix(adj: Adjust, CW: number, CH: number): Mat {
  const r = ((adj.rot ?? 0) * Math.PI) / 180;
  return mul(T(CW / 2 + adj.dx * CW, CH / 2 + adj.dy * CH), mul(Rot(r), mul(S(adj.zoom), T(-CW / 2, -CH / 2))));
}

/**
 * 元写真 → 枠 の変換。
 *  術前: 手動調整 ∘ 基本の配置
 *  術後: 術後の手動調整 ∘ 術前の手動調整 ∘ 術前の基本の配置 ∘ 術後→術前の重ね合わせ
 *  （術前を動かすと術後も一緒に動き、重ね合わせが崩れない）
 */
export function sideMatrix(
  p: PairState,
  which: 'before' | 'after',
  layout: Layout,
  CW: number,
  CH: number,
  angleScale?: Partial<Record<Kind, number>>,
): Mat {
  // 自動の位置合わせ（術後を術前の顔に重ねる）までは共通。手での調整は写真ごとに独立（ほかの写真は動かない）
  const b = p.before, a = p.after;
  const base = p.part ? partMatrix(b.shot.a, p.part, CW, CH) ?? baseMatrix(b.shot.a, p.angle, layout, CW, CH, angleScale) : baseMatrix(b.shot.a, p.angle, layout, CW, CH, angleScale);
  if (which === 'before') return mul(adjMatrix(b.adj[layout], CW, CH), base);
  const al = alignMatrix(a.shot.a, b.shot.a);
  const own = al ? mul(base, al) : p.part ? partMatrix(a.shot.a, p.part, CW, CH) ?? baseMatrix(a.shot.a, p.angle, layout, CW, CH, angleScale) : baseMatrix(a.shot.a, p.angle, layout, CW, CH, angleScale);
  return mul(adjMatrix(a.adj[layout], CW, CH), own);
}

/**
 * 色合わせ: 暗い方（肌の明るさ L が低い方）の肌の色を、明るい方の肌の色（Lab の平均と散らばり）に合わせる。
 * strength 0 = 何もしない、1 = 肌の平均色・コントラストをそろえる。
 */
export interface ColorXfer {
  from: SkinStats;
  to: SkinStats;
  strength: number;
}
export function colorPlan(before: Analysis, after: Analysis, strength: number): { before: ColorXfer | null; after: ColorXfer | null; darker: 'before' | 'after' | null; dL: number } {
  const none = { before: null, after: null, darker: null, dL: 0 };
  if (strength <= 0 || !before.skin.n || !after.skin.n) return none;
  const darkIsBefore = before.skin.L < after.skin.L;
  const src = darkIsBefore ? before.skin : after.skin;
  const dst = darkIsBefore ? after.skin : before.skin;
  const x: ColorXfer = { from: src, to: dst, strength };
  return darkIsBefore
    ? { before: x, after: null, darker: 'before', dL: dst.L - src.L }
    : { before: null, after: x, darker: 'after', dL: dst.L - src.L };
}

/** Lab → sRGB(0〜255) */
const finv = (t: number) => (t > 0.206893 ? t * t * t : (t - 16 / 116) / 7.787);
const gam = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055) * 255;
function labToRgb(L: number, A: number, B: number): [number, number, number] {
  const fy = (L + 16) / 116;
  const x = 0.95047 * finv(fy + A / 500);
  const y = finv(fy);
  const z = 1.08883 * finv(fy - B / 200);
  return [
    gam(3.2406 * x - 1.5372 * y - 0.4986 * z),
    gam(-0.9689 * x + 1.8758 * y + 0.0415 * z),
    gam(0.0557 * x - 0.204 * y + 1.057 * z),
  ];
}

/** 1画素の色合わせ（暗い所＝背景・髪はほぼ変えない） */
function makeXfer(x: ColorXfer) {
  const k = x.strength;
  const clampR = (v: number) => Math.min(1.4, Math.max(0.7, v));
  const sL = clampR(x.to.sL / x.from.sL), sa = clampR(x.to.sa / x.from.sa), sb = clampR(x.to.sb / x.from.sb);
  const cache = new Map<number, number>();
  return (r: number, g: number, b: number, out: number[]) => {
    // 量子化してキャッシュ（同じ色の計算を省く）
    const key = ((r >> 1) << 14) | ((g >> 1) << 7) | (b >> 1);
    let v = cache.get(key);
    if (v === undefined) {
      const [L, A, B] = rgbToLab(r, g, b);
      // 明るさで効き具合を変える: L 15 以下は 0、L 45 以上は 1
      const w = k * Math.min(1, Math.max(0, (L - 15) / 30));
      const L2 = L + w * ((L - x.from.L) * sL + x.to.L - L);
      const A2 = A + w * ((A - x.from.a) * sa + x.to.a - A);
      const B2 = B + w * ((B - x.from.b) * sb + x.to.b - B);
      const [R, G, Bb] = labToRgb(Math.min(100, Math.max(0, L2)), A2, B2);
      const c = (q: number) => Math.min(255, Math.max(0, Math.round(q)));
      v = (c(R) << 16) | (c(G) << 8) | c(Bb);
      cache.set(key, v);
    }
    out[0] = v >> 16;
    out[1] = (v >> 8) & 255;
    out[2] = v & 255;
  };
}

const KNEE = 64;
const curveCache = new Map<number, Float32Array>();
function gainLut(black: number): Float32Array {
  let lut = curveCache.get(black);
  if (lut) return lut;
  lut = new Float32Array(256);
  for (let v = 0; v < 256; v++) {
    if (v >= KNEE) lut[v] = 1;
    else {
      const t = Math.min(1, Math.max(0, (v - black) / (KNEE - black)));
      const out = KNEE * Math.pow(t, 1.6);
      lut[v] = v > 0 ? out / v : 0;
    }
  }
  curveCache.set(black, lut);
  return lut;
}

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

const maskCache = new WeakMap<Analysis, HTMLCanvasElement>();
const confCache = new WeakMap<Analysis, HTMLCanvasElement>();
function confCanvas(a: Analysis) {
  let c = confCache.get(a);
  if (c) return c;
  c = canvas(a.maskW, a.maskH);
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(a.maskW, a.maskH);
  for (let i = 0; i < a.conf.length; i++) img.data[i * 4 + 3] = a.conf[i];
  ctx.putImageData(img, 0, 0);
  confCache.set(a, c);
  return c;
}

function maskCanvas(a: Analysis) {
  let c = maskCache.get(a);
  if (c) return c;
  c = canvas(a.maskW, a.maskH);
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(a.maskW, a.maskH);
  for (let i = 0; i < a.mask.length; i++) img.data[i * 4 + 3] = a.mask[i];
  ctx.putImageData(img, 0, 0);
  maskCache.set(a, c);
  return c;
}

/** 1枚分を CW×CH に描く */
export function renderSide(
  side: Side,
  M: Mat,
  CW: number,
  CH: number,
  xfer: ColorXfer | null,
  opt: Options,
  label: string,
  layout: Layout,
): HTMLCanvasElement {
  const a = side.shot.a;
  const s = scaleOf(M);
  const cell = canvas(CW, CH);
  const c = cell.getContext('2d', { willReadFrequently: true })!;
  if (!opt.transparent) {
    c.fillStyle = '#000';
    c.fillRect(0, 0, CW, CH);
  }
  c.imageSmoothingEnabled = true;
  c.imageSmoothingQuality = 'high';
  // 高解像度画像があればそれを使う（解析座標は縮小画像基準なので倍率を補正）
  const src = side.shot.full ?? side.shot.photo;
  const f = a.w / src.width;
  c.setTransform(M[0] * f, M[1] * f, M[2] * f, M[3] * f, M[4], M[5]);
  c.drawImage(src, 0, 0);
  c.setTransform(1, 0, 0, 1, 0, 0);

  const lvl = Math.min(1, Math.max(0, opt.blackLevel ?? 1));
  const cut = (opt.blackBg && lvl > 0) || !!opt.transparent;
  const needPixels = cut || !!xfer;
  if (needPixels) {
    const img = c.getImageData(0, 0, CW, CH);
    const d = img.data;
    const fx = xfer ? makeXfer(xfer) : null;
    const tmp = [0, 0, 0];
    let md: Uint8ClampedArray | null = null;
    let cd: Uint8ClampedArray | null = null;
    if (cut) {
      const mk = canvas(CW, CH);
      const m = mk.getContext('2d', { willReadFrequently: true })!;
      const ms = a.w / a.maskW;
      m.imageSmoothingEnabled = true;
      m.setTransform(M[0] * ms, M[1] * ms, M[2] * ms, M[3] * ms, M[4], M[5]);
      m.drawImage(maskCanvas(a), 0, 0);
      md = m.getImageData(0, 0, CW, CH).data;
      if (opt.transparent) {
        const tr = m.getTransform();
        m.resetTransform();
        m.clearRect(0, 0, CW, CH);
        m.setTransform(tr);
        m.drawImage(confCanvas(a), 0, 0);
        cd = m.getImageData(0, 0, CW, CH).data;
      }
    }
    const lut = gainLut(a.blackPoint);
    for (let i = 0; i < d.length; i += 4) {
      let r = d[i], g = d[i + 1], b = d[i + 2];
      if (fx) {
        fx(r, g, b, tmp);
        [r, g, b] = tmp;
      }
      if (md && opt.transparent) {
        // 背景透過（黒幕が前提）: 解析モデルの「人物らしさ」をそのまま不透明度の基準にし（黒い髪も残る）、
        // 輪郭のまわり（広げたマスクの内側）では黒幕より明るい画素も残す（細い髪・肌の縁がくっきり）。
        // 黒幕と混ざった縁の色は、黒の分を除いて戻す。
        const m = md[i + 3];
        if (m === 0) d[i + 3] = 0;
        else {
          // モデルの境目はぼやけている（内部 256px）ので、中間の帯を狭めてくっきりさせる
          const t = Math.min(1, Math.max(0, (cd![i + 3] / 255 - 0.4) / 0.2));
          const base = t * t * (3 - 2 * t);
          const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          const lum = Math.min(1, Math.max(0, (l - a.blackPoint) / 22)) * (m / 255);
          // 境目の帯（base が 0〜1 の間）の暗い画素は黒幕の可能性が高いので薄くする（黒い縁取りを防ぐ）
          const al = Math.max(base >= 1 ? 1 : base * Math.min(1, 0.35 + lum), lum);
          if (al > 0 && al < 1) {
            const k = 1 / Math.max(al, 0.3);
            r = Math.min(255, r * k);
            g = Math.min(255, g * k);
            b = Math.min(255, b * k);
          }
          d[i + 3] = Math.round(Math.min(d[i + 3], al * 255));
        }
      } else if (md) {
        const l = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2] + 0.5) | 0;
        // 黒さ 0 = そのまま、1 = 黒幕・暗い所を真っ黒に（髪も黒に沈む）。間はなめらかに混ぜる
        const k = 1 - lvl * (1 - lut[l] * (md[i + 3] / 255));
        if (k !== 1) {
          r *= k;
          g *= k;
          b *= k;
        }
      }
      d[i] = r;
      d[i + 1] = g;
      d[i + 2] = b;
    }
    c.putImageData(img, 0, 0);
  }

  if (opt.blurOn && side.blurs.length) {
    const ells = side.blurs.map((e) => {
      const c = apply(M, e.cx, e.cy);
      return { cx: c.x, cy: c.y, rx: e.rx * s * opt.blurSize, ry: e.ry * s * opt.blurSize };
    });
    if (opt.maskStyle === 'mosaic') applyMosaic(cell, ells);
    else applyBlur(cell, ells, opt.blurStrength);
  }

  if (opt.labels && label) {
    const st = { ...DEFAULT_LABEL, ...opt.labelStyle };
    const fs = Math.max(8, Math.round(Math.min(CW, CH) * (layout === 'lr' ? 0.07 : 0.075) * st.scale));
    c.font = `${fs}px ${st.font}`;
    c.fillStyle = st.color;
    c.shadowColor = 'rgba(0,0,0,.6)';
    c.shadowBlur = st.shadow ? fs * 0.3 : 0;
    c.textBaseline = 'alphabetic';
    const pad = Math.round(fs * 0.6);
    const pos = st.position === 'auto' ? (layout === 'lr' ? 'bottom-left' : 'top-left') : st.position;
    const right = pos.endsWith('right');
    c.textAlign = right ? 'right' : 'left';
    const x = right ? CW - pad : pad;
    const y = pos.startsWith('top') ? pad + fs : CH - pad;
    if (st.shape === 'pill') {
      // 角丸の地に文字（地の色は pillColor、文字は color）
      const f2 = Math.round(fs * 0.72);
      c.font = `${f2}px ${st.font}`;
      const tw = c.measureText(label).width;
      const ph = Math.round(f2 * 1.7), pw = Math.round(tw + f2 * 1.6);
      const px = right ? CW - pad - pw : pad;
      const py = pos.startsWith('top') ? pad : CH - pad - ph;
      c.shadowBlur = 0;
      c.fillStyle = st.pillColor ?? 'rgba(20,24,28,.72)';
      roundRect(c, px, py, pw, ph, ph / 2);
      c.fill();
      c.fillStyle = st.color;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(label, px + pw / 2, py + ph / 2 + f2 * 0.04);
      c.textBaseline = 'alphabetic';
    } else c.fillText(label, x, y);
    c.shadowBlur = 0;
    c.textAlign = 'left';
  }
  if (opt.border && opt.border.width > 0) {
    const w = opt.border.width;
    c.strokeStyle = opt.border.color;
    c.lineWidth = w;
    c.strokeRect(w / 2, w / 2, CW - w, CH - w);
  }
  return cell;
}

export function roundRect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  c.beginPath();
  c.moveTo(x + rr, y);
  c.arcTo(x + w, y, x + w, y + h, rr);
  c.arcTo(x + w, y + h, x, y + h, rr);
  c.arcTo(x, y + h, x, y, rr);
  c.arcTo(x, y, x + w, y, rr);
  c.closePath();
}

/** 目隠しのモザイク: 両目をまとめて覆う四角（目の楕円を包む範囲）を、粗い升目にする */
function applyMosaic(cell: HTMLCanvasElement, ells: Ellipse[]) {
  if (!ells.length) return;
  const ctx = cell.getContext('2d', { willReadFrequently: true })!;
  const W = cell.width, H = cell.height;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const e of ells) (x0 = Math.min(x0, e.cx - e.rx), y0 = Math.min(y0, e.cy - e.ry), x1 = Math.max(x1, e.cx + e.rx), y1 = Math.max(y1, e.cy + e.ry));
  x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
  x1 = Math.min(W, Math.ceil(x1)); y1 = Math.min(H, Math.ceil(y1));
  const w = x1 - x0, h = y1 - y0;
  if (w < 2 || h < 2) return;
  // 升目の大きさは覆う高さの 1/4 くらい（目の形が分からない粗さ）
  const blk = Math.max(3, Math.round(h / 4));
  const small = document.createElement('canvas');
  small.width = Math.max(1, Math.round(w / blk));
  small.height = Math.max(1, Math.round(h / blk));
  const sg = small.getContext('2d')!;
  sg.imageSmoothingEnabled = true;
  sg.drawImage(cell, x0, y0, w, h, 0, 0, small.width, small.height);
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(small, 0, 0, small.width, small.height, x0, y0, w, h);
  ctx.restore();
}

/** 塗る色のうち、目の中の色の割合（残りはまわりの肌の色）。小さいほど明るいが、0.4 くらいからまつ毛が透ける */
const MIX = 0.55;

/**
 * 目元ぼかし（過去の投稿と同じ見た目）: 目の中の平均色と、まわりの肌の色を混ぜた色で塗り、ふちをなめらかにする。
 * 目の中の平均（黒目・まつ毛を含む）だけで塗ると暗く沈むので、肌の色を半分ほど混ぜて明るくする。
 * strength 1〜10 は、ふちのなめらかさ（大きいほど広くぼかす）。
 */
function applyBlur(cell: HTMLCanvasElement, ells: Ellipse[], strength: number) {
  const ctx = cell.getContext('2d', { willReadFrequently: true })!;
  const W = cell.width, H = cell.height;
  const src = ctx.getImageData(0, 0, W, H).data;
  const soft = Math.min(0.6, 0.15 + strength * 0.04);
  const mix = (a: number[], b: number[], t: number) => a.map((v, i) => Math.round(v * (1 - t) + b[i] * t)).join(',');
  for (const e of ells) {
    // 楕円の中（中心寄り 80%）の平均と、楕円のすぐ外の輪の明るいほう 6 割（眉・まつ毛・髪を除いた肌）の平均
    const inner: number[] = [0, 0, 0];
    let n = 0;
    const ring: [number, number, number, number][] = [];
    const x0 = Math.max(0, Math.floor(e.cx - e.rx * 1.6)), x1 = Math.min(W, Math.ceil(e.cx + e.rx * 1.6));
    const y0 = Math.max(0, Math.floor(e.cy - e.ry * 1.6)), y1 = Math.min(H, Math.ceil(e.cy + e.ry * 1.6));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const dx = (x - e.cx) / e.rx, dy = (y - e.cy) / e.ry;
        const d = dx * dx + dy * dy;
        const i = (y * W + x) * 4;
        if (d <= 0.64) {
          inner[0] += src[i]; inner[1] += src[i + 1]; inner[2] += src[i + 2]; n++;
        } else if (d >= 1.2 && d <= 2.4) {
          ring.push([src[i], src[i + 1], src[i + 2], src[i] * 0.3 + src[i + 1] * 0.59 + src[i + 2] * 0.11]);
        }
      }
    }
    if (!n) continue;
    const eye = inner.map((v) => v / n);
    ring.sort((a, b) => b[3] - a[3]);
    const top = ring.slice(0, Math.max(1, Math.round(ring.length * 0.6)));
    const skin = ring.length ? [0, 1, 2].map((k) => top.reduce((t, p) => t + p[k], 0) / top.length) : eye;
    ctx.save();
    ctx.translate(e.cx, e.cy);
    ctx.scale(1, e.ry / Math.max(1, e.rx));
    const gr = ctx.createRadialGradient(0, 0, 0, 0, 0, e.rx);
    gr.addColorStop(0, `rgba(${mix(skin, eye, MIX)},1)`);
    gr.addColorStop(1 - soft, `rgba(${mix(skin, eye, MIX)},1)`);
    gr.addColorStop(1, `rgba(${mix(skin, eye, MIX)},0)`);
    ctx.fillStyle = gr;
    ctx.beginPath();
    ctx.arc(0, 0, e.rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

export interface PairState {
  angle: Angle;
  before: Side;
  after: Side;
  /** 寄る部位。なければ顔全体 */
  part?: Part | null;
}

/** ペアを1枚に（scale でプレビュー用に縮小） */
export function renderPair(p: PairState, layout: Layout, opt: Options, scale = 1): HTMLCanvasElement {
  const L = LAYOUT[layout];
  const P = pairSize(layout, opt.size);
  const { CW: cw, CH: ch } = cellSize(layout, opt.size);
  const CW = Math.round(cw * scale);
  const CH = Math.round(ch * scale);
  const g = colorPlan(p.before.shot.a, p.after.shot.a, opt.colorMatch);
  const sc = (m: Mat): Mat => mul(S(scale), m);
  const o = scale === 1 || !opt.border ? opt : { ...opt, border: { ...opt.border, width: opt.border.width * scale } };
  const before = renderSide(p.before, sc(sideMatrix(p, 'before', layout, cw, ch, opt.angleScale)), CW, CH, g.before, o, opt.beforeLabel ?? 'BEFORE', layout);
  const after = renderSide(p.after, sc(sideMatrix(p, 'after', layout, cw, ch, opt.angleScale)), CW, CH, g.after, o, opt.afterLabel, layout);
  const out = canvas(Math.round(P.w * scale), Math.round(P.h * scale));
  const ctx = out.getContext('2d')!;
  ctx.drawImage(before, 0, 0);
  if (L.cols === 2) ctx.drawImage(after, CW, 0);
  else ctx.drawImage(after, 0, CH);
  return out;
}

/** 1枚ずつ（Canva で個別に差し込む用） */
export function renderSingles(p: PairState, layout: Layout, opt: Options) {
  const { CW, CH } = cellSize(layout, opt.size);
  const g = colorPlan(p.before.shot.a, p.after.shot.a, opt.colorMatch);
  return {
    before: renderSide(p.before, sideMatrix(p, 'before', layout, CW, CH, opt.angleScale), CW, CH, g.before, opt, opt.beforeLabel ?? 'BEFORE', layout),
    after: renderSide(p.after, sideMatrix(p, 'after', layout, CW, CH, opt.angleScale), CW, CH, g.after, opt, opt.afterLabel, layout),
  };
}

/**
 * 写真1枚だけを、好きなサイズで書き出す（術前だけ、術後だけ、ペアにしない写真など）。
 * 縦長の枠は表紙（lr）、横長・正方形の枠は上下並び（tb）の配置ルールを使う。label が空なら表記なし。
 */
export function renderShot(side: Side, angle: Angle, w: number, h: number, opt: Options, label = ''): HTMLCanvasElement {
  const layout: Layout = w / h < 0.9 ? 'lr' : 'tb';
  const M = mul(adjMatrix(side.adj[layout], w, h), baseMatrix(side.shot.a, angle, layout, w, h, opt.angleScale));
  return renderSide(side, M, Math.round(w), Math.round(h), null, opt, label, layout);
}

export { cellSize };
