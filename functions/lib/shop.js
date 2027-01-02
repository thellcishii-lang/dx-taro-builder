// お店機能（飲食店向け: 予約・POSレジ・モバイルオーダー・タッチ決済）の純粋ロジック。
// Firestore に触れない検証・計算だけをここに置き、テストできるようにする。
// 金額はすべて税込・円の整数。支払いは会計時（注文時は決済しない）。

const stampLib = require("./stamp");

const ORDER_STATUSES = ["new", "preparing", "ready", "served", "paid", "cancelled"];
const RESERVATION_STATUSES = ["booked", "arrived", "cancelled"];
const PAYMENT_METHODS = ["cash", "card", "qr", "square", "other"];

// 状態遷移: 逆戻りと、確定済み（paid/cancelled）からの変更を止める。
const ORDER_TRANSITIONS = {
  new: ["preparing", "ready", "served", "paid", "cancelled"],
  preparing: ["ready", "served", "paid", "cancelled"],
  ready: ["preparing", "served", "paid", "cancelled"], // preparing へは押し間違いを戻す時だけ
  served: ["ready", "preparing", "paid", "cancelled"], // ready/preparing へは押し間違いを戻す時だけ
  paid: [],
  cancelled: [],
};
// 未会計（席の合計・会計対象）。提供済みでも会計まではここに残る。
const OPEN_ORDER_STATUSES = ["new", "preparing", "ready", "served"];
const RESERVATION_TRANSITIONS = {
  booked: ["arrived", "cancelled"],
  arrived: ["cancelled"],
  cancelled: [],
};

function canTransitionOrder(from, to) {
  return (ORDER_TRANSITIONS[from] || []).includes(to);
}
function canTransitionReservation(from, to) {
  return (RESERVATION_TRANSITIONS[from] || []).includes(to);
}

// ---- 「注文きたよ」画面（厨房／提供管理）の提供状態 ----
// 流れ: new=注文入ったよ → preparing=準備中だよ → ready=提供可（作り終わり・配膳待ち）
//       → served=提供済み（配膳が持って行って置いた）→ paid=会計済み。
// 明細ごとに readyLineIndexes（提供可）と servedLineIndexes（提供済み）を持ち、
// 注文全体の status は明細から寄せるので、状態と明細チェックがずれない。
// 厨房画面に出るのは new/preparing/ready だけ。提供済みになったら厨房から消える。
const KITCHEN_OPEN_STATUSES = ["new", "preparing", "ready"];
function cleanLineIndexes(raw, items) {
  return [...new Set((Array.isArray(raw) ? raw : [])
    .filter(i => Number.isInteger(i) && i >= 0 && i < items.length))].sort((a, b) => a - b);
}
function resolveServedLineIndexes(order) {
  const items = Array.isArray(order && order.items) ? order.items : [];
  if (order && order.status === "served") return items.map((_, i) => i);
  return cleanLineIndexes(order && order.servedLineIndexes, items);
}
function resolveReadyLineIndexes(order) {
  const items = Array.isArray(order && order.items) ? order.items : [];
  if (order && (order.status === "ready" || order.status === "served")) return items.map((_, i) => i);
  // 提供済みの明細は提供可も兼ねる
  return cleanLineIndexes([...(Array.isArray(order && order.readyLineIndexes) ? order.readyLineIndexes : []),
    ...resolveServedLineIndexes(order)], items);
}
// 明細の状態から注文全体の status を決める。
function deriveOrderStatus(order, readyLineIndexes, servedLineIndexes) {
  const items = Array.isArray(order && order.items) ? order.items : [];
  if (items.length && servedLineIndexes.length >= items.length) return "served";
  if (items.length && readyLineIndexes.length >= items.length) return "ready";
  if (readyLineIndexes.length || servedLineIndexes.length) return "preparing";
  // 全部外したら準備中に戻す（注文入ったよのまま明細を触っていない分は new のまま）
  return order && order.status === "new" ? "new" : "preparing";
}
// 明細1行の段階付け。stage: "ready"（提供可）/ "served"（提供済み）/ "none"（まだ）。
// 厨房では作り終わったら ready、配膳は持って行ったら served。押し間違いは戻せる。
function applyLineStage(order, lineIndex, stage) {
  const items = Array.isArray(order && order.items) ? order.items : [];
  if (!order || ![...KITCHEN_OPEN_STATUSES, "served"].includes(order.status)) {
    return { ok: false, error: "order_closed", message: "会計済み・取消の注文は変更できません。" };
  }
  if (!Number.isInteger(lineIndex) || lineIndex < 0 || lineIndex >= items.length) {
    return { ok: false, error: "validation", message: "明細の番号（lineIndex）が正しくありません。" };
  }
  if (!["ready", "served", "none"].includes(stage)) {
    return { ok: false, error: "validation", message: "stage は ready（提供可）/ served（提供済み）/ none（まだ）のどれかで送ってください。" };
  }
  const ready = new Set(resolveReadyLineIndexes(order));
  const served = new Set(resolveServedLineIndexes(order));
  if (stage === "served") { served.add(lineIndex); ready.add(lineIndex); }
  else if (stage === "ready") { ready.add(lineIndex); served.delete(lineIndex); }
  else { ready.delete(lineIndex); served.delete(lineIndex); }
  const readyLineIndexes = [...ready].sort((a, b) => a - b);
  const servedLineIndexes = [...served].sort((a, b) => a - b);
  return { ok: true, readyLineIndexes, servedLineIndexes,
    status: deriveOrderStatus(order, readyLineIndexes, servedLineIndexes) };
}
// 旧API互換: 明細の「出した」付け外し。外したら提供可に戻る。
function applyServedLine(order, lineIndex, served) {
  return applyLineStage(order, lineIndex, served ? "served" : "ready");
}
// 厨房画面に出す注文: 未会計のうち提供済みでない分だけ。古い順（先に来た注文が上）。
// 昨日の分が残っていたら今日分と一緒に出す（出し忘れを埋もれさせない）。
function kitchenOrders(orders, today) {
  return (orders || [])
    .filter(o => KITCHEN_OPEN_STATUSES.includes(o.status) && (!o.orderDate || o.orderDate <= today))
    .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
}
function kitchenCounts(orders) {
  const counts = { new: 0, preparing: 0, ready: 0, open: 0 };
  for (const o of orders || []) {
    if (counts[o.status] !== undefined) counts[o.status] += 1;
  }
  counts.open = counts.new + counts.preparing + counts.ready;
  return counts;
}

// 画面ベース（テンプレート）。色テーマ3種と配置スタイル3種を分けて、自由に組み合わせる。
// 例: 白い色（simple）で配置は大きなボタン型（big）。ベースは出発点で、
// customCss で色・大きさ・配置・角丸・フォントサイズ等を自由に変形できる。
const ORDER_THEMES = [
  { id: "simple", name: "シンプル白", note: "白地に紺とオレンジ。迷ったらこれ" },
  { id: "dark", name: "夜の店ダーク", note: "黒地で落ち着いた雰囲気。居酒屋・バー向け" },
  { id: "colorful", name: "元気カラフル", note: "明るい色と大きな丸み。カフェ・ファミリー向け" },
];
const POS_THEMES = [
  { id: "simple", name: "シンプル白", note: "白地で見やすい標準" },
  { id: "dark", name: "集中ダーク", note: "黒地で目が疲れにくい。夜の営業向け" },
  { id: "colorful", name: "見やすいカラフル", note: "色分けと大きなボタンで押し間違いを減らす" },
];
const ORDER_LAYOUTS = [
  { id: "list", name: "リスト型", note: "メニューを縦一列に並べる。品数が多い店向け" },
  { id: "grid", name: "カード格子型", note: "カードを格子に並べる標準の配置" },
  { id: "big", name: "大きなボタン型", note: "大きなカードと数量ボタンで押しやすい" },
];
const KITCHEN_THEMES = [
  { id: "simple", name: "シンプル白", note: "白地で注文が見やすい標準" },
  { id: "dark", name: "集中ダーク", note: "黒地で新着が目立つ。夜の厨房向け" },
  { id: "colorful", name: "見やすいカラフル", note: "状態の色分けがはっきりする" },
];
const KITCHEN_LAYOUTS = [
  { id: "list", name: "一覧型", note: "注文を縦に並べる標準" },
  { id: "grid", name: "カード格子型", note: "注文カードを格子に並べて全体を見渡す" },
  { id: "big", name: "大きな文字型", note: "席名と明細が大きく、離れていても読める" },
];
// モバイルオーダー側Base書庫の見本。採用しても替わるのは見た目（色・配置）だけで、
// 商品・値段・売り切れ・注文データは上書きしない。モバイルオーダーは
// スマホ用とタブレット用の2画面を別々に持つ。
const SCREEN_BASES = [
  { id: "standard", name: "標準セット", note: "白地で迷わない標準。スマホはカード格子、タブレットは大きなボタン",
    design: { orderPhoneTheme: "simple", orderPhoneLayout: "grid", orderTabletTheme: "simple", orderTabletLayout: "big",
      kitchenTheme: "simple", kitchenLayout: "grid", posTheme: "simple", posLayout: "list" } },
  { id: "night", name: "夜の店セット", note: "黒地で落ち着いた夜の店。厨房は新着が目立つダーク",
    design: { orderPhoneTheme: "dark", orderPhoneLayout: "list", orderTabletTheme: "dark", orderTabletLayout: "grid",
      kitchenTheme: "dark", kitchenLayout: "grid", posTheme: "dark", posLayout: "grid" } },
  { id: "colorful", name: "元気カラフルセット", note: "明るい色と大きなボタン。カフェ・ファミリー向け",
    design: { orderPhoneTheme: "colorful", orderPhoneLayout: "big", orderTabletTheme: "colorful", orderTabletLayout: "big",
      kitchenTheme: "colorful", kitchenLayout: "big", posTheme: "colorful", posLayout: "big" } },
];
const POS_LAYOUTS = [
  { id: "list", name: "一覧型", note: "席ごとの注文を縦に並べる標準の配置" },
  { id: "grid", name: "席グリッド型", note: "席の注文を格子に並べて全体を見渡す" },
  { id: "big", name: "大きなボタン型", note: "会計ボタンと文字が大きく押し間違いを減らす" },
];
// 席QRカード（席に貼るカード）のデザイン。大きさはmmで持ち、印刷の実寸に合わせる。
// AIに「カードは名刺サイズで、黒地に」と言えば、設定を変えて印刷まで案内できる。
const CARD_THEMES = [
  { id: "simple", name: "シンプル白", note: "白地に紺。印刷向きで迷ったらこれ" },
  { id: "dark", name: "夜の店ダーク", note: "黒地で落ち着いた雰囲気。居酒屋・バー向け" },
  { id: "colorful", name: "元気カラフル", note: "明るい色。カフェ・ファミリー向け" },
];
const CARD_PRESETS = [
  { id: "meishi", name: "名刺サイズ", widthMm: 91, heightMm: 55 },
  { id: "square", name: "正方形", widthMm: 100, heightMm: 100 },
  { id: "hagaki", name: "はがき", widthMm: 100, heightMm: 148 },
  { id: "pop", name: "卓上POP", widthMm: 100, heightMm: 150 },
  { id: "a6", name: "A6", widthMm: 105, heightMm: 148 },
  { id: "a5", name: "A5（大きめ）", widthMm: 148, heightMm: 210 },
];
const CARD_QR_SIZES = [
  { id: "small", name: "小さめ", ratio: 0.52 },
  { id: "standard", name: "標準", ratio: 0.66 },
  { id: "large", name: "大きめ", ratio: 0.8 },
];
// 印刷用紙。widthMm×heightMm は縦向きの寸法。
const PAPER_SIZES = [
  { id: "a4", name: "A4", widthMm: 210, heightMm: 297 },
  { id: "a5", name: "A5", widthMm: 148, heightMm: 210 },
  { id: "b5", name: "B5", widthMm: 182, heightMm: 257 },
  { id: "hagaki", name: "はがき", widthMm: 100, heightMm: 148 },
];
const CARD_MM_MIN = 30;
const CARD_MM_MAX = 420;
const CARD_MESSAGE_MAX = 60;
const DEFAULT_CARD = {
  cardWidthMm: 100,
  cardHeightMm: 148,
  cardTheme: "simple",
  cardMessage: "スマホで読み取って注文",
  cardShowShopName: true,
  cardShowSeatName: true,
  cardQrSize: "standard",
};
function resolveCardSettings(settings) {
  const s = settings || {};
  const mm = (v, fallback) => (typeof v === "number" && Number.isFinite(v) && v >= CARD_MM_MIN && v <= CARD_MM_MAX ? Math.round(v) : fallback);
  return {
    cardWidthMm: mm(s.cardWidthMm, DEFAULT_CARD.cardWidthMm),
    cardHeightMm: mm(s.cardHeightMm, DEFAULT_CARD.cardHeightMm),
    cardTheme: CARD_THEMES.some(t => t.id === s.cardTheme) ? s.cardTheme : DEFAULT_CARD.cardTheme,
    cardMessage: typeof s.cardMessage === "string" && s.cardMessage.length <= CARD_MESSAGE_MAX ? s.cardMessage : DEFAULT_CARD.cardMessage,
    cardShowShopName: typeof s.cardShowShopName === "boolean" ? s.cardShowShopName : DEFAULT_CARD.cardShowShopName,
    cardShowSeatName: typeof s.cardShowSeatName === "boolean" ? s.cardShowSeatName : DEFAULT_CARD.cardShowSeatName,
    cardQrSize: CARD_QR_SIZES.some(t => t.id === s.cardQrSize) ? s.cardQrSize : DEFAULT_CARD.cardQrSize,
  };
}
// カードが用紙に何枚入るかの計算。用紙は縦・横どちら向きでも試し、多く入る方を選ぶ。
// 余白 marginMm（四辺）とカード間のすき間 gapMm（切り取り線の分）を引いて数える。
// 1枚も入らない大きさは、縮小して1枚ずつ印刷する形として理由を返す。
function cardPrintLayout(cardWidthMm, cardHeightMm, paperId, { marginMm = 10, gapMm = 4, count = 0 } = {}) {
  const paper = PAPER_SIZES.find(p => p.id === paperId) || PAPER_SIZES[0];
  const cw = Number(cardWidthMm), ch = Number(cardHeightMm);
  if (!(cw > 0) || !(ch > 0)) {
    return { ok: false, paper, perPage: 0, cols: 0, rows: 0, pages: 0, orientation: "portrait", fits: false, scaledToFit: false, message: "カードの大きさを入れてください。" };
  }
  const tryOrientation = (orientation, pw, ph) => {
    const usableW = pw - marginMm * 2;
    const usableH = ph - marginMm * 2;
    const cols = Math.floor((usableW + gapMm) / (cw + gapMm));
    const rows = Math.floor((usableH + gapMm) / (ch + gapMm));
    return { orientation, paperWidthMm: pw, paperHeightMm: ph, cols: Math.max(0, cols), rows: Math.max(0, rows), perPage: Math.max(0, cols) * Math.max(0, rows) };
  };
  const portrait = tryOrientation("portrait", paper.widthMm, paper.heightMm);
  const landscape = tryOrientation("landscape", paper.heightMm, paper.widthMm);
  const best = landscape.perPage > portrait.perPage ? landscape : portrait;
  if (best.perPage >= 1) {
    const pages = count > 0 ? Math.ceil(count / best.perPage) : 0;
    const orientLabel = best.orientation === "landscape" ? "横向きで" : "";
    let message = `${paper.name}なら${orientLabel}横${best.cols}枚×縦${best.rows}枚で、1枚の用紙に${best.perPage}枚入ります。`;
    if (count > 0) message += `全${count}席分は${pages}ページです。`;
    return { ok: true, paper, ...best, pages, fits: true, scaledToFit: false, marginMm, gapMm, message };
  }
  // 余白を引くと入らない。カード自体が用紙より大きいか、横幅が足りないかで理由を分ける。
  const fitsPaperItself = (cw <= paper.widthMm && ch <= paper.heightMm) || (cw <= paper.heightMm && ch <= paper.widthMm);
  const orientation = cw > paper.widthMm && cw <= paper.heightMm ? "landscape" : "portrait";
  const paperWidthMm = orientation === "landscape" ? paper.heightMm : paper.widthMm;
  const paperHeightMm = orientation === "landscape" ? paper.widthMm : paper.heightMm;
  const message = fitsPaperItself
    ? `${paper.name}では余白を取ると横幅が足りないので、1枚ずつの印刷になります。`
    : `カード（${cw}×${ch}mm）が${paper.name}（${paper.widthMm}×${paper.heightMm}mm）より大きいので、縮小して1枚ずつの印刷になります。実寸で出したい場合は、大きい用紙を選ぶかカードを小さくしてください。`;
  return {
    ok: true, paper, orientation, paperWidthMm, paperHeightMm,
    cols: 1, rows: 1, perPage: 1, pages: count > 0 ? count : 0,
    fits: false, scaledToFit: true, marginMm: 0, gapMm: 0, message,
  };
}

