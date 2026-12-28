# 課金まわりのセットアップ手順（石井さんの作業）

申し込み → 決済 → 有効化 → メール の仕組みは実装済みです。
金額を決めたら、以下の手順で Stripe と接続すれば公開できます。
**まずは Stripe のテストモードで全手順を確認するのがおすすめです**
（テストモードのキー・料金で設定し、テストカード `4242 4242 4242 4242` で申し込みを通してから、本番キーに差し替えます）。

---

## 1. Stripe で商品と料金を作る

Stripe ダッシュボード（対象モード: テスト or 本番）→「商品カタログ」→「商品を作成」

- 商品名: `DX-taro じぶんでサイト作成 LIGHT` / `STANDARD` / `PRO` / `PRO-MAX`（4プラン）
- 料金: 金額を入力 →「定期」（月次）→ 作成
- 作成後に表示される **price ID（`price_` で始まる文字列）** を控える
- 会員予約付きプランも同様に作り、price ID を控える

※ price ID は秘密情報ではないので、そのまま控えて大丈夫です。

## 2. Stripe のキーを Firebase に設定する

ターミナル（Codespaces）で `dx-taro-builder` フォルダに移動して実行します。
入力を求められるので、Stripe ダッシュボード「開発者 → APIキー」の値を貼ります。

```bash
# Stripe のシークレットキー（sk_test_... または sk_live_...）
firebase functions:secrets:set STRIPE_SECRET_KEY

# メール送信用（Zoho SMTP。他製品と同じ INFOMAIL_USER / INFOMAIL_PASS）
firebase functions:secrets:set INFOMAIL_USER
firebase functions:secrets:set INFOMAIL_PASS
```

差出人・返信先は `info@dx-taro.com` に固定です（`functions/lib/mail.js` の `MAIL_FROM_ADDRESS`。`MAIL_FROM` 環境変数は使いません）。SMTP認証は `INFOMAIL_USER`（admin@agent-partners.space）なので、Zoho側で info@dx-taro.com がそのアカウントの別名として送信できる状態にしてください。別名送信が許可されていない場合、メールは認証アドレスで再送され、エラー記録に残ります。

price ID は秘密ではないので、ファイルに書きます（このファイルは Git に含まれません）。

`functions/.env` を作って、以下を記入:

```
STRIPE_PRICE_ID_LIGHT=price_（ライト ¥3,800税別／税込¥4,180 の price ID）
STRIPE_PRICE_ID_STANDARD=price_（スタンダード ¥8,800税別／税込¥9,680）
STRIPE_PRICE_ID_PRO=price_（プロ ¥12,800税別／税込¥14,080）
STRIPE_PRICE_ID_PROMAX=price_（プロマックス ¥29,800税別／税込¥32,780）
STRIPE_PRICE_ID_EC=price_（会員予約付きプランの price ID。内部IDは ec）
```

### サイト毎オプション（スタンプ・通知・クーポン・チャット）の料金

スタンプ（月額500円・税別／税込550円）・プッシュ通知（月額5,000円・税別／税込5,500円）・
クーポン11（月額1,800円・税別／税込1,980円）の料金は2026-12-28にStripe本番で作成済みで、
price IDは `functions/lib/stamp.js` の defaultPriceId に書いてあります（env設定は不要。
上書きしたい時だけ各 `STRIPE_PRICE_ID_*` を書きます）。
他オプションは開始時に商品カタログで定期（月次）料金を作り、`functions/.env` に追記します。
金額は税込で作ります（表示は税別）。未設定のオプションは管理画面で「準備中」になり申し込めません。
フルセットはスタンプ＋クーポン＋チャットで、プッシュ通知は含まれません。

