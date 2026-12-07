import './style.css';
import { analyze, loadModels, type Ellipse } from './detect';
import { ANGLES, ANGLE_LABEL, classify, makePairs, type Angle, type Shot } from './classify';
import {
  LAYOUT,
  cellSize,
  colorPlan,
  newSide,
  renderPair,
  renderSide,
  renderSingles,
  sideMatrix,
  apply,
  scaleOf,
  invDelta,
  NO_ADJUST,
  type Layout,
  type Options,
  type PairState,
  type Side,
} from './render';
import { PROGRESS_OPTIONS, afterLabel, buildPrompt, progressText, type Progress, type PromptInput } from './prompt';
import { loadSettings, saveSettings } from './settings';
import * as dbx from './dropbox';

const BASE = import.meta.env.BASE_URL;
const app = document.getElementById('app')!;
const settings = loadSettings();

// ---------- 状態 ----------
const before: Shot[] = [];
const after: Shot[] = [];
let progress: Progress = '6M';
let pairs: (PairState & { use: boolean })[] = [];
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

// ---------- 画面1: 写真を選ぶ ----------
function showHome() {
  screen = 'home';
  const count = (list: Shot[]) => {
    const by = new Map<Angle, number>();
    for (const s of list) by.set(s.angle, (by.get(s.angle) ?? 0) + 1);
    return ANGLES.filter((a) => by.get(a))
      .map((a) => `${ANGLE_LABEL[a]} ${by.get(a)}`)
      .join('、');
  };
  const status =
    modelsState === 'loading'
      ? '準備中…（初回のみ少し時間がかかります）'
      : modelsState === 'error'
        ? '⚠️ 解析の準備に失敗しました。ネットにつないで再読み込みしてください。'
        : '';
  app.replaceChildren(
    h(`<div class="bar"><div class="side"></div><div class="title">症例投稿メーカー</div>
      <div class="side r"><button class="link ${before.length || after.length ? '' : 'hidden'}" id="reset">やり直す</button></div></div>`),
  );
  if (status) app.append(h(`<p class="note">${status}</p>`));
  app.append(h(`<button class="btn ghost" id="fromDropbox" ${loading ? 'disabled' : ''}>Dropbox から患者を選ぶ</button>`));
  const box = (side: 'before' | 'after', title: string, list: Shot[]) => {
    const busy = loading?.side === side;
    const el = h(`<div class="list"><div class="row"><b>${title}</b>
        <button class="btn small" id="pick-${side}" ${loading ? 'disabled' : ''}>写真を選ぶ</button></div>
      <div class="row col"><div class="note">${
        busy
          ? `解析中… ${loading!.done} / ${loading!.total} 枚`
          : list.length
            ? `${list.length} 枚：${count(list) || '—'}`
            : 'まだ選んでいません（複数枚まとめて選べます）'
      }</div><div class="thumbs"></div></div></div>`);
    const th = $('.thumbs', el);
    list.slice(0, 40).forEach((s) => th.append(thumb(s, 64)));
    return el;
  };
  app.append(box('before', '① 術前の写真', before));
  const ab = box('after', '② 術後の写真', after);
  const sel = h(`<div class="row">経過<select id="progress">${PROGRESS_OPTIONS.map(
    (o) => `<option value="${o.value}" ${o.value === progress ? 'selected' : ''}>${o.label}</option>`,
  ).join('')}</select></div>`);
  ab.append(sel);
  app.append(ab);
  app.append(h(`<div class="spacer"></div>`));
  app.append(
    h(`<button class="btn" id="go" ${before.length && after.length && !loading ? '' : 'disabled'}>③ 角度ごとにペアを作る</button>`),
  );
  app.append(h(`<button class="btn ghost" id="toPrompt">タイトル・キャプションの依頼文を作る</button>`));
  app.append(h(`<p class="note">写真はこの端末の中だけで処理し、外部には送信しません。</p>`));

  $('#pick-before').onclick = async () => addFiles('before', await pickFiles());
  $('#pick-after').onclick = async () => addFiles('after', await pickFiles());
  $<HTMLSelectElement>('#progress').onchange = (e) => {
    progress = (e.target as HTMLSelectElement).value as Progress;
    prompt.progress = progressText(progress);
  };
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
  app.replaceChildren(
    h(`<div class="bar"><div class="side"><button class="link" id="back">‹ 戻る</button></div><div class="title">Dropbox</div>
      <div class="side r"><button class="link ${dbx.isLoggedIn() ? '' : 'hidden'}" id="logout">ログアウト</button></div></div>`),
  );
  if (error) app.append(h(`<p class="note">⚠️ ${esc(error)}</p>`));
  $('#back').onclick = showHome;
  $('#logout').onclick = () => {
    if (!confirm('この端末の Dropbox ログインを解除しますか？')) return;
    dbx.logout();
    showDropbox();
  };
  if (!dbx.isLoggedIn()) {
    app.append(h(`<p class="note">Dropbox の症例写真フォルダから、術前・術後の写真をまとめて読み込みます。最初に一度だけ Dropbox へのログインが必要です。</p>`));
    app.append(h(`<button class="btn" id="login">Dropbox にログイン</button>`));
    $('#login').onclick = () => dbx.login().catch((e) => showDropbox(String(e.message ?? e)));
    return;
  }
  app.append(h(`<div class="list"><div class="row">医師<div class="seg" id="doctor">${dbx.DOCTORS.map(
    (d) => `<button data-d="${d.name}" class="${settings.doctor === d.name ? 'on' : ''}">${d.name}</button>`,
  ).join('')}</div></div><div class="row col"><div>カルテ番号 または 名前（カナ）</div>
    <input id="q" inputmode="search" enterkeyhint="search" autocomplete="off" value="${esc(dbxQuery)}" placeholder="23047 / イガラシ"></div></div>`));
  const results = h(`<div></div>`);
  app.append(results);
  const q = $<HTMLInputElement>('#q');
  let patients: dbx.Patient[] | null = null;
  const render = () => {
    if (!patients) return;
    const hits = dbx.searchPatients(patients, dbxQuery);
    results.replaceChildren();
    if (!dbxQuery.trim()) return results.append(h(`<p class="note">${esc(settings.doctor)}先生のフォルダに ${patients.length} 人の症例があります。</p>`));
    if (!hits.length) return results.append(h(`<p class="note">見つかりません。</p>`));
    const list = h(`<div class="list"></div>`);
    for (const p of hits.slice(0, 30)) {
      const row = h(`<button class="row dbxrow"><div><b>${esc(p.kana)}</b>　${p.karte}<span class="sub">（${esc(p.doctor)}${p.fullFace ? '・全顔' : ''}）</span>
        <div class="sub">${esc(p.procedures || '—')}</div></div><span>›</span></button>`);
      row.onclick = () => showPatient(p);
      list.append(row);
    }
    results.append(list);
  };
  q.oninput = () => {
    dbxQuery = q.value;
    render();
  };
  results.append(h(`<p class="note">症例フォルダを読み込み中…</p>`));
  $('#doctor')
    .querySelectorAll<HTMLButtonElement>('button')
    .forEach((b) => {
      b.onclick = () => {
        settings.doctor = b.dataset.d!;
        saveSettings(settings);
        showDropbox();
      };
    });
  dbx
    .allPatients(settings.doctor)
    .then((list) => {
      patients = list;
      if (screen === 'dropbox') render();
    })
    .catch((e) => screen === 'dropbox' && showDropbox(String(e.message ?? e)));
  if (!dbxQuery) q.focus();
}

