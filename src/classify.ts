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
  /** 解析・プレビューに使った画像（Dropbox からは縮小版） */
  file: File;
  /** 書き出し用に元サイズを取ってくる（Dropbox のみ。なければ file を使う） */
  fetchFull?: () => Promise<File>;
  /** 解析・プレビュー用の縮小画像（長辺 1600px）。解析の座標はこの画像が基準 */
  photo: HTMLCanvasElement;
  /** 横倒し・逆さまを起こすために時計回りに回した角度（photo・full とも回した後の画像） */
  rot?: 0 | 90 | 180 | 270;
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

/** 同じ側（左向き／右向き）か、正面・あおりのどちらか */
function group(a: Angle) {
  if (a === 'front' || a === 'aori') return a;
  return a.endsWith('L') ? 'L' : 'R';
}

/**
 * 角度ごとにペアを作る。
 * 術後の写真の角度を基準に、術前は「同じ側」の写真の中から向き（yaw・pitch）が一番近いものを選ぶ。
 * 術前の分類（斜めか横か）が多少ずれていても、向きが近い写真同士で組み合わさる。
 * 同じ術前写真を2つの角度で使い回さない（ほかに候補がない場合を除く）。
 */
export function makePairs(before: Shot[], after: Shot[]): Pair[] {
  type Opt = { angle: Angle; b: Shot; a: Shot; d: number };
  const opts: Opt[] = [];
  for (const a of after) {
    for (const b of before) {
      if (group(b.angle) !== group(a.angle)) continue;
      opts.push({ angle: a.angle, b, a, d: poseDistance(b, a) });
    }
  }
  opts.sort((x, y) => x.d - y.d);
  const chosen = new Map<Angle, Opt>();
  const usedB = new Set<Shot>();
  for (const o of opts) if (!chosen.has(o.angle) && !usedB.has(o.b)) (chosen.set(o.angle, o), usedB.add(o.b));
  for (const o of opts) if (!chosen.has(o.angle)) chosen.set(o.angle, o);
  return ANGLES.filter((g) => chosen.has(g)).map((g) => {
    const o = chosen.get(g)!;
    const side = group(g);
    return {
      angle: g,
      before: o.b,
      after: o.a,
      beforeCands: before.filter((s) => group(s.angle) === side).sort((x, y) => poseDistance(x, o.a) - poseDistance(y, o.a)),
      afterCands: after.filter((s) => s.angle === g),
    };
  });
}
