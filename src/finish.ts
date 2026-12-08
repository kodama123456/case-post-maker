/**
 * 仕上げ（出力サイズ・表記・枠線・ロゴ・帯・自由な文字・背景）と、書き出しテンプレート、画像の合成。
 * 「作るもの」（比較ペア・1枚ずつ・単体・経過シート）はどれも、ここで同じ仕上げを通して書き出す。
 */
import type { Angle } from './classify';
import {
  DEFAULT_LABEL,
  colorPlan,
  renderPair,
  renderSide,
  sideMatrix,
  type LabelStyle,
  type Layout,
  type Mat,
  type Options,
  type PairState,
  type Side,
} from './render';

export type MakeKind = 'pair' | 'singles' | 'single' | 'sheet';
export const MAKE_LABEL: Record<MakeKind, string> = { pair: '比較ペア', singles: '1枚ずつ', single: '単体', sheet: '経過シート' };

export type Place = 'tl' | 'tr' | 'bl' | 'br' | 'c' | 'tile';
export type TextPos = 'top' | 'bottom' | 'tl' | 'tr' | 'bl' | 'br';
export interface FreeText {
  text: string;
  /** 文字の大きさ（画像の短い辺に対する %） */
  size: number;
  color: string;
  pos: TextPos;
}
export interface FinishSettings {
  size: { w: number; h: number; preset: string };
  labels: boolean;
  label: LabelStyle;
  border: { width: number; color: string };
  bg: 'black' | 'photo' | 'transparent';
  logo: { shape: string | null; color: string; place: Place; scale: number; opacity: number };
  /** ロゴを載せる帯（ロゴ専用）。ratio = 画像の高さに対する帯の高さ */
  band: { on: boolean; color: string; ratio: number };
  texts: FreeText[];
}

export const SIZE_PRESETS = [
  { id: 'ig45', label: 'Instagram 縦', sub: '4:5', w: 1080, h: 1350 },
  { id: 'ig11', label: 'Instagram 正方形', sub: '1:1', w: 1080, h: 1080 },
  { id: 'story', label: 'ストーリーズ', sub: '9:16', w: 1080, h: 1920 },
  { id: 'wide', label: '横長', sub: '1.91:1', w: 1200, h: 628 },
  { id: 'monitor', label: '院内モニター', sub: '16:9', w: 1920, h: 1080 },
  { id: 'line', label: 'LINE', sub: '1:1', w: 1040, h: 1040 },
  { id: 'canva1', label: 'Canva 表紙写真欄', sub: '', w: 1080, h: 1012 },
  { id: 'canva2', label: 'Canva 解説写真欄', sub: '1:1', w: 1080, h: 1080 },
] as const;
/** 作るものごとに出すプリセット（1枚ずつは小さめの窓も多いので全部＋カスタム） */
export const PRESETS_FOR: Record<MakeKind, string[]> = {
  pair: ['ig45', 'ig11', 'canva1', 'canva2', 'story', 'wide', 'monitor', 'line'],
  singles: ['ig45', 'ig11', 'story', 'line', 'canva2'],
  single: ['ig45', 'ig11', 'story', 'wide', 'monitor', 'line'],
  sheet: ['ig45', 'ig11', 'wide', 'monitor', 'story', 'line'],
};

export const FONTS = [
  { id: 'serif', label: '明朝', css: '"Times New Roman", "Hiragino Mincho ProN", serif' },
  { id: 'sans', label: 'ゴシック', css: '"Helvetica Neue", "Hiragino Sans", sans-serif' },
];
export const COLORS = ['#ffffff', '#e5b567', '#111111', '#c9a77c', '#8a8f98'];

export const DEFAULT_FINISH: FinishSettings = {
  size: { w: 1080, h: 1012, preset: 'canva1' },
  labels: true,
  label: { ...DEFAULT_LABEL },
  border: { width: 0, color: '#ffffff' },
  bg: 'black',
  logo: { shape: null, color: '#e5b567', place: 'br', scale: 1, opacity: 1 },
  band: { on: false, color: '#111111', ratio: 0.1 },
  texts: [],
};
export const cloneFinish = (f: FinishSettings): FinishSettings => JSON.parse(JSON.stringify(f));
export const sameFinish = (a: FinishSettings, b: FinishSettings) => JSON.stringify(a) === JSON.stringify(b);

