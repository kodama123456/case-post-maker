// Dropbox 連携（ブラウザだけで完結。PKCE でログインし、refresh token はこの端末の localStorage に保存）
// 症例写真: /症例写真/<医師>/[【全顔】]院_<カルテ番号>_<カナ>_<術式>/{Before,2w,1M,…}/*.JPG
import { DROPBOX_APP_KEY } from './dropbox-key';

// v2: ログイン時に読み取り権限だけを求めるようにした（v1 のログインは無効にして、ログインし直してもらう）
const KEY = 'case-post-maker-dropbox-v2';
/** このアプリが求める権限（読み取りのみ。Dropbox 上の写真を変更・削除できない） */
const SCOPES = 'account_info.read files.metadata.read files.content.read';
const VERIFIER = 'case-post-maker-dropbox-verifier';
/** 症例写真の置き場所。この下の全医師のフォルダ（入れ子になっていても）をカルテ番号で検索する */
export const ROOT_NAME = '症例写真';
const ROOT_KEY = 'case-post-maker-dropbox-root';

/**
 * 症例写真フォルダの場所。アカウントによって見える場所が違う（例: /症例写真、/チーム名/症例写真）ので、
 * まず /症例写真 を確かめ、なければ Dropbox の検索で「症例写真」という名前のフォルダを探す。見つけた場所は端末に覚える。
 */
let rootPath: string | null = null;
/** 院の設定で決めた症例写真フォルダ（空なら自動で探す） */
let rootOverride: string | null = null;
export function setRootOverride(p: string) {
  const v = p.trim() ? '/' + p.trim().replace(/^\/+|\/+$/g, '') : null;
  if (v === rootOverride) return;
  rootOverride = v;
  rootPath = null;
  folderCache = null;
}
export async function caseRoot(): Promise<string> {
  if (rootOverride) return rootOverride;
  if (rootPath) return rootPath;
  const saved = localStorage.getItem(ROOT_KEY);
  for (const p of [saved, '/' + ROOT_NAME]) {
    if (!p) continue;
    try {
      const md = await rpc('files/get_metadata', { path: p });
      if (md['.tag'] === 'folder') return remember(md.path_display);
    } catch {
      /* 見つからない → 次の候補 */
    }
  }
  const res = await rpc('files/search_v2', {
    query: ROOT_NAME,
    options: { filename_only: true, file_status: 'active', max_results: 100 },
  });
  const hits: string[] = res.matches
    .map((m: { metadata: { metadata: { '.tag': string; name: string; path_display: string } } }) => m.metadata.metadata)
    .filter((md: { '.tag': string; name: string }) => md['.tag'] === 'folder' && md.name === ROOT_NAME)
    .map((md: { path_display: string }) => md.path_display)
    .sort((a: string, b: string) => a.split('/').length - b.split('/').length);
  if (!hits.length) throw new Error(NO_ROOT);
  return remember(hits[0]);
}
export const NO_ROOT =
  'このアカウントでは「症例写真」フォルダが見つかりません。個人の Dropbox で入っているかもしれません。会社のアカウントでログインし直してください。';
function remember(p: string) {
  rootPath = p;
  try {
    localStorage.setItem(ROOT_KEY, p);
  } catch {
    /* 覚えられなくても動く */
  }
  return p;
}
const IMG = /\.(jpe?g|heic|png)$/i;

export interface Entry {
  tag: 'file' | 'folder';
  name: string;
  path: string;
  size?: number;
}
export interface Patient {
  path: string;
  /** 院（銀座・池袋・福岡など。フォルダ名の先頭の欄から） */
  clinic: string;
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
/** ログアウトした後の次のログインでは、Dropbox にログインし直してもらう（別のアカウントを選べるように） */
const RELOGIN = 'case-post-maker-dropbox-relogin';

/** この端末のログインを消す（Dropbox 側の許可はそのまま。ログインが切れたときなどに使う） */
function forget() {
  rootPath = null;
  try {
    localStorage.removeItem(ROOT_KEY);
    localStorage.setItem(RELOGIN, '1');
  } catch {
    /* noop */
  }
  localStorage.removeItem(KEY);
  access = null;
  root = undefined;
  acct = null;
}

/**
 * ログアウト。Dropbox 側でもこのアプリの許可（アクセストークンと refresh token）を無効にしてから、端末の記録を消す。
 * 通信できなくても端末の記録は必ず消す。
 */
export async function logout() {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 5000);
    const tk = await token();
    await fetch('https://api.dropboxapi.com/2/auth/token/revoke', {
      method: 'POST',
      headers: { Authorization: `Bearer ${tk}` },
      signal: ctl.signal,
    }).finally(() => clearTimeout(t));
  } catch {
    /* 無効にできなくても、端末からは消す */
  }
  forget();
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
    // 許可の画面を毎回出す（どのアカウントで入るのかが画面に出る）
    force_reapprove: 'true',
  });
  // ログアウトした後は、Dropbox にログインし直してもらう（前のアカウントのまま入ってしまわないように）
  if (localStorage.getItem(RELOGIN)) q.set('force_reauthentication', 'true');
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
  // 前のアカウントの情報が残らないようにしてから保存する
  forget();
  localStorage.removeItem(RELOGIN);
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
    forget();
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
  if (root === undefined) await account();
  return root ? { 'Dropbox-API-Path-Root': headerJson({ '.tag': 'root', root }) } : {};
}