const CUSTOM_CSS_MAX = 20000;
// 自由変形は広く許すが、操作に必須の要素が消える・押せなくなる記述だけ止める。
function validateCustomCss(css) {
  if (typeof css !== "string") return { ok: false, errors: ["customCss は文字列で送ってください。"] };
  if (css.length > CUSTOM_CSS_MAX) return { ok: false, errors: [`customCss は${CUSTOM_CSS_MAX}字までです。`] };
  const lower = css.toLowerCase();
  const banned = [
    [/<\/?(style|script)/, "style / script タグは書けません（CSSだけ送ってください）。"],
    [/javascript\s*:/, "javascript: は書けません。"],
    [/expression\s*\(/, "expression() は書けません。"],
    [/@import/, "@import は書けません（外部CSSの読み込み不可）。"],
    [/url\s*\(/, "url() は書けません（外部画像・フォントの読み込み不可）。色・大きさ・配置で変形してください。"],
    [/behavior\s*:/, "behavior は書けません。"],
    [/-moz-binding/, "-moz-binding は書けません。"],
    // 必須要素を消す・押せなくする記述
    [/display\s*:\s*none/, "display:none は書けません（注文・会計ボタンが消えるため）。"],
    [/visibility\s*:\s*(hidden|collapse)/, "visibility:hidden は書けません（ボタンが見えなくなるため）。"],
    [/opacity\s*:\s*0(\.0+)?\b/, "opacity:0 は書けません（ボタンが見えなくなるため）。"],
    [/pointer-events\s*:\s*none/, "pointer-events:none は書けません（ボタンが押せなくなるため）。"],
    [/font-size\s*:\s*0(px|em|rem|%)?\b/, "font-size:0 は書けません（文字が消えるため）。"],
    [/(width|height)\s*:\s*0(px|em|rem|%)?\b/, "width/height:0 は書けません（要素が消えるため）。"],
    [/transform\s*:[^;}]*scale\s*\(\s*0/, "transform: scale(0) は書けません（要素が消えるため）。"],
    [/clip-path\s*:\s*inset\s*\(\s*(100%|[5-9]\d%)/, "要素を切り取って消す clip-path は書けません。"],
    [/-\d{4,}(px|em|rem)/, "画面外へ飛ばす大きな負の値は書けません。"],
    [/content-visibility\s*:\s*hidden/, "content-visibility:hidden は書けません。"],
  ];
  const errors = banned.filter(([re]) => re.test(lower)).map(([, msg]) => msg);
  return { ok: !errors.length, value: css, errors };
}
function resolveTheme(themes, id) {
  return themes.some(t => t.id === id) ? id : "simple";
}
function resolveLayout(layouts, id, fallback) {
  return layouts.some(t => t.id === id) ? id : fallback;
}
// 配置が未設定の旧設定の移行: カラフルは大きな丸み・ボタンが特徴だったので big、
// それ以外は従来の標準配置（注文=格子、レジ=一覧）にする。
function defaultLayoutFor(kind, themeId) {
  if (themeId === "colorful") return "big";
  return kind === "order" ? "grid" : "list";
}

const DEFAULT_SETTINGS = {
  enabled: false,
  tables: 0, // 旧設定互換。席は種類×数量で登録するまで空（デフォルトで席は出さない）
  seats: null, // [{id, name}] 例: カウンター1、ボックス1。席ごとのQRはこの id で発行する
  // 予約枠: 何時何分から〜何時何分まで、その枠で何人まで受け付けるか。いくつも入る。
  reservationWindows: [
    { from: "11:30", to: "13:30", seats: 20 },
    { from: "18:00", to: "20:00", seats: 20 },
  ],
  reservationSlots: ["11:30", "18:00"], // 旧形式互換（枠の開始時刻）
  seatsPerSlot: 20, // 旧形式互換
  connectAccountId: null,
  connectStatus: "not_started", // not_started / pending / active / restricted / error
  connectError: null,
  tapToPayEnabled: false,
  terminalLocationId: null, // Stripe Terminal の店舗Location（タッチ決済端末の登録先）
  terminalReaderId: null, // POSで使うタッチ決済端末（登録済みReaderのID）
  squareEnabled: false, // Square対面決済（POSからSquare POSアプリへリンク。店のSquareアカウント・Readerで決済）
  orderTheme: "simple", // モバイルオーダー・予約フォームの色テーマ
  posTheme: "simple", // POSレジ・予約管理の色テーマ
  orderLayout: "grid", // モバイルオーダー・予約フォームの配置スタイル（旧・スマホ用と共通）
  posLayout: "list", // POSレジ・予約管理の配置スタイル
  // 店舗画面の見た目。サイトのページとは別に持ち、試作一覧には混ぜない。
  // モバイルオーダーはスマホ用・タブレット用の2画面、厨房・POSは各1画面。
  screenBaseId: "", // モバイルオーダー側Base書庫で採用した見本（空=未採用）
  orderPhoneTheme: null, orderPhoneLayout: null, // 未設定は orderTheme/orderLayout を使う
  orderTabletTheme: null, orderTabletLayout: null,
  kitchenTheme: "simple", kitchenLayout: "grid",
  customCss: "", // AIが自由変形するための追加CSS（全お店画面に適用）
  // お楽しみ機能のオン/オフ。コンソールの「当たり機能をつける」等のボタンで切り替える。
  // オフの間は設定欄・メニューバッジを出さず、抽選・クーポン発行もしない（商品側の設定は残る）。
  staffMembers: [], // 担当スタッフ [{id, name}]。指名ありタイプで登録すると予約フォームに指名が出る
  closedWeekdays: [], // 定休曜日 [0=日..6=土]。その曜日は予約を受け付けない
  closedDates: [], // 臨時休業日 ["YYYY-MM-DD"]。その日は予約を受け付けない
  courses: [], // 予約コース [{id, name, price, description, published}]
  courseSelectionEnabled: false, // 予約フォームでコース選択を出すか
  smsAuthEnabled: false, // 予約のSMS認証（一通8円・デポジット式。送信事業者設定後に有効）
  smsDepositBalance: 0, // SMS認証のデポジット残高（円）。サーバーだけが書く
  // 店員呼び出し: 客席モバイルオーダーの呼び出しボタン。押すと厨房・配膳・レジ・店員画面
  // 全てに出る。出す種類は店が選べる（ON/OFFと文言。既定は下の4種）。
  staffCallEnabled: true,
  staffCallKinds: null, // null=既定の4種。[{id, label, enabled}]
  itemTable: null, // 商品一覧の表。null=ベースの表（BASE_ITEM_TABLE）。AIが列・見出し・空行を変えられる
  // メニューページ（オプション・準備中）: 表紙→タップでめくるページ群。商品・価格・売り切れの正はshopItemsで、
  // ページは見せ方（見出し・写真・出すカテゴリー）だけを持つ。契約ゲートは stamp.js の menu 機能。
  menuPagesEnabled: true,
  menuPages: [],
  // モバイルオーダーのスタイル: standard=今の形 / rich=リッチスタイル（店のタブレット想定。
  // 上にタブ、メインは季節・期間の画像が左右に動き、メニューは2列×3段を矢印でめくる）。
  // リッチはベースで、色・配置・customCss の自由変形はその上に重なる。
  orderStyle: "standard",
  richMenu: { activeSeasonId: "", seasons: [] },
  atariEnabled: false, // 当たり（注文したその場で結果）
  gachaEnabled: false, // ガチャ（注文後に回して結果）
  couponEnabled: false, // クーポン（頼んだお客さんに付く）
  // サイト毎オプション（スタンプ・プッシュ通知・クーポン・チャット。別料金。
  // 契約集合 options はサーバーだけが書く。デザイン・集める数・特典は店が好きに変えられる）
  stampEnabled: false,
  stampGoal: stampLib.DEFAULT_STAMP_SETTINGS.stampGoal,
  stampRewardText: stampLib.DEFAULT_STAMP_SETTINGS.stampRewardText,
  stampCouponValidDays: stampLib.DEFAULT_STAMP_SETTINGS.stampCouponValidDays,
  stampDesign: stampLib.DEFAULT_STAMP_SETTINGS.stampDesign,
  pushDesign: stampLib.DEFAULT_STAMP_SETTINGS.pushDesign,
  customerDesign: stampLib.DEFAULT_STAMP_SETTINGS.customerDesign,
  posterDesign: stampLib.DEFAULT_STAMP_SETTINGS.posterDesign,
  stampDailyLimit: stampLib.DEFAULT_STAMP_SETTINGS.stampDailyLimit,
  stampTriggers: stampLib.DEFAULT_STAMP_SETTINGS.stampTriggers,
  chatEnabled: false,
  chatSiteWidgetEnabled: false,
  chatWidgetLabel: stampLib.DEFAULT_STAMP_SETTINGS.chatWidgetLabel,
  chatAiMode: stampLib.DEFAULT_STAMP_SETTINGS.chatAiMode,
  couponRules: [],
  weatherLat: null,
  weatherLng: null,
  weatherPlaceLabel: "",
  options: {},
  stampPlan: null, // 旧形式（読み取り互換のみ）
  stampPlanStatus: null,
  stampSubscriptionId: null,
  // 席QRカードのデザイン（大きさはmm。印刷の実寸に合わせる）
  cardWidthMm: DEFAULT_CARD.cardWidthMm,
  cardHeightMm: DEFAULT_CARD.cardHeightMm,
  cardTheme: DEFAULT_CARD.cardTheme,
  cardMessage: DEFAULT_CARD.cardMessage,
  cardShowShopName: DEFAULT_CARD.cardShowShopName,
  cardShowSeatName: DEFAULT_CARD.cardShowSeatName,
  cardQrSize: DEFAULT_CARD.cardQrSize,
};

function isInt(v) { return Number.isInteger(v); }

// 日本時間の今日（YYYY-MM-DD）。now はテスト用に差し替え可能。
function todayJst(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function isValidDateStr(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function isValidTimeStr(s) {
  return typeof s === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
}
function timeToMinutes(s) { const [h, m] = s.split(":").map(Number); return h * 60 + m; }
function minutesToTime(n) { const v = ((n % 1440) + 1440) % 1440; return `${String(Math.floor(v / 60)).padStart(2, "0")}:${String(v % 60).padStart(2, "0")}`; }

// 予約枠の検証: [{from:"17:00", to:"19:00", seats:10}, ...] いくつも入る。
function validateReservationWindows(input) {
  if (!Array.isArray(input) || input.length > 24) {
    return { ok: false, errors: ["予約枠（reservationWindows）は0〜24件の配列で送ってください。"] };
  }
  const windows = []; const seen = new Set(); const errors = [];
  input.forEach((raw, i) => {
    const from = raw && raw.from, to = raw && raw.to, seats = raw && raw.seats;
    if (!isValidTimeStr(from) || !isValidTimeStr(to)) { errors.push(`予約枠の開始・終了は "17:00" 形式で送ってください（${i + 1}件目）。`); return; }
    if (timeToMinutes(to) <= timeToMinutes(from)) { errors.push(`予約枠は終了が開始より後になるようにしてください（${from}〜${to}）。`); return; }
    if (!isInt(seats) || seats < 1 || seats > 1000) { errors.push(`予約枠の人数（seats）は1〜1000の整数で送ってください（${from}〜${to}）。`); return; }
    const key = `${from}-${to}`;
    if (seen.has(key)) { errors.push(`予約枠「${from}〜${to}」が重複しています。`); return; }
    seen.add(key); windows.push({ from, to, seats });
  });
  windows.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  return { ok: !errors.length, value: windows, errors };
}
// 予約枠の解決。新しい reservationWindows があればそれが正。
// 旧設定（reservationSlots の時刻一覧＋seatsPerSlot）だけの場合は、
// 各時刻を「その時刻から1時間・seatsPerSlot人」の枠として移行する（受付時刻と人数はそのまま）。
function resolveReservationWindows(settings) {
  const s = settings || {};
  if (Array.isArray(s.reservationWindows)) {
    const v = validateReservationWindows(s.reservationWindows);
    if (v.ok) return v.value;
  }
  const slots = Array.isArray(s.reservationSlots) ? s.reservationSlots.filter(isValidTimeStr) : [];
  const seats = isInt(s.seatsPerSlot) && s.seatsPerSlot >= 1 ? s.seatsPerSlot : 20;
  return [...new Set(slots)].sort().map(from => ({ from, to: minutesToTime(timeToMinutes(from) + 60), seats }));
}
function reservationWindowLabel(w) { return `${w.from}〜${w.to}`; }
// 予約がその枠のものか。endTime が無い旧予約は開始時刻だけで判定する。
function reservationInWindow(r, w) {
  return r && r.time === w.from && (!r.endTime || r.endTime === w.to);
}

// 席リスト。seats が配列ならそれが正（空配列=席なし）。
// seats 未設定で旧設定の卓数（tables）が残っている場合だけ 1卓,2卓… として移行する。
// 未設定なら空。デフォルトで席が並ぶことはない。
function resolveSeats(settings) {
  const s = settings || {};
  if (Array.isArray(s.seats)) {
    return s.seats.filter(x => x && typeof x.id === "string" && typeof x.name === "string" && x.name.trim())
      .map(x => ({ id: x.id, name: x.name.trim() }));
  }
  const n = isInt(s.tables) && s.tables >= 1 ? Math.min(s.tables, 200) : 0;
  return Array.from({ length: n }, (_, i) => ({ id: `t${i + 1}`, name: `${i + 1}卓` }));
}
function findSeat(settings, seatId) {
  return resolveSeats(settings).find(x => x.id === seatId) || null;
}

// 番号席: QRを番号で幾つでも出せる形。席IDは n<番号>（1〜9999）、席名は「<番号>番」。
// 席リストに登録が無くても注文時に席として扱う（お店が番号でどんどんQRを出せる）。
const NUMBER_SEAT_MAX = 9999;
function parseNumberSeat(seatId) {
  const m = typeof seatId === "string" && seatId.match(/^n(\d{1,4})$/);
  if (!m) return null;
  const num = parseInt(m[1], 10);
  if (num < 1 || num > NUMBER_SEAT_MAX || String(num) !== m[1]) return null;
  return { id: `n${num}`, name: `${num}番`, number: num };
}
// 登録席を優先し、無ければ番号席として解決する。
function resolveSeat(settings, seatId) {
  return findSeat(settings, seatId) || parseNumberSeat(seatId);
}
// 席リストの検証。文字列配列（名前だけ）も受け付け、id は位置から振る。
function validateSeats(input) {
  if (!Array.isArray(input) || input.length > 200) {
    return { ok: false, errors: ["席リスト（seats）は0〜200件の配列で送ってください。"] };
  }
  const seats = []; const ids = new Set(); const names = new Set(); const errors = [];
  input.forEach((raw, i) => {
    const name = typeof raw === "string" ? raw.trim() : (raw && typeof raw.name === "string" ? raw.name.trim() : "");
    let id = raw && typeof raw === "object" && typeof raw.id === "string" ? raw.id.trim() : "";
    if (!name || name.length > 30) { errors.push(`席名は1〜30字で送ってください（${i + 1}件目）。`); return; }
    if (names.has(name)) { errors.push(`席名「${name}」が重複しています。`); return; }
    if (!id) id = `s${i + 1}`;
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) { errors.push(`席ID（id）は英数字・-・_ で40字までです（${name}）。`); return; }
    if (ids.has(id)) { errors.push(`席ID「${id}」が重複しています。`); return; }
    ids.add(id); names.add(name); seats.push({ id, name });
  });
  return { ok: !errors.length, value: seats, errors };
}

// 担当スタッフ（指名ありタイプ）。名前だけで登録でき、id は予約の指名先として固定する。
// 名前を変えても id が同じなら指名の履歴は繋がる。消したスタッフへの既存予約は名前の控えで残る。
function validateStaffMembers(input) {
  if (!Array.isArray(input) || input.length > 50) {
    return { ok: false, errors: ["担当スタッフ（staffMembers）は0〜50件の配列で送ってください。"] };
  }
  const members = []; const ids = new Set(); const names = new Set(); const errors = [];
  input.forEach((raw, i) => {
    const name = typeof raw === "string" ? raw.trim() : (raw && typeof raw.name === "string" ? raw.name.trim() : "");
    let id = raw && typeof raw === "object" && typeof raw.id === "string" ? raw.id.trim() : "";
    if (!name || name.length > 30) { errors.push(`スタッフ名は1〜30字で送ってください（${i + 1}件目）。`); return; }
    if (names.has(name)) { errors.push(`スタッフ名「${name}」が重複しています。`); return; }
    if (!id) id = `staff${i + 1}`;
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) { errors.push(`スタッフID（id）は英数字・-・_ で40字までです（${name}）。`); return; }
    if (ids.has(id)) { errors.push(`スタッフID「${id}」が重複しています。`); return; }
    ids.add(id); names.add(name); members.push({ id, name });
  });
  return { ok: !errors.length, value: members, errors };
}
function resolveStaffMembers(settings) {
  const v = validateStaffMembers((settings && settings.staffMembers) || []);
  return v.ok ? v.value : [];
}
function findStaffMember(settings, staffId) {
  if (typeof staffId !== "string" || !staffId) return null;
  return resolveStaffMembers(settings).find(m => m.id === staffId) || null;
}
// 指名ごとの空き。その日の予約（status付き）から、枠ごとに「埋まっている担当」と
// 「空いている担当」を出す。担当1人は同じ枠で1組まで（指名なしで割り当てられた分も埋まる）。
function staffAvailability(settings, reservations) {
  const members = resolveStaffMembers(settings);
  return resolveReservationWindows(settings).map(w => {
    const inWindow = (reservations || []).filter(r =>
      (r.status === "booked" || r.status === "arrived") && reservationInWindow(r, w));
    const bookedStaffIds = [...new Set(inWindow.map(r => r.staffId).filter(Boolean))];
    return {
      from: w.from, to: w.to, label: reservationWindowLabel(w),
      bookedStaffIds,
      freeStaff: members.filter(m => !bookedStaffIds.includes(m.id)),
      remaining: seatsRemaining(inWindow, w.seats),
    };
  });
}

// 営業日カレンダー: 定休曜日（0=日..6=土）と臨時休業日（YYYY-MM-DD）。
// その日は予約フォームで受け付けず、サーバー側でも拒否する。
const WEEKDAY_LABELS = ["日", "月", "火", "水", "木", "金", "土"];
function validateClosedWeekdays(input) {
  if (!Array.isArray(input) || input.length > 7 || !input.every(v => isInt(v) && v >= 0 && v <= 6)) {
    return { ok: false, errors: ["定休曜日（closedWeekdays）は0（日）〜6（土）の整数の配列で送ってください。"] };
  }
  return { ok: true, value: [...new Set(input)].sort((a, b) => a - b), errors: [] };
}
function resolveClosedWeekdays(settings) {
  const v = validateClosedWeekdays((settings && settings.closedWeekdays) || []);
  return v.ok ? v.value : [];
}
const CLOSED_DATES_MAX = 366;
function validateClosedDates(input) {
  if (!Array.isArray(input) || input.length > CLOSED_DATES_MAX || !input.every(isValidDateStr)) {
    return { ok: false, errors: [`臨時休業日（closedDates）は YYYY-MM-DD 形式の配列（${CLOSED_DATES_MAX}件まで）で送ってください。`] };
  }
  return { ok: true, value: [...new Set(input)].sort(), errors: [] };
}
function resolveClosedDates(settings) {
  const v = validateClosedDates((settings && settings.closedDates) || []);
  return v.ok ? v.value : [];
}
// その日がお休みか。reason: "weekday"（定休曜日）/ "date"（臨時休業日）。
function closedDayInfo(settings, dateStr) {
  if (!isValidDateStr(dateStr)) return { closed: false, reason: null };
  if (resolveClosedDates(settings).includes(dateStr)) return { closed: true, reason: "date" };
  const weekday = new Date(`${dateStr}T00:00:00Z`).getUTCDay();
  if (resolveClosedWeekdays(settings).includes(weekday)) return { closed: true, reason: "weekday", weekday };
  return { closed: false, reason: null, weekday };
}
function isClosedDay(settings, dateStr) { return closedDayInfo(settings, dateStr).closed; }

// コース管理: 予約時に選ぶコース料理。名前・価格（税込・円）・説明・公開/非公開。
// コース選択をONにした店だけ予約フォームに出る（公開中のコースだけ）。
const COURSES_MAX = 50;
function validateCourses(input) {
  if (!Array.isArray(input) || input.length > COURSES_MAX) {
    return { ok: false, errors: [`コース（courses）は0〜${COURSES_MAX}件の配列で送ってください。`] };
  }
  const courses = []; const ids = new Set(); const names = new Set(); const errors = [];
  input.forEach((raw, i) => {
    const r = raw && typeof raw === "object" ? raw : {};
    const name = typeof r.name === "string" ? r.name.trim() : "";
    let id = typeof r.id === "string" ? r.id.trim() : "";
    if (!name || name.length > 50) { errors.push(`コース名は1〜50字で送ってください（${i + 1}件目）。`); return; }
    if (names.has(name)) { errors.push(`コース名「${name}」が重複しています。`); return; }
    if (!isInt(r.price) || r.price < 0 || r.price > 1000000) { errors.push(`コース「${name}」の価格（price）は0〜1,000,000の整数（円・税込）で送ってください。`); return; }
    const description = r.description === undefined || r.description === null ? "" : r.description;
    if (typeof description !== "string" || description.length > 300) { errors.push(`コース「${name}」の説明（description）は300字までで送ってください。`); return; }
    if (r.published !== undefined && typeof r.published !== "boolean") { errors.push(`コース「${name}」の published は true / false で送ってください。`); return; }
    if (!id) id = `course${i + 1}`;
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) { errors.push(`コースID（id）は英数字・-・_ で40字までです（${name}）。`); return; }
    if (ids.has(id)) { errors.push(`コースID「${id}」が重複しています。`); return; }
    ids.add(id); names.add(name);
    courses.push({ id, name, price: r.price, description: description.trim(), published: r.published !== false });
  });
  return { ok: !errors.length, value: courses, errors };
}
function resolveCourses(settings) {
  const v = validateCourses((settings && settings.courses) || []);
  return v.ok ? v.value : [];
}
// お客さん画面に出す分。コース選択がONで、公開中のコースだけ。
function publicCourses(settings) {
  if (!settings || settings.courseSelectionEnabled !== true) return [];
  return resolveCourses(settings).filter(c => c.published);
}
function findCourse(settings, courseId) {
  if (typeof courseId !== "string" || !courseId) return null;
  return resolveCourses(settings).find(c => c.id === courseId) || null;
}

// お楽しみ（当たり・ガチャ・クーポン）の有効期間。「今日だけ」「今週末まで」の日替わり用。
// validFrom / validUntil は YYYY-MM-DD（どちらか片方だけでも可、両方なしは常時）。
// 期間外はメニューにバッジが出ず、注文しても付かない（設定自体は残る）。
function validatePeriod(input, label) {
  const errors = [];
  const read = (field) => {
    const v = input ? input[field] : undefined;
    if (v === undefined || v === null || v === "") return null;
    if (!isValidDateStr(v)) { errors.push(`${label}の期間（${field}）は YYYY-MM-DD 形式で送ってください。`); return null; }
    return v;
  };
  const validFrom = read("validFrom");
  const validUntil = read("validUntil");
  if (validFrom && validUntil && validFrom > validUntil) {
    errors.push(`${label}の期間は開始日（validFrom）が終了日（validUntil）以前になるようにしてください。`);
  }
  return { value: { validFrom, validUntil }, errors };
}
function isPeriodActive(setting, today = todayJst()) {
  if (!setting) return false;
  if (setting.validFrom && today < setting.validFrom) return false;
  if (setting.validUntil && today > setting.validUntil) return false;
  return true;
}

// お楽しみ機能（当たり・ガチャ・クーポン）のオン/オフを解決する。
// 未設定・不正値はオフ。コンソールのボタン、またはAI窓口（settings の
// atariEnabled / gachaEnabled / couponEnabled）で切り替える。
function resolveFunFeatures(settings) {
  const s = settings || {};
  return {
    atari: s.atariEnabled === true,
    gacha: s.gachaEnabled === true,
    coupon: s.couponEnabled === true,
  };
}
// 店員呼び出しの種類。客席画面に出すボタンを店が選べる（ON/OFFと文言）。
// 既定は「店員を呼ぶ／お水ください／お会計お願いします／その他」。
const DEFAULT_STAFF_CALL_KINDS = [
  { id: "staff", label: "店員を呼ぶ", enabled: true },
  { id: "water", label: "お水ください", enabled: true },
  { id: "check", label: "お会計お願いします", enabled: true },
  { id: "other", label: "その他", enabled: true },
];
const STAFF_CALL_KINDS_MAX = 8;
function validateStaffCallKinds(input) {
  if (!Array.isArray(input) || input.length > STAFF_CALL_KINDS_MAX) {
    return { ok: false, errors: [`店員呼び出しの種類（staffCallKinds）は0〜${STAFF_CALL_KINDS_MAX}件の配列で送ってください。`] };
  }
  const kinds = []; const ids = new Set(); const labels = new Set(); const errors = [];
  input.forEach((raw, i) => {
    const label = raw && typeof raw.label === "string" ? raw.label.trim() : "";
    let id = raw && typeof raw.id === "string" ? raw.id.trim() : "";
    if (!label || label.length > 20) { errors.push(`呼び出しの文言は1〜20字で送ってください（${i + 1}件目）。`); return; }
    if (labels.has(label)) { errors.push(`呼び出しの文言「${label}」が重複しています。`); return; }
    if (!id) id = `call${i + 1}`;
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) { errors.push(`呼び出しの種類ID（id）は英数字・-・_ で40字までです（${label}）。`); return; }
    if (ids.has(id)) { errors.push(`呼び出しの種類ID「${id}」が重複しています。`); return; }
    if (raw.enabled !== undefined && typeof raw.enabled !== "boolean") {
      errors.push(`呼び出し「${label}」の enabled は true / false で送ってください。`); return;
    }
    ids.add(id); labels.add(label);
    kinds.push({ id, label, enabled: raw.enabled !== false });
  });
  return { ok: !errors.length, value: kinds, errors };
}
// 設定から呼び出しの形を解決する。未設定は既定4種・ボタンあり。
// 保存値が不正なら既定に寄せる（客席画面からボタンが消えないように）。
function resolveStaffCall(settings) {
  const s = settings || {};
  let kinds = DEFAULT_STAFF_CALL_KINDS.map(k => ({ ...k }));
  if (Array.isArray(s.staffCallKinds)) {
    const v = validateStaffCallKinds(s.staffCallKinds);
    if (v.ok) kinds = v.value;
  }
  return { enabled: s.staffCallEnabled !== false, kinds };
}
// お客さん画面に出す分（ONの種類だけ。文言は設定が正で、客側の申告は使わない）。
function publicStaffCall(settings) {
  const r = resolveStaffCall(settings);
  return { enabled: r.enabled, kinds: r.kinds.filter(k => k.enabled).map(k => ({ id: k.id, label: k.label })) };
}

// 商品一覧の表（ベース）。コンソールの商品一覧・一覧プレビュー・A4印刷はこの表で出す。
// AIは settings の itemTable で列の並び・出し入れ・見出し・タイトル・空行数を変えられるが、
// ベースの表は常にここに置いてあり、itemTable: null でいつでもベースに戻せる。
const ITEM_TABLE_COLUMNS = [
  { key: "category", label: "カテゴリー" },
  { key: "image", label: "画像" },
  { key: "name", label: "商品名" },
  { key: "price", label: "価格" },
  { key: "unit", label: "単位" },
  { key: "prepMinutes", label: "制作時間" },
  { key: "available", label: "状態" },
];
const BASE_ITEM_TABLE = {
  title: "商品一覧",
  columns: ITEM_TABLE_COLUMNS.map(c => ({ ...c })),
  minRows: 25, // 空でもA4いっぱいの表になる行数（商品が少ない分は空行で埋める）
};
function validateItemTable(input) {
  if (input === null) return { ok: true, value: null, errors: [] }; // ベースに戻す
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, errors: ["商品一覧の表（itemTable）は { title?, columns?, minRows? } の形か、ベースに戻す null で送ってください。"] };
  }
  const errors = [];
  const out = { title: BASE_ITEM_TABLE.title, columns: BASE_ITEM_TABLE.columns.map(c => ({ ...c })), minRows: BASE_ITEM_TABLE.minRows };
  if (input.title !== undefined) {
    if (typeof input.title !== "string" || input.title.length > 60) errors.push("表のタイトル（itemTable.title）は60字までの文字列で送ってください。");
    else out.title = input.title.trim() || BASE_ITEM_TABLE.title;
  }
  if (input.minRows !== undefined) {
    if (!isInt(input.minRows) || input.minRows < 0 || input.minRows > 60) errors.push("表の最低行数（itemTable.minRows）は0〜60の整数で送ってください（空行で埋める行数）。");
    else out.minRows = input.minRows;
  }
  if (input.columns !== undefined) {
    if (!Array.isArray(input.columns) || !input.columns.length || input.columns.length > ITEM_TABLE_COLUMNS.length) {
      errors.push(`表の列（itemTable.columns）は1〜${ITEM_TABLE_COLUMNS.length}件の配列で送ってください。`);
    } else {
      const seen = new Set(); const cols = [];
      for (const raw of input.columns) {
        const key = typeof raw === "string" ? raw : (raw && raw.key);
        const base = ITEM_TABLE_COLUMNS.find(c => c.key === key);
        if (!base) { errors.push(`表の列は ${ITEM_TABLE_COLUMNS.map(c => c.key).join(" / ")} のどれかで送ってください（${String(key)} はありません）。`); continue; }
        if (seen.has(key)) { errors.push(`表の列「${key}」が重複しています。`); continue; }
        seen.add(key);
        let label = base.label;
        if (raw && typeof raw === "object" && raw.label !== undefined) {
          if (typeof raw.label !== "string" || !raw.label.trim() || raw.label.trim().length > 20) {
            errors.push(`列「${key}」の見出し（label）は1〜20字で送ってください。`); continue;
          }
          label = raw.label.trim();
        }
        cols.push({ key, label });
      }
      if (!cols.some(c => c.key === "name")) errors.push("表の列には商品名（name）を入れてください。");
      else out.columns = cols;
    }
  }
  return { ok: !errors.length, value: out, errors };
}
// 設定から表の形を解決する。未設定・不正値はベースの表（表が消えないように）。
function resolveItemTable(settings) {
  const raw = settings && settings.itemTable;
  if (raw === null || raw === undefined) return { ...BASE_ITEM_TABLE, columns: BASE_ITEM_TABLE.columns.map(c => ({ ...c })), isBase: true };
  const v = validateItemTable(raw);
  if (!v.ok || !v.value) return { ...BASE_ITEM_TABLE, columns: BASE_ITEM_TABLE.columns.map(c => ({ ...c })), isBase: true };
  return { ...v.value, isBase: false };
}


