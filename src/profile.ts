/**
 * 院・医師の設定（端末ごとに保存）。
 * 院ごとに、表記の言葉づかい・ロゴの位置・投稿の最後に付ける文の型・ハッシュタグ・住所などを持つ。
 * 医師ごとに、名前・肩書き・宣材写真（この端末に縮小して保存）を持つ。
 */
import type { LabelWord, Place } from './finish';
import type { MasterRow } from './master';

export interface Clinic {
  id: string;
  name: string;
  /** Instagram のアカウント（@ から） */
  handle: string;
  /** 症例フォルダ名の先頭の院の欄（銀・池・新・心・福）。患者を開くとこの院に切り替わる */
  match: string;
  /** 表記の言葉づかい（空なら書き出しテンプレートのまま） */
  labelWord: LabelWord | '';
  /** 表記の形（空ならテンプレートのまま） */
  labelShape: 'text' | 'pill' | '';
  /** ロゴの位置（空ならテンプレートのまま） */
  logoPlace: Place | '';
  /** 投稿の最後に付ける文の型。{names} などを術式マスタの中身に置き換える */
  format: string;
  hashtags: string;
  /** 住所・予約の案内など */
  footer: string;
  /** Dropbox の症例写真フォルダ（例: 症例写真 や チーム/福岡/症例写真）。空なら自動で探す */
  root: string;
}
export interface Doctor {
  id: string;
  name: string;
  /** 肩書き（院長・形成外科専門医など） */
  title: string;
  clinicId: string;
  handle: string;
  /** 宣材写真（縮小した JPEG の data URL）。この端末にだけ保存する */
  photo: string;
}

export const DEFAULT_FORMAT = `【施術内容】
{names}
【費用】
{price}
【モニター価格】
{monitor}
【リスク・副作用】
{risk}
【ダウンタイム】
{downtime}
【担当医】
{doctor}

{footer}

{hashtags}`;
/** 型の中で使える置き換え */
export const PLACEHOLDERS: [string, string][] = [
  ['{names}', '術式の正式名'],
  ['{price}', '費用（通常価格）'],
  ['{monitor}', 'モニター価格'],
  ['{risk}', 'リスク・副作用'],
  ['{downtime}', 'ダウンタイム'],
  ['{doctor}', '担当医（名前・アカウント）'],
  ['{handle}', '院のアカウント'],
  ['{progress}', '経過（術後6ヶ月など）'],
  ['{footer}', '住所・案内'],
  ['{hashtags}', 'ハッシュタグ'],
];

const clinic = (id: string, name: string, handle: string, match: string, o: Partial<Clinic> = {}): Clinic => ({
  id,
  name,
  handle,
  match,
  labelWord: '',
  labelShape: '',
  logoPlace: '',
  format: DEFAULT_FORMAT,
  hashtags: '',
  footer: '',
  root: '',
  ...o,
});
const seedClinics = (): Clinic[] => [
  clinic('ginza', '銀座', 'zetith_official', '銀'),
  clinic('ikebukuro', '池袋', 'zetith_ikebukuro', '池'),
  clinic('shinjuku', '新宿', 'zetith_shinjuku', '新', { labelWord: 'enja', labelShape: 'pill' }),
  clinic('osaka', '大阪', 'zetithbeautyclinic_osaka', '心'),
  clinic('fukuoka', '福岡', 'zetithbeautyclinic_fukuoka', '福', { labelWord: 'jashort' }),
];

const CKEY = 'aligne-clinics-v1';
const DKEY = 'aligne-doctors-v1';
const AKEY = 'aligne-active-v1';

const read = <T>(k: string, d: () => T): T => {
  try {
    const raw = localStorage.getItem(k);
    if (raw) return JSON.parse(raw) as T;
  } catch {
    /* 読めなければ初期値 */
  }
  return d();
};
const write = (k: string, v: unknown) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
    return true;
  } catch {
    return false;
  }
};

/** 以前の初期値で銀座院に守屋先生のアカウントが入っていたのを、院のアカウントに直す（自分で書き換えた値はそのまま） */
const fixHandle = (c: Clinic): Clinic => (c.id === 'ginza' && c.handle === 'zetith.aki' ? { ...c, handle: 'zetith_official' } : c);
export let clinics: Clinic[] = read(CKEY, seedClinics).map((c) => fixHandle({ ...clinic(c.id, c.name, c.handle, c.match), ...c }));
export let doctors: Doctor[] = read(DKEY, () => [] as Doctor[]);
let active = read(AKEY, () => ({ clinic: 'ginza', doctor: '' }));

