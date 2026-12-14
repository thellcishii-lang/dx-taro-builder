const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const shop = require("../lib/shop");

const settings = {
  staffMembers: [
    { id: "yamada", name: "山田" },
    { id: "sato", name: "佐藤" },
  ],
  reservationWindows: [{ from: "10:00", to: "11:00", seats: 2 }],
};
const tomorrow = shop.shiftDateStr(shop.todayJst(), 1);
const base = { date: tomorrow, time: "10:00", partySize: 1, name: "客", phone: "09012345678" };

test("担当スタッフ登録: 名前だけで登録でき、重複・不正idは止める", () => {
  const v = shop.validateSettings({ staffMembers: [{ name: "山田" }, { id: "sato", name: "佐藤" }] });
  assert.strictEqual(v.ok, true);
  assert.strictEqual(v.value.staffMembers[0].id, "staff1");
  assert.strictEqual(shop.validateSettings({ staffMembers: [{ name: "山田" }, { name: "山田" }] }).ok, false);
  assert.strictEqual(shop.validateSettings({ staffMembers: [{ id: "bad id!", name: "山田" }] }).ok, false);
  assert.deepStrictEqual(shop.resolveStaffMembers({ staffMembers: "nope" }), []);
  assert.deepStrictEqual(shop.resolveStaffMembers({}), []);
});

test("予約の指名: 登録済み担当だけ受け付け、名前の控えが付く", () => {
  const ok = shop.validateReservation({ ...base, staffId: "yamada" }, settings);
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(ok.value.staffId, "yamada");
  assert.strictEqual(ok.value.staffName, "山田");
  const none = shop.validateReservation({ ...base }, settings);
  assert.strictEqual(none.ok, true);
  assert.strictEqual(none.value.staffId, null);
  const bad = shop.validateReservation({ ...base, staffId: "tanaka" }, settings);
  assert.strictEqual(bad.ok, false);
  assert.match(bad.errors.join(" "), /担当が見つかりません/);
});

test("指名ごとの空き: 埋まっている担当と空いている担当が枠ごとに出る", () => {
  const reservations = [
    { time: "10:00", endTime: "11:00", partySize: 1, status: "booked", staffId: "yamada" },
    { time: "10:00", endTime: "11:00", partySize: 1, status: "cancelled", staffId: "sato" },
  ];
  const [slot] = shop.staffAvailability(settings, reservations);
  assert.deepStrictEqual(slot.bookedStaffIds, ["yamada"]);
  assert.deepStrictEqual(slot.freeStaff.map((m) => m.id), ["sato"]);
  assert.strictEqual(slot.remaining, 1);
});

test("画面に指名が入っている（予約フォーム／予約管理／コンソール）", () => {
  const root = path.join(__dirname, "..", "..");
  const shopHtml = fs.readFileSync(path.join(root, "public/shop.html"), "utf8");
  assert.match(shopHtml, /担当の指名/);
  assert.match(shopHtml, /rStaff/);
  assert.match(shopHtml, /この時間は埋まっています/);
  assert.match(shopHtml, /空き担当/);
  const consoleHtml = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
  assert.match(consoleHtml, /id="shopStaffRows"/);
  assert.match(consoleHtml, /staffMembers: readStaffRows\(\)/);
  const manual = fs.readFileSync(path.join(root, "public/ai-manual.html"), "utf8");
  assert.match(manual, /staffMembers/);
});