// メニューページのBase一覧（見本）。画面編集で「Base一覧より選択してください」から選ぶ形。
// 選んだ見本でページが1枚でき、見出し・本文・写真・出すカテゴリーをページ毎に編集・登録する。
const MENU_PAGE_BASES = [
  { id: "cover", name: "表紙", note: "大きな写真と店名の表紙。タップすると次のページへ" },
  { id: "photo", name: "写真で訴えるページ", note: "大きな写真・見出し・説明と、そのカテゴリーの商品" },
  { id: "list", name: "一覧ページ", note: "カテゴリーの商品を一覧で見せるページ" },
  { id: "text", name: "お知らせページ", note: "見出しと本文だけのページ（おすすめ・お知らせ等）" },
];
const MENU_PAGES_MAX = 30;
function validateMenuPages(input) {
  if (!Array.isArray(input) || input.length > MENU_PAGES_MAX) {
    return { ok: false, errors: [`メニューページ（menuPages）は0〜${MENU_PAGES_MAX}件の配列で送ってください。`] };
  }
  const pages = []; const ids = new Set(); const errors = [];
  input.forEach((raw, i) => {
    const r = raw && typeof raw === "object" ? raw : {};
    let id = typeof r.id === "string" ? r.id.trim() : "";
    if (!id) id = `page${i + 1}`;
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) { errors.push(`メニューページのID（id）は英数字・-・_ で40字までです（${i + 1}件目）。`); return; }
    if (ids.has(id)) { errors.push(`メニューページのID「${id}」が重複しています。`); return; }
    const baseId = typeof r.baseId === "string" && r.baseId ? r.baseId : (i === 0 ? "cover" : "photo");
    if (!MENU_PAGE_BASES.some(b => b.id === baseId)) {
      errors.push(`メニューページの見本（baseId）は ${MENU_PAGE_BASES.map(b => b.id).join(" / ")} のどれかで送ってください（${i + 1}件目）。`); return;
    }
    const text = (v, max, label) => {
      if (v === undefined || v === null) return "";
      if (typeof v !== "string" || v.length > max) { errors.push(`メニューページの${label}は${max}字までの文字列で送ってください（${i + 1}件目）。`); return null; }
      return v.trim();
    };
    const title = text(r.title, 40, "タイトル");
    const heading = text(r.heading, 60, "見出し");
    const body = text(r.body, 500, "本文");
    const category = text(r.category, 50, "カテゴリー");
    let imageUrl = "";
    if (r.imageUrl !== undefined && r.imageUrl !== null && r.imageUrl !== "") {
      if (typeof r.imageUrl !== "string" || r.imageUrl.length > 2000 || !/^(https:\/\/|\/)/.test(r.imageUrl)) {
        errors.push(`メニューページの画像（imageUrl）は https:// で始まるURLか / で始まるパスで送ってください（${i + 1}件目）。`); return;
      }
      imageUrl = r.imageUrl.trim();
    }
    let videoUrl = "";
    if (r.videoUrl !== undefined && r.videoUrl !== null && r.videoUrl !== "") {
      if (typeof r.videoUrl !== "string" || r.videoUrl.length > 2000 || !/^(https:\/\/|\/)/.test(r.videoUrl)) {
        errors.push(`メニューページの動画（videoUrl）は https:// で始まるURLか / で始まるパスで送ってください（${i + 1}件目）。`); return;
      }
      videoUrl = r.videoUrl.trim();
    }
    if ([title, heading, body, category].some(v => v === null)) return;
    ids.add(id);
    pages.push({ id, baseId, title: title || (i === 0 ? "表紙" : `${i}ページ目`), heading, body, imageUrl, videoUrl, category });
  });
  return { ok: !errors.length, value: pages, errors };
}
// 設定からメニューページを解決する。未設定・不正値は空（注文ページだけの従来形に戻る）。
function resolveMenuPages(settings) {
  const s = settings || {};
  if (!Array.isArray(s.menuPages)) return [];
  const v = validateMenuPages(s.menuPages);
  return v.ok ? v.value : [];
}
// お客さん画面に出す分。オプション未契約・オフの間は出さない（準備中は売らない）。
function publicMenuPages(settings, entitled) {
  if (!entitled || (settings && settings.menuPagesEnabled === false)) return [];
  return resolveMenuPages(settings);
}

