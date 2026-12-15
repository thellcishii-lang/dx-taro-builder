// スタンプ＋プッシュ通知の Firestore 読み書き。
// データ（すべてサイト単位。将来push-taroへくっつけられるよう独立に持つ）:
//   sites/{siteId}/stampPrivate/current   店の秘密鍵（コード署名用。外に出さない）
//   sites/{siteId}/stampCustomers/{id}    匿名のお客さん（トークンのハッシュのみ）
//   sites/{siteId}/stamps/{id}            押されたスタンプ（trigger・種類・日付つき）
 //   sites/{siteId}/stampEvents/{id}       押印イベント（注文・予約・会計ごとの冪等キー）
//   sites/{siteId}/stampCoupons/{id}      達成クーポン（フルセット。消し込み管理）
//   sites/{siteId}/pushSubscriptions/{id} プッシュ購読（endpointのハッシュがID）
//   sites/{siteId}/pushMessages/{id}      送信履歴
// お客さんの個人情報は持たない。AI窓口・店側画面には人数と履歴だけ出し、
// 購読先（endpoint）やトークンは出さない。
const admin = require("firebase-admin");
const stamp = require("./stamp");
const shop = require("./shop");
const push = require("./push");

function iso(v) { return v && v.toDate ? v.toDate().toISOString() : null; }
function now() { return admin.firestore.FieldValue.serverTimestamp(); }

// ---- 店の秘密鍵とQRコード ----
async function getOrCreateSecret(db, siteId) {
  const ref = db.doc(`sites/${siteId}/stampPrivate/current`);
  const snap = await ref.get();
  if (snap.exists && snap.data().secret) return snap.data().secret;
  const secret = stamp.newSecret();
  await ref.set({ secret, createdAt: now(), updatedAt: now() }, { merge: true });
  return secret;
}
async function rotateSecret(db, siteId) {
  const secret = stamp.newSecret();
  await db.doc(`sites/${siteId}/stampPrivate/current`)
    .set({ secret, rotatedAt: now(), updatedAt: now() }, { merge: true });
  return secret;
}
// 店側画面・印刷用に出すコード（印刷用と、その日だけのその場用）
async function stampCodes(db, siteId, today = shop.todayJst()) {
  const secret = await getOrCreateSecret(db, siteId);
  return {
    printCode: stamp.signCode(secret, siteId, "print"),
    dailyCode: stamp.signCode(secret, siteId, "daily", today),
    dailyDate: today,
  };
}

// ---- お客さん（匿名） ----
async function findCustomer(db, siteId, customerId, token) {
  if (!stamp.isCustomerId(customerId) || !token) return null;
  const snap = await db.doc(`sites/${siteId}/stampCustomers/${customerId}`).get();
  if (!snap.exists) return null;
  if (!stamp.tokenMatches(token, snap.data().tokenHash)) return null;
  return { id: customerId, ...snap.data() };
}
// 有効な控えがあればそれを、無ければ新規発行する（新規の時だけ token を返す）
async function ensureCustomer(db, siteId, customerId, token) {
  const found = await findCustomer(db, siteId, customerId, token);
  if (found) return { customer: found, issued: null };
  const creds = stamp.newCustomer();
  await db.doc(`sites/${siteId}/stampCustomers/${creds.customerId}`).set({
    tokenHash: stamp.hashToken(creds.token),
    stampCount: 0,
    createdAt: now(), updatedAt: now(),
  });
  return { customer: { id: creds.customerId, stampCount: 0 }, issued: creds };
}

