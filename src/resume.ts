// 作業の続き（最近の患者の分だけ、この端末に保存する）
// 写真そのものは保存しない。どの撮影回のどの写真を選び、どう調整し、どう仕上げたかだけを残し、
// 再開するときは Dropbox から写真を読み直して当てはめる。Dropbox には何も書き込まない。
import type { Adjust, Layout, Part } from './render';
import type { Ellipse } from './detect';
import type { Angle } from './classify';
import type { FinishSettings, MakeKind } from './finish';
import type { Progress, PromptInput } from './prompt';

const KEY = 'aligne-work-v1';
/** 保存の形。形を変えたら上げる（古い形の保存は読まずに捨てる） */
const VERSION = 1;

/** 写真の指し方：撮影回の番号（読み込んだ順）と、その中のファイル名 */
export interface ShotRef {
  round: number;
  name: string;
}
export interface SideRec {
  shot: ShotRef;
  adj: Record<Layout, Adjust>;
  blurs: Ellipse[];
}
export interface Work {
  v: number;
  /** 患者フォルダの場所（保存の見出し） */
  path: string;
  at: string;
  /** 再開する画面 */
  screen: string;
  /** 読み込んだ撮影回（Dropbox のフォルダ名。この順で読み直す） */
  sessions: string[];
  kind: MakeKind;
  afterIdx: number;
  progress: Progress;
  blurOn: boolean;
  fin: FinishSettings;
  finFrom: string | null;
  finIdx: number;
  prompt: PromptInput;
  made: { kind: MakeKind; desc: string; at: string }[];
  pairs: {
    angle: Angle;
    use: boolean;
    layout: Layout;
    before: SideRec;
    after: SideRec;
    part?: Part | null;
    /** 2段組みの下段（部位アップ） */
    zoom?: { before: SideRec; after: SideRec; part: Part | null } | null;
  }[];
  /** 目的（投稿の比較ペア・部位アップなど）。古い保存データにはない */
  purpose?: string;
  partSel?: Part;
  stackMode?: 'zoom' | 'angles';
  singles: { side: SideRec; angle: Angle; round: number }[];
  sheet: { angle: Angle; picks: { round: number; side: SideRec }[]; cols: number; rows: number; showLabels: boolean; labels: string[] } | null;
  sheetSel: number;
}

function all(): Record<string, Work> {
  try {
    const o = JSON.parse(localStorage.getItem(KEY) || '{}');
    return o && typeof o === 'object' ? o : {};
  } catch {
    return {};
  }
}

export function loadWork(path: string): Work | null {
  const w = all()[path];
  return w && w.v === VERSION ? w : null;
}

/** 保存する。keep に入っていない患者（最近の患者から外れた人）の保存は消す */
export function saveWork(w: Omit<Work, 'v' | 'at'>, keep: string[]) {
  const o = all();
  const out: Record<string, Work> = {};
  for (const p of keep) if (o[p] && p !== w.path) out[p] = o[p];
  out[w.path] = { ...w, v: VERSION, at: new Date().toISOString() };
  try {
    localStorage.setItem(KEY, JSON.stringify(out));
  } catch {
    /* 保存できなくても作業は続けられる */
  }
  askPersist();
}

export function dropWork(path: string) {
  const o = all();
  if (!(path in o)) return;
  delete o[path];
  try {
    localStorage.setItem(KEY, JSON.stringify(o));
  } catch {
    /* noop */
  }
}

/** 端末の空きが少ないときにも消されにくくする（ブラウザが許せば。1回だけ頼む） */
let asked = false;
function askPersist() {
  if (asked) return;
  asked = true;
  void navigator.storage?.persist?.().catch(() => false);
}
