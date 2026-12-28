// コンソール（public/index.html）に版の刻印を付ける。
// 開きっぱなしの古いタブが「自分は古い版だ」と分かるように、
// デプロイ時に index.html の内容ハッシュを meta へ刻む（hosting predeploy）。
// デプロイ後は postdeploy でプレースホルダに戻し、作業ツリーを汚さない。
// 内容が変われば刻印も必ず変わるので、版番号の付け忘れが起きない。
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const file = path.join(__dirname, "..", "public", "index.html");
const PLACEHOLDER = "__DX_CONSOLE_BUILD__";
const pattern = /(<meta name="dx-console-build" content=")[^"]*(")/;

const html = fs.readFileSync(file, "utf8");
if (!pattern.test(html)) {
  console.error("dx-console-build meta が public/index.html に無い");
  process.exit(1);
}

if (process.argv.includes("--restore")) {
  fs.writeFileSync(file, html.replace(pattern, `$1${PLACEHOLDER}$2`));
  console.log("console build stamp restored to placeholder");
} else {
  const normalized = html.replace(pattern, `$1${PLACEHOLDER}$2`);
  const hash = crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 16);
  fs.writeFileSync(file, normalized.replace(pattern, `$1${hash}$2`));
  console.log(`console build stamp: ${hash}`);
}