// ---------- 書き出しテンプレート（端末ごとに保存） ----------
export interface Template {
  id: string;
  name: string;
  settings: FinishSettings;
  /** この作るものでは最初にこれを使う */
  defaultFor: MakeKind[];
}
const TKEY = 'aligne-templates-v1';
const seed = (): Template[] => {
  const t = (id: string, name: string, s: Partial<FinishSettings>, d: MakeKind[]): Template => ({
    id,
    name,
    settings: { ...cloneFinish(DEFAULT_FINISH), ...s },
    defaultFor: d,
  });
  return [
    t('canva-cover', 'Canva 表紙写真欄', {}, ['pair']),
    t('ig-post', 'Instagram 投稿', { size: { w: 1080, h: 1350, preset: 'ig45' } }, ['single', 'sheet']),
    t('campaign', 'キャンペーン小窓', { size: { w: 400, h: 500, preset: 'custom' }, labels: false }, ['singles']),
    t('monitor', '院内モニター', { size: { w: 1920, h: 1080, preset: 'monitor' } }, []),
  ];
};
export function loadTemplates(): Template[] {
  try {
    const raw = localStorage.getItem(TKEY);
    if (raw) {
      const list = JSON.parse(raw) as Template[];
      // 古い保存データに足りない項目は既定で補う
      return list.map((x) => ({ ...x, settings: { ...cloneFinish(DEFAULT_FINISH), ...x.settings }, defaultFor: x.defaultFor ?? [] }));
    }
  } catch {
    /* 読めなければ初期のテンプレート */
  }
  return seed();
}
export function saveTemplates(list: Template[]) {
  try {
    localStorage.setItem(TKEY, JSON.stringify(list));
  } catch {
    /* 保存できなくても動く */
  }
}
export const defaultTemplate = (list: Template[], k: MakeKind) => list.find((t) => t.defaultFor.includes(k)) ?? list[0];
export const newId = () => Math.random().toString(36).slice(2, 10);

/** テンプレートの中身を一行で */
export function summary(f: FinishSettings) {
  const pos: Record<string, string> = { auto: '自動', 'top-left': '左上', 'top-right': '右上', 'bottom-left': '左下', 'bottom-right': '右下' };
  const parts = [`${f.size.w}×${f.size.h}`];
  parts.push(f.labels ? `表記 ${pos[f.label.position]}` : '表記なし');
  if (f.border.width) parts.push(`枠 ${f.border.width}px`);
  if (f.logo.shape) parts.push(`ロゴ ${LOGO_SHAPES.find((s) => s.id === f.logo.shape)?.label ?? ''}`);
  if (f.band.on) parts.push('帯');
  if (f.texts.length) parts.push(`文字 ${f.texts.length}`);
  if (f.bg === 'transparent') parts.push('透過');
  return parts.join(' · ');
}

