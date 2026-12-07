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

/** 書き出しサイズ。lr = 表紙（左右並び）、tb = 解説・価格ページ（上下並び） */
/**
 * face = 「目の中心〜顎先」の長さが枠の高さに占める割合、eye = 目の中心の高さ（枠の上からの比）。
 * あおりは目と顎の間が長く写るので別の値。
 */
export const LAYOUT: Record<
  Layout,
  { label: string; w: number; h: number; cols: number; face: number; eye: number; faceAori: number; eyeAori: number }
> = {
  // Canva テンプレート 1枚目の写真欄（1080×1350 のうち、上の帯を除いた部分）に合わせた大きさ
  lr: { label: '左右（表紙用）', w: 1080, h: 1012, cols: 2, face: 0.3, eye: 0.36, faceAori: 0.26, eyeAori: 0.26 },
  // 2・3枚目の写真欄（上下に2段）
  tb: { label: '上下（解説・価格ページ用）', w: 1080, h: 1080, cols: 1, face: 0.4, eye: 0.4, faceAori: 0.34, eyeAori: 0.26 },
};

export interface Adjust {
  zoom: number;
  dx: number;
  dy: number;
  /** 傾き（度）。枠の中央を中心に回す */
  rot: number;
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
}

export function newSide(shot: Shot): Side {
  return { shot, adj: { lr: { ...NO_ADJUST }, tb: { ...NO_ADJUST } }, blurs: shot.a.eyes.map((e) => ({ ...e })) };
}

