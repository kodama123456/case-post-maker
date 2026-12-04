/**
 * 術前・術後ペアの描画。
 *  自動配置（頭頂部〜顎先で大きさをそろえる。MonitorCollage と同じ考え方）
 *  → 色合わせ（暗い方を明るい方の肌の明るさ・色味に合わせる）
 *  → 背景を真っ黒に（任意。顔の明るさは変えない）
 *  → 目元ぼかし → BEFORE / AFTER の表記
 */
import type { Analysis, Ellipse } from './detect';
import { kindOf, type Angle, type Shot } from './classify';

export type Layout = 'lr' | 'tb';

/** 書き出しサイズ。lr = 表紙（左右並び）、tb = 解説・価格ページ（上下並び） */
export const LAYOUT: Record<Layout, { label: string; w: number; h: number; cols: number; face: number; top: number }> = {
  // Canva テンプレート 1枚目の写真欄（1080×1350 のうち、上の帯を除いた部分）に合わせた大きさ
  lr: { label: '左右（表紙用）', w: 1080, h: 1012, cols: 2, face: 0.64, top: 0.06 },
  // 2・3枚目の写真欄（上下に2段）
  tb: { label: '上下（解説・価格ページ用）', w: 1080, h: 1080, cols: 1, face: 0.84, top: 0.05 },
};

/** あおりは首が長く写るので小さめに配置（MonitorCollage と同じ比率） */
const AORI_FACTOR = 0.52 / 0.76;
const AORI_TOP_SHIFT = 0.08;

export interface Adjust {
  zoom: number;
  dx: number;
  dy: number;
}
export const NO_ADJUST: Adjust = { zoom: 1, dx: 0, dy: 0 };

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

/** 元写真座標 → 枠座標（x' = s*x + tx） */
export function transformOf(a: Analysis, angle: Angle, layout: Layout, adj: Adjust, CW: number, CH: number) {
  const L = LAYOUT[layout];
  const aori = kindOf(angle) === 'aori';
  const head = aori ? L.face * AORI_FACTOR : L.face;
  const top = aori ? L.top + AORI_TOP_SHIFT : L.top;
  let s: number, tx: number, ty: number;
  if (a.faceFound && a.chin - a.top > 10) {
    s = (head * CH) / (a.chin - a.top);
    tx = CW / 2 - a.cx * s;
    ty = top * CH - a.top * s;
  } else {
    s = Math.max(CW / a.w, CH / a.h);
    tx = (CW - a.w * s) / 2;
    ty = (CH - a.h * s) / 2;
  }
  const z = adj.zoom;
  s *= z;
  tx = (tx - CW / 2) * z + CW / 2 + adj.dx * CW;
  ty = (ty - CH / 2) * z + CH / 2 + adj.dy * CH;
  return { s, tx, ty };
}

/**
 * 色合わせの倍率（R,G,B）。暗い方だけを、明るい方の肌の平均色に近づける。
 * strength 0 = 何もしない、1 = 平均色をそろえる。極端な補正は 0.75〜1.5 倍で止める。
 */
