// お店機能の Firestore 読み書き。HTTP 層（shop.js）と AI窓口（index.js）の両方から使う。
// データ: sites/{siteId}/shopSettings/current, shopItems, orders, reservations
const admin = require("firebase-admin");
const shop = require("./shop");
const smsAuth = require("./sms-auth");
const stampLib = require("./stamp");
const stampStore = require("./stamp-store");

function iso(v) { return v && v.toDate ? v.toDate().toISOString() : null; }
function now() { return admin.firestore.FieldValue.serverTimestamp(); }

function settingsShape(d) {
  const merged = { ...shop.DEFAULT_SETTINGS, ...(d || {}) };
  if (!d || d.orderLayout === undefined) delete merged.orderLayout;
  if (!d || d.posLayout === undefined) delete merged.posLayout;
  // 予約枠: 保存済み設定に reservationWindows が無い旧設定では、既定の枠で上書きせず
  // 旧形式（reservationSlots＋seatsPerSlot）から移行する。
  if (d && d.reservationWindows === undefined) delete merged.reservationWindows;
  merged.reservationWindows = shop.resolveReservationWindows(merged);
  merged.reservationSlots = merged.reservationWindows.map(w => w.from);
  if (merged.reservationWindows.length) merged.seatsPerSlot = merged.reservationWindows[0].seats;
  // 席リストは常に返す（未設定は空。旧設定の卓数が残る場合だけ 1卓,2卓… へ移行）
  merged.seats = shop.resolveSeats(merged);
  // 担当スタッフ（指名ありタイプ）。不正な保存値は落として空にする。
  merged.staffMembers = shop.resolveStaffMembers(merged);
  // 営業日カレンダー（定休曜日・臨時休業日）とコース（不正な保存値は落とす）
  merged.closedWeekdays = shop.resolveClosedWeekdays(merged);
  merged.closedDates = shop.resolveClosedDates(merged);
  merged.courses = shop.resolveCourses(merged);
  merged.courseSelectionEnabled = merged.courseSelectionEnabled === true;
  merged.tables = merged.seats.length;
  merged.orderTheme = shop.resolveTheme(shop.ORDER_THEMES, merged.orderTheme);
  merged.posTheme = shop.resolveTheme(shop.POS_THEMES, merged.posTheme);
  // 配置スタイル未設定の旧設定は、色テーマから従来の見た目に近い配置へ移行する
  merged.orderLayout = shop.resolveLayout(shop.ORDER_LAYOUTS, merged.orderLayout, shop.defaultLayoutFor("order", merged.orderTheme));
  merged.posLayout = shop.resolveLayout(shop.POS_LAYOUTS, merged.posLayout, shop.defaultLayoutFor("pos", merged.posTheme));
  // 店舗画面の見た目（スマホ用・タブレット用・厨房）。未設定は従来の注文画面設定へ寄せる
  merged.orderPhoneTheme = shop.resolveTheme(shop.ORDER_THEMES, merged.orderPhoneTheme || merged.orderTheme);
  merged.orderPhoneLayout = shop.resolveLayout(shop.ORDER_LAYOUTS, merged.orderPhoneLayout, merged.orderLayout);
  merged.orderTabletTheme = shop.resolveTheme(shop.ORDER_THEMES, merged.orderTabletTheme || merged.orderTheme);
  merged.orderTabletLayout = shop.resolveLayout(shop.ORDER_LAYOUTS, merged.orderTabletLayout, merged.orderLayout);
  merged.kitchenTheme = shop.resolveTheme(shop.KITCHEN_THEMES, merged.kitchenTheme);
  merged.kitchenLayout = shop.resolveLayout(shop.KITCHEN_LAYOUTS, merged.kitchenLayout, "grid");
  merged.screenBaseId = shop.SCREEN_BASES.some(x => x.id === merged.screenBaseId) ? merged.screenBaseId : "";
  // お楽しみ機能のオン/オフ（未設定・不正値はオフ）
  for (const f of ["atariEnabled", "gachaEnabled", "couponEnabled", "smsAuthEnabled"]) merged[f] = merged[f] === true;
  // 店員呼び出し（未設定は既定4種・ボタンあり）
  const staffCall = shop.resolveStaffCall(merged);
  merged.staffCallEnabled = staffCall.enabled;
  merged.staffCallKinds = staffCall.kinds;
  // 商品一覧の表（未設定はベースの表。AIが変えた形はそのまま、isBaseで分かる）
  merged.itemTable = shop.resolveItemTable(merged);
  // メニューページ（オプション・準備中。未設定・不正値は空）
  merged.menuPagesEnabled = merged.menuPagesEnabled !== false;
  merged.menuPages = shop.resolveMenuPages(merged);
  merged.smsDepositBalance = smsAuth.smsBalance(merged);
  merged.customCss = typeof merged.customCss === "string" && shop.validateCustomCss(merged.customCss).ok ? merged.customCss : "";
  // サイト毎オプション（スタンプ・通知・クーポン・チャット。未設定・不正値は既定に寄せる）
  Object.assign(merged, stampLib.resolveStampSettings(merged));
  merged.stampSubscriptionId = typeof merged.stampSubscriptionId === "string" ? merged.stampSubscriptionId : null;
  // 席QRカードのデザイン（未設定・不正値は既定に寄せる）
  Object.assign(merged, shop.resolveCardSettings(merged));
  return merged;
}
function itemShape(id, d) {
  return { id, name: d.name || "", price: d.price || 0, category: d.category || "", unit: typeof d.unit === "string" ? d.unit : "", imageUrl: d.imageUrl || "", available: d.available !== false, sortOrder: typeof d.sortOrder === "number" ? d.sortOrder : null, lottery: shop.resolveLottery(d.lottery), coupon: shop.resolveCoupon(d.coupon), stampTarget: d.stampTarget === true, prepMinutes: Number.isInteger(d.prepMinutes) && d.prepMinutes > 0 ? d.prepMinutes : null, stampKindId: typeof d.stampKindId === "string" && d.stampKindId ? d.stampKindId : null, createdAt: iso(d.createdAt), updatedAt: iso(d.updatedAt) };
}
function orderShape(id, d) {
  // 当たり・ガチャの抽選。回していないガチャの結果は、どの画面・APIにも出さない。
  const lottery = Array.isArray(d.lottery) ? d.lottery.map(shop.publicLotteryDraw) : [];
  // 発行済みクーポン（お客さん画面で店に見せる形。POSにも発行が分かるよう同じ形で出す）
  const coupons = Array.isArray(d.coupons) ? d.coupons.filter(c => c && typeof c.text === "string")
    .map(c => ({ id: c.id || null, itemId: c.itemId || null, itemName: c.itemName || "", text: c.text, trigger: shop.resolveTrigger(c), issuedDate: c.issuedDate || null, validFrom: c.validFrom || null, validUntil: c.validUntil || null })) : [];
  return { id, table: d.table, seatId: d.seatId || null, seatName: d.seatName || null, items: d.items || [], total: d.total || 0, status: d.status, source: d.source, test: d.test === true, note: d.note || "", lottery, coupons, paymentMethod: d.paymentMethod || null, orderDate: d.orderDate || null, paidDate: d.paidDate || null, checkoutId: d.checkoutId || null, receiptNo: d.receiptNo || null, stampCustomerId: d.stampCustomerId || null, receipt: d.receipt || null, readyLineIndexes: shop.resolveReadyLineIndexes(d), servedLineIndexes: shop.resolveServedLineIndexes(d), createdAt: iso(d.createdAt), updatedAt: iso(d.updatedAt), paidAt: iso(d.paidAt), preparingAt: iso(d.preparingAt), readyAt: iso(d.readyAt), servedAt: iso(d.servedAt) };
}
// 来店お楽しみ（QR読み込み時に出る当たり・ガチャ・クーポン）の表示形。
// 回していないガチャの結果は注文分と同じく伏せる。
function visitFunShape(id, d) {
  const lottery = Array.isArray(d.lottery) ? d.lottery.map(shop.publicLotteryDraw) : [];
  const coupons = Array.isArray(d.coupons) ? d.coupons.filter(c => c && typeof c.text === "string")
    .map(c => ({ id: c.id || null, itemId: c.itemId || null, itemName: c.itemName || "", text: c.text, trigger: shop.resolveTrigger(c), issuedDate: c.issuedDate || null, validFrom: c.validFrom || null, validUntil: c.validUntil || null })) : [];
  return { id, seatId: d.seatId || null, seatName: d.seatName || null, date: d.date || null, status: d.status || "open",
    lottery, coupons, prizeLines: Array.isArray(d.prizeLines) ? d.prizeLines : [],
    claimedAtMs: typeof d.claimedAtMs === "number" ? d.claimedAtMs : null, createdAt: iso(d.createdAt), updatedAt: iso(d.updatedAt) };
}
function reservationShape(id, d) {
  return { id, date: d.date, time: d.time, endTime: d.endTime || null, partySize: d.partySize, name: d.name || "", phone: d.phone || "", email: d.email || "", seatId: d.seatId || null, seatName: d.seatName || null, note: d.note || "", status: d.status, staffId: d.staffId || null, staffName: d.staffName || null, courseId: d.courseId || null, courseName: d.courseName || null, coursePrice: Number.isInteger(d.coursePrice) ? d.coursePrice : null, staffAssigned: d.staffAssigned === true, smsVerified: d.smsVerified === true, createdAt: iso(d.createdAt), updatedAt: iso(d.updatedAt) };
}

