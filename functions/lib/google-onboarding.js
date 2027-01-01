// 公開後のGSC・GA4登録を、AIがその場で一緒に進めるための案内。
// 形はひとつだけ: 各自のGoogleアカウントでプロパティを作り、測定ID／確認コードを
// サイト設定へ入れ、サイトマップを登録して計測を始める。数字はGSC・GA4の
// 画面や書き出しを見せてもらって読む。OAuth連携は無い。

const MEASUREMENT_SPEC = {
  name: "おすすめ計測仕様（サイト側は自動）",
  automatic: [
    {
      event: "page_view",
      label: "ページ表示",
      detail: "どのページを何回見たか、ページ毎に数えます。GA4標準の計測です。",
    },
    {
      event: "dx_goal_page_view / dx_goal_inquiry / dx_goal_application / dx_goal_reservation / dx_goal_order / dx_goal_complete",
      label: "申し込み・問い合わせ等のページ到達",
      detail: "問い合わせ・申し込み・予約・注文・完了ページへ来た回数を、ページ毎に分けて数えます。ページのパスや data-dx-goal 属性で判定します。",
    },
    {
      event: "dx_scroll_25 / dx_scroll_50 / dx_scroll_75 / dx_scroll_90",
      label: "どこまで見たか",
      detail: "ページを25%・50%・75%・90%まで読んだ回数を、ページ毎に数えます。どのページで読まれていないか分かります。",
    },
    {
      event: "dx_visit / dx_visit_1 / dx_visit_2 / dx_visit_3 / dx_visit_4_5 / dx_visit_6_10 / dx_visit_11_plus",
      label: "何回目の訪問か",
      detail: "同じブラウザでの訪問回数を、最初に開いたページ毎に数えます。端末やブラウザが変わると別人として数えられるため、個人を特定する数字ではありません。",
    },
    {
      event: "dx_cta_click",
      label: "電話・メール・予約・問い合わせ等へのクリック",
      detail: "電話、メール、LINE、予約・問い合わせ・申し込み・注文へ進むリンクやボタンのクリックを、押されたページ毎に数えます。",
    },
    {
      event: "dx_form_submit",
      label: "問い合わせ・申し込み等のフォーム送信操作",
      detail: "送信ボタンを押した操作を、ページ毎に数えます。入力内容は送りません。送信成功そのものは完了ページ到達と合わせて確認します。",
    },
  ],
  perPage: {
    label: "ページ毎に分かります",
    detail: "上の計測は全部、どのページでの数字かを付けて送ります。GA4の画面や書き出しではページ毎に、表示回数・ユーザー・申し込み／問い合わせ等の到達・どこまで見たか・電話等のクリック・フォーム送信・何回目の訪問で来たかを見られます。検索側も、GSCの画面や書き出しでページ毎にどの検索語で表示・クリックされたかが分かります。",
  },
  ga4Side: [
    "GA4の「キーイベント」には、まず dx_goal_page_view（必要なら dx_goal_complete / dx_goal_application / dx_goal_inquiry）を印付けます。ここは本人のGoogleアカウント側の操作なので、AIは画面を見ながら一緒に案内します。",
    "訪問回数の細かい内訳までGA4で見たい場合は、dx_visit の visit_number / visit_number_bucket をカスタムディメンションとして登録します。登録しなくても dx_visit_1 等のイベント名で回数の幅は分かります。",
    "ページ毎の内訳はGA4側で pagePath 別に見られるので、カスタムディメンション登録は必須ではありません。GA4の画面でイベントをページ別に見たい場合は、dx_page_path をイベントスコープのカスタムディメンションとして登録します。",
    "氏名・メールアドレス・電話番号・フォーム入力内容はGA4へ送りません。",
  ],
};

