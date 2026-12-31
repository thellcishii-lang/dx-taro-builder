// 公開後のGSC・GA4登録を、AIがその場で一緒に進めるための案内。
// 登録・計測開始（各自のGoogleアカウントでプロパティを作り、測定ID／確認コードを
// サイト設定へ入れ、サイトマップを登録する）は運営側OAuth設定なしで進められる。
// 数字の読み取り（OAuth）は別で、使えない間は監視できると言わせない。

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
    detail: "上の計測は全部、どのページでの数字かを付けて送ります。レポートではページ毎に、表示回数・ユーザー・申し込み／問い合わせ等の到達・どこまで見たか・電話等のクリック・フォーム送信・何回目の訪問で来たかを1行で見られます。検索側も、ページ毎にどの検索語で表示・クリックされたかが分かります。",
  },
  ga4Side: [
    "GA4の「キーイベント」には、まず dx_goal_page_view（必要なら dx_goal_complete / dx_goal_application / dx_goal_inquiry）を印付けます。ここは本人のGoogleアカウント側の操作なので、AIは画面を見ながら一緒に案内します。",
    "訪問回数の細かい内訳までGA4で見たい場合は、dx_visit の visit_number / visit_number_bucket をカスタムディメンションとして登録します。登録しなくても dx_visit_1 等のイベント名で回数の幅は分かります。",
    "ページ毎の内訳はレポート側で pagePath 別に集計するので、カスタムディメンション登録は必須ではありません。GA4の画面でもイベントをページ別に見たい場合は、dx_page_path をイベントスコープのカスタムディメンションとして登録します。",
    "氏名・メールアドレス・電話番号・フォーム入力内容はGA4へ送りません。",
  ],
};

function googleOnboarding({
  siteId = "",
  publicUrl = "",
  status = "",
  gaMeasurementId = null,
  gscVerificationCode = null,
  configured = false,
  connected = false,
  gscSiteUrl = null,
  gaPropertyId = null,
} = {}) {
  const published = status === "published";
  const gaReady = !!gaMeasurementId;
  const gscReady = !!gscVerificationCode;
  const registrationReady = gaReady && gscReady;
  const propertyReady = !!gscSiteUrl && !!gaPropertyId;
  const sitemapUrl = publicUrl ? `${publicUrl.replace(/\/?$/, "/")}sitemap.xml` : null;

  let stage = "needs_registration";
  if (!published) stage = "not_published";
  else if (connected && propertyReady) stage = "ready";
  else if (connected) stage = "connected_needs_property";
  else if (registrationReady && configured) stage = "needs_read_connection";
  else if (registrationReady) stage = "registration_ready_read_unavailable";

  const missing = [];
  if (!gscReady) missing.push("GSC登録と所有権確認コード設定");
  if (!gaReady) missing.push("GA4登録と測定ID設定");
  if (published && registrationReady && configured && !connected) missing.push("Google読み取り連携の許可");
  if (published && connected && !propertyReady) missing.push("連携先プロパティの選択");

  let prompt;
  if (!published) {
    prompt = "公開したら、まずGoogleに見つけてもらうためGSCの登録が必要です。あわせて、サイトの訪問者の動向を掴むためにGA4も一緒に登録する事をおススメします。公開後に、やり方を説明しながら一緒に登録していきましょう。";
  } else if (!registrationReady) {
    prompt = "サイト公開後は、まずGoogleに見つけてもらうためGSCの登録が必要です。また、サイトの訪問者の動向を掴むためにGA4も一緒に登録する事をおススメします。やり方を説明しますので、一緒に登録していきましょう。登録後は、ページ毎に、申し込み・問い合わせページへの到達、どこまで見たか、何回目の訪問かなどが分かる計測の細かな設定もこちらで行います。オススメの仕様を提案しましょうか？";
  } else if (connected && propertyReady) {
    prompt = "GSC・GA4の登録と読み取り連携は済んでいます。検索での表示・クリック、訪問者の動向、ページ毎の到達・どこまで見たか・再訪の様子を見て、直した方がいい所を提案できます。";
  } else if (connected) {
    prompt = "Google連携は済んでいます。あとはSearch ConsoleとGA4の対象プロパティを選べば、検索と訪問者の数字を読めるようになります。一緒に確認していきましょう。";
  } else if (configured) {
    prompt = "GSC・GA4の登録と計測は始まっています。あとはコンソールでGoogle読み取り連携を許可してもらうと、検索での表示・クリックや訪問者の動向をこちらで読んで、改善案まで出せるようになります。一緒に進めていきましょう。";
  } else {
    prompt = "GSC・GA4の登録と計測は始まっています。数字をAIが直接読む連携は現在準備中なので、その間はGSC・GA4の画面やエクスポートを見せてもらえれば、状況把握から改善案まで出せます。";
  }
  if (published && !registrationReady && !configured) {
    prompt += " なお、登録と計測自体は今すぐ始められます。数字をAIが直接読む連携は現在準備中なので、その間はGSC・GA4の画面やエクスポートを見せてもらえれば改善案まで出せます。";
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
  if (configured && !connected) {
    steps.push("読み取り連携: コンソールのサイト設定「アクセス解析・検索の設定」を開き、本人がGoogle連携ボタンから読み取り専用の許可をする。AIはpreview-command scroll-to analytics-settingsでその画面を出せるが、許可そのものは代行できない。");
  } else if (!configured) {
    steps.push("読み取り連携: 現在は数字の読み取り連携が使えないため「常に監視できます」とは言わない。GSC・GA4の画面やエクスポートを見せてもらい、状況把握から改善案まで出す。");
  }
  if (connected && !propertyReady) {
    steps.push("連携先選択: コンソールのサイト設定「アクセス解析・検索の設定」で、対象のSearch ConsoleプロパティとGA4プロパティを選ぶ。");
  }
  if (connected && propertyReady) {
    steps.push(`確認: GET /sites/${siteId || "{siteId}"}/seo-reportで検索・流入と、ページ毎の内訳（ga.pageBreakdown、検索語×ページのgsc.queryPages）を確認し、どのページの数字かを添えて改善案を出す。`);
  }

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
    readConnection: {
      available: !!configured,
      connected: !!connected,
      gscPropertySelected: !!gscSiteUrl,
      gaPropertySelected: !!gaPropertyId,
      ready: !!(connected && propertyReady),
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
