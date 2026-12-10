/**
 * 仕上げ（出力サイズ・表記・枠線・ロゴ・帯・見出し・タグ・医師・背景）と、書き出しテンプレート、画像の合成。
 * 「作るもの」（比較ペア・1枚ずつ・単体・経過シート・2段組み・リール表紙・複数症例）はどれも、ここで同じ仕上げを通して書き出す。
 */
import type { Angle } from './classify';
import {
  DEFAULT_LABEL,
  colorPlan,
  renderSide,
  roundRect,
  sideMatrix,
  type LabelStyle,
  type Layout,
  type Mat,
  type Options,
  type Part,
  type PairState,
  type Side,
} from './render';

export type MakeKind = 'pair' | 'singles' | 'single' | 'sheet' | 'stack' | 'reel' | 'multi';
export const MAKE_LABEL: Record<MakeKind, string> = {
  pair: '比較ペア',
  singles: '1枚ずつ',
  single: '単体',
  sheet: '経過シート',
  stack: '2段組み',
  reel: 'リール表紙',
  multi: '複数症例',
};

export type Place = 'tl' | 'tr' | 'bl' | 'br' | 'c' | 'bc' | 'seam' | 'tile';
export type TextPos = 'top' | 'bottom' | 'tl' | 'tr' | 'bl' | 'br';
export interface FreeText {
  text: string;
  /** 文字の大きさ（画像の短い辺に対する %） */
  size: number;
  color: string;
  pos: TextPos;
}
/** 表記の言葉づかい */
export type LabelWord = 'en' | 'enja' | 'ja' | 'jashort' | 'sejutsu';
export const LABEL_WORDS: { id: LabelWord; label: string }[] = [
  { id: 'en', label: 'BEFORE / AFTER 6M' },
  { id: 'enja', label: 'BEFORE / AFTER（術後6ヶ月）' },
  { id: 'ja', label: '術前 / 術後6ヶ月' },
  { id: 'jashort', label: '術前 / 6ヶ月' },
  { id: 'sejutsu', label: '施術前 / 施術後' },
];
/** 写真の上の見出し（2行まで。2行目を強調色にできる） */
export interface Heading {
  lines: string[];
  colors: string[];
  /** 1行目の大きさ（画像の短い辺に対する %）。2行目は 1.3 倍 */
  size: number;
  /** plain = 文字だけ / box = 角丸の箱の中 / vertical = 左に縦書き */
  style: 'plain' | 'box' | 'vertical';
  /** 写真の上に見出し用の帯を取る（写真に重ねない） */
  band: boolean;
  /** 帯・箱の色 */
  bandColor: string;
  bandRatio: number;
  font: string;
}
/** 写真の下に並べる術式名などの角丸タグ */
export interface Tags {
  items: string[];
  color: string;
  style: 'outline' | 'fill';
  size: number;
}
export interface FinishSettings {
  size: { w: number; h: number; preset: string };
  labels: boolean;
  label: LabelStyle;
  /** 表記の言葉づかい（BEFORE / 術前 など） */
  labelWord: LabelWord;
  border: { width: number; color: string };
  bg: 'black' | 'photo' | 'transparent';
  /** 背景の黒さ 0〜100（0 = 写真のまま、100 = 黒幕を真っ黒に） */
  bgLevel: number;
  /** 目隠しの種類 */
  mask: 'ellipse' | 'mosaic';
  /** 写真どうしの隙間（書き出し画像の px）・隙間の色・間の矢印 */
  divider: { gap: number; color: string; arrow: boolean; arrowColor: string };
  logo: { shape: string | null; color: string; place: Place; scale: number; opacity: number };
  /** ロゴを載せる帯（ロゴ専用）。ratio = 画像の高さに対する帯の高さ */
  band: { on: boolean; color: string; ratio: number };
  heading: Heading;
  tags: Tags;
  /** 医師の宣材写真と名前を載せる */
  doctor: { on: boolean; place: 'bl' | 'br' };
  texts: FreeText[];
}

export const SIZE_PRESETS = [
  { id: 'ig45', label: 'Instagram 縦', sub: '4:5', w: 1080, h: 1350 },
  { id: 'ig11', label: 'Instagram 正方形', sub: '1:1', w: 1080, h: 1080 },
  { id: 'story', label: 'ストーリーズ・リール', sub: '9:16', w: 1080, h: 1920 },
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
  stack: ['ig45', 'ig11', 'canva2', 'story'],
  reel: ['story', 'ig45'],
  multi: ['ig45', 'ig11', 'wide', 'story', 'line'],
};

export const FONTS = [
  { id: 'serif', label: '明朝', css: '"Times New Roman", "Hiragino Mincho ProN", serif' },
  { id: 'sans', label: 'ゴシック', css: '"Helvetica Neue", "Hiragino Sans", sans-serif' },
];
export const COLORS = ['#ffffff', '#e5b567', '#111111', '#c9a77c', '#8a8f98'];