export interface Account {
  name: string;
  email: string;
  /** チーム（会社）のアカウントならチーム名。個人のアカウントなら空 */
  team: string;
}
let acct: Promise<Account> | null = null;
/** ログイン中のアカウント（名前・メールアドレス）。一度取ったらログアウトまで使い回す */
export function account(): Promise<Account> {
  if (!acct) {
    const p = (async () => {
      const r = await fetch('https://api.dropboxapi.com/2/users/get_current_account', {
        method: 'POST',
        headers: { Authorization: `Bearer ${await token()}` },
      });
      if (!r.ok) throw new Error(`Dropbox のアカウント情報を取得できません（${r.status}）`);
      const j = await r.json();
      const info = j.root_info;
      root = info.root_namespace_id !== info.home_namespace_id ? info.root_namespace_id : null;
      return { name: j.name?.display_name ?? '', email: j.email ?? '', team: j.team?.name ?? '' };
    })();
    acct = p;
    p.catch(() => {
      if (acct === p) acct = null; // 失敗したら次に取り直す
    });
  }
  return acct;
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
/** フォルダ名の先頭の院の略称 → 表示名 */
const CLINIC_LABEL: Record<string, string> = { 銀: '銀座', 池: '池袋', 福: '福岡', 新: '新宿', 心: '心斎橋' };
export const clinicLabel = (c: string) => CLINIC_LABEL[c] ?? c;

const nfkc = (x: string) => x.normalize('NFKC');
const toKata = (x: string) => x.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
const norm = (x: string) => toKata(nfkc(x)).replace(/[\s　]/g, '').toLowerCase();

/**
 * フォルダ名から患者情報を読み取る。例: 【全顔】銀_18561_ムロイ ヒカル_鼻フル(肋)_貴族猫
 * 「_」で区切り、カルテ番号の欄（数字だけ、または「銀18561」のように院名の後に数字）を探す。
 * その前が院、次が名前（(再) のような括弧の欄は飛ばす）、残りが術式。
 * karte を渡すと、その番号の欄だけを探す。患者フォルダらしくない名前（年の「2025」、撮影回の「1M」など）は null。
 */
export function parsePatient(e: Entry, karte?: string): Patient | null {
  if (e.tag !== 'folder') return null;
  const tag = e.name.match(/^【([^】]*)】/);
  const parts = e.name.replace(/^【[^】]*】\s*/, '').split('_').map((x) => x.trim());
  if (parts.length < 2) return null;
  const numOf = (x: string) => nfkc(x).match(/^(\D*?)(\d{2,})(\D*)$/);
  const i = parts.findIndex((x) => {
    const m = numOf(x);
    return !!m && (karte ? m[2] === karte : true);
  });
  if (i < 0) return null;
  const m = numOf(parts[i])!;
  let j = i + 1;
  while (j < parts.length && /^[(（].*[)）]$/.test(parts[j])) j++;
  const kana = parts[j] ?? '';
  if (!kana && i === 0) return null;
  // 医師 = 症例写真フォルダの次の階層のフォルダ名
  const seg = e.path.split('/').filter(Boolean);
  const r = seg.findIndex((x) => x === ROOT_NAME);
  return {
    path: e.path,
    clinic: [...parts.slice(0, i), m[1]].filter(Boolean).join('_'),
    doctor: r >= 0 && seg[r + 1] && r + 1 < seg.length - 1 ? seg[r + 1] : '',
    karte: m[2],
    kana,
    procedures: parts.slice(j + 1).filter(Boolean).join('_'),
    fullFace: (tag?.[1] ?? '').includes('全'),
  };
}

/** 入力が候補に当たるか、どのくらい近いか（小さいほど上に出す。当たらなければ null） */
function rank(p: Patient, q: string): number | null {
  const n = norm(q);
  if (/^\d+$/.test(n)) {
    if (p.karte === n) return 0;
    if (p.karte.startsWith(n)) return 1 + (p.karte.length - n.length) * 0.01;
    return p.karte.includes(n) ? 3 : null;
  }
  const k = norm(p.kana);
  if (k.startsWith(n)) return 0.5;
  if (k.includes(n)) return 2;
  return norm(p.procedures).includes(n) || norm(p.clinic + clinicLabel(p.clinic)).includes(n) ? 4 : null;
}

/**
 * Dropbox の検索と同じように、入力途中でも候補を出す。カルテ番号でも名前（カナ）でもよい。
 * 症例写真フォルダの下（全院・全医師・入れ子も含む）が対象。番号が同じ別の院・別の医師の患者も、すべて候補に出す。
 */
export async function suggestPatients(q: string): Promise<Patient[]> {
  const n = norm(q);
  if (!n || (/^\d+$/.test(n) && n.length < 2)) return [];
  const root = await caseRoot();
  const found: Entry[] = [];
  const take = (r: { matches: { metadata: { metadata: { '.tag': string; name: string; path_display: string } } }[] }) => {
    for (const mt of r.matches) {
      const md = mt.metadata.metadata;
      if (md['.tag'] === 'folder') found.push({ tag: 'folder', name: md.name, path: md.path_display });
    }
  };
  let res = await rpc('files/search_v2', {
    // ひらがなで入れてもカタカナのフォルダ名に当たるように
    query: toKata(nfkc(q)).trim(),
    options: { path: root, filename_only: true, file_status: 'active', max_results: 200 },
  });
  take(res);
  while (res.has_more && found.length < 400) {
    res = await rpc('files/search/continue_v2', { cursor: res.cursor });
    take(res);
  }
  let hits = collect(found, q);
  // 検索で当たらないとき（索引の遅れ、区切り方の違いなど）は、各医師のフォルダを直接一覧して探す
  if (!hits.length) hits = collect(await allFolders(), q);
  return hits.slice(0, 40);
}

function collect(entries: Entry[], q: string): Patient[] {
  const out: { p: Patient; r: number }[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (seen.has(e.path)) continue;
    const p = parsePatient(e);
    const r = p && rank(p, q);
    if (p && r !== null) {
      seen.add(e.path);
      out.push({ p, r });
    }
  }
  return out.sort((a, b) => a.r - b.r || a.p.karte.localeCompare(b.p.karte)).map((x) => x.p);
}

/** /症例写真 の下の各医師フォルダの中身（患者フォルダの候補）。この画面を開いている間は使い回す */
let folderCache: Entry[] | null = null;
async function allFolders(): Promise<Entry[]> {
  if (!folderCache) {
    const doctors = (await listFolder(await caseRoot())).filter((e) => e.tag === 'folder');
    const lists = await Promise.all(doctors.map((d) => listFolder(d.path).catch(() => [] as Entry[])));
    folderCache = lists.flat().filter((e) => e.tag === 'folder');
  }
  return folderCache;
}

/**
 * 症例写真フォルダの下の患者フォルダを全部集める（術式マスタの抜け確認用）。
 * 患者フォルダに見えないフォルダ（医師・年など）だけ下へたどり、患者フォルダの中（撮影回）には入らない。
 * 「_」で始まるフォルダ（_Aligne など）は見ない。読むのはフォルダ名だけで、写真はダウンロードしない。
 */
export async function scanPatients(onProgress?: (folders: number, patients: number) => void): Promise<Patient[]> {
  const out: Patient[] = [];
  let folders = 0;
  let level: string[] = [await caseRoot()];
  for (let depth = 0; depth < 4 && level.length; depth++) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 6) {
      const lists = await Promise.all(level.slice(i, i + 6).map((p) => listFolder(p).catch(() => [] as Entry[])));
      for (const e of lists.flat()) {
        if (e.tag !== 'folder' || e.name.startsWith('_')) continue;
        folders++;
        const p = depth > 0 ? parsePatient(e) : null; // 1階層目は医師のフォルダ
        if (p) out.push(p);
        else next.push(e.path);
      }
      onProgress?.(folders, out.length);
    }
    level = next;
  }
  return out;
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