// ---------- ロゴ（アプリに同梱。色はここで塗る） ----------
export const LOGO_SHAPES = [
  { id: 'yoko', label: '横組み', file: 'logo-yoko.png', tint: true },
  { id: 'tate1', label: '縦組み 1行', file: 'logo-tate1.png', tint: true },
  { id: 'tate3', label: '縦組み 3行', file: 'logo-tate3.png', tint: true },
  { id: 'text', label: '文字だけ', file: 'logo-text.png', tint: true },
  { id: 'mark', label: 'マークだけ', file: 'logo-mark.png', tint: true },
  { id: 'brand', label: 'ブランド色', file: 'logo-brand.png', tint: false },
];
const logoCache = new Map<string, Promise<HTMLImageElement | null>>();
/** ロゴ画像を読む。まだアプリに入っていなければ null */
export function loadLogo(base: string, id: string): Promise<HTMLImageElement | null> {
  let p = logoCache.get(id);
  if (!p) {
    const s = LOGO_SHAPES.find((x) => x.id === id);
    p = !s
      ? Promise.resolve(null)
      : new Promise((res) => {
          const img = new Image();
          img.onload = () => res(img);
          img.onerror = () => res(null);
          img.src = `${base}logos/${s.file}`;
        });
    logoCache.set(id, p);
  }
  return p;
}
/** 読み込み済みのロゴ（合成は同期で行うので、先に loadLogo しておく） */
const ready = new Map<string, HTMLImageElement>();
export async function prepareLogo(base: string, id: string | null) {
  if (!id || ready.has(id)) return;
  const img = await loadLogo(base, id);
  if (img) ready.set(id, img);
}
function tinted(img: HTMLImageElement, color: string, tint: boolean) {
  const c = document.createElement('canvas');
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const g = c.getContext('2d')!;
  g.drawImage(img, 0, 0);
  if (tint) {
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = color;
    g.fillRect(0, 0, c.width, c.height);
  }
  return c;
}

// ---------- 合成 ----------
/** 作るもの1件分（1枚以上の画像になる） */
export type Item =
  | { kind: 'pair'; pair: PairState; layout: Layout; afterLabel: string }
  | { kind: 'singles'; pair: PairState; afterLabel: string }
  | { kind: 'single'; side: Side; angle: Angle; label: string }
  | { kind: 'sheet'; angle: Angle; cells: Side[]; labels: string[]; cols: number; rows: number; showLabels: boolean };

export interface Base {
  blurOn: boolean;
  blurStrength: number;
  blurSize: number;
  colorMatch: number;
}

/** 写真を置く範囲（帯の分を除く） */
export function contentSize(f: FinishSettings) {
  const bandH = f.band.on ? Math.round(f.size.h * f.band.ratio) : 0;
  return { w: f.size.w, h: f.size.h - bandH, bandH };
}
/** 縦長の枠は表紙の配置ルール（lr）、横長・正方形は上下並びのルール（tb） */
export const ruleOf = (w: number, h: number): Layout => (w / h < 0.9 ? 'lr' : 'tb');

/** 調整画面に渡す「1マスの大きさ」と配置ルール */
export function cellsOf(item: Item, f: FinishSettings) {
  const C = contentSize(f);
  switch (item.kind) {
    case 'pair': {
      const lr = item.layout === 'lr';
      return { cols: lr ? 2 : 1, rows: lr ? 1 : 2, CW: lr ? C.w / 2 : C.w, CH: lr ? C.h : C.h / 2, rule: item.layout };
    }
    case 'singles':
      return { cols: 2, rows: 1, CW: C.w, CH: C.h, rule: ruleOf(C.w, C.h) };
    case 'single':
      return { cols: 1, rows: 1, CW: C.w, CH: C.h, rule: ruleOf(C.w, C.h) };
    case 'sheet': {
      const CW = C.w / item.cols, CH = C.h / item.rows;
      return { cols: item.cols, rows: item.rows, CW, CH, rule: ruleOf(CW, CH) };
    }
  }
}

export function toOptions(f: FinishSettings, b: Base, afterLabel: string): Options {
  return {
    blurOn: b.blurOn,
    blurStrength: b.blurStrength,
    blurSize: b.blurSize,
    blackBg: f.bg === 'black',
    transparent: f.bg === 'transparent',
    colorMatch: b.colorMatch,
    labels: f.labels,
    labelStyle: f.label,
    afterLabel,
    border: f.border.width ? f.border : null,
  };
}

const scaleM = (m: Mat, k: number): Mat => [m[0] * k, m[1] * k, m[2] * k, m[3] * k, m[4] * k, m[5] * k];