export const DEFAULT_FINISH: FinishSettings = {
  size: { w: 1080, h: 1012, preset: 'canva1' },
  labels: true,
  label: { ...DEFAULT_LABEL, shape: 'text', pillColor: 'rgba(20,24,28,.72)' },
  labelWord: 'en',
  border: { width: 0, color: '#ffffff' },
  bg: 'black',
  bgLevel: 100,
  mask: 'ellipse',
  divider: { gap: 0, color: '#ffffff', arrow: false, arrowColor: '#ffffff' },
  logo: { shape: null, color: '#e5b567', place: 'br', scale: 1, opacity: 1 },
  band: { on: false, color: '#111111', ratio: 0.1 },
  heading: { lines: ['', ''], colors: ['#ffffff', '#e5b567'], size: 5, style: 'plain', band: false, bandColor: '#111111', bandRatio: 0.16, font: FONTS[0].css },
  tags: { items: [], color: '#ffffff', style: 'outline', size: 2.4 },
  doctor: { on: false, place: 'bl' },
  texts: [],
};
export const cloneFinish = (f: FinishSettings): FinishSettings => JSON.parse(JSON.stringify(f));
/** 古い保存データ（項目が足りない）を今の形にそろえる */
export function normalizeFinish(x: Partial<FinishSettings> | undefined): FinishSettings {
  const d = cloneFinish(DEFAULT_FINISH);
  if (!x) return d;
  const f = { ...d, ...JSON.parse(JSON.stringify(x)) } as FinishSettings;
  f.label = { ...d.label, ...x.label };
  f.divider = { ...d.divider, ...x.divider };
  f.logo = { ...d.logo, ...x.logo };
  f.band = { ...d.band, ...x.band };
  f.heading = { ...d.heading, ...x.heading };
  f.tags = { ...d.tags, ...x.tags };
  f.doctor = { ...d.doctor, ...x.doctor };
  // 背景「写真のまま」は黒さ 0 と同じ
  if (x.bgLevel === undefined) f.bgLevel = x.bg === 'photo' ? 0 : 100;
  return f;
}
export const sameFinish = (a: FinishSettings, b: FinishSettings) => JSON.stringify(a) === JSON.stringify(b);

// ---------- 表記の言葉 ----------
/** 経過の略号（6M・2W・1week・JustAfter など）→ 日本語（6ヶ月・2週間・直後）。分からなければ null */
function periodJa(code: string): string | null {
  const t = code.replace(/[\s_]/g, '').toUpperCase();
  if (!t) return null;
  if (/^JUSTAFTER$|^直後$|^\(直下\)$/.test(t)) return '直後';
  const m = t.match(/^(\d+(?:\.\d+)?)(D|DAY|DAYS|W|WK|WEEK|WEEKS|M|MO|MONTH|MONTHS|Y|YEAR|YEARS)$/);
  if (!m) return null;
  const u = m[2][0];
  return `${m[1]}${u === 'D' ? '日' : u === 'W' ? '週間' : u === 'M' ? 'ヶ月' : '年'}`;
}
/** 表記（BEFORE・AFTER 6M・JUST AFTER・3M など）を、選んだ言葉づかいに直す。自由に書いた文字はそのまま */
export function wordOf(w: LabelWord, label: string): string {
  if (w === 'en' || !label) return label;
  const t = label.trim();
  if (/^before$/i.test(t)) return w === 'enja' ? 'BEFORE' : w === 'sejutsu' ? '施術前' : '術前';
  const m = t.match(/^after\s*(.*)$/i);
  const ja = periodJa(m ? m[1] : t);
  if (!m && ja === null) return label;
  if (w === 'sejutsu') return '施術後';
  if (!ja) return w === 'enja' ? 'AFTER' : '術後';
  if (ja === '直後') return w === 'enja' ? 'AFTER（術直後）' : '術直後';
  return w === 'enja' ? `AFTER（術後${ja}）` : w === 'ja' ? `術後${ja}` : ja;
}

