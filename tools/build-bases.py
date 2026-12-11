#!/usr/bin/env python3
"""公開Base一覧（dx-taro-repo/base/index.html）から、コンソール内Base一覧用の
データを生成する。

各Baseは単一HTML内の <section class="base-view theme-*"> に埋め込まれ、
ページは .gpage[data-gpage]（エステは .esx-page、道の駅/不動産は
*-gpage）として持たれている。JSで描画されるBaseもあるため、実際に
Chromiumで描画してから各ページのHTMLを取り出し、そのページに必要な
CSSだけを抜き出して自己完結した1ページHTMLにする。

出力:
  public/bases/index.json   … 一覧用メタデータ（名前・ジャンル・ページ一覧＋
                             公開Base一覧のカード情報: 写真・タグ・キャッチ・説明）
  public/bases/<id>.json    … そのBaseの全ページ（path/title/html）

使い方:
  ~/workspace/.tools/pw-venv/bin/python tools/build-bases.py [base/index.html のパス]
"""
import glob
import hashlib
import json
import os
import re
import sys

from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_SRC = os.path.expanduser("~/workspace/dx-taro-repo/base/index.html")
OUT_DIR = os.path.join(HERE, "..", "public", "bases")
CHROME = os.path.expanduser("~/workspace/.tools/chrome-linux64/chrome")

