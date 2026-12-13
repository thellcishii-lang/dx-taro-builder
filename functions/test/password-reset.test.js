const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const index = fs.readFileSync(path.join(__dirname, "../../public/index.html"), "utf8");
const manual = fs.readFileSync(path.join(__dirname, "../../public/ai-manual.html"), "utf8");

test("パスワード再設定: ログイン画面に「パスワードがわからない場合」ボタンと案内がある", () => {
  const login = index.indexOf('id="loginBtn"');
  const reset = index.indexOf('id="resetPasswordBtn">パスワードがわからない場合</button>');
  assert.ok(login >= 0 && reset > login, "ログインボタンの下に再設定ボタン");
  assert.ok(index.includes("上のメールアドレスに、パスワードを作り直すためのメールを送ります。"));
  assert.ok(index.includes('id="authMsg"'), "送信後の案内を出す場所");
});

test("パスワード再設定: Firebase Authの再設定メールを送り、登録の有無は明かさない", () => {
  assert.ok(index.includes("sendPasswordResetEmail"), "firebase/auth から取り込む");
  assert.ok(index.includes('$("resetPasswordBtn").onclick'));
  assert.ok(index.includes("await sendPasswordResetEmail(auth, email)"));
  assert.ok(index.includes("メールアドレスを入れてから押してください。"), "アドレス未入力の案内");
  assert.ok(index.includes("パスワードを作り直すためのメールを送りました。メールの中のリンクから、新しいパスワードを設定してください。届かない場合は、迷惑メールも見てください。"));
  assert.ok(index.includes('e.code === "auth/user-not-found"'), "存在しないアドレスでも同じ案内");
  assert.ok(index.includes('e.code === "auth/invalid-email"'));
  assert.ok(index.includes('e.code === "auth/too-many-requests"'));
});

test("パスワード再設定: 再設定メールは日本語で送る", () => {
  const authInit = index.indexOf("const auth = getAuth(app);");
  const langInit = index.indexOf('auth.languageCode = "ja"; // パスワード再設定などの認証メールを日本語で送る');
  assert.ok(authInit >= 0 && langInit > authInit, "Auth初期化直後に日本語を設定");
  const langBeforeSend = index.indexOf('auth.languageCode = "ja"; // 再設定メールは日本語で送る');
  const send = index.indexOf("await sendPasswordResetEmail(auth, email)");
  assert.ok(langBeforeSend >= 0 && send > langBeforeSend, "送信直前にも日本語を設定");
  assert.ok(manual.includes("パスワードを作り直すためのメールが日本語で届きます"));
});

test("パスワード再設定: ログイン失敗時も作り直しの案内を出し、説明書にも書いてある", () => {
  assert.ok(index.includes("パスワードがわからない場合は、下の「パスワードがわからない場合」から作り直せます。"));
  assert.ok(manual.includes("ログインのパスワードがわからないと聞かれたら"));
  assert.ok(manual.includes("「パスワードがわからない場合」を押すと、パスワードを作り直すためのメールが日本語で届きます"));
});
