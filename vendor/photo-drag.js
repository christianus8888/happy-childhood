/*!
 * photo-drag.js — 网格卡片拖拽排序（抬起 / 随速倾斜 / 平滑让位 / FLIP 落位）
 * 无依赖，原生 Pointer Events + FLIP。接入方法与参数说明见 README.md。
 *
 * 基本用法：
 *   const sorter = new PhotoDragSort(document.querySelector('#thumbs'), {
 *     itemSelector: '.thumb',
 *     onChange(ids) { console.log(ids); }   // 新的顺序
 *   });
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PhotoDragSort = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DEFAULTS = {
    /* 结构 */
    itemSelector: '[data-drag-item]',   // 网格里的卡片
    placeholderClass: 'pds-placeholder',
    draggingClass: 'pds-dragging',
    droppingClass: 'pds-dropping',
    bodyClass: 'pds-drag-active',

    /* 手感 */
    threshold: 7,          // 按下后移动多少 px 才算拖拽（避免误触）
    maxTilt: 4,            // 最大倾斜角（deg），0 = 不倾斜
    tiltFollow: 0.7,       // 横向速度 → 倾斜的增益
    tiltDecay: 0.6,        // 每一帧保留多少旧倾斜（低通滤波，越小回正越快）
    scale: 1.02,           // 抬起时的放大倍数

    /* 动画 */
    duration: 300,         // FLIP 时长（ms）
    easing: 'cubic-bezier(.2,.75,.3,1)',
    dropAnimation: true,   // 松手后是否从指针位置滑回格子

    /* 滚动 */
    edge: 56,              // 距滚动容器边缘多少 px 开始自动滚动
    scrollSpeed: 12,       // 每次 pointermove 滚多少 px
    scrollContainer: null, // 默认 window；也可传可滚动的元素
    dragZoom: 1,           // 容器祖先带 CSS zoom 时传该比例，拖拽卡片的尺寸与坐标会先除回去

    /* 其他 */
    keyboard: true,        // Alt + ← / → 换位
    canDrag: null,         // (card, event) => boolean
    onChange: null,        // (ids, detail) => void
    onDragStart: null,     // (card, fromIndex) => void
    onDragEnd: null        // (card, fromIndex, toIndex, moved) => void
  };

  function clamp(n, min, max) {
    return Math.max(min, Math.min(max, n));
  }

  function PhotoDragSort(container, options) {
    if (!(this instanceof PhotoDragSort)) {
      return new PhotoDragSort(container, options);
    }
    if (!container) {
      throw new Error('PhotoDragSort: container is required');
    }

    this.el = container;
    this.opts = Object.assign({}, DEFAULTS, options || {});
    this._seq = 0;
    this._drag = null;
    this._mq = window.matchMedia
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;

    this._onPointerDown = this._onPointerDown.bind(this);
    this._onKeyDown = this._onKeyDown.bind(this);

    this.el.classList.add('pds-container');
    this._abort = new AbortController();
    var sig = { signal: this._abort.signal };
    this.el.addEventListener('pointerdown', this._onPointerDown, sig);
    this.el.addEventListener('keydown', this._onKeyDown, sig);

    this.refresh();
  }

  /* ---------------------------------------------------------------- 公共方法 */

  PhotoDragSort.prototype.refresh = function () {
    var items = this._items();
    for (var i = 0; i < items.length; i++) {
      items[i].classList.add('pds-item');
      this._idOf(items[i]);
    }
    return this;
  };

  PhotoDragSort.prototype.getOrder = function () {
    var items = this._items();
    var out = [];
    for (var i = 0; i < items.length; i++) out.push(this._idOf(items[i]));
    return out;
  };

  PhotoDragSort.prototype.setOptions = function (patch) {
    Object.assign(this.opts, patch || {});
    return this;
  };

  PhotoDragSort.prototype.destroy = function () {
    if (this._drag) this._cancelDrag();
    this._abort.abort();
    this.el.classList.remove('pds-container', 'pds-sorting');
    var items = this._items();
    for (var i = 0; i < items.length; i++) items[i].classList.remove('pds-item');
  };

  /* ---------------------------------------------------------------- 内部工具 */

  PhotoDragSort.prototype._items = function () {
    var out = [];
    var nodes = this.el.children;
    var selector = this.opts.itemSelector;
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.matches && el.matches(selector)) out.push(el);
    }
    return out;
  };

  PhotoDragSort.prototype._idOf = function (el) {
    if (el.dataset.id) return el.dataset.id;
    if (!el.dataset.pdsId) {
      this._seq += 1;
      el.dataset.pdsId = 'pds-' + this._seq;
    }
    return el.dataset.pdsId;
  };

  PhotoDragSort.prototype._reduced = function () {
    return !!(this._mq && this._mq.matches);
  };

  PhotoDragSort.prototype._cleanupLater = function (el, ms) {
    clearTimeout(el.__pdsCleanup);
    el.__pdsCleanup = setTimeout(function () {
      // 只清自己写的那层内联样式；期间被别的逻辑改过就不要再动
      if (el.style.transform === '') el.style.transition = '';
      if (!el.style.cssText) el.removeAttribute('style');
    }, ms + 60);
  };

  /* ---------------------------------------------------------------- 指针事件 */

  PhotoDragSort.prototype._onPointerDown = function (e) {
    if (this._drag) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    var card = e.target.closest ? e.target.closest(this.opts.itemSelector) : null;
    if (!card || card.parentNode !== this.el) return;

    // 卡片上的按钮 / 输入框 / 链接不参与拖拽
    var blocked = e.target.closest('input, textarea, select, button, a, [data-no-drag]');
    if (blocked) return;
    if (this.opts.canDrag && this.opts.canDrag(card, e) === false) return;

    var self = this;
    var startX = e.clientX;
    var startY = e.clientY;
    var pointerId = e.pointerId;
    var started = false;

    function onMove(ev) {
      if (ev.pointerId !== pointerId) return;
      if (!started) {
        if (Math.abs(ev.clientX - startX) + Math.abs(ev.clientY - startY) < self.opts.threshold) {
          return;
        }
        started = true;
        // 关键：抓取点用「按下时」的坐标，而不是越过阈值的那一点
        self._start(card, startX, startY, ev);
      }
      self._move(ev);
    }

    function onEnd(ev) {
      if (ev.pointerId !== pointerId) return;
      cleanup();
      if (started) self._finish();
    }

    function onWindowBlur() {
      cleanup();
      if (started) self._finish();
    }

    function cleanup() {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      window.removeEventListener('blur', onWindowBlur);
    }

    // 不用 setPointerCapture：它会让后续 click 的 target 变成卡片本身，
    // 卡片里「点图注编辑」这类子元素交互会失效。监听 window 即可。
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    window.addEventListener('blur', onWindowBlur);
  };

  /* ---------------------------------------------------------------- 开始拖拽 */

  PhotoDragSort.prototype._start = function (card, startX, startY, ev) {
    var rect = card.getBoundingClientRect();
    var fromIndex = this._items().indexOf(card);

    // 上一轮 FLIP 可能还留着内联 transform / transition；
    // 先量视觉位置，再清掉它们，避免拖起来时还带着旧位移。
    card.style.transform = '';
    card.style.transition = '';
    var styleText = card.getAttribute('style');

    // 原位留一个同尺寸的占位槽（宽度写 px，避免 grid 重排时跳动）
    var ph = document.createElement('div');
    ph.className = this.opts.placeholderClass;
    ph.style.width = rect.width + 'px';
    ph.style.height = rect.height + 'px';
    ph.setAttribute('aria-hidden', 'true');
    this.el.insertBefore(ph, card);

    // 关键：把卡片挂到 body。祖先若有 backdrop-filter / filter / transform，
    // 会为 position: fixed 创建包含块，卡片会整体偏移，跟不上鼠标。
    document.body.appendChild(card);

    // 卡片临时挂到 body，会脱离祖先的 CSS zoom；按 dragZoom 把尺寸和坐标换算回去，
    // 否则 0.8 缩放的平板上一拖起来，卡片内容会突然放大 25%。
    var z = this.opts.dragZoom || 1;
    card.classList.add(this.opts.draggingClass);
    var s = card.style;
    s.position = 'fixed';
    s.left = '0';
    s.top = '0';
    s.width = (rect.width / z) + 'px';
    s.height = (rect.height / z) + 'px';
    s.margin = '0';
    s.boxSizing = 'border-box';
    s.zIndex = '9999';
    if (z !== 1) s.zoom = z;
    s.transition = 'box-shadow .16s ease, border-color .16s ease';
    s.transform = 'translate3d(' + (rect.left / z) + 'px,' + (rect.top / z) + 'px,0)';
    s.willChange = 'transform';

    document.body.classList.add(this.opts.bodyClass);
    this.el.classList.add('pds-sorting');

    this._drag = {
      card: card,
      ph: ph,
      fromIndex: fromIndex,
      grabX: startX - rect.left,
      grabY: startY - rect.top,
      lastX: ev.clientX,
      tilt: 0,
      rotate: '',
      zoom: z,
      styleText: styleText
    };

    if (this.opts.onDragStart) this.opts.onDragStart(card, fromIndex);
  };

  /* ---------------------------------------------------------------- 拖动中 */

  PhotoDragSort.prototype._move = function (ev) {
    var d = this._drag;
    if (!d) return;
    if (ev.cancelable) ev.preventDefault();

    var x = ev.clientX - d.grabX;
    var y = ev.clientY - d.grabY;
    var reduced = this._reduced();
    var maxTilt = reduced ? 0 : this.opts.maxTilt;
    var vx = ev.clientX - d.lastX;
    d.lastX = ev.clientX;

    if (maxTilt > 0) {
      // 横向速度做低通滤波：快速拖动才倾斜，停手后自动回正
      d.tilt = clamp(
        d.tilt * this.opts.tiltDecay + vx * this.opts.tiltFollow,
        -maxTilt,
        maxTilt
      );
    } else {
      d.tilt = 0;
    }

    var scale = reduced ? 1 : this.opts.scale;
    d.rotate = ' rotate(' + d.tilt.toFixed(2) + 'deg) scale(' + scale + ')';
    var z = d.zoom || 1;
    d.card.style.transform = 'translate3d(' + (x / z) + 'px,' + (y / z) + 'px,0)' + d.rotate;

    this._autoScroll(ev);
    this._reorder(ev);
  };

  PhotoDragSort.prototype._autoScroll = function (ev) {
    var edge = this.opts.edge;
    var speed = this.opts.scrollSpeed;
    var sc = this.opts.scrollContainer;

    if (sc && sc !== window && sc.nodeType === 1) {
      var r = sc.getBoundingClientRect();
      if (ev.clientY < r.top + edge) sc.scrollTop -= speed;
      else if (ev.clientY > r.bottom - edge) sc.scrollTop += speed;
      if (ev.clientX < r.left + edge) sc.scrollLeft -= speed;
      else if (ev.clientX > r.right - edge) sc.scrollLeft += speed;
      return;
    }

    if (ev.clientY < edge) window.scrollBy(0, -speed);
    else if (ev.clientY > window.innerHeight - edge) window.scrollBy(0, speed);
  };

  PhotoDragSort.prototype._reorder = function (ev) {
    var d = this._drag;
    if (!d) return;

    var items = this._items();
    var before = new Map();
    var i;

    for (i = 0; i < items.length; i++) {
      before.set(items[i], items[i].getBoundingClientRect());
    }

    // 指针落在哪张卡片上：以卡片中线为界，决定占位槽放它前面还是后面
    var moved = false;
    for (i = 0; i < items.length; i++) {
      var el = items[i];
      var r = el.getBoundingClientRect();
      if (ev.clientX < r.left || ev.clientX > r.right ||
          ev.clientY < r.top || ev.clientY > r.bottom) {
        continue;
      }
      var after = ev.clientX > r.left + r.width / 2;
      if (after) {
        // 用 elementSibling 而不是 nextSibling：手写 HTML 里的换行会留下文本节点
        if (el.nextElementSibling !== d.ph) {
          this.el.insertBefore(d.ph, el.nextElementSibling);
          moved = true;
        }
      } else if (el.previousElementSibling !== d.ph) {
        this.el.insertBefore(d.ph, el);
        moved = true;
      }
      break;
    }

    if (!moved) return;

    // FLIP：先记住旧位置，DOM 已经动了，再把卡片反向拉回旧位置，
    // 强制 reflow 之后放开 transition —— 看到的就是「平滑让位」。
    var records = [];
    before.forEach(function (rect, el) {
      var now = el.getBoundingClientRect();
      var dx = rect.left - now.left;
      var dy = rect.top - now.top;
      if (dx || dy) records.push({ el: el, dx: dx, dy: dy });
    });
    this._applyFlip(records);
  };

  /* ---------------------------------------------------------------- 松手落位 */

  PhotoDragSort.prototype._finish = function () {
    var d = this._drag;
    if (!d) return;
    this._drag = null;

    var self = this;
    var card = d.card;
    var ph = d.ph;

    // 卡片此刻的视觉位置（还带着 rotate / scale）
    var visual = card.getBoundingClientRect();
    var oldRects = new Map();
    var items = this._items();
    var i;
    for (i = 0; i < items.length; i++) {
      oldRects.set(items[i], items[i].getBoundingClientRect());
    }

    card.classList.remove(this.opts.draggingClass);
    if (!d.styleText) card.removeAttribute('style');
    else card.setAttribute('style', d.styleText);

    // 把卡片插回占位槽，然后删掉占位槽
    ph.parentNode.insertBefore(card, ph);
    ph.parentNode.removeChild(ph);

    document.body.classList.remove(this.opts.bodyClass);
    this.el.classList.remove('pds-sorting');

    var nowIndex = this._items().indexOf(card);
    var moved = nowIndex !== d.fromIndex;
    var records = [];
    var finalItems = this._items();

    for (i = 0; i < finalItems.length; i++) {
      var el = finalItems[i];
      var from = el === card ? visual : oldRects.get(el);
      if (!from) continue;
      var to = el.getBoundingClientRect();
      var dx = from.left - to.left;
      var dy = from.top - to.top;
      if (!dx && !dy) continue;
      records.push({
        el: el,
        dx: dx,
        dy: dy,
        // 被拖的卡片额外保留倾斜与放大，让落位过程也有惯性感
        extra: el === card ? d.rotate : ''
      });
    }

    var duration = this._reduced() ? 0 : this.opts.duration;

    if (this.opts.dropAnimation && duration > 0 && records.length) {
      card.classList.add(this.opts.droppingClass);
      setTimeout(function () {
        card.classList.remove(self.opts.droppingClass);
      }, duration + 60);
    }

    this._applyFlip(records);
    this._suppressClick();

    if (this.opts.onDragEnd) {
      this.opts.onDragEnd(card, d.fromIndex, nowIndex, moved);
    }
    if (moved && this.opts.onChange) {
      this.opts.onChange(this.getOrder(), {
        container: this.el,
        items: this._items(),
        movedItem: card,
        fromIndex: d.fromIndex,
        toIndex: nowIndex
      });
    }
  };

  /* ---------------------------------------------------------------- FLIP */

  PhotoDragSort.prototype._applyFlip = function (records) {
    if (!records || !records.length) return false;
    if (this._reduced()) return false;
    var duration = this.opts.duration;
    if (!(duration > 0)) return false;

    var i;
    var r;

    // 1. 先用 transition:none 把元素拉回旧位置
    for (i = 0; i < records.length; i++) {
      r = records[i];
      // 带 zoom 的元素，位移要按同一比例换算，否则会让位动画跳一下
      var z = parseFloat(r.el.style.zoom) || 1;
      r.el.style.transition = 'none';
      r.el.style.transform =
        'translate3d(' + (r.dx / z) + 'px,' + (r.dy / z) + 'px,0)' + (r.extra || '');
    }

    // 2. 强制一次 reflow，让「旧位置」真的生效
    void this.el.offsetWidth;

    // 3. 再开 transition、清掉 transform，浏览器就会从旧位置补间到新位置
    for (i = 0; i < records.length; i++) {
      r = records[i];
      r.el.style.transition = 'transform ' + duration + 'ms ' + this.opts.easing;
      r.el.style.transform = '';
      this._cleanupLater(r.el, duration);
    }
    return true;
  };

  /* 拖完松手时浏览器仍会补一个 click（例如从图注上开始拖，松手后误触“编辑图注”）。
     捕获阶段吃掉这一次 click，80ms 内没来就自动撤掉监听。 */
  PhotoDragSort.prototype._suppressClick = function () {
    function onClick(e) {
      e.preventDefault();
      e.stopPropagation();
      cleanup();
    }
    function cleanup() {
      document.removeEventListener('click', onClick, true);
      clearTimeout(timer);
    }
    var timer = setTimeout(cleanup, 80);
    document.addEventListener('click', onClick, true);
  };

  /* ---------------------------------------------------------------- 键盘换位 */

  PhotoDragSort.prototype._onKeyDown = function (e) {
    if (!this.opts.keyboard || !e.altKey) return;
    var dir = e.key === 'ArrowLeft' ? -1 : (e.key === 'ArrowRight' ? 1 : 0);
    if (!dir) return;

    var card = e.target.closest ? e.target.closest(this.opts.itemSelector) : null;
    if (!card || card.parentNode !== this.el) return;

    e.preventDefault();
    this._moveBy(card, dir);
  };

  PhotoDragSort.prototype._moveBy = function (card, dir) {
    var items = this._items();
    var at = items.indexOf(card);
    var to = at + dir;
    if (at < 0 || to < 0 || to >= items.length) return;

    var oldRects = new Map();
    var i;
    for (i = 0; i < items.length; i++) {
      oldRects.set(items[i], items[i].getBoundingClientRect());
    }

    var ref = items[to];
    if (dir < 0) this.el.insertBefore(card, ref);
    else this.el.insertBefore(card, ref.nextElementSibling);

    var records = [];
    oldRects.forEach(function (rect, el) {
      var now = el.getBoundingClientRect();
      var dx = rect.left - now.left;
      var dy = rect.top - now.top;
      if (dx || dy) records.push({ el: el, dx: dx, dy: dy });
    });
    this._applyFlip(records);

    card.focus({ preventScroll: true });
    card.scrollIntoView({ block: 'nearest' });

    if (this.opts.onChange) {
      this.opts.onChange(this.getOrder(), {
        container: this.el,
        items: this._items(),
        movedItem: card,
        fromIndex: at,
        toIndex: to,
        keyboard: true
      });
    }
  };

  /* ---------------------------------------------------------------- 取消拖拽（destroy 时） */

  PhotoDragSort.prototype._cancelDrag = function () {
    var d = this._drag;
    if (!d) return;
    this._drag = null;
    d.card.classList.remove(this.opts.draggingClass, this.opts.droppingClass);
    if (!d.styleText) d.card.removeAttribute('style');
    else d.card.setAttribute('style', d.styleText);
    if (d.ph.parentNode) {
      d.ph.parentNode.insertBefore(d.card, d.ph);
      d.ph.parentNode.removeChild(d.ph);
    }
    document.body.classList.remove(this.opts.bodyClass);
    this.el.classList.remove('pds-sorting');
  };

  PhotoDragSort.DEFAULTS = DEFAULTS;
  return PhotoDragSort;
});
