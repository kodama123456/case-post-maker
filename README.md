# 症例投稿メーカー（case-post-maker）

守屋先生の症例投稿（Instagram）用に、術前・術後の写真から投稿用の画像と、ChatGPT に渡す依頼文を作る iPhone / iPad 向け Web アプリ。
土台は `../MonitorCollage`（顔検出・自動配置・目元ぼかし・PWA・GitHub Pages 公開）。

## できること（試作 v0.1）
1. 術前・術後の写真をまとめて選ぶ（端末の写真から、または Dropbox の症例写真フォルダからカルテ番号・カナ名で検索して読み込み）
2. 顔の向きから角度を自動分類（正面／斜め左右／横左右／あおり）し、角度ごとに向きが一番近い術前・術後をペアにする
3. 頭頂部〜顎先を基準に大きさ・位置をそろえ、暗い方を明るい方の肌の明るさ・色味に合わせる
4. 目元ぼかし、背景を真っ黒に、BEFORE / AFTER 表記（すべて切り替え可）
5. 書き出し: 左右（表紙用 1080×1012）／上下（解説・価格ページ用 1080×1080）、またはペアを1枚ずつ
6. ChatGPT プロジェクト「症例タイトル＆キャプション」用の依頼文を作ってコピー

写真はすべて端末内で処理し、外部へ送信しない。

## Dropbox 連携
- `/症例写真/守屋` と `/症例写真/鉄` の `[【全顔】]院_カルテ番号_カナ_術式/{Before,2w,1M,…}` を読む（`src/dropbox.ts`）。術式・全顔・経過は依頼文にも反映
- Dropbox アプリ「monitor-ph」（チームアカウント）に PKCE でログイン。求める権限は読み取りのみ（account_info.read / files.metadata.read / files.content.read）。App key は `src/dropbox-key.ts`（公開IDのみ。secret は使わない）、refresh token は各端末の localStorage
- 角度の分類・プレビューは Dropbox の縮小版（長辺 2048px 以内）で行い、元サイズは書き出すペアの分だけダウンロードする
- アプリ設定の OAuth 2 → Redirect URIs に、公開URL と `http://localhost:5173/` を登録しておくこと
- 同じ Dropbox アプリを Mac の自動処理（TikTokモニターの `0_モニター管理自動化/mac/dbx.py`）でも使っている

## 開発
```bash
npm install
npx vite --port 5173   # 開発サーバー（Dropbox の Redirect URI に登録済みのポート）
npm run build          # 本番ビルド（dist/）
```
開発中はブラウザのコンソールから `__cp.load('before', [url…])` でテスト写真を読み込める（`testdata/` は Git 管理外）。

## 関連
- 要件定義書: https://claude.ai/artifact/VGpVncr736Hjem54gKbSrf
- ChatGPT プロジェクト用ファイル: `症例タイトル＆キャプション/`

> ⚠️ 写真（`testdata/`、`*.jpg` など）は `.gitignore` で除外。公開リポジトリに含めないこと。
