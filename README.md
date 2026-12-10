# Aligne（case-post-maker）

Zetith Beauty Clinic の院内ツール。Dropbox の症例写真から、SNS・キャンペーン用の画像と、ChatGPT に渡す依頼文を作る iPad / iPhone 向けの Web アプリ（PWA）。
土台は `../MonitorCollage`（顔検出・自動配置・目元ぼかし・PWA・GitHub Pages 公開）。

- 公開URL: https://zetith-lab.github.io/case-post-maker/ （`main` に push すると GitHub Actions で公開）
- 写真はすべて端末内で処理し、外部へ送信しない。Dropbox は読むだけで、書き込まない。

## 使う流れ
患者を探す → 目的を選ぶ → 写真を選ぶ → 調整 → 仕上げ → 書き出し

1. **患者を探す**: カルテ番号・カナ名で症例写真フォルダ全体（全院・全医師）を検索。入力中に候補を出す。最近の患者 8 件を TOP に出す。端末の写真から作ることもできる
2. **目的を選ぶ**: 投稿の比較ペア／部位アップ（目元・口元・鼻・顎下）／2段組み（全体＋アップ、2つの向き）／経過シート／リール表紙・ストーリーズ（9:16）／キャンペーン小窓／複数症例を1枚／単体。出力サイズも同じ画面で選ぶ
3. **写真を選ぶ**: 顔の向きで角度を自動分類（正面／斜め左右／横左右／あおり）し、向きが一番近い術前・術後をペアに提案。横倒し・逆さの写真は顔を見て自動で起こす
4. **調整**: 術後を目・鼻・口・顎の特徴点で術前に重ね、頭頂部〜顎先で大きさをそろえ、肌の明るさ・色味を合わせる。写真ごとに手で動かせる。目隠しは目ごとのだ円ぼかしか四角いモザイク
5. **仕上げ**: 目的に要る道具だけを出す（「すべての道具」で全部）。表記の言葉づかい（BEFORE/AFTER・術前/術後 など）と角丸ラベル、枠線・隙間と ▶、ロゴ（6点同梱、位置は四隅・中央・下中央・ペアの境目・敷き詰め）、2行の見出し・術式タグ・縦書き、医師の宣材写真、背景の黒さ 0〜100・背景透過。設定は書き出しテンプレートとして端末に保存できる
6. **書き出し**: 写真に保存・共有。ファイル名は `カルテ番号_時期_角度.jpg`（患者名は入れない）。複数症例は書き出し画面から「ストック」に入れて 2〜4 件を1枚に並べる（ストックはアプリを開いている間だけ）
7. **依頼文**: ChatGPT プロジェクト「症例タイトル＆キャプション」用の依頼文と、投稿の最後に付ける文（院の型に術式マスタの正式名・価格・モニター価格・リスク・ダウンタイムを差し込む）を作ってコピー

途中の作業（選んだ写真の名前・調整・仕上げ）は最近の患者ごとに端末に保存し、患者を開くと「前回の続き」から再開できる。写真そのものは保存せず、再開時に Dropbox から読み直す。

## Dropbox 連携（`src/dropbox.ts`）
- 症例写真: `/症例写真/<医師>/[【全顔】]院_カルテ番号_カナ_術式/{Before,2w,1M,…}/*.JPG`。症例写真フォルダはまず `/症例写真` を見て、なければ Dropbox の検索で探す（院の設定でも指定できる）
- Dropbox アプリ「monitor-ph」（チームアカウント）に PKCE でログイン。求める権限は読み取りのみ（account_info.read / files.metadata.read / files.content.read）。App key は `src/dropbox-key.ts`（公開IDのみ。secret は使わない）、refresh token は各端末の localStorage
- Redirect URI は `location.origin + location.pathname`。アプリ設定の OAuth 2 → Redirect URIs に、公開URL と `http://localhost:5173/` を登録しておくこと
- TOP にログイン中のアカウントを出す。ログアウトでは Dropbox 側の許可も取り消し、次のログインでアカウントを選び直せる。症例写真フォルダが見えないアカウントなら、ログインし直しへ案内する
- 角度の分類・プレビューは Dropbox の縮小版（長辺 2048px 以内）で行い、元サイズは書き出す分だけダウンロードする
- 同じ Dropbox アプリを Mac の自動処理（TikTokモニターの `0_モニター管理自動化/mac/dbx.py`）でも使っている

