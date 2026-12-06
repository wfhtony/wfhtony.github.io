/*!
 * img-viewer.js — 圖片檢視彈窗（主題色 / 可拖拽 / 可縮放 / 相簿切換）
 *
 * 由 layout/_partial/after-footer.ejs 於 theme.img_viewer.enable 時載入，
 * 設定由同一頁輸出的 window.IMG_VIEWER 提供。
 *
 * 設計要點
 * - 事件委派（document 層）：加密文章解密後才注入的圖片一樣可以點開
 * - 不攔截 Ctrl / Cmd / Shift / Alt 或中鍵點擊：保留瀏覽器原生「開新分頁」
 * - 尊重作者原本的圖片連結：不是 .fancybox 的 <a> 不接管
 * - 漸進增強：沒有 JS 時，文章圖片仍是一般的 <a href="原圖">
 */
(function () {
  'use strict';

  var cfg = window.IMG_VIEWER;
  if (!cfg || !cfg.enable) return;

  /* ---------------------------------------------------------------- 設定 */

  function num(v, d) {
    return (typeof v === 'number' && isFinite(v)) ? v : d;
  }

  var MIN_ZOOM = num(cfg.min_zoom, 0.5);
  var MAX_ZOOM = num(cfg.max_zoom, 8);
  var STEP = 0.25;      // 工具列 / 鍵盤縮放級距
  var DBL_ZOOM = 2;     // 原圖已能完整顯示時的雙擊倍率
  var EDGE = 48;        // 拖拽時至少留在視窗內的像素
  var GALLERY = cfg.gallery !== false;
  var DRAGGABLE = cfg.draggable !== false;
  var WHEEL_ZOOM = cfg.wheel_zoom !== false;
  var SHOW_CAPTION = cfg.show_caption !== false;

  var ICON = {
    minus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 11h14v2H5z"/></svg>',
    plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z"/></svg>',
    open: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 3h8v8h-2V6.4l-8.3 8.3-1.4-1.4L17.6 5H13zM5 5h6v2H7v10h10v-4h2v6H5z"/></svg>',
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18.3 5.7 12 12l6.3 6.3-1.4 1.4L10.6 13.4 4.3 19.7 2.9 18.3 9.2 12 2.9 5.7 4.3 4.3l6.3 6.3 6.3-6.3z"/></svg>',
    prev: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.4 7.4 14 6l-6 6 6 6 1.4-1.4L10.8 12z"/></svg>',
    next: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.6 16.6 10 18l6-6-6-6-1.4 1.4L13.2 12z"/></svg>'
  };

  /* ---------------------------------------------------------------- 狀態 */

  var overlay = null;
  var stage = null;
  var imgEl = null;
  var captionEl = null;
  var counterEl = null;
  var zoomLabel = null;
  var prevBtn = null;
  var nextBtn = null;
  var closeBtn = null;

  var items = [];
  var index = 0;
  var scale = 1;
  var fitScale = 0;
  var tx = 0;
  var ty = 0;
  var isOpen = false;
  var lastFocus = null;
  var rafId = 0;
  var scrollbarPad = 0;
  var savedScrollY = 0;

  var activePointers = [];
  var dragState = null;
  var pinchState = null;

  /* ---------------------------------------------------------------- 工具 */

  function vw() { return window.innerWidth; }
  function vh() { return window.innerHeight; }

  function clampScale(s) {
    // 讓適窗倍率始終可達，即使長圖需要縮到設定的下限以下。
    var min = Math.min(MIN_ZOOM, fitScale);
    var max = Math.max(MAX_ZOOM, fitScale);
    return Math.min(max, Math.max(min, s));
  }

  function measureFitScale() {
    if (!imgEl.naturalWidth || !imgEl.naturalHeight) return 0;
    return Math.min(1, vw() * 0.92 / imgEl.naturalWidth, vh() * 0.88 / imgEl.naturalHeight);
  }

  function setTransform() {
    if (!imgEl) return;
    if (!fitScale) {
      imgEl.style.width = '';
      imgEl.style.height = '';
      imgEl.style.transform = '';
      return;
    }
    // 直接以目標寬高繪製，避免放大適窗時已縮小的圖層。
    var width = imgEl.naturalWidth * scale;
    var height = imgEl.naturalHeight * scale;
    imgEl.style.width = width + 'px';
    imgEl.style.height = height + 'px';

    var x = tx;
    var y = ty;
    if (scale === 1) {
      // 原尺寸時將左上角對齊裝置像素，避免半像素位置造成插值。
      var dpr = window.devicePixelRatio || 1;
      var left = (vw() - width) / 2 + tx;
      var top = (vh() - height) / 2 + ty;
      x += Math.round(left * dpr) / dpr - left;
      y += Math.round(top * dpr) / dpr - top;
    }
    imgEl.style.transform = x || y ? 'translate(' + x + 'px,' + y + 'px)' : '';
  }

  function scheduleTransform() {
    if (rafId) return;
    rafId = window.requestAnimationFrame(function () {
      rafId = 0;
      setTransform();
    });
  }

  // 拖拽時至少保留 EDGE 像素在視窗內，避免圖片被拖到完全看不見
  function clampPan() {
    if (!imgEl) return;
    var w = imgEl.naturalWidth * scale;
    var h = imgEl.naturalHeight * scale;
    var maxX = Math.max(0, (vw() + w) / 2 - EDGE);
    var maxY = Math.max(0, (vh() + h) / 2 - EDGE);
    tx = Math.min(maxX, Math.max(-maxX, tx));
    ty = Math.min(maxY, Math.max(-maxY, ty));
  }

  function resetView() {
    scale = fitScale || 1;
    tx = 0;
    ty = 0;
    setTransform();
    updateToolbar();
  }

  // 以 (cx, cy) 為錨點縮放：游標底下的那一點保持不動
  function zoomAt(cx, cy, next) {
    if (!fitScale) return;
    next = clampScale(next);
    if (Math.abs(next - scale) < 0.0001) return;
    var k = next / scale;
    tx += (cx - vw() / 2 - tx) * (1 - k);
    ty += (cy - vh() / 2 - ty) * (1 - k);
    scale = next;
    clampPan();
    scheduleTransform();
    updateToolbar();
  }

  function updateToolbar() {
    if (!overlay) return;
    zoomLabel.textContent = fitScale ? (scale < 0.01 ? '<1%' : Math.round(scale * 100) + '%') : '—';
    var multi = items.length > 1;
    prevBtn.hidden = !multi;
    nextBtn.hidden = !multi;
    counterEl.hidden = !multi;
    counterEl.textContent = (index + 1) + ' / ' + items.length;
  }

  /* ------------------------------------------------------------ DOM 建構 */

  function mkButton(act, html, title, fn) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'img-viewer-btn' + (act === 'zoom-value' ? ' img-viewer-zoom-value' : '');
    b.setAttribute('data-act', act);
    if (title) {
      b.setAttribute('title', title);
      b.setAttribute('aria-label', title);
    }
    b.innerHTML = html;
    if (fn) {
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        fn();
      });
    }
    return b;
  }

  function ensureOverlay() {
    if (overlay) return;

    overlay = document.createElement('div');
    overlay.className = 'img-viewer';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', '圖片檢視');
    overlay.setAttribute('aria-hidden', 'true');
    if (cfg.backdrop_opacity != null) {
      overlay.style.setProperty('--iv-backdrop-opacity', String(cfg.backdrop_opacity));
    }

    var backdrop = document.createElement('div');
    backdrop.className = 'img-viewer-backdrop';
    backdrop.addEventListener('click', close);

    stage = document.createElement('figure');
    stage.className = 'img-viewer-stage';

    imgEl = document.createElement('img');
    imgEl.className = 'img-viewer-img';
    imgEl.alt = '';
    imgEl.draggable = false;
    imgEl.addEventListener('load', function () {
      imgEl.classList.remove('loading');
      fitScale = measureFitScale();
      resetView();
    });
    imgEl.addEventListener('error', function () {
      imgEl.classList.remove('loading');
    });

    captionEl = document.createElement('figcaption');
    captionEl.className = 'img-viewer-caption';

    stage.appendChild(imgEl);

    prevBtn = mkButton('prev', ICON.prev, '上一張（←）', function () { go(-1); });
    prevBtn.classList.add('img-viewer-nav', 'prev');
    nextBtn = mkButton('next', ICON.next, '下一張（→）', function () { go(1); });
    nextBtn.classList.add('img-viewer-nav', 'next');

    var zoomOut = mkButton('zoom-out', ICON.minus, '縮小（-）', function () {
      zoomAt(vw() / 2, vh() / 2, scale * (1 - STEP));
    });
    zoomLabel = mkButton('zoom-value', '—', '縮放至適合視窗（0）', resetView);
    var zoomIn = mkButton('zoom-in', ICON.plus, '放大（+）', function () {
      zoomAt(vw() / 2, vh() / 2, scale * (1 + STEP));
    });
    var openBtn = mkButton('open', ICON.open, '在新分頁開啟原圖', function () {
      var it = items[index];
      // 導覽的 Referer 不受 <img> 屬性影響 → 來源圖要求 no-referrer 時一併帶 noreferrer
      if (it) {
        window.open(it.src, '_blank',
          it.policy === 'no-referrer' ? 'noopener,noreferrer' : 'noopener');
      }
    });
    closeBtn = mkButton('close', ICON.close, '關閉（Esc）', close);

    var bar = document.createElement('div');
    bar.className = 'img-viewer-toolbar';
    bar.appendChild(zoomOut);
    bar.appendChild(zoomLabel);
    bar.appendChild(zoomIn);
    bar.appendChild(openBtn);
    bar.appendChild(closeBtn);

    counterEl = document.createElement('div');
    counterEl.className = 'img-viewer-counter';

    overlay.appendChild(backdrop);
    overlay.appendChild(stage);
    overlay.appendChild(captionEl);
    overlay.appendChild(prevBtn);
    overlay.appendChild(nextBtn);
    overlay.appendChild(bar);
    overlay.appendChild(counterEl);

    stage.addEventListener('pointerdown', onPointerDown);
    stage.addEventListener('pointermove', onPointerMove);
    stage.addEventListener('pointerup', onPointerUp);
    stage.addEventListener('pointercancel', onPointerUp);
    stage.addEventListener('wheel', onWheel, { passive: false });
    stage.addEventListener('dblclick', onDblClick);

    document.body.appendChild(overlay);
  }

  /* ----------------------------------------------------------- 開關 / 相簿 */

  // <img> 本身不可聚焦，關閉後焦點要還給可聚焦的祖先（通常是包住它的 <a>）
  function focusTargetFor(el) {
    if (!el) return null;
    if (el.tagName === 'IMG' && el.closest) {
      var a = el.closest('a');
      if (a) return a;
    }
    return el;
  }

  function open(list, i, trigger) {
    ensureOverlay();
    items = list;
    lastFocus = focusTargetFor(trigger) || document.activeElement;
    isOpen = true;
    document.documentElement.classList.add('img-viewer-open');
    lockScroll(true);
    void overlay.offsetHeight; // 觸發 reflow，讓開啟的 transition 生效
    overlay.classList.add('on');
    overlay.removeAttribute('aria-hidden');
    load(i);
    if (closeBtn) closeBtn.focus();
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    overlay.classList.remove('on');
    overlay.setAttribute('aria-hidden', 'true');
    document.documentElement.classList.remove('img-viewer-open');
    lockScroll(false);
    if (lastFocus && typeof lastFocus.focus === 'function') {
      try { lastFocus.focus({ preventScroll: true }); } catch (e) { lastFocus.focus(); }
    }
    window.setTimeout(function () {
      if (!isOpen && imgEl) {
        imgEl.removeAttribute('src');
        fitScale = 0;
        resetView();
      }
    }, 260);
  }

  // 鎖捲動時補回 scrollbar 寬度，避免背景頁面水平位移
  function lockScroll(on) {
    if (on) {
      savedScrollY = window.pageYOffset || document.documentElement.scrollTop || 0;
      scrollbarPad = vw() - document.documentElement.clientWidth;
      if (scrollbarPad > 0) document.body.style.paddingRight = scrollbarPad + 'px';
    } else {
      document.body.style.paddingRight = '';
      scrollbarPad = 0;
      // 保險：萬一鎖定／解鎖過程中瀏覽器把捲動位置歸零，補回原位
      if (savedScrollY > 0 &&
          (window.pageYOffset || document.documentElement.scrollTop || 0) === 0) {
        window.scrollTo(0, savedScrollY);
      }
    }
  }

  function go(delta) {
    if (items.length < 2) return;
    load((index + delta + items.length) % items.length);
  }

  function load(i) {
    var it = items[i];
    if (!it) return;
    index = i;
    fitScale = 0;
    imgEl.classList.add('loading');
    applyPolicy(imgEl, it.policy);
    imgEl.src = it.src;
    imgEl.alt = it.alt || '';
    if (SHOW_CAPTION && it.alt) {
      captionEl.textContent = it.alt;
      captionEl.hidden = false;
    } else {
      captionEl.textContent = '';
      captionEl.hidden = true;
    }
    resetView();
    preload(i + 1);
    preload(i - 1);
  }

  function preload(i) {
    if (items.length < 2) return;
    var it = items[(i + items.length) % items.length];
    if (!it || !it.src) return;
    var im = new Image();
    applyPolicy(im, it.policy);
    im.src = it.src;
  }

  /* ----------------------------------------------------------- 拖拽 / 縮放 */

  function findPointer(id) {
    for (var i = 0; i < activePointers.length; i++) {
      if (activePointers[i].id === id) return activePointers[i];
    }
    return null;
  }

  function indexOfPointer(id) {
    for (var i = 0; i < activePointers.length; i++) {
      if (activePointers[i].id === id) return i;
    }
    return -1;
  }

  function onPointerDown(e) {
    if (!fitScale) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (stage.setPointerCapture) {
      try { stage.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    }
    activePointers.push({ id: e.pointerId, x: e.clientX, y: e.clientY });

    if (activePointers.length >= 2) {
      startPinch();
    } else if (DRAGGABLE) {
      dragState = { x: e.clientX, y: e.clientY, tx: tx, ty: ty };
      stage.classList.add('dragging');
    }
    e.preventDefault();
  }

  function onPointerMove(e) {
    var p = findPointer(e.pointerId);
    if (!p) return;
    p.x = e.clientX;
    p.y = e.clientY;

    if (pinchState && activePointers.length >= 2) {
      var a = activePointers[0];
      var b = activePointers[1];
      var dist = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
      var midX = (a.x + b.x) / 2;
      var midY = (a.y + b.y) / 2;
      scale = clampScale(pinchState.scale * (dist / pinchState.dist));
      tx = pinchState.tx + (midX - pinchState.midX);
      ty = pinchState.ty + (midY - pinchState.midY);
      clampPan();
      scheduleTransform();
      updateToolbar();
      e.preventDefault();
      return;
    }

    if (dragState) {
      tx = dragState.tx + (e.clientX - dragState.x);
      ty = dragState.ty + (e.clientY - dragState.y);
      clampPan();
      scheduleTransform();
      e.preventDefault();
    }
  }

  function onPointerUp(e) {
    var i = indexOfPointer(e.pointerId);
    if (i >= 0) activePointers.splice(i, 1);
    if (activePointers.length < 2) pinchState = null;

    if (activePointers.length === 0) {
      dragState = null;
      stage.classList.remove('dragging');
    } else if (DRAGGABLE) {
      var p = activePointers[0];
      dragState = { x: p.x, y: p.y, tx: tx, ty: ty };
    }
  }

  function startPinch() {
    var a = activePointers[0];
    var b = activePointers[1];
    pinchState = {
      dist: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
      scale: scale,
      tx: tx,
      ty: ty,
      midX: (a.x + b.x) / 2,
      midY: (a.y + b.y) / 2
    };
    dragState = null;
    stage.classList.remove('dragging');
  }

  function onWheel(e) {
    if (!WHEEL_ZOOM) return;
    e.preventDefault();
    var unit = e.deltaMode === 1 ? 0.05 : 0.0018;
    zoomAt(e.clientX, e.clientY, scale * Math.exp(-e.deltaY * unit));
  }

  function onDblClick(e) {
    e.preventDefault();
    if (scale > fitScale + 0.0001) {
      resetView();
    } else {
      zoomAt(e.clientX, e.clientY, fitScale < 0.9999 ? 1 : DBL_ZOOM);
    }
  }

  function onResize() {
    if (!isOpen || !fitScale) return;
    var wasFitted = scale === fitScale && tx === 0 && ty === 0;
    fitScale = measureFitScale();
    if (wasFitted) {
      resetView();
      return;
    }
    clampPan();
    setTransform();
  }

  /* ------------------------------------------------------------- 鍵盤操作 */

  function onKeyDown(e) {
    if (!isOpen) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); return; }
    if (e.key === 'ArrowRight') { e.preventDefault(); go(1); return; }
    if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      zoomAt(vw() / 2, vh() / 2, scale * (1 + STEP));
      return;
    }
    if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      zoomAt(vw() / 2, vh() / 2, scale * (1 - STEP));
      return;
    }
    if (e.key === '0') { e.preventDefault(); resetView(); return; }
    if (e.key === 'Tab') trapTab(e);
  }

  function trapTab(e) {
    var f = overlay.querySelectorAll('button:not([hidden])');
    if (!f.length) return;
    var first = f[0];
    var last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  /* ------------------------------------------------------------- 點擊接管 */

  function zoomSrc(el) {
    return el.getAttribute('data-zoom-src') || el.currentSrc || el.src;
  }

  // 沿用來源 <img> 的 referrerpolicy（文章圖一律由 themes/landscape-plus/scripts/referrerpolicy-image.js 補上
  // `no-referrer`；檢視器是用 JS 建的 <img>，不會繼承來源屬性 —— 不沿用會出現
  // 「縮圖正常、放大圖 403」的假象，bilibili 圖牀尤其明顯）。
  function policyOf(el) {
    return (el && el.getAttribute && el.getAttribute('referrerpolicy')) || '';
  }

  function itemOf(el) {
    return { src: zoomSrc(el), alt: (el && el.alt) || '', policy: policyOf(el) };
  }

  function applyPolicy(node, policy) {
    if (!node) return;
    if (policy) node.setAttribute('referrerpolicy', policy);
    else node.removeAttribute('referrerpolicy');
  }

  function isVisible(el) {
    return el.getClientRects().length > 0 || el.offsetWidth > 0 || el.offsetHeight > 0;
  }

  function openFor(img) {
    var scope = img.closest('.article-entry') ||
      img.closest('.article-gallery-photos') ||
      document.body;
    var list = [];
    var at = 0;

    if (GALLERY) {
      var nodes = scope.querySelectorAll('img');
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        if (n === img) {
          at = list.length;
          list.push(itemOf(n));
        } else if (isVisible(n) &&
          !n.classList.contains('img-viewer-img') &&
          !n.closest('.img-viewer') &&
          // 串流節目卡的海報不進相簿（點卡片是「前往觀看」，不是看圖）
          !n.closest('.sc-card')) {
          list.push(itemOf(n));
        }
      }
    }

    if (!list.length) {
      list = [itemOf(img)];
      at = 0;
    }
    open(list, at, img);
  }

  function onDocumentClick(e) {
    if (overlay && overlay.contains(e.target)) return;
    if (e.defaultPrevented) return;
    // 保留瀏覽器原生行為：Ctrl / Cmd / Shift / Alt 點擊 = 開新分頁 / 新視窗
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;

    var target = e.target;
    if (!target || !target.closest) return;
    if (!target.closest('.article-entry') && !target.closest('.article-gallery-photos')) return;

    // 點到的可能是 <img> 本身，也可能是包住它的 <a class="fancybox">
    var img = target.closest('img');
    if (!img) {
      var anchor = target.closest('a.fancybox');
      if (anchor) img = anchor.querySelector('img');
    }
    if (!img) return;
    if (img.classList.contains('img-viewer-img')) return;

    // 作者自己加的圖片連結（非 .fancybox）不接管
    var link = target.closest('a');
    if (link && !link.classList.contains('fancybox')) return;

    e.preventDefault();
    openFor(img);
  }

  /* ---------------------------------------------------------------- 啟動 */

  document.addEventListener('click', onDocumentClick, false);
  document.addEventListener('keydown', onKeyDown, false);
  window.addEventListener('resize', onResize, false);
  document.documentElement.classList.add('img-viewer-ready');
})();