export function colorGains(before: Analysis, after: Analysis, strength: number): { before: number[]; after: number[] } {
  const one = [1, 1, 1];
  if (strength <= 0 || !before.skin.n || !after.skin.n) return { before: one, after: one };
  const darkIsBefore = before.skin.l < after.skin.l;
  const src = darkIsBefore ? before.skin : after.skin;
  const dst = darkIsBefore ? after.skin : before.skin;
  const g = [dst.r / src.r, dst.g / src.g, dst.b / src.b].map((v) =>
    Math.min(1.5, Math.max(0.75, Math.pow(v, strength))),
  );
  return darkIsBefore ? { before: g, after: one } : { before: one, after: g };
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

/** 色の倍率を、白飛びさせずにかける（明るい所ほど倍率を弱める） */
function gainTable(g: number): Uint8ClampedArray {
  const t = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) {
    if (g <= 1) t[v] = v * g;
    else {
      const k = Math.pow(v / 255, 4);
      t[v] = (v * g) / (1 + (g - 1) * k);
    }
  }
  return t;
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
  angle: Angle,
  layout: Layout,
  CW: number,
  CH: number,
  gains: number[],
  opt: Options,
  label: string,
): HTMLCanvasElement {
  const a = side.shot.a;
  const { s, tx, ty } = transformOf(a, angle, layout, side.adj[layout], CW, CH);
  const cell = canvas(CW, CH);
  const c = cell.getContext('2d', { willReadFrequently: true })!;
  c.fillStyle = '#000';
  c.fillRect(0, 0, CW, CH);
  c.imageSmoothingEnabled = true;
  c.imageSmoothingQuality = 'high';
  // 高解像度画像があればそれを使う（解析座標は縮小画像基準なので倍率を補正）
  const src = side.shot.full ?? side.shot.photo;
  const f = a.w / src.width;
  c.setTransform(s * f, 0, 0, s * f, tx, ty);
  c.drawImage(src, 0, 0);
  c.setTransform(1, 0, 0, 1, 0, 0);

  const needPixels = opt.blackBg || gains.some((g) => g !== 1);
  if (needPixels) {
    const img = c.getImageData(0, 0, CW, CH);
    const d = img.data;
    const gt = gains.map(gainTable);
    let md: Uint8ClampedArray | null = null;
    if (opt.blackBg) {
      const mk = canvas(CW, CH);
      const m = mk.getContext('2d', { willReadFrequently: true })!;
      const ms = a.w / a.maskW;
      m.imageSmoothingEnabled = true;
      m.setTransform(s * ms, 0, 0, s * ms, tx, ty);
      m.drawImage(maskCanvas(a), 0, 0);
      md = m.getImageData(0, 0, CW, CH).data;
    }
    const lut = gainLut(a.blackPoint);
    for (let i = 0; i < d.length; i += 4) {
      let r = gt[0][d[i]], g = gt[1][d[i + 1]], b = gt[2][d[i + 2]];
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
      side.blurs.map((e) => ({ cx: e.cx * s + tx, cy: e.cy * s + ty, rx: e.rx * s * opt.blurSize, ry: e.ry * s * opt.blurSize })),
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

function applyBlur(cell: HTMLCanvasElement, ells: Ellipse[], strength: number) {
  const W = cell.width;
  const H = cell.height;
  const f = Math.max(4, Math.round(4 + strength * 3));
  const sw = Math.max(1, Math.round(W / f));
  const sh = Math.max(1, Math.round(H / f));
  const small = canvas(sw, sh);
  const sc = small.getContext('2d')!;
  sc.imageSmoothingQuality = 'high';
  sc.drawImage(cell, 0, 0, sw, sh);
  const tiny = canvas(Math.max(1, sw >> 1), Math.max(1, sh >> 1));
  tiny.getContext('2d')!.drawImage(small, 0, 0, tiny.width, tiny.height);
  sc.clearRect(0, 0, sw, sh);
  sc.drawImage(tiny, 0, 0, sw, sh);
  const blurred = canvas(W, H);
  const bc = blurred.getContext('2d')!;
  bc.imageSmoothingQuality = 'high';
  bc.drawImage(small, 0, 0, W, H);
  const mask = canvas(W, H);
  const mc = mask.getContext('2d')!;
  for (const e of ells) {
    mc.save();
    mc.translate(e.cx, e.cy);
    mc.scale(1, e.ry / Math.max(1, e.rx));
    const g = mc.createRadialGradient(0, 0, 0, 0, 0, e.rx);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(0.7, 'rgba(0,0,0,1)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    mc.fillStyle = g;
    mc.beginPath();
    mc.arc(0, 0, e.rx, 0, Math.PI * 2);
    mc.fill();
    mc.restore();
  }
  mc.globalCompositeOperation = 'source-in';
  mc.drawImage(blurred, 0, 0);
  cell.getContext('2d')!.drawImage(mask, 0, 0);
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
  const g = colorGains(p.before.shot.a, p.after.shot.a, opt.colorMatch);
  const before = renderSide(p.before, p.angle, layout, CW, CH, g.before, opt, 'BEFORE');
  const after = renderSide(p.after, p.angle, layout, CW, CH, g.after, opt, opt.afterLabel);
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
  const g = colorGains(p.before.shot.a, p.after.shot.a, opt.colorMatch);
  return {
    before: renderSide(p.before, p.angle, layout, CW, CH, g.before, opt, 'BEFORE'),
    after: renderSide(p.after, p.angle, layout, CW, CH, g.after, opt, opt.afterLabel),
  };
}

export { cellSize };
