import './style.css';
import { analyze, loadModels } from './detect';
import { ANGLES, ANGLE_LABEL, classify, makePairs, type Angle, type Shot } from './classify';
import {
  LAYOUT,
  colorPlan,
  newSide,
  renderPair,
  renderSingles,
  type Layout,
  type Options,
  type PairState,
} from './render';
import { PROGRESS_OPTIONS, afterLabel, buildPrompt, progressText, type Progress, type PromptInput } from './prompt';
import { loadSettings, saveSettings } from './settings';
import * as dbx from './dropbox';
import { openEditor } from './editor';
import { icon } from './icons';

const BASE = import.meta.env.BASE_URL;
const app = document.getElementById('app')!;
const settings = loadSettings();

// ---------- 状態 ----------
const before: Shot[] = [];
const after: Shot[] = [];
let progress: Progress = '6M';
let pairs: (PairState & { use: boolean; layout: Layout })[] = [];
/** 新しく作るペアの並び（ペアごとに変えられる） */
let layout: Layout = 'lr';
let blurOn = false;
let loading: { side: 'before' | 'after'; done: number; total: number } | null = null;
let modelsState: 'loading' | 'ready' | 'error' = 'loading';
const prompt: PromptInput = {
  procedures: '',
  progress: progressText(progress),
  sex: '女性',
  scope: '部分モニター',
  revision: false,
  concern: '',
  comment: '',
  english: false,
};

const modelsReady = loadModels(BASE)
  .then(() => {
    modelsState = 'ready';
    if (screen === 'home') showHome();
  })
  .catch((e) => {
    console.error(e);
    modelsState = 'error';
    if (screen === 'home') showHome();
  });

let screen: 'home' | 'pairs' | 'edit' | 'prompt' | 'dropbox' = 'home';

// ---------- 共通 ----------
const h = (html: string) => {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild as HTMLElement;
};
const $ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = app) => root.querySelector(sel) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

function opts(): Options {
  return {
    blurOn,
    blurStrength: settings.blurStrength,
    blurSize: settings.blurSize,
    blackBg: settings.blackBg,
    colorMatch: settings.colorMatch,
    labels: settings.labels,
    afterLabel: afterLabel(progress),
  };
}

/** 写真を読み込み、長辺 max px に縮小 */
async function loadPhoto(file: File, max: number): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise<void>((res, rej) => {
      img.onload = () => res();
      img.onerror = () => rej(new Error('画像を読み込めません'));
      img.src = url;
    });
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k);
    c.height = Math.round(img.naturalHeight * k);
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** iOS Safari 対策: 画面に置いた input から開く（MonitorCollage と同じ） */
let picker: HTMLInputElement | null = null;
function pickFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    picker?.remove();
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.multiple = true;
    input.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;width:1px;height:1px';
    document.body.append(input);
    picker = input;
    let done = false;
    const finish = (f: File[]) => {
      if (done) return;
      done = true;
      resolve(f);
      setTimeout(() => {
        input.remove();
        if (picker === input) picker = null;
      }, 0);
    };
    input.addEventListener('change', () => finish([...(input.files ?? [])]));
    input.addEventListener('cancel', () => finish([]));
    input.click();
  });
}

let seq = 0;
async function addFiles(side: 'before' | 'after', files: File[], fetchFull?: (() => Promise<File>)[]) {
  if (!files.length) return;
  const list = side === 'before' ? before : after;
  loading = { side, done: 0, total: files.length };
  showHome();
  await modelsReady;
  for (const [i, file] of files.entries()) {
    try {
      const photo = await loadPhoto(file, 1600);
      await new Promise((r) => setTimeout(r, 0));
      const a = analyze(photo);
      list.push({ id: `s${++seq}`, name: file.name, file, fetchFull: fetchFull?.[i], photo, a, angle: classify(a) });
    } catch (e) {
      console.error(file.name, e);
    }
    loading.done++;
    if (screen === 'home') showHome();
  }
  loading = null;
  showHome();
}

function thumb(shot: Shot, size = 120) {
  const c = document.createElement('canvas');
  const k = size / Math.max(shot.photo.width, shot.photo.height);
  c.width = Math.round(shot.photo.width * k);
  c.height = Math.round(shot.photo.height * k);
  c.getContext('2d')!.drawImage(shot.photo, 0, 0, c.width, c.height);
  return c;
}

// ---------- 共通の部品（暗い作業台のデザイン） ----------
const STEPS = ['写真', 'ペア', '書き出し', '依頼文'];
/** 上部の細い進捗バー（今どこにいるか） */
const prog = (n: number) =>
  `<div class="prog" aria-label="手順 ${n + 1} / ${STEPS.length}：${STEPS[n]}">${STEPS.map(
    (_, i) => `<i class="${i < n ? 'd' : i === n ? 'c' : ''}"></i>`,
  ).join('')}<span>${STEPS[n]}</span></div>`;
/** 上部のバー。left / right はボタンの HTML */
const topBar = (left: string, title: string, right = '') =>
  `<header class="top"><div class="top-l">${left}</div><div class="title">${title}</div><div class="top-r">${right}</div></header>`;