async function getSite(db, siteId) {
  const snap = await db.doc(`sites/${siteId}`).get();
  return snap.exists ? { id: siteId, ...snap.data() } : null;
}
async function getSettings(db, siteId) {
  const snap = await db.doc(`sites/${siteId}/shopSettings/current`).get();
  return settingsShape(snap.exists ? snap.data() : null);
}
async function updateSettings(db, siteId, patch) {
  await db.doc(`sites/${siteId}/shopSettings/current`).set({ ...patch, updatedAt: now() }, { merge: true });
  return getSettings(db, siteId);
}

async function listItems(db, siteId) {
  const snap = await db.collection(`sites/${siteId}/shopItems`).get();
  const list = snap.docs.map(d => itemShape(d.id, d.data()));
  list.sort((a, b) => (a.sortOrder ?? Infinity) - (b.sortOrder ?? Infinity) || a.name.localeCompare(b.name, "ja"));
  return list;
}
// 当たりのサービス品が商品指定なら、表示用の商品名を控えておく（メニュー表示・当たり表示用）。
async function enrichLotteryPrizeName(db, siteId, value) {
  if (value && value.lottery && value.lottery.prizeItemId) {
    const snap = await db.doc(`sites/${siteId}/shopItems/${value.lottery.prizeItemId}`).get();
    value.lottery = { ...value.lottery, prizeName: snap.exists ? (snap.data().name || "") : "" };
  }
  return value;
}
// 商品に当たり・ガチャ・クーポンを付けたら、対応する機能もオンにする。
// AIに「ラーメンに当たり付けて」と頼むだけで、メニューにバッジが出る形にするため。
// （コンソールのボタンで先にオンにしておく形が主。オフに戻すのはボタン／settings で。）
async function enableFunFeaturesForItem(db, siteId, value) {
  const patch = {};
  if (value && value.lottery) patch[value.lottery.style === "gacha" ? "gachaEnabled" : "atariEnabled"] = true;
  if (value && value.coupon) patch.couponEnabled = true;
  if (Object.keys(patch).length) await updateSettings(db, siteId, patch);
}
async function createItem(db, siteId, value) {
  await enrichLotteryPrizeName(db, siteId, value);
  await enableFunFeaturesForItem(db, siteId, value);
  if (value.sortOrder === undefined) {
    const items = await listItems(db, siteId);
    value.sortOrder = items.reduce((m, i) => Math.max(m, i.sortOrder ?? -10), -10) + 10;
  }
  const ref = await db.collection(`sites/${siteId}/shopItems`).add({ ...value, createdAt: now(), updatedAt: now() });
  const snap = await ref.get();
  return itemShape(ref.id, snap.exists ? snap.data() : value);
}
async function updateItem(db, siteId, itemId, patch) {
  const ref = db.doc(`sites/${siteId}/shopItems/${itemId}`);
  if (!(await ref.get()).exists) return null;
  await enrichLotteryPrizeName(db, siteId, patch);
  await enableFunFeaturesForItem(db, siteId, patch);
  await ref.update({ ...patch, updatedAt: now() });
  const snap = await ref.get();
  return itemShape(itemId, snap.data());
}
async function deleteItem(db, siteId, itemId) {
  const ref = db.doc(`sites/${siteId}/shopItems/${itemId}`);
  if (!(await ref.get()).exists) return false;
  await ref.delete();
  return true;
}

// スタンプ押印トリガーの判定（注文・予約・会計から呼ぶ）。
// 失敗しても注文・予約・会計は止めない（スタンプはおまけ）。
async function awardStampTriggers(db, siteId, settings, customerId, events) {
  try {
    return await stampStore.awardForEvents(db, siteId, settings, customerId, events);
  } catch (e) {
    console.error("stamp award failed", e && e.message);
    return null;
  }
}
// 注文で押される分はすべて仮押印。席の会計が済んだ時点で確定する。
function orderStampEvents(settings, orderId, lines, itemsById, total, seatId = null) {
  const t = stampLib.resolveStampTriggers(settings && settings.stampTriggers);
  const events = [];
  const base = { provisional: true, orderId, seatId };
  if (t.order) events.push({ ...base, trigger: "order", eventId: orderId, count: 1 });
  if (t.orderItem) {
    // 商品ごとに押す種類が違うので、種類ごとに分けて押す
    // （例: ボーズ→モンゴル、モモ→ネパール。種類指定なしは日替わり等に任せる）。
    // 冪等キーは注文×種類。同じ注文の再処理で二重に押されない。
    const byKind = new Map();
    for (const l of lines) {
      const item = itemsById.get(l.itemId);
      if (!item || !item.stampTarget || !(l.qty > 0)) continue;
      const kindId = item.stampKindId || null;
      byKind.set(kindId, (byKind.get(kindId) || 0) + l.qty);
    }
    for (const [kindId, qty] of byKind) {
      events.push({ ...base, trigger: "orderItem", eventId: kindId ? `${orderId}_${kindId}` : orderId, count: qty, kindId });
    }
  }
  if (t.amount && (t.amountSource === "order" || t.amountSource === "both")) {
    const count = stampLib.amountStampCount(t, total);
    if (count) events.push({ ...base, trigger: "amount", eventId: `order_${orderId}`, count });
  }
  return events;
}
// 会計完了で仮押印を確定する（注文分）。お客さんが複数混ざる席にも対応。
async function confirmStampForOrders(db, siteId, settings, orders) {
  try {
    const s = stampLib.resolveStampSettings(settings);
    if (!s.stampEnabled) return null;
    const features = await stampStore.featuresFor(db, siteId, settings);
    if (!features.stamp) return null;
    const byCustomer = new Map();
    for (const o of orders) {
      if (!o.stampCustomerId) continue;
      if (!byCustomer.has(o.stampCustomerId)) byCustomer.set(o.stampCustomerId, []);
      byCustomer.get(o.stampCustomerId).push(o.id);
    }
    let confirmed = 0; let conquered = 0; const issuedCoupons = []; const details = [];
    for (const [customerId, orderIds] of byCustomer) {
      const r = await stampStore.confirmProvisional(db, siteId, settings, features, { customerId, orderIds });
      confirmed += r.confirmed; conquered += r.conquered;
      issuedCoupons.push(...r.issuedCoupons); details.push(...r.details);
    }
    if (!confirmed && !issuedCoupons.length) return null;
    return { confirmed, conquered, issuedCoupons, details };
  } catch (e) {
    console.error("stamp confirm failed", e && e.message);
    return null;
  }
}
function mergeStampResults(a, b) {
  if (!a) return b;
  if (!b) return a;
  return {
    ...a, ...b,
    awarded: (a.awarded || 0) + (b.awarded || 0),
    provisional: (a.provisional || 0) + (b.provisional || 0),
    confirmed: (a.confirmed || 0) + (b.confirmed || 0),
    conquered: (a.conquered || 0) + (b.conquered || 0),
    issuedCoupons: [...(a.issuedCoupons || []), ...(b.issuedCoupons || [])],
    details: [...(a.details || []), ...(b.details || [])],
  };
}
function checkoutStampEvents(settings, checkoutId, total) {
  const t = stampLib.resolveStampTriggers(settings && settings.stampTriggers);
  const events = [];
  if (t.checkout) events.push({ trigger: "checkout", eventId: checkoutId, count: 1 });
  if (t.amount && (t.amountSource === "checkout" || t.amountSource === "both")) {
    const count = stampLib.amountStampCount(t, total);
    if (count) events.push({ trigger: "amount", eventId: `checkout_${checkoutId}`, count });
  }
  return events;
}