// モバイルオーダーのスタイル。standard=今の形、rich=リッチスタイル（ファミレスの
// メニュー表の形）。リッチはベースで、そこから色・配置・customCss で自由変形する。
const ORDER_STYLES = [
  { id: "standard", name: "スタンダードスタイル", note: "今の形。メニューを一覧で並べる" },
  { id: "rich", name: "リッチスタイル", note: "店のタブレット想定。上にタブ、メインは季節・期間の画像が左右に動き、メニューは2列×3段を矢印でめくる" },
];
const RICH_SEASONS_MAX = 12;
// 季節・期間の月日（"03-01" 形式）。年をまたぐ期間（12-01〜02-28）も可。
function isValidMonthDay(v) {
  if (typeof v !== "string" || !/^\d{2}-\d{2}$/.test(v)) return false;
  const [m, d] = v.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(2024, m - 1, d));
  return dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
function validateRichMenu(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, errors: ["リッチスタイルの設定（richMenu）は { activeSeasonId?, seasons } の形で送ってください。"] };
  }
  const errors = [];
  const rawSeasons = input.seasons === undefined ? [] : input.seasons;
  if (!Array.isArray(rawSeasons) || rawSeasons.length > RICH_SEASONS_MAX) {
    return { ok: false, errors: [`季節・期間（richMenu.seasons）は0〜${RICH_SEASONS_MAX}件の配列で送ってください。`] };
  }
  const seasons = []; const ids = new Set();
  rawSeasons.forEach((raw, i) => {
    const r = raw && typeof raw === "object" ? raw : {};
    let id = typeof r.id === "string" ? r.id.trim() : "";
    if (!id) id = `season${i + 1}`;
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) { errors.push(`季節・期間のID（id）は英数字・-・_ で40字までです（${i + 1}件目）。`); return; }
    if (ids.has(id)) { errors.push(`季節・期間のID「${id}」が重複しています。`); return; }
    const text = (v, max, label) => {
      if (v === undefined || v === null) return "";
      if (typeof v !== "string" || v.length > max) { errors.push(`季節・期間の${label}は${max}字までの文字列で送ってください（${i + 1}件目）。`); return null; }
      return v.trim();
    };
    const name = text(r.name, 40, "名前");
    const heading = text(r.heading, 60, "見出し");
    const body = text(r.body, 300, "説明");
    const category = text(r.category, 50, "カテゴリー");
    let imageUrl = "";
    if (r.imageUrl !== undefined && r.imageUrl !== null && r.imageUrl !== "") {
      if (typeof r.imageUrl !== "string" || r.imageUrl.length > 2000 || !/^(https:\/\/|\/)/.test(r.imageUrl)) {
        errors.push(`季節・期間の画像（imageUrl）は https:// で始まるURLか / で始まるパスで送ってください（${i + 1}件目）。`); return;
      }
      imageUrl = r.imageUrl.trim();
    }
    const from = r.from === undefined || r.from === null ? "" : r.from;
    const to = r.to === undefined || r.to === null ? "" : r.to;
    if ((from && !isValidMonthDay(from)) || (to && !isValidMonthDay(to))) {
      errors.push(`季節・期間の開始・終了（from / to）は "03-01" 形式の月日で送ってください（${i + 1}件目。空で常時）。`); return;
    }
    if ([name, heading, body, category].some(v => v === null)) return;
    ids.add(id);
    seasons.push({ id, name: name || `季節${i + 1}`, heading, body, imageUrl, category,
      from: from || "", to: to || "", enabled: r.enabled !== false });
  });
  let activeSeasonId = "";
  if (input.activeSeasonId !== undefined && input.activeSeasonId !== null && input.activeSeasonId !== "") {
    if (typeof input.activeSeasonId !== "string" || !ids.has(input.activeSeasonId)) {
      errors.push("今出す季節・期間（richMenu.activeSeasonId）は seasons の id のどれか（空で期間どおり）で送ってください。");
    } else activeSeasonId = input.activeSeasonId;
  }
  return { ok: !errors.length, value: { activeSeasonId, seasons }, errors };
}
function resolveRichMenu(settings) {
  const raw = settings && settings.richMenu;
  if (!raw || typeof raw !== "object") return { activeSeasonId: "", seasons: [] };
  const v = validateRichMenu(raw);
  return v.ok ? v.value : { activeSeasonId: "", seasons: [] };
}
function resolveOrderStyle(settings) {
  return settings && settings.orderStyle === "rich" ? "rich" : "standard";
}
// その月日（"MM-DD"）が季節・期間の中か。from/to が空なら常時。年またぎ可。
function richSeasonActive(season, monthDay) {
  if (!season || season.enabled === false) return false;
  const from = season.from || "", to = season.to || "";
  if (!from && !to) return true;
  if (from && to) return from <= to ? (monthDay >= from && monthDay <= to) : (monthDay >= from || monthDay <= to);
  if (from) return monthDay >= from;
  return monthDay <= to;
}
// 今メインに出す季節・期間。手動で「今出す」が選ばれていればそれだけ、
// 無ければ期間中のもの全部（左右に動くスライドになる）。
function currentRichSeasons(settings, today) {
  const rich = resolveRichMenu(settings);
  const enabled = rich.seasons.filter(s => s.enabled !== false);
  if (rich.activeSeasonId) {
    const picked = enabled.find(s => s.id === rich.activeSeasonId);
    if (picked) return [picked];
  }
  const md = String(today || todayJst()).slice(5, 10);
  return enabled.filter(s => richSeasonActive(s, md));
}
// お客さん画面に出す分。スタンダードの間は季節を出さない。
function publicRichMenu(settings, today) {
  const style = resolveOrderStyle(settings);
  return { style, seasons: style === "rich" ? currentRichSeasons(settings, today) : [] };
}


// 画像・動画の使用量はサイト側とメニューページ側で合算して見る。
// 上限は現行のまま（画像1サイト50枚・動画1サイト10件。新しい上限値はここで決めない）。
// 件数の数え方は既存どおりサイト全体（サイト用＋店舗用の合算）で、
// メニューページで使っている分は内訳として出す（外部URLは保存容量に入らないので数えない）。
function summarizeMediaUsage(images, videos, menuPages, limits) {
  const maxImages = limits && limits.maxImages ? limits.maxImages : 50;
  const maxVideos = limits && limits.maxVideos ? limits.maxVideos : 10;
  // MB上限は未決定（検討中）。決まったら limits.maxImageBytes / maxVideoBytes を渡すだけで
  // 表示・判定に使える土台にしておく。ここで数値を決めない。
  const maxImageBytes = limits && Number(limits.maxImageBytes) > 0 ? Number(limits.maxImageBytes) : null;
  const maxVideoBytes = limits && Number(limits.maxVideoBytes) > 0 ? Number(limits.maxVideoBytes) : null;
  const pages = Array.isArray(menuPages) ? menuPages : [];
  const menuImageUrls = new Set(pages.map(p => p && p.imageUrl).filter(Boolean));
  const menuVideoUrls = new Set(pages.map(p => p && p.videoUrl).filter(Boolean));
  const sum = list => (list || []).reduce((a, x) => a + (Number(x && x.size) > 0 ? Number(x.size) : 0), 0);
  const byScope = (list, scopeOf) => ({
    site: (list || []).filter(x => scopeOf(x) === "site").length,
    shop: (list || []).filter(x => scopeOf(x) === "shop").length,
  });
  const byScopeBytes = (list, scopeOf) => ({
    site: sum((list || []).filter(x => scopeOf(x) === "site")),
    shop: sum((list || []).filter(x => scopeOf(x) === "shop")),
  });
  const imageScope = x => (x && (x.scope === "shop" || x.purpose === "shop" || x.purpose === "shop-item")) ? "shop" : "site";
  const videoScope = x => (x && x.scope === "shop") ? "shop" : "site";
  const imgs = Array.isArray(images) ? images : [];
  const vids = Array.isArray(videos) ? videos : [];
  return {
    images: {
      total: imgs.length, max: maxImages, bytes: sum(imgs), maxBytes: maxImageBytes,
      byScope: byScope(imgs, imageScope), byScopeBytes: byScopeBytes(imgs, imageScope),
      menuUsed: imgs.filter(x => menuImageUrls.has(x.url)).length,
      menuBytes: sum(imgs.filter(x => menuImageUrls.has(x.url))),
    },
    videos: {
      total: vids.length, max: maxVideos, bytes: sum(vids), maxBytes: maxVideoBytes,
      byScope: byScope(vids, videoScope), byScopeBytes: byScopeBytes(vids, videoScope),
      menuUsed: vids.filter(x => menuVideoUrls.has(x.url)).length,
      menuBytes: sum(vids.filter(x => menuVideoUrls.has(x.url))),
    },
  };
}

