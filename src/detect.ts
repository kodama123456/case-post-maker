/**
 * 写真の解析（すべて端末内で実行）。
 * 技術検証 tools/validation/detect.py と同じ考え方:
 *  - 顔検出: 顔の位置（全角度で安定）
 *  - 顔ランドマーク: 目の輪郭・顎先（横顔は取れないことがある）
 *  - 顔検出の目の点: 目のおおよその位置（横顔の予備）
 *  - 人物領域: 頭頂部の推定と、背景を真っ黒にするためのマスク
 */
import {
  FaceDetector,
  FaceLandmarker,
  FilesetResolver,
  ImageSegmenter,
} from '@mediapipe/tasks-vision';

export interface Ellipse {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

export interface SkinStats {
  L: number; a: number; b: number;
  sL: number; sa: number; sb: number;
  n: number;
}

/** sRGB(0〜255) → Lab */
const LIN = new Float32Array(256).map((_, v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
});
const fLab = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
export function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  const R = LIN[r], G = LIN[g], B = LIN[b];
  const x = fLab((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047);
  const y = fLab(0.2126 * R + 0.7152 * G + 0.0722 * B);
  const z = fLab((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

export interface Analysis {
  /** 元写真（縮小済み）のサイズ */
  w: number;
  h: number;
  faceFound: boolean;
  /** 頭頂部・顎先の y、頭の横中心 x（元写真の座標） */
  top: number;
  chin: number;
  cx: number;
  /** 顔の枠の幅（ぼかし追加時の大きさの目安） */
  faceW: number;
  /** 自動で求めた目元ぼかし（元写真の座標） */
  eyes: Ellipse[];
  /** 目の位置を予備手段で推定した／顔が見つからない → 「要確認」 */
  needsCheck: boolean;
  /** 人物領域マスク（解析解像度）。広げてぼかし済み 0〜255 */
  mask: Uint8ClampedArray;
  /** 人物らしさ（解析モデルの確からしさ 0〜255、広げていない）。背景透過の基準 */
  conf: Uint8ClampedArray;
  maskW: number;
  maskH: number;
  /** 黒幕の明るさ（これ以下を真っ黒にする） */
  blackPoint: number;
  /** 顔の向き（度）。yaw: 右向き（ファイル名の _R）で＋、pitch: あおり（下から撮影）で−、正面は＋5°前後 */
  yaw: number;
  pitch: number;
  /** 向きの求め方: matrix=顔ランドマークの姿勢 / keypoints=顔検出の点から推定 / none */
  poseSource: 'matrix' | 'keypoints' | 'none';
  /** 顔の枠（元写真の座標） */
  box: { x: number; y: number; w: number; h: number };
  /** 頭の横幅（目の高さまでの人物領域の幅、元写真の座標）。枠からはみ出さないための目安 */
  headW: number;
  /** 顔ランドマーク 478点（x0,y0,x1,y1,…、元写真の座標）。取れなければ null */
  lm: Float32Array | null;
  /** 顔検出の6点（右目・左目・鼻先・口・右耳・左耳、元写真の座標） */
  kp: { x: number; y: number }[];
  /** 肌の色（Lab の平均と標準偏差）。色合わせの基準 */
  skin: SkinStats;
}

let tasks: {
  face: FaceDetector;
  lm: FaceLandmarker;
  seg: ImageSegmenter;
} | null = null;

/**
 * 解析モデルの置き場所。
 * GitHub Pages は日本からの配信が遅いことがあるため、高速な配信元（Google / unpkg）を優先し、
 * 失敗したときはアプリと同じ場所（GitHub Pages）から読み込む。
 * ※ 読み込むのはモデル（プログラム）だけ。写真はどこにも送信しない。
 */
const MP_VERSION = '1.2.2';
const GCS = 'https://storage.googleapis.com/mediapipe-models/';
export function modelSources(base: string) {
  return [
    {
      wasm: `https://unpkg.com/@mediapipe/tasks-vision@${MP_VERSION}/wasm`,
      model: {
        face: GCS + 'face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite',
        lm: GCS + 'face_landmarker/face_landmarker/float16/1/face_landmarker.task',
        seg: GCS + 'image_segmenter/selfie_segmenter/float16/1/selfie_segmenter.tflite',
      },
    },
    {
      wasm: base + 'wasm',
      model: {
        face: base + 'models/blaze_face_short_range.tflite',
        lm: base + 'models/face_landmarker.task',
        seg: base + 'models/selfie_segmenter.tflite',
      },
    },
  ];
}

export type ModelSource = ReturnType<typeof modelSources>[number];

/** 読み込みに使った配信元を返す（オフライン保存に使う） */
export async function loadModels(base: string): Promise<ModelSource | null> {
  if (tasks) return null;
  let lastErr: unknown;
  for (const src of modelSources(base)) {
    try {
      tasks = await createTasks(src.wasm, src.model);
      return src;
    } catch (e) {
      console.warn('モデルの読み込みに失敗。別の配信元を試します', src.wasm, e);
      lastErr = e;
    }
  }
  throw lastErr;
}

async function createTasks(wasm: string, m: { face: string; lm: string; seg: string }) {
  const fileset = await FilesetResolver.forVisionTasks(wasm);
  const opt = (path: string) => ({ modelAssetPath: path, delegate: 'CPU' as const });
  const [face, lm, seg] = await Promise.all([
    FaceDetector.createFromOptions(fileset, {
      baseOptions: opt(m.face),
      minDetectionConfidence: 0.3,
    }),
    FaceLandmarker.createFromOptions(fileset, {
      baseOptions: opt(m.lm),
      numFaces: 1,
      minFaceDetectionConfidence: 0.3,
      minFacePresenceConfidence: 0.3,
      outputFacialTransformationMatrixes: true,
    }),
    ImageSegmenter.createFromOptions(fileset, {
      baseOptions: opt(m.seg),
      outputConfidenceMasks: true,
      outputCategoryMask: false,
    }),
  ]);
  return { face, lm, seg };
}

const EYE_A = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246];
const EYE_B = [362, 382, 381, 380, 374, 373, 390, 249, 263, 466, 388, 387, 386, 385, 384, 398];
const CHIN = 152;
const ANALYSIS_MAX = 1024;

/** 時計回りに deg 度回した画像 */
export function rotated(src: HTMLCanvasElement | HTMLImageElement, deg: 0 | 90 | 180 | 270, max = Infinity): HTMLCanvasElement {
  const sw = 'naturalWidth' in src ? src.naturalWidth : src.width;
  const sh = 'naturalHeight' in src ? src.naturalHeight : src.height;
  const k = Math.min(1, max / Math.max(sw, sh));
  const w = Math.round(sw * k), h = Math.round(sh * k);
  const c = document.createElement('canvas');
  const side = deg === 90 || deg === 270;
  c.width = side ? h : w;
  c.height = side ? w : h;
  const g = c.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.translate(c.width / 2, c.height / 2);
  g.rotate((deg * Math.PI) / 180);
  g.drawImage(src, -w / 2, -h / 2, w, h);
  return c;
}

/**
 * 写真の中身が横倒し・逆さま（カメラを縦にして撮ったのに向きの情報がない等）かを調べ、
 * 顔がまっすぐ立つように時計回りに回す角度を返す。撮影データの縦横（向きの情報）とは関係なく、写っている顔で決める。
 * 顔ランドマークが取れて目が水平に近い向きを最優先。取れない向き（横顔など）は顔検出の確からしさで比べ、
 * 元の向きより明らかに確かなときだけ回す。
 */
export function uprightRotation(src: HTMLCanvasElement): 0 | 90 | 180 | 270 {
  if (!tasks) throw new Error('models not loaded');
  const probe = (deg: 0 | 90 | 180 | 270) => {
    const c = rotated(src, deg, 640);
    const fd = tasks!.face.detect(c).detections[0];
    const score = fd?.categories?.[0]?.score ?? 0;
    const fl = tasks!.lm.detect(c).faceLandmarks[0];
    let level = false;
    if (fl) {
      const l = fl[33], r = fl[263];
      const roll = (Math.atan2((r.y - l.y) * c.height, (r.x - l.x) * c.width) * 180) / Math.PI;
      // 目尻どうしを結ぶ線が水平に近い（左右どちら向きでも ±45° 以内）
      level = Math.abs(roll) < 45 || Math.abs(roll) > 135;
      // 鼻が目より下にある（逆さまではない）
      if (level) level = fl[1].y > (l.y + r.y) / 2;
    }
    return { deg, score, level };
  };
  const p0 = probe(0);
  // まっすぐ写っている顔は顔検出の確からしさが高い。高ければほかの向きは調べない
  if (p0.level && p0.score >= 0.9) return 0;
  const rest = ([90, 270, 180] as const).map(probe);
  // 逆さまの顔でも、ランドマークは「まっすぐの顔」として取れてしまうことがあるので、確からしさで比べる
  const lv = rest.filter((p) => p.level).sort((a, b) => b.score - a.score)[0];
  if (lv && lv.score > 0.5 && (!p0.level || lv.score > p0.score + 0.08)) return lv.deg;
  if (p0.level) return 0;
  const best = rest.sort((a, b) => b.score - a.score)[0];
  return best.score > p0.score + 0.15 ? best.deg : 0;
}

/** src: 縮小済みの元写真（キャンバス） */
export function analyze(src: HTMLCanvasElement): Analysis {
  if (!tasks) throw new Error('models not loaded');
  const W = src.width;
  const H = src.height;
  const k = Math.min(1, ANALYSIS_MAX / Math.max(W, H));
  const aw = Math.round(W * k);
  const ah = Math.round(H * k);
  const small = document.createElement('canvas');
  small.width = aw;
  small.height = ah;
  small.getContext('2d')!.drawImage(src, 0, 0, aw, ah);
  const up = 1 / k; // 解析座標 → 元写真座標

  // 人物領域
  const segRes = tasks.seg.segment(small);
  const conf = segRes.confidenceMasks![0].getAsFloat32Array();
  const raw = new Uint8Array(aw * ah);
  const confB = new Uint8ClampedArray(aw * ah);
  for (let i = 0; i < raw.length; i++) {
    raw[i] = conf[i] > 0.5 ? 1 : 0;
    confB[i] = conf[i] * 255;
  }
  segRes.close();

  // 黒幕の明るさ（背景の 99 パーセンタイル + 4）
  const px = small.getContext('2d')!.getImageData(0, 0, aw, ah).data;
  const hist = new Uint32Array(256);
  let nbg = 0;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i]) continue;
    const l = Math.round(0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]);
    hist[l]++;
    nbg++;
  }
  let acc = 0;
  let p99 = 20;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= nbg * 0.99) {
      p99 = v;
      break;
    }
  }
  const blackPoint = Math.min(45, Math.max(8, p99 + 4));

  // 顔
  const fd = tasks.face.detect(small).detections[0];
  const lmRes = tasks.lm.detect(small);
  let fl = lmRes.faceLandmarks[0];
  let mtx = lmRes.facialTransformationMatrixes?.[0]?.data;
  // 横顔などで顔が小さく写っていると、写真全体からは顔ランドマークが取れないことがある。
  // 顔検出の枠のまわりを切り出して大きくし、もう一度試す（取れれば横顔も正面と同じ精度で大きさ・位置をそろえられる）
  if (!fl && fd?.boundingBox) {
    const b = fd.boundingBox;
    const s = Math.max(b.width, b.height) * 2.4;
    const cx0 = Math.max(0, b.originX + b.width / 2 - s / 2);
    const cy0 = Math.max(0, b.originY + b.height / 2 - s / 2);
    const cw = Math.min(aw - cx0, s), ch = Math.min(ah - cy0, s);
    const kk = 512 / Math.max(cw, ch);
    const crop = document.createElement('canvas');
    crop.width = Math.round(cw * kk);
    crop.height = Math.round(ch * kk);
    crop.getContext('2d')!.drawImage(small, cx0, cy0, cw, ch, 0, 0, crop.width, crop.height);
    const r2 = tasks.lm.detect(crop);
    if (r2.faceLandmarks[0]) {
      fl = r2.faceLandmarks[0].map((q) => ({ ...q, x: (cx0 + q.x * cw) / aw, y: (cy0 + q.y * ch) / ah }));
      mtx = r2.facialTransformationMatrixes?.[0]?.data;
    }
  }

  let fx: number, fy: number, fw: number, fh: number;
  const faceFound = !!fd?.boundingBox;
  if (fd?.boundingBox) {
    ({ originX: fx, originY: fy, width: fw, height: fh } = fd.boundingBox);
  } else {
    // 顔が見つからない: 中央に仮の枠（「要確認」）
    fw = aw * 0.25;
    fh = ah * 0.35;
    fx = (aw - fw) / 2;
    fy = ah * 0.25;
  }

  // 顎先: ランドマーク → 無ければ顔枠の下端
  const chin = fl ? fl[CHIN].y * ah : fy + fh;

  // 頭頂部: 顔の横幅付近で人物領域が始まる高さ
  const x0 = Math.max(0, Math.floor(fx - fw * 0.3));
  const x1 = Math.min(aw, Math.ceil(fx + fw * 1.3));
  let top = fy - fh * 0.5;
  outer: for (let y = 0; y < ah; y++) {
    for (let x = x0; x < x1; x++) {
      if (raw[y * aw + x]) {
        top = y;
        break outer;
      }
    }
  }
  // 頭の横中心: 頭頂〜目の高さの人物領域の左右の中央
  const eyeY = Math.floor(fy + fh * 0.35);
  let minX = aw;
  let maxX = -1;
  for (let y = Math.max(0, Math.floor(top)); y < Math.min(ah, eyeY); y++) {
    for (let x = 0; x < aw; x++) {
      if (raw[y * aw + x]) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
  }
  const cx = maxX >= 0 ? (minX + maxX) / 2 : fx + fw / 2;

  // 目元ぼかし
  const eyes: Ellipse[] = [];
  let needsCheck = !faceFound;
  if (fl) {
    for (const idx of [EYE_A, EYE_B]) {
      let ex0 = Infinity, ey0 = Infinity, ex1 = -Infinity, ey1 = -Infinity;
      for (const i of idx) {
        const x = fl[i].x * aw;
        const y = fl[i].y * ah;
        ex0 = Math.min(ex0, x); ex1 = Math.max(ex1, x);
        ey0 = Math.min(ey0, y); ey1 = Math.max(ey1, y);
      }
      const w = ex1 - ex0;
      if (w < 2) continue;
      eyes.push({
        cx: ((ex0 + ex1) / 2) * up,
        cy: ((ey0 + ey1) / 2) * up,
        // 目の形に合わせた横長の楕円（縦は横の約6割）
        rx: w * 0.8 * up,
        ry: w * 0.48 * up,
      });
    }
  } else if (fd && fd.keypoints.length >= 2) {
    // 横顔などで目の輪郭が取れない → 顔検出の目の点からおおよその位置（要確認）
    const ex = ((fd.keypoints[0].x + fd.keypoints[1].x) / 2) * aw;
    const ey = ((fd.keypoints[0].y + fd.keypoints[1].y) / 2) * ah - fh * 0.04;
    eyes.push({ cx: ex * up, cy: ey * up, rx: fw * 0.16 * up, ry: fw * 0.096 * up });
    needsCheck = true;
  } else {
    needsCheck = true;
  }

  // 顔の向き（姿勢行列から）。テスト写真: 正面 0°前後、斜め ±31〜35°、横顔 ±68°（取れない横顔は顔検出の点で推定）
  let yaw = 0, pitch = 0;
  let poseSource: Analysis['poseSource'] = 'none';
  if (fl && mtx && mtx.length >= 16) {
    const R = (r: number, c: number) => mtx[c * 4 + r];
    yaw = (Math.asin(Math.max(-1, Math.min(1, -R(2, 0)))) * 180) / Math.PI;
    pitch = (Math.atan2(R(2, 1), R(2, 2)) * 180) / Math.PI;
    poseSource = 'matrix';
  } else if (fd && fd.keypoints.length >= 6) {
    // 顔ランドマークが取れない（ほぼ真横）: 鼻先が顔の枠の中心からどれだけずれているか
    const nose = fd.keypoints[2].x * aw;
    const off = (nose - (fx + fw / 2)) / (fw / 2);
    yaw = Math.sign(off) * Math.max(60, Math.min(90, Math.abs(off) * 120));
    poseSource = 'keypoints';
  }

  // 肌の色: 顔の枠の中央下寄り（頬〜鼻）で、人物領域内の肌らしい画素の Lab 統計
  const acc6 = [0, 0, 0, 0, 0, 0];
  let sn = 0;
  const bx0 = Math.max(0, Math.floor(fx + fw * 0.2)), bx1 = Math.min(aw, Math.ceil(fx + fw * 0.8));
  const by0 = Math.max(0, Math.floor(fy + fh * 0.4)), by1 = Math.min(ah, Math.ceil(fy + fh * 0.85));
  for (let y = by0; y < by1; y++) {
    for (let x = bx0; x < bx1; x++) {
      const i = y * aw + x;
      if (!raw[i]) continue;
      const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      if (l < 45 || l > 245 || r < b) continue;
      const [L, A, B] = rgbToLab(r, g, b);
      acc6[0] += L; acc6[1] += A; acc6[2] += B;
      acc6[3] += L * L; acc6[4] += A * A; acc6[5] += B * B;
      sn++;
    }
  }
  const mean = (k: number) => (sn ? acc6[k] / sn : 0);
  const sd = (k: number) => (sn ? Math.sqrt(Math.max(1e-6, acc6[k + 3] / sn - mean(k) ** 2)) : 1);
  const skin: SkinStats = { L: mean(0), a: mean(1), b: mean(2), sL: sd(0), sa: sd(1), sb: sd(2), n: sn };

  return {
    w: W,
    h: H,
    faceFound,
    top: top * up,
    chin: chin * up,
    cx: cx * up,
    faceW: fw * up,
    eyes,
    needsCheck,
    mask: softenMask(raw, aw, ah),
    conf: confB,
    maskW: aw,
    maskH: ah,
    blackPoint,
    yaw,
    pitch,
    poseSource,
    box: { x: fx * up, y: fy * up, w: fw * up, h: fh * up },
    headW: (maxX >= 0 ? maxX - minX : fw * 1.3) * up,
    lm: fl ? Float32Array.from(fl.flatMap((q) => [q.x * aw * up, q.y * ah * up])) : null,
    kp: fd ? fd.keypoints.map((q) => ({ x: q.x * aw * up, y: q.y * ah * up })) : [],
    skin,
  };
}

