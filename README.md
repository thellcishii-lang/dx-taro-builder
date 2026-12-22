# DX-taro じぶんでサイト作成 — 土台

Firebase プロジェクト `dx-taro` 用の管理画面（土台）。
ログイン / サイト一覧（最大5サイト）/ ページ管理 / プレビュー / 公開 / バージョン履歴。

## 石井さんの作業（初回のみ）

1. Firebaseコンソール → プロジェクト「DX-taro」→ プロジェクトの概要で「</> ウェブ」アプリを追加
   → 表示される `firebaseConfig` の値を `public/firebase-config.js` に貼る
   （apiKey などは公開してよい設定値です。そのままチャットに貼って大丈夫です）
2. 左メニュー「構築 → Authentication」→ メール/パスワードを有効にする
3. 左メニュー「構築 → Firestore Database」→ データベースを作成する（本番環境モードで開始）
4. 左メニュー「構築 → Storage」→「始める」で有効化する（画像・PDF・動画の保存先。
   バケット名は `dx-taro.firebasestorage.app` になる。これが無いとアップロードだけ失敗する）

## デプロイ（ターミナル / Codespaces）

```bash
npm install -g firebase-tools
firebase login
cd dx-taro-builder
firebase deploy
```

公開URL: https://dx-taro.web.app

## データ構造（Firestore）

- `users/{uid}` — アカウント（プラン等）
- `sites/{siteId}` — サイト（ownerId, name, status: draft/published）
- `sites/{siteId}/pages/{pageId}` — ページ（title, path, html）
- `sites/{siteId}/versions/{versionId}` — 公開時点のスナップショット（戻す用）

## 未実装（次の段階）

- 公開サイトの本番配信（各サイトの公開URL）
- 公開サイトの本番配信: `/s/{siteId}/` で公開版を表示（Hosting rewrite + view.html）
- AI窓口（AGNOSTIC AI）: コンソールでキー発行（dxk_、ダイジェスト保存）、Functions に ping/sites/pages/publish を実装済み。**Functions のデプロイには Blaze プランが必要**
- 課金（Stripe）: 申し込み（`/signup`）→ Checkout → Webhook で有効化、契約状態ゲートまで実装済み。Stripe の設定とデプロイは `docs/billing-setup.md` 参照
- 運営用 AI 窓口: 申し込み・契約・サイトの運営操作用 API（`opk_` キー）。`docs/operator-api-manual.md` 参照
- プラン別上限の強制は未実装（会員予約付きプランの会員登録・予約枠も未実装で近日リリース）