// 呼び出し1件の検証: 席（登録席・番号席）と、ONになっている種類だけ受け付ける。
function validateStaffCallRequest(body, settings) {
  const b = body || {};
  const errors = [];
  const seat = typeof b.seatId === "string" && b.seatId ? resolveSeat(settings, b.seatId) : null;
  if (!seat) errors.push("その席は登録されていません。席のQRコードから開き直してください。");
  const r = resolveStaffCall(settings);
  if (!r.enabled) errors.push("店員呼び出しは現在受け付けていません。");
  const kind = r.kinds.find(k => k.id === b.kindId && k.enabled) || null;
  if (r.enabled && !kind) errors.push("その呼び出しは受け付けていません。画面を開き直してください。");
  return { ok: !errors.length, errors,
    value: seat && kind ? { seatId: seat.id, seatName: seat.name, kindId: kind.id, label: kind.label } : null };
}

// お客さん向けメニューに出す商品の形。オフの機能の設定は出さない（バッジも出ない）。
function publicMenuItem(item, features) {
  const f = features || resolveFunFeatures(null);
  const out = { ...item };
  if (out.lottery && ((out.lottery.style === "gacha" && !f.gacha) || (out.lottery.style !== "gacha" && !f.atari))) out.lottery = null;
  if (out.coupon && !f.coupon) out.coupon = null;
  return out;
}

// お楽しみが出るタイミング。order=その商品を頼んだ時（従来）、
// visit=席QRを読み込んでモバイルオーダーを開いた来店時（注文しなくても出る）、both=両方。
// 使い方は様々に: 「QR読み込んだらガチャ回せるように」「来店クーポン」等をAIに頼んで選ぶ。
const FUN_TRIGGERS = ["order", "visit", "both"];
function validateTrigger(input, label) {
  const v = input ? input.trigger : undefined;
  if (v === undefined || v === null || v === "") return { value: "order", errors: [] };
  if (!FUN_TRIGGERS.includes(v)) {
    return { value: "order", errors: [`${label}の出るタイミング（trigger）は order（頼んだ時）/ visit（来店時・QR読み込み時）/ both（両方）で送ってください。`] };
  }
  return { value: v, errors: [] };
}
function resolveTrigger(setting) {
  return setting && FUN_TRIGGERS.includes(setting.trigger) ? setting.trigger : "order";
}
function triggerMatches(setting, timing) {
  const t = resolveTrigger(setting);
  return t === "both" || t === timing;
}

// クーポン: 商品に付けると、モバイルオーダーでその商品を頼んだお客さんにクーポンが付く。
// 内容はテキスト（例: 次回ドリンク無料、10%オフ）。お客さん画面（注文履歴）に大きく出て、
// 店に見せられる形。判定・割引の自動適用はしない（内容はお店が画面を見て対応する）。
const COUPON_MAX_PER_ORDER = 10;
function validateCoupon(input) {
  if (input === null) return { ok: true, value: null, errors: [] };
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, errors: ["クーポン設定（coupon）は { text, trigger?, validFrom?, validUntil? } の形か、解除なら null で送ってください。"] };
  }
  const errors = [];
  let text = "";
  if (typeof input.text !== "string" || !input.text.trim()) errors.push("クーポンの内容（coupon.text）を送ってください（例: 次回ドリンク無料）。");
  else if (input.text.trim().length > 100) errors.push("クーポンの内容（coupon.text）は100字までです。");
  else text = input.text.trim();
  const period = validatePeriod(input, "クーポン");
  errors.push(...period.errors);
  const trigger = validateTrigger(input, "クーポン");
  errors.push(...trigger.errors);
  return { ok: !errors.length, value: errors.length ? null : { text, trigger: trigger.value, ...period.value }, errors };
}
function resolveCoupon(input) {
  if (!input || typeof input !== "object") return null;
  const v = validateCoupon(input);
  return v.ok ? v.value : null;
}
// 注文明細からクーポンを発行する。同じ商品は1注文で1枚（数量分は出さない）。期間外は付かない。
// timing は order（頼んだ時）/ visit（来店時）。trigger が合うものだけ付く。
function issueCoupons(lines, itemsById, today = todayJst(), features, timing = "order") {
  if (features && !features.coupon) return []; // クーポン機能オフの間は付かない
  const coupons = [];
  const seen = new Set();
  for (const line of lines || []) {
    if (coupons.length >= COUPON_MAX_PER_ORDER) break;
    if (seen.has(line.itemId)) continue;
    seen.add(line.itemId);
    const item = itemsById.get(line.itemId);
    const coupon = item && resolveCoupon(item.coupon);
    if (!coupon || !isPeriodActive(coupon, today) || !triggerMatches(coupon, timing)) continue;
    coupons.push({
      id: `c${coupons.length + 1}`,
      itemId: item.id,
      itemName: item.name,
      text: coupon.text,
      trigger: coupon.trigger,
      issuedDate: today,
      validFrom: coupon.validFrom,
      validUntil: coupon.validUntil,
    });
  }
  return coupons;
}

// 当たり・ガチャ: 商品ごとに設定する。style は instant（注文確定時にその場で判定・表示）か
// gacha（注文後にお客さん画面で回して結果が出る）。商品ごとに選べるので、両方併用もできる。
// chance は当選確率（%）。サービス品は商品（prizeItemId）か内容テキスト（prizeText）。
const LOTTERY_STYLES = ["instant", "gacha"];
const LOTTERY_MAX_DRAWS = 50; // 1注文で引ける回数の上限（数量分引く）
function validateLottery(input) {
  if (input === null) return { ok: true, value: null, errors: [] };
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, errors: ["当たり設定（lottery）は { style, chance, trigger?, prizeItemId?, prizeText? } の形か、解除なら null で送ってください。"] };
  }
  const errors = [];
  const style = input.style === undefined ? "instant" : input.style;
  if (!LOTTERY_STYLES.includes(style)) errors.push("当たりの形式（lottery.style）は instant（その場で当たり）か gacha（注文後に回す）で送ってください。");
  const chance = input.chance;
  if (typeof chance !== "number" || !Number.isFinite(chance) || chance <= 0 || chance > 100) {
    errors.push("当選確率（lottery.chance）は0より大きく100以下の数値（%）で送ってください。");
  }
  let prizeItemId = null;
  if (input.prizeItemId !== undefined && input.prizeItemId !== null && input.prizeItemId !== "") {
    if (typeof input.prizeItemId !== "string" || input.prizeItemId.length > 100) errors.push("サービス品の商品ID（lottery.prizeItemId）は100字までの文字列で送ってください。");
    else prizeItemId = input.prizeItemId;
  }
  let prizeText = "";
  if (input.prizeText !== undefined && input.prizeText !== null) {
    if (typeof input.prizeText !== "string" || input.prizeText.trim().length > 100) errors.push("サービス内容（lottery.prizeText）は100字までの文字列で送ってください。");
    else prizeText = input.prizeText.trim();
  }
  if (!prizeItemId && !prizeText) errors.push("当たりのサービス品（lottery.prizeItemId か lottery.prizeText）を送ってください。");
  const period = validatePeriod(input, "当たり・ガチャ");
  errors.push(...period.errors);
  const trigger = validateTrigger(input, "当たり・ガチャ");
  errors.push(...trigger.errors);
  return { ok: !errors.length, value: errors.length ? null : { style, chance, trigger: trigger.value, prizeItemId, prizeText, ...period.value }, errors };
}
// 保存済み設定の読み取り用。不正・未設定は null（当たりなし）に寄せる。
function resolveLottery(input) {
  if (!input || typeof input !== "object") return null;
  const v = validateLottery(input);
  if (!v.ok || !v.value) return null;
  return { ...v.value, prizeName: typeof input.prizeName === "string" ? input.prizeName : "" };
}
// 注文明細から抽選を作る。数量分引く（2個頼めば2回）。判定はサーバー側でここだけ。
// rng はテスト用に差し替え可能（0以上1未満）。
// timing は order（頼んだ時）/ visit（来店時）。trigger が合うものだけ引く。
function drawLotteries(lines, itemsById, rng = Math.random, today = todayJst(), features, timing = "order") {
  const draws = [];
  for (const line of lines || []) {
    const item = itemsById.get(line.itemId);
    const lottery = item && resolveLottery(item.lottery);
    if (!lottery || !isPeriodActive(lottery, today) || !triggerMatches(lottery, timing)) continue; // 期間外・タイミング違いは引かない
    if (features && ((lottery.style === "gacha" && !features.gacha) || (lottery.style !== "gacha" && !features.atari))) continue; // 機能オフの間は引かない
    for (let i = 0; i < (line.qty || 1) && draws.length < LOTTERY_MAX_DRAWS; i++) {
      draws.push({
        id: `d${draws.length + 1}`,
        itemId: item.id,
        itemName: item.name,
        style: lottery.style,
        trigger: lottery.trigger,
        chance: lottery.chance,
        prizeItemId: lottery.prizeItemId,
        prizeText: lottery.prizeText,
        prizeName: lottery.prizeName || "",
        result: rng() * 100 < lottery.chance ? "win" : "lose",
        revealed: lottery.style === "instant", // ガチャは回すまで結果を伏せる
      });
    }
  }
  return draws;
}
// 当たった分のサービス明細（0円）。商品が消えていれば内容テキスト、それも無ければ「サービス品」。
function lotteryPrizeLine(draw, itemsById) {
  const prize = draw.prizeItemId ? itemsById.get(draw.prizeItemId) : null;
  const name = prize ? prize.name : (draw.prizeText || draw.prizeName || "サービス品");
  return {
    itemId: prize ? prize.id : null,
    name: `${name}（当たりサービス）`,
    price: 0, qty: 1, subtotal: 0,
    lotteryPrize: true, lotteryForItemId: draw.itemId,
  };
}
// 画面・APIへ出す形。回していないガチャの結果とサービス品は伏せる（回す楽しみと不正防止）。
function publicLotteryDraw(draw) {
  if (!draw) return draw;
  const base = { id: draw.id, itemId: draw.itemId, itemName: draw.itemName, style: draw.style, trigger: resolveTrigger(draw), chance: draw.chance, revealed: !!draw.revealed };
  if (!draw.revealed) return base;
  return { ...base, result: draw.result, prizeItemId: draw.prizeItemId || null, prizeText: draw.prizeText || "", prizeName: draw.prizeName || "" };
}

// 来店お楽しみ: 席QRを読み込んでモバイルオーダーを開いた時点で出る当たり・ガチャ・クーポン。
// trigger が visit / both の商品が対象。注文しなくても出る代わり、
// 1席・1来店で1回だけ（会計でその来店分は閉じ、次のお客さんがまた引ける）。
// 会計せずに帰った場合に備え、同じ席の分は当日・6時間で期限切れにする。
const VISIT_FUN_TTL_MS = 6 * 3600 * 1000;
function visitFunOffers(items, features, today = todayJst()) {
  const offers = [];
  for (const item of items || []) {
    if (item.available === false) continue;
    const lottery = resolveLottery(item.lottery);
    if (lottery && triggerMatches(lottery, "visit") && isPeriodActive(lottery, today)
      && (!features || (lottery.style === "gacha" ? features.gacha : features.atari))) {
      offers.push({ itemId: item.id, itemName: item.name, kind: lottery.style === "gacha" ? "gacha" : "atari",
        chance: lottery.chance, prizeItemId: lottery.prizeItemId, prizeText: lottery.prizeText, prizeName: lottery.prizeName || "" });
    }
    const coupon = resolveCoupon(item.coupon);
    if (coupon && triggerMatches(coupon, "visit") && isPeriodActive(coupon, today)
      && (!features || features.coupon)) {
      offers.push({ itemId: item.id, itemName: item.name, kind: "coupon", text: coupon.text });
    }
  }
  return offers;
}
// 来店分の抽選・クーポンを作る。商品ごとに1回ずつ（数量の概念がないため）。
function buildVisitFun(items, features, rng = Math.random, today = todayJst()) {
  const available = (items || []).filter(i => i.available !== false);
  const itemsById = new Map(available.map(i => [i.id, i]));
  const lines = available.map(i => ({ itemId: i.id, qty: 1 }));
  return {
    draws: drawLotteries(lines, itemsById, rng, today, features, "visit"),
    coupons: issueCoupons(lines, itemsById, today, features, "visit"),
  };
}
// 保存済みの来店分がまだその来店のものか。閉じた（会計済み）・日付違い・期限切れは別来店として扱う。
function isVisitFunActive(record, nowMs = Date.now(), today = todayJst()) {
  if (!record || record.status !== "open") return false;
  if (record.date && record.date !== today) return false;
  const claimedAtMs = typeof record.claimedAtMs === "number" ? record.claimedAtMs : null;
  if (claimedAtMs !== null && nowMs - claimedAtMs > VISIT_FUN_TTL_MS) return false;
  return true;
}

// メニュー1件の検証。partial=true は PATCH 用（渡された項目だけ検証）。
function validateItem(body, { partial = false } = {}) {
  const b = body || {};
  const out = {};
  const errors = [];
  if (!partial || b.name !== undefined) {
    if (typeof b.name !== "string" || !b.name.trim()) errors.push("商品名（name）を送ってください。");
    else if (b.name.trim().length > 100) errors.push("商品名は100字までです。");
    else out.name = b.name.trim();
  }
  if (!partial || b.price !== undefined) {
    if (!isInt(b.price) || b.price < 0 || b.price > 1000000) errors.push("価格（price）は0〜1,000,000の整数（税込円）で送ってください。");
    else out.price = b.price;
  }
  if (b.category !== undefined) {
    if (typeof b.category !== "string" || b.category.length > 50) errors.push("カテゴリ（category）は50字までの文字列で送ってください。");
    else out.category = b.category.trim();
  } else if (!partial) out.category = "";
  if (b.unit !== undefined) {
    if (b.unit === null) out.unit = "";
    else if (typeof b.unit !== "string" || b.unit.length > 20) errors.push("単位（unit）は20字までの文字列で送ってください（例: 1個 / 1杯 / 100g。空文字で単位なし）。");
    else out.unit = b.unit.trim();
  } else if (!partial) out.unit = "";
  if (b.imageUrl !== undefined) {
    if (b.imageUrl === null || b.imageUrl === "") out.imageUrl = "";
    else if (typeof b.imageUrl !== "string" || b.imageUrl.length > 2000 || !/^(https:\/\/|\/)/.test(b.imageUrl)) {
      errors.push("商品画像（imageUrl）は https:// で始まるURLか / で始まるパスで送ってください（空文字で画像なし）。");
    } else out.imageUrl = b.imageUrl.trim();
  } else if (!partial) out.imageUrl = "";
  if (b.available !== undefined) {
    if (typeof b.available !== "boolean") errors.push("available は true / false で送ってください。");
    else out.available = b.available;
  } else if (!partial) out.available = true;
  if (b.sortOrder !== undefined) {
    if (typeof b.sortOrder !== "number" || !Number.isFinite(b.sortOrder)) errors.push("sortOrder は数値で送ってください。");
    else out.sortOrder = b.sortOrder;
  }
  if (b.lottery !== undefined) {
    const v = validateLottery(b.lottery);
    if (!v.ok) errors.push(...v.errors);
    else out.lottery = v.value;
  } else if (!partial) out.lottery = null;
  if (b.stampTarget !== undefined) {
    if (typeof b.stampTarget !== "boolean") errors.push("stampTarget（スタンプ対象の商品か）は true / false で送ってください。");
    else out.stampTarget = b.stampTarget;
  } else if (!partial) out.stampTarget = false;
  // 商品ごとに押すスタンプの種類（例: ボーズ→mongolia、モモ→nepal）。
  // stampDesign.kinds の id。空文字・null は種類指定なし（日替わり等に任せる）。
  if (b.stampKindId !== undefined) {
    if (b.stampKindId === null || b.stampKindId === "") out.stampKindId = null;
    else if (typeof b.stampKindId !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(b.stampKindId)) {
      errors.push("stampKindId（この商品を頼むと押されるスタンプの種類）は stampDesign.kinds の id で送ってください（空文字で指定なし）。");
    } else out.stampKindId = b.stampKindId;
  } else if (!partial) out.stampKindId = null;
  // 作成時間の目安（分）。厨房画面で長い品・時間を超えた品が色で分かる。空欄・0は指定なし。
  if (b.prepMinutes !== undefined) {
    if (b.prepMinutes === null || b.prepMinutes === "" || b.prepMinutes === 0) out.prepMinutes = null;
    else if (!isInt(b.prepMinutes) || b.prepMinutes < 1 || b.prepMinutes > 180) {
      errors.push("作成時間（prepMinutes）は1〜180の整数（分）で送ってください（空欄で指定なし）。");
    } else out.prepMinutes = b.prepMinutes;
  } else if (!partial) out.prepMinutes = null;
  if (b.coupon !== undefined) {
    const v = validateCoupon(b.coupon);
    if (!v.ok) errors.push(...v.errors);
    else out.coupon = v.value;
  } else if (!partial) out.coupon = null;
  if (partial && !Object.keys(out).length && !errors.length) errors.push("name / price / category / unit / imageUrl / available / sortOrder / lottery / coupon / stampTarget / stampKindId / prepMinutes のどれかを送ってください。");
  return { ok: !errors.length, value: out, errors };
}