function couponShape(id, d, today) {
  return {
    id, code: d.code, text: d.text,
    status: stamp.couponState(d, today),
    issuedDate: d.issuedDate || null, validUntil: d.validUntil || null,
    usedAt: iso(d.usedAt), createdAt: iso(d.createdAt),
  };
}
// お客さん画面に出す状態（スタンプ帳・クーポン・進み具合）
async function customerState(db, siteId, settings, customerId, today = shop.todayJst()) {
  const s = stamp.resolveStampSettings(settings);
  const [stampsSnap, couponsSnap] = await Promise.all([
    db.collection(`sites/${siteId}/stamps`).where("customerId", "==", customerId).get(),
    db.collection(`sites/${siteId}/stampCoupons`).where("customerId", "==", customerId).get(),
  ]);
  const stamps = stampsSnap.docs.map(d => {
    const v = d.data();
    // 仮押印は会計（予約は来店）で確定。日付が変わった仮押印は確定しない（期限切れ扱い）。
    let status = v.status || "confirmed"; // 旧データは確定扱い
    if (status === "provisional" && (v.expiresDate || v.date) < today) status = "expired";
    return { date: v.date, trigger: v.trigger || "qr", kindId: v.kindId || null, kindLabel: v.kindLabel || null,
      status, createdAt: iso(v.createdAt) };
  }).sort((a, b) => a.date.localeCompare(b.date) || String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
  const coupons = couponsSnap.docs.map(d => couponShape(d.id, d.data(), today))
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  // 数えるのは確定分だけ。仮押印は別枠で出す。
  const confirmed = stamps.filter(x => x.status === "confirmed");
  const provisional = stamps.filter(x => x.status === "provisional");
  const total = confirmed.length;
  const kindCounts = {};
  for (const x of confirmed) if (x.kindId) kindCounts[x.kindId] = (kindCounts[x.kindId] || 0) + 1;
  const kinds = stamp.kindProgress(s.stampDesign, kindCounts);
  return {
    total,
    goal: s.stampGoal,
    goalMode: s.stampGoalMode,
    kindUnit: s.stampKindUnit,
    progress: total % s.stampGoal,
    achievedCount: Math.floor(total / s.stampGoal),
    // 種類コンプリート（制覇）の進み具合
    kindTotal: kinds.total,
    kindCollected: kinds.collected,
    kindMissing: kinds.missing,
    kindRemaining: kinds.remaining,
    kindCompleteCount: kinds.completeCount,
    rewardText: s.stampRewardText,
    stampedToday: confirmed.some(x => x.date === today),
    provisionalCount: provisional.length,
    provisionalKinds: [...new Set(provisional.map(x => x.kindLabel).filter(Boolean))],
    provisionalKindIds: [...new Set(provisional.map(x => x.kindId).filter(Boolean))],
    stamps,
    coupons,
  };
}

// ---- 押印エンジン（トリガー共通）----
// どのトリガーでもここを通る。冪等性: stampEvents/{trigger}_{eventId} が
// 既にあれば二重に押さない（同じ注文・予約・会計で2回押されない）。
// 1日上限（stampDailyLimit）を超えた分は押さず、イベントだけ記録する
// （翌日に同じ注文を再処理しても押されないように）。
const crypto = require("node:crypto");
function eventDocId(trigger, eventId) {
  const hash = crypto.createHash("sha256").update(`${trigger}:${eventId}`).digest("hex").slice(0, 32);
  return `${trigger}_${hash}`;
}
// 確定スタンプでクーポン判定（個数目標・制覇）。仮押印では呼ばない。
function issueCouponsFor(tx, db, siteId, s, tier, customerId, today, before, awardedCount, conquered) {
  const issued = [];
  if (!stamp.tierAllowsCoupon(tier) || !awardedCount) return issued;
  let couponCount = 0;
  if (s.stampGoalMode === "count" || s.stampGoalMode === "both") {
    for (let total = before + 1; total <= before + awardedCount; total++) {
      if (total % s.stampGoal === 0) couponCount += 1;
    }
  }
  if (s.stampGoalMode === "kinds" || s.stampGoalMode === "both") couponCount += conquered;
  for (let i = 0; i < couponCount; i++) {
    const couponRef = db.collection(`sites/${siteId}/stampCoupons`).doc();
    const coupon = {
      customerId, code: stamp.newCouponCode(), text: s.stampRewardText,
      status: "issued", issuedDate: today,
      validUntil: shop.shiftDateStr(today, s.stampCouponValidDays),
      usedAt: null, createdAt: now(), updatedAt: now(),
    };
    tx.set(couponRef, coupon);
    issued.push(couponShape(couponRef.id, { ...coupon, createdAt: null }, today));
  }
  return issued;
}
// 仮押印（provisional）: 注文・予約（予約時）で押される分。会計（予約は来店）が
// 済んだ時点で確定に変わる。確定するまで個数・種類・クーポンには数えない。
// 会計されず日付が変わった分・キャンセル分は確定しない。
async function awardStamps(db, siteId, settings, tier, { customerId, trigger, eventId, count = 1, kindId = null,
  provisional = false, orderId = null, seatId = null, reservationId = null, expiresDate = null,
  today = shop.todayJst() }) {
  const s = stamp.resolveStampSettings(settings);
  const wanted = Math.max(0, Math.floor(count) || 0);
  if (!customerId || !wanted) return { awarded: 0, provisional: 0, already: false, capped: false, issuedCoupons: [], conquered: 0 };
  // 押す種類: 商品ごとの指定（kindId）が最優先。次にトリガー指定、無ければ日替わり。
  let kind = null;
  if (kindId) {
    kind = (s.stampDesign.kinds || []).find(k => k.id === kindId) || { id: kindId, label: kindId };
  } else {
    kind = stamp.kindForTrigger(s.stampDesign, s.stampTriggers, trigger, today);
  }
  const eventRef = db.doc(`sites/${siteId}/stampEvents/${eventDocId(trigger, eventId)}`);
  const customerRef = db.doc(`sites/${siteId}/stampCustomers/${customerId}`);
  let awarded = 0; let already = false; let conquered = 0; const issuedCoupons = [];
  await db.runTransaction(async (tx) => {
    const [eventSnap, custSnap, todaySnap] = await Promise.all([
      tx.get(eventRef), tx.get(customerRef),
      tx.get(db.collection(`sites/${siteId}/stamps`)
        .where("customerId", "==", customerId).where("date", "==", today)),
    ]);
    if (eventSnap.exists) { already = true; return; }
    // 旧形式（{customerId}_{日付}）で今日もうQR押印済みなら二重に押さない
    if (trigger === "qr" && todaySnap.docs.some(d => d.id === `${customerId}_${today}`)) { already = true; return; }
    if (!custSnap.exists) { already = true; return; }
    // 1日上限は仮押印＋確定の合計で見る（キャンセルで消えた分は数えない）
    const todayCount = todaySnap.docs.filter(d => (d.data().status || "confirmed") !== "expired").length;
    const room = Math.max(0, s.stampDailyLimit - todayCount);
    awarded = Math.min(wanted, room);
    const cust = custSnap.data();
    const before = Number.isInteger(cust.stampCount) ? cust.stampCount : 0;
    // 種類ごとの通算個数。旧お客さん（控えが無い）はスタンプ実績から数え直す。
    let kindCounts = cust.kindCounts && typeof cust.kindCounts === "object" ? { ...cust.kindCounts } : null;
    if (!kindCounts) {
      kindCounts = {};
      const allSnap = await tx.get(db.collection(`sites/${siteId}/stamps`).where("customerId", "==", customerId));
      for (const d of allSnap.docs) {
        const v = d.data();
        if ((v.status || "confirmed") !== "confirmed") continue;
        if (v.kindId) kindCounts[v.kindId] = (kindCounts[v.kindId] || 0) + 1;
      }
    }
    const completeBefore = stamp.kindProgress(s.stampDesign, kindCounts).completeCount;
    for (let i = 0; i < awarded; i++) {
      const ref = db.doc(`sites/${siteId}/stamps/${customerId}_${today}_${eventDocId(trigger, eventId)}_${i}`);
      tx.set(ref, {
        customerId, date: today, trigger, eventId: String(eventId),
        kindId: kind ? kind.id : null, kindLabel: kind ? kind.label : null,
        status: provisional ? "provisional" : "confirmed",
        orderId: orderId || null, seatId: seatId || null, reservationId: reservationId || null,
        expiresDate: expiresDate || today,
        createdAt: now(),
      });
    }
    if (awarded && !provisional) {
      if (kind) kindCounts[kind.id] = (kindCounts[kind.id] || 0) + awarded;
      const completeAfter = stamp.kindProgress(s.stampDesign, kindCounts).completeCount;
      conquered = Math.max(0, completeAfter - completeBefore);
      tx.set(customerRef, {
        stampCount: before + awarded, kindCounts, lastStampDate: today, updatedAt: now(),
      }, { merge: true });
      issuedCoupons.push(...issueCouponsFor(tx, db, siteId, s, tier, customerId, today, before, awarded, conquered));
    }
    tx.set(eventRef, {
      customerId, trigger, eventId: String(eventId), date: today,
      kindId: kind ? kind.id : null, wanted, awarded,
      provisional: !!provisional, createdAt: now(),
    });
  });
  return { awarded, provisional: provisional ? awarded : 0, already, capped: awarded < wanted, issuedCoupons, conquered,
    kind: kind ? { id: kind.id, label: kind.label } : null };
}
// 仮押印の確定（席の会計完了・予約の来店）。二重確定防止: 仮押印のものだけを
// トランザクション内で読み直して確定に変える。日付が変わった分は確定しない。
async function confirmProvisional(db, siteId, settings, tier, { customerId, orderIds = [], reservationId = null, today = shop.todayJst() }) {
  const s = stamp.resolveStampSettings(settings);
  if (!customerId || (!orderIds.length && !reservationId)) {
    return { confirmed: 0, conquered: 0, issuedCoupons: [], details: [] };
  }
  const snap = await db.collection(`sites/${siteId}/stamps`)
    .where("customerId", "==", customerId).where("status", "==", "provisional").get();
  const orderIdSet = new Set(orderIds);
  const targets = snap.docs.filter(d => {
    const v = d.data();
    if ((v.expiresDate || v.date) < today) return false; // 日付が変わった分は確定しない
    if (reservationId && v.reservationId === reservationId) return true;
    return v.orderId && orderIdSet.has(v.orderId);
  });
  if (!targets.length) return { confirmed: 0, conquered: 0, issuedCoupons: [], details: [] };
  const customerRef = db.doc(`sites/${siteId}/stampCustomers/${customerId}`);
  let confirmed = 0; let conquered = 0; const issuedCoupons = []; const details = [];
  await db.runTransaction(async (tx) => {
    const custSnap = await tx.get(customerRef);
    if (!custSnap.exists) return;
    const cust = custSnap.data();
    const before = Number.isInteger(cust.stampCount) ? cust.stampCount : 0;
    let kindCounts = cust.kindCounts && typeof cust.kindCounts === "object" ? { ...cust.kindCounts } : {};
    const completeBefore = stamp.kindProgress(s.stampDesign, kindCounts).completeCount;
    for (const d of targets) {
      const cur = await tx.get(d.ref || db.doc(`sites/${siteId}/stamps/${d.id}`));
      if (!cur.exists || cur.data().status !== "provisional") continue; // 二重確定防止
      const v = cur.data();
      tx.update(d.ref || db.doc(`sites/${siteId}/stamps/${d.id}`),
        { status: "confirmed", confirmedDate: today, updatedAt: now() });
      confirmed += 1;
      if (v.kindId) kindCounts[v.kindId] = (kindCounts[v.kindId] || 0) + 1;
      details.push({ trigger: v.trigger, kindId: v.kindId || null, kindLabel: v.kindLabel || null });
    }
    if (!confirmed) return;
    const completeAfter = stamp.kindProgress(s.stampDesign, kindCounts).completeCount;
    conquered = Math.max(0, completeAfter - completeBefore);
    tx.set(customerRef, {
      stampCount: before + confirmed, kindCounts, lastStampDate: today, updatedAt: now(),
    }, { merge: true });
    issuedCoupons.push(...issueCouponsFor(tx, db, siteId, s, tier, customerId, today, before, confirmed, conquered));
  });
  return { confirmed, conquered, issuedCoupons, details };
}
// 仮押印の取消（注文・予約のキャンセル）。確定済みは触らない。
async function expireProvisional(db, siteId, { orderId = null, reservationId = null } = {}) {
  if (!orderId && !reservationId) return 0;
  const field = orderId ? "orderId" : "reservationId";
  const value = orderId || reservationId;
  const snap = await db.collection(`sites/${siteId}/stamps`)
    .where(field, "==", value).where("status", "==", "provisional").get();
  let expired = 0;
  for (const d of snap.docs) {
    await (d.ref || db.doc(`sites/${siteId}/stamps/${d.id}`))
      .update({ status: "expired", updatedAt: now() });
    expired += 1;
  }
  return expired;
}
// 段（tier）の解決。注文・予約・会計のフロー側から使う。
async function stampTierFor(db, siteId, settings) {
  const siteSnap = await db.doc(`sites/${siteId}`).get();
  let owner = null;
  if (siteSnap.exists && siteSnap.data().ownerId) {
    const userSnap = await db.doc(`users/${siteSnap.data().ownerId}`).get();
    owner = userSnap.exists ? userSnap.data() : {};
  }
  return stamp.entitledTier(settings, owner);
}
// 注文・予約・会計に付いてきたお客さんの控え（匿名ID＋トークン）を検証する。
// 有効なら customerId、無ければ null（スタンプは押さない。注文自体は止めない）。
async function customerIdFromCreds(db, siteId, body) {
  if (!body) return null;
  const customer = await findCustomer(db, siteId, body.stampCustomerId, body.stampToken);
  return customer ? customer.id : null;
}
// トリガー判定の入口。設定でオンのトリガーだけ、条件を満たした分を押す。
// events: [{ trigger, eventId, count }]（count は金額・対象商品数などで決まる）
async function awardForEvents(db, siteId, settings, customerId, events, today = shop.todayJst()) {
  const s = stamp.resolveStampSettings(settings);
  if (!s.stampEnabled || !customerId || !events.length) return null;
  const tier = await stampTierFor(db, siteId, settings);
  if (!tier) return null;
  let awarded = 0; let provisional = 0; let conquered = 0; const issuedCoupons = []; const details = [];
  for (const ev of events) {
    if (!ev.count) continue;
    const r = await awardStamps(db, siteId, settings, tier, { customerId, today, ...ev });
    awarded += r.awarded;
    provisional += r.provisional || 0;
    conquered += r.conquered || 0;
    issuedCoupons.push(...r.issuedCoupons);
    details.push({ trigger: ev.trigger, awarded: r.awarded, capped: r.capped,
      provisional: r.provisional || 0,
      kindId: r.kind ? r.kind.id : null, kindLabel: r.kind ? r.kind.label : null });
  }
  if (!details.length) return null;
  const state = await customerState(db, siteId, settings, customerId, today).catch(() => null);
  return { awarded, provisional, conquered, issuedCoupons, details, dailyLimit: s.stampDailyLimit,
    provisionalCount: state ? state.provisionalCount : provisional,
    kindRemaining: state ? state.kindRemaining : null,
    kindCompleteCount: state ? state.kindCompleteCount : null,
    kindUnit: s.stampKindUnit, goalMode: s.stampGoalMode };
}

// 店頭QRでスタンプを押す。QRトリガーがオフの店では押せない。
// QRは1日1回まで（写真の使い回しで上限まで一気に押せないように）。
async function claimStamp(db, siteId, settings, tier, input, today = shop.todayJst()) {
  const s = stamp.resolveStampSettings(settings);
  if (!s.stampTriggers.qr) {
    return { status: 409, body: { error: "stamp_qr_off", message: "このお店ではQRコードではスタンプを押していません。下の案内を見てください。" } };
  }
  const secret = await getOrCreateSecret(db, siteId);
  const yesterday = shop.shiftDateStr(today, -1);
  const codeKind = stamp.verifyCode(secret, siteId, input && input.code, today, yesterday);
  if (!codeKind) {
    return { status: 403, body: { error: "stamp_code_invalid", message: "このQRコードは使えません。店頭のQRコードを読み取り直してください。" } };
  }
  const { customer, issued } = await ensureCustomer(db, siteId, input.customerId, input.token);
  const result = await awardStamps(db, siteId, settings, tier, {
    customerId: customer.id, trigger: "qr", eventId: today, count: 1, today,
  });
  const state = await customerState(db, siteId, settings, customer.id, today);
  return {
    status: 200,
    body: {
      ok: true, already: result.already || result.awarded === 0, awarded: result.awarded, codeKind,
      conquered: result.conquered || 0,
      kind: result.kind,
      issuedCoupon: result.issuedCoupons[0] || null,
      ...(issued ? { customerId: issued.customerId, token: issued.token } : { customerId: customer.id }),
      state,
    },
  };
}

// ---- クーポンの消し込み（店側） ----
async function redeemCoupon(db, siteId, rawCode, today = shop.todayJst()) {
  const code = stamp.normalizeCouponCode(rawCode);
  if (!code) return { status: 422, body: { error: "validation", messages: ["クーポンコードを正しく入れてください（例: ABCD-2345）。"] } };
  const snap = await db.collection(`sites/${siteId}/stampCoupons`).where("code", "==", code).limit(1).get();
  if (snap.empty) return { status: 404, body: { error: "coupon_not_found", message: "そのクーポンは見つかりません。" } };
  const ref = snap.docs[0].ref;
  let result = null;
  await db.runTransaction(async (tx) => {
    const cur = await tx.get(ref);
    const d = cur.data();
    const state = stamp.couponState(d, today);
    if (state === "used") { result = { status: 409, body: { error: "coupon_used", message: "このクーポンは使用済みです。", coupon: couponShape(ref.id, d, today) } }; return; }
    if (state === "expired") { result = { status: 409, body: { error: "coupon_expired", message: "このクーポンは期限切れです。", coupon: couponShape(ref.id, d, today) } }; return; }
    tx.update(ref, { status: "used", usedAt: now(), updatedAt: now() });
    result = { status: 200, body: { ok: true, coupon: { ...couponShape(ref.id, d, today), status: "used" } } };
  });
  return result;
}
async function listCoupons(db, siteId, today = shop.todayJst(), limit = 100) {
  const snap = await db.collection(`sites/${siteId}/stampCoupons`).get();
  return snap.docs.map(d => couponShape(d.id, d.data(), today))
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
    .slice(0, limit);
}

// ---- プッシュ購読 ----
async function saveSubscription(db, siteId, customerId, subscription) {
  const id = stamp.subscriptionId(subscription.endpoint);
  await db.doc(`sites/${siteId}/pushSubscriptions/${id}`).set({
    customerId: customerId || null,
    endpoint: subscription.endpoint,
    keys: subscription.keys,
    updatedAt: now(),
  }, { merge: true });
  const ref = db.doc(`sites/${siteId}/pushSubscriptions/${id}`);
  const snap = await ref.get();
  if (snap.exists && !snap.data().createdAt) await ref.update({ createdAt: now() });
  return { id };
}
async function removeSubscription(db, siteId, endpoint) {
  if (typeof endpoint !== "string" || !endpoint) return false;
  await db.doc(`sites/${siteId}/pushSubscriptions/${stamp.subscriptionId(endpoint)}`).delete();
  return true;
}
async function listSubscriptions(db, siteId) {
  const snap = await db.collection(`sites/${siteId}/pushSubscriptions`).get();
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

// ---- プッシュ送信（店側・AI窓口） ----
async function sendPushToAll(db, siteId, message, sentBy, sender = push.sendPush) {
  const subs = await listSubscriptions(db, siteId);
  const payload = {
    title: message.title, body: message.body,
    url: message.url || `/stamp.html?site=${siteId}`,
    siteId,
  };
  let success = 0; let failure = 0; let removed = 0;
  const chunkSize = 50;
  for (let i = 0; i < subs.length; i += chunkSize) {
    const chunk = subs.slice(i, i + chunkSize);
    const results = await Promise.all(chunk.map(async (sub) => {
      const r = await sender(sub, payload);
      if (r.ok) return "ok";
      if (r.gone) {
        await db.doc(`sites/${siteId}/pushSubscriptions/${sub.id}`).delete().catch(() => {});
        return "gone";
      }
      return "fail";
    }));
    for (const r of results) {
      if (r === "ok") success += 1;
      else if (r === "gone") { failure += 1; removed += 1; }
      else failure += 1;
    }
  }
  const ref = db.collection(`sites/${siteId}/pushMessages`).doc();
  const record = {
    title: message.title, body: message.body, url: message.url || null,
    sentBy: sentBy || "owner",
    targetCount: subs.length, successCount: success, failureCount: failure, removedCount: removed,
    createdAt: now(),
  };
  await ref.set(record);
  return { id: ref.id, ...record, createdAt: new Date().toISOString() };
}
async function listPushMessages(db, siteId, limit = 50) {
  const snap = await db.collection(`sites/${siteId}/pushMessages`).get();
  return snap.docs.map(d => {
    const v = d.data();
    return {
      id: d.id, title: v.title, body: v.body, url: v.url || null, sentBy: v.sentBy || "owner",
      targetCount: v.targetCount || 0, successCount: v.successCount || 0,
      failureCount: v.failureCount || 0, removedCount: v.removedCount || 0,
      createdAt: iso(v.createdAt),
    };
  }).sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || ""))).slice(0, limit);
}