const backBtn = (label: string) => `<button class="ib" id="back" aria-label="${label}">${icon('back', 24)}</button>`;
const alertBox = (msg: string) => `<p class="alert">${icon('warn', 18)}<span>${esc(msg)}</span></p>`;
const setScreenClass = (s: string) => (app.dataset.screen = s);

// ---------- 画面1: 写真を選ぶ ----------
function showHome() {
  screen = 'home';
  setScreenClass('home');
  const count = (list: Shot[]) => {
    const by = new Map<Angle, number>();
    for (const s of list) by.set(s.angle, (by.get(s.angle) ?? 0) + 1);
    return ANGLES.filter((a) => by.get(a))
      .map((a) => `${ANGLE_LABEL[a]} ${by.get(a)}`)
      .join('・');
  };
  const has = before.length > 0 || after.length > 0;
  app.replaceChildren(
    h(topBar('', 'Aligne', `<button class="ib ${has ? '' : 'hidden'}" id="reset" aria-label="やり直す">${icon('refresh')}</button>`)),
    h(prog(0)),
  );
  if (modelsState === 'loading') app.append(h(`<p class="note busy">顔の解析を準備中…（初回のみ少し時間がかかります）</p>`));
  if (modelsState === 'error') app.append(h(alertBox('解析の準備に失敗しました。ネットにつないで再読み込みしてください。')));
  app.append(
    h(`<button class="card dbx" id="fromDropbox" ${loading ? 'disabled' : ''}>
      <span class="dbx-ic">${icon('folder', 26)}</span>
      <span class="dbx-t"><b>Dropbox から患者を選ぶ</b><small>カルテ番号で症例写真フォルダを探す</small></span>${icon('chev', 18)}</button>`),
  );
  const lane = (side: 'before' | 'after', badge: string, title: string, list: Shot[]) => {
    const busy = loading?.side === side;
    const el = h(`<section class="card lane">
      <div class="lane-h"><i class="badge">${badge}</i><b>${title}</b>
        <span class="note">${busy ? `解析中… ${loading!.done} / ${loading!.total} 枚` : list.length ? `${list.length}枚　${count(list) || '—'}` : ''}</span>
        <button class="ib add" id="pick-${side}" aria-label="${title}の写真を選ぶ" ${loading ? 'disabled' : ''}>${icon('plus')}</button></div>
      <div class="thumbs"></div></section>`);
    const th = $('.thumbs', el);
    if (!list.length && !busy)
      th.append(h(`<button class="empty" data-pick="${side}" ${loading ? 'disabled' : ''}>${icon('photos', 24)}<span>写真を選ぶ（まとめて選べます）</span></button>`));
    list.slice(0, 40).forEach((s) => th.append(thumb(s, 120)));
    return el;
  };
  app.append(lane('before', 'B', '術前', before));
  const ab = lane('after', 'A', '術後', after);
  ab.append(
    h(`<div class="lane-f"><span class="note">経過</span><div class="chips" id="progress">${PROGRESS_OPTIONS.map(
      (o) => `<button class="chip ${o.value === progress ? 'on' : ''}" data-v="${o.value}">${o.label}</button>`,
    ).join('')}</div></div>`),
  );
  app.append(ab);
  app.append(h(`<p class="note center">${icon('lock', 14)}写真はこの端末の中だけで処理し、外部には送信しません。</p>`));
  app.append(
    h(`<div class="foot">
      <button class="btn" id="go" ${before.length && after.length && !loading ? '' : 'disabled'}>方向ごとのペアを作る ${icon('chev', 18)}</button>
      <button class="btn ghost" id="toPrompt">${icon('copy', 18)}依頼文だけ作る</button></div>`),
  );

  // 選んでいる経過が見えるように横スクロールを合わせる
  const onChip = $('#progress .chip.on');
  if (onChip) $('#progress').scrollLeft = onChip.offsetLeft - 40;
  const pick = (side: 'before' | 'after') => async () => addFiles(side, await pickFiles());
  $('#pick-before').onclick = pick('before');
  $('#pick-after').onclick = pick('after');
  app.querySelectorAll<HTMLButtonElement>('[data-pick]').forEach((b) => (b.onclick = pick(b.dataset.pick as 'before' | 'after')));
  $('#progress')
    .querySelectorAll<HTMLButtonElement>('.chip')
    .forEach((b) => {
      b.onclick = () => {
        progress = b.dataset.v as Progress;
        prompt.progress = progressText(progress);
        $('#progress').querySelectorAll('.chip').forEach((x) => x.classList.toggle('on', x === b));
      };
    });
  $('#reset').onclick = () => {
    if (!confirm('選んだ写真をすべて外して、最初からやり直しますか？')) return;
    before.length = 0;
    after.length = 0;
    pairs = [];
    showHome();
  };
  $('#go').onclick = () => {
    buildPairs();
    showPairs();
  };
  $('#toPrompt').onclick = showPrompt;
  $('#fromDropbox').onclick = () => showDropbox();
}