function cellSize(layout: Layout) {
  const L = LAYOUT[layout];
  return L.cols === 2 ? { CW: L.w / 2, CH: L.h } : { CW: L.w, CH: L.h / 2 };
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
  // 横顔などで顔ランドマークが取れない: 顔検出の点（目・鼻先・口・見えている側の耳）で合わせる
  if (src.kp.length >= 6 && dst.kp.length >= 6) {
    // 右向き（yaw＋）は本人の左耳（5）、左向きは右耳（4）が見えている
    const ear = (a: Analysis) => (a.yaw >= 0 ? 5 : 4);
    const pick = (a: Analysis) => [a.kp[0], a.kp[1], a.kp[2], a.kp[3], a.kp[ear(a)], a.kp[ear(a)]];
    return similarity(pick(src), pick(dst));
  }
  if (src.kp.length >= 4 && dst.kp.length >= 4) return similarity(src.kp.slice(0, 4), dst.kp.slice(0, 4));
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
 * 1枚目（術前）の基本の配置。目の高さと「目〜顎先」の長さで大きさを決める（髪型・ヘアバンドの影響を受けない）。
 * 正面・あおりは目の傾きを水平に直す。
 */
function baseMatrix(a: Analysis, angle: Angle, layout: Layout, CW: number, CH: number): Mat {
  const L = LAYOUT[layout];
  const kind = kindOf(angle);
  const f = faceFrame(a);
  if (!f) {
    const k = Math.max(CW / a.w, CH / a.h);
    return [k, 0, 0, k, (CW - a.w * k) / 2, (CH - a.h * k) / 2];
  }
  const faceH = Math.hypot(f.chin.x - f.eye.x, f.chin.y - f.eye.y);
  let k = ((kind === 'aori' ? L.faceAori : L.face) * CH) / Math.max(1, faceH);
  // 顔の横幅が枠の 90% を超えないように
  k = Math.min(k, (0.9 * CW) / Math.max(1, f.x1 - f.x0));
  const level = kind === 'front' || kind === 'aori' ? -Math.max(-0.17, Math.min(0.17, f.roll)) : 0;
  // 横方向は顔の範囲の中央、縦方向は目の高さを基準に置く
  const cx = (f.x0 + f.x1) / 2;
  const eyeY = kind === 'aori' ? L.eyeAori : L.eye;
  // 目の中心まわりに回転 → 拡大 → 所定の位置へ
  const toEye = mul(Rot(level), T(-f.eye.x, -f.eye.y));
  const c = apply(toEye, cx, f.eye.y);
  return mul(T(CW / 2, eyeY * CH), mul(S(k), mul(T(-c.x, 0), toEye)));
}

/** 手動調整（枠の中央を基準に傾け・拡大し、移動） */
function adjMatrix(adj: Adjust, CW: number, CH: number): Mat {
  const r = ((adj.rot ?? 0) * Math.PI) / 180;
  return mul(T(CW / 2 + adj.dx * CW, CH / 2 + adj.dy * CH), mul(S(adj.zoom), mul(Rot(r), T(-CW / 2, -CH / 2))));
}

/**
 * 元写真 → 枠 の変換。
 *  術前: 手動調整 ∘ 基本の配置
 *  術後: 術後の手動調整 ∘ 術前の手動調整 ∘ 術前の基本の配置 ∘ 術後→術前の重ね合わせ
 *  （術前を動かすと術後も一緒に動き、重ね合わせが崩れない）
 */
export function sideMatrix(p: PairState, which: 'before' | 'after', layout: Layout, CW: number, CH: number): Mat {
  const b = p.before, a = p.after;
  const base = mul(adjMatrix(b.adj[layout], CW, CH), baseMatrix(b.shot.a, p.angle, layout, CW, CH));
  if (which === 'before') return base;
  const al = alignMatrix(a.shot.a, b.shot.a);
  const own = al ? mul(base, al) : mul(adjMatrix(b.adj[layout], CW, CH), baseMatrix(a.shot.a, p.angle, layout, CW, CH));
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
  c.fillStyle = '#000';
  c.fillRect(0, 0, CW, CH);
  c.imageSmoothingEnabled = true;
  c.imageSmoothingQuality = 'high';
  // 高解像度画像があればそれを使う（解析座標は縮小画像基準なので倍率を補正）
  const src = side.shot.full ?? side.shot.photo;
  const f = a.w / src.width;
  c.setTransform(M[0] * f, M[1] * f, M[2] * f, M[3] * f, M[4], M[5]);
  c.drawImage(src, 0, 0);
  c.setTransform(1, 0, 0, 1, 0, 0);

  const needPixels = opt.blackBg || !!xfer;
  if (needPixels) {
    const img = c.getImageData(0, 0, CW, CH);
    const d = img.data;
    const fx = xfer ? makeXfer(xfer) : null;
    const tmp = [0, 0, 0];
    let md: Uint8ClampedArray | null = null;
    if (opt.blackBg) {
      const mk = canvas(CW, CH);
      const m = mk.getContext('2d', { willReadFrequently: true })!;
      const ms = a.w / a.maskW;
      m.imageSmoothingEnabled = true;
      m.setTransform(M[0] * ms, M[1] * ms, M[2] * ms, M[3] * ms, M[4], M[5]);
      m.drawImage(maskCanvas(a), 0, 0);
      md = m.getImageData(0, 0, CW, CH).data;
    }
    const lut = gainLut(a.blackPoint);
    for (let i = 0; i < d.length; i += 4) {
      let r = d[i], g = d[i + 1], b = d[i + 2];
      if (fx) {
        fx(r, g, b, tmp);
        [r, g, b] = tmp;
      }
      if (md) {
        const l = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2] + 0.5) | 0;
        const k = lut[l] * (md[i + 3] / 255);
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
    applyBlur(
      cell,
      side.blurs.map((e) => {
        const c = apply(M, e.cx, e.cy);
        return { cx: c.x, cy: c.y, rx: e.rx * s * opt.blurSize, ry: e.ry * s * opt.blurSize };
      }),
      opt.blurStrength,
    );
  }

  if (opt.labels && label) {
    const fs = Math.round(Math.min(CW, CH) * (layout === 'lr' ? 0.07 : 0.075));
    c.font = `${fs}px "Times New Roman", "Hiragino Mincho ProN", serif`;
    c.fillStyle = '#fff';
    c.shadowColor = 'rgba(0,0,0,.6)';
    c.shadowBlur = fs * 0.3;
    c.textBaseline = 'alphabetic';
    const pad = Math.round(fs * 0.6);
    if (layout === 'lr') c.fillText(label, pad, CH - pad);
    else c.fillText(label, pad, pad + fs);
    c.shadowBlur = 0;
  }
  return cell;
}

/**
 * 目元ぼかし（過去の投稿と同じ見た目）: 楕円の中の平均色（黒目・まつ毛を含む）で塗り、ふちだけなめらかにする。
 * strength 1〜10 は、ふちのなめらかさ（大きいほど広くぼかす）。
 */
function applyBlur(cell: HTMLCanvasElement, ells: Ellipse[], strength: number) {
  const ctx = cell.getContext('2d', { willReadFrequently: true })!;
  const W = cell.width, H = cell.height;
  const src = ctx.getImageData(0, 0, W, H).data;
  const soft = Math.min(0.6, 0.15 + strength * 0.04);
  for (const e of ells) {
    // 楕円内の平均色（中心寄り 80% の範囲）
    let r = 0, g = 0, b = 0, n = 0;
    const x0 = Math.max(0, Math.floor(e.cx - e.rx)), x1 = Math.min(W, Math.ceil(e.cx + e.rx));
    const y0 = Math.max(0, Math.floor(e.cy - e.ry)), y1 = Math.min(H, Math.ceil(e.cy + e.ry));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const dx = (x - e.cx) / e.rx, dy = (y - e.cy) / e.ry;
        if (dx * dx + dy * dy > 0.64) continue;
        const i = (y * W + x) * 4;
        r += src[i]; g += src[i + 1]; b += src[i + 2]; n++;
      }
    }
    if (!n) continue;
    const col = `${Math.round(r / n)},${Math.round(g / n)},${Math.round(b / n)}`;
    ctx.save();
    ctx.translate(e.cx, e.cy);
    ctx.scale(1, e.ry / Math.max(1, e.rx));
    const gr = ctx.createRadialGradient(0, 0, 0, 0, 0, e.rx);
    gr.addColorStop(0, `rgba(${col},1)`);
    gr.addColorStop(1 - soft, `rgba(${col},1)`);
    gr.addColorStop(1, `rgba(${col},0)`);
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
}

