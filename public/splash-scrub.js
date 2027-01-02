// 立ち上げ画面の全画面スクラブ（お客さん画面・モバイルオーダー・管理画面見本で共用）。
// 全画面画像を最大5枚、フェード＋横回転（mottecoのスマホでぐるっと回る感じ）で
// 切り替え、最後はフェードしながらメイン画面になる。
// 操作: そのまま見ていれば自動で進む。指で横に引くとスクラブ（引いた分だけ進む）。
// スクロールではなく、もう一度タップするとすぐにメイン画面に切り替わる。
(function (global) {
  "use strict";
  var CSS = [
    ".dx-splash{position:absolute;inset:0;overflow:hidden;background:#fffaf3;color:#222;",
    "  font-family:-apple-system,BlinkMacSystemFont,\"Hiragino Sans\",\"Noto Sans JP\",sans-serif;",
    "  perspective:900px;cursor:pointer;touch-action:pan-y;user-select:none;-webkit-user-select:none;",
    "  opacity:1;transition:opacity .55s ease}",
    ".dx-splash.dx-splash-done{opacity:0;pointer-events:none}",
    ".dx-splash-layer{position:absolute;inset:0;will-change:transform,opacity;transform-origin:center}",
    ".dx-splash-layer img{width:100%;height:100%;object-fit:cover;display:block;pointer-events:none}",
    ".dx-splash-shade{position:absolute;inset:0;z-index:110;pointer-events:none;",
    "  background:linear-gradient(180deg,rgba(0,0,0,.18),rgba(0,0,0,0) 32%,rgba(0,0,0,0) 55%,rgba(0,0,0,.72))}",
    ".dx-splash-text{position:absolute;z-index:120;left:20px;right:20px;bottom:64px;text-align:center;color:#fff;",
    "  font-size:clamp(22px,6vw,34px);font-weight:900;line-height:1.4;pointer-events:none;",
    "  text-shadow:0 2px 14px rgba(0,0,0,.72)}",
    ".dx-splash-noimg .dx-splash-text{bottom:auto;top:50%;transform:translateY(-50%);color:inherit;text-shadow:none}",
    ".dx-splash-dots{position:absolute;z-index:120;left:0;right:0;bottom:38px;display:flex;gap:7px;justify-content:center;pointer-events:none}",
    ".dx-splash-dots i{width:8px;height:8px;border-radius:99px;background:rgba(255,255,255,.45);transition:all .3s}",
    ".dx-splash-dots i.on{width:24px;background:#fff}",
    ".dx-splash-noimg .dx-splash-dots i{background:rgba(0,0,0,.18)}",
    ".dx-splash-noimg .dx-splash-dots i.on{background:rgba(0,0,0,.72)}",
    ".dx-splash-hint{position:absolute;z-index:120;left:0;right:0;bottom:14px;text-align:center;color:rgba(255,255,255,.9);",
    "  font-size:12px;font-weight:700;pointer-events:none;text-shadow:0 1px 8px rgba(0,0,0,.5)}",
    ".dx-splash-noimg .dx-splash-hint{color:inherit;opacity:.6;text-shadow:none}",
  ].join("\n");
  var styleDone = false;
  function ensureStyle() {
    if (styleDone || typeof document === "undefined") return;
    styleDone = true;
    var st = document.createElement("style");
    st.textContent = CSS;
    document.head.appendChild(st);
  }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  // el の中に立ち上げ画面を出す。opts: {images, text, backgroundColor, color,
  //   hint, intervalMs, onDone}。戻り値 {finish, restart, destroy, progress}
  function mount(el, opts) {
    ensureStyle();
    opts = opts || {};
    var images = (Array.isArray(opts.images) ? opts.images : []).filter(Boolean).slice(0, 5);
    var interval = opts.intervalMs || 1500;
    var reduced = typeof matchMedia !== "undefined"
      && matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.innerHTML = "";
    var root = document.createElement("div");
    root.className = "dx-splash" + (images.length ? "" : " dx-splash-noimg");
    root.style.background = opts.backgroundColor || "#fffaf3";
    if (opts.color) root.style.color = opts.color;
    root.setAttribute("role", "button");
    root.setAttribute("aria-label", opts.hint || "タップでメイン画面へ");
    var layers = images.map(function (url) {
      var layer = document.createElement("div");
      layer.className = "dx-splash-layer";
      var img = document.createElement("img");
      img.src = url; img.alt = ""; img.draggable = false;
      img.onerror = function () { layer.style.display = "none"; };
      layer.appendChild(img);
      root.appendChild(layer);
      return layer;
    });
    if (images.length) {
      var shade = document.createElement("div");
      shade.className = "dx-splash-shade";
      root.appendChild(shade);
    }
    if (opts.text) {
      var text = document.createElement("div");
      text.className = "dx-splash-text";
      text.textContent = opts.text;
      root.appendChild(text);
    }
    var dots = null;
    if (images.length > 1) {
      dots = document.createElement("div");
      dots.className = "dx-splash-dots";
      dots.innerHTML = images.map(function () { return "<i></i>"; }).join("");
      root.appendChild(dots);
    }
    var hint = document.createElement("div");
    hint.className = "dx-splash-hint";
    hint.textContent = opts.hint || "タップでメイン画面へ";
    root.appendChild(hint);
    el.appendChild(root);

    var progress = 0; // 0 〜 images.length-1 の小数。スクラブ位置
    var finished = false;
    var raf = 0, timer = 0, resumeTimer = 0;
    var anim = null; // {from,to,start,dur,after}
    function render() {
      layers.forEach(function (layer, i) {
        var d = i - progress;
        var ad = Math.abs(d);
        layer.style.opacity = String(Math.max(0, 1 - ad));
        layer.style.transform = reduced ? "none"
          : "translateX(" + (d * 16) + "%) rotateY(" + (d * -20) + "deg) scale("
            + (1 - Math.min(ad, 1) * 0.05) + ")";
        layer.style.zIndex = String(100 - Math.round(ad * 10));
        layer.style.visibility = ad >= 1 ? "hidden" : "visible";
      });
      if (dots) {
        var idx = Math.round(progress);
        Array.prototype.forEach.call(dots.children, function (dot, i) {
          dot.className = i === idx ? "on" : "";
        });
      }
    }
    function stopAnim() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0; anim = null;
      clearTimeout(timer); clearTimeout(resumeTimer);
    }
    function animateTo(to, dur, after) {
      stopAnim();
      if (reduced || dur <= 0) { progress = to; render(); if (after) after(); return; }
      anim = { from: progress, to: to, start: performance.now(), dur: dur, after: after };
      var step = function (now) {
        if (!anim || finished) return;
        var t = Math.min(1, (now - anim.start) / anim.dur);
        var e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; // easeInOut
        progress = anim.from + (anim.to - anim.from) * e;
        render();
        if (t < 1) { raf = requestAnimationFrame(step); return; }
        var done = anim.after; anim = null; raf = 0;
        if (done) done();
      };
      raf = requestAnimationFrame(step);
    }
    function finish(reason) {
      if (finished) return;
      finished = true;
      stopAnim();
      root.classList.add("dx-splash-done");
      if (opts.onDone) opts.onDone(reason || "auto");
      timer = setTimeout(function () { root.style.display = "none"; }, 600);
    }
    function play() {
      if (finished) return;
      if (!images.length) { timer = setTimeout(finish, reduced ? 500 : 1100); return; }
      var next = Math.floor(progress) + 1;
      if (next >= images.length) {
        // 最後の1枚を見せてから、フェードしながらメイン画面へ
        timer = setTimeout(finish, reduced ? 500 : interval);
        return;
      }
      timer = setTimeout(function () {
        animateTo(next, reduced ? 0 : 850, play);
      }, Math.max(0, interval - 850));
    }
    // タップ（もう一度タップ）ですぐメイン画面へ。横に引くとスクラブ。
    var drag = null;
    root.addEventListener("pointerdown", function (e) {
      drag = { x: e.clientX, y: e.clientY, start: progress, t: Date.now(), moved: false };
      stopAnim();
      try { root.setPointerCapture(e.pointerId); } catch (_) {}
    });
    root.addEventListener("pointermove", function (e) {
      if (!drag) return;
      var dx = e.clientX - drag.x;
      if (Math.abs(dx) > 8 || Math.abs(e.clientY - drag.y) > 8) drag.moved = true;
      if (!drag.moved || images.length < 2) return;
      var w = root.clientWidth || 360;
      progress = Math.max(0, Math.min(images.length - 1, drag.start - (dx / w) * 1.4));
      render();
    });
    function endDrag(e) {
      if (!drag) return;
      var wasDrag = drag.moved && images.length > 1;
      var quick = Date.now() - drag.t < 600;
      drag = null;
      if (!wasDrag && quick) { finish("tap"); return; } // タップですぐメイン画面
      // 引いた所に一番近い画像へ寄せて、少し置いて自動再生に戻る
      animateTo(Math.round(progress), 320, function () {
        resumeTimer = setTimeout(play, 1400);
      });
    }
    root.addEventListener("pointerup", endDrag);
    root.addEventListener("pointercancel", endDrag);
    render();
    play();
    return {
      finish: function () { finish("tap"); },
      restart: function () {
        finished = false;
        root.style.display = "";
        root.classList.remove("dx-splash-done");
        progress = 0; render(); play();
      },
      destroy: function () { stopAnim(); finished = true; el.innerHTML = ""; },
      progress: function () { return progress; },
    };
  }
  global.DxSplashScrub = { mount: mount, MAX: 5 };
})(typeof window !== "undefined" ? window : globalThis);
