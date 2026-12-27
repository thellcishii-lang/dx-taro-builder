// 公開データの保存方式（format 2）。
// 旧方式は全ページHTMLを versions/{versionId} 1ドキュメントの pages 配列に
// 入れていたため、サイト合計が Firestore の 1MiB ドキュメント上限に当たった。
// 新方式は版ドキュメントにはメタ情報だけを置き、ページは
// versions/{versionId}/pages/{pageId} に1ページ1ドキュメントで保存する。
// 1ページ単体が大きい場合は gzip+base64 にして、それでも大きければ
// pages/{pageId}/chunks/{n} に分割する。
const zlib = require("zlib");

const PLAIN_LIMIT_BYTES = 900000;
const CHUNK_CHARS = 600000;
// 下書きページ自体も1ドキュメントなので、保存できるHTMLの上限。
// これを超えるページは作成・更新の時点で分かるエラーにする。
const MAX_PAGE_HTML_BYTES = 950000;

function normalizePath(p) {
  let v = typeof p === "string" && p ? p : "/";
  if (!v.startsWith("/")) v = "/" + v;
  if (v.length > 1 && v.endsWith("/")) v = v.slice(0, -1);
  return v;
}

function htmlBytes(html) {
  return Buffer.byteLength(String(html || ""), "utf8");
}

// ページ1件を保存用ドキュメント＋（必要なら）チャンク配列に変換する。
function encodePage(page) {
  const html = String(page.html || "");
  const bytes = htmlBytes(html);
  const base = {
    title: page.title || "",
    path: page.path || "/",
    normalizedPath: normalizePath(page.path),
    sortOrder: typeof page.sortOrder === "number" ? page.sortOrder : 0,
    htmlBytes: bytes,
  };
  if (bytes <= PLAIN_LIMIT_BYTES) {
    return { doc: { ...base, html }, chunks: [] };
  }
  const encoded = zlib.gzipSync(Buffer.from(html, "utf8")).toString("base64");
  if (encoded.length <= PLAIN_LIMIT_BYTES) {
    return { doc: { ...base, htmlEncoding: "gzip-base64", htmlEncoded: encoded }, chunks: [] };
  }
  const chunks = [];
  for (let i = 0; i < encoded.length; i += CHUNK_CHARS) {
    chunks.push({ index: chunks.length, data: encoded.slice(i, i + CHUNK_CHARS) });
  }
  return {
    doc: { ...base, htmlEncoding: "gzip-base64-chunks", chunkCount: chunks.length },
    chunks,
  };
}

function decodePage(data, chunkDatas) {
  if (!data) return null;
  let html = data.html || "";
  if (data.htmlEncoding === "gzip-base64") {
    html = zlib.gunzipSync(Buffer.from(data.htmlEncoded || "", "base64")).toString("utf8");
  } else if (data.htmlEncoding === "gzip-base64-chunks") {
    const joined = (chunkDatas || [])
      .slice()
      .sort((a, b) => (a.index || 0) - (b.index || 0))
      .map((c) => c.data || "")
      .join("");
    html = zlib.gunzipSync(Buffer.from(joined, "base64")).toString("utf8");
  }
  return { title: data.title || "", path: data.path || "/", html, sortOrder: data.sortOrder || 0 };
}

async function commitInBatches(db, ops) {
  for (let i = 0; i < ops.length; i += 400) {
    const batch = db.batch();
    for (const op of ops.slice(i, i + 400)) batch.set(op.ref, op.data);
    await batch.commit();
  }
}

// pages: [{ id, title, path, html, sortOrder }]（sortOrder順に並べたもの）
// 版ドキュメントの publishedAt は全ページ書き込み後に付ける。途中で落ちても
// 未完成の版が「最新版」として配信されることはない（旧版がそのまま出る）。
async function publishSite(db, siteId, pages, publishedAtValue) {
  const versionRef = db.collection(`sites/${siteId}/versions`).doc();
  const ops = [];
  let totalHtmlBytes = 0;
  for (const page of pages) {
    const { doc, chunks } = encodePage(page);
    totalHtmlBytes += doc.htmlBytes;
    const pageRef = versionRef.collection("pages").doc(page.id);
    ops.push({ ref: pageRef, data: doc });
    for (const chunk of chunks) {
      ops.push({ ref: pageRef.collection("chunks").doc(String(chunk.index)), data: chunk });
    }
  }
  await commitInBatches(db, ops);
  await versionRef.set({
    format: 2,
    pageCount: pages.length,
    totalHtmlBytes,
    publishedAt: publishedAtValue,
  });
  return { versionId: versionRef.id, pageCount: pages.length, totalHtmlBytes };
}

async function decodeStoredPage(pageDoc) {
  const data = pageDoc.data();
  let chunkDatas = [];
  if (data.htmlEncoding === "gzip-base64-chunks") {
    const snap = await pageDoc.ref.collection("chunks").get();
    chunkDatas = snap.docs.map((d) => d.data());
  }
  return decodePage(data, chunkDatas);
}

// 公開中の最新版から path のページを読む。旧形式（pages配列）も読める。
// 見つからなければ null。"/" の時だけ先頭ページに落とす（従来動作）。
async function readPublishedPage(db, siteId, pagePath) {
  const vSnap = await db.collection(`sites/${siteId}/versions`)
    .orderBy("publishedAt", "desc").limit(1).get();
  if (vSnap.empty) return null;
  const version = vSnap.docs[0];
  const vData = version.data();
  const norm = normalizePath(pagePath);
  if (Array.isArray(vData.pages)) {
    const pages = vData.pages;
    return pages.find((pg) => normalizePath(pg.path) === norm)
      || (norm === "/" ? pages[0] || null : null);
  }
  const pagesRef = version.ref.collection("pages");
  const hit = await pagesRef.where("normalizedPath", "==", norm).get();
  if (!hit.empty) {
    const docs = hit.docs.slice().sort(
      (a, b) => (a.data().sortOrder || 0) - (b.data().sortOrder || 0));
    return decodeStoredPage(docs[0]);
  }
  if (norm === "/") {
    const first = await pagesRef.orderBy("sortOrder", "asc").limit(1).get();
    if (!first.empty) return decodeStoredPage(first.docs[0]);
  }
  return null;
}

module.exports = {
  PLAIN_LIMIT_BYTES,
  CHUNK_CHARS,
  MAX_PAGE_HTML_BYTES,
  normalizePath,
  htmlBytes,
  encodePage,
  decodePage,
  publishSite,
  readPublishedPage,
  decodeStoredPage,
};