/** 人物領域を少し広げてから、境目をなめらかにする（背景だけを確実に黒くするため） */
function softenMask(m: Uint8Array, w: number, h: number): Uint8ClampedArray {
  const r = Math.max(2, Math.round(Math.max(w, h) * 0.006)); // 広げる量
  const tmp = new Uint8Array(w * h);
  const dil = new Uint8Array(w * h);
  // 横方向の最大値
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let d = -r; d <= r && !v; d++) {
        const xx = x + d;
        if (xx >= 0 && xx < w && m[y * w + xx]) v = 1;
      }
      tmp[y * w + x] = v;
    }
  }
  // 縦方向の最大値
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let d = -r; d <= r && !v; d++) {
        const yy = y + d;
        if (yy >= 0 && yy < h && tmp[yy * w + x]) v = 1;
      }
      dil[y * w + x] = v;
    }
  }
  // ぼかし（箱型フィルタ×2）
  let a: Float32Array = Float32Array.from(dil, (v) => v * 255);
  const br = Math.max(2, Math.round(r * 1.5));
  for (let pass = 0; pass < 2; pass++) a = boxBlur(a, w, h, br);
  return Uint8ClampedArray.from(a);
}

function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const n = r * 2 + 1;
  for (let y = 0; y < h; y++) {
    let s = 0;
    for (let x = -r; x <= r; x++) s += src[y * w + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = s / n;
      s += src[y * w + Math.min(w - 1, x + r + 1)] - src[y * w + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = -r; y <= r; y++) s += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = s / n;
      s += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}
