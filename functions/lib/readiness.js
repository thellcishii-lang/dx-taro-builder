// フルコンシェルジュの先回りチェック: サイト作成・公開前に足りないものを
// 既存ページ・設定から機械的に判定できる範囲で返す。
// ここは「不足の指摘」だけ。ページの作成や公開はしない（AIがユーザーに提案し、
// 明示の指示で作る）。法務の要否は業種・販売形態で変わるため、断定せず
// severity: "must"（公開前にほぼ必須）/ "should"（あった方がよい）/
// "ask"（要否をユーザーに確認）で返す。
const { googleOnboarding } = require("./google-onboarding");

function textOf(page) {
  return `${page.title || ""} ${page.path || ""} ${String(page.html || "").replace(/<[^>]*>/g, " ")}`;
}
function hasPage(pages, patterns) {
  return pages.some((p) => patterns.some((re) => re.test(textOf(p))));
}
function anyText(pages, re) {
  return pages.some((p) => re.test(textOf(p)));
}

// site: { name, status, kind, industry, gaMeasurementId, gscVerificationCode,
//         googleConnected, googleConfigured, gscSiteUrl, gaPropertyId, publicUrl }
// （googleConnected は数字の読み取り連携済みか。登録・計測開始とは別）
// pages: [{ title, path, html }]
// contact: { enabled, notifyEmail } | null
// shop: shopSettings | null（enabled, reservationWindows, seats, chatEnabled 等）
function readinessCheck({ site = {}, pages = [], contact = null, shop = null } = {}) {
  const missing = [];
  const add = (id, severity, title, why, suggestion) =>
    missing.push({ id, severity, title, why, suggestion });

  const shopOn = !!(shop && shop.enabled);
  const sellsOnline = shopOn; // POS・モバイルオーダー・予約を使う店
  const hasReservation = shopOn && Array.isArray(shop.reservationWindows) && shop.reservationWindows.length > 0;

  if (!pages.length) {
    add("no-pages", "must", "ページがまだありません",
      "公開しても何も出ません。",
      "トップページから作りましょう。業種と店名を聞いて試作を出すのが早いです。");
    return { missing, checkedAt: null };
  }
  if (!site.industry) {
    add("industry", site.kind === "trial" ? "ask" : "should", "業種タイプが未設定です",
      "業種タイプで、必要なお店機能だけが出る形になります。ライトプランは最初の本番サイトで決めた業種で固定されます。",
      "業種を聞いて設定しましょう。ライトで迷っている場合は、試作で業種を試してから本番で決める形を案内してください。");
  }
  if (!pages.some((p) => (p.path || "/") === "/")) {
    add("no-top-page", "must", "トップページ（パス /）がありません",
      "公開URLの入口が無い状態です。",
      "パス / のページを作るか、既存ページのパスを / に直しましょう。");
  }

  // 法務ページ
  if (!hasPage(pages, [/特定商取引|特商法|tokusho/i])) {
    add("tokushoho", sellsOnline ? "must" : "ask",
      "特定商取引法に基づく表記（特商法表記）のページがありません",
      sellsOnline
        ? "予約・注文・決済を受ける店は、事業者名・住所・連絡先・支払方法・キャンセル条件等の表示が必要です。"
        : "ネットで販売・予約受付・有料申込を受ける場合は必要です。店舗案内だけなら不要なこともあります。",
      "事業者名・住所・電話・メール・支払方法・引渡し時期・キャンセル条件を聞いてページを作りましょう。電話番号は特商法表記の中だけに出すのが安全です。");
  }
  if (!hasPage(pages, [/プライバシー|privacy/i])) {
    add("privacy", "should", "プライバシーポリシーのページがありません",
      "問い合わせ・予約で名前や電話番号を受け取るなら、個人情報の扱いを書いておくのが基本です。",
      "取得する情報・利用目的・第三者提供・問い合わせ先を聞いて作りましょう。");
  }
  if (!hasPage(pages, [/利用規約|terms/i])) {
    add("terms", hasReservation || sellsOnline ? "should" : "ask",
      "利用規約のページがありません",
      "予約・注文を受ける場合は、キャンセルや利用条件の取り決めを書いておくと揉めません。",
      "予約・注文の条件、キャンセル料、免責などを聞いて作りましょう。");
  }
  if (hasReservation && !anyText(pages, /キャンセル/)) {
    add("cancel-policy", "should", "予約のキャンセルポリシーが書かれていません",
      "無断キャンセルや直前キャンセルの扱いが決まっていないと、現場で揉めます。",
      "何日前まで無料か、キャンセル料はいくらかを聞いて、予約ページと規約に書きましょう。");
  }

  // 基本情報・導線
  if (!anyText(pages, /営業時間|定休日|受付時間/)) {
    add("hours", "should", "営業時間・定休日が書かれていません",
      "来店・予約の判断材料で、無いと問い合わせが増えます。",
      "営業時間と定休日を聞いてトップか店舗案内に入れましょう。");
  }
  if (!anyText(pages, /住所|アクセス|〒|\d{3}-\d{4}/)) {
    add("address", "should", "住所・アクセスが書かれていません",
      "実店舗なら場所が分からないと来られません。無店舗なら不要です。",
      "住所と最寄り駅・駐車場を聞いて入れましょう。無店舗ならその旨を確認して済みにします。");
  }
  // 問い合わせ受付は既定ON（設定が無い＝ONで通知先未設定）
  const contactOn = !contact || contact.enabled !== false;
  if (!contactOn && !anyText(pages, /問い合わせ|お問合せ|contact/i)) {
    add("contact", "should", "問い合わせの導線がありません",
      "問い合わせフォームも連絡先の案内も無いと、見込み客を取りこぼします。",
      "お問い合わせ受付をONにするか、連絡方法をページに書きましょう。電話・メールをフッターに常時出すと営業電話が増えるので、フォームが無難です。");
  }
  if (contactOn && !((contact && contact.notifyEmail) || "").trim()) {
    add("contact-notify", "should", "問い合わせの通知先メールが未設定です（所有者のメールに届きます）",
      "店のメールで受けたい場合は通知先の設定が要ります。",
      "サイト設定のお問い合わせ欄で通知先メールを入れてもらいましょう（画面はAIが出せます）。");
  }

  // 店舗機能まわり
  if (shopOn && !(Array.isArray(shop.seats) && shop.seats.length)) {
    add("seats", "ask", "席が未登録です",
      "モバイルオーダーを使うなら席（テーブル・カウンター）の登録が要ります。予約だけなら不要です。",
      "席数と席名を聞いて登録しましょう。使わないなら確認して済みにします。");
  }
  if (site.kind === "trial") {
    add("trial", "ask", "このサイトは試作です（公開できません）",
      "気に入ったら本番に切り替える必要があります。",
      "公開する段階になったら、本番への切り替えを案内しましょう。");
  }
  const onboarding = googleOnboarding({
    siteId: site.siteId || "{siteId}",
    publicUrl: site.publicUrl || "",
    status: site.status,
    gaMeasurementId: site.gaMeasurementId || null,
    gscVerificationCode: site.gscVerificationCode || null,
    configured: !!site.googleConfigured,
    connected: !!site.googleConnected,
    gscSiteUrl: site.gscSiteUrl || null,
    gaPropertyId: site.gaPropertyId || null,
  });
  if (!site.gaMeasurementId || !site.gscVerificationCode) {
    const missingLabels = [
      !site.gscVerificationCode ? "GSC" : null,
      !site.gaMeasurementId ? "GA4" : null,
    ].filter(Boolean).join("・");
    add("analytics", "ask",
      site.status === "published"
        ? `公開済みですが${missingLabels}の登録がまだです`
        : `公開後に${missingLabels}の登録が必要です`,
      "GSCが無いとGoogleに見つけてもらうための登録・サイトマップ送信・検索状況の確認ができません。GA4が無いと訪問者の動向、申し込み・問い合わせページへの到達、どこまで見たか、再訪の様子が分かりません。",
      `${onboarding.prompt} 手順: ${onboarding.steps.join(" ")} 設定画面はpreview-command scroll-to analytics-settingsで出せます。`);
  } else if (site.status === "published" && !site.googleConnected) {
    add("seo-connection", "ask", "GSC・GA4の登録後の読み取り連携を提案しましょう",
      onboarding.readConnection.available
        ? "本人が読み取りを許可すると、検索での表示・クリックや訪問者の動向、到達・スクロール・再訪の数字をAIが読んで改善案まで出せます。"
        : "登録と計測は始まっています。数字の読み取り連携は現在使えないため、その間はGSC・GA4の画面やエクスポートを見せてもらえば改善案を出せます。",
      `${onboarding.prompt} 手順: ${onboarding.steps.join(" ")} 設定画面はpreview-command scroll-to analytics-settingsで出せます。`);
  } else if (site.status === "published" && site.googleConnected
      && (!site.gscSiteUrl || !site.gaPropertyId)) {
    add("seo-connection", "ask", "Google連携先プロパティの選択がまだです",
      "対象のSearch ConsoleとGA4を選ばないと、検索と訪問者の数字を読めません。",
      `${onboarding.prompt} 手順: ${onboarding.steps.join(" ")} 設定画面はpreview-command scroll-to analytics-settingsで出せます。`);
  }

  // SEO土台チェック（ページ単位でなく集計して件数で指摘する）
  const htmlOf = (p) => String(p.html || "");
  const count = (fn) => pages.filter(fn).length;
  const titleMissing = count((p) => !/<title\b[^>]*>\s*\S[\s\S]*?<\/title>/i.test(htmlOf(p)));
  if (titleMissing) {
    add("seo-title", "should", `titleタグが無いページが${titleMissing}件あります（全${pages.length}ページ）`,
      "titleは検索結果に出る見出しです。無いと検索で何のページか伝わりません。",
      "ページごとに、地域名・業態・そのページの言葉が分かるtitleを付けましょう。同名の地域と重なる場合は都道府県名も入れ、店名だけの繰り返しにしないでください。");
  }
  const descriptionMissing = count((p) =>
    !/<meta\b[^>]*\bname\s*=\s*(?:"description"|'description'|description\b)[^>]*>/i.test(htmlOf(p)));
  if (descriptionMissing) {
    add("seo-description", "should", `meta descriptionが無いページが${descriptionMissing}件あります（全${pages.length}ページ）`,
      "検索結果の説明文の材料になります。無いと本文の断片が勝手に使われます。",
      "ページごとに、地域名・業態・探す人の言葉（同義語も自然に）を入れたmeta descriptionを110〜130文字目安で付けましょう。長く詰め込むのではなく、検索結果で読める文にします。");
  }
  // 中身の質: 長さ・重複・構造化データ（MEO/AIO）まで見る。有無だけでは
  // 「対策済み」にならない（同義語・地域名の入れ方は ai-manual の節を参照）。
  const attrOf = (tag, name) => {
    const m = tag.match(new RegExp("\\b" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", "i"));
    return m ? String(m[1] ?? m[2] ?? m[3] ?? "").trim() : "";
  };
  const titleOf = (p) => String((htmlOf(p).match(/<title\b[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "")
    .replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  const descriptionOf = (p) => {
    for (const tag of htmlOf(p).match(/<meta\b[^>]*>/gi) || []) {
      if (attrOf(tag, "name").toLowerCase() === "description") return attrOf(tag, "content");
    }
    return "";
  };
  const dupCount = (values) => {
    const seen = new Map();
    for (const v of values) if (v) seen.set(v, (seen.get(v) || 0) + 1);
    return [...seen.values()].filter((n) => n > 1).reduce((a, n) => a + n, 0);
  };
  const titleDup = dupCount(pages.map(titleOf));
  if (titleDup) {
    add("seo-title-duplicate", "should", `同じtitleのページが${titleDup}件あります`,
      "titleが重なると、検索エンジンにも読者にもページの違いが伝わりません。同名地域では都道府県名が無いと重なります。",
      "ページごとに地域名（必要なら都道府県名）・業態・そのページの言葉でtitleを変えましょう。");
  }
  const descLengths = pages.map((p) => [...descriptionOf(p)].length).filter((n) => n > 0);
  const descBadLength = descLengths.filter((n) => n < 40 || n > 160).length;
  if (descBadLength) {
    add("seo-description-length", "ask", `meta descriptionが短すぎる／長すぎるページが${descBadLength}件あります`,
      "短いと材料不足、長すぎると検索結果で切れて読めません。詰め込みは対策になりません。",
      "110〜130文字目安で、地域名・業態・探す人の言葉（同義語も自然に）を入れた読める文に直しましょう。");
  }
  const descDup = dupCount(pages.map(descriptionOf));
  if (descDup) {
    add("seo-description-duplicate", "should", `同じmeta descriptionのページが${descDup}件あります`,
      "説明文が重なると、ページごとの対策になっていません。",
      "ページごとに内容・地域・業態に合わせて書き分けましょう。");
  }
  const structuredMissing = count((p) => !/application\/ld\+json/i.test(htmlOf(p)));
  if (pages.length && structuredMissing === pages.length) {
    add("seo-structured-data", "ask", "構造化データ（JSON-LD）がどのページにもありません",
      "MEO（店名・住所・電話・営業時間）とAIO（よくある質問・商品等）を検索・AI検索へ正確に伝える材料がありません。",
      "実在する本当の情報だけで、店舗ページにLocalBusiness等、質問ページにFAQPage等のJSON-LDを入れましょう。住所・電話・営業時間は本文とGoogleビジネスプロフィールと食い違わせないでください。評価や口コミ数をでっち上げないでください。");
  }
  const ogMissing = count((p) => !/<meta\b[^>]*\bproperty\s*=\s*(?:"og:title"|'og:title'|og:title\b)/i.test(htmlOf(p)));
  if (ogMissing) {
    add("seo-og", "ask", `og:title（SNS共有時の見出し）が無いページが${ogMissing}件あります（全${pages.length}ページ）`,
      "LINEやSNSで共有された時の見え方が整います。急ぎではありません。",
      "og:titleとog:description、できればog:imageを付けましょう。");
  }
  const h1Missing = count((p) => !/<h1\b[^>]*>[\s\S]*?<\/h1>/i.test(htmlOf(p)));
  if (h1Missing) {
    add("seo-h1", "should", `h1見出しが無いページが${h1Missing}件あります（全${pages.length}ページ）`,
      "h1はそのページの主題を検索エンジンと読者に伝える見出しです。",
      "ページの主題をh1で1つ置きましょう。店舗ページなら地域名と業態が自然に入る形（例:「飯能で今朝仕入れた野菜が、今日いちばん安い」）が検索にも読者にも伝わります。見た目の大きさはCSSで調整できます。");
  }
  let imgTotal = 0;
  let imgAltMissing = 0;
  for (const p of pages) {
    for (const tag of htmlOf(p).match(/<img\b[^>]*>/gi) || []) {
      imgTotal += 1;
      const alt = tag.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const value = alt ? (alt[1] ?? alt[2] ?? alt[3] ?? "") : null;
      if (value === null || !String(value).trim()) imgAltMissing += 1;
    }
  }
  if (imgAltMissing >= 5) {
    add("seo-img-alt", "ask", `alt（画像の説明）が無い画像が${imgAltMissing}件あります（画像${imgTotal}件中）`,
      "altは画像検索や読み上げで使われます。装飾だけの画像は空で構いません。",
      "内容のある写真（料理・店内・商品）には何が写っているか一言入れましょう。");
  }
  const noindexPages = pages.filter((p) => {
    const tags = htmlOf(p).match(/<meta\b[^>]*>/gi) || [];
    return tags.some((tag) =>
      /\bname\s*=\s*(?:"robots"|'robots'|robots\b)/i.test(tag)
      && /\bcontent\s*=\s*(?:"[^"]*\bnoindex\b|'[^']*\bnoindex\b|[^\s>]*noindex)/i.test(tag));
  });
  if (noindexPages.length) {
    add("seo-noindex", "should",
      `noindex（検索に出さない指定）が付いたページが${noindexPages.length}件あります`,
      `対象: ${noindexPages.map((p) => p.path || "/").join("、")}。公開ページに付いていると検索に出ません。意図したものなら問題ありません。`,
      "意図していない場合はmeta robotsのnoindexを外しましょう。");
  }

  const order = { must: 0, should: 1, ask: 2 };
  missing.sort((a, b) => order[a.severity] - order[b.severity]);
  return { missing };
}

module.exports = { readinessCheck };