EXTRACT_JS = r"""
(curryCaps) => {
  const ASSET_BASE = "https://dx-taro.com/base/";
  const own = (sec, sel) =>
    [...sec.querySelectorAll(sel)].filter(e => e.closest("section.base-view") === sec);

  // スクラブ版プレビュー用の汎用エンジン。公開側の各Base専用JSは持ち込まず、
  // 抽出したフレーム/キャプション/最終ヒーローをスクロール量で駆動する。
  // 採用されるページHTMLには入れない（コンソールの詳細プレビュー専用）。
  const SCRUB_ENGINE = `
(function(){
  var cont = document.querySelector('.scrub,[class*="-scrub-wrap"],.curry-scrub,.bicycle-scrub,.yaoya-scrub-hero,.tuning-scrub,.soba-hero-scrub');
  if(!cont) return;
  var reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var soba = cont.classList.contains('soba-hero-scrub');
  if(soba) cont.classList.add('scrub-on');
  if(cont.offsetHeight < innerHeight * 1.8) cont.style.height = '340vh';
  var frames = [].slice.call(cont.querySelectorAll('.scrub-img,[class*="-scrub-frame"],.tuning-frame,.bicycle-scrub-scene,.ramen-scrub-scene,.sushi-scene,.soba-scene'));
  var caps = [].slice.call(cont.querySelectorAll('[data-cap],[class*="-scrub-cap"],.tuning-cap,.sushi-scene-cap,.soba-scene-cap'));
  var curryStep = cont.querySelector('.curry-scrub-step');
  var curryTitle = cont.querySelector('.curry-scrub-cap-title');
  var curryText = cont.querySelector('.curry-scrub-cap-text');
  var curryCaps = window.__scrubCaps || null;
  var finals = [].slice.call(cont.querySelectorAll('[class*="-scrub-final"],.tuning-hero-final,.sushi-final,[data-scrub-hero]'));
  var dots = [].slice.call(cont.querySelectorAll('[class*="-scrub-dots"] i,[class*="-scrub-prog"] i'));
  var bars = [].slice.call(cont.querySelectorAll('[data-scrub-bar],[class*="-scrub-bar"] i,[class*="-scrub-bar"] span,.ramen-scrub-fill,[class*="-scrub-progress"] i,[class*="-scrub-progress"] span'));
  var hints = [].slice.call(cont.querySelectorAll('[data-scrub-hint],[class*="-scrub-hint"],.soba-scroll-hint'));
  var counts = [].slice.call(cont.querySelectorAll('[class*="-scrub-count"]'));
  var capsWrap = cont.querySelector('.scrub-caps');
  function clamp(v){ return Math.max(0, Math.min(1, v)); }
  function onClass(el, on){
    el.classList.toggle('on', on);
    var m = String(el.className).match(/([a-z]+)-/);
    if(m) el.classList.toggle(m[1] + '-on', on);
  }
  function update(){
    var rect = cont.getBoundingClientRect();
    var total = cont.offsetHeight - innerHeight;
    var p = total > 0 ? clamp(-rect.top / total) : 1;
    if(reduced) p = 1;
    if(soba){
      // 公開側の蕎麦専用スクラブと同じ駆動: 6シーンのクロスフェード+
      // キャプションはシーンの見頃だけ、ヒーローは最終シーン遷移で開く。
      var nS = frames.length;
      var pos = p * (nS - 1);
      frames.forEach(function(f, i){
        var d = Math.abs(pos - i);
        var o = clamp(1 - (d - 0.55) / 0.45);
        f.style.opacity = o.toFixed(3);
        f.style.zIndex = String(1 + i);
        f.style.visibility = o <= 0 ? 'hidden' : 'visible';
        var local = clamp(1 - d);
        var img = f.querySelector('img');
        if(img) img.style.transform = 'scale(' + (1.14 - 0.14 * local).toFixed(4) + ')';
        if(caps[i]){
          var co = clamp((local - 0.35) / 0.45);
          caps[i].style.opacity = co.toFixed(3);
          caps[i].style.transform = 'translateY(' + (14 * (1 - co)).toFixed(1) + 'px)';
        }
      });
      var heroIn = cont.querySelector('.soba-hero-in');
      if(heroIn){
        var fo = clamp((pos - ((nS - 1) - 0.45)) / 0.45);
        heroIn.style.clipPath = 'inset(' + ((1 - fo) * 100).toFixed(2) + '% 0 0 0)';
        heroIn.style.pointerEvents = fo > 0.6 ? 'auto' : 'none';
        heroIn.style.transform = 'translateY(' + (16 * (1 - fo)).toFixed(1) + 'px)';
      }
      hints.forEach(function(h){ h.style.opacity = p > 0.02 ? '0' : '1'; });
      bars.forEach(function(b){ b.style.width = (p * 100) + '%'; });
      return;
    }
    var n = frames.length;
    if(n){
      var seg = p * (n - 1);
      frames.forEach(function(f, i){
        var d = Math.abs(seg - i);
        f.style.opacity = d >= 1 ? '0' : String(1 - d);
        if(f.classList.contains('scrub-img')) f.style.transform = 'scale(' + (1.17 - 0.14 * p) + ')';
      });
    }
    var capP = Math.min(1, p / 0.8);
    var idx = caps.length ? Math.min(caps.length - 1, Math.floor(capP * caps.length)) : 0;
    caps.forEach(function(c, i){
      var on = i === idx && p <= 0.92;
      onClass(c, on);
      c.style.opacity = on ? '1' : '0';
    });
    if(curryCaps && curryTitle){
      idx = Math.min(curryCaps.length - 1, Math.floor(capP * curryCaps.length));
      if(curryStep) curryStep.textContent = 'STEP ' + (idx + 1) + ' / ' + curryCaps.length;
      curryTitle.textContent = curryCaps[idx].t;
      if(curryText) curryText.textContent = curryCaps[idx].s;
    }
    var hp = clamp((p - 0.76) / 0.18);
    finals.forEach(function(f){
      f.style.opacity = String(hp);
      f.style.transform = 'translateY(' + ((1 - hp) * 26) + 'px)';
      f.style.pointerEvents = hp > 0.9 ? 'auto' : 'none';
      if(hp > 0.9){
        f.classList.add('ready');
        var m = String(f.className).match(/([a-z]+)-/);
        if(m) f.classList.add(m[1] + '-ready');
      }
    });
    if(capsWrap) capsWrap.style.opacity = String(1 - hp);
    dots.forEach(function(d, i){ onClass(d, i === idx); });
    bars.forEach(function(b){ b.style.width = (p * 100) + '%'; });
    hints.forEach(function(h){ h.style.opacity = p > 0.04 ? '0' : '1'; });
    counts.forEach(function(c){
      var tot = caps.length || n;
      c.innerHTML = '<b>' + (idx + 1) + '</b> / ' + tot;
    });
  }
  var ticking = false;
  addEventListener('scroll', function(){
    if(!ticking){ ticking = true; requestAnimationFrame(function(){ update(); ticking = false; }); }
  }, { passive: true });
  addEventListener('resize', update);
  cont.querySelectorAll('[class*="-scrub-skip"]').forEach(function(b){
    b.addEventListener('click', function(){
      scrollTo({ top: cont.offsetTop + cont.offsetHeight - innerHeight, behavior: 'smooth' });
    });
  });
  update();
})();`;

  // ---- CSS抽出: ページ断片に現れるクラス/IDに関係するルールだけ残す ----
  const allRules = [];
  for (const sh of document.styleSheets) {
    try { for (const r of sh.cssRules) allRules.push(r); } catch (e) {}
  }
  function selectorKeep(sel, classes, ids, themeClass) {
    const cls = [...sel.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map(m => m[1]);
    // 他のBaseのテーマ配下のルールは混ぜない（同名クラスの上書き事故防止）
    if (cls.some(c => c.startsWith("theme-") && c !== themeClass)) return false;
    const idRefs = [...sel.matchAll(/#([\w-]+)/g)].map(m => m[1]);
    if (idRefs.length && !idRefs.some(i => ids.has(i))) return false;
    if (!cls.length) return true; // 要素・:root・属性セレクタ等
    return cls.some(c => classes.has(c));
  }
  function extractCss(fragmentEl, themeClass, extraClasses, extraIds) {
    const classes = new Set(["base-view", themeClass, ...(extraClasses || [])]);
    const ids = new Set(extraIds || []);
    fragmentEl.querySelectorAll("*").forEach(el => {
      (el.className && typeof el.className === "string" ? el.className.split(/\s+/) : [])
        .forEach(c => c && classes.add(c));
      if (el.id) ids.add(el.id);
    });
    const keyframes = [];
    function walk(rules) {
      let out = "";
      for (const r of rules) {
        if (r.type === 1) { // style
          const sels = r.selectorText.split(",").map(s => s.trim()).filter(Boolean);
          const kept = sels.filter(s => selectorKeep(s, classes, ids, themeClass));
          if (kept.length) out += kept.join(",") + "{" + r.style.cssText + "}\n";
        } else if (r.cssRules && (r.type === 4 || r.type === 12)) { // media / supports
          const inner = walk(r.cssRules);
          if (inner) out += "@" + (r.type === 4 ? "media " + r.conditionText : "supports " + r.conditionText) + "{" + inner + "}\n";
        } else if (r.type === 7) { // keyframes: 後で参照されるものだけ残す
          keyframes.push(r);
        } else if (r.type === 5) { // font-face
          out += r.cssText + "\n";
        }
      }
      return out;
    }
    const css = walk(allRules);
    // 他Baseのkeyframesを混ぜない（DX-taro full topのdxf-*等）。
    // 残したCSSから名前が参照されるものだけ付ける。
    const haystack = css + fragmentEl.outerHTML;
    const used = keyframes.filter(r =>
      new RegExp("(^|[^\\w-])" + r.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "([^\\w-]|$)").test(haystack));
    return css + used.map(r => r.cssText + "\n").join("");
  }

  const KEY_LABELS = {
    top: "トップ", contract: "契約・ご利用案内", applications: "申し込み一覧",
    terms: "利用規約", privacy: "プライバシーポリシー", tokushoho: "特定商取引法に基づく表記",
    products: "製品ページ", courses: "コース詳細", price: "料金案内", flow: "施術の流れ",
    faq: "よくある質問", reserve: "体験予約", access: "アクセス",
    facilities: "施設案内", market: "直売所", food: "お食事", goods: "特産品・お土産",
    events: "イベント・体験", news: "お知らせ", contact: "お問い合わせ",
    rent: "賃貸物件", buy: "売買物件", detail: "物件詳細", sell: "売却の相談",
    voices: "お客様の声", company: "会社概要",
  };

  function cleanClone(el, keepScrub) {
    const c = el.cloneNode(true);
    c.querySelectorAll("script:not([data-base-keep]), .backbar, .base-cta").forEach(n => n.remove());
    if (!keepScrub) c.querySelectorAll("[class*='scrub']").forEach(n => {
      // スクラブ（書庫側の演出）はサイトのページではないので外す。
      // ただし scrub-hero 等を内包するだけの要素は残す判定が難しいため、
      // クラス名が scrub / *-scrub / *-scrub-wrap / *-scrub-hero のものだけ外す。
      if (/(^|\s)(scrub|[\w-]+-scrub(-wrap|-hero)?)(\s|$)/.test(n.className)) n.remove();
    });
    return c;
  }

  function rewriteLinks(root, baseId, keyToPath) {
    root.querySelectorAll("a[href]").forEach(a => {
      const href = a.getAttribute("href") || "";
      const m = href.match(/^#\/base\/([\w-]+)(?:\/([\w-]+))?/);
      if (m) {
        if (m[1] === baseId || m[1] === baseId + "-scrub") {
          const key = m[2] || "top";
          a.setAttribute("href", keyToPath[key] || "/");
        } else {
          a.setAttribute("href", "/");
        }
      } else if (href === "#/" || href === "#") {
        a.setAttribute("href", "/");
      } else if (href.startsWith("assets/")) {
        a.setAttribute("href", ASSET_BASE + href);
      }
    });
    root.querySelectorAll("[src], [poster]").forEach(el => {
      for (const attr of ["src", "poster"]) {
        const v = el.getAttribute(attr);
        if (v && v.startsWith("assets/")) el.setAttribute(attr, ASSET_BASE + v);
      }
    });
    root.querySelectorAll("[srcset]").forEach(el => {
      el.setAttribute("srcset", el.getAttribute("srcset").replace(/(^|[\s,])assets\//g, "$1" + ASSET_BASE + "assets/"));
    });
    root.querySelectorAll("[style]").forEach(el => {
      const v = el.getAttribute("style");
      if (v && v.includes("assets/")) el.setAttribute("style", v.replace(/url\((['"]?)assets\//g, "url($1" + ASSET_BASE + "assets/"));
    });
  }

  const fontLink = document.querySelector('link[href*="fonts.googleapis.com/css2"]');
  const fontHref = fontLink ? fontLink.getAttribute("href") : "";


  // ---- 公開Base一覧のカード情報（写真・タグ・キャッチ・説明・カテゴリ） ----
  // コンソール内Base一覧を公開サイトと同じ見た目にするための素材。
  const cardById = {};
  document.querySelectorAll("#view-index .cards .card").forEach(card => {
    const link = card.querySelector('a.open-btn[href^="#/base/"]');
    const m = link && (link.getAttribute("href") || "").match(/^#\/base\/([\w-]+)/);
    if (!m) return;
    const img = card.querySelector(".thumb img");
    const src = img ? (img.getAttribute("src") || "") : "";
    cardById[m[1]] = {
      cat: card.dataset.cat || "",
      no: (card.querySelector(".thumb .no")?.textContent || "").trim(),
      thumb: src.startsWith("assets/") ? ASSET_BASE + src : src,
      thumbAlt: img ? (img.getAttribute("alt") || "") : "",
      tags: [...card.querySelectorAll(".tags .tag")].map(t => ({
        text: t.textContent.trim(), hot: t.classList.contains("hot"),
      })),
      catch: (card.querySelector(".catch")?.textContent || "").trim(),
      desc: (card.querySelector(".desc")?.textContent || "").trim(),
      metaHtml: (card.querySelector(".meta")?.innerHTML || "").trim(),
    };
  });

  const bases = [];
  for (const sec of document.querySelectorAll("section.base-view")) {
    const baseId = sec.id.replace(/^view-/, "");
    const themeClass = [...sec.classList].find(c => c.startsWith("theme-")) || "";
    const name = (sec.querySelector(":scope .backbar .bname")?.textContent || baseId).trim();
    const genre = (sec.querySelector(":scope .backbar .bno")?.textContent || "").trim();

    // ナビのラベル（data-gnav -> 表示名）
    const navLabels = {};
    own(sec, ".bnav a[data-gnav]").forEach(a => {
      const k = a.dataset.gnav;
      if (!(k in navLabels)) navLabels[k] = a.textContent.trim();
    });

    // ページの素（key と要素と、ページに付ける周辺パーツ）
    const nav = own(sec, ".bnav")[0] || null;
    const legal = own(sec, ".legal-bar")[0] || null;
    const fesBg = own(sec, ".fesx-bg")[0] || null;
    let rawPages = []; // {key, el, around: [els before], after: [els after]}

    const gpages = own(sec, ".gpage[data-gpage]");
    if (baseId === "esthe") {
      const keys = ["top", "courses", "price", "flow", "faq", "reserve", "access",
                    "contract", "applications", "terms", "privacy", "tokushoho"];
      const esxNav = own(sec, ".esx-nav")[0] || null;
      own(sec, ".esx-page").forEach((el, i) => {
        rawPages.push({ key: keys[i] || ("page" + (i + 1)), el, around: [esxNav], after: [legal] });
      });
    } else if (baseId === "roadside" || baseId === "estate") {
      const root = [...sec.children].find(c => /-root$/.test(c.className) && c.querySelector("main"));
      const header = root.querySelector(":scope > header");
      const footer = root.querySelector(":scope > footer");
      const tabbar = root.querySelector(":scope > nav");
      const innerSel = baseId === "roadside" ? ".roadside-gpage" : ".estate-gpage";
      const roadKeys = ["top", "facilities", "market", "food", "goods", "events", "news", "access", "contact"];
      [...root.querySelectorAll(":scope > main > " + innerSel)].forEach((el, i) => {
        let key;
        if (baseId === "roadside") key = roadKeys[i] || ("page" + (i + 1));
        else key = (el.id || "").replace(/^estate-view-/, "") || ("page" + (i + 1));
        if (key === "home") key = "top";
        rawPages.push({ key, el, around: [nav, header], after: [footer, tabbar], mainWrap: true });
      });
      gpages.forEach(el => rawPages.push({ key: el.dataset.gpage, el, around: [nav], after: [legal] }));
    } else {
      gpages.forEach(el => rawPages.push({
        key: el.dataset.gpage, el,
        around: [fesBg, nav], after: [legal],
      }));
    }

    const keyToPath = {};
    rawPages.forEach(p => { keyToPath[p.key] = p.key === "top" ? "/" : "/" + p.key + "/"; });

    // JS描画BaseのCSSは #view-<id> .<id>-root 配下指定が多いので、
    // ラッパーに同じIDとrootクラスを持たせてそのまま効かせる。
    const rootEl = [...sec.children].find(c => /-root$/.test(c.className) && c.outerHTML.length > 3000);
    const rootClass = rootEl ? rootEl.className.trim() : "";

    // スクラブ版（動画スクラブ）はトップページのヒーロー演出。公開側で
    // 「動画スクラブ版で見る」があるBaseだけ、詳細プレビュー用に抽出する。
    // 採用されるページHTMLにはスクラブを含めない（通常版を採用する）。
    const scrubCont = own(sec,
      ".scrub, [class*='-scrub-wrap'], .curry-scrub, .bicycle-scrub, " +
      ".yaoya-scrub-hero, .tuning-scrub, .soba-hero-scrub")[0] || null;
    const hasScrub = !!own(sec, ".ver-switch").length && !!scrubCont;

    // 公開側詳細ヘッダー（backbar）の色。コンソール詳細ヘッダーを同じ感じにする。
    const backbar = own(sec, ".backbar")[0] || null;
    const backbtn = own(sec, ".backbar .backbtn")[0] || null;
    const bar = backbar ? {
      bg: getComputedStyle(backbar).backgroundColor,
      color: getComputedStyle(backbar).color,
      btnBg: backbtn ? getComputedStyle(backbtn).backgroundColor : "",
      btnColor: backbtn ? getComputedStyle(backbtn).color : "",
    } : null;

    function makePageHtml(p, scrubMode) {
      const heading = (p.el.querySelector("h1,h2")?.textContent || "").trim().replace(/\s+/g, " ");
      const title = p.key === "top" ? "トップ"
        : (navLabels[p.key] || KEY_LABELS[p.key] || heading.slice(0, 40) || p.key);

      const wrap = document.createElement("section");
      wrap.className = "base-view " + themeClass + (scrubMode ? " scrub-on" : "");
      wrap.id = sec.id;
      // CSSは #view-<id> .<id>-root 配下指定なので、root要素を一段挟む。
      // ページ本体がroot内にあるBase（カレー等）は全部root内、
      // rootがサイト本体のBase（道の駅/不動産）はbnav・法務バーだけroot外。
      const pageInRoot = !!(rootEl && rootEl.contains(p.el));
      let host = wrap;
      if (rootClass && pageInRoot) {
        host = document.createElement("div");
        host.className = rootClass;
        wrap.appendChild(host);
      }
      const addPart = el => { if (el) host.appendChild(cleanClone(el, scrubMode)); };
      const addOuter = el => { if (el) wrap.appendChild(cleanClone(el, scrubMode)); };
      if (rootClass && !pageInRoot && p.mainWrap) {
        // around = [bnav, header], after = [footer, tabbar]
        addOuter(p.around[0]);
        host = document.createElement("div");
        host.className = rootClass;
        wrap.appendChild(host);
        addPart(p.around[1]);
      } else {
        p.around.forEach(addPart);
      }
      // スクラブがページ外（セクション直下やroot直下）にあるBaseは、
      // ページの前にスクラブ本体を入れる。ページ内にあるBaseは保持で足りる。
      if (scrubMode && scrubCont && !p.el.contains(scrubCont)) {
        const scrubClone = cleanClone(scrubCont, true);
        if (rootClass && host.className !== rootClass) {
          // スクラブCSSが .<id>-root 配下前提のBase（ラーメン等）は、
          // rootの外に置くとステージ/シーン/キャプションのCSSが全て
          // 効かなくなる。公開側の祖先関係どおりrootで包む。
          const rootWrap = document.createElement("div");
          rootWrap.className = rootClass;
          rootWrap.appendChild(scrubClone);
          host.appendChild(rootWrap);
        } else {
          host.appendChild(scrubClone);
        }
      }
      const pageClone = cleanClone(p.el, scrubMode);
      pageClone.removeAttribute("hidden");
      if (pageClone.style) pageClone.style.removeProperty("display");
      if (p.mainWrap) {
        const main = document.createElement("main");
        main.appendChild(pageClone);
        host.appendChild(main);
      } else {
        host.appendChild(pageClone);
      }
      if (rootClass && !pageInRoot && !p.mainWrap) {
        p.after.forEach(addOuter);
      } else {
        p.after.forEach(addPart);
      }
      rewriteLinks(wrap, baseId, keyToPath);

      const css = extractCss(wrap, themeClass,
        [...(rootClass ? [rootClass] : []), ...(scrubMode ? ["scrub-on"] : [])], [sec.id]);
      const engine = scrubMode
        ? "<script>window.__scrubCaps=" +
          JSON.stringify(baseId === "curry" ? curryCaps : null) +
          ";</script>\n<script>" + SCRUB_ENGINE + "</script>\n"
        : "";
      const html = "<!DOCTYPE html>\n<html lang=\"ja\">\n<head>\n<meta charset=\"UTF-8\">\n" +
        "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n" +
        "<title>" + title + " | " + name + (scrubMode ? "（動画スクラブ版）" : "") + "</title>\n" +
        (fontHref ? "<link rel=\"stylesheet\" href=\"" + fontHref + "\">\n" : "") +
        "<style>\n" + css +
        "html,body{margin:0;padding:0}\n" +
        ".gpage,.esx-page,.roadside-gpage,.estate-gpage{display:block!important}\n" +
        // 公開Base一覧では上部backbar（約49px）の下にサイトヘッダーが
        // stickyする前提で top:48〜50px が付いている。抽出ページには
        // backbarが無いので、そのままだとヘッダーが48px下にずれ、
        // ヒーローに重なる。単体サイトとして先頭に付くよう戻す。
        ".bnav,.esx-nav,header.bankin-site,header.curry-site," +
        "header.estate-site,header.ramen-site,header.roadside-site," +
        "header.soba-site,header.sushi-site-head,header.yaoya-site," +
        ".usedcar-topbar,#view-bicycle .bicycle-root header," +
        "#view-tuning .tuning-root header{top:0!important}\n" +
        "#view-estate .estate-root .estate-sticky-cta{top:72px!important}\n" +
        "</style>\n</head>\n<body>\n" + wrap.outerHTML + "\n" + engine + "</body>\n</html>";
      return { key: p.key, path: keyToPath[p.key], title, html };
    }

    const pages = rawPages.map(p => makePageHtml(p, false));
    const topRaw = rawPages.find(p => p.key === "top") || rawPages[0];
    const scrubHtml = hasScrub && topRaw ? makePageHtml(topRaw, true).html : null;

    bases.push({ id: baseId, name, genre, card: cardById[baseId] || null, bar, hasScrub, scrubHtml, pages });
  }
  return bases;
}
"""