// 注文作成。価格はメニューから取り直す（クライアント申告を信じない）。
// 連投ガード: 同じ卓から30秒以内のモバイル注文は止める。
async function createOrder(db, siteId, settings, body, source, siteName, opts = {}) {
  // テスト注文: サイト未公開・お店機能OFFでも設計保存後に試せる分。売上集計に入れない。
  const test = opts.test === true;
  const v = shop.validateOrderRequest(body, settings, { source });
  if (!v.ok) return { status: 422, body: { error: "validation", messages: v.errors } };
  const receiptV = shop.validateReceiptRequest(body);
  if (!receiptV.ok) return { status: 422, body: { error: "validation", messages: receiptV.errors } };
  const items = await listItems(db, siteId);
  const built = shop.buildOrderLines(body.items, new Map(items.map(i => [i.id, i])));
  if (!built.ok) return { status: 422, body: { error: "validation", messages: built.errors } };
  if (source === "mobile") {
    const recent = v.value.seatId
      ? await db.collection(`sites/${siteId}/orders`).where("seatId", "==", v.value.seatId).get()
      : await db.collection(`sites/${siteId}/orders`).where("table", "==", v.value.table).get();
    const cutoff = Date.now() - 30 * 1000;
    const dup = recent.docs.some(d => {
      const c = d.data().createdAt;
      return d.data().source === "mobile" && c && c.toMillis && c.toMillis() > cutoff;
    });
    if (dup) return { status: 429, body: { error: "too_many_orders", message: "注文を受け付けたばかりです。少し待ってからもう一度どうぞ。" } };
  }
  // 当たり・ガチャ: モバイルオーダーの注文確定時にサーバー側で判定する（POS入力は対象外）。
  // instant は当たればサービス品（0円）をその場で明細に足す。gacha は結果を伏せて持ち、
  // お客さんが回した時（revealGacha）に当たっていればサービス品を足す。
  const itemsById = new Map(items.map(i => [i.id, i]));
  const funFeatures = shop.resolveFunFeatures(settings);
  const draws = source === "mobile" && !test ? shop.drawLotteries(built.lines, itemsById, Math.random, shop.todayJst(), funFeatures) : [];
  // クーポン: モバイルオーダーで対象商品を頼むと付く（期間内のみ。POS入力は対象外）。
  const coupons = source === "mobile" && !test ? shop.issueCoupons(built.lines, itemsById, shop.todayJst(), funFeatures) : [];
  const lines = [...built.lines];
  for (const draw of draws) {
    if (draw.style === "instant" && draw.result === "win") lines.push(shop.lotteryPrizeLine(draw, itemsById));
  }
  // スタンプ: モバイルオーダーのお客さんの控え（匿名ID＋トークン）が合えば注文に紐付ける
  const stampCustomerId = source === "mobile" && !test
    ? await stampStore.customerIdFromCreds(db, siteId, body).catch(() => null) : null;
  const ref = await db.collection(`sites/${siteId}/orders`).add({
    table: v.value.table, seatId: v.value.seatId, seatName: v.value.seatName, note: v.value.note, items: lines, total: built.total, lottery: draws, coupons,
    stampCustomerId,
    status: source === "pos" && body.paid === true ? "paid" : "new",
    // 厨房画面の明細ごとの提供可・提供済み。レジ即会計は渡し済みとして全部入れる
    readyLineIndexes: source === "pos" && body.paid === true ? lines.map((_, i) => i) : [],
    servedLineIndexes: source === "pos" && body.paid === true ? lines.map((_, i) => i) : [],
    source, test, paymentMethod: source === "pos" && body.paid === true ? (shop.PAYMENT_METHODS.includes(body.paymentMethod) ? body.paymentMethod : "cash") : null,
    orderDate: shop.todayJst(), paidDate: source === "pos" && body.paid === true ? shop.todayJst() : null,
    paidAt: source === "pos" && body.paid === true ? now() : null,
    createdAt: now(), updatedAt: now(),
  });
  const snap = await ref.get();
  const shaped = orderShape(ref.id, snap.exists ? snap.data() : {});
  // レジで即会計した分は会計記録を作り、レシート（＋領収書希望があれば領収書）を返す
  if (shaped.status === "paid") {
    const checkout = await recordCheckout(db, siteId, {
      seatId: shaped.seatId, seatName: shaped.seatName, orders: [shaped],
      paymentMethod: shaped.paymentMethod, receipt: receiptV.value,
    });
    await ref.update({ checkoutId: checkout.id, receiptNo: checkout.receiptNo, receipt: receiptV.value });
    shaped.checkoutId = checkout.id; shaped.receiptNo = checkout.receiptNo; shaped.receipt = receiptV.value;
    shaped.receiptData = shop.buildReceipt({
      siteName, seatName: shaped.seatName, orders: [shaped],
      paymentMethod: shaped.paymentMethod, paidAt: shaped.paidAt || new Date().toISOString(),
      checkoutId: checkout.id, receipt: receiptV.value,
    });
  }
  if (stampCustomerId) {
    const stampResult = await awardStampTriggers(db, siteId, settings, stampCustomerId,
      orderStampEvents(settings, ref.id, built.lines, itemsById, built.total, shaped.seatId));
    if (stampResult) shaped.stamp = stampResult;
  }
  return { status: 201, body: shaped };
}

// ガチャを開く。結果は注文時にサーバーで決まっていて、ここで初めて出す。
// 当たっていればサービス品（0円）を注文明細に足す。何度押しても結果は同じ（二重に足さない）。
// 席が合わない注文は開けない（他人の注文のガチャを回せないように）。
async function revealGacha(db, siteId, orderId, drawId, seatId) {
  const ref = db.doc(`sites/${siteId}/orders/${orderId}`);
  const snap = await ref.get();
  if (!snap.exists) return { status: 404, body: { error: "order_not_found", message: "注文が見つかりません。" } };
  const order = snap.data();
  if (!seatId || order.seatId !== seatId) {
    return { status: 403, body: { error: "seat_mismatch", message: "その席の注文ではありません。席のQRコードから開き直してください。" } };
  }
  const draws = Array.isArray(order.lottery) ? order.lottery : [];
  const draw = draws.find(d => d.id === drawId);
  if (!draw) return { status: 404, body: { error: "draw_not_found", message: "そのガチャは見つかりません。" } };
  if (draw.revealed) {
    return { status: 200, body: { draw: shop.publicLotteryDraw(draw), alreadyRevealed: true } };
  }
  draw.revealed = true;
  const patch = { lottery: draws, updatedAt: now() };
  let prizeLine = null;
  if (draw.result === "win") {
    const items = await listItems(db, siteId);
    prizeLine = shop.lotteryPrizeLine(draw, new Map(items.map(i => [i.id, i])));
    patch.items = [...(order.items || []), prizeLine];
    // サービス品が増えたら、提供可・提供済みだった注文も「準備中」に戻す（出し忘れ防止）
    if (order.status === "ready" || order.status === "served") patch.status = "preparing";
  }
  await ref.update(patch);
  return { status: 200, body: { draw: shop.publicLotteryDraw(draw), prizeLine } };
}

