// 術式マスタ（Dropbox の /症例写真/_Aligne/術式マスタ.xlsx）
// フォルダ名の術式の略称（鼻フル(肋) など）を、投稿での正式名・価格・リスク文に置き換えるための表。
// 運用担当が Excel で直し、アプリは開くたびに読むだけ（アプリの更新は不要）。読めないときは前回の内容を使う。
import { unzipSync, strFromU8 } from 'fflate';
import * as dbx from './dropbox';

export const MASTER_DIR = '_Aligne';
export const MASTER_FILE = '術式マスタ.xlsx';
const SHEET = '術式マスタ';
const CACHE = 'aligne-master-v1';

export interface MasterRow {
  aliases: string[];
  name: string;
  subtitle: string;
  price: string;
  /** モニター価格（列がない表・古い保存データでは空） */
  monitor?: string;
  risk: string;
  downtime: string;
  url: string;
  checked: boolean;
}
export interface Master {
  rows: MasterRow[];
  /** 読み込んだ日時（ISO） */
  loadedAt: string;
  /** どこから読んだか（Dropbox のパス、端末のファイル名） */
  from: string;
}

// 1行目の見出し → 項目（見出しの言い回しが少し違っても読めるように、含む語で探す）
const COLS: [keyof Omit<MasterRow, 'aliases' | 'checked'> | 'aliases' | 'checked', RegExp][] = [
  ['aliases', /フォルダ/],
  ['name', /正式名/],
  ['subtitle', /サブタイトル/],
  ['monitor', /モニター/],
  ['price', /^価格|価格（投稿|^通常価格/],
  ['risk', /リスク|副作用/],
  ['downtime', /ダウンタイム/],
  ['url', /HPのページ|URL/i],
  ['checked', /状態/],
];

// ---------- xlsx の読み取り（必要な分だけ。共有文字列・インライン文字列・数値に対応）----------
const unxml = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
/** <si> や <is> の中の文字（書式付きの <r><t> も、ふりがな <rPh> は除く） */
const runText = (x: string) =>
  [...x.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t\s*\/>/g)].map((m) => unxml(m[1] ?? '')).join('');
const colIndex = (ref: string) => {
  const letters = ref.replace(/\d+/g, '');
  let n = 0;
  for (const c of letters) n = n * 26 + (c.charCodeAt(0) - 64);
  return n - 1;
};

