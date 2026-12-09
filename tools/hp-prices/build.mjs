// hp.json（fetch.mjs の出力）から、Dropbox に置く「術式マスタ.xlsx」の初版を作る。
// 使い方: node tools/hp-prices/build.mjs  → tools/hp-prices/out/術式マスタ.xlsx
// 「術式マスタ」シートの初期値は ChatGPT 用の「術式略語対応表」と HP の料金表から。
// 価格・リスク文は投稿に出るので、運用担当が確認して「状態」を「確認済み」にしてから使う。
import { readFileSync, writeFileSync } from 'node:fs';
import { zipSync, strToU8 } from 'fflate';

const dir = new URL('./out/', import.meta.url);
const hp = JSON.parse(readFileSync(new URL('hp.json', dir), 'utf8'));
const P = hp.procedures;
const yen = (n) => (n == null ? '' : `¥${n.toLocaleString('ja-JP')}`);
const priceText = (r) =>
  r ? [r.monitor != null && `モニター価格 ${yen(r.monitor)}`, r.normal != null && `通常価格 ${yen(r.normal)}`].filter(Boolean).join('／') + (r.monitor != null || r.normal != null ? '（税込）' : r.raw) : '';
const proc = (title) => P.find((p) => p.title.startsWith(title));
const row = (title, label) => proc(title)?.prices.find((r) => (label == null ? true : r.label === label));
const risk = (p) => (p ? Object.entries(p.details).filter(([k]) => /副作用|リスク/.test(k)).map(([, v]) => v).join(' ') : '');

// 守屋先生は「他Dr」の価格。略称 → HPの施術・料金表の行
// [略称, 正式名, サブタイトル, 既存の価格表記, 既存のリスク, HPの施術名, HPの行]
const seed = [
  ['鼻フル(肋)', '肋軟骨を使用した鼻フル', '肋軟骨鼻フル症例', '', '', '鼻中隔延長', null],
  ['鼻フル(中隔)', '鼻中隔軟骨を使用した鼻フル', '鼻中隔軟骨鼻フル症例', '650,000円（鼻フルセット）', '腫れ、内出血、疼痛、拘縮、左右差、感染など', '鼻中隔延長', null],
  ['ストラット', 'ストラット法鼻フル（鼻尖形成＋耳介軟骨移植）', 'ストラット鼻フル症例', '', '', 'ストラット法', ''],
  ['貴族猫', '貴族手術・猫手術', '', '', '', '隆鼻術', '鼻翼基部軟骨移植（貴族･猫手術）'],
  ['貴族(ゴア)', '貴族手術（ゴアテックス）', '', '180,000円（モニター価格）', '', '', null],
  ['KN(内外)', '小鼻縮小（内側法＋外側法）', '小鼻縮小', '', '左右差、腫れ、内出血、しびれなど', '小鼻縮小', '内側法と外側法両方'],
  ['KN(内)', '小鼻縮小（内側法）', '小鼻縮小', '', '', '小鼻縮小', '内側法または外側法'],
  ['小鼻挙上', '鼻翼挙上', '', '', '', '小鼻縮小', '小鼻挙上'],
  ['鼻柱下降', '鼻柱下降', '', '', '', '鼻柱下降術', '他Dr'],
  ['骨切り', '鼻骨骨切り', '', '', '', '鼻骨骨切り幅寄せ', '鼻骨骨切り幅寄せ（他Dr）'],
  ['鷲鼻', 'わし鼻削り', '', '', '', 'わし鼻修正術', 'わし鼻修正術（他Dr）'],
  ['鼻尖', '鼻尖形成', '鼻先', '260,000円（鼻先セット：鼻尖形成＋鼻尖部軟骨移植）', '', '鼻尖形成', '他Dr'],
  ['BTXアラガン*', 'ボトックス（アラガン）', '', '', '', 'ボツリヌス製剤注射', null],
  ['ボリューマ', 'ヒアルロン酸（ボリューマXC）', '', '', '', 'ボリューマXC', ''],
  ['ボラックス', 'ヒアルロン酸（ボラックスXC）', '', '', '', 'ボラックスXC', ''],
];

const today = hp.fetchedAt;
const master = seed.map(([alias, name, sub, oldPrice, oldRisk, hpTitle, hpLabel]) => {
  const p = hpTitle ? proc(hpTitle) : undefined;
  const r = p && hpLabel != null ? row(hpTitle, hpLabel || undefined) : undefined;
  const hpPrice = priceText(r);
  return [
    alias,
    name,
    sub,
    oldPrice || hpPrice,
    oldRisk || risk(p),
    p?.details['ダウンタイム'] ?? '',
    p ? `${p.title}${r?.label ? `／${r.label}` : ''}` : '',
    hpPrice,
    p?.url ?? '',
    '要確認',
    oldPrice ? '過去の投稿の価格。HPの価格と照らして更新すること' : hpPrice ? `HPの料金表（${today}取得）から` : '',
  ];
});

