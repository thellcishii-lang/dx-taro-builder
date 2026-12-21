// 画像の遅延読み込み（loading="lazy"）を配信時に付ける。
// 保存HTMLは変えない。最初に見える1枚（ヒーロー等）は eager のまま、
// 2枚目以降は lazy にして、下まで見ない人の分の転送を減らす。
// 作者（AI）が loading / fetchpriority="high" を指定した画像はそのまま尊重する。
// data: URI と src の無い画像は転送が無いので触らず、1枚目にも数えない。
export function lazyImageHtml(html) {
  let seen = 0;
  return String(html || "").replace(/<img\b[^>]*>/gi, (tag) => {
    const src = tag.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const url = src ? (src[1] ?? src[2] ?? src[3] ?? "") : "";
    const hasSrcset = /\bsrcset\s*=\s*["'][^"']+["']/i.test(tag);
    if ((!url && !hasSrcset) || /^data:/i.test(url)) return tag;
    seen += 1;
    if (/\bloading\s*=/i.test(tag)) return tag;
    if (/\bfetchpriority\s*=\s*["']?high/i.test(tag)) return tag;
    if (seen === 1) return tag.replace(/<img\b/i, '<img loading="eager"');
    let out = tag.replace(/<img\b/i, '<img loading="lazy"');
    if (!/\bdecoding\s*=/i.test(out)) out = out.replace(/<img\b/i, '<img decoding="async"');
    return out;
  });
}