// ---------- Dropbox から読み込む ----------
let dbxQuery = '';

function showDropbox(error = '') {
  screen = 'dropbox';
  setScreenClass('dropbox');
  app.replaceChildren(
    h(topBar(backBtn('戻る'), 'Dropbox', `<button class="ib ${dbx.isLoggedIn() ? '' : 'hidden'}" id="logout" aria-label="ログアウト">${icon('logout')}</button>`)),
    h(prog(0)),
  );
  if (error) app.append(h(alertBox(error)));
  $('#back').onclick = showHome;
  $('#logout').onclick = () => {
    if (!confirm('この端末の Dropbox ログインを解除しますか？')) return;
    dbx.logout();
    showDropbox();
  };
  if (!dbx.isLoggedIn()) {
    app.append(
      h(`<section class="card hero"><span class="dbx-ic big">${icon('folder', 34)}</span>
        <p>Dropbox の症例写真フォルダから、術前・術後の写真をまとめて読み込みます。最初に一度だけログインが必要です。</p>
        <button class="btn" id="login">Dropbox にログイン</button></section>`),
    );
    $('#login').onclick = () => dbx.login().catch((e) => showDropbox(String(e.message ?? e)));
    return;
  }
  app.append(
    h(`<label class="search">${icon('search', 20)}<input id="q" type="search" enterkeyhint="search" autocomplete="off" autocapitalize="off"
      value="${esc(dbxQuery)}" placeholder="カルテ番号 または 名前" aria-label="カルテ番号 または 名前"></label>`),
  );
  const results = h(`<div class="results"></div>`);
  app.append(results);
  const q = $<HTMLInputElement>('#q');
  let timer = 0;
  let seqNo = 0;
  const run = async () => {
    const text = dbxQuery.trim();
    const isNum = /^[0-9０-９]+$/.test(text);
    results.replaceChildren();
    if (!text || (isNum && text.length < 2))
      return results.append(h(`<p class="note">カルテ番号か名前を入れると、症例写真フォルダ（全院・全医師）から候補を出します。</p>`));
    results.append(h(`<p class="note busy">検索中…</p>`));
    const my = ++seqNo;
    let hits: dbx.Patient[];
    try {
      hits = await dbx.suggestPatients(text);
    } catch (e) {
      if (my === seqNo) showDropbox(String((e as Error).message ?? e));
      return;
    }
    if (my !== seqNo || screen !== 'dropbox') return;
    results.replaceChildren();
    if (!hits.length) {
      const where = await dbx.caseRoot().catch(() => '');
      return results.append(h(`<p class="note">「${esc(text)}」に当たる症例フォルダは見つかりません。${where ? `（探した場所: ${esc(where)}）` : ''}</p>`));
    }
    // 同じカルテ番号が複数ある（別の院・別の医師）ときは、その旨を出して選んでもらう
    const dup = new Set(hits.filter((p, i) => hits.findIndex((x) => x.karte === p.karte) !== i).map((p) => p.karte));
    results.append(h(`<p class="note">${hits.length} 件の候補${dup.size ? '（同じ番号が複数あります。院・医師・名前で選んでください）' : ''}</p>`));
    const list = h(`<div class="list"></div>`);
    for (const p of hits) {
      const row = h(`<button class="prow">
        <span class="av">${esc(p.kana.slice(0, 1) || '?')}</span>
        <span class="prow-t"><b>${esc(p.kana || '—')}</b>
          <small><span class="mono">${p.karte}</span>　${esc(dbx.clinicLabel(p.clinic) || '—')}・${esc(p.doctor || '—')}${p.fullFace ? '・全顔' : ''}${dup.has(p.karte) ? '　<span class="dupmark">番号重複</span>' : ''}</small>
          <small>${esc(p.procedures || '—')}</small></span>${icon('chev', 18)}</button>`);
      row.onclick = () => showPatient(p);
      list.append(row);
    }
    results.append(list);
  };
  q.oninput = () => {
    dbxQuery = q.value;
    clearTimeout(timer);
    timer = window.setTimeout(run, 250);
  };
  run();
  if (!dbxQuery) q.focus();
}