export const saveClinics = () => write(CKEY, clinics);
/** 宣材写真が大きすぎて保存できないときは false */
export const saveDoctors = () => write(DKEY, doctors);
export const newId = () => Math.random().toString(36).slice(2, 10);

export const activeClinic = (): Clinic => clinics.find((c) => c.id === active.clinic) ?? clinics[0];
export const activeDoctor = (): Doctor | null => doctors.find((d) => d.id === active.doctor) ?? null;
export function setActive(clinicId: string | null, doctorId?: string | null) {
  if (clinicId) active.clinic = clinicId;
  if (doctorId !== undefined) active.doctor = doctorId ?? '';
  write(AKEY, active);
}
export function resetClinics() {
  clinics = seedClinics();
  saveClinics();
}
export function setDoctors(list: Doctor[]) {
  doctors = list;
}

/** 患者フォルダの院の欄・医師フォルダの名前から、院と医師を選び直す（当たらなければそのまま） */
export function pickFor(clinicField: string, doctorFolder: string) {
  const c = clinics.find((x) => x.match && clinicField.startsWith(x.match));
  const norm = (s: string) => s.replace(/[\s　]/g, '');
  const d = doctors.find((x) => x.name && norm(doctorFolder).includes(norm(x.name)));
  setActive(c?.id ?? d?.clinicId ?? null, d ? d.id : undefined);
}

/** 宣材写真を読み込んで、長辺 480px の JPEG にする */
export async function photoToData(file: File): Promise<string> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 480 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return c.toDataURL('image/jpeg', 0.85);
}
const photoCache = new Map<string, HTMLImageElement>();
/** 宣材写真の画像（読み込み済みなら同じものを返す） */
export function photoImage(d: Doctor): Promise<HTMLImageElement | null> {
  if (!d.photo) return Promise.resolve(null);
  const hit = photoCache.get(d.photo);
  if (hit) return Promise.resolve(hit);
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => (photoCache.set(d.photo, img), res(img));
    img.onerror = () => res(null);
    img.src = d.photo;
  });
}

/**
 * 投稿の最後に付ける文を、院の型から作る。
 * 置き換えが空になった行は消し、中身のない見出し（【…】の次が見出しか終わり）も消す。
 */
export function captionText(c: Clinic, rows: MasterRow[], o: { doctor?: Doctor | null; progress?: string } = {}) {
  const many = rows.length > 1;
  const each = (f: (r: MasterRow) => string) => (many ? rows.filter((r) => f(r)).map((r) => `${r.name}：${f(r)}`).join('\n') : rows[0] ? f(rows[0]) : '');
  const doc = o.doctor ? [o.doctor.title, o.doctor.name, o.doctor.handle ? `@${o.doctor.handle.replace(/^@/, '')}` : ''].filter(Boolean).join(' ') : '';
  const val: Record<string, string> = {
    '{names}': rows.map((r) => r.name).join('、'),
    '{price}': each((r) => r.price),
    '{monitor}': each((r) => r.monitor ?? ''),
    '{risk}': each((r) => r.risk),
    '{downtime}': each((r) => r.downtime),
    '{doctor}': doc,
    '{handle}': c.handle ? `@${c.handle.replace(/^@/, '')}` : '',
    '{progress}': o.progress ?? '',
    '{footer}': c.footer.trim(),
    '{hashtags}': c.hashtags.trim(),
  };
  const lines: string[] = [];
  for (const line of c.format.split('\n')) {
    const keys = line.match(/\{[a-z]+\}/g) ?? [];
    if (keys.length && keys.every((k) => !val[k])) continue;
    lines.push(line.replace(/\{[a-z]+\}/g, (k) => val[k] ?? k));
  }
  const isHead = (l: string) => /^【[^】]*】\s*$/.test(l.trim());
  const out = lines.filter((l, i) => !(isHead(l) && (i + 1 >= lines.length || isHead(lines[i + 1]) || !lines[i + 1].trim())));
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
