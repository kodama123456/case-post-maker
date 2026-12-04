/**
 * 角度の自動分類と、術前・術後のペア提案。
 * しきい値はテスト写真で調整する（settings で変えられるようにはしない。まずは固定値で検証）。
 */
import type { Analysis } from './detect';

export type Angle = 'front' | 'aori' | 'obliqueL' | 'obliqueR' | 'profileL' | 'profileR';

export const ANGLES: Angle[] = ['front', 'obliqueL', 'obliqueR', 'profileL', 'profileR', 'aori'];
export const ANGLE_LABEL: Record<Angle, string> = {
  front: '正面',
  aori: 'あおり',
  obliqueL: '斜め（左向き）',
  obliqueR: '斜め（右向き）',
  profileL: '横（左向き）',
  profileR: '横（右向き）',
};

/** 配置ルール用の大分類（MonitorCollage の Kind と同じ） */
export function kindOf(a: Angle): 'front' | 'oblique' | 'aori' | 'profile' {
  if (a === 'front' || a === 'aori') return a;
  return a.startsWith('oblique') ? 'oblique' : 'profile';
}

export const TH = {
  /** これ未満の横向きは正面 */
  front: 12,
  /** これ以上の横向きは横顔 */
  profile: 55,
  /** pitch がこれ以下（下から見上げる角度）ならあおり。テスト写真: あおり −33〜−48°、正面 +4〜+6° */
  aori: -15,
};

export function classify(a: Analysis): Angle {
  const side = a.yaw < 0 ? 'L' : 'R';
  // 顔ランドマークが取れない = ほぼ真横
  if (a.poseSource !== 'matrix') return a.poseSource === 'keypoints' ? (`profile${side}` as Angle) : 'front';
  const y = Math.abs(a.yaw);
  if (y >= TH.profile) return `profile${side}` as Angle;
  if (y >= TH.front) return `oblique${side}` as Angle;
  if (a.pitch <= TH.aori) return 'aori';
  return 'front';
}

export interface Shot {
  id: string;
  name: string;
  file: File;
  /** 解析・プレビュー用の縮小画像（長辺 1600px）。解析の座標はこの画像が基準 */
  photo: HTMLCanvasElement;
  /** 書き出し用の高解像度画像（選ばれたペアだけ読み込む） */
  full?: HTMLCanvasElement;
  a: Analysis;
  angle: Angle;
}

/** 2枚の向きの近さ（小さいほど近い） */
export function poseDistance(p: Shot, q: Shot) {
  return Math.abs(p.a.yaw - q.a.yaw) + Math.abs(p.a.pitch - q.a.pitch) * 0.7;
}

export interface Pair {
  angle: Angle;
  before: Shot;
  after: Shot;
  /** 同じ角度の候補（選び直し用） */
  beforeCands: Shot[];
  afterCands: Shot[];
}

/** 角度ごとに、向きが一番近い術前・術後の組み合わせを選ぶ */
export function makePairs(before: Shot[], after: Shot[]): Pair[] {
  const pairs: Pair[] = [];
  for (const angle of ANGLES) {
    const bs = before.filter((s) => s.angle === angle);
    const as = after.filter((s) => s.angle === angle);
    if (!bs.length || !as.length) continue;
    let best: [Shot, Shot] = [bs[0], as[0]];
    let bestD = Infinity;
    for (const b of bs) {
      for (const x of as) {
        const d = poseDistance(b, x);
        if (d < bestD) {
          bestD = d;
          best = [b, x];
        }
      }
    }
    pairs.push({ angle, before: best[0], after: best[1], beforeCands: bs, afterCands: as });
  }
  return pairs;
}