async function showPatient(p: dbx.Patient) {
  setScreenClass('patient');
  app.replaceChildren(
    h(topBar(backBtn('検索に戻る'), esc(p.kana))),
    h(prog(0)),
    h(`<section class="card pinfo"><span class="mono kno">${p.karte}</span><span>${esc(dbx.clinicLabel(p.clinic) || '—')}・${esc(p.doctor || '—')}${p.fullFace ? '・全顔' : ''}</span>
      <small>${esc(p.procedures || '—')}</small></section>`),
    h(`<p class="note busy" id="st">フォルダを確認中…</p>`),
  );
  $('#back').onclick = () => showDropbox();
  let list: dbx.Session[];
  try {
    list = await dbx.sessions(p);
  } catch (e) {
    $('#st').replaceWith(h(alertBox(String((e as Error).message ?? e))));
    return;
  }
  if (!list.length) {
    $('#st').textContent = '写真がありません。';
    return;
  }
  $('#st').remove();
  let bi = Math.max(0, list.findIndex(dbx.isBefore));
  let ai = list.length - 1 === bi ? -1 : list.length - 1;
  const chips = (id: string, sel: number, none: boolean) =>
    `<div class="chips wrap" id="${id}">${none ? `<button class="chip ${sel < 0 ? 'on' : ''}" data-i="-1">読み込まない</button>` : ''}${list
      .map((s, i) => `<button class="chip ${i === sel ? 'on' : ''}" data-i="${i}">${esc(s.name)}<small>${s.files.length}枚</small></button>`)
      .join('')}</div>`;
  app.append(
    h(`<section class="card lane"><div class="lane-h"><i class="badge">B</i><b>術前</b></div>${chips('sb', bi, false)}</section>`),
    h(`<section class="card lane"><div class="lane-h"><i class="badge">A</i><b>術後</b></div>${chips('sa', ai, true)}</section>`),
    h(`<p class="note">今選んでいる写真は外して、ここで選んだ写真に入れ替えます。術式・経過・全顔も依頼文に反映します。</p>`),
  );
  const go = h(`<button class="btn" id="load"></button>`);
  const foot = h(`<div class="foot"></div>`);
  foot.append(go);
  app.append(foot);
  const label = () => (go.textContent = `読み込む（術前 ${list[bi].files.length}枚${ai >= 0 ? `・術後 ${list[ai].files.length}枚` : ''}）`);
  label();
  const bind = (id: string, set: (i: number) => void) =>
    $(`#${id}`)
      .querySelectorAll<HTMLButtonElement>('.chip')
      .forEach((b) => {
        b.onclick = () => {
          set(Number(b.dataset.i));
          $(`#${id}`).querySelectorAll('.chip').forEach((x) => x.classList.toggle('on', x === b));
          label();
        };
      });
  bind('sb', (i) => (bi = i));
  bind('sa', (i) => (ai = i));
  go.onclick = () => loadFromDropbox(p, list[bi], ai >= 0 ? list[ai] : null);
}

async function loadFromDropbox(p: dbx.Patient, b: dbx.Session, a: dbx.Session | null) {
  const all = [...b.files, ...(a?.files ?? [])];
  const ov = h(`<div class="overlay"><div class="box"><p id="msg">Dropbox から縮小版を取得中… 0 / ${all.length} 枚</p></div></div>`);
  document.body.append(ov);
  let got: File[];
  try {
    // 分類・プレビューは縮小版で行い、元サイズは書き出すペアの分だけ後で取る（通信量とメモリの節約）
    const th = await dbx.thumbnails(
      all.map((e) => e.path),
      (n) => ($('#msg', ov).textContent = `Dropbox から縮小版を取得中… ${n} / ${all.length} 枚`),
    );
    got = [];
    for (const [i, f] of th.entries()) {
      if (f) got.push(f);
      else {
        $('#msg', ov).textContent = `縮小版がない写真を取得中…（${all[i].name}）`;
        got.push(await dbx.download(all[i].path));
      }
    }
  } catch (e) {
    ov.remove();
    alert(String((e as Error).message ?? e));
    return;
  }
  ov.remove();
  const fetchers = all.map((e) => () => dbx.download(e.path));
  before.length = 0;
  after.length = 0;
  pairs = [];
  prompt.procedures = p.procedures;
  prompt.scope = p.fullFace ? '全顔モニター' : '部分モニター';
  const pr = a && PROGRESS_OPTIONS.find((o) => o.value.toLowerCase() === a.name.toLowerCase().replace(/\s/g, ''));
  if (pr) {
    progress = pr.value;
    prompt.progress = progressText(progress);
  }
  showHome();
  const nb = b.files.length;
  await addFiles('before', got.slice(0, nb), fetchers.slice(0, nb));
  if (a) await addFiles('after', got.slice(nb), fetchers.slice(nb));
}

function buildPairs() {
  pairs = makePairs(before, after).map((p) => ({
    angle: p.angle,
    before: newSide(p.before),
    after: newSide(p.after),
    use: true,
    layout,
  }));
}

// ---------- 画面2: ペアの一覧 ----------
const layoutSeg = (id: string, on: (k: Layout) => boolean, attr: string) =>
  `<div class="seg" ${id ? `id="${id}"` : ''} role="group" aria-label="並び">${(Object.keys(LAYOUT) as Layout[])
    .map(
      (k) =>
        `<button ${attr}="${k}" class="${on(k) ? 'on' : ''}" aria-label="${LAYOUT[k].label}">${icon(k, 18)}<span>${k === 'lr' ? '左右' : '上下'}</span></button>`,
    )
    .join('')}</div>`;