// ---- 店側の概況（人数だけ。個人は出さない） ----
async function ownerSummary(db, siteId, today = shop.todayJst()) {
  const [customers, stamps, subs, coupons] = await Promise.all([
    db.collection(`sites/${siteId}/stampCustomers`).get(),
    db.collection(`sites/${siteId}/stamps`).get(),
    db.collection(`sites/${siteId}/pushSubscriptions`).get(),
    db.collection(`sites/${siteId}/stampCoupons`).get(),
  ]);
  const couponDocs = coupons.docs.map(d => d.data());
  return {
    customerCount: customers.size,
    stampTotal: stamps.docs.filter(d => (d.data().status || "confirmed") === "confirmed").length,
    stampProvisional: stamps.docs.filter(d => d.data().status === "provisional"
      && (d.data().expiresDate || d.data().date) >= today).length,
    stampToday: stamps.docs.filter(d => d.data().date === today
      && (d.data().status || "confirmed") !== "expired").length,
    subscriberCount: subs.size,
    couponIssued: couponDocs.length,
    couponUsed: couponDocs.filter(d => d.status === "used").length,
    couponOpen: couponDocs.filter(d => stamp.couponState(d, today) === "issued").length,
  };
}

// ---- オプション契約の反映（billing webhook から） ----
async function activateOption(db, siteId, tier, subscriptionId) {
  await db.doc(`sites/${siteId}/shopSettings/current`).set({
    stampPlan: tier, stampPlanStatus: "active",
    stampSubscriptionId: subscriptionId || null, updatedAt: now(),
  }, { merge: true });
}
async function syncOptionStatus(db, siteId, status) {
  await db.doc(`sites/${siteId}/shopSettings/current`).set({
    stampPlanStatus: status, updatedAt: now(),
  }, { merge: true });
}

module.exports = {
  getOrCreateSecret, rotateSecret, stampCodes,
  findCustomer, ensureCustomer, customerState, claimStamp,
  awardStamps, awardForEvents, confirmProvisional, expireProvisional, stampTierFor, customerIdFromCreds, eventDocId,
  redeemCoupon, listCoupons,
  saveSubscription, removeSubscription, listSubscriptions,
  sendPushToAll, listPushMessages, ownerSummary,
  activateOption, syncOptionStatus, couponShape,
};
