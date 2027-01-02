// サイト毎オプション（スタンプ／プッシュ通知／クーポン／チャット）の Firestore 読み書き。
// データ（すべてサイト単位。将来push-taroへくっつけられるよう独立に持つ）:
//   sites/{siteId}/stampPrivate/current   店の秘密鍵（コード署名用。外に出さない）
//   sites/{siteId}/stampCustomers/{id}    匿名のお客さん（トークンのハッシュのみ）
//   sites/{siteId}/stamps/{id}            押されたスタンプ（trigger・種類・日付つき）
//   sites/{siteId}/stampEvents/{id}       押印イベント（注文・予約・会計ごとの冪等キー）
//   sites/{siteId}/stampCoupons/{id}      達成クーポン（クーポン契約時。消し込み管理）
//   sites/{siteId}/pushSubscriptions/{id} プッシュ購読（endpointのハッシュがID）
//   sites/{siteId}/pushMessages/{id}      送信履歴
//   sites/{siteId}/chatThreads/{customerId} お客さん1人とのチャットスレッド（未読数つき）
//   sites/{siteId}/chatThreads/{customerId}/messages/{id} チャットのメッセージ
// お客さんの個人情報は持たない。AI窓口・店側画面には人数と履歴だけ出し、
// 購読先（endpoint）やトークンは出さない。
const admin = require("firebase-admin");
const stamp = require("./stamp");
const shop = require("./shop");
const push = require("./push");
const authenticator = require("./authenticator");
const { ensureVapid } = require("./vapid-store");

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
  const kind = d.kind && stamp.COUPON_KINDS[d.kind] ? d.kind : "achievement";
  return {
    id, code: d.code, text: d.text,
    kind, kindLabel: stamp.COUPON_KINDS[kind].name, ruleId: d.ruleId || null,
    status: stamp.couponState(d, today),
    issuedDate: d.issuedDate || null, validUntil: d.validUntil || null,
    usedAt: iso(d.usedAt), createdAt: iso(d.createdAt),
  };
}
function couponDoc(customerId, rule, settings, today) {
  const { text, validDays } = stamp.couponRuleTextValidDays(rule, settings);
  return {
    customerId, code: stamp.newCouponCode(), text,
    kind: rule.kind, ruleId: rule.id, validDays,
    status: "issued", issuedDate: today,
    validUntil: shop.shiftDateStr(today, validDays),
    usedAt: null, createdAt: now(), updatedAt: now(),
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
// 確定スタンプでクーポン判定。仮押印では呼ばない。
// 特別達成（achievement: 個数目標・制覇。既存の達成クーポン）／
// ステップアップ（stepup: every個ごと）／連続来店（streak: days日連続ごと）。
// 発行はクーポン機能の契約時だけ（スタンプのみ契約では達成表示だけ）。
// ドキュメントIDを到達点で決めるので、再処理・二重確定でも二重発行しない。
async function issueCouponsFor(tx, db, siteId, settings, features, customerId, today,
  before, awardedCount, conquered, completeAfter, visitStreak) {
  const issued = [];
  if (!stamp.normalizeFeatures(features).coupon || !awardedCount) return issued;
  const s = stamp.resolveStampSettings(settings);
  const put = async (docId, rule) => {
    const ref = db.doc(`sites/${siteId}/stampCoupons/${docId}`);
    const existing = await tx.get(ref);
    if (existing.exists) return;
    const coupon = couponDoc(customerId, rule, settings, today);
    tx.set(ref, coupon);
    issued.push(couponShape(docId, { ...coupon, createdAt: null }, today));
  };
  const achievement = stamp.achievementCouponRule(settings);
  if (achievement) {
    // 種類はひとつ。個数目標に届いた分だけ発行する
    for (let total = before + 1; total <= before + awardedCount; total++) {
      if (total % s.stampGoal === 0) {
        await put(`${customerId}_${achievement.id}_count_${total / s.stampGoal}`, achievement);
      }
    }
  }
  for (const rule of stamp.couponRulesFor(settings, "stepup")) {
    for (const milestone of stamp.stepupMilestones(before, before + awardedCount, rule.every)) {
      await put(`${customerId}_${rule.id}_${milestone}`, rule);
    }
  }
  if (visitStreak && visitStreak.advanced) {
    for (const rule of stamp.couponRulesFor(settings, "streak")) {
      if (visitStreak.days % rule.days === 0) {
        await put(`${customerId}_${rule.id}_${today}`, rule);
      }
    }
  }
  return issued;
}
// ウェルカムクーポン（初回登録時）。既存のお客さんには遡って出さない。
async function issueWelcomeCoupons(db, siteId, settings, features, customerId, today = shop.todayJst()) {
  const issued = [];
  if (!stamp.normalizeFeatures(features).coupon) return issued;
  for (const rule of stamp.couponRulesFor(settings, "welcome")) {
    const ref = db.doc(`sites/${siteId}/stampCoupons/${customerId}_${rule.id}`);
    const existing = await ref.get();
    if (existing.exists) continue;
    const coupon = couponDoc(customerId, rule, settings, today);
    await ref.set(coupon);
    issued.push(couponShape(ref.id, { ...coupon, createdAt: null }, today));
  }
  return issued;
}
// スタンプ帳を開いた記録（毎日ログイン達成＋休眠判定の最終接触日）。
// 毎日ログイン達成は2形: streak=何日か続ける / count=何回かログインする。
// その他に、ログインした時にたまにガチャが登場する（平均間隔＋上限）。
async function touchCustomerActivity(db, siteId, settings, features, customerId,
  today = shop.todayJst(), fetchWeather = fetchRainyToday) {
  const ref = db.doc(`sites/${siteId}/stampCustomers/${customerId}`);
  const snap = await ref.get();
  if (!snap.exists) return { issuedCoupons: [], loginStreakDays: 0, loginCount: 0, gachaOffers: [] };
  const cust = snap.data();
  const loginStreak = stamp.nextStreak(cust.loginStreak, today, shop.shiftDateStr(today, -1));
  const prevLoginCount = Number.isInteger(cust.loginCount) ? cust.loginCount
    : (cust.loginStreak && Number.isInteger(cust.loginStreak.days) ? cust.loginStreak.days : 0);
  const loginCount = loginStreak.advanced ? prevLoginCount + 1 : Math.max(prevLoginCount, 1);
  await ref.set({
    loginStreak: { lastDate: loginStreak.lastDate, days: loginStreak.days },
    loginCount,
    lastSeenDate: today, updatedAt: now(),
  }, { merge: true });
  const issued = [];
  if (stamp.normalizeFeatures(features).coupon) {
    // 誕生日クーポン（誕生月に開いたら年1回）
    issued.push(...await issueBirthdayCoupons(db, siteId, settings, features, customerId, today, cust));
    issued.push(...await issueAnniversaryCoupons(db, siteId, settings, features, customerId, today, cust));
    // 雨の日クーポン（店の所在地が雨の日だけ。判定は1日1回キャッシュ）
    issued.push(...await issueRainyCoupons(db, siteId, settings, features, customerId, today, fetchWeather));
  }
  if (loginStreak.advanced && stamp.normalizeFeatures(features).coupon) {
    for (const rule of stamp.couponRulesFor(settings, "dailyLogin")) {
      const mode = rule.mode === "count" ? "count" : "streak";
      const value = mode === "count" ? loginCount : loginStreak.days;
      if (value % rule.days !== 0) continue;
      const couponRef = db.doc(`sites/${siteId}/stampCoupons/${customerId}_${rule.id}_${mode}_${value}`);
      const existing = await couponRef.get();
      if (existing.exists) continue;
      const coupon = couponDoc(customerId, rule, settings, today);
      await couponRef.set(coupon);
      issued.push(couponShape(couponRef.id, { ...coupon, createdAt: null }, today));
    }
  }
  const gachaOffers = stamp.normalizeFeatures(features).coupon
    ? await rollGachaAppearance(db, siteId, settings, customerId, today) : [];
  return { issuedCoupons: issued, loginStreakDays: loginStreak.days, loginCount, gachaOffers };
}

// ランダム登場ガチャ（毎日ログインの付録）。ログインした日に1回だけ登場判定する
// （再読み込みで引き直せない）。お店は「平均何日に1回」と決めるだけで、確率は
// 仕組み側が変換する。長く出なかったら上限（maxGapDays ログイン日）で必ず登場。
// 登場したら、その日中は回すまで出続ける。回すのは1日1回まで。
// rand はテスト用に差し替え可能（0以上1未満）。
async function rollGachaAppearance(db, siteId, settings, customerId, today = shop.todayJst(), rand = Math.random) {
  const offers = [];
  for (const rule of stamp.couponRulesFor(settings, "gacha")) {
    const ref = db.doc(`sites/${siteId}/stampGacha/${customerId}_${rule.id}_${today}`);
    let snap = await ref.get();
    if (!snap.exists) {
      const stateRef = db.doc(`sites/${siteId}/stampGachaState/${customerId}_${rule.id}`);
      const stateSnap = await stateRef.get();
      const misses = stateSnap.exists && Number.isInteger(stateSnap.data().misses)
        ? stateSnap.data().misses : 0;
      const attempt = misses + 1; // 前回登場から何回目のログインか
      const maxGapDays = Number.isInteger(rule.maxGapDays) ? rule.maxGapDays : rule.everyDays * 3;
      const guaranteed = attempt >= maxGapDays;
      const appeared = guaranteed || rand() < stamp.gachaAppearProbability(rule);
      await ref.set({ customerId, ruleId: rule.id, date: today, appeared,
        attempt, guaranteed, played: false, won: null,
        createdAt: now(), updatedAt: now() });
      await stateRef.set({ customerId, ruleId: rule.id,
        misses: appeared ? 0 : attempt,
        lastAppearedDate: appeared ? today
          : (stateSnap.exists ? stateSnap.data().lastAppearedDate || null : null),
        updatedAt: now() }, { merge: true });
      snap = await ref.get();
    }
    const v = snap.data();
    if (v.appeared && !v.played) {
      offers.push({ ruleId: rule.id,
        text: (stamp.couponRuleTextValidDays(rule, settings)).text });
    }
  }
  return offers;
}
// ガチャを回す。当選判定はサーバー側。当たればクーポンを発行する。
async function playGacha(db, siteId, settings, features, customerId, ruleId,
  today = shop.todayJst(), rand = Math.random) {
  if (!stamp.normalizeFeatures(features).coupon) {
    return { status: 403, body: { error: "coupon_option_required",
      message: "ガチャはクーポン11（月額3,000円・税別）の機能です。" } };
  }
  const rule = stamp.couponRulesFor(settings, "gacha").find(r => r.id === ruleId);
  if (!rule) {
    return { status: 404, body: { error: "gacha_not_found",
      message: "今はガチャが出ていません。" } };
  }
  const ref = db.doc(`sites/${siteId}/stampGacha/${customerId}_${rule.id}_${today}`);
  const snap = await ref.get();
  if (!snap.exists || !snap.data().appeared) {
    return { status: 404, body: { error: "gacha_not_found",
      message: "今はガチャが出ていません。" } };
  }
  if (snap.data().played) {
    return { status: 409, body: { error: "gacha_played",
      message: "今日のガチャはもう回してあります。また明日どうぞ。",
      won: snap.data().won === true } };
  }
  const won = rand() * 100 < (rule.winChance || 50);
  await ref.set({ played: true, won, updatedAt: now() }, { merge: true });
  let coupon = null;
  if (won) {
    const couponRef = db.doc(`sites/${siteId}/stampCoupons/${customerId}_${rule.id}_${today}_gacha`);
    const existing = await couponRef.get();
    if (!existing.exists) {
      const doc = couponDoc(customerId, rule, settings, today);
      await couponRef.set(doc);
      coupon = couponShape(couponRef.id, { ...doc, createdAt: null }, today);
    } else {
      coupon = couponShape(couponRef.id, existing.data(), today);
    }
  }
  return { status: 200, body: { ok: true, won, coupon } };
}

// ---- クーポン予約配信 ----
// sites/{siteId}/couponSchedules/{id} に予約を持ち、定期実行（15分おき）が
// 時刻の来た分を全員へ発行する。通知契約時はプッシュでも知らせる。
function couponScheduleShape(id, d) {
  return { id, text: d.text, sendAt: d.sendAt || null, validDays: d.validDays || 60,
    notify: d.notify !== false, status: d.status || "pending",
    issuedCount: d.issuedCount || 0, notifiedCount: d.notifiedCount || 0,
    createdAt: iso(d.createdAt), sentAt: iso(d.sentAt) };
}
async function createCouponSchedule(db, siteId, settings, features, body) {
  if (!stamp.normalizeFeatures(features).coupon) {
    return { status: 403, body: { error: "coupon_option_required",
      message: "クーポン予約配信はクーポン11（月額3,000円・税別）の機能です。" } };
  }
  if (!stamp.couponKindEnabled(settings, "scheduled")) {
    return { status: 409, body: { error: "coupon_kind_off",
      message: "クーポン予約配信はオフになっています。オンにしてから予約してください。" } };
  }
  const v = stamp.validateCouponSchedule(body);
  if (!v.ok) return { status: 422, body: { error: "validation", messages: v.errors } };
  const ref = db.collection(`sites/${siteId}/couponSchedules`).doc();
  const doc = { ...v.value, status: "pending", issuedCount: 0, notifiedCount: 0,
    createdAt: now(), updatedAt: now() };
  await ref.set(doc);
  return { status: 201, body: { ok: true,
    schedule: couponScheduleShape(ref.id, { ...doc, createdAt: null }) } };
}
async function listCouponSchedules(db, siteId, limit = 50) {
  const snap = await db.collection(`sites/${siteId}/couponSchedules`).get();
  return snap.docs.map(d => couponScheduleShape(d.id, d.data()))
    .sort((a, b) => String(a.sendAt || "").localeCompare(String(b.sendAt || "")))
    .slice(-limit);
}
async function cancelCouponSchedule(db, siteId, scheduleId) {
  if (typeof scheduleId !== "string" || !/^[A-Za-z0-9_-]{1,60}$/.test(scheduleId)) {
    return { status: 422, body: { error: "validation", messages: ["予約のID（id）を送ってください。"] } };
  }
  const ref = db.doc(`sites/${siteId}/couponSchedules/${scheduleId}`);
  const snap = await ref.get();
  if (!snap.exists) return { status: 404, body: { error: "schedule_not_found", message: "その予約は見つかりません。" } };
  if (snap.data().status !== "pending") {
    return { status: 409, body: { error: "schedule_not_pending",
      message: "その予約は既に配信済みか、取り消し済みです。" } };
  }
  await ref.set({ status: "cancelled", updatedAt: now() }, { merge: true });
  return { status: 200, body: { ok: true, id: scheduleId, status: "cancelled" } };
}
// 時刻の来た予約を配信する（定期実行から呼ぶ）。1件の失敗で全体を止めない。
// 配信前に status を sending に変えて二重配信を防ぐ。オフ・未契約の店は
// 配信せず skipped にする（後からオンにしても古い予約は送らない）。
async function runDueCouponSchedules(db, nowMs = Date.now(), today = shop.todayJst()) {
  const snap = await db.collectionGroup("couponSchedules")
    .where("status", "==", "pending").where("sendAtMs", "<=", nowMs).limit(50).get();
  let sent = 0; let skipped = 0; let failed = 0;
  for (const doc of snap.docs) {
    const siteId = doc.ref.parent.parent && doc.ref.parent.parent.id;
    if (!siteId) continue;
    const v = doc.data();
    try {
      let claimed = false;
      await db.runTransaction(async (tx) => {
        const cur = await tx.get(doc.ref);
        if (!cur.exists || cur.data().status !== "pending") return;
        tx.set(doc.ref, { status: "sending", updatedAt: now() }, { merge: true });
        claimed = true;
      });
      if (!claimed) continue;
      const settingsSnap = await db.doc(`sites/${siteId}/shopSettings/current`).get();
      const settings = settingsSnap.exists ? settingsSnap.data() : {};
      const features = await featuresFor(db, siteId, settings);
      if (!features.coupon || !stamp.couponKindEnabled(settings, "scheduled")) {
        await doc.ref.set({ status: "skipped", updatedAt: now() }, { merge: true });
        skipped += 1;
        continue;
      }
      const result = await issueNormalCoupons(db, siteId, settings, features, {
        ruleId: `scheduled_${doc.id}`, kind: "scheduled",
        text: v.text, validDays: v.validDays, today,
      });
      let notifiedCount = 0;
      if (v.notify !== false && result.issuedCount && features.push
          && stamp.vapidConfig().configured) {
        const pushResult = await sendPushToAll(db, siteId,
          { title: "クーポンが届いています", body: v.text, url: null },
          "schedule").catch(() => null);
        notifiedCount = pushResult ? pushResult.successCount : 0;
      }
      await doc.ref.set({ status: "sent", issuedCount: result.issuedCount,
        notifiedCount, sentAt: now(), updatedAt: now() }, { merge: true });
      sent += 1;
    } catch (e) {
      console.error(`coupon schedule delivery failed for a site: ${e && e.message}`);
      await doc.ref.set({ status: "pending", updatedAt: now() }, { merge: true }).catch(() => {});
      failed += 1;
    }
  }
  return { sent, skipped, failed };
}

// 誕生日クーポン。誕生月だけ自己申告で持つ（生年月日フルは持たない）。
// 誕生月にスタンプ帳を開いたら年1回発行（IDに年を入れて二重発行防止）。
async function issueBirthdayCoupons(db, siteId, settings, features, customerId,
  today = shop.todayJst(), customerData = null) {
  const issued = [];
  if (!stamp.normalizeFeatures(features).coupon) return issued;
  const rules = stamp.couponRulesFor(settings, "birthday");
  if (!rules.length) return issued;
  let cust = customerData;
  if (!cust) {
    const snap = await db.doc(`sites/${siteId}/stampCustomers/${customerId}`).get();
    if (!snap.exists) return issued;
    cust = snap.data();
  }
  const birthMonth = Number.isInteger(cust.birthMonth) ? cust.birthMonth : null;
  const birthDay = Number.isInteger(cust.birthDay) ? cust.birthDay : 1;
  const thisMonth = Number(today.slice(5, 7));
  if (!birthMonth || birthMonth !== thisMonth || Number(today.slice(8, 10)) < birthDay) return issued;
  for (const rule of rules) {
    const ref = db.doc(`sites/${siteId}/stampCoupons/${customerId}_${rule.id}_${today.slice(0, 4)}`);
    const existing = await ref.get();
    if (existing.exists) continue;
    const coupon = couponDoc(customerId, rule, settings, today);
    await ref.set(coupon);
    issued.push(couponShape(ref.id, { ...coupon, createdAt: null }, today));
  }
  return issued;
}
async function setBirthMonth(db, siteId, customerId, birthMonth) {
  await db.doc(`sites/${siteId}/stampCustomers/${customerId}`)
    .set({ birthMonth, updatedAt: now() }, { merge: true });
}
// 誕生日・記念日（何月何日だけ。年は持たない）の自己申告。
async function setProfileDates(db, siteId, customerId, dates) {
  const patch = { updatedAt: now() };
  for (const key of ["birthMonth", "birthDay", "anniversaryMonth", "anniversaryDay"]) {
    if (dates[key] !== undefined) patch[key] = dates[key];
  }
  await db.doc(`sites/${siteId}/stampCustomers/${customerId}`).set(patch, { merge: true });
}
// 記念日クーポン。記念日の月に入り、その日以降に開いたら年1回発行。
async function issueAnniversaryCoupons(db, siteId, settings, features, customerId,
  today = shop.todayJst(), customerData = null) {
  const issued = [];
  if (!stamp.normalizeFeatures(features).coupon) return issued;
  const rules = stamp.couponRulesFor(settings, "anniversary");
  if (!rules.length) return issued;
  let cust = customerData;
  if (!cust) {
    const snap = await db.doc(`sites/${siteId}/stampCustomers/${customerId}`).get();
    if (!snap.exists) return issued;
    cust = snap.data();
  }
  const month = Number.isInteger(cust.anniversaryMonth) ? cust.anniversaryMonth : null;
  const day = Number.isInteger(cust.anniversaryDay) ? cust.anniversaryDay : 1;
  if (!month || month !== Number(today.slice(5, 7)) || Number(today.slice(8, 10)) < day) return issued;
  for (const rule of rules) {
    const ref = db.doc(`sites/${siteId}/stampCoupons/${customerId}_${rule.id}_${today.slice(0, 4)}`);
    const existing = await ref.get();
    if (existing.exists) continue;
    const coupon = couponDoc(customerId, rule, settings, today);
    await ref.set(coupon);
    issued.push(couponShape(ref.id, { ...coupon, createdAt: null }, today));
  }
  return issued;
}
// オーセンティケーター連携。秘密鍵はサーバーだけが持ち、外には出さない
// （登録時だけ otpauth URL として本人に渡す）。連携は任意で、
// しなくても端末の控えだけで今まで通り使える。
async function startAuthenticatorSetup(db, siteId, customerId, shopName) {
  const secret = authenticator.newTotpSecret();
  await db.doc(`sites/${siteId}/stampCustomers/${customerId}`)
    .set({ totpPendingSecret: secret, updatedAt: now() }, { merge: true });
  return { otpauthUrl: authenticator.otpauthUrl(secret, shopName, customerId), secret };
}
async function confirmAuthenticator(db, siteId, customerId, code) {
  const ref = db.doc(`sites/${siteId}/stampCustomers/${customerId}`);
  const snap = await ref.get();
  if (!snap.exists || !snap.data().totpPendingSecret) return { ok: false, error: "setup_not_started" };
  if (!authenticator.verifyTotp(snap.data().totpPendingSecret, code)) return { ok: false, error: "code_mismatch" };
  await ref.set({ totpSecret: snap.data().totpPendingSecret, totpPendingSecret: null,
    authenticatorLinkedAt: now(), updatedAt: now() }, { merge: true });
  return { ok: true };
}
// 機種変更の引き継ぎ。会員コード＋6桁コードで、新しい端末用の控えを発行する。
// 控えは1つだけ持つ形のため、古い端末の控えは使えなくなる。
async function recoverWithAuthenticator(db, siteId, customerId, code) {
  if (!stamp.isCustomerId(customerId)) return null;
  const ref = db.doc(`sites/${siteId}/stampCustomers/${customerId}`);
  const snap = await ref.get();
  if (!snap.exists || !snap.data().totpSecret) return null;
  if (!authenticator.verifyTotp(snap.data().totpSecret, code)) return null;
  const creds = stamp.newCustomer();
  await ref.set({ tokenHash: stamp.hashToken(creds.token), updatedAt: now() }, { merge: true });
  return { customerId, token: creds.token };
}
// 紹介クーポン。紹介リンク（?ref=紹介した人の匿名ID）から初めて登録した時に、
// 紹介した人・された人の両方へ発行する。紹介した人分は紹介のたびに1枚。
async function issueReferralCoupons(db, siteId, settings, features, newCustomerId,
  refCustomerId, today = shop.todayJst()) {
  const issued = [];
  if (!stamp.normalizeFeatures(features).coupon) return issued;
  if (!stamp.isCustomerId(refCustomerId) || refCustomerId === newCustomerId) return issued;
  const rules = stamp.couponRulesFor(settings, "referral");
  if (!rules.length) return issued;
  const refSnap = await db.doc(`sites/${siteId}/stampCustomers/${refCustomerId}`).get();
  if (!refSnap.exists) return issued;
  await db.doc(`sites/${siteId}/stampCustomers/${newCustomerId}`)
    .set({ referredBy: refCustomerId, updatedAt: now() }, { merge: true });
  for (const rule of rules) {
    for (const [targetId, docId] of [
      [newCustomerId, `${newCustomerId}_${rule.id}_referred`],
      [refCustomerId, `${refCustomerId}_${rule.id}_ref_${newCustomerId}`],
    ]) {
      const ref = db.doc(`sites/${siteId}/stampCoupons/${docId}`);
      const existing = await ref.get();
      if (existing.exists) continue;
      const coupon = couponDoc(targetId, rule, settings, today);
      await ref.set(coupon);
      if (targetId === newCustomerId) {
        issued.push(couponShape(docId, { ...coupon, createdAt: null }, today));
      }
    }
  }
  return issued;
}
// 予約クーポン。timing=booked は予約完了で仮発行（来店で確定、キャンセル・
// 予約日経過で確定しない。スタンプの仮押印と同じ作法）、arrived は来店で発行。
async function issueReservationCoupons(db, siteId, settings, features,
  { customerId, reservationId, timing, reservationDate, today = shop.todayJst() }) {
  const issued = [];
  if (!stamp.normalizeFeatures(features).coupon || !customerId || !reservationId) return issued;
  for (const rule of stamp.couponRulesFor(settings, "reservation")) {
    if ((rule.timing || "booked") !== timing) continue;
    const ref = db.doc(`sites/${siteId}/stampCoupons/${customerId}_${rule.id}_res_${reservationId}`);
    const existing = await ref.get();
    if (existing.exists) continue;
    const coupon = couponDoc(customerId, rule, settings, today);
    if (timing === "booked") {
      coupon.status = "provisional";
      coupon.reservationId = reservationId;
      coupon.expiresDate = reservationDate || today;
      coupon.validUntil = null;
    } else {
      coupon.reservationId = reservationId;
    }
    await ref.set(coupon);
    issued.push(couponShape(ref.id, { ...coupon, createdAt: null }, today));
  }
  return issued;
}
// 仮発行の予約クーポンを来店で確定する（有効期限は来店日から数える）。
async function confirmReservationCoupons(db, siteId, reservationId, today = shop.todayJst()) {
  const snap = await db.collection(`sites/${siteId}/stampCoupons`)
    .where("reservationId", "==", reservationId).where("status", "==", "provisional").get();
  let confirmed = 0;
  for (const d of snap.docs) {
    const v = d.data();
    if (v.expiresDate && v.expiresDate < today) continue; // 予約日を過ぎた分は確定しない
    const validDays = v.validDays || 60;
    await (d.ref || db.doc(`sites/${siteId}/stampCoupons/${d.id}`)).update({
      status: "issued", issuedDate: today,
      validUntil: shop.shiftDateStr(today, validDays), updatedAt: now(),
    });
    confirmed += 1;
  }
  return confirmed;
}
async function expireReservationCoupons(db, siteId, reservationId) {
  const snap = await db.collection(`sites/${siteId}/stampCoupons`)
    .where("reservationId", "==", reservationId).where("status", "==", "provisional").get();
  let expired = 0;
  for (const d of snap.docs) {
    await (d.ref || db.doc(`sites/${siteId}/stampCoupons/${d.id}`))
      .update({ status: "expired", updatedAt: now() });
    expired += 1;
  }
  return expired;
}
// 雨の日判定。無料の天気API（Open-Meteo、キー不要）を店の所在地で1日1回だけ
// 叩いてキャッシュする（常時ポーリングしない）。失敗時は発行しない
// （失敗も1時間キャッシュして叩き続けない）。
async function fetchRainyToday(db, siteId, settings, today = shop.todayJst(), fetchImpl = fetch) {
  const s = stamp.resolveStampSettings(settings);
  if (s.weatherLat === null || s.weatherLng === null) return null;
  const cacheRef = db.doc(`sites/${siteId}/weatherCache/current`);
  const snap = await cacheRef.get();
  const cached = snap.exists ? snap.data() : null;
  if (cached && cached.date === today && typeof cached.rainy === "boolean") {
    return { rainy: cached.rainy, weatherCode: cached.weatherCode ?? null, cached: true };
  }
  if (cached && cached.failedAtMs && Date.now() - cached.failedAtMs < 3600 * 1000) return null;
  try {
    const url = "https://api.open-meteo.com/v1/forecast"
      + `?latitude=${s.weatherLat}&longitude=${s.weatherLng}`
      + "&current=weather_code&timezone=Asia%2FTokyo";
    const res = await fetchImpl(url);
    if (!res.ok) throw new Error(`weather api ${res.status}`);
    const parsed = stamp.parseOpenMeteoRainy(await res.json());
    if (!parsed) throw new Error("weather api parse failed");
    await cacheRef.set({ date: today, rainy: parsed.rainy, weatherCode: parsed.weatherCode,
      fetchedAt: now(), failedAtMs: null }, { merge: true });
    return { ...parsed, cached: false };
  } catch (e) {
    console.error("weather fetch failed", e && e.message);
    await cacheRef.set({ failedAtMs: Date.now(), updatedAt: now() }, { merge: true }).catch(() => {});
    return null;
  }
}
async function issueRainyCoupons(db, siteId, settings, features, customerId,
  today = shop.todayJst(), fetchWeather = fetchRainyToday) {
  const issued = [];
  if (!stamp.normalizeFeatures(features).coupon) return issued;
  const rules = stamp.couponRulesFor(settings, "rainy");
  if (!rules.length) return issued;
  const weather = await fetchWeather(db, siteId, settings, today).catch(() => null);
  if (!weather || !weather.rainy) return issued;
  for (const rule of rules) {
    const ref = db.doc(`sites/${siteId}/stampCoupons/${customerId}_${rule.id}_${today}`);
    const existing = await ref.get();
    if (existing.exists) continue;
    const coupon = couponDoc(customerId, rule, settings, today);
    await ref.set(coupon);
    issued.push(couponShape(ref.id, { ...coupon, createdAt: null }, today));
  }
  return issued;
}

// 通常クーポン（店が自由に発行・配布）。全員か、指定したお客さん1人へ。
async function issueNormalCoupons(db, siteId, settings, features,
  { ruleId = "normal", kind = "normal", text, validDays, customerId = null, today = shop.todayJst() } = {}) {
  if (!stamp.normalizeFeatures(features).coupon) return { issuedCount: 0, coupons: [] };
  if (!stamp.couponKindEnabled(settings, kind)) return { issuedCount: 0, coupons: [] };
  const rule = { id: ruleId, kind, text, validDays };
  let targetIds;
  if (customerId) {
    const snap = await db.doc(`sites/${siteId}/stampCustomers/${customerId}`).get();
    targetIds = snap.exists ? [customerId] : [];
  } else {
    const snap = await db.collection(`sites/${siteId}/stampCustomers`).get();
    targetIds = snap.docs.map(d => d.id);
  }
  const coupons = [];
  for (const targetId of targetIds) {
    const ref = db.collection(`sites/${siteId}/stampCoupons`).doc();
    const coupon = couponDoc(targetId, rule, settings, today);
    await ref.set(coupon);
    if (coupons.length < 20) coupons.push(couponShape(ref.id, { ...coupon, createdAt: null }, today));
  }
  return { issuedCount: targetIds.length, coupons };
}
// 休眠復活クーポン。days日以上来ていない（開いていない）人へ出す。
// 同じ休眠期間に何度スキャンしても二重発行しない（最終接触日でIDを決める）。
// notify 時は通知契約者のみ、そのお客さんへプッシュでも知らせる。
async function issueDormantCoupons(db, siteId, settings, features,
  { ruleId = "dormant", days = 30, text, validDays, notify = false, sender, today = shop.todayJst() } = {}) {
  if (!stamp.normalizeFeatures(features).coupon) return { issuedCount: 0, targetCount: 0, notifiedCount: 0 };
  if (!stamp.couponKindEnabled(settings, "dormant")) return { issuedCount: 0, targetCount: 0, notifiedCount: 0 };
  const rule = { id: ruleId, kind: "dormant", text, validDays };
  const snap = await db.collection(`sites/${siteId}/stampCustomers`).get();
  let targetCount = 0; let issuedCount = 0; let notifiedCount = 0;
  for (const d of snap.docs) {
    const cust = d.data();
    const lastSeen = [cust.lastSeenDate, cust.lastStampDate].filter(Boolean).sort().pop()
      || (iso(cust.createdAt) || "").slice(0, 10) || null;
    if (!stamp.isDormant(lastSeen, today, days)) continue;
    targetCount += 1;
    const ref = db.doc(`sites/${siteId}/stampCoupons/${d.id}_${ruleId}_${lastSeen}`);
    const existing = await ref.get();
    if (existing.exists) continue;
    await ref.set(couponDoc(d.id, rule, settings, today));
    issuedCount += 1;
    if (notify && stamp.normalizeFeatures(features).push) {
      const { text: couponText } = stamp.couponRuleTextValidDays(rule, settings);
      const r = await sendPushToCustomer(db, siteId, d.id, {
        title: "お久しぶりです。クーポンが届いています",
        body: couponText,
      }, sender).catch(() => null);
      if (r && r.successCount) notifiedCount += 1;
    }
  }
  return { issuedCount, targetCount, notifiedCount };
}
// 仮押印（provisional）: 注文・予約（予約時）で押される分。会計（予約は来店）が
// 済んだ時点で確定に変わる。確定するまで個数・種類・クーポンには数えない。
// 会計されず日付が変わった分・キャンセル分は確定しない。
async function awardStamps(db, siteId, settings, features, { customerId, trigger, eventId, count = 1, kindId = null,
  provisional = false, orderId = null, seatId = null, reservationId = null, expiresDate = null,
  today = shop.todayJst() }) {
  const s = stamp.resolveStampSettings(settings);
  const wanted = Math.max(0, Math.floor(count) || 0);
  if (!customerId || !wanted) return { awarded: 0, provisional: 0, already: false, capped: false, issuedCoupons: [], conquered: 0 };
  // スタンプの種類はひとつ（kindId は旧データ互換で受け取るだけ）
  const kind = null;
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
    // 1日上限は仮押印＋確定の合計で見る（キャンセルで消えた分は数えない）。
    // きっかけごとの限度（limits）も同じ数え方で効かせる。
    const todayDocs = todaySnap.docs.filter(d => (d.data().status || "confirmed") !== "expired");
    const group = stamp.stampTriggerGroup(trigger);
    const groupCount = todayDocs.filter(d => stamp.stampTriggerGroup(d.data().trigger) === group).length;
    const room = Math.max(0, Math.min(
      s.stampDailyLimit - todayDocs.length,
      (s.stampTriggers.limits[group] || s.stampDailyLimit) - groupCount));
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
      const completeAfter = 0;
      conquered = 0;
      const visitStreak = stamp.nextStreak(cust.visitStreak, today, shop.shiftDateStr(today, -1));
      tx.set(customerRef, {
        stampCount: before + awarded, kindCounts, lastStampDate: today, lastSeenDate: today,
        visitStreak: { lastDate: visitStreak.lastDate, days: visitStreak.days },
        updatedAt: now(),
      }, { merge: true });
      issuedCoupons.push(...await issueCouponsFor(tx, db, siteId, settings, features,
        customerId, today, before, awarded, conquered, completeAfter, visitStreak));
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
async function confirmProvisional(db, siteId, settings, features, { customerId, orderIds = [], reservationId = null, today = shop.todayJst() }) {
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
    const completeAfter = 0;
    conquered = 0;
    const visitStreak = stamp.nextStreak(cust.visitStreak, today, shop.shiftDateStr(today, -1));
    tx.set(customerRef, {
      stampCount: before + confirmed, kindCounts, lastStampDate: today, lastSeenDate: today,
      visitStreak: { lastDate: visitStreak.lastDate, days: visitStreak.days },
      updatedAt: now(),
    }, { merge: true });
    issuedCoupons.push(...await issueCouponsFor(tx, db, siteId, settings, features,
      customerId, today, before, confirmed, conquered, completeAfter, visitStreak));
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
// 使える機能 { stamp, push, coupon, chat } の解決。注文・予約・会計のフロー側から使う。
async function featuresFor(db, siteId, settings) {
  const siteSnap = await db.doc(`sites/${siteId}`).get();
  let owner = null;
  if (siteSnap.exists && siteSnap.data().ownerId) {
    const userSnap = await db.doc(`users/${siteSnap.data().ownerId}`).get();
    owner = userSnap.exists ? userSnap.data() : {};
  }
  return stamp.entitledFeatures(settings, owner);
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
  const features = await featuresFor(db, siteId, settings);
  if (!features.stamp) return null; // スタンプ未契約では押さない（他機能の契約では代用しない）
  let awarded = 0; let provisional = 0; let conquered = 0; const issuedCoupons = []; const details = [];
  for (const ev of events) {
    if (!ev.count) continue;
    const r = await awardStamps(db, siteId, settings, features, { customerId, today, ...ev });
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

// 店頭QRでスタンプを押す（来店のきっかけ）。来店がオフの店では押せない。
// 店頭QRは1日1回まで（写真の使い回しで上限まで一気に押せないように）。
async function claimStamp(db, siteId, settings, features, input, today = shop.todayJst()) {
  const s = stamp.resolveStampSettings(settings);
  if (!s.stampTriggers.visit) {
    return { status: 409, body: { error: "stamp_qr_off", message: "このお店では来店ではスタンプを押していません。下の案内を見てください。" } };
  }
  const secret = await getOrCreateSecret(db, siteId);
  const yesterday = shop.shiftDateStr(today, -1);
  const codeKind = stamp.verifyCode(secret, siteId, input && input.code, today, yesterday);
  if (!codeKind) {
    return { status: 403, body: { error: "stamp_code_invalid", message: "このQRコードは使えません。店頭のQRコードを読み取り直してください。" } };
  }
  const { customer, issued } = await ensureCustomer(db, siteId, input.customerId, input.token);
  // 初回登録（初来店）ならウェルカムクーポン
  const welcomeCoupons = issued
    ? await issueWelcomeCoupons(db, siteId, settings, features, customer.id, today) : [];
  const referralCoupons = issued && input && input.refCustomerId
    ? await issueReferralCoupons(db, siteId, settings, features, customer.id, input.refCustomerId, today) : [];
  const result = await awardStamps(db, siteId, settings, features, {
    customerId: customer.id, trigger: "qr", eventId: today, count: 1, today,
  });
  const state = await customerState(db, siteId, settings, customer.id, today);
  return {
    status: 200,
    body: {
      ok: true, already: result.already || result.awarded === 0, awarded: result.awarded, codeKind,
      conquered: result.conquered || 0,
      kind: result.kind,
      issuedCoupon: result.issuedCoupons[0] || welcomeCoupons[0] || null,
      issuedCoupons: [...welcomeCoupons, ...referralCoupons, ...result.issuedCoupons],
      ...(issued ? { customerId: issued.customerId, token: issued.token } : { customerId: customer.id }),
      state,
    },
  };
}

// お店がお客さん画面のQR（会員コード）を読み取って、来店スタンプを押す。
// お会計時の基本形。きっかけ「来店」の1日の限度と全体の上限で止まる。
async function awardVisitByShop(db, siteId, settings, features, input, today = shop.todayJst()) {
  const s = stamp.resolveStampSettings(settings);
  if (!stamp.normalizeFeatures(features).stamp) {
    return { status: 403, body: { error: "stamp_option_required", message: "スタンプは別料金オプション（月額700円・税別）です。先にオプションをお申し込みください。" } };
  }
  if (!s.stampEnabled) {
    return { status: 409, body: { error: "stamp_off", message: "スタンプ機能がオフです。管理画面のスタンプカードでオンにしてください。" } };
  }
  if (!s.stampTriggers.visit) {
    return { status: 409, body: { error: "stamp_visit_off", message: "押されるきっかけ「来店で押す（お会計時）」がオフです。管理画面のスタンプ設定でオンにしてください。" } };
  }
  const customerId = input && typeof input.customerId === "string" ? input.customerId.trim() : "";
  if (!stamp.isCustomerId(customerId)) {
    return { status: 422, body: { error: "validation", message: "お客さん画面のQRコードを読み取ってください（会員コードが読めませんでした）。" } };
  }
  const custSnap = await db.doc(`sites/${siteId}/stampCustomers/${customerId}`).get();
  if (!custSnap.exists) {
    return { status: 404, body: { error: "member_not_found", message: "その会員コードのお客さんは見つかりません。お客さん画面のQRを読み取り直してください。" } };
  }
  const result = await awardStamps(db, siteId, settings, features, {
    customerId, trigger: "visit", eventId: `${today}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, count: 1, today,
  });
  const state = await customerState(db, siteId, settings, customerId, today);
  return {
    status: 200,
    body: {
      ok: true, awarded: result.awarded, already: result.awarded === 0,
      issuedCoupons: result.issuedCoupons,
      progress: state.progress, goal: state.goal, total: state.total,
      message: result.awarded
        ? `スタンプを押しました。いま ${state.progress} / ${state.goal} 個です。`
        : "今日の来店スタンプは、もう押してあります（1日の限度に達しています）。",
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
    if (state === "provisional") { result = { status: 409, body: { error: "coupon_provisional", message: "このクーポンは仮発行です。ご来店で確定してから使えます。", coupon: couponShape(ref.id, d, today) } }; return; }
    tx.update(ref, { status: "used", usedAt: now(), updatedAt: now() });
    result = { status: 200, body: { ok: true, coupon: { ...couponShape(ref.id, d, today), status: "used" } } };
  });
  return result;
}
async function listCoupons(db, siteId, today = shop.todayJst(), limit = 100) {
  const snap = await db.collection(`sites/${siteId}/stampCoupons`)
    .orderBy("createdAt", "desc").limit(limit).get();
  return snap.docs.map(d => couponShape(d.id, d.data(), today));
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
  await ensureVapid(db).catch(() => null);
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
  const snap = await db.collection(`sites/${siteId}/pushMessages`)
    .orderBy("createdAt", "desc").limit(limit).get();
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
  const count = async (col, build) => {
    let q = db.collection(`sites/${siteId}/${col}`);
    if (build) q = build(q);
    const snap = await q.count().get();
    return snap.data().count || 0;
  };
  const [customerCount, stampTotal, stampProvisional, stampToday, subscriberCount,
    couponIssued, couponUsed, couponProvisional, couponExpired] = await Promise.all([
    count("stampCustomers"),
    count("stamps", q => q.where("status", "==", "confirmed")),
    count("stamps", q => q.where("status", "==", "provisional")),
    count("stamps", q => q.where("date", "==", today)),
    count("pushSubscriptions"),
    count("stampCoupons"),
    count("stampCoupons", q => q.where("status", "==", "used")),
    count("stampCoupons", q => q.where("status", "==", "provisional")),
    count("stampCoupons", q => q.where("validUntil", "<", today)),
  ]);
  return {
    customerCount, stampTotal, stampProvisional, stampToday, subscriberCount,
    couponIssued, couponUsed,
    couponOpen: Math.max(0, couponIssued - couponUsed - couponProvisional - couponExpired),
  };
}

// ---- オプション契約の反映（billing webhook から） ----
// オプション単位で有効化／停止する。他のオプションと本体契約は上書きしない。
// 旧形式（stampPlan）で契約していたサイトは、書き込み時に新形式へ移して旧形式を消す
// （移行分も options に入るので、旧 stamp=stamp+push の権利はそのまま残る）。
async function writeOptions(db, siteId, mutate) {
  const ref = db.doc(`sites/${siteId}/shopSettings/current`);
  const snap = await ref.get();
  const options = stamp.resolveOptions(snap.exists ? snap.data() : {});
  mutate(options);
  await ref.set({
    options, stampPlan: null, stampPlanStatus: null, updatedAt: now(),
  }, { merge: true });
  return options;
}
async function activateOption(db, siteId, optionId, subscriptionId) {
  if (!stamp.stampOption(optionId)) return null;
  return writeOptions(db, siteId, (options) => {
    options[optionId] = { status: "active", subscriptionId: subscriptionId || null };
  });
}
async function syncOptionStatus(db, siteId, optionId, status) {
  if (!stamp.stampOption(optionId)) return null;
  return writeOptions(db, siteId, (options) => {
    const prev = options[optionId] || {};
    options[optionId] = { status, subscriptionId: prev.subscriptionId || null };
  });
}


// 通常／休眠復活クーポンの発行リクエスト（店側画面・AI窓口共通）。
// body: { kind: "normal"|"dormant", ruleId?, text?, validDays?, days?(dormant), customerId?(normal), notify? }
// ルールがあればその内容を既定にし、body の指定で上書きできる。
async function issueCouponsByRequest(db, siteId, settings, features, body, today = shop.todayJst()) {
  const b = body || {};
  if (!stamp.normalizeFeatures(features).coupon) {
    return { status: 403, body: { error: "coupon_option_required",
      message: "クーポンの発行はクーポン11（月額3,000円・税別／セット月額5,000円・税別）の機能です。" } };
  }
  if (b.kind !== "normal" && b.kind !== "dormant") {
    return { status: 422, body: { error: "validation",
      messages: ["kind は normal（通常クーポンを発行・配布）/ dormant（休眠復活クーポン）で送ってください。他の種類はルール（couponRules）で自動発行されます。"] } };
  }
  if (!stamp.couponKindEnabled(settings, b.kind)) {
    return { status: 409, body: { error: "coupon_kind_off",
      message: `${stamp.COUPON_KINDS[b.kind].name}はオフになっています。オンにしてから発行してください。` } };
  }
  const rules = stamp.couponRulesFor(settings, b.kind);
  const rule = (b.ruleId && rules.find(r => r.id === b.ruleId)) || rules[0] || null;
  if (b.ruleId && !rule) {
    return { status: 422, body: { error: "validation",
      messages: [`クーポンルール「${b.ruleId}」が見つかりません（couponRules を確認してください）。`] } };
  }
  const text = typeof b.text === "string" && b.text.trim() ? b.text.trim().slice(0, 100)
    : (rule && rule.text) || undefined;
  const validDays = Number.isInteger(b.validDays) && b.validDays >= 1 && b.validDays <= 365
    ? b.validDays : (rule && rule.validDays) || undefined;
  if (b.kind === "normal") {
    const customerId = stamp.isCustomerId(b.customerId) ? b.customerId : null;
    const result = await issueNormalCoupons(db, siteId, settings, features,
      { ruleId: rule ? rule.id : "normal", text, validDays, customerId, today });
    let notifiedCount = 0;
    if (b.notify === true && result.issuedCount && stamp.normalizeFeatures(features).push
        && stamp.vapidConfig().configured) {
      const pushResult = customerId
        ? await sendPushToCustomer(db, siteId, customerId,
            { title: "クーポンが届いています", body: text || stamp.COUPON_KINDS.normal.defaultText }).catch(() => null)
        : await sendPushToAll(db, siteId,
            { title: "クーポンが届いています", body: text || stamp.COUPON_KINDS.normal.defaultText, url: null },
            "owner").catch(() => null);
      notifiedCount = pushResult ? pushResult.successCount : 0;
    }
    return { status: 200, body: { ok: true, kind: "normal", ...result, notifiedCount } };
  }
  const days = Number.isInteger(b.days) && b.days >= 1 && b.days <= 365
    ? b.days : (rule && rule.days) || 30;
  const notify = b.notify !== false && stamp.vapidConfig().configured;
  const result = await issueDormantCoupons(db, siteId, settings, features,
    { ruleId: rule ? rule.id : "dormant", days, text, validDays, notify, today });
  return { status: 200, body: { ok: true, kind: "dormant", days, ...result } };
}

// ---- チャット（お客さんと店の1:1）----
// スレッドはお客さん（匿名ID）ごとに1つ。個人情報は持たない。
// 未読は店側（unreadForShop）とお客さん側（unreadForCustomer）を別々に数える。
function chatDraftShape(d) {
  if (!d || typeof d.text !== "string" || !d.text) return null;
  return { text: d.text, createdAt: iso(d.createdAt), by: d.by || "ai" };
}
function chatThreadShape(id, d) {
  return {
    id, customerId: d.customerId || id,
    lastMessageText: d.lastMessageText || "",
    lastMessageFrom: d.lastMessageFrom || null, // customer / shop
    lastMessageAt: iso(d.lastMessageAt),
    unreadForShop: Number.isInteger(d.unreadForShop) ? d.unreadForShop : 0,
    unreadForCustomer: Number.isInteger(d.unreadForCustomer) ? d.unreadForCustomer : 0,
    // AI連携の下書き（chatAiMode=draft の時。店が確認して送るまでお客さんには出ない）
    aiDraft: chatDraftShape(d.aiDraft),
    createdAt: iso(d.createdAt), updatedAt: iso(d.updatedAt),
  };
}
function chatMessageShape(id, d) {
  // via: "ai" はAI連携が店の代わりに送った分（店の画面で分かるように。お客さんには「お店」表示）
  return { id, from: d.from, text: d.text, via: d.via || null, createdAt: iso(d.createdAt) };
}
async function listChatMessages(db, siteId, customerId, limit = 100) {
  // 全履歴を読まず、新しい順に必要な分だけ読んで古い順に戻す
  // （レジ・コンソールの画面更新で毎回全件読むと件数分課金されるため）。
  const snap = await db.collection(`sites/${siteId}/chatThreads/${customerId}/messages`)
    .orderBy("createdAt", "desc").limit(limit).get();
  return snap.docs.map(d => chatMessageShape(d.id, d.data())).reverse();
}
// from: "customer"（お客さん→店）/ "shop"（店→お客さん）。
// 送った側の未読は0にし、受け取る側の未読を増やす。
async function sendChatMessage(db, siteId, customerId, from, text, opts = {}) {
  const threadRef = db.doc(`sites/${siteId}/chatThreads/${customerId}`);
  const msgRef = db.collection(`sites/${siteId}/chatThreads/${customerId}/messages`).doc();
  const message = { from, text, ...(opts.via ? { via: opts.via } : {}), createdAt: now() };
  await msgRef.set(message);
  const snap = await threadRef.get();
  const prev = snap.exists ? snap.data() : {};
  const thread = {
    customerId,
    lastMessageText: text.slice(0, 100),
    lastMessageFrom: from,
    lastMessageAt: now(),
    unreadForShop: from === "customer"
      ? (Number.isInteger(prev.unreadForShop) ? prev.unreadForShop : 0) + 1 : 0,
    unreadForCustomer: from === "shop"
      ? (Number.isInteger(prev.unreadForCustomer) ? prev.unreadForCustomer : 0) + 1 : 0,
    createdAt: prev.createdAt || now(),
    updatedAt: now(),
  };
  await threadRef.set(thread, { merge: true });
  return {
    message: { id: msgRef.id, from, text, via: opts.via || null, createdAt: new Date().toISOString() },
    thread: chatThreadShape(customerId, { ...thread, aiDraft: prev.aiDraft || null, lastMessageAt: null, createdAt: null, updatedAt: null }),
  };
}
// AI連携の下書きを置く（お客さんには出ない。店がPOS／コンソールで確認して送る）。
// スレッドが無ければ作る（AIが先に声をかける下書きも置ける）。
async function saveChatDraft(db, siteId, customerId, text) {
  const ref = db.doc(`sites/${siteId}/chatThreads/${customerId}`);
  const snap = await ref.get();
  const prev = snap.exists ? snap.data() : {};
  const aiDraft = { text, by: "ai", createdAt: now() };
  await ref.set({
    customerId,
    unreadForShop: Number.isInteger(prev.unreadForShop) ? prev.unreadForShop : 0,
    unreadForCustomer: Number.isInteger(prev.unreadForCustomer) ? prev.unreadForCustomer : 0,
    aiDraft,
    createdAt: prev.createdAt || now(),
    updatedAt: now(),
  }, { merge: true });
  return { text, by: "ai", createdAt: new Date().toISOString() };
}
async function clearChatDraft(db, siteId, customerId) {
  const ref = db.doc(`sites/${siteId}/chatThreads/${customerId}`);
  const snap = await ref.get();
  if (!snap.exists || !snap.data().aiDraft) return false;
  await ref.set({ aiDraft: null }, { merge: true });
  return true;
}
async function getChatThread(db, siteId, customerId) {
  const snap = await db.doc(`sites/${siteId}/chatThreads/${customerId}`).get();
  return snap.exists ? chatThreadShape(customerId, snap.data()) : null;
}
async function listChatThreads(db, siteId, limit = 100) {
  // 全スレッドを読まず、新しい順に表示分だけ読む。未読合計は集計クエリで
  // 数える（レジ画面が10秒ごとに呼ぶため、スレッド数に比例させない）。
  // 並びは updatedAt（送信・下書きで進む。既読・下書き破棄では進めない）。
  const col = db.collection(`sites/${siteId}/chatThreads`);
  const [snap, agg] = await Promise.all([
    col.orderBy("updatedAt", "desc").limit(limit).get(),
    col.where("unreadForShop", ">", 0)
      .aggregate({ unread: admin.firestore.AggregateField.sum("unreadForShop") }).get(),
  ]);
  return {
    threads: snap.docs.map(d => chatThreadShape(d.id, d.data())),
    unreadCount: agg.data().unread || 0,
  };
}
// 既読にする（reader: "shop" / "customer"）。スレッドが無ければ何もしない。
async function markChatRead(db, siteId, customerId, reader) {
  const ref = db.doc(`sites/${siteId}/chatThreads/${customerId}`);
  const snap = await ref.get();
  if (!snap.exists) return false;
  const field = reader === "shop" ? "unreadForShop" : "unreadForCustomer";
  if (snap.data()[field]) await ref.set({ [field]: 0 }, { merge: true });
  return true;
}
// チャットの新着をプッシュで知らせる（通知オプション契約時のみ呼ぶ）。
// そのお客さんの購読だけへ送る。送信履歴（pushMessages）には残さない
// （一斉送信の履歴と混ぜない。件数は戻り値だけ）。
async function sendPushToCustomer(db, siteId, customerId, message, sender = push.sendPush) {
  await ensureVapid(db).catch(() => null);
  const subsSnap = await db.collection(`sites/${siteId}/pushSubscriptions`).where("customerId", "==", customerId).get();
  const subs = subsSnap.docs.map(d => ({ id: d.id, ...d.data() }));
  const payload = {
    title: message.title, body: message.body,
    url: message.url || `/stamp.html?site=${siteId}`,
    siteId,
  };
  let success = 0;
  for (const sub of subs) {
    const r = await sender(sub, payload);
    if (r.ok) success += 1;
    else if (r.gone) {
      await db.doc(`sites/${siteId}/pushSubscriptions/${sub.id}`).delete().catch(() => {});
    }
  }
  return { targetCount: subs.length, successCount: success };
}

module.exports = {
  getOrCreateSecret, rotateSecret, stampCodes,
  findCustomer, ensureCustomer, customerState, claimStamp, awardVisitByShop,
  awardStamps, awardForEvents, confirmProvisional, expireProvisional, featuresFor, customerIdFromCreds, eventDocId,
  redeemCoupon, listCoupons,
  saveSubscription, removeSubscription, listSubscriptions,
  sendPushToAll, sendPushToCustomer, listPushMessages, ownerSummary,
  activateOption, syncOptionStatus, couponShape,
  sendChatMessage, listChatThreads, listChatMessages, markChatRead, chatThreadShape,
  saveChatDraft, clearChatDraft, getChatThread,
  issueWelcomeCoupons, touchCustomerActivity, issueNormalCoupons, issueDormantCoupons, issueCouponsByRequest,
  issueBirthdayCoupons, setBirthMonth, setProfileDates, issueAnniversaryCoupons,
  startAuthenticatorSetup, confirmAuthenticator, recoverWithAuthenticator, issueReferralCoupons,
  issueReservationCoupons, confirmReservationCoupons, expireReservationCoupons,
  fetchRainyToday, issueRainyCoupons,
  rollGachaAppearance, playGacha,
  createCouponSchedule, listCouponSchedules, cancelCouponSchedule, runDueCouponSchedules,
  couponScheduleShape,
};