function showPairs() {
  screen = 'pairs';
  setScreenClass('pairs');
  app.replaceChildren(
    h(topBar(backBtn('写真に戻る'), 'ペア<small id="cnt"></small>', `<button class="ib" id="toPrompt" aria-label="依頼文を作る">${icon('copy')}</button>`)),
    h(prog(1)),
    h(`<div class="pairbar"><span class="note">並び（全部まとめて）</span>${layoutSeg('layout', (k) => pairs.length > 0 && pairs.every((p) => p.layout === k), 'data-l')}</div>`),
  );
  const listEl = h(`<div class="posts"></div>`);
  app.append(listEl);
  const fixEl = h(`<div></div>`);
  app.append(fixEl);
  const exp = h(`<div class="foot"><button class="btn" id="export">${icon('share', 18)}<span id="nUse"></span></button></div>`);
  app.append(exp);
  const updateCount = () => {
    const n = pairs.filter((p) => p.use).length;
    $('#cnt').textContent = `${n} / ${pairs.length}`;
    $('#nUse').textContent = n ? `書き出す（${n}枚）` : '書き出すペアを選んでください';
    $<HTMLButtonElement>('#export').disabled = !n;
  };

  const drawList = () => {
    listEl.replaceChildren();
    if (!pairs.length) listEl.append(h(`<p class="note">同じ方向の術前・術後がそろった写真がありません。下の「分類を直す」で方向を変えてください。</p>`));
    pairs.forEach((p, i) => {
      const card = h(`<article class="post ${p.use ? '' : 'off'}">
        <div class="post-h">
          <button class="ck" aria-pressed="${p.use}" aria-label="書き出しに使う">${icon('check', 16)}</button>
          <select class="anglesel" aria-label="方向">${ANGLES.map(
            (g) => `<option value="${g}" ${g === p.angle ? 'selected' : ''}>${ANGLE_LABEL[g]}</option>`,
          ).join('')}</select>
          ${layoutSeg('', (k) => p.layout === k, 'data-pl')}
        </div>
        <button class="preview" data-act="e" aria-label="位置・ぼかしを調整"></button>
        <div class="post-f">
          <button class="ib sm" data-act="b" aria-label="術前の写真を選び直す"><b>B</b>${icon('swap', 16)}</button>
          <button class="ib sm" data-act="a" aria-label="術後の写真を選び直す"><b>A</b>${icon('swap', 16)}</button>
          <button class="ib sm cmp" data-act="c" aria-label="押している間、色補正なしで表示">${icon('compare', 20)}</button>
          <span class="note diff">${diffNote(p)}</span>
          <button class="pill" data-act="e">${icon('sliders', 16)}調整</button>
        </div></article>`);
      const prev = $('.preview', card);
      prev.append(renderPair(p, p.layout, opts(), 0.4));
      const cmp = $<HTMLButtonElement>('.cmp', card);
      let raw: HTMLCanvasElement | null = null;
      const showRaw = (on: boolean) => {
        if (on) raw ??= renderPair(p, p.layout, { ...opts(), colorMatch: 0 }, 0.4);
        prev.replaceChildren(on ? raw! : renderPair(p, p.layout, opts(), 0.4));
        cmp.classList.toggle('on', on);
      };
      cmp.onpointerdown = (e) => {
        e.preventDefault();
        showRaw(true);
      };
      cmp.onpointerup = cmp.onpointerleave = cmp.onpointercancel = () => cmp.classList.contains('on') && showRaw(false);
      cmp.oncontextmenu = (e) => e.preventDefault();
      const ck = $<HTMLButtonElement>('.ck', card);
      ck.onclick = () => {
        p.use = !p.use;
        ck.setAttribute('aria-pressed', String(p.use));
        card.classList.toggle('off', !p.use);
        updateCount();
      };
      // 並び（左右／上下）をこのペアだけ変える
      card.querySelectorAll<HTMLButtonElement>('button[data-pl]').forEach((b) => {
        b.onclick = () => {
          p.layout = b.dataset.pl as Layout;
          layout = p.layout;
          showPairs();
        };
      });
      // 方向の付け替え（配置のルール・書き出しのファイル名も変わる）
      $<HTMLSelectElement>('.anglesel', card).onchange = (e) => {
        p.angle = (e.target as HTMLSelectElement).value as Angle;
        drawList();
      };
      card.querySelectorAll<HTMLButtonElement>('button[data-act]').forEach((b) => {
        b.onclick = () => {
          const act = b.dataset.act;
          if (act === 'c') return;
          if (act === 'e') showEditor(i);
          else chooseShot(p, act === 'b' ? 'before' : 'after', drawList);
        };
      });
      listEl.append(card);
    });
    // 分類の手直し
    const unpaired = [...before.map((s) => ['術前', s] as const), ...after.map((s) => ['術後', s] as const)].filter(
      ([, s]) => !pairs.some((p) => p.before.shot === s || p.after.shot === s),
    );
    fixEl.replaceChildren();
    if (unpaired.length) {
      const fix = h(`<details class="card fix"><summary>${icon('photos', 18)}分類を直す<span class="note">ペアに使っていない写真 ${unpaired.length} 枚</span></summary></details>`);
      unpaired.forEach(([lab, s]) => {
        const row = h(`<div class="fixrow"><span class="badge sm">${lab === '術前' ? 'B' : 'A'}</span><select aria-label="方向">${ANGLES.map(
          (a) => `<option value="${a}" ${a === s.angle ? 'selected' : ''}>${ANGLE_LABEL[a]}</option>`,
        ).join('')}</select></div>`);
        row.prepend(thumb(s, 56));
        $<HTMLSelectElement>('select', row).onchange = (e) => {
          s.angle = (e.target as HTMLSelectElement).value as Angle;
          const keep = pairs;
          buildPairs();
          // 既存ペアの調整は引き継ぐ
          for (const p of pairs) {
            const old = keep.find((k) => k.angle === p.angle);
            if (old && old.before.shot === p.before.shot && old.after.shot === p.after.shot) Object.assign(p, old);
          }
          drawList();
        };
        fix.append(row);
      });
      fixEl.append(fix);
    }
    updateCount();
  };
  drawList();

  $('#back').onclick = showHome;
  $('#layout')
    .querySelectorAll<HTMLButtonElement>('button')
    .forEach((b) => {
      b.onclick = () => {
        layout = b.dataset.l as Layout;
        for (const p of pairs) p.layout = layout;
        showPairs();
      };
    });
  $('#export').onclick = showExportSheet;
  $('#toPrompt').onclick = showPrompt;
}