// ---------- 書き出しテンプレート（端末ごとに保存） ----------
export interface Template {
  id: string;
  name: string;
  settings: FinishSettings;
  /** この作るものでは最初にこれを使う */
  defaultFor: MakeKind[];
}
const TKEY = 'aligne-templates-v1';
const tpl = (id: string, name: string, s: Partial<FinishSettings>, d: MakeKind[]): Template => ({
  id,
  name,
  settings: normalizeFinish({ ...cloneFinish(DEFAULT_FINISH), ...s }),
  defaultFor: d,
});
/** 新しい作るもの（2段組み・リール表紙・複数症例）と、分院の投稿に近い型 */
const extraSeeds = (): Template[] => [
  tpl('stack', '2段組み（全体＋アップ）', { size: { w: 1080, h: 1350, preset: 'ig45' }, divider: { gap: 10, color: '#ffffff', arrow: true, arrowColor: '#ffffff' } }, ['stack']),
  tpl(
    'reel',
    'リール表紙',
    {
      size: { w: 1080, h: 1920, preset: 'story' },
      label: { ...DEFAULT_FINISH.label, scale: 0.8 },
      heading: { ...DEFAULT_FINISH.heading, style: 'box', size: 4.2, colors: ['#333333', '#111111'], bandColor: '#ffffff' },
      doctor: { on: true, place: 'bl' },
      logo: { ...DEFAULT_FINISH.logo, shape: 'yoko', color: '#ffffff', place: 'br', scale: 0.8 },
    },
    ['reel'],
  ),
  tpl('multi', '複数症例', { size: { w: 1080, h: 1350, preset: 'ig45' }, heading: { ...DEFAULT_FINISH.heading, band: true, style: 'plain' } }, ['multi']),
  tpl(
    'black-ja',
    '黒背景・日本語表記',
    {
      size: { w: 1080, h: 1350, preset: 'ig45' },
      labelWord: 'jashort',
      label: { ...DEFAULT_FINISH.label, position: 'bottom-left' },
      logo: { ...DEFAULT_FINISH.logo, shape: 'mark', color: '#ffffff', place: 'seam', scale: 0.7, opacity: 0.8 },
      heading: { ...DEFAULT_FINISH.heading, lines: ['', ''], colors: ['#ffffff', '#e5b567'] },
      tags: { ...DEFAULT_FINISH.tags, style: 'outline' },
    },
    [],
  ),
  tpl(
    'pill-arrow',
    'ラベル＋矢印（明るい地）',
    {
      size: { w: 1080, h: 1080, preset: 'ig11' },
      bg: 'photo',
      bgLevel: 0,
      labelWord: 'enja',
      label: { ...DEFAULT_FINISH.label, position: 'top-left', shape: 'pill', scale: 0.9, font: FONTS[1].css },
      divider: { gap: 14, color: '#e9eeec', arrow: true, arrowColor: '#8aa39b' },
      heading: { ...DEFAULT_FINISH.heading, band: true, bandColor: '#e9eeec', colors: ['#3d5a52', '#3d5a52'], size: 4.2 },
      mask: 'mosaic',
    },
    [],
  ),
];
const seed = (): Template[] => [
  tpl('canva-cover', 'Canva 表紙写真欄', {}, ['pair']),
  tpl('ig-post', 'Instagram 投稿', { size: { w: 1080, h: 1350, preset: 'ig45' } }, ['single', 'sheet']),
  tpl('campaign', 'キャンペーン小窓', { size: { w: 400, h: 500, preset: 'custom' }, labels: false }, ['singles']),
  tpl('monitor', '院内モニター', { size: { w: 1920, h: 1080, preset: 'monitor' } }, []),
  ...extraSeeds(),
];
export function loadTemplates(): Template[] {
  try {
    const raw = localStorage.getItem(TKEY);
    if (raw) {
      const list = (JSON.parse(raw) as Template[]).map((x) => ({ ...x, settings: normalizeFinish(x.settings), defaultFor: x.defaultFor ?? [] }));
      // 新しく増えた型（2段組みなど）は、まだ無ければ足す
      for (const t of extraSeeds()) {
        if (list.some((x) => x.id === t.id)) continue;
        if (t.defaultFor.some((k) => list.some((x) => x.defaultFor.includes(k)))) t.defaultFor = [];
        list.push(t);
      }
      return list;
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
  parts.push(f.labels ? `表記 ${pos[f.label.position]}${f.labelWord !== 'en' ? '・' + (LABEL_WORDS.find((x) => x.id === f.labelWord)?.label.split(' / ')[0] ?? '') : ''}` : '表記なし');
  if (f.border.width) parts.push(`枠 ${f.border.width}px`);
  if (f.divider.gap || f.divider.arrow) parts.push(f.divider.arrow ? '矢印' : '隙間');
  if (f.logo.shape) parts.push(`ロゴ ${LOGO_SHAPES.find((s) => s.id === f.logo.shape)?.label ?? ''}`);
  if (f.band.on) parts.push('帯');
  if (f.heading.band || f.heading.style !== 'plain') parts.push('見出し');
  if (f.doctor.on) parts.push('医師');
  if (f.texts.length) parts.push(`文字 ${f.texts.length}`);
  if (f.mask === 'mosaic') parts.push('モザイク');
  if (f.bg === 'transparent') parts.push('透過');
  else if (f.bg === 'black' && f.bgLevel < 100) parts.push(`黒さ ${f.bgLevel}`);
  else if (f.bg === 'photo' || !f.bgLevel) parts.push('写真のまま');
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
/** 2段組みの1段 */
export interface StackRow {
  pair: PairState;
  afterLabel: string;
}
/** 複数症例の1件（ストックに入れた時点の画像と説明） */
export interface StockEntry {
  id: string;
  img: HTMLCanvasElement;
  caption: string;
}
/** 作るもの1件分（1枚以上の画像になる） */
export type Item =
  | { kind: 'pair'; pair: PairState; layout: Layout; afterLabel: string }
  | { kind: 'singles'; pair: PairState; afterLabel: string }
  | { kind: 'single'; side: Side; angle: Angle; label: string }
  | { kind: 'sheet'; angle: Angle; cells: Side[]; labels: string[]; cols: number; rows: number; showLabels: boolean }
  | { kind: 'stack'; rows: StackRow[]; ratio: number }
  | { kind: 'reel'; pair: PairState; afterLabel: string; inset: boolean }
  | { kind: 'multi'; entries: StockEntry[]; cols: number };

/** 医師の宣材（端末に保存した写真と名前） */
export interface DoctorBadge {
  img: CanvasImageSource | null;
  name: string;
  title: string;
}
export interface Base {
  blurOn: boolean;
  blurStrength: number;
  blurSize: number;
  colorMatch: number;
  doctor?: DoctorBadge | null;
}

/** 写真を置く範囲（下のロゴ帯と、上の見出し帯の分を除く） */
export function contentSize(f: FinishSettings) {
  const bandH = f.band.on ? Math.round(f.size.h * f.band.ratio) : 0;
  // 見出しの帯は、見出しの文字があるときだけ取る
  const topH = f.heading.band && f.heading.lines.some((l) => l.trim()) ? Math.round(f.size.h * f.heading.bandRatio) : 0;
  return { w: f.size.w, h: f.size.h - bandH - topH, bandH, topH };
}
/** 縦長の枠は表紙の配置ルール（lr）、横長・正方形は上下並びのルール（tb） */
export const ruleOf = (w: number, h: number): Layout => (w / h < 0.9 ? 'lr' : 'tb');

/** 2段組みの各段の位置（写真の範囲の中の y と高さ） */
export function stackRowsGeom(item: { ratio: number }, f: FinishSettings) {
  const C = contentSize(f);
  const gap = f.divider.gap;
  const h0 = Math.round((C.h - gap) * item.ratio);
  return [
    { y: 0, h: h0 },
    { y: h0 + gap, h: C.h - h0 - gap },
  ];
}
/** リール表紙の小さい比較ペアの位置 */
export function reelInset(f: FinishSettings) {
  const C = contentSize(f);
  const w = Math.round(C.w * 0.8);
  const h = Math.round(Math.min(w * 0.62, C.h * 0.3));
  return { x: Math.round((C.w - w) / 2), y: Math.round(C.h * 0.55), w, h };
}

/**
 * 調整画面に渡す「1マスの大きさ」と配置ルール。
 * part: 2段組みは段（0 = 上・1 = 下）、リール表紙は 0 = 背景の写真・1 = 小さい比較ペア
 */
export function cellsOf(item: Item, f: FinishSettings, part = 0) {
  const C = contentSize(f);
  const gap = f.divider.gap;
  switch (item.kind) {
    case 'pair': {
      const lr = item.layout === 'lr';
      return { cols: lr ? 2 : 1, rows: lr ? 1 : 2, CW: lr ? (C.w - gap) / 2 : C.w, CH: lr ? C.h : (C.h - gap) / 2, rule: item.layout };
    }
    case 'singles':
      return { cols: 2, rows: 1, CW: C.w, CH: C.h, rule: ruleOf(C.w, C.h) };
    case 'single':
      return { cols: 1, rows: 1, CW: C.w, CH: C.h, rule: ruleOf(C.w, C.h) };
    case 'sheet': {
      const CW = (C.w - gap * (item.cols - 1)) / item.cols, CH = (C.h - gap * (item.rows - 1)) / item.rows;
      return { cols: item.cols, rows: item.rows, CW, CH, rule: ruleOf(CW, CH) };
    }
    case 'stack': {
      const r = stackRowsGeom(item, f)[part] ?? stackRowsGeom(item, f)[0];
      return { cols: 2, rows: 1, CW: (C.w - gap) / 2, CH: r.h, rule: 'tb' as Layout };
    }
    case 'reel': {
      if (part === 1) {
        const r = reelInset(f);
        return { cols: 2, rows: 1, CW: r.w / 2, CH: r.h, rule: 'tb' as Layout };
      }
      return { cols: 1, rows: 1, CW: C.w, CH: C.h, rule: 'lr' as Layout };
    }
    case 'multi':
      return { cols: item.cols, rows: Math.ceil(item.entries.length / item.cols), CW: C.w / item.cols, CH: C.h, rule: 'tb' as Layout };
  }
}

export function toOptions(f: FinishSettings, b: Base, afterLabel: string): Options {
  // タグを下に並べるときは、下の表記がタグに隠れないように上へ（見出しが写真に重なっていなければ）
  let label = f.label;
  const tags = f.tags.items.some((t) => t.trim());
  const headOver = !f.heading.band && f.heading.lines.some((l) => l.trim());
  if (tags && !headOver && (label.position === 'auto' || label.position.startsWith('bottom')))
    label = { ...label, position: label.position === 'bottom-right' ? 'top-right' : 'top-left' };
  return {
    blurOn: b.blurOn,
    blurStrength: b.blurStrength,
    blurSize: b.blurSize,
    blackBg: f.bg === 'black',
    blackLevel: f.bgLevel / 100,
    transparent: f.bg === 'transparent',
    colorMatch: b.colorMatch,
    labels: f.labels,
    labelStyle: label,
    afterLabel: wordOf(f.labelWord, afterLabel),
    beforeLabel: wordOf(f.labelWord, 'BEFORE'),
    maskStyle: f.mask,
    border: f.border.width ? f.border : null,
  };
}

const scaleM = (m: Mat, k: number): Mat => [m[0] * k, m[1] * k, m[2] * k, m[3] * k, m[4] * k, m[5] * k];

/** cells[0] の顔に重ねる形で、i 番目の写真の変換（手での調整は写真ごとに独立）。part があればその部位に寄る */
export function cellMatrix(cells: Side[], i: number, angle: Angle, rule: Layout, CW: number, CH: number, part?: Part | null): Mat {
  const p: PairState = { angle, before: cells[0], after: cells[i], part };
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
function drawGrid(g: CanvasRenderingContext2D, x0: number, y0: number, cols: number, rows: number, cw: number, ch: number, gap: number, border: { width: number; color: string }, scale: number) {
  const w = border.width * scale;
  if (w <= 0) return;
  g.fillStyle = border.color;
  const frame = (x: number, y: number, W: number, H: number) => {
    g.fillRect(x, y, W, w);
    g.fillRect(x, y + H - w, W, w);
    g.fillRect(x, y, w, H);
    g.fillRect(x + W - w, y, w, H);
  };
  if (gap > 0) {
    // 隙間があるときは写真ごとに枠
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) frame(x0 + c * (cw + gap), y0 + r * (ch + gap), cw, ch);
    return;
  }
  const W = cw * cols, H = ch * rows;
  frame(x0, y0, W, H);
  for (let c = 1; c < cols; c++) g.fillRect(Math.round(x0 + c * cw - w / 2), y0, w, H);
  for (let r = 1; r < rows; r++) g.fillRect(x0, Math.round(y0 + r * ch - w / 2), W, w);
}

/** 写真の間の矢印（左右並びは ▶、上下並びは ▼） */
function drawArrow(g: CanvasRenderingContext2D, x: number, y: number, size: number, down: boolean, color: string) {
  g.save();
  g.translate(x, y);
  if (down) g.rotate(Math.PI / 2);
  g.fillStyle = color;
  g.shadowColor = 'rgba(0,0,0,.35)';
  g.shadowBlur = size * 0.3;
  g.beginPath();
  g.moveTo(-size * 0.45, -size * 0.6);
  g.lineTo(size * 0.6, 0);
  g.lineTo(-size * 0.45, size * 0.6);
  g.closePath();
  g.fill();
  g.restore();
}

/**
 * 写真を並べて描く（比較ペア・経過シート・2段組みの1段・リール表紙の小窓）。
 * 隙間は divider.color で塗り、矢印は写真の間に置く。
 */
function drawCells(
  g: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  cells: Side[],
  labels: string[],
  cols: number,
  rows: number,
  CW: number,
  CH: number,
  rule: Layout,
  angle: Angle,
  part: Part | null | undefined,
  f: FinishSettings,
  o: Options,
  b: Base,
  scale: number,
  arrows: boolean,
) {
  const gap = f.divider.gap * scale;
  const cw = Math.round(CW * scale), ch = Math.round(CH * scale);
  if (gap > 0 && f.bg !== 'transparent') {
    g.fillStyle = f.divider.color;
    g.fillRect(x0, y0, cw * cols + gap * (cols - 1), ch * rows + gap * (rows - 1));
  }
  cells.forEach((s, i) => {
    const M = scaleM(cellMatrix(cells, i, angle, rule, CW, CH, part), scale);
    const cell = renderSide(s, M, cw, ch, cellXfer(cells, i, b.colorMatch), o, labels[i] ?? '', rule);
    g.drawImage(cell, x0 + (i % cols) * (cw + gap), y0 + Math.floor(i / cols) * (ch + gap));
  });
  drawGrid(g, x0, y0, cols, rows, cw, ch, gap, f.border, scale);
  if (arrows && f.divider.arrow) {
    const sz = Math.max(8, Math.min(cw, ch) * 0.06, gap * 0.9);
    if (cols === 2 && rows === 1) drawArrow(g, x0 + cw + gap / 2, y0 + ch / 2, sz, false, f.divider.arrowColor);
    else if (cols === 1 && rows === 2) drawArrow(g, x0 + cw / 2, y0 + ch + gap / 2, sz, true, f.divider.arrowColor);
  }
}

/** 写真の部分だけを描く（帯・ロゴ・文字はまだ） */
function renderContent(item: Item, f: FinishSettings, b: Base, scale: number, part?: 'before' | 'after'): HTMLCanvasElement {
  const C = contentSize(f);
  const W = Math.round(C.w * scale), H = Math.round(C.h * scale);
  const out = document.createElement('canvas');
  out.width = W;
  out.height = H;
  const g = out.getContext('2d')!;
  const k = cellsOf(item, f);
  const noBorder = (o: Options): Options => ({ ...o, border: null });
  switch (item.kind) {
    case 'pair': {
      const o = noBorder(toOptions(f, b, item.afterLabel));
      const p = item.pair;
      drawCells(g, 0, 0, [p.before, p.after], [o.beforeLabel ?? 'BEFORE', o.afterLabel], k.cols, k.rows, k.CW, k.CH, k.rule, p.angle, p.part, f, o, b, scale, true);
      return out;
    }
    case 'singles': {
      const o = noBorder(toOptions(f, b, item.afterLabel));
      const cells = [item.pair.before, item.pair.after];
      const i = part === 'after' ? 1 : 0;
      const M = scaleM(cellMatrix(cells, i, item.pair.angle, k.rule, k.CW, k.CH, item.pair.part), scale);
      const c = renderSide(cells[i], M, W, H, cellXfer(cells, i, b.colorMatch), o, i ? o.afterLabel : o.beforeLabel ?? 'BEFORE', k.rule);
      g.drawImage(c, 0, 0);
      drawGrid(g, 0, 0, 1, 1, W, H, 0, f.border, scale);
      return out;
    }
    case 'single': {
      const o = noBorder(toOptions(f, b, item.label));
      const M = scaleM(cellMatrix([item.side], 0, item.angle, k.rule, k.CW, k.CH), scale);
      g.drawImage(renderSide(item.side, M, W, H, null, o, o.afterLabel, k.rule), 0, 0);
      drawGrid(g, 0, 0, 1, 1, W, H, 0, f.border, scale);
      return out;
    }
    case 'sheet': {
      const o = noBorder({ ...toOptions(f, b, ''), labels: item.showLabels });
      const labels = item.labels.map((l) => wordOf(f.labelWord, l));
      drawCells(g, 0, 0, item.cells, labels, item.cols, item.rows, k.CW, k.CH, k.rule, item.angle, null, f, o, b, scale, false);
      return out;
    }
    case 'stack': {
      const geo = stackRowsGeom(item, f);
      if (f.divider.gap > 0 && f.bg !== 'transparent') {
        g.fillStyle = f.divider.color;
        g.fillRect(0, 0, W, H);
      }
      item.rows.forEach((r, i) => {
        const kk = cellsOf(item, f, i);
        const o = noBorder(toOptions(f, b, r.afterLabel));
        const p = r.pair;
        drawCells(g, 0, Math.round(geo[i].y * scale), [p.before, p.after], [o.beforeLabel ?? 'BEFORE', o.afterLabel], 2, 1, kk.CW, kk.CH, kk.rule, p.angle, p.part, f, o, b, scale, true);
      });
      return out;
    }
    case 'reel': {
      // 背景: 術後の写真を全面に。上に小さい比較ペア
      const o = noBorder(toOptions(f, b, item.afterLabel));
      const p = item.pair;
      const M = scaleM(cellMatrix([p.after], 0, p.angle, 'lr', C.w, C.h), scale);
      g.drawImage(renderSide(p.after, M, W, H, null, { ...o, labels: false }, '', 'lr'), 0, 0);
      if (item.inset) {
        const r = reelInset(f);
        const kk = cellsOf(item, f, 1);
        const x = Math.round(r.x * scale), y = Math.round(r.y * scale);
        // 小窓のまわりに白い縁
        const e = Math.max(2, Math.round(6 * scale));
        g.fillStyle = '#ffffff';
        g.fillRect(x - e, y - e, Math.round(r.w * scale) + e * 2 + Math.round(f.divider.gap * scale), Math.round(r.h * scale) + e * 2);
        drawCells(g, x, y, [p.before, p.after], [o.beforeLabel ?? 'BEFORE', o.afterLabel], 2, 1, kk.CW, kk.CH, kk.rule, p.angle, p.part, f, o, b, scale, true);
      }
      return out;
    }
    case 'multi': {
      if (f.bg !== 'transparent') {
        g.fillStyle = f.divider.gap > 0 ? f.divider.color : '#000';
        g.fillRect(0, 0, W, H);
      }
      const n = item.entries.length;
      const cols = Math.max(1, Math.min(item.cols, n));
      const rows = Math.max(1, Math.ceil(n / cols));
      const gap = f.divider.gap * scale;
      const cw = (W - gap * (cols - 1)) / cols, chh = (H - gap * (rows - 1)) / rows;
      const capH = item.entries.some((e) => e.caption.trim()) ? Math.min(chh * 0.16, cw * 0.12) : 0;
      item.entries.forEach((e, i) => {
        const x = (i % cols) * (cw + gap), y = Math.floor(i / cols) * (chh + gap);
        const ih = chh - capH;
        const s = Math.min(cw / e.img.width, ih / e.img.height);
        const iw = e.img.width * s, ihh = e.img.height * s;
        g.drawImage(e.img, x + (cw - iw) / 2, y + (ih - ihh) / 2, iw, ihh);
        if (capH && e.caption.trim()) {
          const fs = capH * 0.42;
          g.font = `600 ${fs}px "Hiragino Sans", "Helvetica Neue", sans-serif`;
          g.fillStyle = f.label.color === '#111111' ? '#111111' : f.divider.gap > 0 ? '#222222' : '#ffffff';
          g.textAlign = 'center';
          g.textBaseline = 'middle';
          g.fillText(e.caption, x + cw / 2, y + ih + capH / 2, cw * 0.94);
        }
        drawGrid(g, x, y, 1, 1, cw, ih, 0, f.border, scale);
      });
      g.textAlign = 'left';
      g.textBaseline = 'alphabetic';
      return out;
    }
  }
}

/** 文字を折り返さずに縮めて収める */
const fitFont = (g: CanvasRenderingContext2D, text: string, maxW: number, fs: number, font: string, weight = 600) => {
  let s = fs;
  g.font = `${weight} ${s}px ${font}`;
  while (s > 8 && g.measureText(text).width > maxW) {
    s *= 0.92;
    g.font = `${weight} ${s}px ${font}`;
  }
  return s;
};

/** 見出し（写真の上） */
function drawHeading(g: CanvasRenderingContext2D, f: FinishSettings, W: number, H: number, topH: number, scale: number) {
  const hd = f.heading;
  const lines = hd.lines.map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return;
  const base = (Math.min(W, H) * hd.size) / 100;
  const m = Math.min(W, H) * 0.045;
  const sizes = hd.lines.map((_, i) => base * (i === 1 ? 1.3 : 1));
  const colorOf = (i: number) => hd.colors[i] ?? hd.colors[0] ?? '#ffffff';
  if (hd.style === 'vertical') {
    // 縦書き: 1行目を右、2行目を左に（右から左へ読む）
    let x = m + base * 0.9 * (hd.lines.length - 1) + sizes[sizes.length - 1] * 0.2;
    hd.lines.forEach((line, i) => {
      const t = line.trim();
      if (!t) return;
      const fs = sizes[i];
      g.font = `600 ${fs}px ${hd.font}`;
      g.fillStyle = colorOf(i);
      g.textAlign = 'center';
      g.textBaseline = 'top';
      g.shadowColor = 'rgba(0,0,0,.45)';
      g.shadowBlur = hd.band ? 0 : fs * 0.2;
      const step = fs * 1.08;
      const maxN = Math.floor((H - topH - m * 2) / step);
      [...t].slice(0, maxN).forEach((ch, j) => g.fillText(ch, m + fs / 2 + (hd.lines.length - 1 - i) * base * 1.6, topH + m + j * step));
      x -= base * 1.6;
    });
    g.shadowBlur = 0;
    return;
  }
  const totalH = lines.reduce((v, _, i) => v + sizes[i] * 1.25, 0);
  let y: number;
  if (hd.band) {
    y = (topH - totalH) / 2;
  } else if (hd.style === 'box') {
    const bw = W * 0.82, bh = totalH + m * 1.2;
    const bx = (W - bw) / 2, by = m * 1.6;
    g.fillStyle = hd.bandColor;
    g.shadowColor = 'rgba(0,0,0,.25)';
    g.shadowBlur = m * 0.4;
    roundRect(g, bx, by, bw, bh, m * 0.5);
    g.fill();
    g.shadowBlur = 0;
    y = by + m * 0.6;
  } else y = m;
  hd.lines.forEach((line, i) => {
    const t = line.trim();
    if (!t) return;
    const fs = fitFont(g, t, W * (hd.style === 'box' ? 0.74 : 0.9), sizes[i], hd.font);
    g.fillStyle = colorOf(i);
    g.textAlign = 'center';
    g.textBaseline = 'top';
    g.shadowColor = 'rgba(0,0,0,.5)';
    g.shadowBlur = hd.band || hd.style === 'box' ? 0 : fs * 0.22;
    g.fillText(t, W / 2, y + (sizes[i] * 1.25 - fs) / 2);
    y += sizes[i] * 1.25;
  });
  g.shadowBlur = 0;
  void scale;
}

/** 角丸タグ（写真の下側に、行を折り返して中央ぞろえ）。戻り値はタグが占める高さ */
function drawTags(g: CanvasRenderingContext2D, f: FinishSettings, W: number, bottom: number, scale: number, measureOnly = false) {
  const items = f.tags.items.map((t) => t.trim()).filter(Boolean);
  if (!items.length) return 0;
  const fs = (Math.min(W, bottom) * f.tags.size) / 100;
  const font = `500 ${fs}px "Hiragino Sans", "Helvetica Neue", sans-serif`;
  g.font = font;
  const ph = fs * 1.9, padX = fs * 0.9, gapX = fs * 0.5, gapY = fs * 0.45, m = Math.min(W, bottom) * 0.035;
  const maxW = W - m * 2;
  const rows: { t: string; w: number }[][] = [[]];
  let rw = 0;
  for (const t of items) {
    const w = Math.min(maxW, g.measureText(t).width + padX * 2);
    if (rows.at(-1)!.length && rw + gapX + w > maxW) (rows.push([]), (rw = 0));
    rw += (rows.at(-1)!.length ? gapX : 0) + w;
    rows.at(-1)!.push({ t, w });
  }
  const total = rows.length * ph + (rows.length - 1) * gapY + m;
  if (measureOnly) return total;
  let y = bottom - total;
  for (const row of rows) {
    const rwid = row.reduce((v, x) => v + x.w, 0) + gapX * (row.length - 1);
    let x = (W - rwid) / 2;
    for (const it of row) {
      roundRect(g, x, y, it.w, ph, ph / 2);
      if (f.tags.style === 'fill') {
        g.fillStyle = f.tags.color;
        g.fill();
        g.fillStyle = isLight(f.tags.color) ? '#111111' : '#ffffff';
      } else {
        g.fillStyle = 'rgba(0,0,0,.35)';
        g.fill();
        g.strokeStyle = f.tags.color;
        g.lineWidth = Math.max(1, fs * 0.08);
        g.stroke();
        g.fillStyle = f.tags.color;
      }
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = font;
      g.fillText(it.t, x + it.w / 2, y + ph / 2, it.w - padX);
      x += it.w + gapX;
    }
    y += ph + gapY;
  }
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  void scale;
  return total;
}
const isLight = (c: string) => {
  const m = c.match(/^#?([0-9a-f]{6})$/i);
  if (!m) return false;
  const n = parseInt(m[1], 16);
  return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 160;
};

/** 医師の宣材写真（丸）と名前 */
function drawDoctor(g: CanvasRenderingContext2D, d: DoctorBadge, place: 'bl' | 'br', W: number, bottom: number) {
  const m = Math.min(W, bottom) * 0.045;
  const D = Math.min(W, bottom) * 0.2;
  const right = place === 'br';
  const cx = right ? W - m - D / 2 : m + D / 2;
  const cy = bottom - m - D / 2;
  // 宣材写真がないときは、丸を描かずに名前だけ
  const hasImg = !!d.img;
  if (hasImg) {
    g.save();
    g.beginPath();
    g.arc(cx, cy, D / 2, 0, Math.PI * 2);
    g.closePath();
    g.fillStyle = '#ffffff';
    g.fill();
    if (d.img) {
      g.clip();
      const iw = (d.img as HTMLImageElement).width || D, ih = (d.img as HTMLImageElement).height || D;
      const s = Math.max(D / iw, D / ih);
      g.drawImage(d.img, cx - (iw * s) / 2, cy - (ih * s) / 2, iw * s, ih * s);
    }
    g.restore();
    g.strokeStyle = '#ffffff';
    g.lineWidth = Math.max(2, D * 0.025);
    g.beginPath();
    g.arc(cx, cy, D / 2, 0, Math.PI * 2);
    g.stroke();
  }
  // 名前（写真の横）
  const tx = hasImg ? (right ? cx - D / 2 - m * 0.5 : cx + D / 2 + m * 0.5) : right ? W - m : m;
  g.textAlign = right ? 'right' : 'left';
  g.shadowColor = 'rgba(0,0,0,.55)';
  g.shadowBlur = D * 0.06;
  g.fillStyle = '#ffffff';
  const nfs = D * 0.2;
  if (d.title) {
    g.font = `500 ${nfs * 0.62}px "Hiragino Sans", "Helvetica Neue", sans-serif`;
    g.textBaseline = 'bottom';
    g.fillText(d.title, tx, cy - nfs * 0.1, W * 0.6);
  }
  g.font = `700 ${nfs}px "Hiragino Sans", "Helvetica Neue", sans-serif`;
  g.textBaseline = d.title ? 'top' : 'middle';
  g.fillText(d.name, tx, d.title ? cy + nfs * 0.05 : cy, W * 0.6);
  g.shadowBlur = 0;
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
}

/** 帯・見出し・ロゴ・タグ・医師・文字を重ねて、1枚の画像に仕上げる */
function decorate(content: HTMLCanvasElement, item: Item, f: FinishSettings, b: Base, scale: number): HTMLCanvasElement {
  const W = Math.round(f.size.w * scale), H = Math.round(f.size.h * scale);
  const out = document.createElement('canvas');
  out.width = W;
  out.height = H;
  const g = out.getContext('2d')!;
  const C = contentSize(f);
  const topH = Math.round(C.topH * scale);
  const bandH = Math.round(C.bandH * scale);
  if (f.bg !== 'transparent') {
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
  }
  if (topH) {
    g.fillStyle = f.heading.bandColor;
    g.fillRect(0, 0, W, topH);
  }
  g.drawImage(content, 0, topH);
  if (bandH) {
    g.fillStyle = f.band.color;
    g.fillRect(0, H - bandH, W, bandH);
  }
  const bottom = H - bandH; // 写真の下端
  // 見出し
  drawHeading(g, f, W, H, topH, scale);
  // タグ（写真の下側）
  const tagsH = drawTags(g, f, W, bottom, scale);
  // 医師
  if (f.doctor.on && b.doctor) drawDoctor(g, b.doctor, f.doctor.place, W, bottom - tagsH);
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
      // 医師の宣材と同じ側（と下中央）は、宣材の上に置く
      const docH = f.doctor.on && b.doctor ? Math.min(W, bottom - tagsH) * 0.245 : 0;
      const low = bottom - tagsH;
      const lowFor = (pl: Place) => (docH && (pl === 'bc' || pl === f.doctor.place) ? low - docH : low);
      // 境目: 左右並びは写真の境目の下、上下並びは境目の中央
      const tb = item.kind === 'pair' && item.layout === 'tb';
      const at: Record<Exclude<Place, 'tile'>, [number, number]> = {
        tl: [m, topH + m],
        tr: [W - lw - m, topH + m],
        bl: [m, lowFor('bl') - lh - m],
        br: [W - lw - m, lowFor('br') - lh - m],
        c: [(W - lw) / 2, topH + (bottom - topH - lh) / 2],
        bc: [(W - lw) / 2, lowFor('bc') - lh - m],
        seam: tb ? [(W - lw) / 2, topH + (bottom - topH - lh) / 2] : [(W - lw) / 2, lowFor('bc') - lh - m],
      };
      if (f.logo.place === 'tile') {
        g.globalAlpha = f.logo.opacity * 0.25;
        const sx = lw * 2.2, sy = lh * 3;
        for (let y = -lh; y < H; y += sy) for (let x = (Math.round(y / sy) % 2) * (sx / 2) - lw; x < W; x += sx) g.drawImage(t, x, y, lw, lh);
      } else {
        const [x, y] = at[f.logo.place] ?? at.br;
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
    const pos = tx.pos;
    g.textAlign = pos === 'top' || pos === 'bottom' ? 'center' : pos.endsWith('r') ? 'right' : 'left';
    g.textBaseline = pos === 'top' || pos.startsWith('t') ? 'top' : 'bottom';
    const x = g.textAlign === 'center' ? W / 2 : g.textAlign === 'right' ? W - m : m;
    const y = g.textBaseline === 'top' ? topH + m : bottom - m;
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
    return (['before', 'after'] as const).map((p) => decorate(renderContent(item, f, b, scale, p), item, f, b, scale));
  return [decorate(renderContent(item, f, b, scale), item, f, b, scale)];
}

/** ストック用: 写真の部分（表記込み）だけを、幅 w px で描く */
export function renderStock(item: Item, f: FinishSettings, b: Base, w = 1080): HTMLCanvasElement {
  const C = contentSize(f);
  return renderContent(item, f, b, w / C.w);
}
