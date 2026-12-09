// クリニックHPの施術メニュー（料金表）と各施術ページの「施術詳細」を取り出して JSON にする。
// 使い方: node tools/hp-prices/fetch.mjs > tools/hp-prices/out/hp.json
// HPは公開情報。アクセスは1ページずつ間を空けて行う。
const BASE = 'https://zetithbeautyclinic.com';
const MENU = `${BASE}/ja-jp/procedures/`;

const decode = (s) =>
  s
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/\s+/g, ' ')
    .trim();
const yen = (s) => (s ? Number(s.replace(/[^\d]/g, '')) : null);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (price-sheet tool)' } });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.text();
}

/** 料金表の1行: 項目名とモニター／通常価格 */
function priceRows(html) {
  const rows = [];
  let block = '';
  // 表の見出し（price-block__title / price-block-title）と行を出てくる順に読む
  const re = /<h[35] class="price-block[_-]{1,2}title"[^>]*>([\s\S]*?)<\/h[35]>|<tr[^>]*>([\s\S]*?)<\/tr>/g;
  let m;
  while ((m = re.exec(html))) {
    if (m[1] !== undefined) {
      block = decode(m[1]);
      continue;
    }
    const tr = m[2];
    if (!/price-lines/.test(tr)) continue;
    const label = decode((tr.match(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/) || [])[1] || '');
    const lines = [...tr.matchAll(/price-lines__label[^>]*>([\s\S]*?)<\/span>\s*<span class="price-lines__amount[^>]*>([\s\S]*?)<\/span>/g)].map((x) => [decode(x[1]), decode(x[2])]);
    const pick = (k) => lines.find(([l]) => l.includes(k))?.[1] ?? '';
    const monitor = pick('モニター');
    const normal = pick('通常') || (lines.length === 1 && !monitor ? lines[0][1] : '');
    const camp = pick('キャンペーン');
    rows.push({ block, label: label === '—' ? '' : label, monitor: yen(monitor), normal: yen(normal), campaign: yen(camp), raw: lines.map((l) => l.join(' ')).join(' / ') });
  }
  return rows;
}

const menu = await get(MENU);
const procs = [];
// 大分類 → 小分類 → 施術 の順に並んでいる
// 施術の行は入れ子の <li> を含むので、見出しと行の開始位置で区切って読む
const marks = [...menu.matchAll(/<span class="proc-major__title-ja"[^>]*>([\s\S]*?)<\/span>|<span class="proc-sub__title-ja"[^>]*>([\s\S]*?)<\/span>|<li class="proc-row"/g)];
let major = '';
let sub = '';
for (let k = 0; k < marks.length; k++) {
  const t = marks[k];
  if (t[1] !== undefined) major = decode(t[1]);
  else if (t[2] !== undefined) sub = decode(t[2]);
  else {
    const li = menu.slice(t.index, k + 1 < marks.length ? marks[k + 1].index : undefined);
    const title = decode((li.match(/proc-acc__title[^>]*>([\s\S]*?)<\/h4>/) || [])[1] || '');
    const catchText = decode((li.match(/proc-acc__catch[^>]*>([\s\S]*?)<\/p>/) || [])[1] || '');
    const href = (li.match(/href="(\/ja-jp\/procedures\/[^"]+)"[^>]*class="proc-acc__more"/) || li.match(/class="proc-acc__more"[^>]*href="([^"]+)"/) || li.match(/href="(\/ja-jp\/procedures\/[^"]+)"/) || [])[1];
    procs.push({ major, sub, title, catch: catchText, url: href ? BASE + href : '', prices: priceRows(li), details: {} });
  }
}

for (const p of procs) {
  if (!p.url) continue;
  await sleep(400);
  try {
    const html = await get(p.url);
    const dl = html.match(/<dl class="details-list"[^>]*>([\s\S]*?)<\/dl>/);
    if (dl) for (const d of dl[1].matchAll(/<dt[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/g)) p.details[decode(d[1])] = decode(d[2]);
    // メニュー一覧に料金がない施術は、詳細ページの料金表を使う
    if (!p.prices.length) p.prices = priceRows(html);
  } catch (e) {
    p.error = String(e);
  }
  process.stderr.write('.');
}
process.stderr.write(`\n${procs.length} 施術\n`);
console.log(JSON.stringify({ fetchedAt: new Date().toISOString().slice(0, 10), source: MENU, procedures: procs }, null, 1));