function googleOnboarding({
  siteId = "",
  publicUrl = "",
  status = "",
  gaMeasurementId = null,
  gscVerificationCode = null,
} = {}) {
  const published = status === "published";
  const gaReady = !!gaMeasurementId;
  const gscReady = !!gscVerificationCode;
  const registrationReady = gaReady && gscReady;
  const sitemapUrl = publicUrl ? `${publicUrl.replace(/\/?$/, "/")}sitemap.xml` : null;

  let stage = "needs_registration";
  if (!published) stage = "not_published";
  else if (registrationReady) stage = "registration_ready";

  const missing = [];
  if (!gscReady) missing.push("GSC登録と所有権確認コード設定");
  if (!gaReady) missing.push("GA4登録と測定ID設定");

  let prompt;
  if (!published) {
    prompt = "公開したら、まずGoogleに見つけてもらうためGSCの登録が必要です。あわせて、サイトの訪問者の動向を掴むためにGA4も一緒に登録する事をおススメします。公開後に、やり方を説明しながら一緒に登録していきましょう。";
  } else if (!registrationReady) {
    prompt = "サイト公開後は、まずGoogleに見つけてもらうためGSCの登録が必要です。また、サイトの訪問者の動向を掴むためにGA4も一緒に登録する事をおススメします。やり方を説明しますので、一緒に登録していきましょう。登録後は、ページ毎に、申し込み・問い合わせページへの到達、どこまで見たか、何回目の訪問かなどが分かる計測の細かな設定もこちらで行います。オススメの仕様を提案しましょうか？";
  } else {
    prompt = "GSC・GA4の登録と計測は始まっています。数字を見るときは、GSC・GA4の画面や書き出しを見せてください。検索での表示・クリック、訪問者の動向、ページ毎の到達・どこまで見たか・再訪の様子から、直した方がいい所を提案できます。";
  }

  const steps = [];
  if (!published) {
    steps.push("まずサイトを公開する。公開URLが決まってからGSC・GA4へ登録する。");
  }
  if (!gscReady) {
    steps.push(`GSC: 本人のGoogleアカウントでSearch Consoleを開き、URLプレフィックスに公開URL（${publicUrl || "公開URL"}）を登録する。所有権確認はHTMLタグを選び、表示されたmetaタグ全体かcontentのコードをAIへ渡す。AIはPATCH /sites/${siteId || "{siteId}"} のgscVerificationCodeへ設定し、設定後に本人がSearch Consoleで「確認」を押す。`);
    steps.push(`GSC: 所有権確認後、サイトマップに${sitemapUrl || "公開URL/sitemap.xml"}を登録する。`);
  }
  if (!gaReady) {
    steps.push(`GA4: 本人のGoogleアカウントでGoogleアナリティクスのアカウントとGA4プロパティを作り、ウェブストリームに公開URL（${publicUrl || "公開URL"}）を登録する。測定ID（G-で始まるもの）をAIへ渡す。AIはPATCH /sites/${siteId || "{siteId}"} のgaMeasurementIdへ設定する。設定後、公開ページを開いてGA4のリアルタイムに表示されるか一緒に確認する。`);
  }
  steps.push("計測仕様: おすすめ仕様を本人へ示して同意を確認する。サイト側の到達・スクロール・訪問回数・CTA・フォーム送信操作イベントは、GA測定ID設定後、公開ページへ自動で入り、全部ページ毎に分かる形で送られる。GA4側のキーイベント印付けは本人の画面で一緒に進める。");
  steps.push("数字の確認: GSC・GA4の画面や書き出しを見せてもらい、状況把握から改善案まで出す。「常に監視できます」とは言わない。");

  return {
    stage,
    published,
    publicUrl: publicUrl || null,
    sitemapUrl,
    registration: {
      ga4: { ready: gaReady, measurementId: gaMeasurementId || null },
      gsc: { ready: gscReady, verificationCodeSet: gscReady },
      ready: registrationReady,
    },
    missing,
    prompt,
    steps,
    measurementSpec: MEASUREMENT_SPEC,
    consoleAction: {
      action: "scroll-to",
      section: "analytics-settings",
      label: "アクセス解析・検索の設定を開く",
    },
  };
}

module.exports = { googleOnboarding, MEASUREMENT_SPEC };