// ---- 来店お楽しみ（QR読み込み時に出る当たり・ガチャ・クーポン） ----
// trigger が visit / both の商品が対象。注文しなくても出る代わり、1席・1来店で1回だけ。
// 会計（paySeatOrders）でその来店分を閉じ、次のお客さんがまた引ける。
// 会計せずに帰った分は当日・6時間で期限切れ（isVisitFunActive）。
async function activeVisitFun(db, siteId, seatId) {
  const snap = await db.collection(`sites/${siteId}/funVisits`).where("seatId", "==", seatId).get();
  const nowMs = Date.now(), today = shop.todayJst();
  const actives = snap.docs
    .map(d => ({ id: d.id, data: d.data() }))
    .filter(x => shop.isVisitFunActive(x.data, nowMs, today))
    .sort((a, b) => (b.data.claimedAtMs || 0) - (a.data.claimedAtMs || 0));
  return actives.length ? visitFunShape(actives[0].id, actives[0].data) : null;
}
// お客さん画面の来店カード用: 引けるもの（offers）と、既に引いた分（visit）を返す。
async function visitFunStatus(db, siteId, settings, seatId) {
  const seat = shop.resolveSeat(settings, seatId);
  if (!seat) return { status: 422, body: { error: "validation", messages: ["その席は登録されていません。席のQRコードから開き直してください。"] } };
  const items = await listItems(db, siteId);
  const offers = shop.visitFunOffers(items, shop.resolveFunFeatures(settings));
  const visit = await activeVisitFun(db, siteId, seat.id);
  return { status: 200, body: { seatId: seat.id, seatName: seat.name, offers, visit } };
}
// 来店分を受け取る。既にその来店分があればそれを返す（何度押しても・再読み込みしても増えない）。
async function claimVisitFun(db, siteId, settings, seatId) {
  const seat = shop.resolveSeat(settings, seatId);
  if (!seat) return { status: 422, body: { error: "validation", messages: ["その席は登録されていません。席のQRコードから開き直してください。"] } };
  const items = await listItems(db, siteId);
  const features = shop.resolveFunFeatures(settings);
  if (!shop.visitFunOffers(items, features).length) {
    return { status: 409, body: { error: "no_visit_fun", message: "いま来店で引けるお楽しみはありません。" } };
  }
  const { draws, coupons } = shop.buildVisitFun(items, features);
  const itemsById = new Map(items.map(i => [i.id, i]));
  const prizeLines = draws.filter(d => d.style === "instant" && d.result === "win")
    .map(d => shop.lotteryPrizeLine(d, itemsById));
  const col = db.collection(`sites/${siteId}/funVisits`);
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(col.where("seatId", "==", seat.id));
    const nowMs = Date.now(), today = shop.todayJst();
    const existing = snap.docs
      .map(d => ({ id: d.id, data: d.data() }))
      .filter(x => shop.isVisitFunActive(x.data, nowMs, today))
      .sort((a, b) => (b.data.claimedAtMs || 0) - (a.data.claimedAtMs || 0))[0];
    if (existing) return { visit: visitFunShape(existing.id, existing.data), alreadyClaimed: true };
    const ref = col.doc();
    const record = {
      seatId: seat.id, seatName: seat.name, date: today, status: "open",
      lottery: draws, coupons, prizeLines, claimedAtMs: nowMs,
      createdAt: now(), updatedAt: now(),
    };
    tx.set(ref, record);
    return { visit: visitFunShape(ref.id, record), alreadyClaimed: false };
  });
  return { status: result.alreadyClaimed ? 200 : 201, body: result };
}
// 来店ガチャを開く。注文分（revealGacha）と同じ作法: 結果は受け取り時にサーバーで決まっていて、
// 回すまで伏せる。当たればサービス品（0円）を prizeLines に足す。席が合わない分は開けない。
async function revealVisitGacha(db, siteId, visitId, drawId, seatId) {
  const ref = db.doc(`sites/${siteId}/funVisits/${visitId}`);
  const snap = await ref.get();
  if (!snap.exists) return { status: 404, body: { error: "visit_not_found", message: "来店お楽しみが見つかりません。" } };
  const record = snap.data();
  if (!seatId || record.seatId !== seatId) {
    return { status: 403, body: { error: "seat_mismatch", message: "その席の来店お楽しみではありません。席のQRコードから開き直してください。" } };
  }
  const draws = Array.isArray(record.lottery) ? record.lottery : [];
  const draw = draws.find(d => d.id === drawId);
  if (!draw) return { status: 404, body: { error: "draw_not_found", message: "そのガチャは見つかりません。" } };
  if (draw.revealed) {
    return { status: 200, body: { draw: shop.publicLotteryDraw(draw), alreadyRevealed: true } };
  }
  draw.revealed = true;
  const patch = { lottery: draws, updatedAt: now() };
  let prizeLine = null;
  if (draw.result === "win") {
    const items = await listItems(db, siteId);
    prizeLine = shop.lotteryPrizeLine(draw, new Map(items.map(i => [i.id, i])));
    patch.prizeLines = [...(record.prizeLines || []), prizeLine];
  }
  await ref.update(patch);
  return { status: 200, body: { draw: shop.publicLotteryDraw(draw), prizeLine } };
}
// 会計でその席の来店分を閉じる（次のお客さんがまた引けるように）。
async function closeVisitFunForSeat(db, siteId, seatId) {
  if (!seatId) return;
  const snap = await db.collection(`sites/${siteId}/funVisits`).where("seatId", "==", seatId).get();
  const nowMs = Date.now(), today = shop.todayJst();
  const targets = snap.docs.filter(d => shop.isVisitFunActive(d.data(), nowMs, today));
  if (!targets.length) return;
  const batch = db.batch();
  for (const d of targets) batch.update(d.ref, { status: "closed", closedAt: now(), updatedAt: now() });
  await batch.commit();
}
// POSレジ用: その日の来店お楽しみ（開いている分だけ。当たり・ガチャ待ち・クーポンが分かる）。
async function listVisitFun(db, siteId, { date } = {}) {
  const day = date && shop.isValidDateStr(date) ? date : shop.todayJst();
  const snap = await db.collection(`sites/${siteId}/funVisits`).where("date", "==", day).get();
  const nowMs = Date.now(), today = shop.todayJst();
  return snap.docs
    .filter(d => shop.isVisitFunActive(d.data(), nowMs, today))
    .map(d => visitFunShape(d.id, d.data()))
    .sort((a, b) => (a.claimedAtMs || 0) - (b.claimedAtMs || 0));
}

// 会計の記録。領収書を出した場合の宛名・金額・日時・席もここに残る。
async function recordCheckout(db, siteId, { seatId, seatName, orders, paymentMethod, receipt }) {
  const ref = db.collection(`sites/${siteId}/checkouts`).doc();
  const total = orders.reduce((sum, o) => sum + (o.total || 0), 0);
  const receiptNo = shop.receiptNumber(ref.id);
  await ref.set({
    seatId: seatId || null, seatName: seatName || null,
    orderIds: orders.map(o => o.id), total, paymentMethod,
    receiptNo, receipt: receipt || null, test: orders.length > 0 && orders.every(o => o.test === true),
    paidDate: shop.todayJst(), createdAt: now(),
  });
  return { id: ref.id, receiptNo, total };
}

// 店員呼び出し（客席モバイルオーダーの呼び出しボタン）。
// 押すと sites/{siteId}/staffCalls に1件入り、厨房・配膳・レジ・店員画面が
// ポーリングで拾って全てに出す。誰か1台で対応済みにすると、他も消える。
function staffCallShape(id, d) {
  return { id, seatId: d.seatId || null, seatName: d.seatName || null,
    kindId: d.kindId || null, label: d.label || "", status: d.status || "open",
    test: d.test === true, date: d.date || null,
    createdAt: iso(d.createdAt), updatedAt: iso(d.updatedAt), doneAt: iso(d.doneAt) };
}
async function createStaffCall(db, siteId, settings, body, opts = {}) {
  const test = opts.test === true;
  const v = shop.validateStaffCallRequest(body, settings);
  if (!v.ok) return { status: 422, body: { error: "validation", messages: v.errors } };
  // 同じ席・同じ種類が対応待ちの間は、二重に鳴らさず既存を返す（連打・押し直し対策）
  const snap = await db.collection(`sites/${siteId}/staffCalls`)
    .where("seatId", "==", v.value.seatId).get();
  const open = snap.docs.map(d => staffCallShape(d.id, d.data()))
    .find(c => c.status === "open" && c.kindId === v.value.kindId && c.test === test);
  if (open) return { status: 200, body: { ...open, already: true } };
  const ref = await db.collection(`sites/${siteId}/staffCalls`).add({
    ...v.value, status: "open", test, date: shop.todayJst(),
    createdAt: now(), updatedAt: now(), doneAt: null,
  });
  const after = await ref.get();
  return { status: 201, body: staffCallShape(ref.id, after.exists ? after.data() : {}) };
}
// 対応待ちの呼び出し（古い順）。昨日の分も残っていれば出す（消し忘れが見える）。
async function listStaffCalls(db, siteId) {
  const snap = await db.collection(`sites/${siteId}/staffCalls`).get();
  return snap.docs.map(d => staffCallShape(d.id, d.data()))
    .filter(c => c.status === "open")
    .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")))
    .slice(0, 100);
}
async function updateStaffCall(db, siteId, callId, body) {
  const to = body && body.status;
  if (!["done", "open"].includes(to)) {
    return { status: 422, body: { error: "validation", messages: ["status は done（対応済み）/ open（対応待ちに戻す）で送ってください。"] } };
  }
  const ref = db.doc(`sites/${siteId}/staffCalls/${callId}`);
  const snap = await ref.get();
  if (!snap.exists) return { status: 404, body: { error: "staff_call_not_found", message: "呼び出しが見つかりません。" } };
  await ref.update({ status: to, doneAt: to === "done" ? now() : null, updatedAt: now() });
  const after = await ref.get();
  return { status: 200, body: staffCallShape(callId, after.data()) };
}

async function listOrders(db, siteId, { date, status } = {}) {
  let q = db.collection(`sites/${siteId}/orders`);
  if (date) q = q.where("orderDate", "==", date);
  const snap = await q.get();
  let list = snap.docs.map(d => orderShape(d.id, d.data()));
  if (status) list = list.filter(o => o.status === status);
  list.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return list.slice(0, 500);
}