const H_MASTER = ['フォルダ名の表記', '投稿での正式名', 'サブタイトル', '価格（投稿に書く表記）', '主なリスク・副作用', 'ダウンタイム', 'HPの施術', 'HPの価格（参考・他Dr）', 'HPのページ', '状態', 'メモ'];
const H_HP = ['大分類', '分類', '施術', '表', '項目', 'モニター価格', '通常価格', 'その他の表記', 'ダウンタイム', '施術時間', 'ページ'];
const hpRows = P.flatMap((p) =>
  (p.prices.length ? p.prices : [null]).map((r) => [
    p.major,
    p.sub,
    p.title,
    r && r.block !== p.title ? r.block : '',
    r?.label ?? '',
    r?.monitor ?? '',
    r?.normal ?? '',
    r && r.monitor == null && r.normal == null ? r.raw : '',
    p.details['ダウンタイム'] ?? '',
    p.details['施術時間'] ?? '',
    p.url,
  ]),
);
const howto = [
  ['術式マスタの使い方'],
  [''],
  ['置き場所', 'Dropbox の /症例写真/_Aligne/術式マスタ.xlsx（ファイル名・シート名・1行目の見出しは変えない）'],
  ['読み込み', 'Aligne が患者を開くたびに読み込む。直したら保存するだけでよい（アプリの更新は不要）'],
  ['フォルダ名の表記', '患者フォルダ名の術式部分（_ で区切った1つずつ）と同じ書き方。複数あるときは「／」で区切る。末尾に * を付けると前方一致（例: BTXアラガン* → BTXアラガン(眉間) にも当たる）'],
  ['価格・リスク・ダウンタイム', 'ChatGPT への依頼文と、仕上げの「自由な文字」に使う。投稿にそのまま出るので、確認してから「状態」を「確認済み」にする'],
  ['状態', '「確認済み」以外の行は、アプリで「要確認」と表示する'],
  ['HP料金表シート', `HP（${hp.source}）の料金表を ${today} に取得したもの。参考用でアプリは読まない。価格が変わったら tools/hp-prices で取り直せる`],
];

// ---- 最小限の xlsx を組み立てる（インライン文字列、見出し行は太字・固定）----
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const col = (i) => (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') + String.fromCharCode(65 + (i % 26));
function sheet(rows, widths, { header = true, wrapCols = [] } = {}) {
  const body = rows
    .map((r, y) => {
      const cells = r
        .map((v, x) => {
          if (v === '' || v == null) return '';
          const ref = `${col(x)}${y + 1}`;
          const s = y === 0 && header ? ' s="1"' : wrapCols.includes(x) ? ' s="2"' : '';
          return typeof v === 'number' ? `<c r="${ref}"${s === '' ? ' s="3"' : s}><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"${s}><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
        })
        .join('');
      return `<row r="${y + 1}">${cells}</row>`;
    })
    .join('');
  const cols = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
  const pane = header ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' : '';
  const filter = header ? `<autoFilter ref="A1:${col(rows[0].length - 1)}${rows.length}"/>` : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${pane}<cols>${cols}</cols><sheetData>${body}</sheetData>${filter}</worksheet>`;
}
const sheets = [
  ['術式マスタ', sheet([H_MASTER, ...master], [16, 30, 20, 34, 34, 22, 30, 34, 30, 10, 30], { wrapCols: [3, 4, 5, 7, 10] })],
  ['HP料金表', sheet([H_HP, ...hpRows], [10, 14, 28, 22, 34, 12, 12, 30, 28, 16, 30])],
  ['使い方', sheet(howto, [22, 110], { header: false, wrapCols: [1] })],
];
const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;¥&quot;#,##0"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Hiragino Sans"/></font><font><b/><sz val="11"/><name val="Hiragino Sans"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEFEDE6"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="4"><xf/><xf fontId="1" fillId="2" applyFont="1" applyFill="1"/><xf applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf><xf numFmtId="164" applyNumberFormat="1"/></cellXfs></styleSheet>`;
const files = {
  '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`,
  '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map(([n], i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>${sheets[1] ? `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="1" hidden="1">'HP料金表'!$A$1:$K$${hpRows.length + 1}</definedName></definedNames>` : ''}</workbook>`,
  'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
  'xl/styles.xml': styles,
};
sheets.forEach(([, xml], i) => (files[`xl/worksheets/sheet${i + 1}.xml`] = xml));
const zip = zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])), { level: 6 });
writeFileSync(new URL('術式マスタ.xlsx', dir), zip);
console.log(`術式マスタ ${master.length} 行、HP料金表 ${hpRows.length} 行`);
for (const m of master) console.log(m.slice(0, 1).concat(m.slice(3, 4), m.slice(5, 7)).join(' | '));