// 設定の検証（部分更新）。connect 系はサーバーだけが書くので受け付けない。
function validateSettings(body, currentSettings) {
  const b = body || {};
  const out = {};
  const errors = [];
  if (b.enabled !== undefined) {
    if (typeof b.enabled !== "boolean") errors.push("enabled は true / false で送ってください。");
    else out.enabled = b.enabled;
  }
  if (b.tables !== undefined) {
    if (!isInt(b.tables) || b.tables < 1 || b.tables > 200) errors.push("卓数（tables）は1〜200の整数で送ってください。");
    else out.tables = b.tables;
  }
  if (b.seats !== undefined) {
    const v = validateSeats(b.seats);
    if (!v.ok) errors.push(...v.errors);
    else { out.seats = v.value; out.tables = v.value.length; }
  }
  if (b.staffMembers !== undefined) {
    const v = validateStaffMembers(b.staffMembers);
    if (!v.ok) errors.push(...v.errors);
    else out.staffMembers = v.value;
  }
  if (b.closedWeekdays !== undefined) {
    const v = validateClosedWeekdays(b.closedWeekdays);
    if (!v.ok) errors.push(...v.errors);
    else out.closedWeekdays = v.value;
  }
  if (b.closedDates !== undefined) {
    const v = validateClosedDates(b.closedDates);
    if (!v.ok) errors.push(...v.errors);
    else out.closedDates = v.value;
  }
  if (b.courses !== undefined) {
    const v = validateCourses(b.courses);
    if (!v.ok) errors.push(...v.errors);
    else out.courses = v.value;
  }
  if (b.courseSelectionEnabled !== undefined) {
    if (typeof b.courseSelectionEnabled !== "boolean") errors.push("courseSelectionEnabled は true / false で送ってください。");
    else out.courseSelectionEnabled = b.courseSelectionEnabled;
  }
  if (b.seatsPerSlot !== undefined) {
    if (!isInt(b.seatsPerSlot) || b.seatsPerSlot < 1 || b.seatsPerSlot > 1000) errors.push("時間帯あたりの席数（seatsPerSlot）は1〜1000の整数で送ってください。");
    else out.seatsPerSlot = b.seatsPerSlot;
  }
  if (b.reservationWindows !== undefined) {
    const v = validateReservationWindows(b.reservationWindows);
    if (!v.ok) errors.push(...v.errors);
    else {
      out.reservationWindows = v.value;
      // 旧形式も合わせて更新しておく（旧クライアント互換）
      out.reservationSlots = v.value.map(w => w.from);
      if (v.value.length) out.seatsPerSlot = v.value[0].seats;
    }
  }
  if (b.reservationSlots !== undefined && b.reservationWindows === undefined) {
    if (!Array.isArray(b.reservationSlots) || b.reservationSlots.length > 48 || !b.reservationSlots.every(isValidTimeStr)) {
      errors.push("予約の時間帯（reservationSlots）は \"18:00\" 形式の配列（48件まで）で送ってください。");
    } else {
      out.reservationSlots = [...new Set(b.reservationSlots)].sort();
      // 旧形式で送られたら枠へも移行する（各時刻から1時間）
      const seats = out.seatsPerSlot !== undefined ? out.seatsPerSlot
        : (isInt(b.seatsPerSlot) ? b.seatsPerSlot : 20);
      out.reservationWindows = out.reservationSlots.map(from => ({ from, to: minutesToTime(timeToMinutes(from) + 60), seats }));
    }
  }
  if (b.orderTheme !== undefined) {
    if (!ORDER_THEMES.some(t => t.id === b.orderTheme)) errors.push(`orderTheme は ${ORDER_THEMES.map(t => t.id).join(" / ")} のどれかで送ってください。`);
    else out.orderTheme = b.orderTheme;
  }
  if (b.posTheme !== undefined) {
    if (!POS_THEMES.some(t => t.id === b.posTheme)) errors.push(`posTheme は ${POS_THEMES.map(t => t.id).join(" / ")} のどれかで送ってください。`);
    else out.posTheme = b.posTheme;
  }
  if (b.orderLayout !== undefined) {
    if (!ORDER_LAYOUTS.some(t => t.id === b.orderLayout)) errors.push(`orderLayout は ${ORDER_LAYOUTS.map(t => t.id).join(" / ")} のどれかで送ってください。`);
    else out.orderLayout = b.orderLayout;
  }
  if (b.posLayout !== undefined) {
    if (!POS_LAYOUTS.some(t => t.id === b.posLayout)) errors.push(`posLayout は ${POS_LAYOUTS.map(t => t.id).join(" / ")} のどれかで送ってください。`);
    else out.posLayout = b.posLayout;
  }
  for (const [f, list] of [["orderPhoneTheme", ORDER_THEMES], ["orderTabletTheme", ORDER_THEMES], ["kitchenTheme", KITCHEN_THEMES]]) {
    if (b[f] === undefined) continue;
    if (!list.some(t => t.id === b[f])) errors.push(`${f} は ${list.map(t => t.id).join(" / ")} のどれかで送ってください。`);
    else out[f] = b[f];
  }
  for (const [f, list] of [["orderPhoneLayout", ORDER_LAYOUTS], ["orderTabletLayout", ORDER_LAYOUTS], ["kitchenLayout", KITCHEN_LAYOUTS]]) {
    if (b[f] === undefined) continue;
    if (!list.some(t => t.id === b[f])) errors.push(`${f} は ${list.map(t => t.id).join(" / ")} のどれかで送ってください。`);
    else out[f] = b[f];
  }
  if (b.screenBaseId !== undefined) {
    if (b.screenBaseId !== "" && !SCREEN_BASES.some(x => x.id === b.screenBaseId)) {
      errors.push(`screenBaseId は ${SCREEN_BASES.map(x => x.id).join(" / ")} のどれか（空文字で未採用）で送ってください。`);
    } else out.screenBaseId = b.screenBaseId;
  }
  if (b.staffCallEnabled !== undefined) {
    if (typeof b.staffCallEnabled !== "boolean") errors.push("staffCallEnabled は true / false で送ってください。");
    else out.staffCallEnabled = b.staffCallEnabled;
  }
  if (b.staffCallKinds !== undefined) {
    const v = validateStaffCallKinds(b.staffCallKinds);
    if (!v.ok) errors.push(...v.errors);
    else out.staffCallKinds = v.value;
  }
  if (b.itemTable !== undefined) {
    const v = validateItemTable(b.itemTable);
    if (!v.ok) errors.push(...v.errors);
    else out.itemTable = v.value;
  }
  if (b.menuPagesEnabled !== undefined) {
    if (typeof b.menuPagesEnabled !== "boolean") errors.push("menuPagesEnabled は true / false で送ってください。");
    else out.menuPagesEnabled = b.menuPagesEnabled;
  }
  if (b.menuPages !== undefined) {
    const v = validateMenuPages(b.menuPages);
    if (!v.ok) errors.push(...v.errors);
    else out.menuPages = v.value;
  }
  if (b.orderStyle !== undefined) {
    if (!ORDER_STYLES.some(t => t.id === b.orderStyle)) errors.push(`orderStyle は ${ORDER_STYLES.map(t => t.id).join(" / ")} のどれかで送ってください。`);
    else out.orderStyle = b.orderStyle;
  }
  if (b.richMenu !== undefined) {
    const v = validateRichMenu(b.richMenu);
    if (!v.ok) errors.push(...v.errors);
    else out.richMenu = v.value;
  }
  for (const f of ["atariEnabled", "gachaEnabled", "couponEnabled", "smsAuthEnabled", "squareEnabled"]) {
    if (b[f] === undefined) continue;
    if (typeof b[f] !== "boolean") errors.push(`${f} は true / false で送ってください。`);
    else out[f] = b[f];
  }
  if (b.customCss !== undefined) {
    const v = validateCustomCss(b.customCss);
    if (!v.ok) errors.push(...v.errors);
    else out.customCss = v.value;
  }
  // 席QRカードのデザイン（大きさmm・色・案内文・店名/席名の有無・QRの大きさ）
  for (const f of ["cardWidthMm", "cardHeightMm"]) {
    if (b[f] === undefined) continue;
    if (typeof b[f] !== "number" || !Number.isFinite(b[f]) || b[f] < CARD_MM_MIN || b[f] > CARD_MM_MAX) {
      errors.push(`${f}（カードの${f === "cardWidthMm" ? "幅" : "高さ"}）は${CARD_MM_MIN}〜${CARD_MM_MAX}の数値（mm）で送ってください。`);
    } else out[f] = Math.round(b[f]);
  }
  if (b.cardTheme !== undefined) {
    if (!CARD_THEMES.some(t => t.id === b.cardTheme)) errors.push(`cardTheme は ${CARD_THEMES.map(t => t.id).join(" / ")} のどれかで送ってください。`);
    else out.cardTheme = b.cardTheme;
  }
  if (b.cardMessage !== undefined) {
    if (typeof b.cardMessage !== "string" || b.cardMessage.length > CARD_MESSAGE_MAX) errors.push(`cardMessage（カードの案内文）は${CARD_MESSAGE_MAX}字までの文字列で送ってください（空文字で案内文なし）。`);
    else out.cardMessage = b.cardMessage;
  }
  for (const f of ["cardShowShopName", "cardShowSeatName"]) {
    if (b[f] === undefined) continue;
    if (typeof b[f] !== "boolean") errors.push(`${f} は true / false で送ってください。`);
    else out[f] = b[f];
  }
  if (b.cardQrSize !== undefined) {
    if (!CARD_QR_SIZES.some(t => t.id === b.cardQrSize)) errors.push(`cardQrSize は ${CARD_QR_SIZES.map(t => t.id).join(" / ")} のどれかで送ってください。`);
    else out.cardQrSize = b.cardQrSize;
  }
  // サイト毎オプションの設定（スタンプのオン/オフ・集める数・特典・デザイン、チャットのオン/オフ）
  {
    const v = stampLib.validateStampSettingsPatch(b, currentSettings);
    if (!v.ok) errors.push(...v.errors);
    else Object.assign(out, v.value);
  }
  if (!Object.keys(out).length && !errors.length) errors.push("enabled / seats / tables / staffMembers / closedWeekdays / closedDates / courses / courseSelectionEnabled / reservationWindows / reservationSlots / seatsPerSlot / orderTheme / posTheme / orderLayout / posLayout / customCss / staffCallEnabled / staffCallKinds / itemTable / menuPagesEnabled / menuPages / orderStyle / richMenu / atariEnabled / gachaEnabled / couponEnabled / smsAuthEnabled / squareEnabled / cardWidthMm / cardHeightMm / cardTheme / cardMessage / cardShowShopName / cardShowSeatName / cardQrSize / stampEnabled / chatEnabled / chatSiteWidgetEnabled / chatWidgetLabel / chatAiMode / stampGoal / stampRewardText / stampCouponValidDays / stampDesign / pushDesign / customerDesign / posterDesign / stampDailyLimit / stampTriggers / couponRules / couponKinds / weatherLat / weatherLng / weatherPlaceLabel のどれかを送ってください。");
  return { ok: !errors.length, value: out, errors };
}

// 注文の明細を、現在のメニュー（itemsById: Map）で価格スナップショット化して合計を出す。
// クライアントが送る価格は信じない。
function buildOrderLines(requested, itemsById) {
  const errors = [];
  if (!Array.isArray(requested) || !requested.length) return { ok: false, errors: ["注文明細（items）を送ってください。"] };
  if (requested.length > 30) return { ok: false, errors: ["明細は30行までです。"] };
  const lines = [];
  let total = 0;
  for (const r of requested) {
    const item = r && itemsById.get(r.itemId);
    if (!item) { errors.push("メニューにない商品が含まれています。"); continue; }
    if (item.available === false) { errors.push(`「${item.name}」は現在注文できません。`); continue; }
    if (!isInt(r.qty) || r.qty < 1 || r.qty > 50) { errors.push(`「${item.name}」の数量は1〜50で送ってください。`); continue; }
    const line = { itemId: item.id, name: item.name, price: item.price, qty: r.qty, subtotal: item.price * r.qty,
      ...(item.prepMinutes ? { prepMinutes: item.prepMinutes } : {}), ...(item.unit ? { unit: item.unit } : {}) };
    lines.push(line);
    total += line.subtotal;
  }
  if (!errors.length && total > 500000) errors.push("合計金額が上限（500,000円）を超えています。");
  return { ok: !errors.length, lines, total, errors };
}