/** xlsx の指定シートを、文字列の2次元配列で返す */
export function readSheet(buf: Uint8Array, sheetName: string): string[][] {
  const files = unzipSync(buf);
  const txt = (p: string) => (files[p] ? strFromU8(files[p]) : '');
  const wb = txt('xl/workbook.xml');
  const rels = txt('xl/_rels/workbook.xml.rels');
  const sheets = [...wb.matchAll(/<sheet\b[^>]*>/g)].map((m) => ({
    name: unxml(m[0].match(/name="([^"]*)"/)?.[1] ?? ''),
    rid: m[0].match(/r:id="([^"]*)"/)?.[1] ?? '',
  }));
  const sh = sheets.find((s) => s.name === sheetName) ?? sheets[0];
  if (!sh) throw new Error('シートがありません');
  const rel = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((r) => r.includes(`Id="${sh.rid}"`));
  let target = rel?.match(/Target="([^"]*)"/)?.[1] ?? 'worksheets/sheet1.xml';
  target = target.startsWith('/') ? target.slice(1) : 'xl/' + target;
  const shared = [...txt('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => runText(m[1]));
  const out: string[][] = [];
  for (const rm of txt(target).matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const y = Number(rm[1].match(/r="(\d+)"/)?.[1] ?? out.length + 1) - 1;
    const row: string[] = [];
    for (const cm of rm[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1];
      const ref = attrs.match(/r="([A-Z]+\d+)"/)?.[1];
      const x = ref ? colIndex(ref) : row.length;
      const t = attrs.match(/t="(\w+)"/)?.[1];
      const inner = cm[2] ?? '';
      const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      row[x] = t === 's' ? (shared[Number(v)] ?? '') : t === 'inlineStr' ? runText(inner) : v != null ? unxml(v) : '';
    }
    out[y] = Array.from(row, (c) => c ?? '');
  }
  return Array.from(out, (r) => r ?? []);
}

/** 表の中身を MasterRow に。見出し行で列を探す */
export function parseMaster(grid: string[][]): MasterRow[] {
  const head = grid[0] ?? [];
  const at: Partial<Record<string, number>> = {};
  for (const [k, re] of COLS) {
    const i = head.findIndex((h) => re.test(h.trim()));
    if (i >= 0 && at[k] === undefined) at[k] = i;
  }
  if (at.aliases === undefined || at.name === undefined) throw new Error('1行目に「フォルダ名の表記」「投稿での正式名」の見出しがありません');
  const get = (r: string[], k: string) => (at[k] === undefined ? '' : (r[at[k]!] ?? '').trim());
  return grid
    .slice(1)
    .map((r) => ({
      aliases: get(r, 'aliases')
        .split(/[／/、,\n]/)
        .map((s) => s.trim())
        .filter(Boolean),
      name: get(r, 'name'),
      subtitle: get(r, 'subtitle').replace(/^[―—-]$/, ''),
      price: get(r, 'price'),
      monitor: get(r, 'monitor'),
      risk: get(r, 'risk'),
      downtime: get(r, 'downtime'),
      url: get(r, 'url'),
      checked: /確認済/.test(get(r, 'checked')),
    }))
    .filter((r) => r.aliases.length && r.name);
}

export function fromBytes(buf: Uint8Array, from: string): Master {
  return { rows: parseMaster(readSheet(buf, SHEET)), loadedAt: new Date().toISOString(), from };
}

// ---------- 読み込みと保存 ----------
let current: Master | null = (() => {
  try {
    return JSON.parse(localStorage.getItem(CACHE) || 'null');
  } catch {
    return null;
  }
})();
export const master = () => current;
export function setMaster(m: Master) {
  current = m;
  try {
    localStorage.setItem(CACHE, JSON.stringify(m));
  } catch {
    /* 覚えられなくても、この画面の間は使える */
  }
}

export const masterPath = async () => `${await dbx.caseRoot()}/${MASTER_DIR}/${MASTER_FILE}`;

let loading: Promise<Master | null> | null = null;
let lastError = '';
export const masterError = () => lastError;
/**
 * Dropbox から読み直す。失敗したら前回の内容のまま（null を返さず current を返す）。
 * 同じ患者を開くたびに何度も読まないよう、5分以内なら読み直さない（force で読み直す）。
 */
export function loadMaster(force = false): Promise<Master | null> {
  if (!dbx.isLoggedIn()) return Promise.resolve(current);
  if (!force && current && current.from.startsWith('/') && Date.now() - Date.parse(current.loadedAt) < 5 * 60_000) return Promise.resolve(current);
  return (loading ??= (async () => {
    try {
      const path = await masterPath();
      const f = await dbx.download(path);
      setMaster(fromBytes(new Uint8Array(await f.arrayBuffer()), path));
      lastError = '';
    } catch (e) {
      const m = String((e as Error).message ?? e);
      lastError = /409|not_found/.test(m) ? `Dropbox に ${MASTER_DIR}/${MASTER_FILE} が見つかりません` : m;
    } finally {
      loading = null;
    }
    return current;
  })());
}

// ---------- 照合 ----------
const norm = (s: string) => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
export interface Match {
  token: string;
  row: MasterRow | null;
}
/** フォルダ名の術式部分（鼻フル(肋)_貴族猫）を _ で分け、それぞれ表の行に当てる */
export function matchProcedures(procedures: string, m: Master | null = current): Match[] {
  const tokens = procedures
    .split(/[_＿]/)
    .map((s) => s.trim())
    .filter(Boolean);
  return tokens.map((token) => {
    const t = norm(token);
    const row =
      m?.rows.find((r) => r.aliases.some((a) => (a.endsWith('*') ? t.startsWith(norm(a.slice(0, -1))) : norm(a) === t))) ?? null;
    return { token, row };
  });
}

export interface Missing {
  token: string; // 最初に見つかった表記
  count: number; // この略称が出てくる患者フォルダの数
  doctors: Record<string, number>;
}
/** 患者フォルダの術式のうち、表のどの行にも当たらない略称を、出てくる数の多い順に並べる */
export function missingAliases(patients: { procedures: string; doctor: string }[], m: Master | null = current): Missing[] {
  const by = new Map<string, Missing>();
  for (const p of patients) {
    const seen = new Set<string>();
    for (const { token, row } of matchProcedures(p.procedures, m)) {
      const k = norm(token);
      if (row || seen.has(k)) continue;
      seen.add(k);
      const x = by.get(k) ?? { token, count: 0, doctors: {} };
      x.count++;
      x.doctors[p.doctor || '—'] = (x.doctors[p.doctor || '—'] ?? 0) + 1;
      by.set(k, x);
    }
  }
  return [...by.values()].sort((a, b) => b.count - a.count || a.token.localeCompare(b.token, 'ja'));
}

/** 一致した行（重複なし） */
export const matchedRows = (ms: Match[]) => [...new Set(ms.map((m) => m.row).filter((r): r is MasterRow => !!r))];

/** 投稿の最後に付ける「施術内容・費用・リスク」の文 */
export function disclosure(rows: MasterRow[]) {
  if (!rows.length) return '';
  const each = (f: (r: MasterRow) => string) =>
    rows.length === 1 ? f(rows[0]) : rows.filter((r) => f(r)).map((r) => `${r.name}：${f(r)}`).join('\n');
  const lines = [`【施術内容】${rows.map((r) => r.name).join('、')}`];
  const price = each((r) => r.price);
  const risk = each((r) => r.risk);
  const down = each((r) => r.downtime);
  if (price) lines.push(`【費用】${rows.length > 1 ? '\n' : ''}${price}`);
  if (risk) lines.push(`【リスク・副作用】${rows.length > 1 ? '\n' : ''}${risk}`);
  if (down) lines.push(`【ダウンタイム】${rows.length > 1 ? '\n' : ''}${down}`);
  return lines.join('\n');
}
