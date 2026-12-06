# 運営用 AI 窓口マニュアル（運営者のみ）

DX-taro じぶんでサイト作成の**運営側**を AI から操作するための窓口です。
利用者向けの AI 窓口（`dxk_` キー）とは完全に分離されています。
将来の AGNOSTIC AI CONSOLE は、この窓口の上に乗る想定です。

**このマニュアルは公開しません。** リポジトリ内の `docs/` に置き、Hosting には載せません。

## 接続方法

- ベースURL: `https://dx-taro.web.app/operator-api/v1`
- 認証: `Authorization: Bearer opk_...` ヘッダー
- キーは SHA-256 ダイジェストのみを Firestore の `operatorKeys` に保存します（平文は保存しません）。
- マスタースイッチ: Firestore の `settings/operatorApi.enabled` が `true` でないと一切応答しません。
  OFF にしたいときは Firebase コンソールでこの値を `false` に変えてください（bootstrap で ON になります）。
- レート制限: 1キーあたり 120回/分（目安。他の AI-DX 窓口と同じ考え方）。

## キーの発行

### 初回（bootstrap）

セットアップトークン（Firebase シークレット `OPERATOR_SETUP_TOKEN`）で発行します。
運営キーが1つも無いときだけ発行でき、マスタースイッチも ON になります。

```
POST /operator-api/v1/bootstrap
{ "setupToken": "...", "label": "運営キー（初回）" }
→ 201 { "apiKey": "opk_...", ... }   ※キーの平文表示はこの1回だけ
```

手順の詳細は `docs/billing-setup.md` の「7. 運営キーの発行」を参照。

### 追加発行・無効化（運営キーで認証）

```
POST /operator-api/v1/keys            { "label": "任意の名前" } → 201 { "apiKey": "opk_...", "digest": "..." }
GET  /operator-api/v1/keys            キーの一覧（平文は含まない。digest と状態のみ）
POST /operator-api/v1/keys/{digest}/revoke   無効化
```

## エンドポイント一覧

| メソッド | パス | 内容 |
|---|---|---|
| GET | `/ping` | 疎通確認 `{ ok: true, service: "DX-taro じぶんでサイト作成 運営窓口" }` |
| GET | `/applications` | 申し込み一覧（`?status=pending` / `completed` で絞り込み可） |
| GET | `/applications/{id}` | 申し込み詳細 |
| GET | `/users` | ユーザー（契約）一覧。`billingStatus`・プラン・サイト数を含む。`?billingStatus=active` 等で絞り込み可 |
| GET | `/users/{uid}` | ユーザー詳細（所有サイト一覧つき） |
| POST | `/users/{uid}/activate` | 契約を有効化（`billingStatus` を `active` に） |
| POST | `/users/{uid}/suspend` | 契約を停止（`billingStatus` を `suspended` に）。サイト作成・公開が止まる |
| GET | `/sites` | 全サイト一覧（所有者のメールアドレス・ページ数・公開URLつき） |
| GET | `/stats` | 集計: ユーザー数（契約状態別）、申し込み数（状態別）、サイト数（公開数つき）、総ページ数 |
| GET | `/errors` | エラー記録の一覧（新しい順・最大100件。`?type=webhook` 等で絞り込み可） |
| POST | `/keys` | 運営キーの追加発行 |
| GET | `/keys` | 運営キーの一覧 |
| POST | `/keys/{digest}/revoke` | 運営キーの無効化 |

### billingStatus の値

- `pending` — 申し込み済み・お支払い待ち
- `active` — 契約中（サイト作成・公開が可能）
- `suspended` — 停止中（支払い失敗時など。作成・公開不可）
- `cancelled` — 解約済み（作成・公開不可）
- `legacy` — 申し込み経由でない既存アカウント（運営者本人を含む）。課金ゲートの対象外で、常に利用可能

## エラー記録とアラート

- 決済・Webhook・メール送信などの失敗は `functions/lib/errorlog.js` が Firestore の `errorLogs` に記録します（種別: `webhook` / `mail` / `payment` / `signup` / `internal`、概要・詳細・関連する申し込みID/uid/メール・発生時刻・メール通知済みかどうか）。
- 同時に運営者（admin@agent-partners.space）へアラートメールを送ります。同一種別は15分に1通までに抑制されます（`settings/errorAlerts` に最終送信時刻を保持）。
- 記録・アラートの失敗で本処理は止まりません。

## 運営管理画面（Web）

- URL: `https://dx-taro.web.app/admin/`（`public/admin.html`。公開ページからはリンクしません）
- この運営APIにブラウザから接続する画面です。キーは画面で入力し、ブラウザの localStorage にのみ保存します。
- 申し込み・契約（有効化/停止）・サイト・集計・エラー・キーの管理ができます。

## 作法（AI へのお願い）

1. 契約状態の変更（有効化・停止）は、ユーザーの明示の指示があるときだけ行ってください。
2. エラーはコードだけでなく内容を言葉で報告してください。
3. キーの無効化は取り消せません。実行前に必ず確認してください。
4. 申し込み・契約の情報は個人情報です。必要な範囲でのみ取得してください。
