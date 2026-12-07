// Dropbox 連携（ブラウザだけで完結。PKCE でログインし、refresh token はこの端末の localStorage に保存）
// 症例写真: /症例写真/<医師>/[【全顔】]院_<カルテ番号>_<カナ>_<術式>/{Before,2w,1M,…}/*.JPG
import { DROPBOX_APP_KEY } from './dropbox-key';

// v2: ログイン時に読み取り権限だけを求めるようにした（v1 のログインは無効にして、ログインし直してもらう）
const KEY = 'case-post-maker-dropbox-v2';
/** このアプリが求める権限（読み取りのみ。Dropbox 上の写真を変更・削除できない） */
const SCOPES = 'account_info.read files.metadata.read files.content.read';
const VERIFIER = 'case-post-maker-dropbox-verifier';
/** 医師ごとの症例写真フォルダ（先頭が初期値）。将来ほかの医師が使うときはここに追加する */
export const DOCTORS = [
  { name: '守屋', dir: '/症例写真/守屋' },
  { name: '鉄', dir: '/症例写真/鉄' },
];
const IMG = /\.(jpe?g|heic|png)$/i;

export interface Entry {
  tag: 'file' | 'folder';
  name: string;
  path: string;
  size?: number;
}
export interface Patient {
  path: string;
  doctor: string;
  karte: string;
  kana: string;
  procedures: string;
  fullFace: boolean;
}

let access: { token: string; exp: number } | null = null;
let root: string | null | undefined;

const redirectUri = () => location.origin + location.pathname;
const stored = (): { refresh?: string } => {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '{}');
  } catch {
    return {};
  }
};
export const isLoggedIn = () => !!stored().refresh;
export function logout() {
  localStorage.removeItem(KEY);
  access = null;
  root = undefined;
}

const b64url = (buf: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Dropbox のログイン画面へ移動する（戻ってきたら handleRedirect が続きを行う） */
export async function login() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)).buffer);
  localStorage.setItem(VERIFIER, verifier);
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const q = new URLSearchParams({
    client_id: DROPBOX_APP_KEY,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    token_access_type: 'offline',
    scope: SCOPES,
    redirect_uri: redirectUri(),
  });
  location.href = 'https://www.dropbox.com/oauth2/authorize?' + q;
}

/** ログイン後に ?code= 付きで戻ってきたときの処理。戻り値: ログインした（true）／関係ない（false） */
export async function handleRedirect(): Promise<boolean> {
  const u = new URL(location.href);
  const code = u.searchParams.get('code');
  if (!code && !u.searchParams.get('error')) return false;
  history.replaceState(null, '', redirectUri());
  const verifier = localStorage.getItem(VERIFIER);
  localStorage.removeItem(VERIFIER);
  if (!code || !verifier) throw new Error('Dropbox へのログインが取り消されました');
  const res = await fetch('https://api.dropboxapi.com/oauth2/token', {
    method: 'POST',
    body: new URLSearchParams({
      code,
      grant_type: 'authorization_code',
      code_verifier: verifier,
      client_id: DROPBOX_APP_KEY,
      redirect_uri: redirectUri(),
    }),
  });
  if (!res.ok) throw new Error(`Dropbox ログイン失敗（${res.status}）`);
  const j = await res.json();
  localStorage.setItem(KEY, JSON.stringify({ refresh: j.refresh_token }));
  access = { token: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000 };
  return true;
}

async function token() {
  if (access && access.exp > Date.now()) return access.token;
  const refresh = stored().refresh;
  if (!refresh) throw new Error('Dropbox にログインしていません');
  const res = await fetch('https://api.dropboxapi.com/oauth2/token', {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh, client_id: DROPBOX_APP_KEY }),
  });
  if (res.status === 400 || res.status === 401) {
    logout();
    throw new Error('Dropbox のログインが切れました。もう一度ログインしてください');
  }
  if (!res.ok) throw new Error(`Dropbox に接続できません（${res.status}）`);
  const j = await res.json();
  access = { token: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000 };
  return access.token;
}

/** HTTP ヘッダーに入れる JSON（非 ASCII は \uXXXX にする） */
const headerJson = (v: unknown) => JSON.stringify(v).replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

/** チームアカウントならチームのルート（チームフォルダが見える場所）を基準にする */
async function pathRoot(): Promise<Record<string, string>> {
  if (root === undefined) {
    const r = await fetch('https://api.dropboxapi.com/2/users/get_current_account', {
      method: 'POST',
      headers: { Authorization: `Bearer ${await token()}` },
    });
    if (!r.ok) throw new Error(`Dropbox のアカウント情報を取得できません（${r.status}）`);
    const info = (await r.json()).root_info;
    root = info.root_namespace_id !== info.home_namespace_id ? info.root_namespace_id : null;
  }
  return root ? { 'Dropbox-API-Path-Root': headerJson({ '.tag': 'root', root }) } : {};
}