/** 書き出しの設定（目元・表記・背景・色合わせ）をまとめたシート */
function showExportSheet() {
  const use = pairs.filter((p) => p.use);
  if (!use.length) return;
  const ov = h(`<div class="overlay sheet-wrap"><div class="sheet" role="dialog" aria-label="書き出し">
    <div class="grab"></div>
    <div class="sheet-h"><b>書き出し</b><span class="note">${use.length}枚</span>
      <button class="ib" id="close" aria-label="閉じる">${icon('close')}</button></div>
    ${prog(2)}
    <div class="sheet-prev"></div>
    <div class="chips tg">
      <button class="chip tgl" data-t="blur">${icon('blur', 18)}目元ぼかし</button>
      <button class="chip tgl" data-t="labels">${icon('text', 18)}BEFORE / AFTER</button>
      <button class="chip tgl" data-t="black">${icon('bg', 18)}背景を黒に</button>
    </div>
    <label class="slrow">${icon('color', 18)}<span>色合わせ</span><input type="range" id="color" min="0" max="1" step="0.1" value="${settings.colorMatch}"><small id="vColor"></small></label>
    <button class="btn" id="save">${icon('share', 18)}${use.length}枚を写真に保存</button>
    <button class="btn ghost" id="singles">1枚ずつ書き出す（Canva で個別に差し込む用）</button>
  </div></div>`);
  document.body.append(ov);
  const prev = $('.sheet-prev', ov);
  const state: Record<string, () => boolean> = { blur: () => blurOn, labels: () => settings.labels, black: () => settings.blackBg };
  const draw = () => {
    prev.replaceChildren(renderPair(use[0], use[0].layout, opts(), 0.4));
    ov.querySelectorAll<HTMLButtonElement>('.tgl').forEach((b) => b.setAttribute('aria-pressed', String(state[b.dataset.t!]())));
    $('#vColor', ov).textContent = `${Math.round(settings.colorMatch * 100)}%`;
  };
  draw();
  ov.querySelectorAll<HTMLButtonElement>('.tgl').forEach((b) => {
    b.onclick = () => {
      const t = b.dataset.t;
      if (t === 'blur') blurOn = !blurOn;
      if (t === 'labels') settings.labels = !settings.labels;
      if (t === 'black') settings.blackBg = !settings.blackBg;
      saveSettings(settings);
      draw();
    };
  });
  const color = $<HTMLInputElement>('#color', ov);
  color.oninput = () => ($('#vColor', ov).textContent = `${Math.round(Number(color.value) * 100)}%`);
  color.onchange = () => {
    settings.colorMatch = Number(color.value);
    saveSettings(settings);
    draw();
  };
  const close = () => {
    ov.remove();
    showPairs();
  };
  $('#close', ov).onclick = close;
  ov.onclick = (e) => e.target === ov && close();
  $('#save', ov).onclick = () => {
    close();
    exportPairs(false);
  };
  $('#singles', ov).onclick = () => {
    close();
    exportPairs(true);
  };
}

function diffNote(p: PairState) {
  const d = Math.abs(p.before.shot.a.yaw - p.after.shot.a.yaw) + Math.abs(p.before.shot.a.pitch - p.after.shot.a.pitch);
  const g = colorPlan(p.before.shot.a, p.after.shot.a, 1);
  const side = g.darker === 'before' ? '術前' : g.darker === 'after' ? '術後' : '';
  return `向きの差 ${d.toFixed(0)}°${side ? `・${side}の肌を明るさ差 ${g.dL.toFixed(0)} 分補正` : ''}`;
}

