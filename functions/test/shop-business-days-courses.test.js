// 営業日カレンダー（定休曜日・臨時休業日）とコース管理。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const shop = require("../lib/shop");

const read = f => fs.readFileSync(path.join(__dirname, "..", "..", f), "utf8");
// 2026-12-21 は月曜日、2026-12-22 は火曜日
const NOW = new Date("2026-12-20T03:00:00Z"); // JST 2026-12-20 12:00
const baseSettings = {
  reservationWindows: [{ from: "18:00", to: "20:00", seats: 20 }],
};
const baseBody = { date: "2026-12-22", time: "18:00", partySize: 2, name: "山田", phone: "09012345678" };

test("定休曜日・臨時休業日の検証と判定", () => {
  assert.deepEqual(shop.validateClosedWeekdays([1, 1, 3]).value, [1, 3]);
  assert.equal(shop.validateClosedWeekdays([7]).ok, false);
  assert.equal(shop.validateClosedWeekdays(["月"]).ok, false);
  assert.deepEqual(shop.validateClosedDates(["2027-01-01", "2026-12-31", "2027-01-01"]).value,
    ["2026-12-31", "2027-01-01"]);
  assert.equal(shop.validateClosedDates(["2026-13-01"]).ok, false);
  const settings = { closedWeekdays: [1], closedDates: ["2026-12-31"] };
  assert.deepEqual(shop.closedDayInfo(settings, "2026-12-21"), { closed: true, reason: "weekday", weekday: 1 });
  assert.equal(shop.closedDayInfo(settings, "2026-12-31").reason, "date");
  assert.equal(shop.isClosedDay(settings, "2026-12-22"), false);
  assert.equal(shop.isClosedDay({}, "2026-12-21"), false);
  assert.equal(shop.isClosedDay(settings, "bad"), false);
});

test("休みの日は予約を受け付けない（サーバー側）", () => {
  const settings = { ...baseSettings, closedWeekdays: [1], closedDates: ["2026-12-31"] };
  const monday = shop.validateReservation({ ...baseBody, date: "2026-12-21" }, settings, NOW);
  assert.equal(monday.ok, false);
  assert.match(monday.errors.join(" "), /定休日（月曜日）/);
  const holiday = shop.validateReservation({ ...baseBody, date: "2026-12-31" }, settings, NOW);
  assert.equal(holiday.ok, false);
  assert.match(holiday.errors.join(" "), /臨時休業/);
  const open = shop.validateReservation(baseBody, settings, NOW);
  assert.equal(open.ok, true);
  // 休み未登録の店は今まで通り
  assert.equal(shop.validateReservation({ ...baseBody, date: "2026-12-21" }, baseSettings, NOW).ok, true);
});

test("コースの検証・公開分・予約への保存", () => {
  const v = shop.validateCourses([
    { id: "spring", name: "春のスペシャルコース", price: 5000, description: "全7品", published: true },
    { name: "記念日コース", price: 8000, published: false },
  ]);
  assert.equal(v.ok, true);
  assert.equal(v.value[1].id, "course2");
  assert.equal(shop.validateCourses([{ name: "x", price: -1 }]).ok, false);
  assert.equal(shop.validateCourses([{ name: "x", price: 100 }, { name: "x", price: 200 }]).ok, false);
  const settings = { ...baseSettings, courses: v.value, courseSelectionEnabled: true };
  // 公開中のコースだけお客さん画面に出る。選択オフなら出ない
  assert.deepEqual(shop.publicCourses(settings).map(c => c.id), ["spring"]);
  assert.deepEqual(shop.publicCourses({ ...settings, courseSelectionEnabled: false }), []);
  const picked = shop.validateReservation({ ...baseBody, courseId: "spring" }, settings, NOW);
  assert.equal(picked.ok, true);
  assert.deepEqual(
    { id: picked.value.courseId, name: picked.value.courseName, price: picked.value.coursePrice },
    { id: "spring", name: "春のスペシャルコース", price: 5000 });
  // 選択なしも可。非公開・存在しない・選択オフでの指定は拒否
  assert.equal(shop.validateReservation(baseBody, settings, NOW).value.courseId, null);
  assert.equal(shop.validateReservation({ ...baseBody, courseId: "course2" }, settings, NOW).ok, false);
  assert.equal(shop.validateReservation({ ...baseBody, courseId: "nope" }, settings, NOW).ok, false);
  assert.equal(shop.validateReservation({ ...baseBody, courseId: "spring" },
    { ...settings, courseSelectionEnabled: false }, NOW).ok, false);
});

test("設定の検証に営業日とコースが入る", () => {
  const v = shop.validateSettings({
    closedWeekdays: [1], closedDates: ["2026-12-31"],
    courses: [{ id: "spring", name: "春のコース", price: 5000 }],
    courseSelectionEnabled: true,
  }, {});
  assert.equal(v.ok, true);
  assert.deepEqual(v.value.closedWeekdays, [1]);
  assert.equal(v.value.courses[0].published, true);
  assert.equal(shop.validateSettings({ closedWeekdays: [9] }, {}).ok, false);
  assert.equal(shop.validateSettings({ courseSelectionEnabled: "yes" }, {}).ok, false);
});

test("画面: コンソール設定・予約フォーム・予約管理・プレビュー・ai-manual", () => {
  const index = read("public/index.html");
  for (const id of ["shopClosedWeekdayBtns", "shopClosedDateInput", "shopClosedDateAddBtn",
    "shopBusinessCalGrid", "shopCourseToggle", "shopCourseRows", "shopCourseAddBtn"]) {
    assert.match(index, new RegExp(`id="${id}"`), id);
  }
  assert.match(index, /営業日カレンダー/);
  assert.match(index, /コース管理/);
  assert.match(index, /closedWeekdays: \[\.\.\.shopClosedWeekdays\]/);
  assert.match(index, /courseSelectionEnabled: shopCourseSelectionEnabled/);

  const shopHtml = read("public/shop.html");
  assert.match(shopHtml, /id="rCourse"/); // 予約フォームのコース選択
  assert.match(shopHtml, /id="rClosedMsg"/); // 休みの日の案内
  assert.match(shopHtml, /cal-closed/); // カレンダーの「休」
  assert.match(shopHtml, /r\.courseName/); // 一覧・タイムライン・台帳のコース表示
  // プレビューも実画面と揃える
  assert.match(shopHtml, /settings\.courseSelectionEnabled/);
  assert.match(shopHtml, /pvClosed/);

  const manual = read("public/ai-manual.html");
  assert.match(manual, /closedWeekdays/);
  assert.match(manual, /courseSelectionEnabled/);
});