async function updateOrder(db, siteId, orderId, body) {
  const ref = db.doc(`sites/${siteId}/orders/${orderId}`);
  const snap = await ref.get();
  if (!snap.exists) return { status: 404, body: { error: "order_not_found", message: "注文が見つかりません。" } };
  const current = snap.data();
  // 明細ごとの段階付け（厨房画面・配膳・AI窓口）。
  // { lineIndex, stage: "ready"|"served"|"none" }。旧形 { lineIndex, served: true|false } と
  // { readyLineIndexes: [...] } / { servedLineIndexes: [...] } も受ける。
  // 注文全体の status は明細から寄る（全部提供可で ready、全部提供済みで served）。
  if (body && (body.lineIndex !== undefined || body.readyLineIndexes !== undefined || body.servedLineIndexes !== undefined)) {
    if (![...shop.KITCHEN_OPEN_STATUSES, "served"].includes(current.status)) {
      return { status: 409, body: { error: "order_closed", message: "会計済み・取消の注文は変更できません。" } };
    }
    let result;
    if (Array.isArray(body.readyLineIndexes) || Array.isArray(body.servedLineIndexes)) {
      const items = Array.isArray(current.items) ? current.items : [];
      const servedLineIndexes = Array.isArray(body.servedLineIndexes)
        ? shop.resolveServedLineIndexes({ ...current, status: "preparing", servedLineIndexes: body.servedLineIndexes })
        : shop.resolveServedLineIndexes(current);
      const readyLineIndexes = shop.resolveReadyLineIndexes({ ...current, status: "preparing",
        readyLineIndexes: Array.isArray(body.readyLineIndexes) ? body.readyLineIndexes : shop.resolveReadyLineIndexes(current),
        servedLineIndexes });
      result = { ok: true, readyLineIndexes, servedLineIndexes,
        status: shop.deriveOrderStatus(current, readyLineIndexes, servedLineIndexes) };
      void items;
    } else {
      const stage = body.stage !== undefined ? body.stage : (body.served === false ? "ready" : "served");
      result = shop.applyLineStage(current, body.lineIndex, stage);
      if (!result.ok) return { status: result.error === "order_closed" ? 409 : 422, body: { error: result.error, message: result.message } };
    }
    const patch = { status: result.status, readyLineIndexes: result.readyLineIndexes,
      servedLineIndexes: result.servedLineIndexes, updatedAt: now() };
    if (result.status === "preparing" && !current.preparingAt) patch.preparingAt = now();
    if (result.status === "ready") patch.readyAt = now();
    if (result.status === "served") patch.servedAt = now();
    await ref.update(patch);
    const after = await ref.get();
    return { status: 200, body: orderShape(orderId, after.data()) };
  }
  const to = body && body.status;
  if (!shop.ORDER_STATUSES.includes(to)) return { status: 422, body: { error: "validation", messages: [`status は ${shop.ORDER_STATUSES.join(" / ")} のどれかで送ってください。`] } };
  if (!shop.canTransitionOrder(current.status, to)) {
    return { status: 409, body: { error: "invalid_transition", message: `「${current.status}」から「${to}」へは変更できません。` } };
  }
  const receiptV = shop.validateReceiptRequest(body);
  if (!receiptV.ok) return { status: 422, body: { error: "validation", messages: receiptV.errors } };
  const patch = { status: to, updatedAt: now() };
  if (to === "preparing" && !current.preparingAt) patch.preparingAt = now();
  if (to === "ready") {
    patch.readyAt = now();
    patch.readyLineIndexes = (Array.isArray(current.items) ? current.items : []).map((_, i) => i);
  }
  if (to === "served") {
    patch.servedAt = now();
    patch.readyLineIndexes = (Array.isArray(current.items) ? current.items : []).map((_, i) => i);
    patch.servedLineIndexes = (Array.isArray(current.items) ? current.items : []).map((_, i) => i);
  }
  if (to === "paid") {
    patch.paymentMethod = shop.PAYMENT_METHODS.includes(body.paymentMethod) ? body.paymentMethod : "cash";
    patch.paidAt = now();
    patch.paidDate = shop.todayJst();
    const shaped = orderShape(orderId, snap.data());
    const checkout = await recordCheckout(db, siteId, {
      seatId: shaped.seatId, seatName: shaped.seatName, orders: [shaped],
      paymentMethod: patch.paymentMethod, receipt: receiptV.value,
    });
    patch.checkoutId = checkout.id;
    patch.receiptNo = checkout.receiptNo;
    patch.receipt = receiptV.value;
  }
  await ref.update(patch);
  const after = await ref.get();
  const shapedAfter = orderShape(orderId, after.data());
  if (to === "cancelled") {
    // キャンセルされた注文の仮押印は確定しない
    await stampStore.expireProvisional(db, siteId, { orderId }).catch(() => {});
  }
  if (to === "paid" && shapedAfter.stampCustomerId) {
    const settings = await getSettings(db, siteId);
    // 注文時の仮押印を確定し、会計トリガー分を足す
    const confirmed = await confirmStampForOrders(db, siteId, settings, [shapedAfter]);
    const awarded = await awardStampTriggers(db, siteId, settings, shapedAfter.stampCustomerId,
      checkoutStampEvents(settings, patch.checkoutId, shapedAfter.total));
    const stampResult = mergeStampResults(confirmed, awarded);
    if (stampResult) shapedAfter.stamp = stampResult;
  }
  return { status: 200, body: shapedAfter };
}

// 席単位の会計: その席の未会計注文（追加注文含む）をまとめて paid にする。
// seatId が null の場合はテイクアウト等のまとまり。旧注文（seatIdなし・卓番のみ）も拾う。
// その席の未会計注文（追加注文含む）。旧注文（seatIdなし・卓番のみ）も拾う。
async function openSeatOrders(db, siteId, seatId) {
  const snap = await db.collection(`sites/${siteId}/orders`).get();
  const legacyTable = seatId && /^t(\d+)$/.test(seatId) ? parseInt(seatId.slice(1), 10) : null;
  return snap.docs.filter(d => {
    const o = d.data();
    if (!shop.OPEN_ORDER_STATUSES.includes(o.status)) return false;
    if (seatId) return o.seatId === seatId || (!o.seatId && legacyTable !== null && o.table === legacyTable);
    return !o.seatId && !o.table;
  }).map(d => orderShape(d.id, d.data()));
}

async function paySeatOrders(db, siteId, body, siteName) {
  const b = body || {};
  const seatId = typeof b.seatId === "string" && b.seatId ? b.seatId : null;
  const paymentMethod = shop.PAYMENT_METHODS.includes(b.paymentMethod) ? b.paymentMethod : "cash";
  const receiptV = shop.validateReceiptRequest(b);
  if (!receiptV.ok) return { status: 422, body: { error: "validation", messages: receiptV.errors } };
  let orders = await openSeatOrders(db, siteId, seatId);
  // カード決済の確定時は、決済対象だった注文だけを会計済みにする
  // （決済中に追加された注文まで無料で会計済みにしないため）。
  if (Array.isArray(b.orderIds) && b.orderIds.length) {
    const ids = new Set(b.orderIds);
    orders = orders.filter(o => ids.has(o.id));
  }
  const realOrders = orders.filter(o => !o.test);
  const targets = realOrders.length ? realOrders : orders;
  if (!targets.length) return { status: 409, body: { error: "no_open_orders", message: "その席に未会計の注文はありません。" } };
  const seatName = orders.find(o => o.seatName)?.seatName || null;
  // 会計記録を先に作り、注文に会計ID・レシート番号・領収書希望を刻む。
  // 現金でもカードでも流れは同じ: お客さん画面にレシート表示＋レジ側でも印刷できる。
  const checkout = await recordCheckout(db, siteId, { seatId, seatName, orders: targets, paymentMethod, receipt: receiptV.value });
  const batch = db.batch();
  for (const d of targets) {
    batch.update(db.doc(`sites/${siteId}/orders/${d.id}`), { status: "paid", paymentMethod, paidAt: now(), paidDate: shop.todayJst(), updatedAt: now(), checkoutId: checkout.id, receiptNo: checkout.receiptNo, receipt: receiptV.value });
  }
  await batch.commit();
  // 会計でその来店は終わり。来店お楽しみを閉じて、次のお客さんがまた引けるようにする。
  await closeVisitFunForSeat(db, siteId, seatId);
  // スタンプ: 会計トリガー。お客さんはモバイル注文に紐付いた控えから拾う
  // （POS直接会計で控えが無い場合は押せない。店頭QR等で押してもらう）。
  let stampResult = null;
  const stampCustomerId = targets.every(o => o.test) ? null : (targets.find(o => o.stampCustomerId) || {}).stampCustomerId
    || await stampStore.customerIdFromCreds(db, siteId, b).catch(() => null);
  {
    const settings = await getSettings(db, siteId);
    // 注文時の仮押印は、この会計が済んだ時点で確定する
    const confirmed = await confirmStampForOrders(db, siteId, settings, targets);
    const awarded = stampCustomerId
      ? await awardStampTriggers(db, siteId, settings, stampCustomerId,
        checkoutStampEvents(settings, checkout.id, checkout.total))
      : null;
    stampResult = mergeStampResults(confirmed, awarded);
  }
  const paidAt = new Date().toISOString();
  return { status: 200, body: {
    ok: true, seatId, seatName, paidOrders: targets.length, total: checkout.total, paymentMethod,
    checkoutId: checkout.id, receiptNo: checkout.receiptNo,
    ...(stampResult ? { stamp: stampResult } : {}),
    receiptData: shop.buildReceipt({ siteName, seatName, orders: targets, paymentMethod, paidAt, checkoutId: checkout.id, receipt: receiptV.value }),
  } };
}