/** 同じ角度の候補から選び直す */
function chooseShot(p: PairState, which: 'before' | 'after', redraw: () => void) {
  const list = (which === 'before' ? before : after)
    .slice()
    .sort((x, y) => (x.angle === p.angle ? 0 : 1) - (y.angle === p.angle ? 0 : 1));
  const ov = h(`<div class="overlay"><div class="box wide"><p><b>${which === 'before' ? '術前' : '術後'}の写真を選ぶ</b>（${ANGLE_LABEL[p.angle]}）</p>
    <div class="pickgrid"></div><button class="btn ghost" id="close">閉じる</button></div></div>`);
  const grid = $('.pickgrid', ov);
  for (const s of list) {
    const b = h(`<button class="pick ${p[which].shot === s ? 'on' : ''}"><span>${ANGLE_LABEL[s.angle]}</span></button>`);
    b.prepend(thumb(s, 140));
    b.onclick = () => {
      p[which] = newSide(s);
      ov.remove();
      redraw();
    };
    grid.append(b);
  }
  $('#close', ov).onclick = () => ov.remove();
  document.body.append(ov);
}

// ---------- 画面3: 位置・ぼかしの調整（src/editor.ts） ----------
function showEditor(index: number) {
  screen = 'edit';
  setScreenClass('edit');
  const p = pairs[index];
  openEditor(app, {
    pair: p,
    layout: p.layout,
    blurOn,
    colorMatch: settings.colorMatch,
    blurSize: settings.blurSize,
    opts,
    setColorMatch: (v) => {
      settings.colorMatch = v;
      saveSettings(settings);
    },
    onCancel: showPairs,
    onDone: (r) => {
      p.before = r.before;
      p.after = r.after;
      blurOn = r.blurOn;
      showPairs();
    },
  });
}

// ---------- 書き出し ----------
async function exportPairs(singles: boolean) {
  const use = pairs.filter((p) => p.use);
  if (!use.length) return alert('書き出すペアにチェックを入れてください。');
  const ov = h(`<div class="overlay"><div class="box">
    <p id="msg">高画質で書き出し中…</p><div class="progress"><div></div></div>
    <div id="after" class="hidden"><button class="btn" id="share">写真に保存する</button>
      <button class="btn ghost" id="close">閉じる</button></div></div></div>`);
  document.body.append(ov);
  await new Promise((r) => setTimeout(r, 60));
  const files: File[] = [];
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
  try {
    for (const p of use) {
      for (const s of [p.before.shot, p.after.shot]) {
        if (s.full) continue;
        // Dropbox の写真は、書き出すペアの分だけ元サイズをダウンロードする
        if (s.fetchFull) $('#msg', ov).textContent = `元サイズの写真をダウンロード中…（${s.name}）`;
        s.full = await loadPhoto(s.fetchFull ? await s.fetchFull() : s.file, 3200);
      }
      $('#msg', ov).textContent = '高画質で書き出し中…';
      const name = `${stamp}_${p.angle}_${p.layout}`;
      const o = opts();
      if (singles) {
        const r = renderSingles(p, p.layout, o);
        files.push(await toFile(r.before, `${name}_before.jpg`), await toFile(r.after, `${name}_after.jpg`));
      } else {
        files.push(await toFile(renderPair(p, p.layout, o), `${name}.jpg`));
      }
    }
  } catch (e) {
    console.error(e);
    $('#msg', ov).textContent = '書き出しに失敗しました。もう一度お試しください。';
  } finally {
    // メモリ節約: 高解像度画像は書き出し後に手放す
    for (const p of use) for (const s of [p.before.shot, p.after.shot]) s.full = undefined;
  }
  $('.progress', ov).classList.add('hidden');
  $('#after', ov).classList.remove('hidden');
  if (!files.length) {
    $('#share', ov).classList.add('hidden');
  } else {
    $('#msg', ov).textContent = `${files.length} 枚の書き出しが完了しました。`;
    const canShare = !!navigator.canShare?.({ files });
    if (!canShare) $('#share', ov).textContent = 'ダウンロードする';
    $('#share', ov).onclick = async () => {
      if (canShare) {
        try {
          await navigator.share({ files });
        } catch {
          /* キャンセル */
        }
      } else {
        for (const f of files) {
          const a = document.createElement('a');
          a.href = URL.createObjectURL(f);
          a.download = f.name;
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 10000);
        }
      }
    };
  }
  $('#close', ov).onclick = () => ov.remove();
}

function toFile(c: HTMLCanvasElement, name: string): Promise<File> {
  return new Promise((res, rej) =>
    c.toBlob((b) => (b ? res(new File([b], name, { type: 'image/jpeg' })) : rej(new Error('toBlob'))), 'image/jpeg', 0.92),
  );
}