/** cells[0] の顔に重ねる形で、i 番目の写真の変換（手での調整は写真ごとに独立） */
export function cellMatrix(cells: Side[], i: number, angle: Angle, rule: Layout, CW: number, CH: number): Mat {
  const p: PairState = { angle, before: cells[0], after: cells[i] };
  return sideMatrix(p, i === 0 ? 'before' : 'after', rule, CW, CH);
}
/** cells[0] を基準にした色合わせ（2枚のときは暗い方を、3枚以上は基準以外を基準へ） */
export function cellXfer(cells: Side[], i: number, strength: number) {
  if (cells.length < 2) return null;
  if (i === 0) return cells.length === 2 ? colorPlan(cells[0].shot.a, cells[1].shot.a, strength).before : null;
  return colorPlan(cells[0].shot.a, cells[i].shot.a, strength).after;
}

/**
 * 枠線: 外まわりと、写真どうしの境目を同じ太さの線で描く
 * （マスごとに枠を描くと、隣り合うマスの線が2本重なって境目だけ太くなるため、合成したあとに1回で描く）
 */
function drawGrid(out: HTMLCanvasElement, cols: number, rows: number, cw: number, ch: number, border: { width: number; color: string }, scale: number) {
  const w = border.width * scale;
  if (w <= 0) return;
  const g = out.getContext('2d')!;
  g.fillStyle = border.color;
  const W = out.width, H = out.height;
  g.fillRect(0, 0, W, w);
  g.fillRect(0, H - w, W, w);
  g.fillRect(0, 0, w, H);
  g.fillRect(W - w, 0, w, H);
  for (let c = 1; c < cols; c++) g.fillRect(Math.round(c * cw - w / 2), 0, w, H);
  for (let r = 1; r < rows; r++) g.fillRect(0, Math.round(r * ch - w / 2), W, w);
}

/** 写真の部分だけを描く（帯・ロゴ・文字はまだ） */
function renderContent(item: Item, f: FinishSettings, b: Base, scale: number, part?: 'before' | 'after'): HTMLCanvasElement {
  const C = contentSize(f);
  const W = Math.round(C.w * scale), H = Math.round(C.h * scale);
  const k = cellsOf(item, f);
  const cw = Math.round(k.CW * scale), ch = Math.round(k.CH * scale);
  const noBorder = (o: Options): Options => ({ ...o, border: null });
  let out: HTMLCanvasElement;
  switch (item.kind) {
    case 'pair':
      out = renderPair(item.pair, item.layout, noBorder({ ...toOptions(f, b, item.afterLabel), size: { w: C.w, h: C.h } }), scale);
      break;
    case 'singles': {
      const o = noBorder(toOptions(f, b, item.afterLabel));
      const cells = [item.pair.before, item.pair.after];
      const i = part === 'after' ? 1 : 0;
      const M = scaleM(cellMatrix(cells, i, item.pair.angle, k.rule, k.CW, k.CH), scale);
      out = renderSide(cells[i], M, W, H, cellXfer(cells, i, b.colorMatch), o, i ? item.afterLabel : 'BEFORE', k.rule);
      drawGrid(out, 1, 1, W, H, f.border, scale);
      return out;
    }
    case 'single': {
      const o = noBorder(toOptions(f, b, item.label));
      const M = scaleM(cellMatrix([item.side], 0, item.angle, k.rule, k.CW, k.CH), scale);
      out = renderSide(item.side, M, W, H, null, o, item.label, k.rule);
      drawGrid(out, 1, 1, W, H, f.border, scale);
      return out;
    }
    case 'sheet': {
      out = document.createElement('canvas');
      out.width = W;
      out.height = H;
      const g = out.getContext('2d')!;
      const o = noBorder({ ...toOptions(f, b, ''), labels: item.showLabels });
      item.cells.forEach((s, i) => {
        const M = scaleM(cellMatrix(item.cells, i, item.angle, k.rule, k.CW, k.CH), scale);
        const cell = renderSide(s, M, cw, ch, cellXfer(item.cells, i, b.colorMatch), o, item.labels[i] ?? '', k.rule);
        g.drawImage(cell, (i % item.cols) * cw, Math.floor(i / item.cols) * ch);
      });
      break;
    }
  }
  drawGrid(out, k.cols, k.rows, k.CW * scale, k.CH * scale, f.border, scale);
  return out;
}