/** ペアを1枚に（scale でプレビュー用に縮小） */
export function renderPair(p: PairState, layout: Layout, opt: Options, scale = 1): HTMLCanvasElement {
  const L = LAYOUT[layout];
  const { CW: cw, CH: ch } = cellSize(layout);
  const CW = Math.round(cw * scale);
  const CH = Math.round(ch * scale);
  const g = colorPlan(p.before.shot.a, p.after.shot.a, opt.colorMatch);
  const sc = (m: Mat): Mat => mul(S(scale), m);
  const before = renderSide(p.before, sc(sideMatrix(p, 'before', layout, cw, ch)), CW, CH, g.before, opt, 'BEFORE', layout);
  const after = renderSide(p.after, sc(sideMatrix(p, 'after', layout, cw, ch)), CW, CH, g.after, opt, opt.afterLabel, layout);
  const out = canvas(Math.round(L.w * scale), Math.round(L.h * scale));
  const ctx = out.getContext('2d')!;
  ctx.drawImage(before, 0, 0);
  if (L.cols === 2) ctx.drawImage(after, CW, 0);
  else ctx.drawImage(after, 0, CH);
  return out;
}

/** 1枚ずつ（Canva で個別に差し込む用） */
export function renderSingles(p: PairState, layout: Layout, opt: Options) {
  const { CW, CH } = cellSize(layout);
  const g = colorPlan(p.before.shot.a, p.after.shot.a, opt.colorMatch);
  return {
    before: renderSide(p.before, sideMatrix(p, 'before', layout, CW, CH), CW, CH, g.before, opt, 'BEFORE', layout),
    after: renderSide(p.after, sideMatrix(p, 'after', layout, CW, CH), CW, CH, g.after, opt, opt.afterLabel, layout),
  };
}

export { cellSize };