function validateOrderRequest(body, settings, { source } = {}) {
  const b = body || {};
  const errors = [];
  const seats = resolveSeats(settings);
  let seat = null;
  // 席は seatId で指定する。旧QRの卓番（table）もそのまま受け付ける。
  if (typeof b.seatId === "string" && b.seatId) {
    // 登録席、または番号席（n1〜n9999。QRを番号で幾つでも出せる）
    seat = seats.find(x => x.id === b.seatId) || parseNumberSeat(b.seatId);
    if (!seat) errors.push("その席は登録されていません。席のQRコードから開き直してください。");
  } else if (isInt(b.table) && b.table >= 1) {
    seat = seats[b.table - 1] || null;
    if (!seat) errors.push(`卓番（table）は1〜${seats.length}の整数で送ってください。`);
  } else if (source !== "pos" && source !== "staff") {
    errors.push("席（seatId）を送ってください。席のQRコードから開いてください。");
  }
  // POS・店員用で席なし = テイクアウト等。table は旧データ互換の席番号（0=席なし）。
  const table = seat ? seats.indexOf(seat) + 1 : 0;
  let note = "";
  if (b.note !== undefined) {
    if (typeof b.note !== "string" || b.note.length > 200) errors.push("備考（note）は200字までです。");
    else note = b.note.trim();
  }
  return { ok: !errors.length, value: { table, seatId: seat ? seat.id : null, seatName: seat ? seat.name : null, note }, errors };
}

// 未会計の注文を席ごとにまとめる（追加注文も同じ席のまとまりに入る）。
// 席IDが無い旧注文は卓番から席名を作る。席なし（テイクアウト等）は最後。
function groupOrdersBySeat(orders) {
  const groups = new Map();
  for (const o of orders || []) {
    if (!["new", "preparing", "served"].includes(o.status)) continue;
    const seatId = o.seatId || (o.table ? `t${o.table}` : null);
    const seatName = o.seatName || (o.table ? `${o.table}卓` : "テイクアウト等");
    const key = seatId || "__takeout__";
    if (!groups.has(key)) groups.set(key, { seatId, seatName, orders: [], total: 0, hasNew: false });
    const g = groups.get(key);
    g.orders.push(o); g.total += o.total || 0;
    if (o.status === "new") g.hasNew = true;
  }
  const list = [...groups.values()];
  for (const g of list) g.orders.sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
  list.sort((a, b) => (a.seatId === null) - (b.seatId === null)
    || String(a.orders[0]?.createdAt || "").localeCompare(String(b.orders[0]?.createdAt || "")));
  return list;
}

function validateReservation(body, settings, now = new Date()) {
  const b = body || {};
  const errors = [];
  const value = {};
  if (!isValidDateStr(b.date)) errors.push("日付（date）は YYYY-MM-DD 形式で送ってください。");
  else {
    const today = todayJst(now);
    const limit = new Date(now.getTime() + 90 * 24 * 3600 * 1000);
    if (b.date < today) errors.push("過去の日付は予約できません。");
    else if (b.date > todayJst(limit)) errors.push("予約は90日先までです。");
    else if (isClosedDay(settings, b.date)) {
      const info = closedDayInfo(settings, b.date);
      errors.push(info.reason === "weekday"
        ? `その日は定休日（${WEEKDAY_LABELS[info.weekday]}曜日）のため、予約を受け付けていません。別の日をお選びください。`
        : "その日は臨時休業のため、予約を受け付けていません。別の日をお選びください。");
    }
    else value.date = b.date;
  }
  const windows = resolveReservationWindows(settings);
  if (!isValidTimeStr(b.time)) errors.push("時刻（time）は HH:MM 形式で送ってください。");
  else {
    // time は枠の開始時刻。endTime が送られれば枠の終了と一致するものを選ぶ。
    const win = windows.find(w => w.from === b.time && (b.endTime === undefined || w.to === b.endTime));
    if (windows.length && !win) {
      errors.push(`その時間帯は受け付けていません（受付: ${windows.map(reservationWindowLabel).join(" / ")}）。`);
    } else {
      value.time = b.time;
      value.endTime = win ? win.to : (isValidTimeStr(b.endTime) ? b.endTime : null);
    }
  }
  if (!isInt(b.partySize) || b.partySize < 1 || b.partySize > 50) errors.push("人数（partySize）は1〜50の整数で送ってください。");
  else value.partySize = b.partySize;
  if (typeof b.name !== "string" || !b.name.trim() || b.name.trim().length > 50) errors.push("お名前（name）を50字までで送ってください。");
  else value.name = b.name.trim();
  const phone = typeof b.phone === "string" ? b.phone.replace(/[\s-]/g, "") : "";
  if (!/^\+?\d{10,15}$/.test(phone)) errors.push("電話番号（phone）を正しく送ってください。");
  else value.phone = phone;
  // メールは任意（顧客台帳で連絡先として残る）。入れる時だけ形式を見る。
  const email = typeof b.email === "string" ? b.email.trim() : "";
  if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    errors.push("メールアドレス（email）を正しく送ってください。");
  } else value.email = email;
  // 担当指名。スタッフが登録されている店では指名でき、指名なし（空）も選べる。
  // 登録にない staffId は受け付けない（消えたスタッフへの指名で空き判定が狂わないように）。
  if (b.staffId !== undefined && b.staffId !== null && b.staffId !== "") {
    const member = findStaffMember(settings, b.staffId);
    if (!member) errors.push("指名した担当が見つかりません。担当を選び直してください。");
    else { value.staffId = member.id; value.staffName = member.name; }
  } else { value.staffId = null; value.staffName = null; }
  // コース選択。コース選択ONの店で公開中のコースだけ選べる（選択なしも可）。
  // 名前と価格は控えとして残す（後でコースを変えても予約側で分かるように）。
  if (b.courseId !== undefined && b.courseId !== null && b.courseId !== "") {
    const course = settings && settings.courseSelectionEnabled === true ? findCourse(settings, b.courseId) : null;
    if (!course || !course.published) errors.push("選んだコースは現在受け付けていません。コースを選び直してください。");
    else { value.courseId = course.id; value.courseName = course.name; value.coursePrice = course.price; }
  } else { value.courseId = null; value.courseName = null; value.coursePrice = null; }
  if (b.note !== undefined) {
    if (typeof b.note !== "string" || b.note.length > 300) errors.push("備考（note）は300字までです。");
    else value.note = b.note.trim();
  } else value.note = "";
  return { ok: !errors.length, value, errors };
}

// その時間帯にあと何席入るか。existing は同日同時刻の予約（status 付き）。
function seatsRemaining(existing, seatsPerSlot) {
  const used = existing
    .filter(r => r.status === "booked" || r.status === "arrived")
    .reduce((sum, r) => sum + (r.partySize || 0), 0);
  return seatsPerSlot - used;
}