async function showPatient(p: dbx.Patient) {
  app.replaceChildren(
    h(`<div class="bar"><div class="side"><button class="link" id="back">‹ 検索</button></div><div class="title">${esc(p.kana)}</div><div class="side r"></div></div>`),
    h(`<p class="note">${p.karte}（${esc(p.doctor)}）${esc(p.procedures)}</p>`),
    h(`<p class="note" id="st">フォルダを確認中…</p>`),
  );
  $('#back').onclick = () => showDropbox();
  let list: dbx.Session[];
  try {
    list = await dbx.sessions(p);
  } catch (e) {
    $('#st').textContent = '⚠️ ' + String((e as Error).message ?? e);
    return;
  }
  if (!list.length) {
    $('#st').textContent = '写真がありません。';
    return;
  }
  $('#st').remove();
  let bi = Math.max(0, list.findIndex(dbx.isBefore));
  let ai = list.length - 1 === bi ? -1 : list.length - 1;
  const opt = (sel: number) =>
    list.map((s, i) => `<option value="${i}" ${i === sel ? 'selected' : ''}>${esc(s.name)}（${s.files.length}枚）</option>`).join('');
  app.append(
    h(`<div class="list">
    <div class="row">① 術前<select id="sb">${opt(bi)}</select></div>
    <div class="row">② 術後<select id="sa"><option value="-1" ${ai < 0 ? 'selected' : ''}>読み込まない</option>${opt(ai)}</select></div></div>`),
  );
  const go = h(`<button class="btn" id="load"></button>`);
  app.append(go, h(`<p class="note">今選んでいる写真は外して、ここで選んだ写真に入れ替えます。術式・経過・全顔も依頼文に反映します。</p>`));
  const label = () => (go.textContent = `読み込む（術前 ${list[bi].files.length}枚${ai >= 0 ? `・術後 ${list[ai].files.length}枚` : ''}）`);
  label();
  $<HTMLSelectElement>('#sb').onchange = (e) => ((bi = +(e.target as HTMLSelectElement).value), label());
  $<HTMLSelectElement>('#sa').onchange = (e) => ((ai = +(e.target as HTMLSelectElement).value), label());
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
  }));
}

