// 公開データ format 2 のクライアント側変換（functions/lib/publish-store.js と対）。
// 版ドキュメントにはメタ情報だけ、ページは versions/{versionId}/pages/{pageId}
// に1ページ1ドキュメント。大きいページは gzip+base64、さらに大きければ
// chunks サブコレクションに分割する。

export const PLAIN_LIMIT_BYTES = 900000;
export const CHUNK_CHARS = 600000;

export function normalizePath(p) {
  let v = typeof p === "string" && p ? p : "/";
  if (!v.startsWith("/")) v = "/" + v;
  if (v.length > 1 && v.endsWith("/")) v = v.slice(0, -1);
  return v;
}

function bytesToBase64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function gzipBase64(text) {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  const buf = await new Response(stream).arrayBuffer();
  return bytesToBase64(new Uint8Array(buf));
}

async function gunzipBase64(b64) {
  const stream = new Blob([base64ToBytes(b64)]).stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}

// ページ1件 → { doc, chunks }。doc は pages/{pageId} に、chunks は
// pages/{pageId}/chunks/{index} に保存する。
export async function encodePage(page) {
  const html = String(page.html || "");
  const bytes = new TextEncoder().encode(html).length;
  const base = {
    title: page.title || "",
    path: page.path || "/",
    normalizedPath: normalizePath(page.path),
    sortOrder: typeof page.sortOrder === "number" ? page.sortOrder : 0,
    htmlBytes: bytes,
  };
  if (bytes <= PLAIN_LIMIT_BYTES) return { doc: { ...base, html }, chunks: [] };
  const encoded = await gzipBase64(html);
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

// 保存済みページドキュメント（とチャンク）→ { title, path, html, sortOrder }
export async function decodePage(data, chunkDatas) {
  let html = data.html || "";
  if (data.htmlEncoding === "gzip-base64") {
    html = await gunzipBase64(data.htmlEncoded || "");
  } else if (data.htmlEncoding === "gzip-base64-chunks") {
    const joined = (chunkDatas || []).slice()
      .sort((a, b) => (a.index || 0) - (b.index || 0))
      .map((c) => c.data || "").join("");
    html = await gunzipBase64(joined);
  }
  return { title: data.title || "", path: data.path || "/", html, sortOrder: data.sortOrder || 0 };
}