// 日付文字列（YYYY-MM-DD）を日数分ずらす。
function shiftDateStr(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// 予約管理カレンダーの日付選択。ドラッグで「この日からこの日」、
// Shiftで日にちを足していく形を、選択済み日付の集合として持つ。
const RESERVATION_SELECT_MAX_DAYS = 62;
function expandDateRange(from, to) {
  if (!isValidDateStr(from) || !isValidDateStr(to)) return [];
  const [a, b] = from <= to ? [from, to] : [to, from];
  const dates = [];
  for (let d = a; d <= b && dates.length < RESERVATION_SELECT_MAX_DAYS; d = shiftDateStr(d, 1)) dates.push(d);
  return dates;
}
// 選択日の並び替えと検証（重複除去・日付順・上限）。
function normalizeSelectedDates(input) {
  if (!Array.isArray(input)) return [];
  return [...new Set(input.filter(isValidDateStr))].sort().slice(0, RESERVATION_SELECT_MAX_DAYS);
}
// 予約一覧は上が新しい順（日付・時間・受付時刻の新しい順）。
function sortReservationsNewestFirst(list) {
  return [...(list || [])].sort((a, b) =>
    `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`)
    || String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
}


// 顧客台帳: 予約を電話番号（無ければメール、それも無ければ名前）で集約する。
// 名前・メールは最新の予約のものを正とし、履歴は新しい順に持つ。
function aggregateReservationCustomers(reservations) {
  const byKey = new Map();
  const sorted = [...(reservations || [])].sort((a, b) =>
    `${a.date || ""} ${a.time || ""}`.localeCompare(`${b.date || ""} ${b.time || ""}`)
    || String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
  for (const r of sorted) {
    const key = (r.phone || "").replace(/[\s-]/g, "") || (r.email || "").trim().toLowerCase() || `name:${(r.name || "").trim()}`;
    if (!byKey.has(key)) byKey.set(key, { key, name: "", phone: "", email: "", reservations: [] });
    const c = byKey.get(key);
    if (r.name) c.name = r.name;
    if (r.phone) c.phone = r.phone;
    if (r.email) c.email = r.email;
    c.reservations.push(r);
  }
  const customers = [...byKey.values()].map(c => {
    const history = [...c.reservations].reverse();
    const active = c.reservations.filter(r => r.status !== "cancelled");
    return { ...c, reservations: history,
      reservationCount: active.length,
      arrivedCount: c.reservations.filter(r => r.status === "arrived").length,
      cancelledCount: c.reservations.filter(r => r.status === "cancelled").length,
      lastDate: history.length ? history[0].date : null };
  });
  customers.sort((a, b) => String(b.lastDate || "").localeCompare(String(a.lastDate || ""))
    || b.reservationCount - a.reservationCount);
  return customers;
}
// テーブル別タイムラインの行: 登録席の順に並べ、割当の無い予約・消えた席の予約は
// 最後の「未割当」行へ。キャンセルは出さない。
function reservationTimelineRows(seats, reservations) {
  const rows = (seats || []).map(seat => ({ seatId: seat.id, seatName: seat.name, reservations: [] }));
  const unassigned = { seatId: null, seatName: "未割当", reservations: [] };
  const byId = new Map(rows.map(r => [r.seatId, r]));
  for (const r of reservations || []) {
    if (r.status === "cancelled") continue;
    (byId.get(r.seatId) || unassigned).reservations.push(r);
  }
  for (const row of [...rows, unassigned]) {
    row.reservations.sort((a, b) => String(a.time).localeCompare(String(b.time)));
  }
  return [...rows, unassigned];
}

// 分析の期間を決める。range: today（今日）/ week（直近7日）/ month（今月1日〜今日）。
// from・to の直接指定も可（最大92日）。date 指定はその日だけ（従来の summary 互換）。
function analyticsPeriod(query, today = todayJst()) {
  const q = query || {};
  if (isValidDateStr(q.from) && isValidDateStr(q.to) && q.from <= q.to) {
    const from = q.to > shiftDateStr(q.from, 91) ? shiftDateStr(q.to, -91) : q.from;
    return { range: "custom", from, to: q.to };
  }
  if (q.range === "week") return { range: "week", from: shiftDateStr(today, -6), to: today };
  if (q.range === "month") return { range: "month", from: `${today.slice(0, 8)}01`, to: today };
  if (isValidDateStr(q.date)) return { range: "day", from: q.date, to: q.date };
  return { range: "today", from: today, to: today };
}

// 分析のベース集計。売上は会計日（paidDate）ベース、注文件数は注文日（orderDate）、
// 予約は予約日ベース。お客さんの名前・連絡先は一切含めない（AIに見せてよい形）。
// paidOrders: 期間内に会計済みの注文 / orders: 期間内に受けた注文 / reservations: 期間内の予約。
function summarizeAnalytics({ paidOrders = [], orders = [], reservations = [], from, to } = {}) {
  const paid = paidOrders.filter(o => o.status === "paid");
  const sales = paid.reduce((s, o) => s + (o.total || 0), 0);
  // 会計件数: 同じ会計（checkoutId）の注文は1件に数える。IDが無い旧注文は1注文=1会計。
  const checkoutKeys = new Set(paid.map(o => o.checkoutId || `order:${o.id}`));
  const checkouts = checkoutKeys.size;
  const activeReservations = reservations.filter(r => r.status !== "cancelled");

  const byDayMap = new Map();
  const dayOf = (date) => {
    if (!byDayMap.has(date)) byDayMap.set(date, { date, sales: 0, paidOrders: 0, orders: 0, reservations: 0, reservationGuests: 0 });
    return byDayMap.get(date);
  };
  if (isValidDateStr(from) && isValidDateStr(to)) {
    for (let d = from; d <= to; d = shiftDateStr(d, 1)) dayOf(d);
  }
  for (const o of paid) if (o.paidDate) { const d = dayOf(o.paidDate); d.sales += o.total || 0; d.paidOrders += 1; }
  for (const o of orders) if (o.orderDate) dayOf(o.orderDate).orders += 1;
  for (const r of activeReservations) if (r.date) { const d = dayOf(r.date); d.reservations += 1; d.reservationGuests += r.partySize || 0; }

  const itemMap = new Map();
  const seatMap = new Map();
  const byPaymentMethod = {};
  const bySource = {};
  const hourMap = new Map();
  for (const o of paid) {
    const m = o.paymentMethod || "cash";
    byPaymentMethod[m] = byPaymentMethod[m] || { sales: 0, count: 0 };
    byPaymentMethod[m].sales += o.total || 0; byPaymentMethod[m].count += 1;
    const src = o.source || "pos";
    bySource[src] = bySource[src] || { sales: 0, count: 0 };
    bySource[src].sales += o.total || 0; bySource[src].count += 1;
    const seatName = o.seatName || (o.table ? `${o.table}卓` : "テイクアウト等");
    const seat = seatMap.get(seatName) || { seatName, sales: 0, orders: 0 };
    seat.sales += o.total || 0; seat.orders += 1; seatMap.set(seatName, seat);
    for (const i of o.items || []) {
      if (i.lotteryPrize) continue; // 当たりサービス（0円）は人気メニュー集計に入れない
      const item = itemMap.get(i.name) || { name: i.name, qty: 0, sales: 0 };
      item.qty += i.qty || 0; item.sales += (i.price || 0) * (i.qty || 0);
      itemMap.set(i.name, item);
    }
    if (o.paidAt) {
      const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Tokyo", hour: "2-digit", hourCycle: "h23" }).format(new Date(o.paidAt)));
      if (Number.isInteger(hour)) {
        const h = hourMap.get(hour) || { hour, sales: 0, count: 0 };
        h.sales += o.total || 0; h.count += 1; hourMap.set(hour, h);
      }
    }
  }
  const bySalesDesc = (a, b) => b.sales - a.sales;
  return {
    period: { from: from || null, to: to || null },
    sales,
    paidOrders: paid.length,
    checkouts,
    averageCheck: checkouts ? Math.round(sales / checkouts) : 0,
    orders: orders.length,
    cancelledOrders: orders.filter(o => o.status === "cancelled").length,
    openOrders: orders.filter(o => OPEN_ORDER_STATUSES.includes(o.status)).length,
    reservations: activeReservations.length,
    reservationGuests: activeReservations.reduce((s, r) => s + (r.partySize || 0), 0),
    cancelledReservations: reservations.filter(r => r.status === "cancelled").length,
    byDay: [...byDayMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
    byItem: [...itemMap.values()].sort(bySalesDesc).slice(0, 10),
    bySeat: [...seatMap.values()].sort(bySalesDesc).slice(0, 10),
    byPaymentMethod,
    bySource,
    byHour: [...hourMap.values()].sort((a, b) => a.hour - b.hour),
  };
}

// 売上集計: paid の注文だけを数える。
function summarizeOrders(orders) {
  const paid = orders.filter(o => o.status === "paid");
  const byPaymentMethod = {};
  for (const o of paid) {
    const m = o.paymentMethod || "cash";
    byPaymentMethod[m] = (byPaymentMethod[m] || 0) + (o.total || 0);
  }
  return {
    orders: orders.length,
    paidOrders: paid.length,
    cancelledOrders: orders.filter(o => o.status === "cancelled").length,
    sales: paid.reduce((s, o) => s + (o.total || 0), 0),
    byPaymentMethod,
  };
}

// 領収書の希望（会計時）。宛名が空欄なら「上様」、但し書きの初期値は「飲食代として」。
// 領収書には明細を載せない（合計・日付・宛名・但し書き・店名のみ）。
function validateReceiptRequest(body) {
  const b = body || {};
  if (b.receipt !== true && b.receiptRequested !== true) return { ok: true, value: null, errors: [] };
  const errors = [];
  let name = typeof b.receiptName === "string" ? b.receiptName.trim() : "";
  if (!name) name = "上様";
  if (name.length > 50) errors.push("領収書の宛名は50字までです。");
  let note = typeof b.receiptNote === "string" ? b.receiptNote.trim() : "";
  if (!note) note = "飲食代として";
  if (note.length > 50) errors.push("領収書の但し書きは50字までです。");
  return { ok: !errors.length, value: errors.length ? null : { name, note }, errors };
}

// レシート番号: 会計ID由来の短い番号（お客さんとお店で照合できる形）。
function receiptNumber(checkoutId) {
  const s = String(checkoutId || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  return s ? `R-${s.slice(0, 8)}` : null;
}

// 会計済み注文のまとまりからレシートを作る。明細は同じ品名・単価で合算する。
// receipt（領収書希望）があれば、明細なしの領収書も一緒に返す。
function buildReceipt({ siteName, seatName, orders, paymentMethod, paidAt, checkoutId, receipt }) {
  const lines = new Map();
  let total = 0;
  for (const o of orders || []) {
    total += o.total || 0;
    for (const i of o.items || []) {
      const key = `${i.name} ${i.price}`;
      if (!lines.has(key)) lines.set(key, { name: i.name, price: i.price, qty: 0, subtotal: 0 });
      const line = lines.get(key);
      line.qty += i.qty || 0;
      line.subtotal += (i.price || 0) * (i.qty || 0);
    }
  }
  const no = receiptNumber(checkoutId);
  return {
    receiptNo: no,
    siteName: siteName || "",
    seatName: seatName || null,
    paidAt: paidAt || null,
    paymentMethod: paymentMethod || "cash",
    items: [...lines.values()],
    total,
    // 領収書は明細なし: 宛名・金額・但し書き・日付・店名・番号のみ
    ryoshusho: receipt ? {
      receiptNo: no,
      name: receipt.name,
      total,
      note: receipt.note,
      paidAt: paidAt || null,
      siteName: siteName || "",
    } : null,
  };
}

// Stripe Connect V2 アカウント作成パラメータ。
// お金はお店自身のアカウントへ直接入り、運営は預からない。
// 手数料・負債の負担も Stripe 側（fees_collector / losses_collector: "stripe"）。
// type: "express" 等の旧指定は使わない（V2 の configuration で表す）。
function buildConnectAccountParams({ displayName, contactEmail } = {}) {
  const params = {
    display_name: displayName || "お店",
    identity: { country: "jp" },
    dashboard: "full",
    defaults: { responsibilities: { fees_collector: "stripe", losses_collector: "stripe" } },
    configuration: {
      customer: {},
      merchant: { capabilities: { card_payments: { requested: true } } },
    },
  };
  if (contactEmail) params.contact_email = contactEmail;
  return params;
}

// V2 オンボーディングリンクのパラメータ。終わったらコンソールのサイト設定へ戻る。
function buildAccountLinkParams(accountId, base, siteId) {
  return {
    account: accountId,
    use_case: {
      type: "account_onboarding",
      account_onboarding: {
        configurations: ["merchant", "customer"],
        refresh_url: `${base}/?connect=refresh&site=${siteId}`,
        return_url: `${base}/?connect=return&site=${siteId}`,
      },
    },
  };
}

// Stripe Connect アカウントの状態から、こちらの表示状態を決める。
// V2: merchant の card_payments が active で初めて決済可能。
// requirements の期限が currently_due / past_due なら追加確認が必要。
// 旧形式（V1: charges_enabled / requirements.disabled_reason）で保存された
// アカウントでも壊れないよう、両方の形を読む。
function connectStateFromAccount(account) {
  if (!account) return { connectStatus: "not_started", tapToPayEnabled: false };
  const cardStatus = account.configuration?.merchant?.capabilities?.card_payments?.status;
  const deadlineStatus = account.requirements?.summary?.minimum_deadline?.status;
  if (cardStatus === "active" || account.charges_enabled) {
    if (deadlineStatus === "past_due") return { connectStatus: "restricted", tapToPayEnabled: false };
    return { connectStatus: "active", tapToPayEnabled: true };
  }
  if (deadlineStatus === "currently_due" || deadlineStatus === "past_due") {
    return { connectStatus: "restricted", tapToPayEnabled: false };
  }
  const req = account.requirements || {};
  if (req.disabled_reason) return { connectStatus: "restricted", tapToPayEnabled: false };
  // V1 形式（account.updated 等）: 期限付きの不足書類があれば追加確認が必要な状態
  if ((Array.isArray(req.currently_due) && req.currently_due.length)
    || (Array.isArray(req.past_due) && req.past_due.length)) {
    return { connectStatus: "restricted", tapToPayEnabled: false };
  }
  return { connectStatus: "pending", tapToPayEnabled: false };
}

// 席会計の Stripe Checkout（direct charge）パラメータ。
// application_fee は付けない（運営は手数料を取らない方針）。
function buildSeatCheckoutParams({ siteName, seatName, total, base, siteId, seatId, orderIds }) {
  return {
    mode: "payment",
    line_items: [{
      price_data: {
        currency: "jpy",
        unit_amount: total,
        product_data: { name: `${siteName || "お店"}${seatName ? `（${seatName}）` : ""} お会計` },
      },
      quantity: 1,
    }],
    success_url: `${base}/shop.html?site=${siteId}&mode=pos&cardPaid=1&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${base}/shop.html?site=${siteId}&mode=pos&cardCancelled=1`,
    metadata: { siteId, seatId: seatId || "", orderIds: (orderIds || []).join(",") },
  };
}

// ---- タッチ決済端末（Stripe Terminal）----
// 推奨端末は Stripe Reader S700。端末登録・一覧・選択と、POSでの対面決済実行
// （サーバー駆動: PaymentIntent を作って端末に処理させる）を持つ。
const TERMINAL_RECOMMENDED_READER = "Stripe Reader S700";
const TERMINAL_READER_PRICE_YEN = 46480;
const TERMINAL_FEE_PERCENT = 3.24;

function terminalText(v, max) {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

// 端末登録の入力検証。Locationがまだ無い店は、日本住所の入力も必須にする
// （Stripe Terminalの日本Locationは address_kanji / address_kana が必要）。
function validateTerminalReaderRegistration(body, { hasLocation = false } = {}) {
  const b = body && typeof body === "object" ? body : {};
  const errors = [];
  const registrationCode = terminalText(b.registrationCode, 100);
  const label = terminalText(b.label, 100);
  if (!registrationCode) errors.push("端末に表示された登録コード（ペアリングコード）を入れてください。");
  const rawAddress = b.address && typeof b.address === "object" ? b.address : {};
  const address = {
    postalCode: terminalText(rawAddress.postalCode, 16).replace(/[^\d-]/g, ""),
    state: terminalText(rawAddress.state, 50),
    city: terminalText(rawAddress.city, 100),
    town: terminalText(rawAddress.town, 100),
    line1: terminalText(rawAddress.line1, 200),
    line2: terminalText(rawAddress.line2, 200),
    phone: terminalText(rawAddress.phone, 32),
  };
  if (!hasLocation) {
    if (!/^\d{3}-?\d{4}$/.test(address.postalCode)) errors.push("店舗の郵便番号を7桁で入れてください。");
    if (!address.state) errors.push("店舗の都道府県を入れてください。");
    if (!address.city) errors.push("店舗の市区町村を入れてください。");
    if (!address.line1) errors.push("店舗の番地・建物名を入れてください。");
  }
  return {
    ok: errors.length === 0,
    errors,
    value: { registrationCode, label: label || null, address },
  };
}

function buildTerminalLocationParams({ siteName, address }) {
  const a = address || {};
  const addressKanji = {
    country: "JP",
    postal_code: a.postalCode || undefined,
    state: a.state || undefined,
    city: a.city || undefined,
    town: a.town || undefined,
    line1: a.line1 || undefined,
    line2: a.line2 || undefined,
  };
  const params = {
    display_name_kanji: terminalText(siteName, 200) || "お店",
    address_kanji: addressKanji,
  };
  if (a.phone) params.phone = a.phone;
  return params;
}

function buildTerminalReaderParams({ registrationCode, label, locationId }) {
  const params = { registration_code: registrationCode, location: locationId };
  if (label) params.label = label;
  return params;
}

// 管理画面へ返す端末の形。必要な状態だけに絞る。
function terminalReaderShape(reader, selectedReaderId) {
  const r = reader || {};
  return {
    id: r.id || null,
    label: r.label || "",
    deviceType: r.device_type || "",
    serialNumber: r.serial_number || "",
    status: r.status || "unknown", // online / offline
    locationId: typeof r.location === "string" ? r.location : (r.location && r.location.id) || null,
    selected: !!r.id && r.id === selectedReaderId,
  };
}

// 席会計のタッチ決済 PaymentIntent（direct charge: お店のアカウントで決済）。
// capture_method: "manual" にして、端末で承認されたらこちらで capture してから
// 会計済みに反映する（承認だけ取れて会計が確定しない状態を残さない）。
// metadata は Checkout 席会計と同じ形（siteId / seatId / orderIds）に kind を足す。
function buildTerminalPaymentIntentParams({ siteName, seatName, total, siteId, seatId, orderIds }) {
  return {
    amount: total,
    currency: "jpy",
    payment_method_types: ["card_present"],
    capture_method: "manual",
    description: `${siteName || "お店"}${seatName ? `（${seatName}）` : ""} お会計（タッチ決済）`,
    metadata: { kind: "terminal_seat", siteId, seatId: seatId || "", orderIds: (orderIds || []).join(",") },
  };
}

// タッチ決済の進行状態を、PaymentIntent と端末の action から判定する。
// 戻り値: { state: "processing" | "authorized" | "paid" | "failed" | "cancelled", message }
// - authorized: 承認済みで capture 待ち（requires_capture）
// - paid: capture 済み（succeeded）
// - failed: 端末側で失敗（拒否・読み取り失敗等）か、決済エラーが付いている
// requires_payment_method は「まだかざされていない」初期状態でもあるので、
// 端末 action が failed の時だけ失敗とみなす。
function terminalPaymentState(paymentIntent, reader) {
  const pi = paymentIntent || {};
  const action = (reader && reader.action) || null;
  if (pi.status === "succeeded") return { state: "paid", message: "決済が完了しました。" };
  if (pi.status === "requires_capture") return { state: "authorized", message: "承認されました。確定しています…" };
  if (pi.status === "canceled") return { state: "cancelled", message: "決済を取り消しました。" };
  if (action && action.status === "failed") {
    const msg = action.failure_message || (pi.last_payment_error && pi.last_payment_error.message) || "";
    return { state: "failed", message: msg || "決済できませんでした。カードを確認してもう一度お試しください。" };
  }
  if (pi.status === "requires_payment_method" && pi.last_payment_error
      && action && action.status !== "in_progress") {
    return { state: "failed", message: pi.last_payment_error.message || "決済できませんでした。カードを確認してもう一度お試しください。" };
  }
  return { state: "processing", message: "端末にカード・スマホをかざしてください。" };
}

module.exports = {
  ORDER_STATUSES, RESERVATION_STATUSES, PAYMENT_METHODS,
  canTransitionOrder, canTransitionReservation,
  KITCHEN_OPEN_STATUSES, OPEN_ORDER_STATUSES, resolveServedLineIndexes, resolveReadyLineIndexes,
  deriveOrderStatus, applyLineStage, applyServedLine, kitchenOrders, kitchenCounts,
  DEFAULT_SETTINGS, todayJst, isValidDateStr, isValidTimeStr,
  validateItem, validateSettings, buildOrderLines, validateOrderRequest,
  validateReservation, seatsRemaining, aggregateReservationCustomers, reservationTimelineRows, summarizeOrders, shiftDateStr, expandDateRange, normalizeSelectedDates, sortReservationsNewestFirst, RESERVATION_SELECT_MAX_DAYS, analyticsPeriod, summarizeAnalytics, connectStateFromAccount,
  buildConnectAccountParams, buildAccountLinkParams, buildSeatCheckoutParams,
  TERMINAL_RECOMMENDED_READER, TERMINAL_READER_PRICE_YEN, TERMINAL_FEE_PERCENT,
  validateTerminalReaderRegistration, buildTerminalLocationParams, buildTerminalReaderParams, terminalReaderShape,
  buildTerminalPaymentIntentParams, terminalPaymentState,
  validateReservationWindows, resolveReservationWindows, reservationWindowLabel, reservationInWindow,
  validateStaffMembers, resolveStaffMembers, findStaffMember, staffAvailability,
  WEEKDAY_LABELS, validateClosedWeekdays, resolveClosedWeekdays, validateClosedDates, resolveClosedDates,
  closedDayInfo, isClosedDay,
  COURSES_MAX, validateCourses, resolveCourses, publicCourses, findCourse,
  resolveSeats, findSeat, validateSeats, groupOrdersBySeat,
  NUMBER_SEAT_MAX, parseNumberSeat, resolveSeat,
  validateReceiptRequest, receiptNumber, buildReceipt,
  LOTTERY_STYLES, LOTTERY_MAX_DRAWS, validateLottery, resolveLottery, drawLotteries, lotteryPrizeLine, publicLotteryDraw,
  validatePeriod, isPeriodActive, COUPON_MAX_PER_ORDER, validateCoupon, resolveCoupon, issueCoupons,
  resolveFunFeatures, publicMenuItem,
  DEFAULT_STAFF_CALL_KINDS, STAFF_CALL_KINDS_MAX, validateStaffCallKinds,
  resolveStaffCall, publicStaffCall, validateStaffCallRequest,
  ITEM_TABLE_COLUMNS, BASE_ITEM_TABLE, validateItemTable, resolveItemTable,
  MENU_PAGE_BASES, MENU_PAGES_MAX, validateMenuPages, resolveMenuPages, publicMenuPages, summarizeMediaUsage,
  ORDER_STYLES, RICH_SEASONS_MAX, isValidMonthDay, validateRichMenu, resolveRichMenu, resolveOrderStyle, richSeasonActive, currentRichSeasons, publicRichMenu,
  FUN_TRIGGERS, validateTrigger, resolveTrigger, triggerMatches,
  VISIT_FUN_TTL_MS, visitFunOffers, buildVisitFun, isVisitFunActive,
  ORDER_THEMES, POS_THEMES, ORDER_LAYOUTS, POS_LAYOUTS, KITCHEN_THEMES, KITCHEN_LAYOUTS, SCREEN_BASES, CUSTOM_CSS_MAX, validateCustomCss, resolveTheme, resolveLayout, defaultLayoutFor,
  CARD_THEMES, CARD_PRESETS, CARD_QR_SIZES, PAPER_SIZES, DEFAULT_CARD, resolveCardSettings, cardPrintLayout,
};