// お客さん画面用: その席の未会計注文の状況と、直近の会計レシート。
// レシートは会計後3時間以内の直近分だけ返す（過去の他人の分が無制限に見えないように）。
async function seatStatus(db, siteId, settings, seatId, siteName) {
  const seat = shop.resolveSeat(settings, seatId);
  if (!seat) return { status: 422, body: { error: "validation", messages: ["その席は登録されていません。席のQRコードから開き直してください。"] } };
  const snap = await db.collection(`sites/${siteId}/orders`).where("seatId", "==", seat.id).get();
  const orders = snap.docs.map(d => orderShape(d.id, d.data()));
  const open = orders.filter(o => shop.OPEN_ORDER_STATUSES.includes(o.status))
    .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
  const cutoff = Date.now() - 3 * 3600 * 1000;
  const recentPaid = orders.filter(o => o.status === "paid" && o.paidAt && Date.parse(o.paidAt) > cutoff)
    .sort((a, b) => String(b.paidAt).localeCompare(String(a.paidAt)));
  let lastReceipt = null;
  if (recentPaid.length) {
    const checkoutId = recentPaid[0].checkoutId;
    const group = checkoutId ? recentPaid.filter(o => o.checkoutId === checkoutId) : [recentPaid[0]];
    lastReceipt = shop.buildReceipt({
      siteName, seatName: seat.name, orders: group,
      paymentMethod: group[0].paymentMethod, paidAt: group[0].paidAt,
      checkoutId: checkoutId || group[0].id, receipt: group[0].receipt || null,
    });
  }
  // 注文履歴用: 未会計分＋直近3時間以内の会計済み分（レシートと同じ範囲）。
  // 他の席の注文は seatId で絞っているので混ざらない。
  const paid = [...recentPaid].sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
  // 来店お楽しみ（引いた分）も履歴に出す。回し忘れガチャ・クーポンをここから使えるように。
  const visitFun = await activeVisitFun(db, siteId, seat.id);
  const callSnap = await db.collection(`sites/${siteId}/staffCalls`)
    .where("seatId", "==", seat.id).get();
  const staffCalls = callSnap.docs.map(d => staffCallShape(d.id, d.data()))
    .filter(c => c.status === "open" && !c.test)
    .map(c => ({ id: c.id, kindId: c.kindId, label: c.label, createdAt: c.createdAt }));
  return { status: 200, body: {
    seatId: seat.id, seatName: seat.name, visitFun, staffCalls,
    openOrders: open.map(o => ({ id: o.id, status: o.status, items: o.items, total: o.total, lottery: o.lottery, coupons: o.coupons, readyLineIndexes: o.readyLineIndexes, servedLineIndexes: o.servedLineIndexes, createdAt: o.createdAt })),
    openTotal: open.reduce((sum, o) => sum + (o.total || 0), 0),
    paidOrders: paid.map(o => ({ id: o.id, status: o.status, items: o.items, total: o.total, lottery: o.lottery, coupons: o.coupons, createdAt: o.createdAt, paidAt: o.paidAt, paymentMethod: o.paymentMethod })),
    paidTotal: paid.reduce((sum, o) => sum + (o.total || 0), 0),
    lastReceipt,
  } };
}

// 予約作成。席数はトランザクション内で数えてから入れる（同時予約で溢れないように）。
async function createReservation(db, siteId, settings, body, { smsAuthRequired = false } = {}) {
  const v = shop.validateReservation(body, settings);
  if (!v.ok) return { status: 422, body: { error: "validation", messages: v.errors } };
  // SMS認証が有効な店では、認証コードの確認が済んだ予約だけ受け付ける。
  let verificationRef = null;
  if (smsAuthRequired) {
    const checked = await checkSmsVerification(db, siteId, v.value.phone, body && body.smsVerificationId, body && body.smsCode);
    if (!checked.ok) return { status: checked.status, body: { error: checked.error, message: checked.message } };
    verificationRef = checked.ref;
  }
  // スタンプの控えが合う時だけ予約に紐付ける（来店時トリガー用）
  const stampCustomerId = await stampStore.customerIdFromCreds(db, siteId, body).catch(() => null);
  const col = db.collection(`sites/${siteId}/reservations`);
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(col.where("date", "==", v.value.date));
    // 枠（何時〜何時）ごとに人数を数える。endTime の無い旧予約は開始時刻で同じ枠に入れる。
    const win = shop.resolveReservationWindows(settings)
      .find(w => w.from === v.value.time && (!v.value.endTime || w.to === v.value.endTime));
    const sameSlot = snap.docs.map(d => d.data())
      .filter(r => win ? shop.reservationInWindow(r, win) : r.time === v.value.time);
    // 同じ電話・同じ日時の二重予約を止める
    if (sameSlot.some(r => r.phone === v.value.phone && r.status !== "cancelled")) {
      return { status: 409, body: { error: "duplicate_reservation", message: "同じ電話番号で同じ時間のご予約が既にあります。" } };
    }
    // 担当指名の空き。担当1人は同じ枠で1組まで。指名なし（1名）は空いている担当へ割り当て、
    // 全員埋まっていたら受け付けない（席が空いていても施術できる人がいないため）。
    const members = shop.resolveStaffMembers(settings);
    if (members.length) {
      const bookedStaffIds = new Set(sameSlot
        .filter(r => r.status === "booked" || r.status === "arrived")
        .map(r => r.staffId).filter(Boolean));
      if (v.value.staffId) {
        if (bookedStaffIds.has(v.value.staffId)) {
          return { status: 409, body: { error: "staff_full", message: `${v.value.staffName}はその時間帯は埋まっています。別の時間か、別の担当をお選びください。` } };
        }
      } else if (v.value.partySize === 1) {
        const free = members.find(m => !bookedStaffIds.has(m.id));
        if (!free) {
          return { status: 409, body: { error: "staff_full", message: "その時間帯は担当が全員埋まっています。別の時間をお選びください。" } };
        }
        v.value.staffId = free.id;
        v.value.staffName = free.name;
        v.value.staffAssigned = true; // 指名なしで割り当てられた分（表示で区別できるように）
      }
    }
    if (shop.seatsRemaining(sameSlot, win ? win.seats : settings.seatsPerSlot) < v.value.partySize) {
      return { status: 409, body: { error: "slot_full", message: "その時間帯は満席です。別の時間をお選びください。" } };
    }
    const ref = col.doc();
    tx.set(ref, { ...v.value, status: "booked", smsVerified: !!verificationRef, stampCustomerId, createdAt: now(), updatedAt: now() });
    if (verificationRef) tx.update(verificationRef, { status: "used", usedAt: now(), reservationId: ref.id });
    return { status: 201, body: { id: ref.id, ...v.value, status: "booked", smsVerified: !!verificationRef } };
  });
  if (result.status === 201) {
    // 予約クーポン（timing=booked は仮発行。来店で確定）
    if (stampCustomerId) {
      try {
        const features = await stampStore.featuresFor(db, siteId, settings);
        const issuedCoupons = await stampStore.issueReservationCoupons(db, siteId, settings, features,
          { customerId: stampCustomerId, reservationId: result.body.id,
            timing: "booked", reservationDate: result.body.date });
        if (issuedCoupons.length) result.body.issuedCoupons = issuedCoupons;
      } catch (e) { console.error("reservation coupon failed", e && e.message); }
    }
    const t = stampLib.resolveStampTriggers(settings && settings.stampTriggers);
    if (t.reservation && t.reservationTiming === "booked") {
      if (stampCustomerId) {
        // 予約時は仮押印。来店（arrived）で確定する。キャンセル・無断欠席は確定しない。
        const stampResult = await awardStampTriggers(db, siteId, settings, stampCustomerId,
          [{ trigger: "reservation", eventId: result.body.id, count: 1,
            provisional: true, reservationId: result.body.id, expiresDate: result.body.date }]);
        if (stampResult) result.body.stamp = stampResult;
      }
    }
  }
  return result;
}