/** 帯・ロゴ・文字を重ねて、1枚の画像に仕上げる */
function decorate(content: HTMLCanvasElement, f: FinishSettings, scale: number): HTMLCanvasElement {
  const W = Math.round(f.size.w * scale), H = Math.round(f.size.h * scale);
  const out = document.createElement('canvas');
  out.width = W;
  out.height = H;
  const g = out.getContext('2d')!;
  if (f.bg !== 'transparent') {
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
  }
  g.drawImage(content, 0, 0);
  const C = contentSize(f);
  const bandH = Math.round(C.bandH * scale);
  if (bandH) {
    g.fillStyle = f.band.color;
    g.fillRect(0, H - bandH, W, bandH);
  }
  // ロゴ
  const shape = LOGO_SHAPES.find((s) => s.id === f.logo.shape);
  const img = shape ? ready.get(shape.id) : undefined;
  if (shape && img) {
    const t = tinted(img, f.logo.color, shape.tint);
    const ar = t.width / t.height;
    g.globalAlpha = f.logo.opacity;
    if (bandH) {
      // 帯があるときは帯の中央に
      const lh = bandH * 0.62 * f.logo.scale;
      const lw = Math.min(W * 0.8, lh * ar);
      g.drawImage(t, (W - lw) / 2, H - bandH + (bandH - lw / ar) / 2, lw, lw / ar);
    } else {
      const base = Math.min(W, H) * 0.16 * f.logo.scale;
      const lw = ar >= 1 ? base * Math.min(ar, 3.2) : base;
      const lh = lw / ar;
      const m = Math.min(W, H) * 0.04;
      const at: Record<Exclude<Place, 'tile'>, [number, number]> = {
        tl: [m, m],
        tr: [W - lw - m, m],
        bl: [m, H - lh - m],
        br: [W - lw - m, H - lh - m],
        c: [(W - lw) / 2, (H - lh) / 2],
      };
      if (f.logo.place === 'tile') {
        g.globalAlpha = f.logo.opacity * 0.25;
        const sx = lw * 2.2, sy = lh * 3;
        for (let y = -lh; y < H; y += sy) for (let x = (Math.round(y / sy) % 2) * (sx / 2) - lw; x < W; x += sx) g.drawImage(t, x, y, lw, lh);
      } else {
        const [x, y] = at[f.logo.place];
        g.drawImage(t, x, y, lw, lh);
      }
    }
    g.globalAlpha = 1;
  }
  // 自由な文字
  for (const tx of f.texts) {
    if (!tx.text.trim()) continue;
    const fs = Math.max(8, (Math.min(W, H) * tx.size) / 100);
    g.font = `600 ${fs}px "Hiragino Sans", "Helvetica Neue", sans-serif`;
    g.fillStyle = tx.color;
    g.shadowColor = 'rgba(0,0,0,.5)';
    g.shadowBlur = fs * 0.25;
    const m = Math.min(W, H) * 0.04;
    const ch = H - bandH;
    const pos = tx.pos;
    g.textAlign = pos === 'top' || pos === 'bottom' ? 'center' : pos.endsWith('r') ? 'right' : 'left';
    g.textBaseline = pos === 'top' || pos.startsWith('t') ? 'top' : 'bottom';
    const x = g.textAlign === 'center' ? W / 2 : g.textAlign === 'right' ? W - m : m;
    const y = g.textBaseline === 'top' ? m : ch - m;
    g.fillText(tx.text, x, y, W - m * 2);
    g.shadowBlur = 0;
  }
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  return out;
}

/** 作るもの1件を画像にする（1枚ずつは2枚になる） */
export function renderItem(item: Item, f: FinishSettings, b: Base, scale = 1): HTMLCanvasElement[] {
  if (item.kind === 'singles')
    return (['before', 'after'] as const).map((p) => decorate(renderContent(item, f, b, scale, p), f, scale));
  return [decorate(renderContent(item, f, b, scale), f, scale)];
}