## 術式マスタ（`src/master.ts`）
- Dropbox の `/症例写真/_Aligne/術式マスタ.xlsx` を読み、フォルダ名の略称を正式名・価格・モニター価格・リスク・ダウンタイムに置き換える。5分ごと・患者を開いたとき・読み直しボタンで取り込み、読めないときは前回の内容を使う
- 「状態」が「確認済み」でない行は依頼文画面で「要確認」と警告する
- マスタ画面の「マスタにない略称」で、Dropbox を走査して置き換えられない略称を件数・医師別に一覧にし、Excel に貼れる形でコピーできる
- 初版の xlsx は `tools/hp-prices/`（HP の料金表から作成。`node tools/hp-prices/fetch.mjs > tools/hp-prices/out/hp.json` → `node tools/hp-prices/build.mjs`）

## 端末に保存するもの（localStorage）
| キー | 中身 |
|---|---|
| `case-post-maker-dropbox-v2` ほか | Dropbox の refresh token、症例写真フォルダの場所 |
| `aligne-recent-v1` | 最近の患者（8件） |
| `aligne-work-v1` | 作業の続き（写真の名前・調整・仕上げ。写真そのものは保存しない） |
| `aligne-templates-v1` | 書き出しテンプレート |
| `aligne-clinics-v1` / `aligne-doctors-v1` / `aligne-active-v1` | 院・医師の設定（表記・ロゴ位置・投稿の最後に付ける文の型・ハッシュタグ・住所・フォルダ、医師の名前・肩書き・宣材写真） |

端末ごとの保存なので、別の端末では院・医師の設定を入れ直す必要がある。公開URLが変わると（origin が変わると）ログインも設定もやり直しになる。

## ソースの構成
| ファイル | 役割 |
|---|---|
| `src/main.ts` | 画面と流れ（患者・目的・写真・調整・仕上げ・書き出し・設定） |
| `src/dropbox.ts` | Dropbox のログイン・検索・読み込み・症例写真フォルダの走査 |
| `src/detect.ts` / `src/classify.ts` | 顔の検出（MediaPipe）と角度の分類・ペア提案 |
| `src/render.ts` / `src/editor.ts` | 位置合わせ・色合わせ・目隠しと、手での調整 |
| `src/finish.ts` | 仕上げ（表記・ロゴ・見出し・枠線・背景）と各目的のレイアウト、書き出しテンプレート |
| `src/prompt.ts` | ChatGPT 用の依頼文 |
| `src/master.ts` | 術式マスタの読み込みと照合、マスタにない略称 |
| `src/profile.ts` | 院・医師の設定 |
| `src/resume.ts` | 作業の続きの保存・読み出し |

## 開発
```bash
npm install
npx vite --port 5173   # 開発サーバー（Dropbox の Redirect URI に登録済みのポート）
npm run build          # 型チェック＋本番ビルド（dist/）
```
開発中はブラウザのコンソールから `__cp.local(before, after)` や `__cp.rounds([{ name, files }])` でテスト写真を読み込める（`testdata/` は Git 管理外）。

## 関連
- 要件定義書: https://claude.ai/artifact/VGpVncr736Hjem54gKbSrf
- ChatGPT プロジェクト用ファイル: `症例タイトル＆キャプション/`
- 使い方ガイド: `docs/guide/`（患者の写真を含むため Git 管理外。公開しない）

> ⚠️ 写真（`testdata/`、`*.jpg` など）と `docs/guide/` は `.gitignore` で除外。公開リポジトリに含めないこと。