async function listReservations(db, siteId, { date, from, to, dates, all } = {}) {
  let q = db.collection(`sites/${siteId}/reservations`);
  if (date) q = q.where("date", "==", date);
  const snap = await q.get();
  let list = snap.docs.map(d => reservationShape(d.id, d.data()));
  if (!date && (from || to)) {
    list = list.filter(r => (!from || r.date >= from) && (!to || r.date <= to));
  }
  const selected = shop.normalizeSelectedDates(dates);
  if (selected.length) list = list.filter(r => selected.includes(r.date));
  list.sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  // 顧客台帳用（all）: 全期間を新しい順に、直近1000件まで
  if (all) return list.reverse().slice(0, 1000);
  return list.slice(0, 500);
}

async function updateReservation(db, siteId, reservationId, body) {
  const ref = db.doc(`sites/${siteId}/reservations/${reservationId}`);
  const snap = await ref.get();
  if (!snap.exists) return { status: 404, body: { error: "reservation_not_found", message: "予約が見つかりません。" } };
  const to = body && body.status;
  const patch = { updatedAt: now() };
  // テーブル割当（seatId）: 登録席のどれか、または null で未割当に戻す。
  // 席名は控えとして一緒に残す（席を消しても予約側で分かるように）。
  if (body && body.seatId !== undefined) {
    if (body.seatId === null || body.seatId === "") { patch.seatId = null; patch.seatName = null; }
    else {
      const seat = shop.findSeat(await getSettings(db, siteId), body.seatId);
      if (!seat) return { status: 422, body: { error: "validation", messages: ["割当先の席（seatId）が見つかりません。"] } };
      patch.seatId = seat.id; patch.seatName = seat.name;
    }
  }
  if (to !== undefined) {
    if (!shop.RESERVATION_STATUSES.includes(to)) return { status: 422, body: { error: "validation", messages: [`status は ${shop.RESERVATION_STATUSES.join(" / ")} のどれかで送ってください。`] } };
    if (!shop.canTransitionReservation(snap.data().status, to)) {
      return { status: 409, body: { error: "invalid_transition", message: `「${snap.data().status}」から「${to}」へは変更できません。` } };
    }
    patch.status = to;
  } else if (patch.seatId === undefined) {
    return { status: 422, body: { error: "validation", messages: [`status は ${shop.RESERVATION_STATUSES.join(" / ")} のどれかで送ってください。`] } };
  }
  await ref.update(patch);
  const after = await ref.get();
  const shaped = reservationShape(reservationId, after.data());
  if (to === "cancelled") {
    await stampStore.expireProvisional(db, siteId, { reservationId }).catch(() => {});
    await stampStore.expireReservationCoupons(db, siteId, reservationId).catch(() => {});
  }
  if (to === "arrived" && after.data().stampCustomerId) {
    // 予約クーポン: 仮発行分の確定＋来店発行分（timing=arrived）
    try {
      const settings = await getSettings(db, siteId);
      const features = await stampStore.featuresFor(db, siteId, settings);
      const confirmedCoupons = await stampStore.confirmReservationCoupons(db, siteId, reservationId);
      const issuedCoupons = await stampStore.issueReservationCoupons(db, siteId, settings, features,
        { customerId: after.data().stampCustomerId, reservationId,
          timing: "arrived", reservationDate: after.data().date });
      if (confirmedCoupons || issuedCoupons.length) {
        shaped.coupons = { confirmed: confirmedCoupons, issued: issuedCoupons };
      }
    } catch (e) { console.error("reservation coupon failed", e && e.message); }
  }
  if (to === "arrived" && after.data().stampCustomerId) {
    const settings = await getSettings(db, siteId);
    const t = stampLib.resolveStampTriggers(settings.stampTriggers);
    if (t.reservation && t.reservationTiming === "arrived") {
      // 来店時に押して、その場で確定
      const stampResult = await awardStampTriggers(db, siteId, settings, after.data().stampCustomerId,
        [{ trigger: "reservation", eventId: reservationId, count: 1 }]);
      if (stampResult) shaped.stamp = stampResult;
    } else if (t.reservation && t.reservationTiming === "booked") {
      // 予約時の仮押印を来店で確定する
      try {
        const features = await stampStore.featuresFor(db, siteId, settings);
        if (features.stamp) {
          const confirmed = await stampStore.confirmProvisional(db, siteId, settings, features,
            { customerId: after.data().stampCustomerId, reservationId });
          if (confirmed.confirmed) shaped.stamp = confirmed;
        }
      } catch (e) { console.error("stamp confirm failed", e && e.message); }
    }
  }
  return { status: 200, body: shaped };
}

// ---- 予約のSMS認証（一通8円・デポジット式）----
// 残高は shopSettings/current の smsDepositBalance、増減の記録は smsLedger、
// 認証コードの控え（ハッシュのみ）は smsVerifications。どちらも Functions 経由のみ。
function smsLedgerShape(id, d) {
  return { id, kind: d.kind || "", amount: d.amount || 0, balanceAfter: d.balanceAfter ?? null,
    note: d.note || "", createdAt: iso(d.createdAt) };
}
async function listSmsLedger(db, siteId, limit = 20) {
  const snap = await db.collection(`sites/${siteId}/smsLedger`).get();
  return snap.docs.map(d => smsLedgerShape(d.id, d.data()))
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || ""))).slice(0, limit);
}
// デポジット入金（Stripe決済完了時に webhook から呼ぶ）。sessionId で冪等にする。
async function creditSmsDeposit(db, siteId, amount, sessionId) {
  const settingsRef = db.doc(`sites/${siteId}/shopSettings/current`);
  const ledgerRef = db.doc(`sites/${siteId}/smsLedger/deposit_${sessionId}`);
  return db.runTransaction(async (tx) => {
    const [settingsSnap, ledgerSnap] = await Promise.all([tx.get(settingsRef), tx.get(ledgerRef)]);
    if (ledgerSnap.exists) return { credited: false, duplicate: true };
    const balance = smsAuth.smsBalance(settingsSnap.exists ? settingsSnap.data() : null) + amount;
    tx.set(settingsRef, { smsDepositBalance: balance, updatedAt: now() }, { merge: true });
    tx.set(ledgerRef, { kind: "deposit", amount, balanceAfter: balance, note: "デポジット入金", createdAt: now() });
    return { credited: true, balance };
  });
}
// 認証コード発行の予約: 残高から8円引いて控えを作る。送信に失敗したら refundSmsCode で戻す。
async function reserveSmsCode(db, siteId, phone) {
  const settingsRef = db.doc(`sites/${siteId}/shopSettings/current`);
  const verifications = db.collection(`sites/${siteId}/smsVerifications`);
  const recent = await verifications.where("phone", "==", phone).get();
  const lastSentMs = recent.docs.reduce((max, d) => Math.max(max, d.data().sentAtMs || 0), 0);
  if (Date.now() - lastSentMs < smsAuth.SMS_RESEND_COOLDOWN_MS) {
    return { ok: false, status: 429, error: "sms_cooldown", message: "認証コードは続けて送れません。少し待ってからもう一度お試しください。" };
  }
  const code = smsAuth.generateSmsCode();
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(settingsRef);
    const balance = smsAuth.smsBalance(snap.exists ? snap.data() : null);
    if (balance < smsAuth.SMS_AUTH_PRICE_YEN) {
      return { ok: false, status: 409, error: "sms_balance_insufficient", message: "お店のSMS認証の残高が不足しています。お店へ直接ご連絡ください。" };
    }
    const after = balance - smsAuth.SMS_AUTH_PRICE_YEN;
    const ref = verifications.doc();
    tx.set(settingsRef, { smsDepositBalance: after, updatedAt: now() }, { merge: true });
    tx.set(db.doc(`sites/${siteId}/smsLedger/${ref.id}`), {
      kind: "send", amount: -smsAuth.SMS_AUTH_PRICE_YEN, balanceAfter: after, note: "認証コード送信", createdAt: now(),
    });
    tx.set(ref, {
      phone, codeHash: smsAuth.hashSmsCode(siteId, phone, code), status: "sent", attempts: 0,
      sentAtMs: Date.now(), expiresAtMs: Date.now() + smsAuth.SMS_CODE_TTL_MS, createdAt: now(),
    });
    return { ok: true, verificationId: ref.id, balance: after };
  });
  return result.ok ? { ...result, code } : result;
}
async function refundSmsCode(db, siteId, verificationId) {
  const settingsRef = db.doc(`sites/${siteId}/shopSettings/current`);
  const verificationRef = db.doc(`sites/${siteId}/smsVerifications/${verificationId}`);
  await db.runTransaction(async (tx) => {
    const [settingsSnap, verificationSnap] = await Promise.all([tx.get(settingsRef), tx.get(verificationRef)]);
    if (!verificationSnap.exists || verificationSnap.data().status !== "sent") return;
    const balance = smsAuth.smsBalance(settingsSnap.exists ? settingsSnap.data() : null) + smsAuth.SMS_AUTH_PRICE_YEN;
    tx.set(settingsRef, { smsDepositBalance: balance, updatedAt: now() }, { merge: true });
    tx.set(db.doc(`sites/${siteId}/smsLedger/refund_${verificationId}`), {
      kind: "refund", amount: smsAuth.SMS_AUTH_PRICE_YEN, balanceAfter: balance, note: "送信失敗のため返金", createdAt: now(),
    });
    tx.update(verificationRef, { status: "send_failed" });
  });
}
// 予約時のコード確認。間違いは試行回数を数え、上限で無効にする。
async function checkSmsVerification(db, siteId, phone, verificationId, code) {
  const fail = (status, error, message) => ({ ok: false, status, error, message });
  if (typeof verificationId !== "string" || !verificationId || typeof code !== "string" || !code) {
    return fail(422, "sms_code_required", "SMS認証コードを入力してください。");
  }
  const ref = db.doc(`sites/${siteId}/smsVerifications/${verificationId}`);
  const snap = await ref.get();
  if (!snap.exists) return fail(422, "sms_code_invalid", "認証コードが正しくありません。もう一度お試しください。");
  const d = snap.data();
  if (d.phone !== phone) return fail(422, "sms_code_invalid", "認証コードを送った電話番号と違います。");
  if (d.status !== "sent") return fail(422, "sms_code_invalid", "この認証コードは使えません。もう一度コードを送ってください。");
  if (Date.now() > (d.expiresAtMs || 0)) return fail(422, "sms_code_expired", "認証コードの有効期限が切れました。もう一度コードを送ってください。");
  if ((d.attempts || 0) >= smsAuth.SMS_CODE_MAX_ATTEMPTS) {
    return fail(429, "sms_code_locked", "認証コードの入力回数が上限に達しました。もう一度コードを送ってください。");
  }
  if (!smsAuth.smsCodeMatches(siteId, phone, code, d.codeHash)) {
    await ref.update({ attempts: (d.attempts || 0) + 1 });
    return fail(422, "sms_code_invalid", "認証コードが正しくありません。もう一度お試しください。");
  }
  return { ok: true, ref };
}

