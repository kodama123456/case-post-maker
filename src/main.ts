import './style.css';
import { analyze, loadModels, type Ellipse } from './detect';
import { ANGLES, ANGLE_LABEL, classify, makePairs, type Angle, type Shot } from './classify';
import {
  LAYOUT,
  cellSize,
  colorGains,
  newSide,
  renderPair,
  renderSide,
  renderSingles,
  transformOf,
  NO_ADJUST,
  type Layout,
  type Options,
  type PairState,
  type Side,
} from './render';
import { PROGRESS_OPTIONS, afterLabel, buildPrompt, progressText, type Progress, type PromptInput } from './prompt';
import { loadSettings, saveSettings } from './settings';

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

let screen: 'home' | 'pairs' | 'edit' | 'prompt' = 'home';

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
async function addFiles(side: 'before' | 'after', files: File[]) {
  if (!files.length) return;
  const list = side === 'before' ? before : after;
  loading = { side, done: 0, total: files.length };
  showHome();
  await modelsReady;
  for (const file of files) {
    try {
      const photo = await loadPhoto(file, 1600);
      await new Promise((r) => setTimeout(r, 0));
      const a = analyze(photo);
      list.push({ id: `s${++seq}`, name: file.name, file, photo, a, angle: classify(a) });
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
        <div class="row"><label class="check"><input type="checkbox" ${p.use ? 'checked' : ''}> <b>${ANGLE_LABEL[p.angle]}</b></label>
          <span class="note">${diffNote(p)}</span></div>
        <div class="preview"></div>
        <div class="btns3">
          <button class="btn ghost" data-act="b">術前を変える</button>
          <button class="btn ghost" data-act="a">術後を変える</button>
          <button class="btn ghost" data-act="e">位置・ぼかし</button></div></div>`);
      $('.preview', card).append(renderPair(p, layout, opts(), 0.4));
      $<HTMLInputElement>('input', card).onchange = (e) => (p.use = (e.target as HTMLInputElement).checked);
      card.querySelectorAll<HTMLButtonElement>('button[data-act]').forEach((b) => {
        b.onclick = () => {
          const act = b.dataset.act;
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
  const g = colorGains(p.before.shot.a, p.after.shot.a, 1);
  const side = g.before.some((v) => v !== 1) ? '術前' : g.after.some((v) => v !== 1) ? '術後' : '';
  return `向きの差 ${d.toFixed(0)}°${side ? `・${side}を明るく補正` : ''}`;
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
  const stage = h(`<div class="stage"></div>`);
  const cv = document.createElement('canvas');
  cv.width = CW;
  cv.height = CH;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${CW} ${CH}`);
  stage.append(cv, svg);
  app.append(stage);
  app.append(h(`<p class="note">1本指でドラッグ → 移動、2本指でピンチ → 拡大・縮小。ぼかし（点線）はタップで選んでから動かせます。</p>`));
  app.append(
    h(`<div class="btns">
      <button class="btn ghost" id="add">＋ ぼかしを追加</button>
      <button class="btn ghost" id="del" disabled>選んだぼかしを削除</button>
      <button class="btn ghost" id="auto">自動配置に戻す</button>
      <button class="btn ghost" id="copyAdj">もう一方に同じ調整</button></div>`),
  );

  const ctx = cv.getContext('2d')!;
  let raf = 0;
  const side = () => work[which];
  const tf = () => transformOf(side().shot.a, p.angle, layout, side().adj[layout], CW, CH);
  const draw = () => {
    raf = 0;
    const g = colorGains(work.before.shot.a, work.after.shot.a, settings.colorMatch);
    const o = { ...opts(), labels: false };
    ctx.drawImage(renderSide(side(), p.angle, layout, CW, CH, which === 'before' ? g.before : g.after, o, ''), 0, 0);
    const { s, tx, ty } = tf();
    svg.innerHTML = blurOn
      ? side()
          .blurs.map((e, i) => {
            const rx = e.rx * s * settings.blurSize;
            const ry = e.ry * s * settings.blurSize;
            return `<ellipse cx="${e.cx * s + tx}" cy="${e.cy * s + ty}" rx="${rx}" ry="${ry}" fill="none"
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
    const { s, tx, ty } = tf();
    const bl = side().blurs;
    for (let i = bl.length - 1; i >= 0; i--) {
      const e = bl[i];
      const rx = Math.max(24, e.rx * s * settings.blurSize);
      const ry = Math.max(24, e.ry * s * settings.blurSize);
      const dx = (pt.x - (e.cx * s + tx)) / rx;
      const dy = (pt.y - (e.cy * s + ty)) / ry;
      if (dx * dx + dy * dy <= 1) return i;
    }
    return -1;
  };
  const pts = new Map<number, { x: number; y: number }>();
  let pinch: { d: number; zoom: number; rx: number; ry: number } | null = null;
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
      pinch = { d: dist(), zoom: side().adj[layout].zoom, rx: e?.rx ?? 0, ry: e?.ry ?? 0 };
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
      } else adj.zoom = Math.min(6, Math.max(0.3, pinch.zoom * r));
      moved = true;
      redraw();
      return;
    }
    if (pts.size !== 1) return;
    const dx = pt.x - prev.x;
    const dy = pt.y - prev.y;
    if (Math.abs(dx) + Math.abs(dy) > 0.5) moved = true;
    if (downHit >= 0) {
      const { s } = tf();
      side().blurs[downHit].cx += dx / s;
      side().blurs[downHit].cy += dy / s;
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

  $('#which').querySelectorAll('button').forEach((b) => {
    b.onclick = () => {
      which = b.dataset.w as 'before' | 'after';
      selected = -1;
      $('#which').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      redraw();
    };
  });
  $('#add').onclick = () => {
    const { s, tx, ty } = tf();
    const e: Ellipse = { cx: (CW / 2 - tx) / s, cy: (CH * 0.4 - ty) / s, rx: side().shot.a.faceW * 0.17, ry: side().shot.a.faceW * 0.1 };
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
    side().blurs = side().shot.a.eyes.map((e) => ({ ...e }));
    selected = -1;
    redraw();
  };
  $('#copyAdj').onclick = () => {
    const other = which === 'before' ? work.after : work.before;
    other.adj[layout] = { ...side().adj[layout] };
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
      for (const s of [p.before.shot, p.after.shot]) if (!s.full) s.full = await loadPhoto(s.file, 3200);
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

showHome();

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