def main():
    src = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_SRC
    os.makedirs(OUT_DIR, exist_ok=True)
    # カレーのスクラブはキャプションがJS内のCAPS配列にあるので、そこから取る
    curry_caps = None
    with open(src, encoding="utf-8") as f:
        m = re.search(r"var CAPS = \[(.*?)\];", f.read(), re.S)
    if m:
        curry_caps = [
            {"t": t, "s": s}
            for t, s in re.findall(r'\{t:"([^"]*)",\s*s:"([^"]*)"\}', m.group(1))
        ] or None
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
        page = browser.new_page()
        page.goto("file://" + src)
        page.wait_for_timeout(2500)
        bases = page.evaluate(EXTRACT_JS, curry_caps)
        browser.close()

    index = []
    total_bytes = 0
    for base in bases:
        payload = {
            "id": base["id"],
            "name": base["name"],
            "genre": base["genre"],
            "card": base.get("card"),
            "bar": base.get("bar"),
            "hasScrub": bool(base.get("hasScrub")),
            "scrubHtml": base.get("scrubHtml"),
            "pages": [
                {"path": p["path"], "title": p["title"], "html": p["html"]}
                for p in base["pages"]
            ],
        }
        path = os.path.join(OUT_DIR, base["id"] + ".json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False)
        size = os.path.getsize(path)
        total_bytes += size
        index.append({
            "id": base["id"],
            "name": base["name"],
            "genre": base["genre"],
            "card": base.get("card"),
            "bar": base.get("bar"),
            "hasScrub": bool(base.get("hasScrub")),
            "pages": [{"path": p["path"], "title": p["title"]} for p in base["pages"]],
        })
        print(f"{base['id']:12s} {base['name']}  {len(base['pages'])} pages  {size/1024:.0f} KB  "
              f"scrub={'yes' if base.get('scrubHtml') else 'no'}  "
              f"paths={[p['path'] for p in base['pages']]}")

    with open(os.path.join(OUT_DIR, "index.json"), "w", encoding="utf-8") as f:
        json.dump({"bases": index}, f, ensure_ascii=False)

    # デプロイ後にブラウザが古い bases/*.json を掴まないよう、生成データの
    # ハッシュをコンソールの取得URLバージョンへ反映する。
    digest = hashlib.sha256()
    for path in sorted(glob.glob(os.path.join(OUT_DIR, "*.json"))):
        digest.update(os.path.basename(path).encode("utf-8"))
        with open(path, "rb") as f:
            digest.update(f.read())
    version = digest.hexdigest()[:12]
    console_path = os.path.join(HERE, "..", "public", "index.html")
    with open(console_path, encoding="utf-8") as f:
        console_html = f.read()
    console_html, replaced = re.subn(
        r'const BASES_DATA_VERSION = "[^"]*";',
        f'const BASES_DATA_VERSION = "{version}";',
        console_html,
        count=1,
    )
    if replaced != 1:
        raise RuntimeError("BASES_DATA_VERSION が public/index.html に見つかりません")
    with open(console_path, "w", encoding="utf-8") as f:
        f.write(console_html)

    print(f"\n{len(bases)} bases, total {total_bytes/1024/1024:.1f} MB -> {os.path.normpath(OUT_DIR)}")
    print(f"BASES_DATA_VERSION={version}")


if __name__ == "__main__":
    main()