// 分析のベース集計。期間は range（today/week/month）・from/to・date（その日だけ）で指定。
// 売上は会計日、注文件数は注文日、予約は予約日ベース。名前・連絡先は含めない。
// 従来の summary の形（date / sales / paidOrders / ordersToday 等）もそのまま返す。
async function summary(db, siteId, query) {
  const q = typeof query === "string" ? { date: query } : (query || {});
  const period = shop.analyticsPeriod(q);
  const ordersCol = db.collection(`sites/${siteId}/orders`);
  const [paidSnap, orderSnap, reservationSnap] = await Promise.all([
    ordersCol.where("paidDate", ">=", period.from).where("paidDate", "<=", period.to).get(),
    ordersCol.where("orderDate", ">=", period.from).where("orderDate", "<=", period.to).get(),
    db.collection(`sites/${siteId}/reservations`).where("date", ">=", period.from).where("date", "<=", period.to).get(),
  ]);
  const a = shop.summarizeAnalytics({
    // テスト注文は売上・注文件数に入れない
    paidOrders: paidSnap.docs.map(x => orderShape(x.id, x.data())).filter(o => !o.test),
    orders: orderSnap.docs.map(x => orderShape(x.id, x.data())).filter(o => !o.test),
    reservations: reservationSnap.docs.map(x => reservationShape(x.id, x.data())),
    from: period.from, to: period.to,
  });
  return {
    ...a,
    range: period.range,
    date: period.to,
    ordersToday: a.orders,
    // 従来形: 支払い方法別の売上額だけの対応表も残す（新しい形は byPaymentMethodDetail）
    byPaymentMethod: Object.fromEntries(Object.entries(a.byPaymentMethod).map(([m, v]) => [m, v.sales])),
    byPaymentMethodDetail: a.byPaymentMethod,
  };
}

// ---- 連結アカウント webhook 用 ----
// account.updated は metadata を持たないので、連携アカウントIDからサイトを引く。
// shopSettings は sites/{siteId}/shopSettings/current の形なので collectionGroup で探す
// （firestore.indexes.json の connectAccountId コレクショングループ索引が必要）。
async function findSiteIdsByConnectAccount(db, accountId) {
  if (!accountId) return [];
  const snap = await db.collectionGroup("shopSettings")
    .where("connectAccountId", "==", accountId).limit(5).get();
  return snap.docs.map(d => d.ref.parent.parent && d.ref.parent.parent.id).filter(Boolean);
}

// webhook の冪等処理: 同じイベントを二度処理しないための受付記録。
// 戻り値 "claimed"（今回処理する）/ "done"（処理済み）/ "processing"（他が処理中）。
async function claimStripeEvent(db, siteId, eventId, type) {
  const ref = db.doc(`sites/${siteId}/stripeConnectEvents/${eventId}`);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) return snap.data().status === "done" ? "done" : "processing";
    tx.set(ref, { type: type || null, status: "processing", receivedAt: now() });
    return "claimed";
  });
}
async function finishStripeEvent(db, siteId, eventId, result) {
  await db.doc(`sites/${siteId}/stripeConnectEvents/${eventId}`)
    .set({ status: "done", result: result || null, finishedAt: now() }, { merge: true });
}
// 処理に失敗したら受付記録を消し、Stripe の再送で改めて処理できるようにする。
async function releaseStripeEvent(db, siteId, eventId) {
  await db.doc(`sites/${siteId}/stripeConnectEvents/${eventId}`).delete();
}

// ---- Square対面決済（POSからSquare POSアプリへリンク）----
// 開始時に支払い記録を作り、コールバックで戻ってきたら一度だけ確定に使う
// （同じ結果の再送・使い回しで二重に会計済みにしない）。
async function createSquarePayment(db, siteId, { seatId, orderIds, total }) {
  const ref = db.collection(`sites/${siteId}/squarePayments`).doc();
  await ref.set({
    seatId: seatId || null, orderIds: orderIds || [], total,
    status: "pending", createdAt: now(),
  });
  return { id: ref.id };
}
async function getSquarePayment(db, siteId, paymentId) {
  const snap = await db.doc(`sites/${siteId}/squarePayments/${paymentId}`).get();
  return snap.exists ? { id: snap.id, ...snap.data() } : null;
}
// pending の時だけ確定権を取る。戻り値 "claimed" / "done" / null（無い）
async function claimSquarePayment(db, siteId, paymentId, patch) {
  const ref = db.doc(`sites/${siteId}/squarePayments/${paymentId}`);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    if (snap.data().status !== "pending") return "done";
    tx.set(ref, { status: "processing", ...(patch || {}) }, { merge: true });
    return "claimed";
  });
}
async function finishSquarePayment(db, siteId, paymentId, status, patch) {
  await db.doc(`sites/${siteId}/squarePayments/${paymentId}`)
    .set({ status, ...(patch || {}), finishedAt: now() }, { merge: true });
}

module.exports = {
  settingsShape, itemShape, orderShape, reservationShape, visitFunShape,
  getSite, getSettings, updateSettings,
  findSiteIdsByConnectAccount, claimStripeEvent, finishStripeEvent, releaseStripeEvent,
  createSquarePayment, getSquarePayment, claimSquarePayment, finishSquarePayment,
  listItems, createItem, updateItem, deleteItem,
  createOrder, listOrders, updateOrder, paySeatOrders, openSeatOrders, seatStatus, recordCheckout, revealGacha,
  staffCallShape, createStaffCall, listStaffCalls, updateStaffCall,
  activeVisitFun, visitFunStatus, claimVisitFun, revealVisitGacha, closeVisitFunForSeat, listVisitFun,
  orderStampEvents, checkoutStampEvents,
  createReservation, listReservations, updateReservation, summary,
  listSmsLedger, creditSmsDeposit, reserveSmsCode, refundSmsCode, checkSmsVerification,
};