```
STRIPE_PRICE_ID_STAMP=price_（スタンプ ¥500税別／税込¥550。作成済み・通常は未設定でよい）
STRIPE_PRICE_ID_PUSH=price_（プッシュ通知 ¥5,000税別／税込¥5,500。作成済み・通常は未設定でよい）
STRIPE_PRICE_ID_COUPON=price_（クーポン11 ¥1,800税別／税込¥1,980。作成済み・通常は未設定でよい）
STRIPE_PRICE_ID_CHAT=price_（チャット ¥1,500税別／税込¥1,650 の price ID）
STRIPE_PRICE_ID_FULL=price_（フルセット ¥3,800税別／税込¥4,180 の price ID）
```

プッシュ通知の VAPID 鍵は、初回利用時にサーバーが自動生成して Firestore
（settings/vapid、クライアントからは読めません）に保管します。手作業は不要です。
自分で用意した鍵を使いたい時だけ `functions/.env` に書きます（その場合は両方）。

```
VAPID_PUBLIC_KEY=（公開鍵）
VAPID_PRIVATE_KEY=（秘密鍵）
VAPID_SUBJECT=mailto:admin@agent-partners.space
```

任意: 申し込み画面の料金表記を変えたい場合は次も書けます。

```
PLAN_PRICE_LABEL_LIGHT=月額 3,800円（税別）
PLAN_PRICE_LABEL_EC=月額 16,800円（税別）
```

## 3. Webhook を登録する

Stripe ダッシュボード →「開発者 → Webhook」→「エンドポイントを追加」

- エンドポイント URL: `https://dx-taro.web.app/billing/webhook`
- イベント: 次の5つを選択
  - `checkout.session.completed`
  - `customer.subscription.updated`
  - `customer.subscription.deleted`
  - `invoice.paid`
  - `invoice.payment_failed`
- 作成後に表示される **署名シークレット（`whsec_` で始まる文字列）** を使って設定:

```bash
firebase functions:secrets:set STRIPE_WEBHOOK_SECRET
```

※ 署名シークレットは秘密情報です。チャット等に貼らないでください。

## 4. 運営用窓口のセットアップトークンを設定する

運営用 API（申し込み管理・契約操作を AI から行う窓口）の初回キー発行に使います。
任意の長い文字列を決めて設定してください（これも秘密情報です）。

```bash
firebase functions:secrets:set OPERATOR_SETUP_TOKEN
```

## 5. デプロイ

```bash
cd dx-taro-builder
git pull
firebase deploy
```

## 6. 動作確認（テストモード時）

1. `https://dx-taro.web.app/signup` を開き、テスト用の内容で申し込む
2. 受付メール → 決済案内メールが届くことを確認
3. 決済案内リンクから Stripe のテスト決済画面へ進み、テストカード `4242 4242 4242 4242`（有効期限は未来の日付、CVCは任意の3桁）で支払う
4. 利用開始メールが届くこと、管理画面（`https://dx-taro.web.app/`）にログインしてサイトが作れることを確認
5. Stripe ダッシュボードでサブスクリプションが作成されていることを確認

## 7. 運営キーの発行（初回のみ）

デプロイ後、ターミナルから1回だけ実行します（`OPERATOR_SETUP_TOKEN` に手順4で決めた文字列）。

```bash
curl -X POST https://dx-taro.web.app/operator-api/v1/bootstrap \
  -H "Content-Type: application/json" \
  -d '{"setupToken":"（手順4の文字列）","label":"運営キー（初回）"}'
```

返ってきた `apiKey`（`opk_` で始まる文字列）は **この1回しか表示されません**。
大切に保管してください。使い方は `docs/operator-api-manual.md` を参照。

---

## 本番に切り替えるとき

- Stripe を本番モードにして、手順1〜3を本番の商品・キー・Webhook でやり直す
  （Webhook はテスト用と本番用で別々に登録します）
- `firebase deploy` を再実行する

## 備考

- メール送信（Zoho SMTP）が未設定でも、申し込み・決済・有効化の処理は止まりません（メールだけ送られず、ログに残ります）。
- 申し込み経由でない既存アカウント（運営者本人のアカウントを含む）は、課金ゲートの対象外で今まで通り使えます。
- 解約・支払い失敗は Webhook で自動的に契約状態へ反映されます（解約=cancelled、支払い失敗=停止中、回復=有効）。
