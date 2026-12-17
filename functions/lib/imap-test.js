// IMAP接続確認: ログインして受信箱（mailbox）を開き、件数だけ確かめて切る。
// メール本文は読まない・保存しない。パスワードは呼び出し側が渡し、ここでは保持しない。
// 接続先は検証済みホスト（FQDN）の 993/143 だけ。私的アドレスへの接続はしない。
const net = require("net");
const tls = require("tls");
const dns = require("dns").promises;

function isPrivateIp(ip) {
  if (!ip) return true;
  if (ip.includes(":")) return ip === "::1" || /^f[cd]/i.test(ip) || /^fe80/i.test(ip);
  const [a, b] = ip.split(".").map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 169 && b === 254) || a >= 224;
}
function quote(v) { return '"' + String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"'; }

async function testImap({ host, port, secure, username, password, mailbox }) {
  const addrs = await dns.lookup(host, { all: true }).catch(() => []);
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) {
    return { ok: false, message: "IMAPサーバーに接続できませんでした（ホスト名を確認してください）。" };
  }
  return new Promise((resolve) => {
    let buf = "";
    let step = 0; // 0=greeting 1=login 2=select 3=logout
    let exists = null;
    let done = false;
    const finish = (r) => { if (!done) { done = true; try { sock.destroy(); } catch (_) {} resolve(r); } };
    const sock = secure
      ? tls.connect({ host, port, servername: host, timeout: 10000 })
      : net.connect({ host, port, timeout: 10000 });
    sock.setEncoding("utf8");
    sock.on("timeout", () => finish({ ok: false, message: "IMAPサーバーへの接続が時間切れになりました。" }));
    sock.on("error", () => finish({ ok: false, message: "IMAPサーバーに接続できませんでした（ホスト・ポート・SSLを確認してください）。" }));
    sock.on("data", (chunk) => {
      buf += chunk;
      const lines = buf.split(/\r\n/);
      buf = lines.pop();
      for (const line of lines) {
        const m = line.match(/^\* (\d+) EXISTS/);
        if (m) exists = Number(m[1]);
        if (step === 0 && line.startsWith("* OK")) {
          step = 1;
          sock.write(`a1 LOGIN ${quote(username)} ${quote(password)}\r\n`);
        } else if (step === 1 && /^a1 (OK|NO|BAD)/.test(line)) {
          if (!line.startsWith("a1 OK")) return finish({ ok: false, message: "IMAPにログインできませんでした（ユーザー名・パスワードを確認してください）。" });
          step = 2;
          sock.write(`a2 SELECT ${quote(mailbox || "INBOX")}\r\n`);
        } else if (step === 2 && /^a2 (OK|NO|BAD)/.test(line)) {
          if (!line.startsWith("a2 OK")) return finish({ ok: false, message: "受信箱を開けませんでした（メールボックス名を確認してください）。" });
          step = 3;
          sock.write("a3 LOGOUT\r\n");
          return finish({ ok: true, exists, message: `IMAPに接続できました。受信箱に ${exists == null ? "?" : exists} 件あります。` });
        }
      }
    });
  });
}

module.exports = { testImap, isPrivateIp };