async function rpc(endpoint: string, body: unknown) {
  const r = await fetch('https://api.dropboxapi.com/2/' + endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json', ...(await pathRoot()) },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`Dropbox エラー（${r.status}）: ${(await r.text()).slice(0, 120)}`);
  return r.json();
}

export async function listFolder(path: string): Promise<Entry[]> {
  let res = await rpc('files/list_folder', { path, limit: 2000 });
  const out = [...res.entries];
  while (res.has_more) {
    res = await rpc('files/list_folder/continue', { cursor: res.cursor });
    out.push(...res.entries);
  }
  return out.map((e: { '.tag': 'file' | 'folder'; name: string; path_display: string; size?: number }) => ({
    tag: e['.tag'],
    name: e.name,
    path: e.path_display,
    size: e.size,
  }));
}

export async function download(path: string): Promise<File> {
  const r = await fetch('https://content.dropboxapi.com/2/files/download', {
    method: 'POST',
    headers: { Authorization: `Bearer ${await token()}`, 'Dropbox-API-Arg': headerJson({ path }), ...(await pathRoot()) },
  });
  if (!r.ok) throw new Error(`ダウンロード失敗（${r.status}）: ${path.split('/').pop()}`);
  const name = path.split('/').pop()!;
  const ext = name.split('.').pop()!.toLowerCase();
  const type = ext === 'png' ? 'image/png' : ext === 'heic' ? 'image/heic' : 'image/jpeg';
  return new File([await r.blob()], name, { type });
}

/**
 * 縮小版（長辺 2048px 以内の JPEG）をまとめて取得する。角度の分類・プレビューはこれで十分。
 * 縮小版が作れないファイル（20MB 超など）は null を返す（呼び出し側で元サイズを取得する）。
 */
export async function thumbnails(paths: string[], onProgress?: (done: number) => void): Promise<(File | null)[]> {
  const out: (File | null)[] = [];
  for (let i = 0; i < paths.length; i += 25) {
    const chunk = paths.slice(i, i + 25);
    const r = await fetch('https://content.dropboxapi.com/2/files/get_thumbnail_batch', {
      method: 'POST',
      headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json', ...(await pathRoot()) },
      body: JSON.stringify({
        entries: chunk.map((path) => ({ path, format: 'jpeg', size: 'w2048h1536', mode: 'bestfit' })),
      }),
    });
    if (!r.ok) throw new Error(`縮小版の取得に失敗（${r.status}）: ${(await r.text()).slice(0, 120)}`);
    const j = await r.json();
    j.entries.forEach((e: { '.tag': string; thumbnail?: string }, k: number) => {
      if (e['.tag'] !== 'success' || !e.thumbnail) return out.push(null);
      const bin = atob(e.thumbnail);
      const buf = new Uint8Array(bin.length);
      for (let x = 0; x < bin.length; x++) buf[x] = bin.charCodeAt(x);
      out.push(new File([buf], chunk[k].split('/').pop()!, { type: 'image/jpeg' }));
    });
    onProgress?.(out.length);
  }
  return out;
}

// ---------- 患者フォルダ ----------
const PATIENT_RE = /^(【([^】]*)】)?[^_]+_(\d+)_(?:\([^)]*\)_)?([^_]+)_?(.*)$/;

export function parsePatient(e: Entry, doctor: string): Patient | null {
  const m = e.tag === 'folder' && e.name.match(PATIENT_RE);
  if (!m) return null;
  return {
    path: e.path,
    doctor,
    karte: m[3],
    kana: m[4].trim(),
    procedures: m[5].replace(/^_+|_+$/g, ''),
    fullFace: (m[2] ?? '').includes('全'),
  };
}

const patientCache = new Map<string, Patient[]>();
/** 選んだ医師のフォルダにある患者の一覧 */
export async function allPatients(doctor: string): Promise<Patient[]> {
  let list = patientCache.get(doctor);
  if (!list) {
    const d = DOCTORS.find((x) => x.name === doctor) ?? DOCTORS[0];
    list = (await listFolder(d.dir)).map((e) => parsePatient(e, d.name)).filter((p): p is Patient => !!p);
    patientCache.set(doctor, list);
  }
  return list;
}

const toKata = (s: string) => s.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
const norm = (s: string) => toKata(s.normalize('NFKC')).replace(/[\s　]/g, '').toLowerCase();

/** カルテ番号（数字）またはカナ名で検索 */
export function searchPatients(list: Patient[], q: string): Patient[] {
  const n = norm(q);
  if (!n) return [];
  if (/^\d+$/.test(n)) return list.filter((p) => p.karte === n || (n.length >= 3 && p.karte.startsWith(n)));
  return list.filter((p) => norm(p.kana).includes(n));
}

export interface Session {
  name: string; // Before / 2w / 1M / … / (直下)
  files: Entry[];
}

/** 患者フォルダの中身を「撮影回ごと」にまとめる */
export async function sessions(p: Patient): Promise<Session[]> {
  const top = await listFolder(p.path);
  const out: Session[] = [];
  const loose = top.filter((e) => e.tag === 'file' && IMG.test(e.name));
  if (loose.length) out.push({ name: '(直下)', files: loose });
  const folders = top.filter((e) => e.tag === 'folder');
  const lists = await Promise.all(folders.map((f) => listFolder(f.path)));
  folders.forEach((f, i) => {
    const files = lists[i].filter((e) => e.tag === 'file' && IMG.test(e.name));
    if (files.length) out.push({ name: f.name, files });
  });
  return out.sort((a, b) => order(a.name) - order(b.name));
}

const ORDER = ['before', '(直下)', 'justafter', '1week', '1w', '2w', '1m', '3m', '6m', '1y'];
function order(name: string) {
  const i = ORDER.indexOf(name.toLowerCase().replace(/\s/g, ''));
  return i < 0 ? 50 : i;
}
export const isBefore = (s: Session) => /^before$|術前/i.test(s.name);