// ---------- 画面2: ペアの一覧 ----------
function showPairs() {
  screen = 'pairs';
  app.replaceChildren(
    h(`<div class="bar"><div class="side"><button class="link" id="back">‹ 写真</button></div>
      <div class="title">ペアの確認</div><div class="side r"></div></div>`),
  );
  app.append(
    h(`<div class="list">
      <div class="row">書き出す形<div class="seg" id="layout">${(Object.keys(LAYOUT) as Layout[])
        .map((k) => `<button data-l="${k}" class="${layout === k ? 'on' : ''}">${k === 'lr' ? '左右' : '上下'}</button>`)
        .join('')}</div></div>
      <div class="row">目元ぼかし<label class="switch"><input type="checkbox" id="blur" ${blurOn ? 'checked' : ''}><span></span></label></div>
      <div class="row col"><div>色合わせ（暗い方を明るい方へ） <span class="note" id="vColor"></span></div>
        <input type="range" id="color" min="0" max="1" step="0.1" value="${settings.colorMatch}"></div>
      <div class="row">背景を真っ黒に<label class="switch"><input type="checkbox" id="black" ${settings.blackBg ? 'checked' : ''}><span></span></label></div>
      <div class="row">BEFORE / AFTER の表記<label class="switch"><input type="checkbox" id="labels" ${settings.labels ? 'checked' : ''}><span></span></label></div>
    </div>`),
  );
  $('#vColor').textContent = `${Math.round(settings.colorMatch * 100)}%`;

  const listEl = h(`<div></div>`);
  app.append(listEl);
  const drawList = () => {
    listEl.replaceChildren();
    if (!pairs.length) listEl.append(h(`<p class="note">同じ角度の術前・術後がそろった写真がありません。下の「分類を直す」で角度を変えてください。</p>`));
    pairs.forEach((p, i) => {
      const card = h(`<div class="card">
        <div class="row"><label class="check"><input type="checkbox" ${p.use ? 'checked' : ''}>
          <select class="anglesel" aria-label="方向">${ANGLES.map(
            (g) => `<option value="${g}" ${g === p.angle ? 'selected' : ''}>${ANGLE_LABEL[g]}</option>`,
          ).join('')}</select></label>
          <span class="note">${diffNote(p)}</span></div>
        <div class="preview"></div>
        <button class="cmp" data-act="c">押している間、色補正なしで表示</button>
        <div class="btns3">
          <button class="btn ghost" data-act="b">術前を変える</button>
          <button class="btn ghost" data-act="a">術後を変える</button>
          <button class="btn ghost" data-act="e">位置・ぼかし</button></div></div>`);
      const prev = $('.preview', card);
      prev.append(renderPair(p, layout, opts(), 0.4));
      const cmp = $<HTMLButtonElement>('.cmp', card);
      let raw: HTMLCanvasElement | null = null;
      const showRaw = (on: boolean) => {
        if (on) raw ??= renderPair(p, layout, { ...opts(), colorMatch: 0 }, 0.4);
        prev.replaceChildren(on ? raw! : renderPair(p, layout, opts(), 0.4));
        cmp.classList.toggle('on', on);
      };
      cmp.onpointerdown = (e) => {
        e.preventDefault();
        showRaw(true);
      };
      cmp.onpointerup = cmp.onpointerleave = cmp.onpointercancel = () => cmp.classList.contains('on') && showRaw(false);
      $<HTMLInputElement>('input', card).onchange = (e) => (p.use = (e.target as HTMLInputElement).checked);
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
    const fix = h(`<details class="list fix"><summary class="row">分類を直す（ペアに使っていない写真 ${unpaired.length} 枚）</summary></details>`);
    unpaired.forEach(([lab, s]) => {
      const row = h(`<div class="row"><span class="tag">${lab}</span><select>${ANGLES.map(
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
    listEl.append(fix);
  };
  drawList();

  app.append(h(`<div class="spacer"></div>`));
  app.append(h(`<button class="btn" id="export">チェックしたペアを書き出す</button>`));
  app.append(h(`<button class="btn ghost" id="exportSingles">1枚ずつ書き出す（Canvaで個別に差し込む用）</button>`));
  app.append(h(`<button class="btn ghost" id="toPrompt">タイトル・キャプションの依頼文を作る</button>`));

  $('#back').onclick = showHome;
  $('#layout').querySelectorAll('button').forEach((b) => {
    b.onclick = () => {
      layout = b.dataset.l as Layout;
      showPairs();
    };
  });
  $<HTMLInputElement>('#blur').onchange = (e) => {
    blurOn = (e.target as HTMLInputElement).checked;
    drawList();
  };
  $<HTMLInputElement>('#color').onchange = (e) => {
    settings.colorMatch = Number((e.target as HTMLInputElement).value);
    saveSettings(settings);
    $('#vColor').textContent = `${Math.round(settings.colorMatch * 100)}%`;
    drawList();
  };
  $<HTMLInputElement>('#black').onchange = (e) => {
    settings.blackBg = (e.target as HTMLInputElement).checked;
    saveSettings(settings);
    drawList();
  };
  $<HTMLInputElement>('#labels').onchange = (e) => {
    settings.labels = (e.target as HTMLInputElement).checked;
    saveSettings(settings);
    drawList();
  };
  $('#export').onclick = () => exportPairs(false);
  $('#exportSingles').onclick = () => exportPairs(true);
  $('#toPrompt').onclick = showPrompt;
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

// ---------- 画面3: 位置・ぼかしの調整 ----------
function showEditor(index: number) {
  screen = 'edit';
  const p = pairs[index];
  let which: 'before' | 'after' = 'before';
  // 編集用のコピー
  const copy = (s: Side): Side => ({
    shot: s.shot,
    adj: { lr: { ...s.adj.lr }, tb: { ...s.adj.tb } },
    blurs: s.blurs.map((e) => ({ ...e })),
  });
  const work = { before: copy(p.before), after: copy(p.after) };
  let selected = -1;
  const { CW: fw, CH: fh } = cellSize(layout);
  const k = Math.min(1, 640 / Math.max(fw, fh));
  const CW = Math.round(fw * k);
  const CH = Math.round(fh * k);

  app.replaceChildren(
    h(`<div class="bar"><div class="side"><button class="link" id="cancel">キャンセル</button></div>
      <div class="title">${ANGLE_LABEL[p.angle]}（${LAYOUT[layout].label}）</div>
      <div class="side r"><button class="link" id="done"><b>完了</b></button></div></div>`),
    h(`<div class="seg wide" id="which"><button data-w="before" class="on">術前</button><button data-w="after">術後</button></div>`),
  );
  // 写真が画面を占領しないよう、高さは画面の 48% までに収める（操作ボタンが常に見える）
  const outer = h(`<div class="stage-wrap"></div>`);
  const stage = h(`<div class="stage" style="width:min(100%, calc(48vh * ${(CW / CH).toFixed(4)}))"></div>`);
  const cv = document.createElement('canvas');
  cv.width = CW;
  cv.height = CH;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${CW} ${CH}`);
  stage.append(cv, svg);
  outer.append(stage);
  app.append(outer);
  app.append(
    h(`<div class="list"><div class="row col"><div>傾き <span class="note" id="vRot"></span></div>
      <div class="rotrow"><button class="btn ghost small" id="rotL">↺</button>
      <input type="range" id="rot" min="-20" max="20" step="0.5">
      <button class="btn ghost small" id="rotR">↻</button></div></div></div>`),
  );
  app.append(h(`<p class="note">術後は顔の特徴点で術前に自動で重ねています。術前を動かすと術後も一緒に動きます。<br>
    1本指でドラッグ → 移動、2本指でピンチ → 拡大・縮小、2本指でひねる → 傾き。ぼかし（点線）はタップで選んでから動かせます。</p>`));
  app.append(
    h(`<div class="btns">
      <button class="btn ghost" id="add">＋ ぼかしを追加</button>
      <button class="btn ghost" id="del" disabled>選んだぼかしを削除</button>
      <button class="btn ghost" id="auto">自動配置に戻す</button>
      <button class="btn ghost" id="onion">重ねて確認</button></div>`),
  );

  const ctx = cv.getContext('2d')!;
  let raf = 0;
  const side = () => work[which];
  const wp = () => ({ angle: p.angle, before: work.before, after: work.after });
  const tf = () => sideMatrix(wp(), which, layout, CW, CH);
  let onion = false;
  const draw = () => {
    raf = 0;
    const g = colorPlan(work.before.shot.a, work.after.shot.a, settings.colorMatch);
    const o = { ...opts(), labels: false };
    const other = which === 'before' ? 'after' : 'before';
    ctx.globalAlpha = 1;
    ctx.drawImage(renderSide(side(), tf(), CW, CH, which === 'before' ? g.before : g.after, o, '', layout), 0, 0);
    if (onion) {
      ctx.globalAlpha = 0.5;
      ctx.drawImage(renderSide(work[other], sideMatrix(wp(), other, layout, CW, CH), CW, CH, g[other], { ...o, blurOn: false }, '', layout), 0, 0);
      ctx.globalAlpha = 1;
    }
    const M = tf();
    const s = scaleOf(M);
    svg.innerHTML = blurOn
      ? side()
          .blurs.map((e, i) => {
            const rx = e.rx * s * settings.blurSize;
            const ry = e.ry * s * settings.blurSize;
            const c = apply(M, e.cx, e.cy);
            return `<ellipse cx="${c.x}" cy="${c.y}" rx="${rx}" ry="${ry}" fill="none"
              stroke="${i === selected ? '#ff9f0a' : '#0a84ff'}" stroke-width="${i === selected ? 4 : 2.5}" stroke-dasharray="8 6"/>`;
          })
          .join('')
      : '';
    ($('#del') as HTMLButtonElement).disabled = selected < 0 || !blurOn;
  };
  const redraw = () => {
    if (!raf) raf = requestAnimationFrame(draw);
  };
  draw();

  const toCell = (ev: PointerEvent) => {
    const r = cv.getBoundingClientRect();
    return { x: ((ev.clientX - r.left) / r.width) * CW, y: ((ev.clientY - r.top) / r.height) * CH };
  };
  const hit = (pt: { x: number; y: number }) => {
    if (!blurOn) return -1;
    const M = tf();
    const s = scaleOf(M);
    const bl = side().blurs;
    for (let i = bl.length - 1; i >= 0; i--) {
      const e = bl[i];
      const rx = Math.max(24, e.rx * s * settings.blurSize);
      const ry = Math.max(24, e.ry * s * settings.blurSize);
      const c = apply(M, e.cx, e.cy);
      const dx = (pt.x - c.x) / rx;
      const dy = (pt.y - c.y) / ry;
      if (dx * dx + dy * dy <= 1) return i;
    }
    return -1;
  };
  const pts = new Map<number, { x: number; y: number }>();
  let pinch: { d: number; ang: number; rot: number; zoom: number; rx: number; ry: number } | null = null;
  const angle = () => {
    const [a, b] = [...pts.values()];
    return (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
  };
  const rotEl = () => $<HTMLInputElement>('#rot');
  const syncRot = () => {
    const v = side().adj[layout].rot ?? 0;
    rotEl().value = String(v);
    $('#vRot').textContent = `${v > 0 ? '+' : ''}${v.toFixed(1)}°`;
  };
  let moved = false;
  let downHit = -1;
  const dist = () => {
    const [a, b] = [...pts.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  stage.onpointerdown = (ev) => {
    stage.setPointerCapture(ev.pointerId);
    pts.set(ev.pointerId, toCell(ev));
    if (pts.size === 1) {
      moved = false;
      downHit = hit(toCell(ev));
      if (downHit >= 0) selected = downHit;
      redraw();
    } else if (pts.size === 2) {
      const e = selected >= 0 ? side().blurs[selected] : null;
      pinch = { d: dist(), ang: angle(), rot: side().adj[layout].rot ?? 0, zoom: side().adj[layout].zoom, rx: e?.rx ?? 0, ry: e?.ry ?? 0 };
    }
  };
  stage.onpointermove = (ev) => {
    const prev = pts.get(ev.pointerId);
    if (!prev) return;
    const pt = toCell(ev);
    pts.set(ev.pointerId, pt);
    const adj = side().adj[layout];
    if (pts.size === 2 && pinch) {
      const r = dist() / Math.max(1, pinch.d);
      if (selected >= 0) {
        side().blurs[selected].rx = pinch.rx * r;
        side().blurs[selected].ry = pinch.ry * r;
      } else {
        adj.zoom = Math.min(6, Math.max(0.3, pinch.zoom * r));
        // 2本指をひねると傾きが変わる
        let da = angle() - pinch.ang;
        if (da > 180) da -= 360;
        if (da < -180) da += 360;
        adj.rot = Math.max(-20, Math.min(20, Math.round((pinch.rot + da) * 2) / 2));
        syncRot();
      }
      moved = true;
      redraw();
      return;
    }
    if (pts.size !== 1) return;
    const dx = pt.x - prev.x;
    const dy = pt.y - prev.y;
    if (Math.abs(dx) + Math.abs(dy) > 0.5) moved = true;
    if (downHit >= 0) {
      const d = invDelta(tf(), dx, dy);
      side().blurs[downHit].cx += d.x;
      side().blurs[downHit].cy += d.y;
    } else {
      adj.dx += dx / CW;
      adj.dy += dy / CH;
    }
    redraw();
  };
  const up = (ev: PointerEvent) => {
    pts.delete(ev.pointerId);
    if (pts.size < 2) pinch = null;
    if (pts.size === 0) {
      if (!moved && downHit < 0) selected = -1;
      downHit = -1;
      redraw();
    }
  };
  stage.onpointerup = up;
  stage.onpointercancel = up;

  syncRot();
  rotEl().oninput = () => {
    side().adj[layout].rot = Number(rotEl().value);
    syncRot();
    redraw();
  };
  const nudge = (d: number) => {
    const a = side().adj[layout];
    a.rot = Math.max(-20, Math.min(20, (a.rot ?? 0) + d));
    syncRot();
    redraw();
  };
  $('#rotL').onclick = () => nudge(-0.5);
  $('#rotR').onclick = () => nudge(0.5);
  $('#which').querySelectorAll('button').forEach((b) => {
    b.onclick = () => {
      which = b.dataset.w as 'before' | 'after';
      syncRot();
      selected = -1;
      $('#which').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      redraw();
    };
  });
  $('#add').onclick = () => {
    const M = tf();
    const det = M[0] * M[3] - M[1] * M[2];
    const qx = CW / 2 - M[4], qy = CH * 0.4 - M[5];
    const e: Ellipse = {
      cx: (M[3] * qx - M[2] * qy) / det,
      cy: (-M[1] * qx + M[0] * qy) / det,
      rx: side().shot.a.faceW * 0.16,
      ry: side().shot.a.faceW * 0.14,
    };
    side().blurs.push(e);
    blurOn = true;
    selected = side().blurs.length - 1;
    redraw();
  };
  $('#del').onclick = () => {
    if (selected < 0) return;
    side().blurs.splice(selected, 1);
    selected = -1;
    redraw();
  };
  $('#auto').onclick = () => {
    side().adj[layout] = { ...NO_ADJUST };
    syncRot();
    side().blurs = side().shot.a.eyes.map((e) => ({ ...e }));
    selected = -1;
    redraw();
  };
  $('#onion').onclick = () => {
    onion = !onion;
    $('#onion').textContent = onion ? '重ねるのをやめる' : '重ねて確認';
    redraw();
  };
  $('#cancel').onclick = showPairs;
  $('#done').onclick = () => {
    p.before = work.before;
    p.after = work.after;
    showPairs();
  };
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
      const name = `${stamp}_${p.angle}_${layout}`;
      const o = opts();
      if (singles) {
        const r = renderSingles(p, layout, o);
        files.push(await toFile(r.before, `${name}_before.jpg`), await toFile(r.after, `${name}_after.jpg`));
      } else {
        files.push(await toFile(renderPair(p, layout, o), `${name}.jpg`));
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
  app.replaceChildren(
    h(`<div class="bar"><div class="side"><button class="link" id="back">‹ 戻る</button></div>
      <div class="title">依頼文を作る</div><div class="side r"></div></div>`),
    h(`<div class="list">
      <div class="row col"><div>術式 <span class="note">フォルダ名の術式部分をそのまま貼れます（例: 鼻フル(肋)_貴族猫_KN(内外)）</span></div>
        <input id="procedures" value="${esc(prompt.procedures)}" placeholder="鼻フル(肋)_貴族猫"></div>
      <div class="row">経過<select id="pg">${PROGRESS_OPTIONS.map(
        (o) => `<option value="${o.value}" ${o.value === progress ? 'selected' : ''}>${o.label}</option>`,
      ).join('')}</select></div>
      <div class="row">性別<div class="seg" id="sex"><button class="${prompt.sex === '女性' ? 'on' : ''}">女性</button><button class="${prompt.sex === '男性' ? 'on' : ''}">男性</button></div></div>
      <div class="row">モニター<div class="seg" id="scope"><button class="${prompt.scope === '部分モニター' ? 'on' : ''}">部分</button><button class="${prompt.scope === '全顔モニター' ? 'on' : ''}">全顔</button></div></div>
      <div class="row">他院修正<label class="switch"><input type="checkbox" id="rev" ${prompt.revision ? 'checked' : ''}><span></span></label></div>
      <div class="row col"><div>悩み</div><textarea id="concern" rows="2" placeholder="鼻先が丸い、中顔面が平坦">${esc(prompt.concern)}</textarea></div>
      <div class="row col"><div>一言コメント</div><textarea id="comment" rows="3" placeholder="こだわり・施術のポイント">${esc(prompt.comment)}</textarea></div>
      <div class="row">英訳を付ける<label class="switch"><input type="checkbox" id="en" ${prompt.english ? 'checked' : ''}><span></span></label></div>
    </div>`),
    h(`<p class="note">患者様の氏名・IDは入れないでください。</p>`),
    h(`<pre class="promptbox" id="out"></pre>`),
    h(`<button class="btn" id="copy">コピーする</button>`),
    h(`<a class="btn ghost" href="https://chatgpt.com/" target="_blank" rel="noopener">ChatGPTを開く</a>`),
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
  $<HTMLSelectElement>('#pg').onchange = (e) => {
    progress = (e.target as HTMLSelectElement).value as Progress;
    prompt.progress = progressText(progress);
    update();
  };
  const seg = (id: string, set: (t: string) => void) =>
    $(`#${id}`)
      .querySelectorAll('button')
      .forEach((b) => {
        b.onclick = () => {
          $(`#${id}`).querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
          set(b.textContent!);
          update();
        };
      });
  seg('sex', (t) => (prompt.sex = t as PromptInput['sex']));
  seg('scope', (t) => (prompt.scope = t === '全顔' ? '全顔モニター' : '部分モニター'));
  $<HTMLInputElement>('#rev').onchange = (e) => {
    prompt.revision = (e.target as HTMLInputElement).checked;
    update();
  };
  $<HTMLInputElement>('#en').onchange = (e) => {
    prompt.english = (e.target as HTMLInputElement).checked;
    update();
  };
  $('#copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(buildPrompt(prompt));
      $('#copy').textContent = 'コピーしました';
      setTimeout(() => ($('#copy').textContent = 'コピーする'), 1500);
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