// ---------- 画面4: 依頼文 ----------
function showPrompt() {
  const from = screen;
  screen = 'prompt';
  setScreenClass('prompt');
  const chip = (on: boolean, attr: string, label: string) => `<button class="chip ${on ? 'on' : ''}" ${attr}>${label}</button>`;
  app.replaceChildren(
    h(topBar(backBtn('戻る'), '依頼文')),
    h(prog(3)),
    h(`<section class="card form">
      <label class="fld"><span>術式</span>
        <input id="procedures" value="${esc(prompt.procedures)}" placeholder="鼻フル(肋)_貴族猫" autocomplete="off">
        <small class="note">フォルダ名の術式部分をそのまま貼れます</small></label>
      <div class="fld"><span>経過</span><div class="chips wrap" id="pg">${PROGRESS_OPTIONS.map((o) =>
        chip(o.value === progress, `data-v="${o.value}"`, o.label),
      ).join('')}</div></div>
      <div class="fld"><span>性別・範囲</span><div class="chips wrap">
        <span class="chips" id="sex">${chip(prompt.sex === '女性', '', '女性')}${chip(prompt.sex === '男性', '', '男性')}</span>
        <span class="chips" id="scope">${chip(prompt.scope === '部分モニター', '', '部分')}${chip(prompt.scope === '全顔モニター', '', '全顔')}</span>
      </div></div>
      <div class="fld"><span>そのほか</span><div class="chips wrap">
        <button class="chip tgl" id="rev" aria-pressed="${prompt.revision}">他院修正</button>
        <button class="chip tgl" id="en" aria-pressed="${prompt.english}">英訳を付ける</button></div></div>
      <label class="fld"><span>悩み</span><textarea id="concern" rows="2" placeholder="鼻先が丸い、中顔面が平坦">${esc(prompt.concern)}</textarea></label>
      <label class="fld"><span>ひとこと</span><textarea id="comment" rows="3" placeholder="こだわり・施術のポイント">${esc(prompt.comment)}</textarea></label>
    </section>`),
    h(`<p class="note">${icon('lock', 14)}患者様の氏名・IDは入れないでください。</p>`),
    h(`<pre class="promptbox" id="out" aria-label="依頼文のプレビュー"></pre>`),
    h(`<div class="foot row2">
      <button class="btn" id="copy">${icon('copy', 18)}<span>コピーする</span></button>
      <a class="btn ghost" href="https://chatgpt.com/" target="_blank" rel="noopener">ChatGPT ${icon('ext', 16)}</a></div>`),
  );
  const out = $('#out');
  const update = () => (out.textContent = buildPrompt(prompt));
  update();
  const bindText = (id: string, key: 'procedures' | 'concern' | 'comment') => {
    ($(`#${id}`) as HTMLInputElement).oninput = (e) => {
      prompt[key] = (e.target as HTMLInputElement).value;
      update();
    };
  };
  bindText('procedures', 'procedures');
  bindText('concern', 'concern');
  bindText('comment', 'comment');
  const group = (id: string, set: (b: HTMLButtonElement) => void) =>
    $(`#${id}`)
      .querySelectorAll<HTMLButtonElement>('.chip')
      .forEach((b) => {
        b.onclick = () => {
          $(`#${id}`).querySelectorAll('.chip').forEach((x) => x.classList.toggle('on', x === b));
          set(b);
          update();
        };
      });
  group('pg', (b) => {
    progress = b.dataset.v as Progress;
    prompt.progress = progressText(progress);
  });
  group('sex', (b) => (prompt.sex = b.textContent as PromptInput['sex']));
  group('scope', (b) => (prompt.scope = b.textContent === '全顔' ? '全顔モニター' : '部分モニター'));
  const toggle = (id: string, key: 'revision' | 'english') => {
    const b = $(`#${id}`);
    b.onclick = () => {
      prompt[key] = !prompt[key];
      b.setAttribute('aria-pressed', String(prompt[key]));
      update();
    };
  };
  toggle('rev', 'revision');
  toggle('en', 'english');
  $('#copy').onclick = async () => {
    const b = $('#copy');
    try {
      await navigator.clipboard.writeText(buildPrompt(prompt));
      b.classList.add('done');
      $('span', b).textContent = 'コピーしました';
      setTimeout(() => {
        b.classList.remove('done');
        $('span', b).textContent = 'コピーする';
      }, 1600);
    } catch {
      alert('コピーできませんでした。上の文章を長押ししてコピーしてください。');
    }
  };
  $('#back').onclick = () => (from === 'pairs' ? showPairs() : showHome());
}

// Dropbox のログインから戻ってきたとき
dbx
  .handleRedirect()
  .then((back) => (back ? showDropbox() : showHome()))
  .catch((e) => showDropbox(String(e.message ?? e)));

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register(BASE + 'sw.js').catch(console.error);
}

// 開発時のテスト用: テスト写真を URL から読み込む
if (import.meta.env.DEV) {
  (window as unknown as { __cp: unknown }).__cp = {
    async load(side: 'before' | 'after', urls: string[]) {
      const files = await Promise.all(
        urls.map(async (u) => {
          const b = await (await fetch(u)).blob();
          return new File([b], u.split('/').pop()!, { type: b.type });
        }),
      );
      await addFiles(side, files);
    },
    state: () => ({ before, after, pairs }),
    showPairs: () => {
      buildPairs();
      showPairs();
    },
    showEditor,
    exportPairs,
  };
}
