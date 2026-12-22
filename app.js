(function () {
  'use strict';

  var APP_VERSION = '1.93.0';
  // v1.69.2：安装包纯净模式。apk-bootstrap.js 会在本文件之前置位 window.__CLEAN_BUILD，
  // 只影响「首次启动的初始内容」（示例任务/示例回忆/示例打卡历史一律不铺），
  // 不改变任何已有存档，也不影响电脑网页版（那里没有这个标记，行为与之前完全一致）。
  var CLEAN_BUILD = !!window.__CLEAN_BUILD;
  var ROLE = document.documentElement.dataset.role || 'child';
  // v1.69.3：部分学习机的 WebView 解不了 webp，探测失败就挂 no-webp，
  // CSS 在平板/APK 档位把转轮与券面换成 PNG 回退图（电脑桌面档位不受影响）。
  (function () {
    try {
      var c = document.createElement('canvas');
      var ok = c.toDataURL && c.toDataURL('image/webp').indexOf('data:image/webp') === 0;
      if (!ok) document.documentElement.classList.add('no-webp');
    } catch (e) {
      document.documentElement.classList.add('no-webp');
    }
  })();
  var IS_HTTP = location.protocol === 'http:' || location.protocol === 'https:';
  // v1.67.0：独立运行（静态站点）时没有 /api 后端。IS_HTTP 在 https 下恒为真，
  // 以前会每 2.5 秒轮询一个不存在的接口，所以改成「启动探测到后端才启用同步」。
  var HAS_API = false;
  var STORE_KEY = 'xingya_state_v1';
  var THEME_KEY = 'xingya_theme_' + ROLE;
  var DEVICE_KEY = 'xingya_device_id';
  var DEMO_VERSION_KEY = 'xingya_demo_version';
  var PIN_KEY = 'xingya_parent_pin';
  var DEFAULT_PIN = '1234';
  // v1.58.0：家长端门禁。以前只有「孩子端点按钮切过去」才验密码，直接敲
  // ?role=parent 就绕过；现在用 sessionStorage 记「本次会话已验过」，没有这个标记
  // 就只渲染锁屏，不渲染任何家长数据。
  var PARENT_OK_KEY = 'xingya_parent_ok';

  /* ---------------- v1.69.11：新装用户首启两步引导 ----------------
     第 1 个弹窗「设置家长密码」→ 第 2 个弹窗「新增孩子」。
     只在 APK、且「本机原本没有任何存档」时出现：覆盖安装的老设备、
     云端热更新 / 完整包覆盖升级后 localStorage 保留，都不会被重复引导。
     电脑网页版、平板网页版没有 data-apk 标记，零影响。
     ------------------------------------------------------------------ */
  var ONBOARD_KEY = 'xingya_onboard_v1';
  // 必须在 loadState() 之前取一次：loadState 在无存档时会立刻写入 defaultState，
  // 之后就分不清「全新安装」和「覆盖安装、数据还在」这两种情况了。
  var HAD_STATE_BEFORE = (function () {
    try { return !!localStorage.getItem(STORE_KEY); } catch (e) { return false; }
  })();
  var IS_APK = document.documentElement.getAttribute('data-apk') === '1';
  // 引导进行中禁止点遮罩 / Esc / 取消关掉弹窗，避免两步只做了一半。
  var onboardingActive = false;

  /* ---------------- v1.64.0 点击音效：WebAudio 现场合成，不依赖任何音频文件 ---------------- */
  // 10 个可选音效，全部用振荡器 + 包络合成（离线可用、体积极小、Android WebView 也能播）。
  // 默认「轻点」，音量刻意压得比较轻，避免连续点击时刺耳。
  var soundCtx = null;

  function tone(c, at, o) {
    var osc = c.createOscillator();
    var g = c.createGain();
    var vol = o.vol == null ? 0.16 : o.vol;
    var dur = o.dur || 0.15;
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(o.f0, at);
    if (o.f1) {
      var glide = o.glide || dur;
      osc.frequency.exponentialRampToValueAtTime(Math.max(30, o.f1), at + glide);
    }
    g.gain.setValueAtTime(0.0001, at);
    g.gain.linearRampToValueAtTime(vol, at + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    osc.connect(g);
    g.connect(c.destination);
    osc.start(at);
    osc.stop(at + dur + 0.03);
  }

  var SOUND_PRESETS = [
    { key: 'tap', name: '轻点', icon: '🔹', play: function (c, t) {
      tone(c, t, { f0: 880, dur: 0.09, vol: 0.15 });
    } },
    { key: 'pop', name: '气泡', icon: '🫧', play: function (c, t) {
      tone(c, t, { f0: 420, f1: 960, glide: 0.07, dur: 0.12, vol: 0.17 });
    } },
    { key: 'chime', name: '风铃', icon: '🎐', play: function (c, t) {
      [1046, 1318, 1568].forEach(function (f, i) {
        tone(c, t + i * 0.07, { type: 'triangle', f0: f, dur: 0.5, vol: 0.09 });
      });
    } },
    { key: 'bell', name: '铃铛', icon: '🔔', play: function (c, t) {
      tone(c, t, { f0: 988, dur: 0.42, vol: 0.13 });
      tone(c, t, { type: 'triangle', f0: 1976, dur: 0.26, vol: 0.045 });
    } },
    { key: 'drop', name: '水滴', icon: '💧', play: function (c, t) {
      tone(c, t, { f0: 1200, f1: 320, glide: 0.12, dur: 0.16, vol: 0.16 });
    } },
    { key: 'coin', name: '金币', icon: '🪙', play: function (c, t) {
      tone(c, t, { type: 'square', f0: 988, dur: 0.07, vol: 0.07 });
      tone(c, t + 0.08, { type: 'square', f0: 1318, dur: 0.18, vol: 0.07 });
    } },
    { key: 'wood', name: '木琴', icon: '🎵', play: function (c, t) {
      tone(c, t, { type: 'triangle', f0: 523, dur: 0.22, vol: 0.15 });
      tone(c, t + 0.09, { type: 'triangle', f0: 784, dur: 0.3, vol: 0.11 });
    } },
    { key: 'star', name: '星星', icon: '✨', play: function (c, t) {
      [659, 880, 1174, 1568].forEach(function (f, i) {
        tone(c, t + i * 0.055, { f0: f, dur: 0.3, vol: 0.085 });
      });
    } },
    { key: 'drum', name: '鼓点', icon: '🥁', play: function (c, t) {
      /* v1.90.0：平板小喇叭对 180→70Hz 低频几乎无响应，鼓点听着「太小」。
         仅平板 / APK / childfit 档位抬高基频、加大增益并叠一层中频敲击；
         电脑桌面档位保持原参数不变（其余音效也一律不受影响）。 */
      var o = drumOpts();
      tone(c, t, { type: o.type || 'sine', f0: o.f0, f1: o.f1, glide: 0.11, dur: 0.24, vol: o.vol });
      if (o.tapVol) tone(c, t, { type: 'square', f0: 620, f1: 280, glide: 0.05, dur: 0.08, vol: o.tapVol });
    } },
    { key: 'soft', name: '柔音', icon: '🌙', play: function (c, t) {
      tone(c, t, { f0: 392, dur: 0.5, vol: 0.1 });
      tone(c, t + 0.05, { type: 'triangle', f0: 523, dur: 0.46, vol: 0.05 });
    } }
  ];

  /* v1.90.0 鼓点参数：平板档位增益 ×2.3，并额外叠一层可听见的敲击层 */
  function drumOpts() {
    if (memTabletUI()) {
      return { type: 'triangle', f0: 240, f1: 95, vol: 0.46, tapVol: 0.16 };
    }
    return { f0: 180, f1: 70, vol: 0.2, tapVol: 0 };
  }
  window.__drumOpts = drumOpts;   // 回归/诊断用

  function soundKeys() {
    return SOUND_PRESETS.map(function (s) { return s.key; });
  }

  function soundSetting() {
    var s = (typeof state !== 'undefined' && state && state.sound) || {};
    return {
      enabled: s.enabled !== false,
      key: soundKeys().indexOf(s.key) >= 0 ? s.key : 'tap'
    };
  }

  function uiAudio() {
    if (soundCtx) return soundCtx;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try { soundCtx = new AC(); } catch (err) { soundCtx = null; }
    return soundCtx;
  }

  // forceKey 为空时读设置（关闭则不响）；传具体 key 用于「试听」，即使关闭也发声
  function playUiSound(forceKey) {
    var cfg = soundSetting();
    var key = forceKey || cfg.key;
    if (!forceKey && !cfg.enabled) return;
    var preset = null;
    for (var i = 0; i < SOUND_PRESETS.length; i++) {
      if (SOUND_PRESETS[i].key === key) { preset = SOUND_PRESETS[i]; break; }
    }
    if (!preset) return;
    var c = uiAudio();
    if (!c) return;
    if (c.state === 'suspended' && c.resume) {
      try { c.resume(); } catch (err) { /* 忽略：某些 WebView 不允许在非手势里 resume */ }
    }
    try { preset.play(c, c.currentTime + 0.005); } catch (err) { /* 播放失败不影响交互 */ }
  }

  /* ---------------- v1.65.0 背景音乐：assets/bgm.mp3，进入即循环播放 ---------------- */
  // 浏览器 / WebView 默认禁止无手势自动播放：先尝试直接播，被拦下来就等第一次点击再起。
  var bgmEl = null;
  var bgmArmed = false;
  /* v1.88.0：学习乐园视频播放期间让位给视频声音——打开播放器时暂停 BGM，
     关闭播放器后按原设置自动恢复。bgmVideoHold 期间所有自动起播路径一律不生效
     （点击补播、回到前台、toggle-bgm 之外的调用都会经过 bgmPlayNow）。 */
  var bgmVideoHold = false;

  function bgmSetting() {
    var b = (typeof state !== 'undefined' && state && state.bgm) || {};
    return { enabled: b.enabled !== false };
  }

  function bgmAudio() {
    if (bgmEl) return bgmEl;
    var a = document.createElement('audio');
    a.id = 'bgmAudio';
    a.src = 'assets/bgm.mp3';
    a.loop = true;
    a.preload = 'auto';
    a.volume = 0.34;
    a.setAttribute('playsinline', '');
    if (document.body) document.body.appendChild(a);
    bgmEl = a;
    return a;
  }

  function bgmPlayNow() {
    var a = bgmAudio();
    if (!bgmSetting().enabled) return;
    // v1.88.0：视频播放中不让背景音乐抢声音，也不在后台偷偷起播
    if (bgmVideoHold || playerActive()) return;
    try {
      var p = a.play();
      if (p && p.catch) p.catch(function () { bgmArmGesture(); });
    } catch (err) { bgmArmGesture(); }
  }

  // 第一次真实手势里再起播（点导航、按钮、卡片都算），权限一次就够
  function bgmArmGesture() {
    if (bgmArmed) return;
    bgmArmed = true;
    var start = function () {
      bgmArmed = false;
      document.removeEventListener('pointerdown', start, true);
      document.removeEventListener('keydown', start, true);
      document.removeEventListener('touchstart', start, true);
      if (bgmSetting().enabled) bgmPlayNow();
    };
    document.addEventListener('pointerdown', start, true);
    document.addEventListener('keydown', start, true);
    document.addEventListener('touchstart', start, true);
  }

  function bgmPause() {
    if (bgmEl) { try { bgmEl.pause(); } catch (err) { /* 忽略 */ } }
  }

  /* v1.88.0：由 popcorn.js 在打开/关闭学习乐园播放器时调用（电脑版与平板版通用）。
     只暂停音频、不改 state.bgm.enabled，所以关闭视频后一定能按用户原来的开关恢复。 */
  function bgmDuckForVideo() {
    bgmVideoHold = true;
    bgmPause();
  }
  function bgmUnduckFromVideo() {
    if (!bgmVideoHold) return;
    bgmVideoHold = false;
    if (!document.hidden && bgmSetting().enabled) bgmPlayNow();
  }
  window.__bgmDuckForVideo = bgmDuckForVideo;
  window.__bgmUnduckFromVideo = bgmUnduckFromVideo;
  // 仅供验收：读取背景音乐与视频让位状态
  window.__bgmDebug = function () {
    return { hold: bgmVideoHold, enabled: bgmSetting().enabled,
      paused: bgmEl ? bgmEl.paused : null, src: bgmEl ? (bgmEl.getAttribute('src') || '') : '' };
  };

  /* ---------------- v1.69.3：学习机 / 平板 WebView 兼容层 ----------------
     电脑桌面档位既没有 data-tab 也没有 data-apk，下面这些兜底一条都不会命中，
     桌面版行为保持原样。 */
  function isTabletLike() {
    var r = document.documentElement;
    return r.dataset.tab === '1' || r.dataset.apk === '1';
  }

  // v1.69.9：只命中「电脑网页版」。平板浏览器会把 data-device 改成 desktop，
  // 但同时带 data-tab/data-childfit；APK 外壳带 data-apk。两者都必须排除，
  // 才能做到「电脑端专项修改、平板 / APK 档位零影响」。
  function isPureDesktop() {
    var r = document.documentElement;
    return r.dataset.device === 'desktop' && !isTabletLike() && !r.dataset.childfit;
  }

  /* ---------------- v1.69.7：老系统 emoji「正确显示」（一个字都不删） ----------------
     seewoOS 自带 emoji 字体只覆盖到 Unicode 9 左右，Unicode 10~15 的新 emoji
     在 W20 上会被画成「◆」方块。v1.69.7 把源码里没出现过的非 BMP 字符一律剔除，
     结果「主🫧🫧帮助家人」被削成「主帮助家人」—— 用户明确反对「把乱码的文字
     不显示」，因为那是把文字弄丢了，不是修好显示。
     v1.69.7 原则：**一个字都不删，全部换成这台机器一定画得出来的可见字符**。
       ① 精确映射：常见新 emoji → 同义老 emoji / BMP 符号（尽量保留语义与颜色）；
       ② 老 emoji（Unicode 9 之前，U+1F300~U+1F6CF 等）原样保留，系统彩色字体能显示；
       ③ 其余新 emoji / 孤立代理项 / 替换符 → 可见符号「✦」，绝不留方块、绝不删字；
       ④ 变体选择符 / ZWJ / keycap 这类不可见组合控制符可安全丢弃（它们不是文字）。
     处理时机放在 HTML 字符串写入 DOM 之前（apkHTML）：一次线性扫描覆盖静态文案、
     任务名、打卡说明，以及 <input value="..."> 里的文字 —— 编辑弹窗输入框里的
     方块正是上一版「只遍历 DOM 文本节点」漏掉的地方。
     不再挂 MutationObserver、不再每次 render 全树 querySelectorAll 扫描：
     那会在每次点击 / 轮询重建上千节点时做 O(n²) 遍历，是「整体卡顿」的主因。
     只在平板 / APK 档位生效；电脑桌面档位一个字符都不动。 */
  var EMOJI_SAFE = {
    // 气泡 / 心情 / 手势
    '🫧': '💭', '🫶': '👏', '🫰': '👌', '🫡': '👌', '🫢': '🙂', '🫣': '🙂',
    '🫤': '🙂', '🫥': '🙂', '🫠': '🙂', '🫨': '✨', '🤝': '👏', '🤗': '👏',
    '🤔': '💭', '🥰': '😊', '🥺': '😥', '🥳': '🎉', '🤩': '⭐', '🥲': '🙂',
    // 物品 / 家庭
    '🪙': '💰', '🧾': '📋', '🧺': '👜', '🧸': '🎁', '🧮': '🔢', '🧒': '👦',
    // v1.89.0：🥁（U+1F941，Unicode 9）不再替换成 🎵——设置页「鼓点」音效
    // 在平板被换成音符、与电脑版不一致。平板档位另由 .sc-emoji[data-snd] 的 SVG 兜底，
    // 老 WebView 也不会画成方块；电脑桌面档位本来就不走这张表。
    '🦷': '😁', '🧹': '✨', '🧻': '📄', '🧽': '✨', '🧿': '💭',
    '🪄': '✨', '🪅': '🎉', '🪆': '🎁', '🪐': '🌟', '🪩': '🌟', '🪔': '💡',
    '🪕': '🎵', '🪗': '🎵', '🪘': '🎵', '🪈': '🎵', '🪇': '🎵', '🪧': '📋',
    '🪪': '📋', '🪫': '🔋', '🪬': '💭', '🪣': '👜', '🪥': '✨', '🪤': '✨',
    '🪀': '🎈', '🪁': '🎈', '🪂': '🎈', '🪃': '✨', '🪓': '✨', '🪚': '✨',
    '🪛': '✨', '🪜': '✨', '🪝': '✨', '🪞': '✨', '🪟': '✨', '🪠': '✨',
    '🪡': '✨', '🪢': '✨', '🪦': '✨', '🪭': '✨', '🪮': '✨', '🛝': '✨',
    '🛞': '✨', '🛟': '✨', '🛜': '✨', '🩼': '📋', '🩻': '📋', '🩷': '❤',
    '🩵': '💙', '🩶': '🤍', '🫎': '🍬', '🫏': '🍬', '🫐': '🍬', '🫚': '✨',
    '🫛': '✨', '🫜': '✨', '🫝': '✨', '🪿': '🌈', '🪽': '✨', '🪼': '💭',
    '🪻': '🌈', '🪷': '🌈', '🫷': '👏', '🫸': '👏', '🫵': '👌', '🧑': '👨',
    '🧙': '👨', '🧚': '👧', '🧛': '👩', '🧜': '👩', '🧝': '👦', '🧞': '💡',
    '🧟': '😥', '🦊': '✨', '🦄': '🌈', '🦋': '🌈', '🪰': '✨', '🪱': '✨',
    '🪲': '✨', '🪳': '✨', '🪴': '🌈', '🪵': '✨', '🪶': '✨'
  };
  var EMOJI_KEYS = Object.keys(EMOJI_SAFE);
  var EMOJI_FALLBACK = '✦';   // 没进映射表的新 emoji：给可见符号，不删字、不留方块
  function isNewEmojiCp(cp) {
    // Unicode 10 之后新增的 emoji 区段（U+1F950+、U+1FA00+、U+1F6D0+、U+1F780+）
    return cp >= 0x1F950 ||
      (cp >= 0x1F6D0 && cp <= 0x1F6FF) ||
      (cp >= 0x1F780 && cp <= 0x1F7FF);
  }
  function safeEmojiText(str) {
    if (!isTabletLike() || !str) return str;
    for (var i = 0; i < EMOJI_KEYS.length; i++) {
      var k = EMOJI_KEYS[i];
      if (str.indexOf(k) >= 0) str = str.split(k).join(EMOJI_SAFE[k]);
    }
    var out = '', p = 0;
    while (p < str.length) {
      var code = str.charCodeAt(p);
      if (code >= 0xD800 && code <= 0xDBFF) {
        if (p + 1 < str.length) {
          var lo = str.charCodeAt(p + 1);
          if (lo >= 0xDC00 && lo <= 0xDFFF) {
            var pair = str.substr(p, 2);
            var cp = (code - 0xD800) * 0x400 + (lo - 0xDC00) + 0x10000;
            out += isNewEmojiCp(cp) ? EMOJI_FALLBACK : pair;
            p += 2;
            continue;
          }
        }
        out += EMOJI_FALLBACK; p++; continue;   // 孤立高代理项 → 可见符号
      }
      if (code >= 0xDC00 && code <= 0xDFFF) { out += EMOJI_FALLBACK; p++; continue; }
      if (code === 0xFE0F || code === 0x200D || code === 0x20E3) { p++; continue; }
      if (code === 0xFFFD) { out += EMOJI_FALLBACK; p++; continue; }
      out += str.charAt(p);
      p++;
    }
    return out;
  }
  // 所有 innerHTML 写入前统一过一遍：静态文案 + 用户输入 + input value 全覆盖。
  // v1.69.12：照片详情弹窗里可能嵌着整张原图（base64 可达 2.5MB）。base64 只有
  // A-Za-z0-9+/=，不可能含 emoji、代理项或乱码标记，逐字符扫描它既没有意义，
  // 又会让老 WebView 每次打开弹窗卡好几秒。这里把 data:image/...;base64,payload
  // 整段原样保留，只清洗其余的界面文本，效果完全一致但快几个数量级。
  var BIG_DATA_URL = /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/g;
  function apkHTML(html) {
    if (!isTabletLike() || !html) return html;
    if (html.length < 60000 || html.indexOf('base64,') < 0) return safeEmojiText(html);
    var out = '', last = 0, m;
    BIG_DATA_URL.lastIndex = 0;
    while ((m = BIG_DATA_URL.exec(html)) !== null) {
      out += safeEmojiText(html.slice(last, m.index)) + m[0];
      last = m.index + m[0].length;
    }
    out += safeEmojiText(html.slice(last));
    return out;
  }
  // 只给少量直接 DOM 文本写入（弹窗标题）兜底，范围很小，不做全树扫描
  function sanitizeEmoji(root) {
    if (!isTabletLike() || !root) return;
    var all = root.querySelectorAll ? root.querySelectorAll('*') : [];
    var list = [root];
    for (var i = 0; i < all.length; i++) list.push(all[i]);
    for (var j = 0; j < list.length; j++) {
      var kids = list[j].childNodes;
      for (var k2 = 0; k2 < kids.length; k2++) {
        var t = kids[k2];
        if (t.nodeType === 3 && t.nodeValue) {
          var nv = safeEmojiText(t.nodeValue);
          if (nv !== t.nodeValue) t.nodeValue = nv;
        }
      }
    }
  }
  // v1.69.7：字符串层已全覆盖，不再挂全局 MutationObserver（性能）
  function startEmojiGuard() { /* no-op：保留接口兼容 */ }
  window.__startEmojiGuard = startEmojiGuard;

  /* ---------------- v1.69.4：老 WebView（希沃 W20 / seewoOS）布局兜底 ----------------
     真机 WebView 不认四样东西：min()、aspect-ratio、inset 简写、zoom 里的 var()。
     后果分两层：
       ① 容器宽度靠 min()、高度靠 aspect-ratio → 宽高一起塌成 0；
       ② 就算容器有 min-height 撑着，里面用 inset:0 定位的绝对层（转轮图、
          回忆照片、弹窗内容）也会塌成 0×0 —— 这才是「转轮看不见 / 照片不显示 /
          添加记忆点无弹窗 / 导出无提示 / 家长端密码框点不到」的共同根因。
     上一版只补了 ①，而且 fixAspectBoxes 里 `if (!w) return` 在宽度塌 0 时直接跳过，
     所以真机全瞎。现在改为：
       · 把 inset 展开成 top/right/bottom/left 四条边（内联 !important，老属性必认）；
       · 按视口直接算安全宽度，显式写 width + height（px，!important），不再依赖测量；
       · 弹窗高度受屏高约束（上一版按 1:1 写高，88vw 时把「确认进入」顶出屏幕）；
       · 孩子端外壳绕开 grid / calc 乘法 / zoom var()，用 flex + 数值 zoom + px 高度。
     电脑桌面档位既没有 data-tab 也没有 data-apk，下面一条都不会命中，桌面版行为不变。 */
  function apkStyle(el, prop, val) {
    try {
      // v1.69.7：老 WebView 上每次 setProperty 都会让整棵子树重新计算样式，
      // fixAspectBoxes / apkFixPanels 每次 render 要写上百个属性。值没变就跳过。
      if (el.style.getPropertyValue(prop) === val) return;
      el.style.setProperty(prop, val, 'important');
    } catch (e) { try { el.style[prop] = val; } catch (e2) { /* 忽略 */ } }
  }
  function apkEach(sel, fn) {
    try { Array.prototype.forEach.call(document.querySelectorAll(sel), fn); }
    catch (e) { /* 忽略 */ }
  }
  function apkEdges(sel, t, r, b, l) {
    apkEach(sel, function (el) {
      apkStyle(el, 'top', t); apkStyle(el, 'right', r);
      apkStyle(el, 'bottom', b); apkStyle(el, 'left', l);
    });
  }
  /* ---------------- v1.69.7：滚动位置保持 + 双栏外框定高 ----------------
     只命中 APK 档位；电脑网页版 data-apk 缺失，下面全部不执行。 */
  var APK_SCROLL_SELECTORS = [
    '.parent-app.fit-screen .main-content',
    '.child-content',
    '.parent-app.fit-screen .task-columns > .task-col',
    '.parent-app.fit-screen .settings-grid > .panel',
    '.parent-app.fit-screen .shop-columns > .panel',
    '.child-content .task-list-columns > .task-list-col'
  ];
  var apkScrollMemo = { page: '', vals: {} };
  function apkPageKey() {
    var c = activeChild();
    return ROLE + '|' + (ROLE === 'parent' ? parentTab : childSection) + '|' + (c ? c.id : '');
  }
  function captureApkScroll() {
    var vals = {}, els, i, j, t;
    for (i = 0; i < APK_SCROLL_SELECTORS.length; i++) {
      var sel = APK_SCROLL_SELECTORS[i];
      try {
        els = document.querySelectorAll(sel);
        for (j = 0; j < els.length; j++) {
          t = els[j].scrollTop;
          if (t > 0) vals[sel + '#' + j] = t;
        }
      } catch (e) { /* 老引擎选择器异常就跳过 */ }
    }
    apkScrollMemo = { page: apkPageKey(), vals: vals };
  }
  function restoreApkScroll() {
    var els, i, j, v;
    for (i = 0; i < APK_SCROLL_SELECTORS.length; i++) {
      var sel = APK_SCROLL_SELECTORS[i];
      try {
        els = document.querySelectorAll(sel);
        for (j = 0; j < els.length; j++) {
          v = apkScrollMemo.vals[sel + '#' + j];
          if (v) els[j].scrollTop = v;
        }
      } catch (e) { /* 忽略 */ }
    }
  }
  // 老 WebView 不认 % / fr / stretch 高度：双栏容器与面板全部按实测像素写死，
  // 外框才能「即使内容没到底也拉到底部对齐」，两栏也才能各自独立滚动。
  var APK_DUAL_SELECTORS = [
    '.parent-app.fit-screen .task-columns',
    '.parent-app.fit-screen .settings-grid',
    '.parent-app.fit-screen .shop-columns',
    '.child-content .task-list-columns'
  ];
  function apkFixPanels() {
    if (document.documentElement.dataset.apk !== '1') return;
    var host = document.querySelector('.parent-app.fit-screen .main-content') ||
      document.querySelector('.child-content');
    if (!host) return;
    var cs = window.getComputedStyle(host);
    var padT = parseFloat(cs.paddingTop) || 0, padB = parseFloat(cs.paddingBottom) || 0;
    var avail = Math.round(host.clientHeight - padT - padB);
    if (avail < 160) return;
    var found = false, i, j;
    for (i = 0; i < APK_DUAL_SELECTORS.length; i++) {
      var el = host.querySelector(APK_DUAL_SELECTORS[i]);
      if (!el) continue;
      found = true;
      apkStyle(el, 'display', 'flex');
      apkStyle(el, 'flex-direction', 'row');
      apkStyle(el, 'align-items', 'stretch');
      apkStyle(el, 'width', '100%');
      apkStyle(el, 'height', avail + 'px');
      apkStyle(el, 'max-height', avail + 'px');
      apkStyle(el, 'overflow', 'hidden');
      apkStyle(el, 'box-sizing', 'border-box');
      var kids = el.children;
      for (j = 0; j < kids.length; j++) {
        var k = kids[j];
        if (!k.classList || !(/panel|task-col|task-list-col/.test(k.className || ''))) continue;
        apkStyle(k, 'flex', '1 1 50%');
        apkStyle(k, 'width', '50%');
        apkStyle(k, 'min-width', '0');
        apkStyle(k, 'max-width', '50%');
        apkStyle(k, 'height', avail + 'px');
        apkStyle(k, 'max-height', avail + 'px');
        apkStyle(k, 'box-sizing', 'border-box');
        apkStyle(k, 'overflow-y', 'auto');
        apkStyle(k, 'overflow-x', 'hidden');
      }
    }
    // v1.77.0：成长总览（家长端）——外层不滚，看板像孩子端一样撑满剩余高度
    // （apkFixPanels 只在 APK / 老 WebView 生效；桌面版由 CSS 的 flex/grid + overflow:hidden 保证）
    var ovBoard = host.querySelector('.overview-board');
    if (ovBoard) {
      found = true;
      apkStyle(host, 'display', 'flex');
      apkStyle(host, 'flex-direction', 'column');
      for (var s = 0; s < host.children.length; s++) {
        var hc = host.children[s];
        if (hc.classList && hc.classList.contains('stats-grid')) apkStyle(hc, 'flex', '0 0 auto');
      }
      apkStyle(ovBoard, 'flex', '1 1 auto');
      apkStyle(ovBoard, 'height', 'auto');
      apkStyle(ovBoard, 'max-height', 'none');
      apkStyle(ovBoard, 'min-height', '0');
      apkStyle(ovBoard, 'overflow', 'hidden');
      apkStyle(ovBoard, 'box-sizing', 'border-box');
    }
    // v1.77.0：审核中心——面板定高铺满、外层不滚，4 个 tab 固定在顶部，
    // 只有表体在 .review-scroll 内部上下拖拽滚动。
    var rvPanel = host.querySelector('.scene-review');
    if (rvPanel) {
      found = true;
      apkStyle(rvPanel, 'height', avail + 'px');
      apkStyle(rvPanel, 'max-height', avail + 'px');
      apkStyle(rvPanel, 'min-height', '0');
      apkStyle(rvPanel, 'overflow', 'hidden');
      apkStyle(rvPanel, 'box-sizing', 'border-box');
    }
    // 双栏页：外框固定不动，只有两栏内部滚；单栏页（成长总览等）仍整块滚动
    // v1.82.0：快乐超市是「单栏 + 等比缩放舞台」，必须和双栏页一样锁死外框，
    // 否则 884px 设计高度会撑出可滚区，拖到最下方时整张背景图被推上去、下半屏露白。
    var shopFrame = host.querySelector ? host.querySelector('.shop-stage-frame') : null;
    var memoryScene = host.querySelector ? host.querySelector('.memory-scene') : null;
    apkStyle(host, 'overflow-y', (found || shopFrame || memoryScene) ? 'hidden' : 'auto');
    apkStyle(host, 'overflow-x', 'hidden');
    // v1.84.0：回忆视图的 .main-content 历史兜底会写 height:auto + overflow:auto，
    // CSS 压不住内联 !important，导致 .memory-scene 被 18 张照片撑到 1306px、
    // 照片网格 scrollHeight==clientHeight 滚不动。这里内联锁成一屏，滚动交给 grid。
    if (memoryScene) {
      apkStyle(host, 'height', '100%');
      apkStyle(host, 'max-height', '100%');
      apkStyle(memoryScene, 'height', '100%');
      apkStyle(memoryScene, 'max-height', '100%');
      apkStyle(memoryScene, 'min-height', '0');
      // v1.85.0：真机老 WebView 上 flex 子项的高度/滚动常常算不出来，
      // 内联把「scene→grade-list→grade-block→grid」这条链全部写死，
      // 只让 grid 可滚，确保照片能上下拖、背景纹丝不动。
      var gl = memoryScene.querySelector('.grade-list');
      var gb = memoryScene.querySelector('.grade-block');
      var gd = memoryScene.querySelector('.memory-grid');
      apkStyle(memoryScene, 'overflow', 'hidden');
      apkStyle(memoryScene, 'display', 'flex');
      apkStyle(memoryScene, 'flex-direction', 'column');
      if (gl) { apkStyle(gl, 'flex', '1 1 auto'); apkStyle(gl, 'min-height', '0'); apkStyle(gl, 'overflow', 'hidden'); }
      if (gb) { apkStyle(gb, 'flex', '1 1 auto'); apkStyle(gb, 'min-height', '0'); apkStyle(gb, 'overflow', 'hidden'); }
      if (gd) {
        apkStyle(gd, 'flex', '1 1 auto');
        apkStyle(gd, 'min-height', '0');
        apkStyle(gd, 'height', 'auto');
        apkStyle(gd, 'overflow-y', 'auto');
        apkStyle(gd, 'overflow-x', 'hidden');
        apkStyle(gd, 'touch-action', 'pan-y');
        apkStyle(gd, '-webkit-overflow-scrolling', 'touch');
      }
    }
  }
  window.addEventListener('resize', function () {
    requestAnimationFrame(function () { apkFixPanels(); fixTabletNav(); lockShopBackground(); });
  });

  function fixAspectBoxes() {
    if (!isTabletLike()) return;
    var root = document.documentElement;
    var vw = window.innerWidth || 1024, vh = window.innerHeight || 768;
    var scale = Math.max(0.5, Math.min(1.15, Math.min(vw / 1280, vh / 800)));

    // ① inset 简写展开：老 WebView 不认 inset，绝对定位层会塌成 0×0
    apkEdges('.modal-backdrop', '0px', '0px', '0px', '0px');
    apkEdges('.wheel, .wheel-center', '0px', '0px', '0px', '0px');
    apkEdges('.memory-inner', '22%', '21%', '21%', '21%');
    var formModal = document.querySelector('.modal-card.form-modal, .modal-inner.form-modal');
    // v1.72.0：爆米花弹窗改为独立的白色圆角卡片（popcorn.css 的 .pc-big-modal），
    // 不再套绿板相框，也不再写内联 inset —— 之前按绿板坐标写的 6%/18%/5%/18%
    // 会让表单内容溢出卡片压到相框装饰上。
    var bigForm = document.querySelector('.modal-card.pc-big-modal');
    // v1.76.0：新增/编辑任务等表单弹窗也改成独立白卡（.modal-card.form-modal），
    // 尺寸与定位全部由 styles.css 末尾覆盖块控制，不再按绿板坐标写内联 inset。
    var whiteForm = document.querySelector('.modal-card.form-modal');
    if (bigForm || whiteForm) { /* 交给白卡 CSS 排版，这里不写内联定位 */ }
    else if (formModal) apkEdges('.modal-inner', '15%', '10%', '12%', '10%');
    else apkEdges('.modal-inner', '24%', '15%', '20%', '15%');

    // ② 宽高显式化：绕开 min() / aspect-ratio，宽度塌 0 时从父容器 / 视口推算
    function sized(sel, ratio, capW, capH) {
      apkEach(sel, function (el) {
        var w = el.clientWidth || el.getBoundingClientRect().width;
        var p = el.parentElement;
        if (w < 40 && p) w = p.clientWidth || p.getBoundingClientRect().width || 0;
        if (w < 40) w = Math.min(vw * 0.6, capW);
        w = Math.max(110, Math.min(Math.round(w), capW));
        var h = Math.round(w * ratio);
        if (capH && h > capH) { h = capH; if (ratio === 1) w = h; }
        apkStyle(el, 'width', w + 'px');
        apkStyle(el, 'height', Math.max(80, h) + 'px');
        apkStyle(el, 'flex-shrink', '0');
      });
    }
    var wheelCap = Math.min(470, Math.round(vw * 0.42), Math.round(vh * 0.56));
    sized('.wheel-wrap', 1, wheelCap, wheelCap);
    sized('.vt-face', 662 / 1400, Math.min(384, Math.round(vw * 0.5)), 0);
    sized('.memory-frame', 1, Math.min(240, Math.round(vw * 0.24)), 0);
    // v1.81.0：超市抽屉里的兑换券按抽屉实际可用宽度铺满（原先被 384px 封顶，
    // 平板抽屉更宽时券面右侧留一大片空白）。这里以券卡父容器宽度为准重算，
    // 平板 / APK 大屏自动更大，券面始终等比完整、没有多余留白。
    apkEach('.drawer-vouchers .vt-face', function (el) {
      var p = el.parentElement;
      var w = p ? (p.clientWidth || p.getBoundingClientRect().width) : 0;
      if (w < 40) w = el.clientWidth || Math.min(vw * 0.6, 480);
      w = Math.max(110, Math.round(Math.min(w, vw)));
      apkStyle(el, 'width', w + 'px');
      apkStyle(el, 'height', Math.round(w * (662 / 1400)) + 'px');
      apkStyle(el, 'flex-shrink', '0');
    });

    // ③ 弹窗：宽度沿用 CSS（塌 0 才补），高度改为受屏高约束。
    //    上一版按 1:1 写死高度，88vw 的卡片会被撑到 1000px+，「确认进入」跑到屏幕外，
    //    这才是「家长端输完密码也切不过去 / 导出没提示」的直接原因。
    apkEach('.modal-card', function (el) {
      // v1.72.0：爆米花卡片尺寸完全由 popcorn.css 控制（宽度自适应 + 内容滚动），
      // 不再按绿板比例写死 760×700，避免矮屏上内容被裁切。
      // v1.76.0：表单白卡同理，尺寸交给 CSS（否则内联 !important 会把白卡拉回正方形）。
      if (el.classList.contains('pc-big-modal') || el.classList.contains('form-modal')) return;
      var w = el.clientWidth || el.getBoundingClientRect().width;
      if (w < 40) w = Math.min(vw * 0.86, 560);
      else w = Math.min(w, Math.round(vh * 0.74), 880);
      w = Math.round(w);
      // v1.69.5：宽高保持正方形。上一版高度单独取 min(w, vh*0.62)，
      // 素材被拉成长方形，用户看到「弹窗外围一圈长方形背景」。
      apkStyle(el, 'width', w + 'px');
      apkStyle(el, 'height', w + 'px');
      apkStyle(el, 'max-height', Math.round(vh * 0.88) + 'px');
      apkStyle(el, 'min-height', '260px');
      apkStyle(el, 'flex-shrink', '0');
      apkStyle(el, 'margin', '0 auto');
    });

    // ④ v1.69.5：外壳统一兜底（这是本轮「孩子端所有模块都无法查看」的真正原因）。
    //    孩子端/家长端外壳都是 CSS Grid 两栏，上一版我把孩子端改成 display:flex 却漏了
    //    flex-direction:row —— .child-app 基础样式是 column，于是两栏变成上下堆叠，
    //    主内容被挤到屏幕下方、又被 overflow:hidden 裁掉，右侧整片空白。
    //    家长端则完全没兜底，新增特殊任务后出现侧栏被压窄 / 页面错乱。
    //    这里统一：flex row + 定宽侧栏 + 主区内部滚动；不再写死 px 高度、不再叠 zoom。
    if (root.dataset.apk === '1') {
      // v1.69.7：任务栏按钮左右被裁，侧栏整体收窄（原 268px 在 W20 上过宽）
      var SHELL_W = 232;
      apkEach('html, body, #app', function (el) {
        apkStyle(el, 'height', '100%');
        apkStyle(el, 'overflow', 'hidden');
      });
      // zoom:var() 在老 WebView 上失效、新 WebView 上又和固定高度叠加，统一关掉
      apkEach('#app', function (el) { apkStyle(el, 'zoom', '1'); });
      apkEach('.child-app.fit-screen, .parent-app.fit-screen', function (el) {
        apkStyle(el, 'display', 'flex');
        apkStyle(el, 'flex-direction', 'row');
        apkStyle(el, 'align-items', 'stretch');
        apkStyle(el, 'width', '100%');
        apkStyle(el, 'height', '100%');
        apkStyle(el, 'max-height', '100%');
        apkStyle(el, 'overflow', 'hidden');
      });
      apkEach('.child-sidebar, .parent-app.fit-screen .sidebar', function (el) {
        apkStyle(el, 'position', 'relative');
        apkStyle(el, 'top', 'auto');
        apkStyle(el, 'width', SHELL_W + 'px');
        apkStyle(el, 'min-width', SHELL_W + 'px');
        apkStyle(el, 'max-width', SHELL_W + 'px');
        apkStyle(el, 'flex', '0 0 ' + SHELL_W + 'px');
        apkStyle(el, 'height', '100%');
        apkStyle(el, 'max-height', '100%');
        apkStyle(el, 'overflow-y', 'auto');
      });
      apkEach('.child-main, .parent-app.fit-screen .main', function (el) {
        apkStyle(el, 'display', 'flex');
        apkStyle(el, 'flex-direction', 'column');
        apkStyle(el, 'flex', '1 1 auto');
        apkStyle(el, 'min-width', '0');
        apkStyle(el, 'height', '100%');
        apkStyle(el, 'max-height', '100%');
        apkStyle(el, 'overflow', 'hidden');
      });
      // 孩子端 .child-content 保持 flex column；家长端 .main-content 原本是 grid，改 block
      apkEach('.child-content', function (el) {
        apkStyle(el, 'display', 'flex');
        apkStyle(el, 'flex-direction', 'column');
        apkStyle(el, 'flex', '1 1 auto');
        apkStyle(el, 'min-height', '0');
        apkStyle(el, 'height', 'auto');
        apkStyle(el, 'overflow-y', 'auto');
        apkStyle(el, 'overflow-x', 'hidden');
      });
      apkEach('.parent-app.fit-screen .main-content', function (el) {
        // v1.77.0：成长总览的外层（统计卡 + 看板）由 lockParentOverview() 内联锁定为不滚 + 撑满，
        // 这里不再把它改成 display:block / overflow-y:auto（否则窗口一 resize 就又被放开滚动）
        // v1.82.0：快乐超市同理——舞台由 fitShopDrawers() 等比缩放居中，主内容区必须
        // 锁死一屏；写成 block + height:auto + overflow-y:auto 会让 884px 设计高度撑出
        // 252px 可滚区，拖到最下方时整张背景图被推上去、下半屏露白。
        if (el.querySelector('.overview-board') || el.querySelector('.shop-stage-frame')) return;
        apkStyle(el, 'display', 'block');
        apkStyle(el, 'flex', '1 1 auto');
        apkStyle(el, 'min-height', '0');
        apkStyle(el, 'height', 'auto');
        apkStyle(el, 'overflow-y', 'auto');
        apkStyle(el, 'overflow-x', 'hidden');
      });
      // 老 WebView 不认 flex gap，用 margin 把导航项拉开（图2 / 图9「间距过近」）
      apkEach('.side-nav', function (el) { apkStyle(el, 'margin-top', '10px'); });
      apkEach('.side-link', function (el) {
        apkStyle(el, 'margin-bottom', '12px');
        apkStyle(el, 'min-height', '48px');
      });
      apkEach('.child-sidebar .side-card, .parent-app.fit-screen .side-card', function (el) {
        apkStyle(el, 'margin-top', 'auto');
        apkStyle(el, 'flex-shrink', '0');
      });

      // v1.69.7（家长端第三轮后半）：老 WebView 不认 grid 的 fr / % 列宽，
      //   · 任务管理两栏会按内容撑开，特殊任务向左扩大压住每日任务（图 7）；
      //   · 我的设置两块面板会一起跟着整页滚（用户要求「两个下滑不要联动」）。
      // 统一改成 flex 定宽两栏，各自内部滚动，宽度写死 50% 不许扩张。
      apkEach('.parent-app.fit-screen .task-columns, .child-content .task-list-columns', function (el) {
        apkStyle(el, 'display', 'flex');
        apkStyle(el, 'flex-direction', 'row');
        apkStyle(el, 'align-items', 'stretch');
        apkStyle(el, 'width', '100%');
        apkStyle(el, 'overflow', 'hidden');
      });
      apkEach('.parent-app.fit-screen .task-columns > .task-col, .child-content .task-list-columns > .task-list-col', function (el) {
        apkStyle(el, 'flex', '1 1 50%');
        apkStyle(el, 'width', '50%');
        apkStyle(el, 'min-width', '0');
        apkStyle(el, 'max-width', '50%');
        apkStyle(el, 'box-sizing', 'border-box');
        apkStyle(el, 'overflow-y', 'auto');
        /* v1.69.21：任务模块铺了整块背景板后，窄栏里表格留了最小宽度，
           右侧「操作」列需要能横向滑到。其余模块仍锁 hidden，防止两栏
           按内容互相撑开（v1.69.7 的老问题）。 */
        var sceneTask = el.parentElement && el.parentElement.classList &&
          el.parentElement.classList.contains('scene-tasks');
        apkStyle(el, 'overflow-x', sceneTask ? 'auto' : 'hidden');
      });
      // 设置页：外框固定成实测像素高度，两块面板分别滚，互不联动
      var mcEl = document.querySelector('.parent-app.fit-screen .main-content');
      var mcH = mcEl ? (mcEl.clientHeight || mcEl.getBoundingClientRect().height) : 0;
      apkEach('.parent-app.fit-screen .settings-grid', function (el) {
        apkStyle(el, 'display', 'flex');
        apkStyle(el, 'flex-direction', 'row');
        apkStyle(el, 'align-items', 'stretch');
        apkStyle(el, 'overflow', 'hidden');
        if (mcH > 120) apkStyle(el, 'height', Math.round(mcH) + 'px');
        else apkStyle(el, 'height', '100%');
      });
      apkEach('.parent-app.fit-screen .settings-grid > .panel', function (el) {
        apkStyle(el, 'flex', '1 1 50%');
        apkStyle(el, 'width', '50%');
        apkStyle(el, 'min-width', '0');
        apkStyle(el, 'max-width', '50%');
        apkStyle(el, 'height', '100%');
        apkStyle(el, 'box-sizing', 'border-box');
        apkStyle(el, 'overflow-y', 'auto');
        apkStyle(el, 'overflow-x', 'hidden');
      });
      // 审核中心 / 任务管理：唯一面板撑到外框底部，底边与侧栏卡片对齐
      apkEach('.parent-app.fit-screen .main-content > :only-child', function (el) {
        apkStyle(el, 'min-height', '100%');
        apkStyle(el, 'box-sizing', 'border-box');
      });
    }

  }
  window.addEventListener('resize', function () { requestAnimationFrame(fixAspectBoxes); });
  window.addEventListener('orientationchange', function () { setTimeout(fixAspectBoxes, 260); });
  window.addEventListener('load', function () { setTimeout(fixAspectBoxes, 120); });

  // 最小化 / 锁屏后立刻静音，回到前台再按设置恢复。
  // 原生 Activity 的 onPause/onStop 也会调这两个函数（双保险）。
  function pauseAllAudio() {
    bgmPause();
    if (soundCtx && soundCtx.state === 'running' && soundCtx.suspend) {
      try { soundCtx.suspend(); } catch (err) { /* 忽略 */ }
    }
  }
  function resumeAllAudio() {
    if (soundCtx && soundCtx.state === 'suspended' && soundCtx.resume) {
      try { soundCtx.resume(); } catch (err) { /* 忽略 */ }
    }
    if (!document.hidden && bgmSetting().enabled) bgmPlayNow();
  }
  window.__pauseAudio = pauseAllAudio;
  window.__resumeAudio = resumeAllAudio;
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) pauseAllAudio(); else resumeAllAudio();
  });
  window.addEventListener('pagehide', pauseAllAudio);
  window.addEventListener('blur', pauseAllAudio);
  window.addEventListener('focus', function () { if (!document.hidden) resumeAllAudio(); });

  // 转轮旋转音效：棘轮「哒哒」由密到疏 + 起转风声 + 停下时的两声叮
  function playSpinSound() {
    if (!soundSetting().enabled) return;
    var c = uiAudio();
    if (!c) return;
    if (c.state === 'suspended' && c.resume) {
      try { c.resume(); } catch (err) { /* 忽略 */ }
    }
    var t0 = c.currentTime + 0.02;
    var spinDur = 4.2;
    try {
      for (var i = 0; i < 26; i++) {
        var p = i / 25;
        var at = t0 + spinDur * Math.pow(p, 0.56);
        tone(c, at, { type: 'square', f0: 1500 - 460 * p, dur: 0.028, vol: 0.05 });
      }
      tone(c, t0, { type: 'sawtooth', f0: 150, f1: 720, glide: 1.1, dur: 1.3, vol: 0.025 });
      tone(c, t0 + spinDur - 0.04, { type: 'triangle', f0: 1046, dur: 0.5, vol: 0.09 });
      tone(c, t0 + spinDur + 0.03, { type: 'triangle', f0: 1568, dur: 0.45, vol: 0.07 });
    } catch (err) { /* 播放失败不影响转动 */ }
  }

  // 四套清爽渐变主题：天蓝 / 暖橙 / 薄荷绿 / 粉红。  // bg→bg2 是整页底色渐变，primary→primary2 是主色块渐变；
  // ink / inkSoft 是随主题变化的深色文字，保证在底色渐变与主色块上对比度 ≥ 4.5:1。
  var THEMES = {
    blue: {
      name: '天蓝', primary: '#2f93e6', primary2: '#87c9f5', secondary: '#ffd166',
      bg: '#e7f4ff', bg2: '#bbdcf8', surface: '#f7fbff', panelTint: '#e9f4ff',
      ink: '#08294f', inkSoft: '#294d78'
    },
    orange: {
      name: '暖橙', primary: '#f7943d', primary2: '#ffc978', secondary: '#ffe08a',
      bg: '#fff2df', bg2: '#ffd7a8', surface: '#fffaf3', panelTint: '#fff1de',
      ink: '#4a2405', inkSoft: '#7f4a1c'
    },
    green: {
      name: '薄荷绿', primary: '#35bf72', primary2: '#8ee0a8', secondary: '#ffd166',
      bg: '#e3f9ec', bg2: '#b4e8c9', surface: '#f6fffa', panelTint: '#e8f8ee',
      ink: '#07351d', inkSoft: '#2a6140'
    },
    pink: {
      name: '粉红', primary: '#e86a9e', primary2: '#f7aecd', secondary: '#ffd166',
      bg: '#ffeef5', bg2: '#ffcde1', surface: '#fff9fc', panelTint: '#fff0f6',
      ink: '#3d0c23', inkSoft: '#7b3052'
    }
  };
  // 兼容旧版主题键
  var THEME_ALIAS = { mint: 'green', sun: 'orange', sky: 'blue' };
  var THEME_KEYS = Object.keys(THEMES);

  // v1.47.0：导航图标换成 3D 立体素材（原图已去白底、去水印、裁切居中，见 assets/nav/*.webp）
  // key 里旧名（overview / daily / me）都映射到同一份素材，避免改动调用方
  var NAV_ICON_FILE = {
    overview: 'home', home: 'home',
    daily: 'tasks', tasks: 'tasks',
    review: 'review', shop: 'shop', chest: 'chest',
    memories: 'memories', settings: 'settings', me: 'settings',
    popcorn: 'popcorn'
  };
  function QI(key) {
    // v1.82.0：学习乐园换成用户指定的「绿色爆米花桶」3D 图标（已去白底、裁切居中）。
    // 与其余导航项一样走 img.nvi，尺寸 / 行高 / 文字对齐完全一致，不再用 24px 的 emoji span
    //（旧写法让孩子端侧栏这一项比别项矮一截、文字左移，看起来「比其它模块窄」）。
    // v1.82.0：新图标放根目录单文件，APK 云端热更新的 webFiles 才能一起下发
    // （UpdateManager 的 safeName 不接受带 / 的资源名）。
    if (key === 'popcorn') return '<img class="nvi" src="popcorn-icon.webp?v=1.82.0" alt="" aria-hidden="true" draggable="false" />';
    var file = NAV_ICON_FILE[key] || key;
    return '<img class="nvi" src="assets/nav/' + file + '.webp?v=1.65.0" alt="" aria-hidden="true" draggable="false" />';
  }
  function normalizeThemeKey(key) {
    return THEMES[key] ? key : (THEME_ALIAS[key] || 'blue');
  }

  // 德智体美劳五个维度，每日任务每种一个。
  // icon 仍是表情（任务自建图标 / 旧数据比对都靠它），img 是 v1.52.0 的 3D 立体图标。
  var DOMAINS = [
    { key: '德', label: '德育', icon: '🤝', img: 'de' },
    { key: '智', label: '智育', icon: '📖', img: 'zhi' },
    { key: '体', label: '体育', icon: '🏃', img: 'ti' },
    { key: '美', label: '美育', icon: '🎨', img: 'mei' },
    { key: '劳', label: '劳育', icon: '🧹', img: 'lao' }
  ];

  // 五维立体图标：统一走这里输出，尺寸由外层容器决定
  function domainImgHTML(d, cls) {
    var file = d && d.img;
    if (!file) {
      var hit = DOMAINS.find(function (x) { return x.key === (d && d.key); }) || DOMAINS[0];
      file = hit.img;
    }
    var label = (d && d.label) || '';
    return '<img class="dimg' + (cls ? ' ' + cls : '') + '" src="assets/domain/' + file + '.webp?v=1.65.0"' +
      ' alt="' + label + '" draggable="false" />';
  }

  // 星币转轮：三档扇形，默认概率 60% / 30% / 10%，区间覆盖 1–100。
  // 概率由家长端「档位设置」维护，保存到 state.chestTiers；抽中的星币直接到账。
  var CHEST_TIERS = [
    { key: 'common',  label: '普通', icon: '🎈', probability: 60, min: 1,  max: 60  },
    { key: 'rare',    label: '稀有', icon: '🌟', probability: 30, min: 61, max: 90  },
    { key: 'special', label: '特殊', icon: '👑', probability: 10, min: 91, max: 100 }
  ];
  var TIER_COLORS = {
    common:  'rgba(77, 157, 255, .92)',
    rare:    'rgba(160, 107, 255, .92)',
    special: 'rgba(255, 171, 61, .95)'
  };

  // 老数据/新数据统一收敛为三档、概率合计 100%；任意一档改动后由事件处自动平衡其余两档。
  function normalizeChestTiers(list) {
    var result = JSON.parse(JSON.stringify(CHEST_TIERS));
    if (!Array.isArray(list) || !list.length) return result;
    result.forEach(function (t) {
      var saved = list.find(function (x) { return x && x.key === t.key; });
      if (!saved) return;
      var p = Number(saved.probability);
      if (isFinite(p) && p >= 0 && p <= 100) t.probability = Math.round(p);
    });
    var total = result.reduce(function (s, t) { return s + t.probability; }, 0);
    if (total <= 0) return JSON.parse(JSON.stringify(CHEST_TIERS));
    if (total !== 100) {
      result.forEach(function (t) { t.probability = Math.round(t.probability * 100 / total); });
      result[result.length - 1].probability = 100 - result.slice(0, -1)
        .reduce(function (s, t) { return s + t.probability; }, 0);
    }
    return result;
  }

  // 美好回忆按成长学段分块：v1.46.0 起只保留 学前 / 幼儿园 / 小学 三个标签
  var GRADES = ['学前', '幼儿园', '小学'];
  // 旧数据里的细分年级统一归并到「小学」；历史「初中」「自定义记忆点」也并入小学，
  // 否则标签被删后这些记忆点会没有入口、彻底看不见
  var GRADE_ALIAS = {
    '一年级': '小学', '二年级': '小学', '三年级': '小学',
    '四年级': '小学', '五年级': '小学', '六年级': '小学',
    '初中': '小学', '自定义记忆点': '小学'
  };
  var GRADE_ICONS = { '学前': '🧸', '幼儿园': '🎨', '小学': '🎒', '自定义记忆点': '✨' };
  // 自定义记忆点的候选图标（比原来 6 个更丰富，可换两行显示）
  var MEMORY_ICONS = ['🌟', '🎈', '🏅', '🎓', '📷', '🫶', '🚲', '🏫',
    '🎤', '🎨', '⚽', '🍼', '👣', '🧸', '🎹', '🌈'];

  var app = document.getElementById('app');
  var backdrop = document.getElementById('modalBackdrop');
  var modalInner = document.getElementById('modalInner');
  var demoPanel = document.getElementById('demoPanel');
  var demoFab = document.getElementById('demoFab');
  // v1.69.14：演示控制台的说明文字已删除。老 index.html 只走网页热更新时，
  // 由这里兜底移除，保证 OTA 设备也不会再看到这段说明词。
  (function () {
    var tip = document.querySelector('.demo-panel .tip');
    if (tip && tip.parentNode) tip.parentNode.removeChild(tip);
  })();

  // v1.56.0：绿板素材（弹窗卡片 / 回忆相框）万一加载不出来，用 CSS 画的同款板子兜底，
  // 不会只剩表单浮在表格上。先试 webp，再试 png，两个都失败才挂 frame-missing。
  (function ensureDialogFrame() {
    function fail() { document.documentElement.classList.add('frame-missing'); }
    var a = new Image();
    a.onerror = function () {
      var b = new Image();
      b.onerror = fail;
      b.src = 'assets/dialog-frame.png';
    };
    a.src = 'assets/dialog-frame.webp?v=1.65.0';
  })();

  // 三档设备版式：电脑 / 平板 / 手机。CSS 用 html[data-device] 分流，两端各自适配。
  // 不能只看宽度：电脑上开个小窗口不该变手机版，手机上横过来也不该变电脑版。
  function syncDeviceProfile() {
    var w = window.innerWidth;
    var ua = navigator.userAgent || '';
    var coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    var mobileUA = /Android|iPhone|iPad|iPod|Mobile|Windows Phone/i.test(ua);
    var tabletUA = /iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua));
    var profile;
    // v1.58.0：原来只认 w <= 1180，1280×800 / 1366×1024 这类主流平板（UA 里常带 Mobile）
    // 会掉进 desktop 档——平板专用样式全部失效，于是出现「五维被裁、任务还在分页、
    // 商品字号偏大、设置页显示不全」。触屏 + 尺寸在平板区间就一律按平板处理。
    var tabletSized = coarse && w > 600 && w <= 1400 && window.innerHeight <= 1200;
    // v1.69.14：取消「手机端」档位。全应用只保留电脑款 / 平板款两套版式，
    // 小屏设备（原 phone）一律并入平板款，不再出现第三套手机专用版式与底部导航。
    if (tabletUA || tabletSized || (mobileUA && w <= 900) || (coarse && w <= 700) || w <= 600) profile = 'tablet';
    else profile = 'desktop';

    // v1.52.0：孩子端平板直接复用电脑版外壳，再按屏幕等比缩放（不再做「半手机半电脑」的混合版式）
    var root = document.documentElement;
    var role = root.dataset.role || 'child';
    // v1.56.0：孩子端平板会被改成 desktop 档，CSS 里再想区分「平板」就分不出来了。
    // 这里单独记一个 data-tab（横竖屏都算），横滑商品 / 单列任务 / 回忆堆叠都靠它命中。
    var physicalTablet = profile === 'tablet';
    if (physicalTablet) root.dataset.tab = '1';
    else if (root.dataset.tab) delete root.dataset.tab;
    if (profile === 'tablet' && role === 'child') {
      profile = 'desktop';
      // 横屏平板走「电脑版等比缩放」；竖屏宽度不够，缩放后字太小，直接按电脑版响应式单列铺开
      if (w >= 900) root.dataset.childfit = '1';
      else if (root.dataset.childfit) delete root.dataset.childfit;
    } else if (root.dataset.childfit) {
      delete root.dataset.childfit;
    }

    if (root.dataset.device !== profile) root.dataset.device = profile;
    applyChildScale();
    applyFontScale();
    return profile;
  }

  // 孩子端平板：电脑版按 1280×800 的设计基准整体缩放，取宽高两个方向都放得下的比例
  function applyChildScale() {
    var root = document.documentElement;
    if (!root.dataset.childfit) {
      root.style.removeProperty('--ui-scale');
      root.style.removeProperty('--ui-inv');
      return;
    }
    var w = window.innerWidth, h = window.innerHeight;
    var baseW = 1280, baseH = 800;
    var s = Math.min(w / baseW, h / baseH);
    s = Math.max(0.5, Math.min(1.15, s));
    root.style.setProperty('--ui-scale', (Math.round(s * 1000) / 1000).toString());
    root.style.setProperty('--ui-inv', (Math.round((1 / s) * 1000) / 1000).toString());
  }

  // v1.53.0 平板：全部字号随屏幕等比缩放
  // 设计基准取 1024×768（小尺寸平板），按宽高两个方向的几何平均开方，
  // 大平板字更大、小平板字更小，各页表格/标题/按钮的字号始终同比例，不再出现
  // 「任务页字偏小、商品页字偏大」这种同一块屏幕里字号不统一的问题。
  // 电脑 / 手机保持各自原本的设计值（1），平板孩子端走 --ui-scale 整体缩放、这里也保持 1。
  var FS_BASE_W = 1024, FS_BASE_H = 768;
  function applyFontScale() {
    var root = document.documentElement;
    if (root.dataset.device !== 'tablet') {
      root.style.setProperty('--fs', '1');
      return;
    }
    var w = window.innerWidth || FS_BASE_W;
    var h = window.innerHeight || FS_BASE_H;
    var s = Math.sqrt((w / FS_BASE_W) * (h / FS_BASE_H));
    s = Math.max(0.86, Math.min(1.34, s));
    root.style.setProperty('--fs', (Math.round(s * 1000) / 1000).toString());
  }
  window.__applyFontScale = applyFontScale;
  // 家长端「成长总览」：右栏五维数据卡片高度有限，按需把整块内容等比缩小，保证五条经验条都在卡片内。
  // v1.77.0：从「只对平板」放开到「电脑版 / 平板 / APK 的家长端成长总览」——
  // 总览页整页不滚（背景钉死），窗口偏矮时靠等比缩小兜底，不再出现被裁切或上下滑动。
  function fitParentDomain() {
    var root = document.documentElement;
    if (root.dataset.role !== 'parent' || root.getAttribute('data-view') !== 'overview') return;
    var wrap = document.querySelector('.domain-panel .dsw-fit');
    if (!wrap) return;
    var dsw = wrap.querySelector('.dsw');
    if (!dsw) return;
    dsw.style.removeProperty('zoom');
    var avail = wrap.getBoundingClientRect().height;
    if (!avail) return;
    for (var i = 0; i < 3; i++) {
      var h = dsw.getBoundingClientRect().height;
      if (!h || h <= avail + 1) return;
      var cur = parseFloat(dsw.style.zoom || '1') || 1;
      var next = Math.max(0.6, cur * (avail / h) * 0.995);
      if (Math.abs(next - cur) < 0.008) return;
      dsw.style.zoom = (Math.round(next * 1000) / 1000).toString();
    }
  }
  window.__fitParentDomain = fitParentDomain;
  window.addEventListener('resize', function () {
    requestAnimationFrame(function () { lockParentOverview(); fitParentDomain(); });
  });

  /* v1.77.0：家长端「成长总览」——直接采用孩子端的做法：背景固定不上下滑，
     统计卡之下的看板吃掉剩余全部高度、两块面板撑满且内部不滚。
     写内联 !important 而不是 CSS 选择器，是因为历史上平板 / 电脑 / APK 对这一块
     有十几条带 :has() 的高优先级规则，内联样式能一次性压住全部；#app 每次整树重建，
     切换模块时这些内联样式随旧节点一起消失，不需要清理。 */
  function lockParentOverview() {
    var root = document.documentElement;
    if (root.dataset.role !== 'parent' || root.getAttribute('data-view') !== 'overview') return;
    var main = document.querySelector('.parent-app.fit-screen .main');
    var mc = document.querySelector('.parent-app.fit-screen .main-content');
    var ob = mc ? mc.querySelector('.overview-board') : null;
    if (!main || !mc || !ob) return;
    var tablet = root.dataset.device === 'tablet';
    apkStyle(main, 'overflow', 'hidden');
    apkStyle(main, 'height', '100vh');
    apkStyle(main, 'max-height', '100vh');
    apkStyle(main, 'display', 'flex');
    apkStyle(main, 'flex-direction', 'column');
    apkStyle(mc, 'display', 'flex');
    apkStyle(mc, 'flex-direction', 'column');
    apkStyle(mc, 'overflow', 'hidden');
    apkStyle(mc, 'flex', '1 1 auto');
    apkStyle(mc, 'min-height', '0');
    apkStyle(mc, 'height', 'auto');
    apkStyle(mc, 'max-height', 'none');
    var kids = mc.children, i;
    for (i = 0; i < kids.length; i++) {
      if (kids[i] === ob) continue;
      apkStyle(kids[i], 'flex', '0 0 auto');
      apkStyle(kids[i], 'margin-top', '12px');
    }
    apkStyle(ob, 'flex', '1 1 auto');
    apkStyle(ob, 'min-height', '0');
    apkStyle(ob, 'height', 'auto');
    apkStyle(ob, 'max-height', 'none');
    apkStyle(ob, 'display', 'grid');
    apkStyle(ob, 'grid-template-columns', 'minmax(0, .618fr) minmax(0, 1fr)');
    apkStyle(ob, 'gap', '14px');
    apkStyle(ob, 'align-items', 'stretch');
    apkStyle(ob, 'margin-top', '12px');
    apkStyle(ob, 'margin-bottom', '0');
    apkStyle(ob, 'overflow', 'hidden');
    var panels = ob.children;
    for (i = 0; i < panels.length; i++) {
      var p = panels[i];
      if (!p.classList || !p.classList.contains('panel')) continue;
      apkStyle(p, 'height', '100%');
      apkStyle(p, 'max-height', '100%');
      apkStyle(p, 'min-height', '0');
      apkStyle(p, 'margin-top', '0');
      apkStyle(p, 'overflow', 'hidden');
      apkStyle(p, 'display', 'flex');
      apkStyle(p, 'flex-direction', 'column');
    }
    var cal = ob.querySelector('.calendar-panel');
    if (cal) {
      apkStyle(cal, 'display', 'flex');
      var single = cal.querySelector('.cal-single');
      if (single) {
        apkStyle(single, 'flex', '1 1 auto'); apkStyle(single, 'min-height', '0');
        apkStyle(single, 'display', 'flex'); apkStyle(single, 'flex-direction', 'column');
      }
      var cg = cal.querySelector('.cal-grid');
      if (cg) { apkStyle(cg, 'flex', '1 1 auto'); apkStyle(cg, 'min-height', '0'); apkStyle(cg, 'grid-auto-rows', 'minmax(0, 1fr)'); }
      var days = cal.querySelectorAll('.cal-day');
      for (i = 0; i < days.length; i++) {
        if (tablet) {
          // 平板家长端：日期格套用孩子端尺寸（宽高比 1.12:1、最高 64px，行高均分把剩余高度摊开），
          // 不再把方格拉成 70px 高的竖长条
          apkStyle(days[i], 'aspect-ratio', '1.12 / 1'); apkStyle(days[i], 'height', 'auto');
          apkStyle(days[i], 'max-height', '64px'); apkStyle(days[i], 'min-height', '0');
          apkStyle(days[i], 'width', '100%');
        } else {
          apkStyle(days[i], 'aspect-ratio', 'auto'); apkStyle(days[i], 'height', '100%');
          apkStyle(days[i], 'max-height', 'none'); apkStyle(days[i], 'min-height', '0');
        }
      }
    }
    var dp = ob.querySelector('.domain-panel');
    if (dp) {
      var fit = dp.querySelector('.dsw-fit');
      if (fit) {
        apkStyle(fit, 'display', 'flex'); apkStyle(fit, 'flex', '1 1 auto');
        apkStyle(fit, 'min-height', '0'); apkStyle(fit, 'align-items', 'center');
        apkStyle(fit, 'justify-content', 'center');
      }
      var dsw = dp.querySelector('.dsw');
      if (dsw) { apkStyle(dsw, 'width', '100%'); apkStyle(dsw, 'min-height', '0'); apkStyle(dsw, 'height', 'auto'); apkStyle(dsw, 'align-self', 'flex-start'); }
    }
    if (tablet) {
      /* v1.81.0：平板家长端「成长总览」UI 直接套用平板孩子端：
         - 内容区不再被历史规则 align-items:center 收缩居中，统计卡与看板都撑满整宽；
         - 字号尺度用孩子端同一公式（1280×800 基准等比），面板内边距 / 统计卡尺寸与孩子端一致；
         - 日历日期格按孩子端 1.12:1 等比（上面已改），图例小一号单行。
         功能（统计卡跳转、切换月份、五维）原样保留。 */
      var sc = Math.max(0.5, Math.min(1.15, Math.min(window.innerWidth / 1280, window.innerHeight / 800)));
      mc.style.setProperty('--fs', String(Math.round(sc * 1000) / 1000));
      apkStyle(mc, 'align-items', 'stretch');
      apkStyle(mc, 'justify-content', 'flex-start');
      for (i = 0; i < kids.length; i++) {
        if (kids[i] === ob) continue;
        if (kids[i].classList && kids[i].classList.contains('stats-grid')) {
          apkStyle(kids[i], 'width', '100%');
          apkStyle(kids[i], 'max-width', 'none');
          apkStyle(kids[i], 'align-self', 'stretch');
          apkStyle(kids[i], 'box-sizing', 'border-box');
          apkStyle(kids[i], 'margin-left', '0');
          apkStyle(kids[i], 'margin-right', '0');
          apkStyle(kids[i], 'padding', '4px 8px');
          apkStyle(kids[i], 'gap', '14px');
          apkStyle(kids[i], 'grid-template-columns', 'repeat(3, minmax(0, 1fr))');
        }
      }
      apkStyle(ob, 'width', '100%');
      apkStyle(ob, 'max-width', 'none');
      apkStyle(ob, 'box-sizing', 'border-box');
      apkStyle(ob, 'margin-left', '0');
      apkStyle(ob, 'margin-right', '0');
      var cards = mc.querySelectorAll('.stat-card');
      for (i = 0; i < cards.length; i++) {
        apkStyle(cards[i], 'padding', '12px 16px');
        apkStyle(cards[i], 'border-radius', '16px');
        apkStyle(cards[i], 'gap', '10px');
        var scL = cards[i].querySelector('.label'), scV = cards[i].querySelector('.value');
        var scI = cards[i].querySelector('.sc-ico'), scS = cards[i].querySelector('.sc-side');
        var scSb = cards[i].querySelector('.sc-side b');
        if (scL) apkStyle(scL, 'font-size', 'calc(18px * var(--fs))');
        if (scV) { apkStyle(scV, 'font-size', 'calc(38px * var(--fs))'); apkStyle(scV, 'margin-top', '5px'); apkStyle(scV, 'gap', '4px'); }
        if (scI) apkStyle(scI, 'font-size', 'calc(28px * var(--fs))');
        if (scS) { apkStyle(scS, 'font-size', 'calc(14px * var(--fs))'); apkStyle(scS, 'gap', '2px'); }
        if (scSb) apkStyle(scSb, 'font-size', 'calc(15px * var(--fs))');
      }
      var panels2 = ob.children;
      for (i = 0; i < panels2.length; i++) {
        if (panels2[i].classList && panels2[i].classList.contains('panel')) {
          apkStyle(panels2[i], 'padding', '14px 18px');
          apkStyle(panels2[i], 'min-width', '0');
          apkStyle(panels2[i], 'box-sizing', 'border-box');
        }
      }
      var legend = ob.querySelector('.cal-legend');
      if (legend) {
        apkStyle(legend, 'margin-top', '8px');
        apkStyle(legend, 'font-size', 'calc(12px * var(--fs))');
        apkStyle(legend, 'gap', '10px');
        apkStyle(legend, 'flex-wrap', 'nowrap');
      }
    }
  }

  syncDeviceProfile();

  var deviceId = localStorage.getItem(DEVICE_KEY);
  if (!deviceId) {
    deviceId = 'dev-' + Math.random().toString(36).slice(2, 9);
    localStorage.setItem(DEVICE_KEY, deviceId);
  }

  var parentTab = 'overview';
  var parentFilter = 'pending';  // 审核中心默认只看待审核（全部/待审核/已通过/已驳回仍可手动切换）
  var REVIEW_PAGE_SIZE = 8;      // 审核中心每页条数
  var TASK_PAGE_SIZE = 5;        // 任务管理每列每页条数
  var MEMORY_PAGE_SIZE = 8;      // 美好回忆每个阶段每页张数
  var pageState = {
    review: 1, daily: 1, special: 1, memory: 1, voucher: 1,
    shop: 1, orders: 1, chest: 1, history: 1,
    home: 1, childDaily: 1, childMemory: 1, childVoucher: 1, childShop: 1, childOrders: 1, childChest: 1
  };
  // 电视 / 平板 / 手机三档：每页条数按屏幕尺寸控制，保证一屏放得下、不出现滚动条
  var FIT_SIZES = {
    tv:     { review: 6,  daily: 4, special: 4, memory: 4, voucher: 4, shop: 4, orders: 4, chest: 4, history: 4, home: 4, childDaily: 4, childMemory: 3, childVoucher: 2, childShop: 4, childOrders: 3, childChest: 3 },
    tablet: { review: 3,  daily: 4, special: 4, memory: 2, voucher: 3, shop: 2, orders: 2, chest: 3, history: 2, home: 3, childDaily: 2, childMemory: 2, childVoucher: 2, childShop: 3, childOrders: 2, childChest: 2 },
    phone:  { review: 3,  daily: 2, special: 2, memory: 2, voucher: 1, shop: 1, orders: 1, chest: 2, history: 1, home: 3, childDaily: 3, childMemory: 2, childVoucher: 1, childShop: 2, childOrders: 2, childChest: 2 }
  };
  function screenBand() {
    var w = window.innerWidth, h = window.innerHeight;
    if (w >= 1400 || (w >= 1000 && h >= 900)) return 'tv';
    if (w >= 700) return 'tablet';
    return 'phone';
  }
  // v1.25.0：每页条数不再写死。渲染后按「列表剩余空白高度」实测还能再放几条，
  // 逐步增大 pageCap；内容能一屏放下时 pagerHTML() 自动不渲染分页控件。
  var pageCap = {};                 // kind -> 实测每页条数（只增不减，避免来回重绘）
  var autoFitPending = false;
  var autoFitHops = 0;
  var autoFitRendering = false;
  var AUTO_FIT_MAX_HOPS = 6;   // 容纳「放大后又回退」的调整次数

  function baseFitSize(kind) {
    var set = FIT_SIZES[screenBand()] || FIT_SIZES.tablet;
    return set[kind] || 6;
  }
  // v1.53.0 平板窄屏：商品页在 CSS 里已改成上下单列（≤1180px），面板高度由内容撑开、
  // 没有可量化的「剩余高度」，分页实测会把每页压到 2 行。单列布局整页本来就能滚动，直接不再限条数。
  function tabletStackedLayout(maxWidth) {
    return ROLE === 'parent' &&
      document.documentElement.dataset.device === 'tablet' &&
      window.matchMedia('(max-width: ' + maxWidth + 'px)').matches;
  }
  // v1.56.0：平板上一律不分页——任务管理 / 审核中心 / 快乐超市 / 美好回忆 / 孩子端超市
  // 全部一次渲染，靠整页上下滚（孩子端超市是左右滑）查看，翻页条自然消失。
  var NO_PAGER_KINDS = {
    review: 1, daily: 1, special: 1, shop: 1, voucher: 1,
    memory: 1, childShop: 1, childVoucher: 1, childMemory: 1
  };
  function childTabletLayout() {
    return ROLE === 'child' && document.documentElement.dataset.tab === '1';
  }
  function fitSize(kind) {
    if (NO_PAGER_KINDS[kind] && document.documentElement.dataset.device === 'tablet') return 999;
    if ((kind === 'childShop' || kind === 'childVoucher' || kind === 'childMemory') && childTabletLayout()) return 999;
    // 单列堆叠时面板高度由内容撑开，没有「剩余空间」可量，实测分页会把每页压到 2 行；
    // 这几种布局整页本来就能滚动，直接不限条数。
    if (kind === 'shop' && tabletStackedLayout(1180)) return 99;
    if ((kind === 'daily' || kind === 'special') && tabletStackedLayout(900)) return 99;
    return pageCap[kind] || baseFitSize(kind);
  }
  // 分页器的前一个兄弟就是列表容器：table / .xxx-grid / .xxx-list
  function pageItemsOf(listEl) {
    if (!listEl) return [];
    var rows;
    if (listEl.tagName === 'TABLE') rows = listEl.querySelectorAll('tbody tr');
    else if (listEl.children.length === 1 && listEl.children[0].tagName === 'TABLE') rows = listEl.children[0].querySelectorAll('tbody tr');
    else rows = listEl.children;
    return Array.prototype.filter.call(rows || [], function (el) {
      return el.getBoundingClientRect().height > 0;
    });
  }
  function measurePageCaps() {
    var changed = false;
    var pagers = document.querySelectorAll('.fit-pager[data-pager]');
    Array.prototype.forEach.call(pagers, function (pager) {
      var kind = pager.getAttribute('data-pager');
      var total = Number(pager.getAttribute('data-total')) || 0;
      if (!total) return;
      var listEl = pager.previousElementSibling;
      var items = pageItemsOf(listEl);
      if (!items.length) return;
      var rects = items.map(function (el) { return el.getBoundingClientRect(); });
      var top0 = Math.round(rects[0].top);
      // 网格布局一行可能有多张卡，按「行」而不是「个」计算还能再放多少
      var perRow = rects.filter(function (r) { return Math.abs(Math.round(r.top) - top0) <= 2; }).length || 1;
      var rowH = (rects[0].height || 24) + 8;
      var lastBottom = rects.reduce(function (m, r) { return Math.max(m, r.bottom); }, 0);
      // 可用空间 = 列表与分页控件之间的空白 + 分页控件下方直到主内容区底部的空白。
      // 后者在「分页控件紧跟列表、下面留一大片背景」时尤其重要（美好回忆就是这种）。
      var pagerRect = pager.getBoundingClientRect();
      // 只量当前面板里的空白。原先拿整个 main-content 当边界，会把左右两栏之间、
      // 以及别的面板下方的空隙都算进来，导致每页条数被撑大、分页器被挤出面板裁掉。
      var host = pager.parentElement;
      while (host && host !== document.body && !(host.classList && host.classList.contains('panel'))) {
        host = host.parentElement;
      }
      if (!host || host === document.body) {
        host = document.querySelector('.child-content') || pager.parentElement;
      }
      var hostStyle = window.getComputedStyle(host);
      var hostBottom = host.getBoundingClientRect().bottom - (parseFloat(hostStyle.paddingBottom) || 0);
      var below = 0, sib = pager.nextElementSibling;
      while (sib) { below += sib.getBoundingClientRect().height; sib = sib.nextElementSibling; }
      var freeBelow = Math.max(0, hostBottom - pagerRect.bottom - below);
      // 容量只增不减会在「一次放大过头」时把最后一行卡片挤到分页器上，
      // 这里允许回退一格，直到列表能完整落在分页器上方。
      // 列表压到分页器、或者列表 + 分页器一起顶出面板底边，都算放不下 → 回退一行
      var spilled = lastBottom > pagerRect.top + 2 ||
        pagerRect.bottom > hostBottom + 1 ||
        lastBottom > hostBottom + 1;
      if (spilled) {
        var cur = pageCap[kind] || baseFitSize(kind);
        if (cur > 1) { pageCap[kind] = cur - 1; changed = true; }
        return;
      }
      var free = (pagerRect.top - lastBottom) + freeBelow;
      if (free <= 0) return;
      var extraRows = Math.floor((free + rowH * 0.45) / rowH);
      // 网格一行能放几张由 CSS 决定；当前页可能只显示了 2 张但一行其实能放 5 张，
      // 所以要按「列数 × 行数」算容量，而不是简单在已显示条数上加行。
      var cols = perRow;
      var gt = window.getComputedStyle(listEl).gridTemplateColumns;
      if (gt && gt !== 'none') {
        var n = gt.split(/\s+/).filter(Boolean).length;
        if (n > 0) cols = n;
      }
      var rowsNow = Math.max(1, Math.ceil(items.length / cols));
      var cap = Math.min(total, (rowsNow + Math.max(0, extraRows)) * cols);
      if (cap > (pageCap[kind] || baseFitSize(kind))) {
        pageCap[kind] = cap;
        changed = true;
      }
    });
    return changed;
  }
  function scheduleAutoFit() {
    // v1.69.7：平板档位一律不分页（NO_PAGER_KINDS），实测分页再重绘既没意义
    // 又会让老 WebView 在每次点击后连续 render 好几轮，是卡顿来源之一。
    if (isTabletLike()) return;
    if (autoFitPending) return;
    autoFitPending = true;
    window.requestAnimationFrame(function () {
      autoFitPending = false;
      if (autoFitHops >= AUTO_FIT_MAX_HOPS) return;
      if (measurePageCaps()) {
        autoFitHops++;
        autoFitRendering = true;
        render();
        autoFitRendering = false;
      }
    });
  }
  function resetPages() {
    Object.keys(pageState).forEach(function (k) { pageState[k] = 1; });
  }
  var memStage = null;           // 美好回忆当前查看的成长阶段
  var childSection = 'home';
  var currentMemoryId = null;
  var pendingChildPhoto = null;   // 新增/编辑孩子时暂存的头像照片（data URL）
  var childPhotoMode = 'add';     // 'add' 新增孩子 / 'edit' 编辑已有孩子
  var editingChildId = null;      // 正在编辑的孩子 id
  var pendingChildTheme = 'blue'; // 新增/编辑孩子时选中的专属主题色
  var pendingChildGender = 'boy'; // v1.43.0：新增/编辑孩子时选中的性别 'boy' / 'girl'
  var DEFAULT_ENCOURAGE = '今天也要闪闪发光 ✨';  // 孩子端首页默认鼓励词
  // 孩子端欢迎语统一取孩子档案里的鼓励词，老档案由 normalizeState 补默认值
  function childEncourage(c) {
    return (c && typeof c.encourage === 'string' && c.encourage.trim())
      ? c.encourage.trim() : DEFAULT_ENCOURAGE;
  }
  var calCursor = null;           // 打卡日历当前查看的月份 { y, m }
  var memSorter = null;           // 美好回忆网格的 PhotoDragSort 实例（render 后重建）
  var memDragGuardUntil = 0;      // 拖拽刚结束时短暂屏蔽点击，避免误触打开弹窗
  var wheelRotation = 0;          // 星币转轮累计角度，保证连续转动只往前走
  var wheelSpinning = false;      // 转轮动画中，屏蔽重复点击
  var chestTiersOpen = false;     // v1.69.20 场景版：家长端「档位设置」抽屉是否展开
  var channel = null;
  var syncOnline = false;
  // v1.81.0：平板 / APK 流畅度——记住上一次从服务端拿到的存档原文，轮询时原文没变
  // 就直接跳过 JSON.parse + mergeState；并防止重入与视频播放时干扰。
  var lastRemoteRaw = null;
  var pullingRemote = false;
  function playerActive() {
    try { return !!(window.Popcorn && window.Popcorn._debug && window.Popcorn._debug().player); } catch (e) { return false; }
  }

  /* ---------------- utilities ---------------- */

  function esc(value) {
    return cleanDisplayText(String(value == null ? '' : value))
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function parentPin() { return localStorage.getItem(PIN_KEY) || DEFAULT_PIN; }

  function parentUnlocked() {
    if (ROLE !== 'parent') return true;
    try { return sessionStorage.getItem(PARENT_OK_KEY) === '1'; } catch (e) { return true; }
  }
  function markParentUnlocked() {
    try { sessionStorage.setItem(PARENT_OK_KEY, '1'); } catch (e) { /* 隐私模式忽略 */ }
  }
  function clearParentUnlocked() {
    try { sessionStorage.removeItem(PARENT_OK_KEY); } catch (e) { /* ignore */ }
  }

  function openParentGate() {
    openModal(
      '<div class="modal-top"><h3 id="modalTitle">🔒 进入家长端</h3></div>' +
      '<div class="modal-body"><div class="big-emoji">🔒</div>' +
        '<p>请输入家长模式密码（初始密码 1234）</p>' +
        '<input id="parentPinInput" type="password" inputmode="numeric" maxlength="8" autocomplete="off" placeholder="家长密码" />' +
        '<p class="pin-error" id="parentPinError"></p>' +
      '</div>' +
      '<div class="modal-foot"><button class="btn btn-ghost" data-act="close">取消</button>' +
        '<button class="btn btn-primary" data-act="check-parent-pin">确认进入</button></div>'
    );
    armPinModal('parentPinInput');
  }

  // v1.69.3：学习机 / 平板上软键盘会盖住「屏幕正中」的弹窗
  // （现象是点了返回家长端只弹出键盘、看不见密码框）。
  // ① 给遮罩打 pin-gate 标记，CSS 把弹窗挪到上半屏；
  // ② 不再一打开就 focus——让用户先看见弹窗，点输入框才弹键盘；
  // ③ 输入框获得焦点后滚进可视区，避免键盘再把它顶出去。
  function armPinModal(inputId) {
    // 桌面档位完全不挂这个类，CSS 也不会命中，电脑网页版保持原样
    if (isTabletLike()) backdrop.classList.add('pin-gate');
    var input = document.getElementById(inputId);
    if (!input) return;
    if (isTabletLike()) {
      input.addEventListener('focus', function () {
        setTimeout(function () {
          try { input.scrollIntoView({ block: 'center' }); } catch (err) { /* 老 WebView */ }
        }, 260);
      });
    } else {
      input.focus();
    }
  }

  function openPinSettings() {
    openModal(
      '<div class="modal-top"><h3 id="modalTitle">🔒 修改家长密码</h3></div>' +
      '<div class="modal-body"><div class="big-emoji">🔒</div>' +
        '<p>当前密码：<b>' + esc(parentPin()) + '</b></p>' +
        '<input id="newParentPin" type="password" inputmode="numeric" maxlength="8" autocomplete="off" placeholder="输入新密码（4-8 位）" />' +
        '<p class="pin-error" id="pinSettingError"></p>' +
      '</div>' +
      '<div class="modal-foot"><button class="btn btn-ghost" data-act="close">取消</button>' +
        '<button class="btn btn-primary" data-act="save-parent-pin">保存密码</button></div>'
    );
    armPinModal('newParentPin');
  }

  // 是否需要跑新装引导：APK + 原本没有任何存档 + 没打过完成标记。
  // HAD_STATE_BEFORE 是覆盖安装不重复弹引导的关键：老设备的 localStorage / 私有
  // state.json 都在，值为 true，直接跳过。
  function onboardNeeded() {
    if (!IS_APK) return false;
    if (HAD_STATE_BEFORE) return false;
    try { if (localStorage.getItem(ONBOARD_KEY)) return false; } catch (e) { /* ignore */ }
    return true;
  }

  // 第 1 个弹窗：设置家长密码。刻意不显示「当前密码」，也不给取消按钮。
  function openOnboardPinModal() {
    onboardingActive = true;
    openModal(
      '<div class="modal-top"><h3 id="modalTitle">🔒 设置家长密码</h3></div>' +
      '<div class="modal-body"><div class="big-emoji">🔒</div>' +
        '<p style="text-align:center">欢迎使用快乐童年！<br>先设置一个家长密码，<br>之后进入家长端、管理任务都会用到它。</p>' +
        '<input id="onboardPin" type="password" inputmode="numeric" maxlength="8" autocomplete="off" placeholder="4-8 位数字密码" />' +
        '<p class="pin-error" id="onboardPinError"></p>' +
      '</div>' +
      '<div class="modal-foot"><button class="btn btn-primary" data-act="onboard-pin-next">下一步：新增孩子</button></div>'
    );
    armPinModal('onboardPin');
  }

  // 第 2 个弹窗：新增孩子。复用现有表单，但允许先不传头像照片
  // （纯净包第一次打开手上没有照片，强制上传会永远卡住首启）。
  function openOnboardChildModal() {
    childPhotoMode = 'add';
    editingChildId = null;
    pendingChildPhoto = null;
    pendingChildGender = 'boy';
    pendingChildTheme = THEME_KEYS[0];
    openModal(
      '<div class="modal-top"><h3 id="modalTitle">🧒 新增孩子</h3></div>' +
      '<div class="modal-body">' +
        '<p style="text-align:center;margin:0 0 8px">给孩子起个昵称吧～<br>头像照片可以稍后在孩子头像处补上。</p>' +
        childFormHTML(false, null) + '</div>' +
      '<div class="modal-foot"><button class="btn btn-primary" data-act="save-child">保存并开始使用</button></div>'
    );
  }

  function finishOnboarding() {
    onboardingActive = false;
    try { localStorage.setItem(ONBOARD_KEY, '1'); } catch (e) { /* ignore */ }
    // 家长端锁屏状态下引导结束后直接放行并重新渲染，避免再弹一次「进入家长端」门禁。
    if (ROLE === 'parent') { markParentUnlocked(); render(); }
  }

  function fmt(ts) {
    if (!ts) return '—';
    var d = new Date(ts);
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' +
      String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  // 把 2021-05-12 显示成 2021年5月12日（不走 Date 解析，避免时区偏移）
  function formatDateCN(value) {
    if (!value) return '';
    var parts = String(value).slice(0, 10).split('-');
    if (parts.length < 3) return String(value);
    return parts[0] + '年' + Number(parts[1]) + '月' + Number(parts[2]) + '日';
  }

  function todayISO() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function hexToRgb(hex) {
    var h = hex.replace('#', '');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }

  function relLum(hex) {
    var rgb = hexToRgb(hex).map(function (v) {
      var x = v / 255;
      return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  }

  function contrast(a, b) {
    var l1 = relLum(a), l2 = relLum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }

  // 主题跟随孩子档案：每个孩子有自己的 theme，切换头像时整页配色跟着切。
  // saveToChild=true 表示用户手动改色，写入当前孩子并同步到另一台设备。
  function activeTheme() {
    var c = activeChild();
    return c && THEMES[c.theme] ? normalizeThemeKey(c.theme) : currentTheme();
  }

  function applyTheme(key, saveToChild, skipRender) {
    var k = normalizeThemeKey(key);
    var t = THEMES[k];
    var root = document.documentElement;
    var rgb = hexToRgb(t.primary).join(', ');
    root.style.setProperty('--primary', t.primary);
    root.style.setProperty('--primary2', t.primary2);
    root.style.setProperty('--primary-rgb', rgb);
    root.style.setProperty('--primary-grad', 'linear-gradient(135deg, ' + t.primary + ', ' + t.primary2 + ')');
    root.style.setProperty('--bg', t.bg);
    root.style.setProperty('--bg2', t.bg2);
    root.style.setProperty('--bg-grad', 'linear-gradient(145deg, ' + t.bg + ' 0%, ' + t.bg2 + ' 100%)');
    root.style.setProperty('--secondary', t.secondary);
    root.style.setProperty('--surface', t.surface);
    root.style.setProperty('--panel-tint', t.panelTint);
    root.style.setProperty('--ink', t.ink);
    root.style.setProperty('--ink-soft', t.inkSoft);
    // 主色渐变上的文字：按渐变最亮端判断白字是否够清晰，否则用本主题深色。
    // 深色文字随主题变化（深蓝 / 深棕 / 深绿），在亮色渐变上对比度均 ≥ 4.5:1。
    root.style.setProperty('--on-primary', contrast('#ffffff', t.primary2) >= 4.5 ? '#ffffff' : t.ink);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t.primary);
    localStorage.setItem(THEME_KEY, k);
    /* v1.69.33：主题/孩子变化后立刻对现有 DOM 强制同步一次选中态，
       不受 render 是否执行、是否被同步轮询覆盖影响（详见 syncThemeUI）。 */
    syncThemeUI();
    if (saveToChild) {
      var c = activeChild();
      if (c) {
        c.theme = k;
        // v1.69.4：主题色改动必须给孩子档案打时间戳。
        // 合并内核 mergeList/pickItem 是按条目 _u 裁决的，以前只改 c.theme 不更新 _u，
        // 2.5 秒后的定时同步就会拿旧档案把主题色反覆盖回去 —— 表现为「切完几秒又变回
        // 新建孩子时选的那个颜色」。此修复对电脑 / 手机 / 平板三端同时生效。
        c.themeU = Math.max(Date.now(), (Number(c.themeU) || 0) + 1);
        c._u = Math.max(c.themeU, (Number(c._u) || 0) + 1);
      }
      persist();            // persist 内部会 render 并同步
    } else if (!skipRender) {
      render();
    }
  }

  function currentTheme() {
    return normalizeThemeKey(localStorage.getItem(THEME_KEY));
  }

  // 各成长阶段相对「一年级」的年份偏移，用来给示例记忆点生成合理日期
  var GRADE_YEAR_OFFSET = { '学前': 5, '幼儿园': 3, '小学': 1, '自定义记忆点': 0 };

  // 给某个阶段的第 n 个记忆点生成一个具体日期（9 月前算上一学年）
  function stageDate(grade, n) {
    var now = new Date();
    var year = now.getFullYear();
    if (now.getMonth() < 8) year -= 1;
    year -= (GRADE_YEAR_OFFSET[grade] || 0);
    var months = [4, 7, 10], days = [12, 18, 9];
    return year + '-' + pad2(months[n % 3]) + '-' + pad2(days[n % 3]);
  }

  function defaultMemories() {
    // 每个成长阶段都有专属的历史性记忆点（含学前的 0-3 岁）
    var scenes = [
      { grade: '学前', title: '第一次开口叫妈妈', icon: '👶', note: '全家都笑出了声' },
      { grade: '学前', title: '迈出人生第一步', icon: '👣', note: '摇摇晃晃走向我' },
      { grade: '学前', title: '第一次自己拿小勺', icon: '🍼', note: '吃得满脸都是' },
      { grade: '幼儿园', title: '交到第一个朋友', icon: '🤝', note: '第一次有了好朋友' },
      { grade: '幼儿园', title: '学会骑自行车', icon: '🚲', note: '松开辅助轮的那天' },
      { grade: '幼儿园', title: '第一次自己穿衣服', icon: '👕', note: '纽扣一颗一颗扣好' },
      { grade: '一年级', title: '第一次独自上学', icon: '🏫', note: '背起书包走向校门' },
      { grade: '一年级', title: '戴上红领巾', icon: '🚩', note: '成为少先队员' },
      { grade: '一年级', title: '认识第一位老师', icon: '👩‍🏫', note: '学会说「老师好」' },
      { grade: '二年级', title: '获得第一份奖状', icon: '🏅', note: '努力被看见的那一刻' },
      { grade: '二年级', title: '第一次考满分', icon: '💯', note: '认真复习有了回报' },
      { grade: '三年级', title: '第一次上台演讲', icon: '🎤', note: '勇敢地站在舞台中央' },
      { grade: '三年级', title: '第一次参加运动会', icon: '🏃', note: '为班级加油呐喊' },
      { grade: '四年级', title: '读完第一本厚书', icon: '📚', note: '故事里的新世界' },
      { grade: '四年级', title: '第一次帮助同学', icon: '🫶', note: '给予比收获更快乐' },
      { grade: '五年级', title: '第一次当班干部', icon: '🎖️', note: '学着为大家服务' },
      { grade: '五年级', title: '第一次户外露营', icon: '⛺', note: '在星空下入睡' },
      { grade: '六年级', title: '小学毕业合影', icon: '🎓', note: '和老师说声再见' },
      { grade: '六年级', title: '给未来的自己写信', icon: '✉️', note: '约定十年后再打开' }
    ];
    var counters = {};
    return scenes.map(function (s, i) {
      var g = GRADE_ALIAS[s.grade] || s.grade;   // v1.43.0：细分年级并入「小学」学段
      var n = counters[g] || 0;
      counters[g] = n + 1;
      return {
        id: 'm' + (i + 1), title: s.title, icon: s.icon,
        grade: g, note: s.note, date: stageDate(g, n),
        photo: null, at: null
      };
    });
  }

  // v1.69.14：新增孩子时，为「学前 / 幼儿园 / 小学」三个阶段各预置 3 个记忆点，
  // 新孩子的美好回忆一进来就有内容。id 带 childId，多个孩子不会撞 id，
  // 也不会被 mergeState 当成同一条记录互相覆盖。
  function defaultMemoriesForChild(childId) {
    var counters = {}, out = [];
    defaultMemories().forEach(function (m) {
      var g = m.grade;
      var n = counters[g] || 0;
      if (n >= 3) return;
      counters[g] = n + 1;
      out.push({
        id: 'm-' + childId + '-' + g + '-' + (n + 1),
        childId: childId, title: m.title, icon: m.icon, grade: g,
        note: m.note, date: m.date, photo: null, at: null, _u: Date.now()
      });
    });
    return out;
  }

  // 宝箱默认奖池：6 个普通 + 3 个稀有 + 1 个特殊，正好对应 6:3:1
  function defaultChestPool() {
    return [
      { id: 'p1',  tier: 'common',  icon: '🍬', name: '一颗小糖果' },
      { id: 'p2',  tier: 'common',  icon: '🌈', name: '卡通贴纸一张' },
      { id: 'p3',  tier: 'common',  icon: '📖', name: '睡前多讲一个故事' },
      { id: 'p4',  tier: 'common',  icon: '🕒', name: '晚睡 15 分钟' },
      { id: 'p5',  tier: 'common',  icon: '🎨', name: '一起画一幅画' },
      { id: 'p6',  tier: 'common',  icon: '⚽', name: '多玩 20 分钟' },
      { id: 'p7',  tier: 'rare',    icon: '🍦', name: '周末冰淇淋券' },
      { id: 'p8',  tier: 'rare',    icon: '🎬', name: '家庭电影之夜' },
      { id: 'p9',  tier: 'rare',    icon: '🧸', name: '挑一本新绘本' },
      { id: 'p10', tier: 'special', icon: '🎡', name: '周末游乐场一日游' }
    ];
  }

  // 小卖部：家长上架商品，孩子用星币（stars）兑换
  function defaultShop() {
    return {
      items: [
        { id: 's1', name: '卡通贴纸一整套', icon: '🌈', price: 8, note: '挑一版最喜欢的贴纸' },
        { id: 's2', name: '睡前多读一个故事', icon: '📖', price: 12, note: '今晚的故事时间加长' },
        { id: 's3', name: '周末冰淇淋券', icon: '🍦', price: 15, note: '和爸爸妈妈一起去' },
        { id: 's4', name: '当一天小家长', icon: '👑', price: 25, note: '今天由你来安排' },
        { id: 's5', name: '公园野餐日', icon: '🧺', price: 30, note: '周末全家去公园' },
        { id: 's6', name: '挑选一个小玩具', icon: '🧸', price: 45, note: '一起去店里慢慢挑' }
      ],
      orders: []
    };
  }

  function shopData() {
    return state.shop || { items: [], orders: [] };
  }

  function voucherData() { return state.vouchers || []; }
  function vouchersOf(childId) {
    return voucherData().filter(function (v) { return v.childId === childId; });
  }
  function pendingVoucherCount(childId) {
    return vouchersOf(childId).filter(function (v) { return v.status !== 'redeemed'; }).length;
  }
  function voucherStatusHTML(v) {
    return v.status === 'redeemed'
      ? '<span class="status done">已核销</span>'
      : '<span class="status pending">待核销</span>';
  }
  function issueVoucher(data) {
    state.vouchers = state.vouchers || [];
    var row = {
      id: 'v' + Date.now() + Math.random().toString(36).slice(2, 6),
      childId: data.childId, childName: data.childName || '', source: data.source,
      sourceId: data.sourceId || '', name: data.name, icon: data.icon || '🎁',
      tier: data.tier || '', price: Number(data.price) || 0, at: data.at || Date.now(),
      status: 'pending', redeemedAt: null
    };
    state.vouchers.unshift(row);
    return row;
  }

  function activeChild() {
    return state.children.find(function (c) { return c.id === state.activeChildId; }) ||
      state.children[0] ||
      { id: '', name: '孩子', avatar: '🧒', stars: 0, streak: 0 };
  }

  function childTasks() {
    var id = activeChild().id;
    return state.tasks.filter(function (t) { return t.childId === id; });
  }

  // 孩子头像：新增的孩子上传真实照片，老数据仍是表情头像，两种都能显示
  function childAvatarInner(c) {
    return c.photo
      ? '<img class="avatar-photo" src="' + esc(c.photo) + '" alt="' + esc(c.name) + '" />'
      : '<span class="avatar-emoji">' + esc(c.avatar || '🧒') + '</span>';
  }
  function childAvatarHTML(c, cls) {
    return '<span class="' + (cls || 'avatar') + '">' + childAvatarInner(c) + '</span>';
  }

  /* ---------------- daily tasks (每日任务) ---------------- */

  function dayKey(offset) {
    var d = new Date();
    if (offset) d.setDate(d.getDate() + offset);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') +
      '-' + String(d.getDate()).padStart(2, '0');
  }

  function defaultDailyTasks(childId) {
    // 德智体美劳，每个维度恰好一项；经验用于五维升级，星星用于兑换星币
    var base = [
      { domain: '德', title: '主动帮助家人', icon: '🤝', stars: 2, exp: 10, note: '主动问好，帮家里做一件小事' },
      { domain: '智', title: '阅读 20 分钟', icon: '📖', stars: 3, exp: 15, note: '安静读完一本喜欢的书' },
      { domain: '体', title: '户外运动 30 分钟', icon: '🏃', stars: 3, exp: 15, note: '跳绳、骑车、球类都可以' },
      { domain: '美', title: '画一幅画或唱首歌', icon: '🎨', stars: 2, exp: 10, note: '用画笔或歌声记录今天的心情' },
      { domain: '劳', title: '整理自己的书桌', icon: '🧹', stars: 2, exp: 10, note: '物归原位，桌面保持整洁' }
    ];
    return base.map(function (b, i) {
      return {
        id: 'd' + (i + 1) + '-' + childId, childId: childId, title: b.title,
        domain: b.domain, icon: b.icon, stars: b.stars, exp: b.exp, note: b.note,
        off: false, done: {}
      };
    });
  }

  // 首次进入时铺一点历史打卡记录，让进度与连续天数有内容可看
  function seedDailyTasks(childId) {
    var list = defaultDailyTasks(childId);
    list.forEach(function (t, idx) {
      for (var i = 1; i <= 3; i++) {
        t.done[dayKey(-i)] = Date.now() - i * 86400000;
      }
      if (idx < 2) t.done[dayKey(0)] = Date.now() - 3600000;
    });
    return list;
  }

  function domainTagHTML(key) {
    var d = DOMAINS.find(function (x) { return x.key === key; }) || DOMAINS[0];
    return '<span class="domain-tag domain-glyph" title="' + d.label + '" aria-label="' + d.label + '">' +
      domainImgHTML(d) + '</span>';
  }

  // 任务自带图标与维度图形重复时只留维度图形，避免一行出现两个相同表情
  function titleIconHTML(t) {
    var d = DOMAINS.find(function (x) { return x.key === t.domain; }) || DOMAINS[0];
    if (!t.icon || t.icon === d.icon) return '';
    return '<span class="tt-icon">' + t.icon + '</span>';
  }

  function dailyTasksOf(childId) {
    var list = state.dailyTasks || [];
    return childId ? list.filter(function (t) { return t.childId === childId; }) : list;
  }

  function dailyActiveOf(childId) {
    return dailyTasksOf(childId).filter(function (t) { return !t.off; });
  }

  function dailyDoneAt(t, key) {
    return !!(t.done && t.done[key]);
  }

  // v1.63.0：某一天「当时应有的每日任务」
  // 任务从它开始生效的那天算起（优先用 since，老数据回退到第一次打卡日期），
  // 这样后来新增的任务不会把过去已完成的日子回溯成「部分完成」，
  // 连续打卡天数与抽奖资格也就不再被新增任务清零。
  function dailyStartKey(t) {
    if (t.since) return t.since;
    var keys = Object.keys(t.done || {}).filter(function (k) { return t.done[k]; }).sort();
    return keys.length ? keys[0] : null;
  }

  function dailyTasksForDate(childId, key) {
    var list = dailyActiveOf(childId);
    if (key >= todayISO()) return list;
    return list.filter(function (t) {
      var from = dailyStartKey(t);
      return !!from && from <= key;
    });
  }

  function dailyPerfectOn(childId, key) {
    var list = dailyTasksForDate(childId, key);
    if (!list.length) return false;
    return list.every(function (t) { return dailyDoneAt(t, key); });
  }

  function dailyDayStats(childId, offset) {
    var key = dayKey(offset || 0);
    var list = dailyActiveOf(childId);
    var done = list.filter(function (t) { return dailyDoneAt(t, key); }).length;
    return {
      key: key, total: list.length, done: done,
      rate: list.length ? Math.round(done / list.length * 100) : 0
    };
  }

  // v1.65.0：打卡口径改为「当天完成 1 项或以上每日任务」，家长补签过的日子同样算打卡。
  // 不再要求当天所有任务全部完成，孩子做一件小事就能续上连续天数。
  function dailyCheckedOn(childId, key) {
    var mk = state.makeups && state.makeups[childId];
    if (mk && mk[key]) return true;
    return dailyActiveOf(childId).some(function (t) { return dailyDoneAt(t, key); });
  }

  function dailyStreak(childId) {
    var mk = state.makeups && state.makeups[childId];
    var hasMakeup = mk && Object.keys(mk).some(function (k) { return !!mk[k]; });
    if (!dailyActiveOf(childId).length && !hasMakeup) return 0;
    // v1.69.8：连续打卡 = 日历上「最近一段连续打卡」的长度。
    // 旧口径从今天严格回溯，只要昨天没打卡，就把前面连着的 7 天一起判成 0
    // （用户反馈：补签 1~7 号显示 0 天，补到 8 号又正常显示 8 天）。
    // v1.69.29：锚点窗口由 7 天放宽到 31 天。用户反馈「日历连续打卡了 6 天，
    // 右上角连续打卡仍是 0」——那段连续打卡结束于 8 天前，旧窗口 k<=7 找不到
    // 任何打卡日直接归零，与日历上的彩色格子矛盾。现在最多回看一个月，
    // 从最近一次打卡锚点往回数连续天数；超过一个月没有任何打卡才归零。
    var anchor = -1;
    for (var k = 0; k <= 31; k++) {
      if (dailyCheckedOn(childId, dayKey(-k))) { anchor = k; break; }
    }
    if (anchor < 0) return 0;
    var n = 0;
    for (var i = anchor; i < anchor + 400; i++) {
      if (dailyCheckedOn(childId, dayKey(-i))) n++; else break;
    }
    return n;
  }

  // 转轮次数：连续打卡每进入 7 天的倍数就 +1 次（7→1、14→2、21→3……），
  // 抽一次扣一次。次数与「已发放到第几个 7 天」都存进 state.spin，
  // 断签后只把里程碑回退，已经发到手的次数不会被收回。
  // v1.69.7：tickets 改为「派生值」= milestone - used，used 是单调递增的已用次数。
  //   原来直接存 tickets，多设备合并时按「取较大值」会把已经扣掉的 1 次
  //   从服务器旧快照里捡回来（用户反馈：转完显示 0 次，过一会儿又变回 1 次又能转）。
  //   现在合并只比 milestone 与 used 两个单调量，tickets 永远算得出来且不会回弹。
  function spinStoreOf(childId) {
    state.spin = (state.spin && typeof state.spin === 'object') ? state.spin : {};
    var st = state.spin[childId];
    if (!st || typeof st !== 'object') {
      var seed = Math.floor(dailyStreak(childId) / 7);
      st = { tickets: seed, milestone: seed, used: 0 };
      state.spin[childId] = st;
    }
    st.tickets = Math.max(0, Number(st.tickets) || 0);
    st.milestone = Math.max(0, Number(st.milestone) || 0);
    // 老存档没有 used：用 milestone - tickets 反推已消耗次数（幂等）
    if (st.used == null || !isFinite(Number(st.used))) {
      st.used = Math.max(0, st.milestone - st.tickets);
    }
    st.used = Math.max(0, Number(st.used) || 0);
    st.tickets = Math.max(0, st.milestone - st.used);
    return st;
  }

  // v1.65.0：一次性迁移。旧版本按「5 项全做完」发次、而且抽过几次会一直扣着，
  // 换成新口径后先按当前连续天数把该拿的次数补到位（只补不扣，重复执行也不会叠加）。
  function upgradeSpinLedger() {
    if (state.spinV === 2) return;
    state.spin = (state.spin && typeof state.spin === 'object') ? state.spin : {};
    (state.children || []).forEach(function (c) {
      var target = Math.floor(dailyStreak(c.id) / 7);
      var cur = state.spin[c.id] || {};
      var tickets = Math.max(0, Number(cur.tickets) || 0);
      var milestone = Math.max(0, Number(cur.milestone) || 0);
      var used = (cur.used == null) ? Math.max(0, milestone - tickets) : Math.max(0, Number(cur.used) || 0);
      state.spin[c.id] = {
        tickets: Math.max(0, Math.max(tickets, target) - used),
        milestone: Math.max(milestone, target), used: used
      };
    });
    state.spinV = 2;
  }

  function syncSpinTickets(childId) {
    var st = spinStoreOf(childId);
    var target = Math.floor(dailyStreak(childId) / 7);
    if (target > st.milestone) {
      st.milestone = target;
    } else if (target < st.milestone) {
      st.milestone = target;
    }
    st.tickets = Math.max(0, st.milestone - st.used);
    return st.tickets;
  }

  /* ---------------- 宝箱：连续打卡满 7 天获得 1 个 ---------------- */

  function chestPool() { return state.chestPool || defaultChestPool(); }

  function chestAvailable(childId) {
    return syncSpinTickets(childId);
  }

  // 距离下一个「7 天里程碑」还差几天（刚到 7 的倍数时给满 7）
  function chestNeedDays(childId) {
    var m = dailyStreak(childId) % 7;
    return m === 0 ? 7 : 7 - m;
  }

  function chestTiers() {
    return normalizeChestTiers(state && state.chestTiers);
  }

  // 先按概率抽档位，再在该档位区间内等概率取一个星币数（始终落在 1–100）
  // 盘面不再按档位分区，旋转角度只作动画效果，不对应任何档位
  function drawWheelStars() {
    var tiers = chestTiers();
    var r = Math.random() * 100, acc = 0, picked = tiers[tiers.length - 1];
    for (var i = 0; i < tiers.length; i++) {
      acc += tiers[i].probability;
      if (r < acc) { picked = tiers[i]; break; }
    }
    var stars = picked.min + Math.floor(Math.random() * (picked.max - picked.min + 1));
    return { stars: stars, tier: picked.key, angle: Math.random() * 360 };
  }

  function chestTier(key) {
    return chestTiers().find(function (t) { return t.key === key; }) || CHEST_TIERS[0];
  }

  function chestTierLegendHTML() {
    return '<div class="chest-tiers">' + chestTiers().map(function (t) {
      return '<div class="chest-tier ct-' + t.key + '">' +
        '<div class="ct-head"><span>' + t.icon + ' ' + t.label + '</span>' +
        '<small>' + t.probability + '%</small></div>' +
        '<div class="ct-range">' + t.min + '–' + t.max + ' ⭐</div></div>';
    }).join('') + '</div>';
  }

  // v1.69.20：星币转轮改为「游乐园场景背景板」。
  // 背景图里右侧自带一个大转轮，盘面单独抠成 assets/scene/chest-wheel-face.png
  // 作为可旋转层，中心金色圆钮 chest-wheel-hub.png 保持静止；外圈灯带与底座不转。
  // 仍保留 id="chestWheel" 与 data-act="draw-chest"，抽奖逻辑（次数校验 / 音效 /
  // 4.2s 旋转 / 结果弹窗）一行都不用改。
  function chestStageHTML(parentMode) {
    return '<div class="chest-stage-frame"><div class="chest-stage">' +
        '<div class="chest-stage-bg"></div>' +
        '<div class="cw-face" id="chestWheel" style="transform:rotate(' + (wheelRotation % 360) + 'deg)"></div>' +
        '<div class="cw-hub"></div>' +
        '<button type="button" class="cw-hot" data-act="draw-chest" ' +
          'aria-label="转动星币转轮" title="点击转轮中心的金色按钮开始抽奖"></button>' +
        '<div class="cw-hud">' + spinBadgeHTML() + chestGateHTML() +
          (parentMode ? '<button type="button" class="btn btn-ghost btn-sm cw-tier-btn" ' +
            'data-act="chest-tier-toggle">⚙ 档位设置</button>' : '') +
        '</div>' +
        (parentMode
          ? '<aside class="cw-tier-drawer' + (chestTiersOpen ? ' open' : '') + '" data-drawer="tiers">' +
              '<div class="cw-tier-head"><h3>🏆 档位设置</h3>' +
              '<button type="button" class="cw-tier-close" data-act="chest-tier-toggle" aria-label="收起">×</button></div>' +
              '<div class="cw-tier-body">' + tierSettingsHTML(true) +
              '<button class="btn btn-ghost btn-sm tier-reset" data-act="reset-chest-tiers">恢复默认 6:3:1</button></div>' +
            '</aside>'
          : '') +
      '</div></div>';
  }

  // v1.65.0：转轮次数 = 连续打卡每满 7 天 +1 次，转一次扣一次。
  // 状态条在家长端 / 孩子端转轮下方常驻显示。
  function chestGateHTML() {
    var c = activeChild();
    var avail = chestAvailable(c.id);
    var streak = dailyStreak(c.id);
    var need = chestNeedDays(c.id);
    if (avail > 0) {
      return '<div class="chest-gate ok"><span class="cg-ico">🎟️</span>' +
        '<div class="cg-text"><b>可转 ' + avail + ' 次</b>' +
        '<span>连续打卡 ' + streak + ' 天 · 每满 7 天 +1 次，转一次扣 1 次</span></div></div>';
    }
    // 已经有 7 天以上的记录：说明是这次机会已经用掉了
    var usedUp = streak >= 7 || spinStoreOf(c.id).milestone > 0;
    return '<div class="chest-gate lock"><span class="cg-ico">🔥</span>' +
      '<div class="cg-text"><b>' + (usedUp ? '次数已用完 · 再连续 ' + need + ' 天 +1 次' : '还需连续打卡 ' + need + ' 天') + '</b>' +
      '<span>' + (usedUp
        ? '连续打卡 ' + streak + ' 天 · 每满 7 天解锁 1 次'
        : '当前连续 ' + streak + ' 天 · 当天完成任意 1 项每日任务（或补签）就算打卡') + '</span></div></div>';
  }

  // 转轮左上角的剩余次数角标
  function spinBadgeHTML() {
    var n = chestAvailable(activeChild().id);
    return '<div class="spin-badge' + (n > 0 ? '' : ' empty') + '">' +
      '<span class="sb-ico">🎟️</span>剩余 <b>' + n + '</b> 次</div>';
  }

  // 档位设置：家长可改概率，孩子端只读；改动后其余两档按比例自动平衡到 100%
  function tierSettingsHTML(editable) {
    return '<div class="tier-settings">' + chestTiers().map(function (t) {
      return '<div class="tier-setting ts-' + t.key + '">' +
        '<div class="ts-top"><span class="ts-name">' + t.icon + ' ' + t.label + '</span>' +
          '<span class="ts-range">' + t.min + '–' + t.max + ' 星币</span></div>' +
        '<div class="ts-prob"><span class="ts-label">中奖概率</span>' +
          (editable
            ? '<input type="number" min="0" max="100" step="1" value="' + t.probability +
              '" data-tier-prob="' + t.key + '" aria-label="' + t.label + '中奖概率">'
            : '<b>' + t.probability + '%</b>') +
          (editable ? '<span class="ts-unit">%</span>' : '') +
        '</div>' +
        '<div class="ts-track"><i style="width:' + t.probability + '%"></i></div>' +
      '</div>';
    }).join('') + '</div>';
  }

  /* ---------------- 每日任务审核 ---------------- */

  function dailyReviewsOf(childId) {
    return (state.dailyReviews || []).filter(function (r) { return !childId || r.childId === childId; });
  }

  // 当天该任务是否还有待审核 / 被驳回的提交
  function dailyReviewFor(taskId, date, status) {
    var list = (state.dailyReviews || []).filter(function (r) {
      return r.taskId === taskId && r.date === date && r.status === status;
    });
    return list.length ? list[list.length - 1] : null;
  }

  function dailyReviewNote(taskId, date) {
    var rejected = dailyReviewFor(taskId, date, 'rejected');
    var pending = dailyReviewFor(taskId, date, 'pending');
    return { note: rejected ? rejected.note : '', hasPending: !!pending, rejected: !!rejected };
  }

  function weekdayName(offset) {
    var names = ['日', '一', '二', '三', '四', '五', '六'];
    var d = new Date();
    d.setDate(d.getDate() + (offset || 0));
    return '周' + names[d.getDay()];
  }

  function todayText() {
    var d = new Date();
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 · ' + weekdayName(0);
  }

  function dailyItemHTML(t) {
    var key = dayKey();
    var done = dailyDoneAt(t, key);
    var rs = dailyReviewNote(t.id, key);
    var pending = rs.hasPending;
    var cls = done ? ' done' : (pending ? ' pending' : (rs.rejected ? ' redo' : ''));
    var reward = done ? '已通过 ✓' : (pending ? '待审核 · 点撤回' : (rs.rejected ? '需重做 · 重新打卡' : '打卡 +' + t.stars));
    return '<button class="daily-item' + cls + '" data-act="toggle-daily" data-id="' + t.id + '">' +
      '<span class="daily-check">' + (done ? '✓' : (pending ? '⏳' : '')) + '</span>' +
      (function(){ var d = DOMAINS.find(function(x){return x.key === (t.domain || '德');}) || DOMAINS[0];
        return (!t.icon || t.icon === d.icon) ? '' : '<span class="daily-ico">' + t.icon + '</span>';
      })() +
      '<span class="daily-main"><b>' + domainTagHTML(t.domain || '德') + esc(t.title) + '</b>' +
      '<small>星币 +' + t.stars + ' · 经验 +' + (Number(t.exp) || Number(t.stars) || 0) + ' · ' +
        esc(t.note || '每天坚持一点点') + '</small>' +
      (rs.rejected && rs.note ? '<small class="daily-redo-note">家长留言：' + esc(rs.note) + '</small>' : '') +
      '</span>' +
      '<span class="daily-reward">' + reward + '</span>' +
      '</button>';
  }

  function dailyWeekHTML(childId) {
    var list = dailyActiveOf(childId);
    var cells = [];
    for (var i = 6; i >= 0; i--) {
      var key = dayKey(-i);
      var done = list.filter(function (t) { return dailyDoneAt(t, key); }).length;
      var cls = !list.length ? '' : (done >= list.length ? ' full' : (done ? ' part' : ''));
      cells.push('<div class="day-cell' + cls + '">' +
        '<span class="day-name">' + (i === 0 ? '今天' : weekdayName(-i)) + '</span>' +
        '<span class="day-circle">' + (list.length ? done : '—') + '</span></div>');
    }
    return '<div class="day-strip">' + cells.join('') + '</div>';
  }

  // v1.46.0：任务清单只保留左右两栏——左「每日任务打卡」/ 右「特殊任务打卡」
  // 特殊任务是一次性任务，审核通过即消失，所以这里过滤掉 done
  function childDailyHTML() {
    var child = activeChild();
    var daily = dailyActiveOf(child.id);
    var special = state.tasks.filter(function (t) {
      return t.childId === child.id && t.status !== 'done';
    });
    var stats = dailyDayStats(child.id, 0);
    var left = '<section class="panel task-list-col daily-list-col">' +
      '<div class="panel-head"><h2>📅 每日任务打卡</h2>' +
        '<span class="pill">' + stats.done + ' / ' + stats.total + ' 项</span></div>' +
      (daily.length
        ? '<div class="daily-list">' + daily.map(dailyItemHTML).join('') + '</div>'
        : '<div class="empty-state">暂无每日任务</div>') +
      '</section>';
    // v1.69.9（仅电脑网页版孩子端）：特殊任务卡片改用与每日任务一致的横条款式
    // （左侧圆圈 + 图标 + 标题/说明 + 右侧按钮），不再用旧的竖版 task-card。
    // 平板 / APK 档位保持原款式。
    var specialBody = special.length
      ? (isPureDesktop()
          ? '<div class="daily-list special-daily-list">' + special.map(specialItemHTML).join('') + '</div>'
          : '<div class="task-grid daily-special-grid">' + special.map(taskCard).join('') + '</div>')
      : '<div class="empty-state">暂无特殊任务</div>';
    var right = '<section class="panel task-list-col special-list-col">' +
      '<div class="panel-head"><h2>⭐ 特殊任务打卡</h2>' +
        '<span class="pill">共 ' + special.length + ' 项</span></div>' +
      specialBody +
      '</section>';
    return '<div class="task-list-columns">' + left + right + '</div>';
  }

  // v1.46.0：我的设置四项统计 = 星币 / 转轮剩余次数 / 美好回忆 / 待核销兑奖券
  function childMeHTML() {
    // v1.69.10（仅电脑网页版孩子端）：与家长端共用「外观设置 / 局域网同步与更新」两栏版式
    // v1.69.29：平板 / APK 孩子端也要求左右布局，统一走同一份两栏设置页；
    // 手机端仍用 me-card + me-panel 的上下堆叠版式（窄屏放不下两列）。
    if (isPureDesktop() || isTabletLike()) return settingsGridHTML(true);
    var child = activeChild();
    var chestLeft = chestAvailable(child.id);
    var memoryCount = visibleMemories().filter(hasPhotoOf).length;
    return '<section class="me-card">' +
        '<div class="me-avatar">' + childAvatarInner(child) + '</div>' +
        '<div class="me-info"><h2>' + esc(child.name) + '</h2>' +
        '<div class="me-stats">' +
          '<span>⭐ ' + child.stars + ' 颗星币</span>' +
          '<span>🎡 星币转轮剩余 ' + chestLeft + ' 次</span>' +
          '<span>🎞️ 美好回忆 ' + memoryCount + ' 次</span>' +
          '<span>🎫 待核销兑奖券 ' + pendingVoucherCount(child.id) + ' 张</span>' +
        '</div></div>' +
      '</section>' +
      // v1.69.14：主题色选择模块删除（与侧边栏主题色切换重叠）；
      // 家长模式切换删除（与侧边栏「切换家长端」重叠）；
      // 连接状态改由 deviceSettingsHTML() 在「子端」模式下显示。
      '<section class="panel me-panel"><div class="panel-head"><h2><i class="snd-ico">🔊</i> 声音</h2>' +
        '<div class="head-btn-row">' + soundToggleHTML(true) + bgmToggleHTML(true) + '</div></div>' +
        soundPickerHTML() + '</section>' +
      '<section class="panel me-panel"><div class="panel-head"><h2>同步与版本</h2></div>' +
        deviceSettingsHTML() +
        '<div class="setting-row"><span>当前版本</span><span>v' + APP_VERSION + '</span></div>' +
        '<div class="setting-row"><span>检查更新</span><button class="btn btn-ghost btn-sm" data-act="check-update">立即检查</button></div>' +
        // v1.69.14：删掉「数据刷新 / 从服务器重新同步」按钮，改为同一 WiFi 自动同步。
        '<div class="setting-row"><span>数据同步</span><span class="pill"><span class="dot"></span>同一 WiFi 自动同步数据</span></div>' +
      '</section>';
  }

  /* ---------------- v1.69.12：相册卡片缩略图（HTML 瘦身 + 老 WebView 能显示） ----------------
     原图 base64 可达 2.5MB。以前整段塞进卡片 <img src>，带来两个真机问题：
       ① 整页 innerHTML 2.84MB，每次 render 都全量重建，平板老 WebView 明显迟钝；
       ② 超长 data URL 在学习机 WebView 里加载不出来，卡片只剩空白/加号，
          但详情弹窗能看到照片 —— 就是用户说的「外部显示为空，点击进去有照片」。
     现在卡片一律用 360px 运行时缩略图：不写进存档、不参与同步合并，按
     id + 长度 + at 缓存；详情弹窗与 PDF 导出仍用原图，画质一点不降。 */
  /* ---------------- v1.69.34：照片原图外置仓库 ----------------
     老方案把 2.5MB 的 data URL 直接塞进 state.memories[].photo，state.json 与
     localStorage 双双逼近 5MB：再传一张照片，persist() 第一行 localStorage.setItem
     就抛 QuotaExceededError，后面的 render()/POST 全被中断 —— 表现为「切换孩子
     相册不重绘、三个账号都看到刚上传那张照片」「刷新后照片不见」。服务端 5MB
     上限同理。现在 state 里只留 m.hasPhoto + m.thumb(约 12KB)，原图放 IndexedDB
     与 /api/photo 单文件，详情弹窗 / PDF 导出时按需读取。 */
  var PHOTO_MEM = {}, PHOTO_DB = null, PHOTO_DB_OPEN = false;
  /* 回忆 id 可能是「m-xxx-学前-1」这类含中文的示例 id，不能用纯 ASCII 白名单；
     只禁止路径穿越与文件名非法字符即可，三端（JS / Node / Java）规则一致。 */
  function photoIdOK(id) {
    var s = String(id || '');
    return s.length > 0 && s.length <= 120 && s.indexOf('..') < 0 &&
      !/[\/\\:*?"<>|]/.test(s);
  }
  function photoDB(cb) {
    if (PHOTO_DB_OPEN) { cb(PHOTO_DB); return; }
    PHOTO_DB_OPEN = true;
    try {
      var req = indexedDB.open('happy-childhood-photo', 1);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos');
      };
      req.onsuccess = function () { PHOTO_DB = req.result; cb(PHOTO_DB); };
      req.onerror = function () { cb(null); };
      req.onblocked = function () { cb(null); };
    } catch (e) { cb(null); }
  }
  function photoLocalPut(id, dataUrl) {
    photoDB(function (db) {
      if (!db) return;
      try { db.transaction('photos', 'readwrite').objectStore('photos').put(dataUrl, id); }
      catch (e) { /* 内存与服务端仍可用 */ }
    });
  }
  function photoLocalGet(id, cb) {
    photoDB(function (db) {
      if (!db) return cb(null);
      try {
        var req = db.transaction('photos', 'readonly').objectStore('photos').get(id);
        req.onsuccess = function () { cb(req.result || null); };
        req.onerror = function () { cb(null); };
      } catch (e) { cb(null); }
    });
  }
  function photoRemoteGet(id, cb) {
    if (!HAS_API) return cb(null);
    fetch('/api/photo?id=' + encodeURIComponent(id), { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.text() : null; })
      .then(function (t) {
        var ok = !!(t && t.indexOf('data:image') === 0);
        if (ok) PHOTO_MEM[id] = t;
        cb(ok ? t : null);
      })
      .catch(function () { cb(null); });
  }
  function putPhoto(id, dataUrl) {
    if (!photoIdOK(id) || !dataUrl || dataUrl.indexOf('data:image') !== 0) return;
    PHOTO_MEM[id] = dataUrl;
    photoLocalPut(id, dataUrl);
    if (HAS_API) {
      fetch('/api/photo?id=' + encodeURIComponent(id), {
        method: 'POST', headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: dataUrl
      }).catch(function () { /* 本机 IDB 已存，不阻断显示 */ });
    }
  }
  function getPhoto(id, cb) {
    if (!photoIdOK(id)) return cb(null);
    if (PHOTO_MEM[id]) { cb(PHOTO_MEM[id]); return; }
    photoLocalGet(id, function (local) {
      if (local) { PHOTO_MEM[id] = local; cb(local); return; }
      photoRemoteGet(id, cb);
    });
  }
  function dropPhoto(id) {
    if (!photoIdOK(id)) return;
    delete PHOTO_MEM[id];
    photoDB(function (db) {
      if (!db) return;
      try { db.transaction('photos', 'readwrite').objectStore('photos').delete(id); } catch (e) {}
    });
    if (HAS_API) fetch('/api/photo?id=' + encodeURIComponent(id), { method: 'DELETE' }).catch(function () {});
  }
  function hasPhotoOf(m) { return !!(m && (m.hasPhoto || m.thumb || m.photo)); }

  var THUMB_RUNTIME = {}, THUMB_PENDING = {}, THUMB_MAX = 360, THUMB_DIRECT = 40000;
  function thumbKey(m) {
    return m.id + '|' + (m.at || m._u || 0);
  }
  function makeThumb(photo, cb) {
    var img = new Image();
    img.onload = function () {
      try {
        var r = Math.min(1, THUMB_MAX / Math.max(img.width, img.height));
        var c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * r));
        c.height = Math.max(1, Math.round(img.height * r));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        cb(c.toDataURL('image/jpeg', 0.8));
      } catch (e) { cb(null); }
    };
    img.onerror = function () { cb(null); };
    img.src = photo;
  }
  /* v1.69.29：缩略图改为「上传时生成一次并写进 state（m.thumb）」。
     之前只放内存缓存、每次靠运行时把 2.5MB 原图喂给 Image 再 canvas 缩，
     希沃老 WebView 加载不了超长 data URL → 平板端卡片全剩加号，但详情弹窗
     （直接嵌原图）能看，正是用户反馈的「上传了不显示 / 点击查看又有」。
     m.thumb 只有 8~18KB，随 state 一起同步，平板拿到的就是可直接显示的小图。 */
  /* v1.69.34：render 之后回填缩略图。原图已外置，缺 thumb 时按 id 从照片仓库
     取回并生成一次，写回 m.thumb 同步到所有设备；不重新 render 整页。 */
  function applyMemoryThumbs() {
    var imgs = document.querySelectorAll('.memory-inner img[data-mem-thumb]');
    for (var i = 0; i < imgs.length; i++) {
      var el = imgs[i];
      var mid = el.getAttribute('data-mem-thumb');
      var m = (state.memories || []).filter(function (x) { return x.id === mid; })[0];
      if (!m || !hasPhotoOf(m)) continue;
      var k = thumbKey(m);
      if (m.thumb) { if (el.getAttribute('src') !== m.thumb) el.src = m.thumb; continue; }
      if (THUMB_RUNTIME[k]) { if (el.getAttribute('src') !== THUMB_RUNTIME[k]) el.src = THUMB_RUNTIME[k]; continue; }
      if (THUMB_PENDING[k]) continue;
      THUMB_PENDING[k] = 1;
      (function (mm, kk, node) {
        getPhoto(mm.id, function (photo) {
          delete THUMB_PENDING[kk];
          if (!photo) return;          // 原图暂不可用：保留占位，下次 render 再试
          makeThumb(photo, function (t) {
            var src = t || photo;
            if (t) {
              THUMB_RUNTIME[kk] = t;
              mm.thumb = t;             // 补齐一次，之后随 state 同步到所有设备
              try { persistSilent(); } catch (e) { /* 不影响本次显示 */ }
            }
            var cur = document.querySelector('.memory-inner img[data-mem-thumb="' + mm.id + '"]');
            if (cur) cur.src = src;
            else if (node) node.src = src;
          });
        });
      })(m, k, el);
    }
  }

  /* v1.77.0：两端（家长端 / 孩子端）全部取消「拖拽调整照片位置」，统一按平板端做法
     由记忆点日期自动排序（早 → 晚）。卡片不再出拖拽手柄，拖拽手势留给上下滚动。 */
  function memoryCardHTML(m) {
    return '<div class="memory-card" data-act="open-memory" data-id="' + m.id + '" data-grade="' +
      esc(m.grade || '') + '" tabindex="0" ' +
      'title="点击查看或上传照片">' +
      '<button type="button" class="mem-del" data-act="ask-delete-memory" data-id="' + m.id +
        '" title="删除这个记忆点" aria-label="删除 ' + esc(m.title) + '">✕</button>' +
      '<div class="memory-frame"><div class="memory-inner">' +
      /* v1.69.34：卡片永远只吃 12KB 的 thumb，原图不进 innerHTML。
         少数「刚同步到 hasPhoto 但 thumb 还没生成」的条目用 1x1 透明占位，
         由 applyMemoryThumbs 异步补齐，绝不会出现破图或空白加号。 */
      (hasPhotoOf(m)
        ? '<img data-mem-thumb="' + esc(m.id) + '"' +
          ' src="' + esc(m.thumb || 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7') + '"' +
          ' alt="' + esc(m.title) + '" draggable="false" loading="lazy" decoding="async" />'
        : '<div class="memory-plus">＋</div>') +
      '</div></div>' +
      '<div class="memory-label"><span class="memory-name">' + m.icon + ' ' + esc(m.title) + '</span>' +
      '<small>' + esc(m.note || '') + '</small>' +
      (m.date ? '<span class="memory-date">📅 ' + formatDateCN(m.date) + '</span>' : '') +
      '</div></div>';
  }

  /* ---------------- v1.69.12：美好回忆按孩子独立 ----------------
     以前 state.memories 没有 childId，是全家共用的一池子数据，切换孩子后
     看到的还是同一批照片。现在每条回忆都有归属：老存档由 normalizeState
     一次性归到第一个孩子（一张照片都不丢），此后新增记忆点 / 上传照片都记
     当前孩子；详情弹窗里还能用「属于孩子」随时改归属。 */
  function firstChildId() { return ((state.children || [])[0] || {}).id || ''; }
  function memoryOwnerId() { return state.activeChildId || firstChildId(); }
  function ownerNameOf(cid) {
    var c = (state.children || []).filter(function (x) { return x.id === cid; })[0];
    return c ? c.name : '孩子';
  }
  function visibleMemories() {
    var cid = memoryOwnerId(), first = firstChildId();
    return (state.memories || []).filter(function (m) {
      if (!m) return false;
      var owner = m.childId || first;   // 尚未迁移的老数据算第一个孩子的
      return owner === cid;
    });
  }

  function memStageNow() {
    var list = visibleMemories();
    if (memStage && GRADES.indexOf(memStage) >= 0) return memStage;
    for (var i = 0; i < GRADES.length; i++) {
      var g = GRADES[i];
      if (list.some(function (m) { return m.grade === g; })) { memStage = g; return memStage; }
    }
    memStage = GRADES[0];
    return memStage;
  }

  // v1.56.0：allStages = true 时把四个成长阶段一次排完，上下滚动就能看完；
  // 阶段标签退化成「跳到该阶段」的快捷锚点，不再切页。
  function memoriesHTML(allStages) {
    var list = visibleMemories();
    var stage = memStageNow();
    var ownerName = ownerNameOf(memoryOwnerId());

    /* v1.85.0：导出相册按钮移到「学前」左侧（阶段栏最前），并去掉学前/幼儿园/小学
       三个标签各自的图标（st-icon）；导出按钮本身也不再带 📤 图标、去掉「（PDF）」字样。 */
    var exportBtn = '<button type="button" class="stage-tab stage-export' +
      '" data-act="export-album" data-grade="' + esc(stage) + '" title="导出当前阶段的相册">' +
      '<span class="st-name">导出相册</span></button>';
    var tabs = '<div class="stage-tabs">' + exportBtn + GRADES.map(function (g) {
      var items = list.filter(function (m) { return m.grade === g; });
      return '<button type="button" class="stage-tab' + (g === stage ? ' active' : '') +
        '" data-act="mem-stage" data-grade="' + g + '" title="跳到「' + g + '」阶段">' +
        '<span class="st-name">' + g + '</span>' +
        '<b class="st-count' + (items.length ? '' : ' zero') + '">' + items.length + '</b></button>';
    }).join('') + '</div>';

    // v1.44.0：阶段标签移到标题同一行、靠右上方；按钮与标签同排
    var head = '<div class="memory-head"><h2 class="mem-title">🎞️ 美好回忆</h2>' +
      '<span class="mem-owner" title="当前查看的是这个孩子的专属相册">👶 ' + esc(ownerName) + ' 的专属相册</span>' +
      '<div class="memory-head-right">' + tabs +
      '<button class="btn btn-ghost btn-sm" data-act="add-memory-modal">＋ 添加记忆点</button></div></div>';

  // v1.69.4：平板端按「记忆点时间」由早到晚自动排序，不再允许手动拖拽。
  // 只排渲染用的副本，绝不改 state.memories 的数组顺序，因此不影响同步合并，
  // 也不改变电脑端（电脑端保留拖拽排序）。无日期的排最后，同级按创建时间稳定排序。
  function sortMemoriesByDate(items) {
    return items.slice().sort(function (x, y) {
      var dx = String((x && x.date) || ''), dy = String((y && y.date) || '');
      if (dx === dy) return (Number(x && x.at) || 0) - (Number(y && y.at) || 0);
      if (!dx) return 1;
      if (!dy) return -1;
      return dx < dy ? -1 : 1;
    });
  }

  function blockOf(g) {
    // v1.77.0：家长端 / 孩子端（电脑、平板、APK）全部取消手动拖拽排序，一律按记忆点日期自动排序。
    var items = sortMemoriesByDate(list.filter(function (m) { return m.grade === g; }));
      // v1.86.0：阶段标题（「学前 / 幼儿园 / 小学」）整行去掉，阶段切换/计数完全由顶部阶段栏承担
      return '<section class="grade-block" data-grade="' + g + '">' +
        (items.length
          ? '<div class="memory-grid">' + items.map(memoryCardHTML).join('') + '</div>'
          : '<div class="empty-state">这个阶段还没有记忆点</div>') +
        '</section>';
    }

    if (allStages) {
      var blocks = GRADES.map(blockOf).join('');
      return head + '<div class="grade-list all-stages">' + blocks + '</div>';
    }
    return head + '<div class="grade-list">' + blockOf(stage) + '</div>';
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  /* ---------------- 相册导出：A4 横版 PDF，每页 6 张，照片按原始像素嵌入 ---------------- */

  var ALBUM_PX_W = 3508, ALBUM_PX_H = 2480;       // A4 横版 300dpi 版面像素（297×210mm）
  var ALBUM_PT_W = 841.89, ALBUM_PT_H = 595.28;   // 标准 A4 横版版面尺寸（PDF 点）
  var ALBUM_PER_PAGE = 6;                          // 每页 6 张（3 列 × 2 行铺满整页）

  function loadPhoto(src) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('照片读取失败')); };
      img.src = src;
    });
  }

  function bytesFromLatin1(str) {
    var out = new Uint8Array(str.length);
    for (var i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
    return out;
  }

  function bytesFromBase64(b64) {
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  // v1.69.3：PDF 交给原生层写盘时用，分块避免大图把调用栈撑爆
  function bytesToBase64(u8) {
    var CH = 0x8000, parts = [];
    for (var i = 0; i < u8.length; i += CH) {
      parts.push(String.fromCharCode.apply(null, u8.subarray(i, i + CH)));
    }
    return btoa(parts.join(''));
  }

  // 文字按宽度截断（canvas 没有 ellipsis，自己量）
  function fitText(ctx, text, maxW) {
    if (ctx.measureText(text).width <= maxW) return text;
    var t = String(text);
    while (t.length > 1 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
    return t + '…';
  }

  /* v1.77.0：相册 PDF 改用用户指定的新相框（assets/album/album-frame-v177.jpg，1741×1161，
     已裁掉四周白边与 AI 生成水印）。相框整幅铺满 A4 横版页面宽度、上下居中；
     框内排 3 列 × 2 行共 6 个照片槽（每页 6 张）；照片下方文字直接写在相框底色上，不再加任何底色蒙版；
     不再绘制 logo、相册标题、学段缎带与主题色内底。照片仍按原始像素嵌入 PDF（背景页图留白、原图叠加）。 */
  var ALBUM_FRAME_W = 1741, ALBUM_FRAME_H = 1161;
  var ALBUM_S = ALBUM_PX_W / ALBUM_FRAME_W;                 // 相框 → 页面像素统一缩放比（≈2.015）
  var ALBUM_Y0 = (ALBUM_PX_H - ALBUM_FRAME_H * ALBUM_S) / 2; // 相框在页面里的上边距（上下居中）
  var ALBUM_FDRAW_H = ALBUM_FRAME_H * ALBUM_S;
  /* v1.85.0：六个照片槽重排——照片尽可能大且完整落在金框内，槽位边界避开
     左上铅笔 / 顶部彩虹 / 右上树叶 / 左下树叶 / 右下纸飞机；文字区压到 46px，
     只放「记忆点图标 + 名称」居中一行（去掉时间与一句话说明），并绘制在照片之上。 */
  var ALBUM_SLOT_X = [205, 655, 1105], ALBUM_SLOT_W = 430;
  var ALBUM_SLOT_Y = [205, 605], ALBUM_SLOT_H = [390, 390];
  var ALBUM_TEXT_H = 46;                                     // 每个槽底部留给「图标+名称」的高度
  function albumX(v) { return v * ALBUM_S; }
  function albumY(v) { return ALBUM_Y0 + v * ALBUM_S; }
  function renderAlbumPage(items, imgs, grade, pageNo, pageTotal, withPhotos, totalPhotos, logoImg, childName, frameImg) {
    var th = THEMES[activeTheme()] || THEMES.blue;
    var ink = th.ink || '#08294f', inkSoft = th.inkSoft || ink;
    var FONT = 'KNMaiyuan, "Microsoft YaHei", sans-serif';

    /* ① 背景页：相框整幅铺满（金框 + 绿叶 + 彩虹 + 铅笔 + 纸飞机等装饰全在这一层）。
       这一层在 PDF 里位于最底，原图照片叠在它上面。 */
    var canvas = document.createElement('canvas');
    canvas.width = ALBUM_PX_W; canvas.height = ALBUM_PX_H;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, ALBUM_PX_W, ALBUM_PX_H);
    if (frameImg && frameImg.width) {
      ctx.drawImage(frameImg, 0, ALBUM_Y0, ALBUM_PX_W, ALBUM_FDRAW_H);
    } else {
      ctx.fillStyle = '#f3dcc0';
      roundRectPath(ctx, 40, ALBUM_Y0 + 30, ALBUM_PX_W - 80, ALBUM_FDRAW_H - 60, 70); ctx.fill();
      for (var q = 0; q < 2; q++) for (var p = 0; p < 3; p++) {
        ctx.fillStyle = '#eaf5ef';
        roundRectPath(ctx, albumX(ALBUM_SLOT_X[p]), albumY(ALBUM_SLOT_Y[q]),
          albumX(ALBUM_SLOT_W), ALBUM_SLOT_H[q] * ALBUM_S, 26); ctx.fill();
      }
    }

    /* ② 顶层不透明装饰层：相框 + 文字。
       v1.88.0：不再用「清空照片槽 + /SMask 透明层」——大量 PDF 阅读器（含
       桌面 Chrome PDFium、平板 WPS）对 3508×2480 的 SMask 处理不一致，
       已实测出现整块黑矩形盖住照片。改为把这一层保持全不透明，由 PDF 的
       偶奇裁剪路径 W* n 把 6 个照片槽挖掉，照片仍以原始 JPEG 字节单独嵌入：
       既保证「装饰在照片上一层、文字最上层」，又不需要任何透明通道。 */
    var overlay = document.createElement('canvas');
    overlay.width = ALBUM_PX_W; overlay.height = ALBUM_PX_H;
    var octx = overlay.getContext('2d');
    octx.fillStyle = '#ffffff';
    octx.fillRect(0, 0, ALBUM_PX_W, ALBUM_PX_H);
    if (frameImg && frameImg.width) {
      octx.drawImage(frameImg, 0, ALBUM_Y0, ALBUM_PX_W, ALBUM_FDRAW_H);
    }
    var photos = [];
    var clip = [];
    var textItems = [];
    for (var i = 0; i < ALBUM_PER_PAGE; i++) {
      var m = items[i], img = imgs[i];
      var col = i % 3, row = Math.floor(i / 3);
      var sx = ALBUM_SLOT_X[col], sy = ALBUM_SLOT_Y[row];
      var slotH = ALBUM_SLOT_H[row];
      var px = albumX(sx), py = albumY(sy), pw = albumX(ALBUM_SLOT_W);
      var ph = (slotH - ALBUM_TEXT_H) * ALBUM_S;             // 照片区高度（槽高减去底部文字区）
      var tx = px, ty = py + ph, tw = pw, tH = ALBUM_TEXT_H * ALBUM_S;
      // 照片槽留给 PDF 裁剪路径「挖洞」：装饰保护片只保留槽位之外的铅笔/绿叶/彩虹/纸飞机
      if (!m) continue;
      if (img && img.width && img.height) {
        clip.push({ x: px, y: py, w: pw, h: ph });
        /* 照片区：原图等比放入（完整不裁切），由 PDF 层以原始像素叠加，保证画质不压缩 */
        var rr = Math.min(pw / img.width, ph / img.height);
        var w = img.width * rr, h = img.height * rr;
        var dx = px + (pw - w) / 2, dy = py + (ph - h) / 2;
        photos.push({ img: img, x: dx, y: dy, w: w, h: h });
        if (withPhotos) {
          ctx.save();
          roundRectPath(ctx, dx, dy, w, h, 30); ctx.clip();
          ctx.drawImage(img, dx, dy, w, h);
          ctx.restore();
        }
      }
      /* v1.85.0：文字只留「记忆点图标 + 名称」，居中一行；去掉时间与一句话说明。
         在导出路径里文字画到顶层 overlay（PDF 里最后叠），确保百分百最上层。 */
      textItems.push({ x: tx, y: ty, w: tw, h: tH, label: fitText(ctx, (m.icon || '') + ' ' + m.title, tw - 24) });
      drawAlbumLabel(ctx, tx, ty, tw, tH, (m.icon || '') + ' ' + m.title, ink, FONT);
    }
    // 顶层 overlay 上画文字（居中、白色光晕保证压在叶子上也清晰）
    textItems.forEach(function (t) { drawAlbumLabel(octx, t.x, t.y, t.w, t.h, t.label, ink, FONT); });

    return { canvas: canvas, overlay: overlay, photos: photos, clip: clip };
  }

  // v1.85.0：相册文字——仅「图标 + 名称」，水平居中于照片下方，居中偏上对齐
  function drawAlbumLabel(ctx, tx, ty, tw, tH, label, ink, FONT) {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(255, 255, 255, .95)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    ctx.fillStyle = ink;
    ctx.font = 'bold 44px ' + FONT;
    ctx.fillText(fitText(ctx, label, tw - 24), tx + tw / 2, ty + tH / 2);
    ctx.restore();
  }

  // 照片直接取原始 JPEG 字节；非 JPEG（如 PNG）按原尺寸转一次 JPEG
  function photoJPEG(img) {
    var src = img.src || '';
    var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
    if (/^data:image\/jpe?g/i.test(src)) {
      return { bytes: bytesFromBase64(src.slice(src.indexOf(',') + 1)), w: w, h: h };
    }
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    var cx = c.getContext('2d');
    cx.fillStyle = '#ffffff';
    cx.fillRect(0, 0, w, h);
    cx.drawImage(img, 0, 0);
    var d = c.toDataURL('image/jpeg', 1.0);
    return { bytes: bytesFromBase64(d.slice(d.indexOf(',') + 1)), w: w, h: h };
  }

  /* v1.88.0：装饰层不再拆 RGB + Alpha(SMask)，直接整张不透明 JPEG。
     旧的 /SMask 灰度图实际是 3 分量 JPEG 却声明 DeviceGray，且 3508×2480 的
     软掩码在多个 PDF 阅读器上被整块画成黑色，直接导致「导出后照片显示不出来」。
     透明度改由 PDF 内容流的偶奇裁剪路径（W* n）实现。 */
  function canvasToPDFImage(canvas) {
    var url = canvas.toDataURL('image/jpeg', 1.0);
    return { bytes: bytesFromBase64(url.slice(url.indexOf(',') + 1)), w: canvas.width, h: canvas.height };
  }

  // 手写一个最小 PDF：背景页图 + 原图照片 + 透明装饰/文字层，不依赖任何外部库
  function buildAlbumPDF(pages) {
    var chunks = [], total = 0;
    function push(bytes) { chunks.push(bytes); total += bytes.length; }
    function put(str) { push(bytesFromLatin1(str)); }

    var offsets = {}, next = 3, plan = [];
    pages.forEach(function (pg) {
      // v1.88.0：每页 4 个固定对象（页 / 内容流 / 背景 / 顶层装饰），照片各占一个对象
      var entry = { page: next++, content: next++, bg: next++, overlay: next++, photoIds: [] };
      pg.photos.forEach(function () { entry.photoIds.push(next++); });
      plan.push(entry);
    });
    var size = next;

    put('%PDF-1.4\n');
    push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

    function objBegin(n) { offsets[n] = total; put(n + ' 0 obj\n'); }
    function objEnd() { put('endobj\n'); }
    function writeImage(n, img) {
      objBegin(n);
      put('<< /Type /XObject /Subtype /Image /Width ' + img.w + ' /Height ' + img.h +
        ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode' +
        ' /Length ' + img.bytes.length + ' >>\nstream\n');
      push(img.bytes);
      put('\nendstream\n');
      objEnd();
    }

    objBegin(1); put('<< /Type /Catalog /Pages 2 0 R >>\n'); objEnd();
    objBegin(2);
    put('<< /Type /Pages /Count ' + pages.length + ' /Kids [' +
      plan.map(function (p) { return p.page + ' 0 R'; }).join(' ') + '] >>\n');
    objEnd();

    var s = ALBUM_PT_W / ALBUM_PX_W;
    pages.forEach(function (pg, i) {
      var p = plan[i];
      var xobj = '/Bg0 ' + p.bg + ' 0 R';
      p.photoIds.forEach(function (id, k) { xobj += ' /Im' + k + ' ' + id + ' 0 R'; });
      xobj += ' /Ov ' + p.overlay + ' 0 R';
      objBegin(p.page);
      put('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + ALBUM_PT_W + ' ' + ALBUM_PT_H + '] ' +
        '/Resources << /ProcSet [/PDF /ImageC] /XObject << ' + xobj + ' >> >> ' +
        '/Contents ' + p.content + ' 0 R >>\n');
      objEnd();

      // 绘制顺序（从下到上）：相框底 → 原图照片 → 透明装饰/文字层
      var ops = 'q ' + ALBUM_PT_W + ' 0 0 ' + ALBUM_PT_H + ' 0 0 cm /Bg0 Do Q\n';
      pg.photos.forEach(function (ph, k) {
        ops += 'q ' + (ph.w * s).toFixed(2) + ' 0 0 ' + (ph.h * s).toFixed(2) + ' ' +
          (ph.x * s).toFixed(2) + ' ' + ((ALBUM_PX_H - ph.y - ph.h) * s).toFixed(2) +
          ' cm /Im' + k + ' Do Q\n';
      });
      // 顶层不透明装饰层：整页铺满，但用偶奇裁剪把照片槽挖空，
      // 于是装饰盖住照片边缘、文字百分百最上层，照片本身不被任何黑色像素遮挡。
      var clip = 'q 0 0 ' + ALBUM_PT_W + ' ' + ALBUM_PT_H + ' re ';
      (pg.clip || []).forEach(function (r) {
        clip += (r.x * s).toFixed(2) + ' ' + ((ALBUM_PX_H - r.y - r.h) * s).toFixed(2) + ' ' +
          (r.w * s).toFixed(2) + ' ' + (r.h * s).toFixed(2) + ' re ';
      });
      ops += clip + 'W* n\nq ' + ALBUM_PT_W + ' 0 0 ' + ALBUM_PT_H + ' 0 0 cm /Ov Do Q\nQ\n';
      objBegin(p.content);
      put('<< /Length ' + ops.length + ' >>\nstream\n' + ops + '\nendstream\n');
      objEnd();

      writeImage(p.bg, pg.bgData);
      pg.photos.forEach(function (ph, k) { writeImage(p.photoIds[k], ph.data); });
      // v1.88.0：装饰层是一张不透明 JPEG，无 SMask / 无灰度掩码对象
      writeImage(p.overlay, pg.overlayData);
    });

    var xrefPos = total;
    var xref = 'xref\n0 ' + size + '\n0000000000 65535 f \n';
    for (var n = 1; n < size; n++) {
      xref += ('0000000000' + (offsets[n] || 0)).slice(-10) + ' 00000 n \n';
    }
    xref += 'trailer\n<< /Size ' + size + ' /Root 1 0 R >>\nstartxref\n' + xrefPos + '\n%%EOF\n';
    put(xref);

    var out = new Uint8Array(total), pos = 0;
    chunks.forEach(function (c) { out.set(c, pos); pos += c.length; });
    return out;
  }

  // 导出某个成长阶段的相册：A4 横版 PDF，每页 6 张
  function exportAlbum(grade) {
    var items = visibleMemories().filter(function (m) {
      return m.grade === grade && hasPhotoOf(m);
    });
    if (!items.length) {
      resultModal('暂无照片可导出', '📷', '「' + grade + '」暂无照片。');
      return;
    }
    var totalPages = Math.ceil(items.length / ALBUM_PER_PAGE);
    openModal(
      '<div class="modal-top"><h3 id="modalTitle">正在生成相册</h3></div>' +
      '<div class="modal-body"><div class="big-emoji">🧾</div>' +
      '<p class="result-text">正在把「' + esc(grade) + '」的 ' + items.length + ' 张照片排成 ' +
      totalPages + ' 页 A4 相册，请稍等…</p></div>'
    );
    // v1.77.0：改用用户指定的新相框（assets/album/album-frame-v177.jpg，已裁边去水印）；
    // 渲染失败时 renderAlbumPage 有 canvas 兜底
    var frameP = loadPhoto('assets/album/album-frame-v177.jpg?v=1.77.0').catch(function () { return null; });
    // v1.69.34：原图从照片仓库按需取；仓库不可用时退回 m.thumb，保证导出仍能完成
    function loadMemoryImage(m) {
      return new Promise(function (resolve, reject) {
        getPhoto(m.id, function (p) {
          var src = p || m.thumb;
          if (!src) return reject(new Error('photo unavailable'));
          loadPhoto(src).then(resolve).catch(function () {
            if (m.thumb && m.thumb !== src) loadPhoto(m.thumb).then(resolve).catch(reject);
            else reject(new Error('photo load failed'));
          });
        });
      });
    }
    Promise.all([frameP].concat(items.map(loadMemoryImage))).then(function (res) {
      var frameImg = res[0];
      var imgs = res.slice(1);
      var childName = activeChild().name || '';
      var pdfPages = [];
      for (var i = 0; i < totalPages; i++) {
        var from = i * ALBUM_PER_PAGE;
        var slice = items.slice(from, from + ALBUM_PER_PAGE);
        var desc = renderAlbumPage(slice, imgs.slice(from, from + slice.length), grade,
          i + 1, totalPages, false, items.length, null, childName, frameImg);
        var bg = desc.canvas.toDataURL('image/jpeg', 1.0);
        // v1.88.0：顶层装饰层整张不透明 JPEG；照片槽由内容流 W* n 裁剪挖空
        var overlayData = canvasToPDFImage(desc.overlay);
        pdfPages.push({
          bgData: { bytes: bytesFromBase64(bg.slice(bg.indexOf(',') + 1)), w: ALBUM_PX_W, h: ALBUM_PX_H },
          overlayData: overlayData,
          clip: desc.clip,
          photos: desc.photos.map(function (p) {
            return { data: photoJPEG(p.img), x: p.x, y: p.y, w: p.w, h: p.h };
          })
        });
        desc.canvas.width = 1; desc.canvas.height = 1;   // 及时释放画布内存
        desc.overlay.width = 1; desc.overlay.height = 1;
      }
      var bytes = buildAlbumPDF(pdfPages);
      var fileName = '美好回忆-' + grade + '-相册.pdf';
      var summary = '「' + grade + '」的 ' + items.length + ' 张照片已导出为 ' + totalPages +
        ' 页 A4 相册，每页 6 张；照片按原始画质完整放入金框，下方仅标注记忆点图标与名称，' +
        '装饰要素压在照片之上。\n文件名：' + fileName;
      // v1.69.3：Android WebView 默认没有 DownloadListener，<a download> 点了不会落盘，
      // 用户既拿不到文件也看不到「存到哪」。APK 里改走原生桥写进系统「下载」目录。
      if (window.apkBridge && typeof window.apkBridge.savePdf === 'function') {
        var savedPath = null;
        try { savedPath = window.apkBridge.savePdf(bytesToBase64(bytes), fileName); }
        catch (err) { savedPath = null; }
        if (savedPath) {
          resultModal('相册已导出', '📤', summary +
            '\n已保存到：' + savedPath + '\n打开学习机「文件管理 → 下载」即可查看。');
        } else {
          resultModal('导出未完成', '😥', '文件没能写入「下载」目录，请检查学习机存储空间后重试。');
        }
        return;
      }
      var blob = new Blob([bytes], { type: 'application/pdf' });
      var url = URL.createObjectURL(blob);
      var link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(function () { URL.revokeObjectURL(url); }, 8000);
      // v1.56.0：顺手说清楚文件落在哪，省得再问
      var where = /iPad|iPhone|iPod/.test(navigator.userAgent)
        ? 'iPad 在「文件」App 的「下载」里'
        : (/Android/i.test(navigator.userAgent)
          ? '平板上在「文件管理 / Download」里'
          : '电脑上在「下载」文件夹（C:////Users////<用户名>////Downloads）');
      resultModal('相册已导出', '📤', summary + '，' + where + '。');
    }).catch(function () {
      resultModal('导出失败', '😥', '照片读取失败，请刷新页面后重试，或先单独打开某张照片确认能正常显示。');
    });
  }

  function defaultState() {
    var now = Date.now();
    return {
      version: 7,
      // 首次启动的本地演示数据不能抢占服务器时间戳，否则新设备永远同步不到真实数据。
      updatedAt: 0,
      // v1.69.0：多设备合并用的两张表
      //   tomb   —— 删除墓碑 {id: 时间}，防止被另一台设备「复活」
      //   ledger —— 星币流水 [{id, childId, delta, at}]，星币由流水累加得出，可合并
      tomb: {},
      ledger: [],
      makeups: {},
      // v1.64.0：点击音效（默认开启 + 轻点）
      sound: { enabled: true, key: 'tap' },
      // v1.65.0：背景音乐开关 + 转轮次数（每个孩子一份）
      bgm: { enabled: true },
      spin: {},
      deviceId: 'seed',
      // v1.69.2：纯净安装包只留一个可改名的空档案（0 星、0 天），
      // 不带任何真实孩子信息，也不预置示例星币。
      children: CLEAN_BUILD
        ? [{ id: 'c1', name: '宝贝', avatar: '🧒', stars: 0, streak: 0 }]
        : [{ id: 'c1', name: '小星芽', avatar: '🧒', stars: 12, streak: 5 }],
      activeChildId: 'c1',
      tasks: CLEAN_BUILD ? [] : [
        {
          childId: 'c1', id: 't1', title: '早起整理小床', icon: '🌅', category: '生活自理', stars: 3, exp: 15,
          steps: ['起床后自己叠好被子', '把睡衣放进脏衣篮', '拉开窗帘迎接阳光'],
          status: 'done', submittedAt: now - 86400000, reviewedAt: now - 86000000,
          proofText: '我已经把小床整理好啦！', note: ''
        },
        {
          childId: 'c1', id: 't2', title: '阅读 15 分钟', icon: '📖', category: '学习习惯', stars: 5, exp: 25,
          steps: ['选一本喜欢的绘本', '安静阅读 15 分钟', '用自己的话讲给家人听'],
          status: 'pending', submittedAt: now - 18 * 60000,
          proofText: '我今天读完了《小种子》，还讲了里面的故事！', note: ''
        },
        {
          childId: 'c1', id: 't3', title: '口算练习 20 题', icon: '🧮', category: '学习习惯', stars: 4, exp: 20,
          steps: ['完成 20 道口算题', '自己检查一遍并订正'],
          status: 'todo', submittedAt: null, proofText: '', note: ''
        },
        {
          childId: 'c1', id: 't4', title: '刷牙洗脸', icon: '🦷', category: '生活习惯', stars: 2, exp: 10,
          steps: ['早晚各刷一次牙', '刷牙至少 2 分钟', '洗完脸把毛巾挂好'],
          status: 'done', submittedAt: now - 86400000, reviewedAt: now - 86000000,
          proofText: '刷完牙啦，牙齿亮晶晶！', note: ''
        },
        {
          childId: 'c1', id: 't5', title: '整理玩具', icon: '🧸', category: '生活习惯', stars: 3, exp: 15,
          steps: ['玩具分类放回收纳箱', '地面保持整洁'],
          status: 'rejected', submittedAt: now - 86400000, reviewedAt: now - 85000000,
          proofText: '玩具都收起来了！', note: '照片里的积木还没有收完哦，再整理一次吧～'
        }
      ],
      memories: CLEAN_BUILD ? [] : defaultMemories(),
      // 五维度每日打卡保留（属于功能模板），但不预置「前 3 天已完成」的假历史。
      dailyTasks: CLEAN_BUILD ? defaultDailyTasks('c1') : seedDailyTasks('c1'),
      shop: defaultShop(),
      chestPool: defaultChestPool(),
      chestTiers: normalizeChestTiers(),
      chestOpened: {},
      chestHistory: [],
      vouchers: [],
      dailyReviews: [],
      log: []
    };
  }

  /* ---------------- v1.69.7：修复存档里已写坏的替换字符（全端） ----------------
     诊断：服务端 state.json 里曾有 193 万个 U+FFFD —— 历史数据被按字节解码写坏，
     电脑端 Chrome 同样显示成一串黑色菱形，不是平板字体问题；6 万条乱码日志还把
     文件撑到 11.85MB，是同步与点击卡顿的主因。原字节已丢失，但可无损修复可读文本：
       · 一串 U+FFFD → 一个哨兵，再用内置默认文案 / 孩子名做子序列匹配，
         把「户外· 30 分钟」这类坏副本恢复成「户外运动 30 分钟」的完整原文；
       · 图标字段整串坏字节 → 恢复成默认 emoji；实在匹配不上的 → 一个可见「·」，
         绝不隐藏文字、绝不留下撑爆布局的长串方块；
       · 纯乱码的操作日志条目丢弃，childName 按 childId 统一修正。
     清洗在 normalizeState / mergeState 末尾执行，幂等；合并结果会 POST 回服务器
     整份覆盖，下一轮同步不会再捞回坏数据（收敛）。只在发现坏字符时才做匹配，
     超长字符串（照片 base64）直接跳过，收敛后几乎零开销。 */
  var cleanDirty = false;
  var CLEAN_MARK = '\uE000';
  var CLEAN_BAD = /\ufffd+/g;
  function cleanSubseq(needle, hay) {
    var i = 0, j = 0;
    while (i < needle.length && j < hay.length) {
      if (needle.charAt(i) === hay.charAt(j)) i++;
      j++;
    }
    return i === needle.length;
  }
  function cleanCandidates(st) {
    var arr = [];
    try {
      defaultDailyTasks('_').forEach(function (t) { arr.push(t.title); arr.push(t.note); });
      defaultShop().items.forEach(function (i) { arr.push(i.name); arr.push(i.note); });
      defaultChestPool().forEach(function (p) { arr.push(p.name); });
    } catch (e) { /* 老数据缺字段时忽略 */ }
    arr.push('努力被看见的一刻', '第一次上台演讲', '为班级加油呐喊', '点击框内 + 上传照片',
      '珍贵的第一次，值得被记住。', '第一次叫妈妈', '全家都笑出了声');
    ((st && st.children) || []).forEach(function (c) {
      if (c && typeof c.name === 'string' && c.name.indexOf('\ufffd') < 0) arr.push(c.name);
    });
    return arr;
  }
  function cleanRestore(str, key, cands) {
    if (str.indexOf(CLEAN_MARK) < 0) return str;
    if (key === 'icon' || key === 'avatar') {
      var rest = str.split(CLEAN_MARK).join('').replace(/^\s+|\s+$/g, '');
      return rest || (key === 'icon' ? '🎁' : '🧒');
    }
    var core = str.split(CLEAN_MARK).join('');
    var marks = str.split(CLEAN_MARK).length - 1;
    var best = null, bestScore = 1e9, hits = 0;
    for (var i = 0; i < cands.length; i++) {
      var c = cands[i];
      if (!c || c.length < core.length || c.length - core.length > marks * 3 + 2) continue;
      if (!cleanSubseq(core, c)) continue;
      hits++;
      var sc = c.length - core.length;
      if (sc < bestScore) { bestScore = sc; best = c; }
    }
    if (best && (core.length >= 3 || hits === 1)) return best;
    return str.split(CLEAN_MARK).join('·');
  }
  function cleanWalk(obj, key, cands) {
    if (typeof obj === 'string') {
      if (obj.length > 20000 || obj.indexOf('\ufffd') < 0) return obj;
      cleanDirty = true;
      return cleanRestore(obj.replace(CLEAN_BAD, CLEAN_MARK), key, cands);
    }
    if (obj instanceof Array) {
      for (var i = 0; i < obj.length; i++) obj[i] = cleanWalk(obj[i], key, cands);
      return obj;
    }
    if (obj && typeof obj === 'object') {
      for (var k in obj) {
        if (Object.prototype.hasOwnProperty.call(obj, k)) obj[k] = cleanWalk(obj[k], k, cands);
      }
    }
    return obj;
  }
  /* ---------------- v1.69.8：孤儿数据清理（全端，幂等） ----------------
     诊断：存档里残留了若干已删除孩子的 12 张券、
     25 条审核、29 条转轮记录、11 条订单与大量流水，界面上就表现为
     「不同孩子的数据混在一起」「券左下角写着别的孩子名字」。
     跑到 normalizeState / mergeState 末尾：即使另一台设备的旧快照把这些
     记录按并集合并带回来，也会在这里被再次清掉，多设备同步收敛且永不复活。 */
  function purgeOrphans(st) {
    if (!st || !st.children) return;
    var live = {};
    st.children.forEach(function (c) { if (c && c.id) live[c.id] = 1; });
    var orphan = function (x) { return x && x.childId && !live[x.childId]; };
    // v1.69.12：美好回忆也按孩子归属，孩子删掉后对应回忆不复活
    ['tasks', 'dailyTasks', 'vouchers', 'dailyReviews', 'chestHistory', 'ledger', 'memories'].forEach(function (k) {
      if (!Array.isArray(st[k])) return;
      var n = st[k].length;
      st[k] = st[k].filter(function (x) { return !orphan(x); });
      if (st[k].length !== n) cleanDirty = true;
    });
    if (st.shop && Array.isArray(st.shop.orders)) {
      var n2 = st.shop.orders.length;
      st.shop.orders = st.shop.orders.filter(function (x) { return !orphan(x); });
      if (st.shop.orders.length !== n2) cleanDirty = true;
    }
    ['makeups', 'spin', 'chestOpened'].forEach(function (k) {
      if (!st[k] || typeof st[k] !== 'object') return;
      Object.keys(st[k]).forEach(function (cid) {
        if (!live[cid]) { delete st[k][cid]; cleanDirty = true; }
      });
    });
  }

  function cleanState(st) {
    if (!st || typeof st !== 'object') return st;
    if (st.log instanceof Array) {
      var n = st.log.length;
      st.log = st.log.filter(function (e) {
        return !(e && typeof e.text === 'string' && e.text.indexOf('\ufffd') >= 0);
      });
      if (st.log.length !== n) cleanDirty = true;
    }
    cleanWalk(st, '', cleanCandidates(st));
    var km = {};
    ((st.children) || []).forEach(function (c) {
      if (c && c.id && typeof c.name === 'string') km[c.id] = c.name;
    });
    function fixName(o) {
      if (!o || typeof o !== 'object') return;
      if (o.childId && km[o.childId] && 'childName' in o && o.childName !== km[o.childId]) {
        o.childName = km[o.childId]; cleanDirty = true;
      }
      for (var k in o) {
        if (Object.prototype.hasOwnProperty.call(o, k) && o[k] && typeof o[k] === 'object') fixName(o[k]);
      }
    }
    fixName(st);
    var DOM = ['德', '智', '体', '美', '劳'];
    (st.dailyTasks || []).forEach(function (t, i) {
      if (DOM.indexOf(t.domain) < 0) { t.domain = DOM[i % 5]; cleanDirty = true; }
    });
    purgeOrphans(st);
    return st;
  }
  // 显示层兜底：任何没经过 normalizeState 的路径也不会再画出方块（全端生效）
  function cleanDisplayText(str) {
    return str.indexOf('\ufffd') < 0 ? str : str.replace(/\ufffd+/g, '·');
  }

  function normalizeState(parsed) {
    if (!parsed || !Array.isArray(parsed.tasks)) return null;
    // v1.69.2：纯净包的空壳存档 children 是空数组，必须补一个空档案，
    // 否则 activeChildId 会变成 ''，孩子端整页渲染不出内容。
    if (!Array.isArray(parsed.children) || !parsed.children.length) {
      parsed.children = [parsed.child || (CLEAN_BUILD
        ? { id: 'c1', name: '宝贝', avatar: '🧒', stars: 0, streak: 0 }
        : { id: 'c1', name: '小星芽', avatar: '🧒', stars: 12, streak: 5 })];
      parsed.activeChildId = parsed.children[0].id;
      parsed.tasks.forEach(function (t) { if (!t.childId) t.childId = parsed.activeChildId; });
      delete parsed.child;
    }
    var seedMemories = CLEAN_BUILD ? [] : defaultMemories();
    if (!Array.isArray(parsed.memories)) parsed.memories = seedMemories;
    var seedDate = {};
    seedMemories.forEach(function (m) { seedDate[m.title] = m.date; });
    // v1.43.0：旧的细分年级先归并成学段，再校验合法性；绝不按索引轮转重排历史记录
    parsed.memories.forEach(function (m) {
      if (GRADE_ALIAS[m.grade]) m.grade = GRADE_ALIAS[m.grade];
      if (!m.grade || GRADES.indexOf(m.grade) < 0) m.grade = '小学';
      if (!m.date) m.date = seedDate[m.title] || '';
      if (typeof m.date !== 'string') m.date = '';
    });
    // v1.69.12：老存档的回忆没有 childId，一次性归到第一个孩子（幂等）。
    // 只补字段、不删任何条目，一张照片都不会丢；想换归属可在详情弹窗里改「属于孩子」。
    var legacyOwner = (parsed.children[0] || {}).id || '';
    parsed.memories.forEach(function (m) {
      if (m && !m.childId && legacyOwner) { m.childId = legacyOwner; cleanDirty = true; }
    });
    /* v1.69.34：老存档里的 2.5MB base64 原图一次性迁到独立照片仓库。
       state 只留 hasPhoto + thumb，localStorage / state.json 从 4.8MB 降到约 200KB，
       彻底避开浏览器 5MB 配额与服务端体积上限（刷新丢照片、切换孩子不重绘的根因）。 */
    (parsed.memories || []).forEach(function (m) {
      if (!m) return;
      if (m.photo) {
        putPhoto(m.id, m.photo);
        m.hasPhoto = true;
        delete m.photo;
        cleanDirty = true;
      }
      if (m.hasPhoto === undefined) m.hasPhoto = !!m.thumb;
    });
    // 老数据补上「学前」阶段：整段为空时，把示例的 3 个学前期记忆点补到最前面
    // （纯净安装包不补示例，回忆页从空白开始记）
    if (!CLEAN_BUILD && !parsed.memories.some(function (m) { return m.grade === '学前'; })) {
      var preschool = seedMemories.filter(function (m) { return m.grade === '学前'; })
        .map(function (m, i) {
          var copy = JSON.parse(JSON.stringify(m));
          copy.id = 'mps' + (i + 1);
          return copy;
        });
      parsed.memories = preschool.concat(parsed.memories);
    }
    // 小卖部数据（含商品与兑换记录）
    if (!parsed.shop || typeof parsed.shop !== 'object') parsed.shop = defaultShop();
    if (!Array.isArray(parsed.shop.items)) parsed.shop.items = defaultShop().items;
    if (!Array.isArray(parsed.shop.orders)) parsed.shop.orders = [];
    if (!Array.isArray(parsed.log)) parsed.log = [];
    // v1.69.0：老数据补齐墓碑表与星币流水
    if (!parsed.tomb || typeof parsed.tomb !== 'object') parsed.tomb = {};
    if (!Array.isArray(parsed.ledger)) parsed.ledger = [];
    // 宝箱抽奖 / 每日打卡审核：老数据补齐，历史打卡不产生待审核记录
    parsed.chestTiers = normalizeChestTiers(parsed.chestTiers);
    if (!Array.isArray(parsed.chestPool) || !parsed.chestPool.length) parsed.chestPool = defaultChestPool();
    parsed.chestPool.forEach(function (p, i) {
      if (!CHEST_TIERS.some(function (x) { return x.key === p.tier; })) p.tier = 'common';
      if (!p.icon) p.icon = '🎁';
      if (!p.id) p.id = 'p-' + idHash((p.tier || '') + '|' + (p.name || p.title || '') + '|' + i);
    });
    if (!parsed.chestOpened || typeof parsed.chestOpened !== 'object') parsed.chestOpened = {};
    if (!Array.isArray(parsed.chestHistory)) parsed.chestHistory = [];
    if (!Array.isArray(parsed.dailyReviews)) parsed.dailyReviews = [];
    // 兑奖券：小卖部兑换与宝箱抽奖统一进入这里，家长核销后保留历史。
    if (!Array.isArray(parsed.vouchers)) parsed.vouchers = [];
    (parsed.shop.orders || []).forEach(function (o) {
      if (parsed.vouchers.some(function (v) { return v.sourceId === o.id; })) return;
      parsed.vouchers.push({
        id: 'v-old-shop-' + o.id, childId: o.childId, childName: o.childName || '',
        source: 'shop', sourceId: o.id, name: o.name, icon: o.icon || '🎁',
        tier: '', price: Number(o.price) || 0, at: o.at || Date.now(),
        status: 'pending', redeemedAt: null
      });
    });
    (parsed.chestHistory || []).forEach(function (h) {
      // 星币转轮的奖励直接到账，不生成兑奖券；只有旧实物奖品记录才做补票迁移
      if (h.stars) return;
      if (parsed.vouchers.some(function (v) { return v.sourceId === h.id; })) return;
      parsed.vouchers.push({
        id: 'v-old-chest-' + h.id, childId: h.childId, childName: h.childName || '',
        source: 'chest', sourceId: h.id, name: h.name, icon: h.icon || '🎁',
        tier: h.tier || '', price: 0, at: h.at || Date.now(),
        status: 'pending', redeemedAt: null
      });
    });
    // 打卡日历的补签标记：{ childId: { 'YYYY-MM-DD': true } }
    if (!parsed.makeups || typeof parsed.makeups !== 'object') parsed.makeups = {};
    // v1.64.0：点击音效默认开启，老数据补齐；key 非法时回退到「轻点」
    if (!parsed.sound || typeof parsed.sound !== 'object') parsed.sound = { enabled: true, key: 'tap' };
    if (parsed.sound.enabled !== false) parsed.sound.enabled = true;
    if (soundKeys().indexOf(parsed.sound.key) < 0) parsed.sound.key = 'tap';
    // v1.65.0：背景音乐与转轮次数
    if (!parsed.bgm || typeof parsed.bgm !== 'object') parsed.bgm = { enabled: true };
    parsed.bgm.enabled = parsed.bgm.enabled !== false;
    if (!parsed.spin || typeof parsed.spin !== 'object') parsed.spin = {};
    // v1.69.7：任何入口读进来的存档都补齐 used 并派生 tickets，
    // 这样「转完 0 次」在重载 / 同步 / 合并后都不会被旧快照改回 1 次。
    Object.keys(parsed.spin).forEach(function (k) {
      var st = parsed.spin[k];
      if (!st || typeof st !== 'object') return;
      var m = Math.max(0, Number(st.milestone) || 0);
      var t = Math.max(0, Number(st.tickets) || 0);
      if (st.used == null) st.used = Math.max(0, m - t);
      st.used = Math.max(0, Number(st.used) || 0);
      st.tickets = Math.max(0, m - st.used);
    });
    parsed.children.forEach(function (c, i) {
      if (!parsed.makeups[c.id] || typeof parsed.makeups[c.id] !== 'object') parsed.makeups[c.id] = {};
      // 老档案补齐专属主题色：按孩子顺序轮流分配，切换孩子即可看到配色变化（幂等）
      if (!THEMES[c.theme]) c.theme = THEME_KEYS[i % THEME_KEYS.length];
      // v1.43.0：老档案补性别与鼓励词默认值
      if (c.gender !== 'boy' && c.gender !== 'girl') c.gender = 'boy';
      if (typeof c.encourage !== 'string' || !c.encourage.trim()) c.encourage = DEFAULT_ENCOURAGE;
    });
    if (!parsed.children.some(function (c) { return c.id === parsed.activeChildId; })) {
      parsed.activeChildId = parsed.children[0] ? parsed.children[0].id : '';
    }
    // 旧版每日任务（无德智体美劳维度）统一重建为五维度各一项
    var needDailyReset = !Array.isArray(parsed.dailyTasks) ||
      parsed.dailyTasks.some(function (t) { return !t.domain; });
    if (needDailyReset) {
      parsed.dailyTasks = [];
      parsed.children.forEach(function (c, i) {
        parsed.dailyTasks = parsed.dailyTasks.concat(
          i === 0 && !CLEAN_BUILD ? seedDailyTasks(c.id) : defaultDailyTasks(c.id));
      });
    }
    parsed.dailyTasks.forEach(function (t, i) {
      if (!t.done || typeof t.done !== 'object') t.done = {};
      if (typeof t.off !== 'boolean') t.off = false;
      if (!t.childId) t.childId = parsed.children[0] ? parsed.children[0].id : 'c1';
      if (!t.domain) t.domain = DOMAINS[i % DOMAINS.length].key;
    });
    // 经验值：老任务没有经验字段时按「星星 × 5」补齐，保证五维等级不会清零
    parsed.dailyTasks.forEach(function (t) {
      if (!(Number(t.exp) > 0)) t.exp = (Number(t.stars) || 1) * 5;
    });
    parsed.tasks.forEach(function (t) {
      if (!(Number(t.exp) > 0)) t.exp = (Number(t.stars) || 1) * 5;
    });
    // 历史/测试导入数据可能出现重复任务 id（例如多条 t-e2e）。
    // 审核按 id 查找，重复 id 会导致点「通过」改到别的记录、看起来没反应；
    // 这里给重复项补稳定后缀，保证每个任务都有唯一 id，且迁移幂等。
    var seenTaskIds = {};
    parsed.tasks.forEach(function (t) {
      if (!t.id) t.id = 't-' + idHash((t.childId || '') + '|' + (t.title || '') + '|' + (t.stars || 0));
      if (seenTaskIds[t.id]) {
        var base = t.id, n = 2;
        while (seenTaskIds[base + '-' + n]) n++;
        t.id = base + '-' + n;
      }
      seenTaskIds[t.id] = true;
    });
    // v1.69.14：旧版补签标记只有 true，升级成「勾选明细」，让补签弹窗重开时能回显。
    // 只补字段、不删任何记录；已经是明细的存档不动（幂等）。
    if (parsed.makeups && typeof parsed.makeups === 'object') {
      Object.keys(parsed.makeups).forEach(function (cid) {
        var days = parsed.makeups[cid];
        if (!days || typeof days !== 'object') return;
        Object.keys(days).forEach(function (iso) {
          if (days[iso] !== true) return;
          var ids = parsed.dailyTasks.filter(function (t) {
            return t && t.childId === cid && t.done && t.done[iso];
          }).map(function (t) { return t.id; });
          if (ids.length) { days[iso] = { ids: ids }; cleanDirty = true; }
        });
      });
    }
    cleanState(parsed);
    return parsed;
  }

  function loadState() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        var normalized = normalizeState(JSON.parse(raw));
        if (normalized) {
          // 老版本数据补字段后立即落盘，确保兑奖券迁移等操作只执行一次。
          localStorage.setItem(STORE_KEY, JSON.stringify(normalized));
          return normalized;
        }
      }
    } catch (e) { /* ignore broken cache */ }
    var seeded = defaultState();
    localStorage.setItem(STORE_KEY, JSON.stringify(seeded));
    return seeded;
  }

  var state = loadState();

  /* v1.69.34：localStorage 写入绝不允许抛异常打断调用方。老版本存档里
     2.5MB 的原图会把 5MB 配额撑爆，QuotaExceededError 会让 persist 后半段
     （render / POST 同步）整个不执行，才出现「刷新丢照片、切孩子不重绘」。
     现在 state 已瘦身；这里的降级只是最后一道保险。 */
  function saveLocal() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); return; }
    catch (e) { /* 落到下面的瘦身重试 */ }
    try {
      var slim = JSON.parse(JSON.stringify(state));
      (slim.memories || []).forEach(function (m) {
        if (m && m.photo) { putPhoto(m.id, m.photo); m.hasPhoto = true; delete m.photo; }
      });
      localStorage.setItem(STORE_KEY, JSON.stringify(slim));
    } catch (e2) { /* 已尽力，不再向上抛 */ }
  }

  function persist() {
    state.updatedAt = Date.now();
    state.deviceId = deviceId;
    saveLocal();
    if (channel) {
      try { channel.postMessage(state); } catch (e) { /* ignore */ }
    }
    if (HAS_API) {
      // v1.81.0：存档序列化 + 网络推送挪到点击处理后的下一轮事件循环，
      // 大存档 JSON.stringify 不再阻塞按钮的即时反馈；本地保存仍是同步的。
      setTimeout(function () {
        fetch('/api/state', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(state)
        }).then(function () { setSync(true); }).catch(function () { setSync(false); });
      }, 0);
    }
    render();
  }

  // APK 独立运行时 /api 是设备内部的服务（127.0.0.1），并不是局域网里的电脑。
  // 一律显示「局域网已连接」会让人误以为已经和电脑同步上了，所以按真实模式出文案：
  // apk-bootstrap.js 会查一次 /api/mode，只有真正配置了同步主机时才清掉 __APK_LOCAL。
  function syncShort(online) {
    if (!online) return '本机保存';
    return window.__APK_LOCAL ? '本机保存' : '局域网同步中';
  }

  function syncLong(online) {
    if (!online) return '本机保存';
    return window.__APK_LOCAL ? '本机数据' : '局域网已连接';
  }

  function setSync(online, text) {
    syncOnline = !!online;
    // v1.69.7：状态没变化就不再重写这三块 DOM（轮询每 2.5s 会调到），
    // 老 WebView 上少三次重排，也避免把正在滚动的容器顺手重置。
    function put(el, html) { if (el && el.innerHTML !== html) el.innerHTML = apkHTML(html); }
    document.querySelectorAll('.sync-pill').forEach(function (pill) {
      put(pill, '<span class="dot' + (online ? '' : ' off') + '"></span>' +
        esc(text || syncShort(online)));
    });
    var demo = document.getElementById('demoSyncText');
    if (demo) put(demo, '<span class="dot' + (online ? '' : ' off') + '"></span>' + syncLong(online));
    document.querySelectorAll('.sidebar-sync').forEach(function (line) {
      put(line, '<span class="dot' + (online ? '' : ' off') + '"></span>' + syncLong(online));
    });
  }

  /* ---------------- sync ---------------- */

  try {
    channel = new BroadcastChannel('xingya-sync');
    channel.onmessage = function (event) {
      var incoming = normalizeState(event.data);
      if (incoming && incoming.updatedAt > state.updatedAt) {
        state = incoming;
        localStorage.setItem(STORE_KEY, JSON.stringify(state));
        applyTheme(activeTheme(), false, true);
        render();
        setSync(syncOnline);
      }
    };
  } catch (e) { channel = null; }

  /* ---------------- v1.69.0 多设备合并 ----------------
     需求：iPad / 手机 / 电脑各自都能独立运行，同 WiFi 时把改动合到一起，一条都不丢。
     规则：
       · 列表类按 id 取并集；同 id 冲突按 _u（最后修改时间）裁决，时间戳相同再按
         稳定序列化字典序裁决 —— 保证任何两台设备算出同一结果（收敛，不会来回抖）。
       · 删除写墓碑 tomb，合并时按 id 剔除，避免被另一台设备「复活」。
       · 星币不合并数字，只合并流水 ledger 再重算：两边各加各的星能相加，不互相覆盖。
       · 纯配置（音效、背景音乐、主题、当前孩子）跟整体较新的一侧。
       · 转轮次数 / 已开宝箱这类计数取较大值，避免两台设备各发一次奖励。
  */
  // 内容哈希：同一份数据在两台设备上必须算出同一个 id，否则合并时会被当成
  // 两条不同记录，越同步越多。凡是「补 id」的地方都必须用它，不能用 Date.now()。
  function idHash(str) {
    var h = 5381;
    str = String(str);
    for (var i = 0; i < str.length; i++) h = ((h * 33) ^ str.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  function stableStr(v) {
    if (v === null || typeof v !== 'object') {
      // v1.69.12：照片 base64 可达数 MB。同步每 2.5s 要比较两次全量 state，
      // 把这么长的字符串整体序列化是老 WebView 上「整体发钝」的持续来源。
      // 大字符串改用「长度 + 首尾片段」做指纹：照片变更一定会改长度或首尾，
      // 且 applyMemoryPhoto 会打 _u，合并取新值不受影响。
      if (typeof v === 'string' && v.length > 4096) {
        return JSON.stringify('#len' + v.length + v.slice(0, 32) + v.slice(-32));
      }
      return JSON.stringify(v === undefined ? null : v);
    }
    if (Array.isArray(v)) return '[' + v.map(stableStr).join(',') + ']';
    return '{' + Object.keys(v).sort().map(function (k) {
      return JSON.stringify(k) + ':' + stableStr(v[k]);
    }).join(',') + '}';
  }

  function itemKey(x, keyFn) {
    if (keyFn) return keyFn(x);
    return (x && x.id != null) ? String(x.id) : stableStr(x);
  }

  function pickItem(a, b) {
    var ua = Number(a && a._u) || 0, ub = Number(b && b._u) || 0;
    if (ua !== ub) return ua > ub ? a : b;
    return stableStr(a) >= stableStr(b) ? a : b;
  }

  function mergeList(aList, bList, tomb, keyFn) {
    var map = {}, order = [];
    function add(item) {
      if (!item) return;
      var k = itemKey(item, keyFn);
      if (tomb && tomb[k]) return;
      if (Object.prototype.hasOwnProperty.call(map, k)) {
        map[k] = pickItem(map[k], item);
      } else {
        map[k] = item;
        order.push(k);
      }
    }
    (aList || []).forEach(add);
    (bList || []).forEach(add);
    return order.map(function (k) { return map[k]; });
  }

  function mergeTomb(a, b) {
    var out = {};
    [a, b].forEach(function (m) {
      if (!m) return;
      Object.keys(m).forEach(function (k) { out[k] = Math.max(Number(out[k]) || 0, Number(m[k]) || 0); });
    });
    return out;
  }

  function mergeMakeups(a, b) {
    var out = {};
    [a, b].forEach(function (m) {
      if (!m) return;
      Object.keys(m).forEach(function (cid) {
        out[cid] = out[cid] || {};
        Object.keys(m[cid] || {}).forEach(function (iso) {
          var v = m[cid][iso];
          if (!v) return;
          var cur = out[cid][iso];
          if (!cur) { out[cid][iso] = v; return; }
          // v1.69.14：补签勾选明细按任务 id 取并集，任何一台设备补过的项都不丢；
          // 旧存档的 true 与新明细相遇时保留明细，不能退化成 true。
          var ids = {};
          [cur, v].forEach(function (x) {
            if (x && x.ids) x.ids.forEach(function (tid) { ids[tid] = 1; });
          });
          var keys = Object.keys(ids);
          if (keys.length) out[cid][iso] = { ids: keys };
          else out[cid][iso] = (cur && cur.ids) ? cur : ((v && v.ids) ? v : true);
        });
      });
    });
    return out;
  }

  // 转轮 / 宝箱：数字取大，对象逐字段取大，不累加（避免重复发奖）
  function mergeNumMap(a, b) {
    var out = {};
    [a, b].forEach(function (m) {
      if (!m) return;
      Object.keys(m).forEach(function (k) {
        var v = m[k];
        if (typeof v === 'number') { out[k] = Math.max(Number(out[k]) || 0, v); return; }
        if (v && typeof v === 'object') {
          if (!out[k] || typeof out[k] !== 'object') out[k] = {};
          Object.keys(v).forEach(function (kk) {
            var iv = v[kk];
            if (typeof iv === 'number') out[k][kk] = Math.max(Number(out[k][kk]) || 0, iv);
            else if (out[k][kk] === undefined) out[k][kk] = iv;
          });
        }
      });
    });
    return out;
  }

  /* v1.69.7：转轮次数专用合并。tickets 是「已发放 - 已消耗」的派生值，
     绝不能按数字取大（那会把消耗掉的次数从另一台设备的旧快照里复活）。
     只裁决两个单调量：milestone（发放到第几个 7 天）与 used（累计抽过几次），
     再算出 tickets。老存档没有 used 时用 milestone - tickets 反推。 */
  function mergeSpin(a, b) {
    var out = {};
    [a, b].forEach(function (m) {
      if (!m) return;
      Object.keys(m).forEach(function (k) {
        var v = m[k];
        if (!v || typeof v !== 'object') return;
        var cur = out[k] || (out[k] = {});
        var milestone = Math.max(0, Number(v.milestone) || 0);
        var tickets = Math.max(0, Number(v.tickets) || 0);
        var used = (v.used == null) ? Math.max(0, milestone - tickets)
          : Math.max(0, Number(v.used) || 0);
        cur.milestone = Math.max(Number(cur.milestone) || 0, milestone);
        cur.used = Math.max(Number(cur.used) || 0, used);
      });
    });
    Object.keys(out).forEach(function (k) {
      var m = Math.max(0, Number(out[k].milestone) || 0);
      var u = Math.max(0, Number(out[k].used) || 0);
      out[k] = { tickets: Math.max(0, m - u), milestone: m, used: u };
    });
    return out;
  }

  // 老数据没有流水：给每个孩子补一条基线，delta 取当前星币值；已有流水则补 0
  function ensureLedger(st) {
    st.ledger = Array.isArray(st.ledger) ? st.ledger : [];
    var has = {};
    st.ledger.forEach(function (e) { if (e && e.id) has[e.id] = 1; });
    (st.children || []).forEach(function (c) {
      if (has['base-' + c.id]) return;
      // 基线 = 当前星币 − 已登记的流水合计。
      // 直接写 0 会把老数据的历史星币清零（有 1 条新流水时只剩那一条的数值），
      // 这一步就是「迁移时不许吞掉已有星币」。
      var sum = 0;
      st.ledger.forEach(function (e) {
        if (e && e.childId === c.id) sum += Number(e.delta) || 0;
      });
      st.ledger.push({
        id: 'base-' + c.id,
        childId: c.id,
        delta: (Number(c.stars) || 0) - sum,
        at: 0,
        kind: 'base'
      });
    });
    return st;
  }

  // 迁移基线必须「取大」：两台设备各自迁移时算出的基线正常应相等，
  // 一旦不等（例如一边已带新流水、另一边还是纯老数据），取小就会把历史星币吞掉。
  // 宁可多给星，也不能让孩子已经攒下的星消失。
  function unifyBaselines(a, b) {
    var top = {};
    [a, b].forEach(function (st) {
      (st.ledger || []).forEach(function (e) {
        if (!e || typeof e.id !== 'string' || e.id.indexOf('base-') !== 0) return;
        var v = Number(e.delta) || 0;
        top[e.id] = top[e.id] === undefined ? v : Math.max(top[e.id], v);
      });
    });
    [a, b].forEach(function (st) {
      (st.ledger || []).forEach(function (e) {
        if (e && top[e.id] !== undefined) e.delta = top[e.id];
      });
    });
  }

  function recomputeStars(st) {
    var sum = {};
    (st.ledger || []).forEach(function (e) {
      if (!e || !e.childId) return;
      sum[e.childId] = (sum[e.childId] || 0) + (Number(e.delta) || 0);
    });
    (st.children || []).forEach(function (c) {
      if (Object.prototype.hasOwnProperty.call(sum, c.id)) c.stars = Math.max(0, sum[c.id]);
    });
    return st;
  }

  function pushLedger(child, delta, kind) {
    if (!child) return;
    state.ledger = state.ledger || [];
    state.ledger.push({
      id: 'l-' + deviceId + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7),
      childId: child.id,
      delta: Number(delta) || 0,
      at: Date.now(),
      kind: kind || ''
    });
  }

  function bury(id) {
    if (id === null || id === undefined || id === '') return;
    state.tomb = state.tomb || {};
    state.tomb[String(id)] = Date.now();
  }

  // 主题色按「最后一次改色」裁决，不随整条档案的胜负被带走
  function mergeChildTheme(out, a, b) {
    var map = {};
    [a, b].forEach(function (s) {
      ((s && s.children) || []).forEach(function (c) {
        if (!c || !c.id) return;
        var u = Number(c.themeU) || Number(c._u) || 0;
        if (!map[c.id] || u > map[c.id].u) map[c.id] = { u: u, theme: c.theme };
      });
    });
    (out.children || []).forEach(function (c) {
      var pick = map[c.id];
      if (pick && pick.theme && pick.u > (Number(c.themeU) || Number(c._u) || 0)) {
        c.theme = pick.theme;
        c.themeU = pick.u;
      }
    });
  }

  function mergeState(a, b) {
    a = a ? normalizeState(JSON.parse(JSON.stringify(a))) : null;
    b = b ? normalizeState(JSON.parse(JSON.stringify(b))) : null;
    if (!a) return b;
    if (!b) return a;
    ensureLedger(a);
    ensureLedger(b);
    unifyBaselines(a, b);
    // 「较新一侧」必须确定：时间戳相同时用稳定字符串比较裁决，否则两台设备
    // 会各自把自己排在前面，合并结果顺序不同 —— 看起来数据一样，但比较起来不等，
    // 会来回互相推，永远同步不干净。
    var ua = Number(a.updatedAt) || 0, ub = Number(b.updatedAt) || 0;
    var bIsNewer = (ua !== ub) ? (ub > ua) : (stableStr(b) > stableStr(a));
    var newer = bIsNewer ? b : a;
    var older = bIsNewer ? a : b;
    var tomb = mergeTomb(a.tomb, b.tomb);
    var out = JSON.parse(JSON.stringify(newer));
    out.tomb = tomb;
    // 先按较新一侧的顺序铺，再补另一侧独有条目 —— 顺序因此与入参顺序无关
    out.children = mergeList(newer.children, older.children, tomb);
    out.tasks = mergeList(newer.tasks, older.tasks, tomb);
    out.dailyTasks = mergeList(newer.dailyTasks, older.dailyTasks, tomb);
    out.memories = mergeList(newer.memories, older.memories, tomb);
    out.chestPool = mergeList(newer.chestPool, older.chestPool, tomb);
    out.chestHistory = mergeList(newer.chestHistory, older.chestHistory, tomb);
    out.vouchers = mergeList(newer.vouchers, older.vouchers, tomb);
    out.dailyReviews = mergeList(newer.dailyReviews, older.dailyReviews, tomb);
    out.ledger = mergeList(newer.ledger, older.ledger, tomb);
    out.log = mergeList(newer.log, older.log, null, function (x) { return (x && x.text) + '@' + (x && x.at); });
    // v1.69.4：主题色单独裁决。档案是按 _u 整条胜出的，若另一台设备改了名字/头像
    // 让整条档案胜出，会把 theme 一起带回旧值。这里按独立的 themeU 取最后一次改色，
    // 保证「随时改主题色」在三端都不会被同步回滚。
    mergeChildTheme(out, a, b);
    out.shop = JSON.parse(JSON.stringify(newer.shop || {}));
    out.shop.items = mergeList((newer.shop || {}).items, (older.shop || {}).items, tomb);
    out.shop.orders = mergeList((newer.shop || {}).orders, (older.shop || {}).orders, tomb);
    out.makeups = mergeMakeups(a.makeups, b.makeups);
    out.spin = mergeSpin(a.spin, b.spin);
    out.chestOpened = mergeNumMap(a.chestOpened, b.chestOpened);
    out.updatedAt = Math.max(Number(a.updatedAt) || 0, Number(b.updatedAt) || 0);
    if (!(out.children || []).some(function (c) { return c.id === out.activeChildId; })) {
      out.activeChildId = ((out.children || [])[0] || {}).id || '';
    }
    cleanState(out);
    recomputeStars(out);
    return out;
  }

  // 调试/自检出口：tools/shot.js 里可以拿到它跑合并用例
  window.__sync = {
    mergeState: mergeState,
    pull: function () { return pullRemote(true); },
    peek: function () { return state; },
    recomputeStars: recomputeStars,
    ensureLedger: ensureLedger,
    bury: bury,
    pushLedger: pushLedger,
    stableStr: stableStr,
    render: render,          // 自检出口：验证「同页重绘保持滚动位置」
    dailyStreak: dailyStreak, // 自检出口：验证连续打卡边界
    purgeOrphans: purgeOrphans
  };

  function isSeedState() {
    return !state.updatedAt || state.deviceId === 'seed';
  }

  function pullRemote(force) {
    if (!HAS_API) return Promise.resolve(null);
    if (!force && (pullingRemote || document.hidden || playerActive())) return Promise.resolve(null);
    pullingRemote = true;
    return fetch('/api/state?t=' + Date.now(), { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) return null;
        // 拿原始文本比对：绝大多数轮询服务端存档根本没变，原文相同就直接结束，
        // 省掉 300KB 级的 JSON.parse + normalize + mergeState（老平板上这是主要卡顿源）。
        return typeof res.text === 'function' ? res.text() : res.json().then(function (j) { return JSON.stringify(j); });
      })
      .then(function (raw) {
        pullingRemote = false;
        if (raw == null) { setSync(false); return; }
        if (!force && raw === lastRemoteRaw) { setSync(true); return true; }
        lastRemoteRaw = raw;
        var remote;
        try { remote = JSON.parse(raw); } catch (e) { setSync(false); return false; }
        remote = normalizeState(remote);
        if (!remote) { setSync(false); return; }
        setSync(true);
        // v1.69.0：不再「谁的时间戳新就用谁」，改成合并。
        // 原来的写法会让两边各自产生的打卡、星币互相整份覆盖 —— 手机离线打了 3 张卡，
        // 电脑刚改了 1 个任务，手机那份就被整份盖掉。现在两边的记录都会留下，
        // 删除靠墓碑生效，星币靠流水累加。
        if (!force && isSeedState()) {
          // 全新设备（本地只有示例数据）直接采用服务器那份，别把示例推上去
          state = remote;
          localStorage.setItem(STORE_KEY, JSON.stringify(state));
          applyTheme(activeTheme(), false, true);
          render();
          return true;
        }
        var merged = mergeState(state, remote);
        if (stableStr(merged) !== stableStr(state)) {
          state = merged;
          localStorage.setItem(STORE_KEY, JSON.stringify(state));
          applyTheme(activeTheme(), false, true);
          render();
        }
        // 本地有对方没有的内容（离线期间产生的改动）→ 立刻回传，
        // 不用等用户下次点操作，做到「连回 WiFi 就自动补传」。
        if (stableStr(merged) !== stableStr(remote)) {
          lastRemoteRaw = null;   // 回传后服务端原文会变，下次轮询重新比对一遍
          fetch('/api/state', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(merged)
          }).then(function () { setSync(true); }).catch(function () { setSync(false); });
        }
        return true;
      })
      .catch(function () { pullingRemote = false; setSync(false); return false; });
  }

  function forcePullRemote() {
    if (!HAS_API) {
      resultModal('当前为本地模式', '📱', '没有配置同步服务器，数据只保存在本机。');
      return;
    }
    setSync(false, '正在重新同步…');
    pullRemote(true).then(function (ok) {
      if (ok === false || !syncOnline) {
        resultModal('同步失败', '⚠️', '请确认设备与服务器在同一 WiFi，并检查同步地址。');
      } else {
        resultModal('同步完成', '🔄', '已从服务器重新加载最新数据。');
      }
    }).catch(function () {
      resultModal('同步失败', '⚠️', '请确认设备与服务器在同一 WiFi，并检查同步地址。');
    });
  }

  function compareVersion(a, b) {
    var pa = String(a).replace(/^v/, '').split('.').map(Number);
    var pb = String(b).replace(/^v/, '').split('.').map(Number);
    for (var i = 0; i < Math.max(pa.length, pb.length); i++) {
      if ((pa[i] || 0) > (pb[i] || 0)) return 1;
      if ((pa[i] || 0) < (pb[i] || 0)) return -1;
    }
    return 0;
  }

  function checkUpdate(manual) {
    var localDemo = localStorage.getItem(DEMO_VERSION_KEY);
    var useHttp = HAS_API && !localDemo;
    var request = useHttp
      ? fetch('/api/version?t=' + Date.now(), { cache: 'no-store' })
          .then(function (r) { return r.ok ? r.json() : null; })
          .catch(function () { return null; })
      : Promise.resolve(localDemo ? { version: localDemo, note: '演示版本：优化任务卡与审核流程，界面更清晰。' } : null);

    return request.then(function (info) {
      var target = info || {
        version: localDemo || APP_VERSION,
        note: '本机保存，暂无更新服务器。'
      };
      if (compareVersion(target.version, APP_VERSION) > 0) {
        openUpdateModal(target);
      } else if (manual) {
        openModal(
          '<div class="modal-top"><h3 id="modalTitle">✅ 已是最新版本</h3>' +
          '<button class="modal-close" data-act="close">×</button></div>' +
          '<div class="modal-body"><div class="big-emoji">🌟</div>' +
          '<p style="text-align:center">当前版本 v' + APP_VERSION + '，局域网更新服务' +
          (useHttp ? '连接正常。' : '未启用（演示模式）。') + '</p></div>' +
          '<div class="modal-foot"><button class="btn btn-primary" data-act="close">好的</button></div>'
        );
      }
    });
  }

  function openUpdateModal(info) {
    openModal(
      '<div class="modal-top"><h3 id="modalTitle">🎁 发现新版本</h3>' +
      '<button class="modal-close" data-act="close">×</button></div>' +
      '<div class="modal-body"><div class="big-emoji">🚀</div>' +
      '<p style="text-align:center"><b>v' + esc(info.version) + '</b>（当前 v' + APP_VERSION + '）</p>' +
      '<div class="proof">' + esc(info.note || '体验优化与问题修复。') + '</div>' +
      '</div>' +
      '<div class="modal-foot"><button class="btn btn-ghost" data-act="close">稍后再说</button>' +
      '<button class="btn btn-primary" data-act="do-update">立即更新</button></div>'
    );
  }

  /* ---------------- modal ---------------- */

  // 弹窗统一处理：
  // 1) 去掉右上角 X，改为点击弹窗外侧关闭；
  // 2) 内容包一层 .modal-center，文字整体垂直居中在绿板中央；
  // 3) 底部按钮「主操作在左、取消/关闭在右」；
  // 4) 按文字量自动缩放字号，内容多也不会挤出弹窗。
  // v1.41.0：标题开头的彩色 emoji 单独包一层，泡泡字的白描边 / 立体阴影
  // 画在彩色 emoji 上会出现彩色重影；文字部分仍保留完整立体效果。
  function decorateModalTitle() {
    Array.prototype.forEach.call(modalInner.querySelectorAll('.modal-top h3'), function (h) {
      if (h.querySelector('.mt-emoji')) return;
      var n = h.firstChild;
      if (!n || n.nodeType !== 3) return;
      var m = n.nodeValue.match(/^(\s*)((?:\p{Extended_Pictographic}|\uFE0F|\u200D|\p{Emoji_Modifier})+)([\s\S]*)$/u);
      if (!m) return;
      var em = document.createElement('span');
      em.className = 'mt-emoji';
      em.textContent = safeEmojiText(m[2]);
      h.textContent = '';
      h.appendChild(em);
      h.appendChild(document.createTextNode(safeEmojiText(m[1] + m[3])));
    });
  }

  function openModal(html) {
    modalInner.innerHTML = apkHTML(html);

    Array.prototype.forEach.call(modalInner.querySelectorAll('.modal-close'), function (btn) {
      if (btn.parentNode) btn.parentNode.removeChild(btn);
    });
    decorateModalTitle();

    var body = modalInner.querySelector('.modal-body');
    if (body) {
      var wrap = document.createElement('div');
      wrap.className = 'modal-center';
      while (body.firstChild) wrap.appendChild(body.firstChild);
      body.appendChild(wrap);
    }

    var foot = modalInner.querySelector('.modal-foot');
    if (foot) {
      var ghosts = Array.prototype.filter.call(foot.children, function (b) {
        return b.classList && b.classList.contains('btn-ghost');
      });
      ghosts.forEach(function (b) { foot.appendChild(b); });
    }

    markIconPicks();
    sanitizeEmoji(modalInner);
    backdrop.classList.add('show');
    modalInner.classList.toggle('result-modal', !!modalInner.querySelector('.result-text'));
    // v1.43.0：左右布局的新增/编辑孩子表单、照片详情弹窗都需要竖版绿板的大安全区
    var isForm = !!(modalInner.querySelector('.form-grid') ||
      modalInner.querySelector('.child-form-cols') ||
      modalInner.querySelector('.photo-detail-body'));
    modalInner.classList.toggle('form-modal', isForm);
    // 表单内容多，弹窗卡片换成竖版素材，绿板可用高度更大，文字不用缩得很小
    if (modalInner.parentNode) modalInner.parentNode.classList.toggle('form-modal', isForm);
    // v1.69.3：弹窗是 render 之后才插入 DOM 的，先补高度再测量字号，
    // 否则老 WebView 上 body.clientHeight 为 0，缩放直接被跳过。
    fixAspectBoxes();
    applyModalScale();
    // 字体加载完成后重新测量，避免首屏字体替换导致文字溢出。
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () {
        if (backdrop.classList.contains('show')) applyModalScale();
      });
    }
  }

  // 以弹窗实际可用空间做二分测量：短文案尽量放大，长文案自动缩小且不裁切。
  function applyModalScale() {
    var body = modalInner.querySelector('.modal-body');
    var top = modalInner.querySelector('.modal-top');
    var foot = modalInner.querySelector('.modal-foot');
    if (!body || !body.clientHeight) return;
    /* v1.87.0：电脑版照片详情弹窗改为「大图完整显示 + 按住上下拖拽查看」。
       旧逻辑为了把内容压进绿板会一路缩字号并加 .no-scroll（overflow:hidden），
       异步换成原图后内容变高就被直接裁掉，用户既拖不动也看不到下半张照片。
       这里固定一个可读字号、保持可滚；平板 / APK 档完全沿用原来的测量逻辑。 */
    if (isPureDesktop() && body.classList.contains('photo-detail-body')) {
      modalInner.style.setProperty('--modal-scale', '1.25');
      body.classList.remove('no-scroll');
      return;
    }
    var isResult = modalInner.classList.contains('result-modal');
    // v1.58.0：平板上的表单弹窗（新增记忆点这类字段少的）原来最多只放大到 1.5 倍，
    // 在 700px 的绿板里显得字很小；平板单独把上限提到 1.95，电脑 / 手机仍是 1.5。
    var modalMax = document.documentElement.dataset.device === 'tablet' ? 1.95 : 1.5;
    var min = 0.7, max = isResult ? (window.innerWidth <= 480 ? 1.85 : 2.45) : modalMax;
    var best = min;
    var center = body.querySelector('.modal-center');
    function fits(scale) {
      modalInner.style.setProperty('--modal-scale', scale.toFixed(3));
      // .modal-center 用 margin:auto 居中，内容放得下时 body 的 scrollHeight 恒等于自身高度，
      // 因此这里比较包裹层的实际内容高度，留 1px 余量避免刚好的情况下冒出滚动条。
      // v1.41.0：同时校验宽度，长串数字/英文不再横向顶出绿板压到边框装饰。
      var needH = center ? center.scrollHeight : body.scrollHeight;
      var needW = center ? center.scrollWidth : body.scrollWidth;
      // v1.56.0：正文撑不开时（min-content 比 body 还高）按钮会被顶出绿板，
      // 这里把「整个 inner 有没有溢出卡片」也算进判定，字号会继续缩小直到按钮回到板内。
      if (modalInner.scrollHeight > modalInner.clientHeight + 1 ||
          modalInner.scrollWidth > modalInner.clientWidth + 1) return false;
      return needH <= body.clientHeight - 1 &&
        needW <= body.clientWidth + 8 &&
        (!top || (top.scrollHeight <= top.clientHeight + 1 && top.scrollWidth <= top.clientWidth + 1)) &&
        (!foot || (foot.scrollHeight <= foot.clientHeight + 1 && foot.scrollWidth <= foot.clientWidth + 1));
    }
    if (fits(max)) best = max;
    else {
      for (var i = 0; i < 12; i++) {
        var mid = (min + max) / 2;
        if (fits(mid)) { best = mid; min = mid; }
        else max = mid;
      }
    }
    modalInner.style.setProperty('--modal-scale', best.toFixed(3));
    // 内容放得下就彻底关掉滚动，避免多出 1~7px 时冒出滚动条
    if (center) body.classList.toggle('no-scroll', center.scrollHeight <= body.clientHeight - 1);
  }

  function closeModal(force) {
    // v1.69.11：新装引导两步没走完前不允许把弹窗关掉（点遮罩 / Esc / 取消），
    // 否则会出现「设了密码但没建孩子档案」的半配置状态。引导内部关闭统一传 true。
    if (onboardingActive && force !== true) return;
    backdrop.classList.remove('show');
    backdrop.classList.remove('pin-gate');
    // v1.72.0：清掉内联 display —— 旧版爆米花弹窗写过 display:flex，
    // 只移除 .show 时 inline 样式仍把空相框留在屏幕上，表现为「弹窗不会消失」。
    backdrop.style.removeProperty('display');
    if (modalInner.parentNode) modalInner.parentNode.classList.remove('form-modal');
    var mcard = backdrop.querySelector('.modal-card');
    if (mcard && mcard.classList.contains('pc-big-modal')) {
      mcard.classList.remove('pc-big-modal');
      ['top', 'right', 'bottom', 'left', 'width', 'height', 'max-height', 'min-height', 'flex-shrink'].forEach(function (p) {
        mcard.style.removeProperty(p);
        modalInner.style.removeProperty(p);
      });
    }
    modalInner.classList.remove('form-modal');
    modalInner.innerHTML = '';
    modalInner.style.removeProperty('--modal-scale');
  }

  backdrop.addEventListener('click', function (e) {
    if (e.target === backdrop) closeModal();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeModal();
  });
  var bandResizeTimer = null;
  window.addEventListener('resize', function () {
    syncDeviceProfile();
    if (backdrop.classList.contains('show')) applyModalScale();
    // 窗口尺寸变了（哪怕仍是同一档位）都清空实测值，按新高度重新自适应分页
    if (bandResizeTimer) clearTimeout(bandResizeTimer);
    bandResizeTimer = setTimeout(function () {
      bandResizeTimer = null;
      pageCap = {};
      resetPages();
      render();
      if (backdrop.classList.contains('show')) applyModalScale();
    }, 160);
  });

  /* ---------------- child view ---------------- */

  function taskCard(t) {
    var labels = {
      todo: '去完成', pending: '等待审核', done: '已完成', rejected: '再试一次'
    };
    return '<article class="task-card" data-act="open-task" data-id="' + t.id + '">' +
      '<div class="task-icon">' + t.icon + '</div>' +
      '<div class="task-body">' +
        '<div class="task-title"><h3>' + esc(t.title) + '</h3><span class="pill">' + esc(t.category) + '</span></div>' +
        '<div class="task-meta"><span>📌 特殊任务</span><span>⭐ +' + t.stars + '</span></div>' +
        '<div class="task-foot"><span class="task-reward">' +
          (t.status === 'done' ? '星星已收入罐子' : '完成后获得 ' + t.stars + ' 颗星') +
        '</span><span class="status ' + t.status + '">' + labels[t.status] + '</span></div>' +
        (t.status === 'rejected' && t.note ? '<div class="task-note">💡 家长留言：' + esc(t.note) + '</div>' : '') +
      '</div></article>';
  }

  // v1.69.9（仅电脑网页版孩子端）：特殊任务用「每日任务横条」款式展示。
  // 与 dailyItemHTML 同一套 class，保证两栏视觉一致；点击仍是打开任务详情。
  function specialItemHTML(t) {
    var labels = { todo: '去完成', pending: '等待审核', done: '已完成', rejected: '再试一次' };
    return '<button class="daily-item special-daily-item" data-act="open-task" data-id="' + esc(t.id) + '">' +
      '<span class="daily-check">' + (t.status === 'done' ? '✓' : (t.status === 'pending' ? '⏳' : '')) + '</span>' +
      (t.icon ? '<span class="daily-ico">' + t.icon + '</span>' : '') +
      '<span class="daily-main"><b>' + esc(t.title) + '</b>' +
        '<small>📌 特殊任务 · ⭐ +' + t.stars + ' · ' +
          (t.status === 'done' ? '星星已收入罐子' : '完成后获得 ' + t.stars + ' 颗星') +
          (t.category ? ' · ' + esc(t.category) : '') + '</small>' +
        (t.status === 'rejected' && t.note ? '<small class="daily-redo-note">家长留言：' + esc(t.note) + '</small>' : '') +
      '</span>' +
      '<span class="daily-reward">' + labels[t.status] + '</span>' +
      '</button>';
  }

  function dailyMiniCardHTML() {
    var s = dailyDayStats(activeChild().id, 0);
    return '<div class="daily-mini" data-act="child-nav" data-section="daily">' +
      '<span class="dm-ico">📅</span>' +
      '<div class="dm-main"><b>今日每日任务</b><small>已完成 ' + s.done + ' / ' + s.total + ' 项 · 连续 ' +
        dailyStreak(activeChild().id) + ' 天</small></div>' +
      '<span class="dm-bar"><i style="width:' + s.rate + '%"></i></span>' +
      '<span class="dm-go">去打卡 →</span></div>';
  }

  /* ---------------- v1.45.0 孩子端：成长首页 / 任务清单 ---------------- */

  // 待完成任务 = 今天还没打卡的每日任务 + 待完成 / 需重做的特殊任务
  function childPendingTaskCount(childId) {
    var key = dayKey();
    var daily = dailyActiveOf(childId).filter(function (t) { return !dailyDoneAt(t, key); }).length;
    var special = (state.tasks || []).filter(function (t) {
      return t.childId === childId && (t.status === 'todo' || t.status === 'rejected');
    }).length;
    return daily + special;
  }

  // 沿用家长端「成长总览」的三张统计卡款式；第一张改为「待完成任务」，点击直达任务清单
  function childStatCardsHTML() {
    var child = activeChild();
    var coin = starCoinStats(child.id);
    return '<div class="stats-grid">' +
      '<div class="stat-card stat-card-link" role="button" tabindex="0" data-act="child-nav" data-section="daily" title="点击进入任务清单">' +
        '<div class="sc-main"><div class="label">待完成任务</div>' +
          '<div class="value">' + childPendingTaskCount(child.id) + '<span class="sc-ico">📝</span></div></div>' +
        '<div class="sc-side"><span class="sc-go">去打卡 →</span></div></div>' +
      '<div class="stat-card coin-card stat-card-link" role="button" tabindex="0" data-act="child-nav" data-section="shop" title="点击进入快乐超市">' +
        '<div class="sc-main"><div class="label">可用星币</div>' +
          '<div class="value">' + coin.balance + '<span class="sc-ico">⭐</span></div></div>' +
        '<div class="sc-side">' +
          '<span>📈 累计获得 <b>' + coin.earned + '</b></span>' +
          '<span>✨ 本周 <b>+' + coin.week + '</b></span>' +
          '<span>🛍️ 已兑换 <b>' + coin.spent + '</b></span>' +
        '</div></div>' +
      '<div class="stat-card stat-card-link" role="button" tabindex="0" data-act="child-nav" data-section="chest" title="点击进入星币转轮">' +
        '<div class="sc-main"><div class="label">连续打卡</div>' +
          '<div class="value">' + dailyStreak(child.id) + '<span class="sc-ico">🔥</span></div></div>' +
        '<div class="sc-side"><span>🎟️ 转轮 <b>' + chestAvailable(child.id) + '</b> 次</span>' +
          '<span class="sc-go">去抽奖 →</span></div></div>' +
      '</div>';
  }

  // 参考家长电脑端「成长总览」：统计卡 + 左侧打卡日历（只读，不提供补签）/ 右侧五维数据
  function childHomeHTML() {
    return childStatCardsHTML() +
      '<div class="overview-board child-overview-board">' +
        checkinCalendarHTML({ readonly: true }) + domainBoardHTML() +
      '</div>';
  }

  function renderChild() {
    // v1.45.0：奖品兑换券已并入快乐超市，旧深链 / 旧状态统一落到超市
    if (childSection === 'vouchers') childSection = 'shop';
    var child = activeChild();
    // 任务栏从上到下：成长首页、任务清单、快乐超市、星币转轮、美好回忆、我的设置
    var nav = [
      { key: 'home',     ico: QI('home'),     label: '首页', full: '成长首页' },
      { key: 'daily',    ico: QI('tasks'),    label: '任务', full: '任务清单' },
      { key: 'shop',     ico: QI('shop'),     label: '超市', full: '快乐超市' },
      { key: 'chest',    ico: QI('chest'),    label: '转轮', full: '星币转轮' },
      { key: 'memories', ico: QI('memories'), label: '回忆', full: '美好回忆' },
      // v1.71.0：孩子端直接显示爆米花影院（片源由家长端统一配置，孩子端只读）
      { key: 'popcorn', ico: QI('popcorn'), label: '学习乐园', full: '学习乐园' },
      { key: 'me',       ico: QI('settings'), label: '设置', full: '我的设置' }
    ];
    var titles = {};
    nav.forEach(function (n) { titles[n.key] = n.full; });
    var avatarSwitch = state.children.length > 1
      ? '<div class="child-switch child-avatar-switch">' + state.children.map(function (c) {
          return '<button class="child-avatar' + (c.id === child.id ? ' active' : '') +
            '" data-act="switch-child" data-id="' + esc(c.id) +
            '" title="切换到 ' + esc(c.name) + '" aria-label="切换到 ' + esc(c.name) + '">' +
            childAvatarInner(c) + '</button>';
        }).join('') + '</div>'
      : '';
    var starPill = '<span class="pill star">⭐ ' + child.stars + '</span>';
    var desktop = document.documentElement.dataset.device === 'desktop';

    var content;
    // v1.58.0：电脑端孩子端的「美好回忆」与家长端电脑版完全一致——同一个 .panel 外壳、
    // 同样的密度、同样按阶段切换（平板孩子端仍是一次铺开，不受影响）。
    var memLikeParent = desktop && !document.documentElement.dataset.childfit;
    // v1.60.0：平板两端都不再把多个成长阶段铺在同一屏里，改回「标签切换单阶段」
    var memTablet = document.documentElement.dataset.tab === '1';
    // v1.69.10（仅电脑网页版孩子端）：快乐超市 / 星币转轮 / 我的设置改为直接复用
    // 家长端款式，三个模块自身已带白色圆角面板，不再额外套 v1.69.9 的
    // .child-module-board（否则会出现双层白板）。美好回忆 / 任务清单保持原样；
    // 平板 / APK 档位完全不受影响。
    if (childSection === 'memories') {
      content = (memLikeParent || memTablet)
        ? '<section class="panel">' + memoriesHTML(false) + '</section>'
        : memoriesHTML(true);
    }
    else if (childSection === 'daily') content = childDailyHTML();
    else if (childSection === 'shop') content = childShopHTML();
    else if (childSection === 'chest') content = childChestHTML();
    // v1.71.0：孩子端爆米花影院——家长在服务端配好片源，这里只渲染海报墙
    else if (childSection === 'popcorn') content = '<div id="popcornRoot" class="popcorn-root"></div>';
    else if (childSection === 'me') content = childMeHTML();
    else content = childHomeHTML();

    // 电脑版：与家长端共用同一套桌面外壳（左侧栏 + 顶栏 + 主内容），手机 / 平板保持底部导航
    if (desktop) {
      app.innerHTML = apkHTML('<div class="child-app fit-screen">' +
        '<aside class="sidebar child-sidebar">' +
          '<div class="brand"><img class="logo-img" src="assets/logo.webp?v=1.65.0" alt="快乐童年 logo" />' +
          '<div><h2>快乐童年</h2></div></div>' +
          '<nav class="side-nav">' + nav.map(function (n) {
            return '<button class="side-link' + (childSection === n.key ? ' active' : '') +
              '" data-act="child-nav" data-section="' + n.key + '"><span class="ico">' + n.ico + '</span>' +
              '<span>' + n.full + '</span></button>';
          }).join('') + '</nav>' +
          '<div class="side-card"><h4>孩子专属主题</h4><div class="theme-dots">' +
            themeDotsHTML() + '</div>' +
            '<div class="sync-line sidebar-sync"><span class="dot' + (syncOnline ? '' : ' off') + '"></span>' +
            (syncOnline ? '局域网已连接' : '本机保存') + '</div>' +
            '<button class="btn btn-ghost btn-sm side-back" data-act="open-parent-gate">👨 返回家长端</button></div>' +
        '</aside>' +
        '<main class="child-main">' +
          '<div class="main-head"><div class="head-left">' +
            '<h1>' + titles[childSection] + '</h1>' +
            '<span class="child-head-greeting">你好，' + esc(child.name) + '！' + esc(childEncourage(child)) + '</span>' +
          '</div><div class="child-head-right">' + avatarSwitch + starPill + '</div></div>' +
          '<div class="child-content">' + content + '</div>' +
        '</main></div>');
      return;
    }

    app.innerHTML = apkHTML(
      '<div class="child-app">' +
        '<header class="child-header">' +
          '<img class="logo-img parent-gate-logo" src="assets/logo.webp?v=1.65.0" alt="快乐童年 logo" title="长按进入家长端" />' +
          '<div class="hello"><small>快乐童年 · ' + esc(childEncourage(child)) + '</small><h1>你好，' + esc(child.name) + '！</h1></div>' +
          avatarSwitch + starPill +
        '</header>' +
        '<div class="child-content">' + content + '</div>' +
      '</div>' +
      '<nav class="bottom-nav">' + nav.map(function (n) {
        return '<div class="nav-item' + (childSection === n.key ? ' active' : '') +
          '" data-act="child-nav" data-section="' + n.key + '">' +
          '<span class="ico">' + n.ico + '</span><span>' + n.label + '</span></div>';
      }).join('') + '</nav>');
  }

  function openTask(id) {
    var t = state.tasks.find(function (item) { return item.id === id; });
    if (!t) return;
    var canSubmit = t.status === 'todo' || t.status === 'rejected';
    // v1.69.14：特殊任务打卡提交时的待办提示全端统一用家长给孩子设置的鼓励词，
    // 不再显示写死的「还没开始，加油哦！」（电脑 / 平板 / APK 一致）。
    var taskChild = state.children.find(function (c) { return c.id === t.childId; }) || activeChild();
    var todoLine = esc(childEncourage(taskChild));
    var statusLine = {
      todo: todoLine, pending: '📨 已提交，等待家长审核（' + fmt(t.submittedAt) + '）',
      done: '🎉 已通过审核，星星已经到账！',
      rejected: '💡 家长留言：' + esc(t.note)
    }[t.status];

    openModal(
      '<div class="modal-top"><h3 id="modalTitle">' + t.icon + ' ' + esc(t.title) + '</h3>' +
      '<button class="modal-close" data-act="close">×</button></div>' +
      '<div class="modal-body">' +
        '<div class="big-emoji">' + t.icon + '</div>' +
        '<p style="text-align:center">' + esc(t.category) + ' · 特殊任务 · 星币 +' + t.stars +
          ' · 经验 +' + (Number(t.exp) || Number(t.stars) || 0) + '</p>' +
        ((t.steps || []).length ? '<h4>任务步骤</h4><ul>' + t.steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ul>' : '') +
        '<div class="proof">' + statusLine + '</div>' +
      '</div>' +
      '<div class="modal-foot"><button class="btn btn-ghost" data-act="close">关闭</button>' +
      (canSubmit ? '<button class="btn btn-primary" data-act="submit-task" data-id="' + t.id + '">提交打卡 ✅</button>' : '') +
      '</div>'
    );
  }

  /* ---------------- 五维成长数据（德智体美劳） ---------------- */

  function domainStats(childId) {
    var list = dailyActiveOf(childId);
    return DOMAINS.map(function (d) {
      var items = list.filter(function (t) { return (t.domain || '德') === d.key; });
      var total = 0, done = 0, exp7 = 0;
      for (var i = 0; i < 7; i++) {
        var key = dayKey(-i);
        items.forEach(function (t) {
          total++;
          if (dailyDoneAt(t, key)) { done++; exp7 += (Number(t.stars) || 1); }
        });
      }
      return {
        key: d.key, label: d.label, icon: d.icon, img: d.img, done: done, total: total, exp7: exp7,
        rate: total ? Math.round(done / total * 100) : 0
      };
    });
  }

  // ---------- 经验与等级：从 Lv.0 起步，升到下一级所需经验逐级递增（20、35、50、65…） ----------
  // 初始（0 经验）显示 Lv.0；攒够 20 经验升 Lv.1，之后每级再多 15。
  function levelNeed(level) { return 20 + level * 15; }

  function expToLevel(exp) {
    var level = 0, left = Math.max(0, Math.floor(Number(exp) || 0));
    while (level < 60 && left >= levelNeed(level)) { left -= levelNeed(level); level++; }
    var need = levelNeed(level);
    return { level: level, into: left, need: need, progress: Math.max(0, Math.min(100, Math.round(left / need * 100))) };
  }

  // 全时段经验：每日任务的历史打卡 + 已通过的特殊任务，按德智体美劳累计
  function domainExpAll(childId) {
    var list = dailyTasksOf(childId);
    var specials = (state.tasks || []).filter(function (t) {
      return t.childId === childId && t.status === 'done';
    });
    return DOMAINS.map(function (d) {
      var exp = 0, times = 0;
      list.forEach(function (t) {
        if ((t.domain || '德') !== d.key) return;
        var gain = Number(t.exp) || Number(t.stars) || 1;
        Object.keys(t.done || {}).forEach(function (k) {
          if (!t.done[k]) return;
          exp += gain; times++;
        });
      });
      specials.forEach(function (t) {
        if ((t.domain || '德') !== d.key) return;
        exp += Number(t.exp) || Number(t.stars) || 1; times++;
      });
      var lv = expToLevel(exp);
      return {
        key: d.key, label: d.label, icon: d.icon, img: d.img, exp: exp, times: times,
        level: lv.level, into: lv.into, need: lv.need, progress: lv.progress
      };
    });
  }

  // compact=true 用于总览右侧的小卡片：字号相对更大，缩小后仍看得清
  // compact='tight' 用于总览五维面板：去掉图示图标、收紧画布留白，让雷达图占更大比例
  function radarSVG(stats, compact) {
    var tight = compact === 'tight';
    var fLabel = tight ? 17 : compact ? 20 : 15, fPct = tight ? 14 : compact ? 16 : 12;
    var dotR = tight ? 5 : compact ? 5.5 : 4.5;
    var cx = tight ? 160 : 180, cy = tight ? 148 : 150, R = tight ? 102 : 100;
    var pad = tight ? 24 : 34;
    var box = tight ? '0 0 320 296' : '0 0 360 306';
    // 雷达图最外圈 = 当前孩子五维中的最高等级，不再固定 6 级封顶；
    // 等级最高的维度会贴到最外圈，其他维度按相对比例显示。
    var maxLevel = Math.max(1, stats.reduce(function (m, s) { return Math.max(m, Number(s.level) || 0); }, 0));
    function levelRatio(s) {
      return Math.max(0.06, Math.min(1, (Number(s.level) || 0) / maxLevel));
    }
    function pt(i, r) {
      var a = (-90 + i * 72) * Math.PI / 180;
      return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
    }
    function poly(r) {
      return [0, 1, 2, 3, 4].map(function (i) {
        var p = pt(i, r);
        return p[0].toFixed(1) + ',' + p[1].toFixed(1);
      }).join(' ');
    }
    var grid = '';
    [0.25, 0.5, 0.75, 1].forEach(function (f) {
      grid += '<polygon points="' + poly(R * f) +
        '" style="fill:none;stroke:rgba(255,255,255,.72);stroke-width:2" />';
    });
    var axes = '';
    for (var i = 0; i < 5; i++) {
      var p = pt(i, R);
      axes += '<line x1="' + cx + '" y1="' + cy + '" x2="' + p[0].toFixed(1) + '" y2="' +
        p[1].toFixed(1) + '" style="stroke:rgba(255,255,255,.55);stroke-width:1.8" />';
    }
    /* v1.69.33：用户指定「全部模块的蒙版底色都用图中黑灰色部分的颜色」，
       即雷达圆底这种中性黑灰半透明薄纱。这里与 styles.css 统一蒙板用同一个
       rgba(42,48,56,.30)，仍只盖图表本身、透出背景；白网格 / 白字靠描边保持清晰。 */
    var plate = '<circle cx="' + cx + '" cy="' + cy + '" r="' + (R + pad + 4) +
      '" fill="rgba(42,48,56,.30)" />';
    var dataPts = stats.map(function (s, i) {
      var p = pt(i, Math.max(3, R * (tight ? levelRatio(s) : s.rate / 100)));
      return p[0].toFixed(1) + ',' + p[1].toFixed(1);
    }).join(' ');
    var dots = '', labels = '';
    stats.forEach(function (s, i) {
      var p = pt(i, Math.max(3, R * (tight ? levelRatio(s) : s.rate / 100)));
      dots += '<circle cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) +
        '" r="' + (dotR + 1) + '" style="fill:var(--primary);stroke:#fff;stroke-width:2.5" />';
      var lp = pt(i, R + pad);
      labels += '<text x="' + lp[0].toFixed(1) + '" y="' + (lp[1] + 4).toFixed(1) +
        '" text-anchor="middle" style="fill:#fff;stroke:rgba(8,41,79,.92);stroke-width:3.2;paint-order:stroke fill;font-size:' + fLabel + 'px;font-weight:800">' +
        (tight ? s.key : s.icon + ' ' + s.key) + '</text>';
      labels += '<text x="' + lp[0].toFixed(1) + '" y="' + (lp[1] + (fPct + 8)).toFixed(1) +
        '" text-anchor="middle" style="fill:#fff;stroke:rgba(8,41,79,.92);stroke-width:3;paint-order:stroke fill;font-size:' + fPct + 'px;font-weight:700">' +
        (tight ? 'Lv.' + s.level : s.rate + '%') + '</text>';
    });
    return '<svg class="radar-svg" viewBox="' + box + '" role="img" aria-label="德智体美劳五维数据图">' +
      plate + grid + axes +
      '<polygon points="' + dataPts +
      '" style="fill:rgba(var(--primary-rgb),.48);stroke:#fff;stroke-width:3.5;stroke-linejoin:round" />' +
      dots + labels + '</svg>';
  }

  function fiveDimensionHTML() {
    var child = activeChild();
    var stats = domainStats(child.id);
    return '<section class="panel"><div class="panel-head"><h2>🌈 五维成长数据</h2>' +
      '<span class="pill">' + esc(child.name) + ' · 最近 7 天</span></div>' +
      '<div class="radar-wrap">' + radarSVG(stats) +
      '<div class="radar-list">' + stats.map(function (s) {
        return '<div class="radar-row"><span class="domain-tag">' + s.key + '</span>' +
          '<div class="radar-info"><b>' + domainImgHTML(s) + s.label + '</b>' +
          '<small>已完成 ' + s.done + ' / ' + s.total + ' 次打卡</small></div>' +
          '<span class="radar-bar"><i style="width:' + s.rate + '%"></i></span>' +
          '<b class="radar-pct">' + s.rate + '%</b></div>';
      }).join('') + '</div></div>' +
      '</section>';
  }

  /* ---------------- 小卖部（星币兑换） ---------------- */

  // 预览版：商品图标统一用用户提供的 8 个抠出主体的透明 PNG（不要方形白底）。
  var SHOP_ICONS = [
    'assets/shop/shop-icon-1.png',
    'assets/shop/shop-icon-2.png',
    'assets/shop/shop-icon-3.png',
    'assets/shop/shop-icon-4.png',
    'assets/shop/shop-icon-5.png',
    'assets/shop/shop-icon-6.png',
    'assets/shop/shop-icon-7.png',
    'assets/shop/shop-icon-8.png'
  ];
  // 历史商品存的是 emoji（📖🎁🍦…），按语义映射到同一套透明抠图。
  // v1.69.17：图标换成用户指定的 8 张 3D 图，语义顺序为
  //   1 零食糖果袋 / 2 书本 / 3 文具 / 4 蛋糕甜品 / 5 小熊玩偶
  //   6 足球运动 / 7 旋转木马游乐 / 8 小汽车
  var SHOP_EMOJI_MAP = {
    '📖': 2, '📚': 2, '🎁': 1, '🍬': 1, '🍭': 1, '🍦': 4, '🍰': 4, '🎂': 4,
    '🏕️': 7, '🎡': 7, '🚗': 8, '🚙': 8, '✏️': 3, '🎨': 3, '🧸': 5, '🐻': 5,
    '⚽': 6, '🏀': 6, '🌟': 5, '🌈': 3, '🧺': 1, '👑': 4, '🎈': 7
  };
  function shopIconSrc(icon) {
    var s = String(icon || '');
    if (s.indexOf('assets/') === 0) return s;
    var key = s.replace(/\uFE0F/g, '');
    if (SHOP_EMOJI_MAP[key]) return SHOP_ICONS[SHOP_EMOJI_MAP[key] - 1];
    if (SHOP_EMOJI_MAP[s]) return SHOP_ICONS[SHOP_EMOJI_MAP[s] - 1];
    return SHOP_ICONS[0];
  }
  function shopIconHTML(icon, cls) {
    return '<img class="' + (cls || 'shop-icon-img') + '" src="' + esc(shopIconSrc(icon)) + '" alt="" />';
  }
  function shopIconChoices() {
    return '<div class="shop-icon-picks">' + SHOP_ICONS.map(function (src, i) {
      return '<button type="button" class="emoji-pick shop-icon-pick" data-emoji="' + src +
        '" title="商品图标 ' + (i + 1) + '"><img src="' + src + '" alt="商品图标 ' + (i + 1) + '" /></button>';
    }).join('') + '</div>';
  }

  function shopItemCardHTML(it, balance) {
    var poor = balance < it.price;
    return '<div class="shop-card">' +
      '<div class="shop-ico">' + shopIconHTML(it.icon) + '</div>' +
      '<div class="shop-info"><b>' + esc(it.name) + '</b><small>' + esc(it.note || '') + '</small></div>' +
      '<div class="shop-foot"><span class="shop-price">⭐ ' + it.price + ' 星币</span></div>' +
      '<button class="btn btn-primary btn-sm shop-buy" data-act="buy-item" data-id="' + it.id + '"' +
      (poor ? ' disabled' : '') + '>' +
      (poor ? '星币不足' : '兑换兑奖券 🎫') + '</button></div>';
  }

  // 预览改版：快乐超市 = 一张超市场景背景 + 左右两块牌子。
  // 点左牌子从左上滑出「商品列表」，点右牌子从右上滑出「兑换券」；
  // 两个抽屉互斥，且都只占画面两侧，中间人物区域始终留空。
  var shopDrawerOpen = ''; // '' | 'products' | 'vouchers'

  // v1.69.19：抽屉里的列表所有端统一整列铺开，鼠标滚轮 / 触摸上下滚动到底。
  // 不出现换页控件，也不显示滚动条（.shop-drawer-body 已隐藏滚动条但保留 overflow-y:auto）。
  // 之前只有平板 / APK（isTabletLike）走整列，电脑端超出 6 件/4 张才显示换页控件。
  function shopProductListHTML(parentMode) {
    var shop = shopData();
    var child = activeChild();
    var flat = true;
    var pg = flat ? { page: 1, pages: 1, items: shop.items } : pagedSlice('shopDrawer', shop.items, 6);
    return shop.items.length
      ? '<div class="shop-row-list">' + pg.items.map(function (it) {
          var poor = child.stars < Number(it.price);
          var acts = parentMode
            ? '<button type="button" class="sr-act sr-edit" data-act="edit-shop" data-id="' + esc(it.id) + '" title="编辑" aria-label="编辑"></button>' +
              '<button type="button" class="sr-act sr-delete" data-act="delete-shop" data-id="' + esc(it.id) + '" title="删除" aria-label="删除"></button>'
            : '<button type="button" class="sr-act sr-redeem' + (poor ? ' is-poor' : '') + '" data-act="buy-item" data-id="' + esc(it.id) + '"' +
              (poor ? ' title="星币不足"' : ' title="兑换"') + ' aria-label="兑换"></button>';
          // v1.75.0：星币不足时不再 disabled（否则点击无反应且无提示），
          // 由 buy-item 分支统一弹出「还差 N 颗星币」提示。
          return '<div class="shop-goods-row">' +
            '<div class="sr-name" title="' + esc(it.name) + '">' +
              shopIconHTML(it.icon, 'sr-icon') +
              '<span class="sr-text">' + esc(it.name) + '</span></div>' +
            '<div class="sr-price">⭐ ' + it.price + '</div>' +
            '<div class="sr-actions">' + acts + '</div>' +
          '</div>';
        }).join('') + '</div>' + (flat ? '' : pagerHTML('shopDrawer', pg.page, pg.pages, shop.items.length))
      : '<div class="empty-state">暂无商品</div>';
  }

  function shopVoucherListHTML(parentMode) {
    var child = activeChild();
    var list = vouchersOf(child.id).filter(function (v) { return v.status !== 'redeemed'; })
      .sort(function (a, b) { return b.at - a.at; });
    var flat = true;
    var pg = flat ? { page: 1, pages: 1, items: list } : pagedSlice('voucherDrawer', list, 4);
    return list.length
      ? '<div class="voucher-ticket-grid drawer-vouchers">' + pg.items.map(function (v) {
          return voucherTicketHTML(v, parentMode);
        }).join('') + '</div>' + (flat ? '' : pagerHTML('voucherDrawer', pg.page, pg.pages, list.length))
      : '<div class="empty-state">暂无兑换券</div>';
  }

  function shopStageHTML(parentMode) {
    var which = shopDrawerOpen;
    var pending = vouchersOf(activeChild().id).filter(function (v) { return v.status !== 'redeemed'; }).length;
    return '<div class="shop-stage-frame"><div class="shop-stage">' +
      '<div class="shop-stage-bg"></div>' +
      '<button type="button" class="shop-stage-hot shop-hot-products" data-act="shop-open-products" aria-label="商品列表" title="商品列表"></button>' +
      '<button type="button" class="shop-stage-hot shop-hot-vouchers" data-act="shop-open-vouchers" aria-label="兑换券" title="兑换券"></button>' +
      '<aside class="shop-drawer shop-drawer-products' + (which === 'products' ? ' open' : '') + '" data-drawer="products">' +
        '<div class="shop-drawer-head"><h3>商品列表</h3>' +
        (parentMode ? '<button type="button" class="btn btn-primary btn-sm shop-drawer-add" data-act="add-shop-modal">＋ ' +
          (isTabletLike() ? '新增' : '新增商品') + '</button>' : '') +
        '<button class="shop-drawer-close" data-act="shop-close-drawer" aria-label="收起">×</button></div>' +
        '<div class="shop-drawer-body">' + shopProductListHTML(parentMode) + '</div></aside>' +
      '<aside class="shop-drawer shop-drawer-vouchers' + (which === 'vouchers' ? ' open' : '') + '" data-drawer="vouchers">' +
        '<div class="shop-drawer-head"><h3>兑换券</h3><span class="pill">待核销 ' + pending + ' 张</span>' +
        '<button class="shop-drawer-close" data-act="shop-close-drawer" aria-label="收起">×</button></div>' +
        '<div class="shop-drawer-body">' + shopVoucherListHTML(parentMode) + '</div></aside>' +
      '</div></div>';
  }

  // 快乐超市舞台等比缩放：
  // - v1.75.0：设计基准改为背景图 scene-bg.jpg 的 16:9（1920×1080 → 1572×884），
  //   这样背景 cover 不裁切、人物/柜台显示完整，券类热区与背景里的牌子位置对齐，
  //   修复「背景展示不全导致兑换券点不到」。抽屉宽仍按此基准算 → 各档比例恒定。
  // - 家长端平板没有 childfit 整页缩放，舞台按可用空间 zoom 等比缩小并居中。
  // - 电脑端 / 孩子端（已有 childfit 整页缩放）保持铺满，不改。
  var SHOP_BASE_W = 1572, SHOP_BASE_H = 884;
  function fitShopDrawers() {
    var stage = document.querySelector('.shop-stage');
    if (!stage) return;
    // v1.82.0：抽屉打开时把两块透明热区压到抽屉下面（原来平板/APK 档是 z-index:4，
    // 比抽屉的 3 还高），否则手指落在抽屉里却被热区 button 接走，列表拖不动、到底拉不回。
    syncShopDrawerZ();
    var root = document.documentElement;
    var frame = stage.parentElement;
    // v1.76.0：APK 家长端此前被排除（!data-apk），舞台被 CSS 锁成 1572×954 且
    // frame 只有一屏宽 → 右侧兑换券牌子被裁到屏幕外点不到、背景人物下半身显示不全。
    // 现在家长端平板 / APK 统一走 16:9 设计基准 + 等比缩放居中（与孩子端效果一致）。
    var parentTablet = root.dataset.device === 'tablet' && ROLE === 'parent';
    if (parentTablet) {
      // 家长端平板没有 childfit 整页缩放：舞台固定设计尺寸 + transform scale 等比缩放。
      // frame 占位 = 缩放后的尺寸，避免 954px 原始高度撑破 grid 被裁。
      var host = frame ? frame.parentElement : null;
      var availW = host ? host.clientWidth : SHOP_BASE_W;
      var availH = host ? host.clientHeight : SHOP_BASE_H;
      var z = Math.min(availW / SHOP_BASE_W, availH / SHOP_BASE_H);
      // v1.81.0：不再封顶 1 倍。大平板（1920×1080 等）按可用空间等比放大铺满，
      // 兑换券 / 商品一起变大，舞台四周不再留一圈多余空白；小屏仍等比缩小。
      z = Math.max(0.35, Math.min(1.6, z));
      z = Math.round(z * 1000) / 1000;
      // 用 important 内联，压过 styles.css 里家长端平板锁死的 1572×954 旧基准
      stage.style.setProperty('width', SHOP_BASE_W + 'px', 'important');
      stage.style.setProperty('height', SHOP_BASE_H + 'px', 'important');
      stage.style.setProperty('min-height', SHOP_BASE_H + 'px', 'important');
      stage.style.setProperty('max-height', SHOP_BASE_H + 'px', 'important');
      // frame 占满可用空间，舞台在 frame 内用 translate + scale 精确居中
      var xShift = Math.max(0, (availW - SHOP_BASE_W * z) / 2);
      var yShift = Math.max(0, (availH - SHOP_BASE_H * z) / 2);
      stage.style.transform = 'translate(' + Math.round(xShift) + 'px,' + Math.round(yShift) + 'px) scale(' + z + ')';
      stage.style.transformOrigin = 'top left';
      if (frame) {
        frame.style.removeProperty('width');
        frame.style.removeProperty('height');
        frame.style.removeProperty('flex');
        frame.style.removeProperty('margin');
        frame.style.removeProperty('align-self');
        frame.style.removeProperty('justify-self');
      }
    } else {
      stage.style.removeProperty('width');
      stage.style.removeProperty('height');
      stage.style.removeProperty('transform');
      stage.style.removeProperty('transform-origin');
      if (frame) {
        frame.style.removeProperty('width');
        frame.style.removeProperty('height');
        frame.style.removeProperty('flex');
        frame.style.removeProperty('margin');
      }
    }
    // 家长端平板等比缩放：按固定设计基准算宽度（比例恒定）；
    // 电脑端 / 孩子端舞台铺满实际尺寸：按实测尺寸算（保持原有动态行为）。
    var w = parentTablet ? SHOP_BASE_W : stage.clientWidth;
    var h = parentTablet ? SHOP_BASE_H : stage.clientHeight;
    if (!w || !h) return;
    var iw = 1920, ih = 1080;
    var scale = Math.max(w / iw, h / ih);          // cover
    var cropX = (iw * scale - w) / 2;              // 左右各裁掉
    // v1.81.0：商品列表适当拉宽到右缘贴近人物挥起的右手（但不压到手），
    // 价格 / 兑换按钮回到背景图各自槽位后靠这份宽度舒展，不再被挤出模块。
    var leftEdge = 0.325 * iw * scale - cropX;    // 挥手右手左缘 → 舞台像素
    var rightEdge = 0.65 * iw * scale - cropX;     // 柜台手右缘 → 舞台像素
    var prod = document.querySelector('.shop-drawer-products');
    var vouch = document.querySelector('.shop-drawer-vouchers');
    if (prod) prod.style.width = Math.round(leftEdge - w * 0.016 - 2) + 'px';
    if (vouch) vouch.style.width = Math.round(w - rightEdge - w * 0.016 - 6) + 'px';
    fitShopNames();
  }

  /* v1.82.0：抽屉开关不走 render()，也要同步热区层级标记 */
  function syncShopDrawerZ() {
    var st = document.querySelector('.shop-stage');
    if (st) st.classList.toggle('drawer-open', !!st.querySelector('.shop-drawer.open'));
  }

  /* v1.81.0：孩子端超市商品名称——默认一行，只有一行宽到会「压到人物右手」
     （超出名称区可用宽）时才折成两行。先按单行量一遍自然宽度，放不下才加 .sr-two。
     #app 每次整树重绘，CSS 默认单行；重新渲染后需要再量一次。 */
  function fitShopNames() {
    if (ROLE !== 'child') return;
    var texts = document.querySelectorAll('.shop-goods-row .sr-text');
    for (var i = 0; i < texts.length; i++) {
      var t = texts[i];
      t.classList.remove('sr-two');
      var avail = t.clientWidth;
      if (avail > 0 && t.scrollWidth > avail + 1) t.classList.add('sr-two');
    }
  }

  /* v1.69.20：美好回忆背景板精确标记。
     直接给 .main-content / .child-content 铺图会被里面不透明的白色 .panel 盖住
     （只露出四周一圈细边）。这里在每次 render 后找到真正承载内容的那块板：
     有 .panel 外壳就标它，平板一次铺开没有外壳就标 .child-content 自己。
     只标一层，避免两层 cover 背景错位形成重影；比 :has / :scope 更兼容老 WebView。 */
  function markMemoryScene() {
    if (document.documentElement.getAttribute('data-view') !== 'memories') return;
    var host = document.querySelector('.main-content') || document.querySelector('.child-content');
    if (!host) return;
    var panel = null;
    for (var i = 0; i < host.children.length; i++) {
      if (host.children[i].classList && host.children[i].classList.contains('panel')) {
        panel = host.children[i]; break;
      }
    }
    (panel || host).classList.add('memory-scene');
  }

  /* ---------------- v1.84.0：美好回忆「背景钉死」= scene 自身单层背景 ----------------
     v1.82 把背景做成挂在 body 上的 fixed 独立层并用 JS 按 .memory-scene 矩形定位，
     两个致命缺陷（用户连续反馈「重叠 + 位置不对」）：
       ① 定位发生在 apkFixPanels / lockParentOverview 之前，量到的 scene 矩形还没落定
          （实测 fixed 层 [304,102,684,632] vs scene [268,102,720,644]，左偏 36px）；
       ② 该层挂在 #app 之外，而孩子端 #app 带 zoom 缩放，两套坐标系必然错位；
       ③ 同时画 ::before(cover) + ::after(contain) 两张同图，两种比例叠出重影。
     正解：背景画在 .memory-scene **自身**（单层 contain + 主色补边），不建任何额外层；
     scene 与其祖先在主内容区锁死不滚，唯一滚动容器是 .memory-grid —— scene 不滚，
     背景自然纹丝不动，照片在网格内部上下滚。CSS 用 data-memfixed 精确覆盖各档位。 */
  function ensureMemoryFixedBg() {
    var root = document.documentElement;
    var want = root.getAttribute('data-view') === 'memories' && (
      root.dataset.device === 'tablet' || root.getAttribute('data-apk') ||
      root.getAttribute('data-childfit') === '1' || root.getAttribute('data-tab') === '1');
    if (!want) {
      root.removeAttribute('data-memfixed');
      return;
    }
    root.setAttribute('data-memfixed', '1');
  }

  /* ---------------- v1.86.0：平板 / APK 美好回忆绝对定位布局 ----------------
     连续两版（v1.84 单层背景、v1.85 清伪元素）在平板真机仍然「背景重叠 + 拖不动」，
     真正原因是这些修复都依赖 data-apk（apkFixPanels 内联锁高）或旧伪元素层叠——而平板
     真机经云端热更新拿到过一份不带 apk-bootstrap.js 的 index.html，data-apk 丢失后
     apkFixPanels 整段不执行；同时历史 CSS 里多层 !important 规则互相压制，flex 高度链
     在 stage 高度被写成 auto 后整段失效，网格被内容撑高、外层 overflow:hidden 裁掉，
     于是既拖不动、背景又与裁切错位叠在一起。
     这里不再赌任何一条历史规则：
       · 背景只放一张 <img class="memory-bg">（绝对铺满场景、object-fit:contain，唯一一层）；
       · 场景 position:relative + overflow:hidden，标题留在常规流，阶段列表绝对定位到标题下方；
       · 阶段块、照片网格逐层绝对铺满（top/bottom 定高），网格是唯一滚动容器；
       · 全部写成内联 !important，任何 CSS 档位 / 伪元素 / flex 实现差异都影响不到。
     同时只需要「平板 / APK / childfit」这些稳定属性，不再依赖 data-memfixed。 */
  function memoryHeightMode() {
    var r = document.documentElement;
    return r.dataset.device === 'tablet' || r.dataset.tab === '1' ||
      r.getAttribute('data-apk') === '1' || r.dataset.childfit === '1';
  }
  function layoutMemoryScene() {
    var root = document.documentElement;
    if (root.getAttribute('data-view') !== 'memories' || !memoryHeightMode()) return;
    var scene = document.querySelector('.memory-scene');
    if (!scene) return;
    // 1) 主内容区 / 舞台锁死不滚
    var host = scene.parentElement;
    while (host && !(host.classList && (host.classList.contains('main-content') ||
        host.classList.contains('child-content')))) host = host.parentElement;
    if (host) {
      apkStyle(host, 'overflow', 'hidden');
      apkStyle(host, 'height', '100%');
      apkStyle(host, 'max-height', '100%');
    }
    apkStyle(scene, 'position', 'relative');
    apkStyle(scene, 'overflow', 'hidden');
    apkStyle(scene, 'height', '100%');
    apkStyle(scene, 'max-height', '100%');
    apkStyle(scene, 'display', 'block');
    apkStyle(scene, 'background-image', 'none');
    apkStyle(scene, 'background-color', '#e7c9a4');
    // 2) 唯一背景图：重复的 .memory-bg 只留第一张
    var bgs = scene.querySelectorAll ? scene.querySelectorAll('.memory-bg') : [];
    for (var bi = bgs.length - 1; bi >= 1; bi--) {
      if (bgs[bi].parentNode) bgs[bi].parentNode.removeChild(bgs[bi]);
    }
    var bg = bgs[0];
    if (!bg) {
      bg = document.createElement('img');
      bg.className = 'memory-bg';
      bg.alt = '';
      bg.setAttribute('aria-hidden', 'true');
      bg.draggable = false;
      bg.src = 'assets/scene/memory-bg.jpg';
      scene.insertBefore(bg, scene.firstChild);
    }
    apkStyle(bg, 'position', 'absolute');
    apkStyle(bg, 'left', '0'); apkStyle(bg, 'top', '0');
    apkStyle(bg, 'width', '100%'); apkStyle(bg, 'height', '100%');
    /* v1.87.0：contain 会在场景上下留出两条没被背景图覆盖的空白（平板 4:3 屏尤甚），
       改为 cover 等比铺满场景，只裁掉左右少量边缘，上下不再有空白条。 */
    apkStyle(bg, 'object-fit', 'cover');
    apkStyle(bg, 'object-position', 'center center');
    apkStyle(bg, 'pointer-events', 'none');
    apkStyle(bg, 'z-index', '0');
    // 3) 标题常规流；阶段列表绝对定位到标题下方，底部与场景内边距齐平
    var scs = null;
    try { scs = window.getComputedStyle(scene); } catch (e) { /* ignore */ }
    var padL = scs ? (parseFloat(scs.paddingLeft) || 0) : 0;
    var padR = scs ? (parseFloat(scs.paddingRight) || 0) : 0;
    var padB = scs ? (parseFloat(scs.paddingBottom) || 0) : 0;
    var padT = scs ? (parseFloat(scs.paddingTop) || 0) : 0;
    var head = scene.querySelector('.memory-head');
    var topPx = padT;
    if (head) {
      apkStyle(head, 'position', 'relative');
      apkStyle(head, 'z-index', '2');
      topPx = (head.offsetTop || 0) + (head.offsetHeight || 0) + 8;
    }
    var list = scene.querySelector('.grade-list');
    if (!list) return;
    apkStyle(list, 'position', 'absolute');
    apkStyle(list, 'left', padL + 'px');
    apkStyle(list, 'right', padR + 'px');
    apkStyle(list, 'top', topPx + 'px');
    apkStyle(list, 'bottom', padB + 'px');
    apkStyle(list, 'height', 'auto');
    apkStyle(list, 'margin', '0');
    apkStyle(list, 'padding', '0');
    apkStyle(list, 'overflow', 'hidden');
    apkStyle(list, 'display', 'block');
    apkStyle(list, 'z-index', '1');
    var block = list.querySelector('.grade-block');
    if (!block) return;
    apkStyle(block, 'position', 'absolute');
    apkStyle(block, 'left', '0'); apkStyle(block, 'right', '0');
    apkStyle(block, 'top', '0'); apkStyle(block, 'bottom', '0');
    apkStyle(block, 'height', 'auto');
    apkStyle(block, 'min-height', '0');
    apkStyle(block, 'margin', '0');
    apkStyle(block, 'overflow', 'hidden');
    apkStyle(block, 'display', 'block');
    var bcs = null;
    try { bcs = window.getComputedStyle(block); } catch (e2) { /* ignore */ }
    var bpL = bcs ? (parseFloat(bcs.paddingLeft) || 0) : 0;
    var bpR = bcs ? (parseFloat(bcs.paddingRight) || 0) : 0;
    var bpB = bcs ? (parseFloat(bcs.paddingBottom) || 0) : 0;
    var bpT = bcs ? (parseFloat(bcs.paddingTop) || 0) : 0;
    var grid = block.querySelector('.memory-grid');
    if (grid) {
      apkStyle(grid, 'position', 'absolute');
      apkStyle(grid, 'left', bpL + 'px');
      apkStyle(grid, 'right', bpR + 'px');
      apkStyle(grid, 'top', bpT + 'px');
      apkStyle(grid, 'bottom', bpB + 'px');
      apkStyle(grid, 'height', 'auto');
      apkStyle(grid, 'overflow-y', 'auto');
      apkStyle(grid, 'overflow-x', 'hidden');
      apkStyle(grid, 'touch-action', 'pan-y');
      apkStyle(grid, '-webkit-overflow-scrolling', 'touch');
      apkStyle(grid, 'overscroll-behavior', 'contain');
      apkStyle(grid, 'z-index', '1');
    }
  }
  function scheduleMemoryLayout() {
    layoutMemoryScene();
    var delays = [0, 60, 200, 600, 1200];
    for (var i = 0; i < delays.length; i++) {
      (function (d) {
        setTimeout(function () {
          if (document.documentElement.getAttribute('data-view') === 'memories') layoutMemoryScene();
        }, d);
      })(delays[i]);
    }
  }
  window.addEventListener('resize', function () {
    if (document.documentElement.getAttribute('data-view') === 'memories') layoutMemoryScene();
  });

  /* 家长端超市：APK 老 WebView 里 apkFixPanels 等历史兜底会给 .main-content 写
     overflow-y:auto / height:auto 的内联 !important（CSS 压不住内联），导致 884px
     设计高度的舞台撑出可滚区、背景被拖走。这里在布局修正全部跑完之后再内联锁一次，
     与 lockParentOverview() 同一套路：只有超市视图写，切视图后随旧节点自然消失。 */
  function lockShopBackground() {
    var root = document.documentElement;
    if (root.getAttribute('data-view') !== 'shop' || root.dataset.role !== 'parent' ||
        root.dataset.device !== 'tablet') return;
    var mc = document.querySelector('.parent-app.fit-screen .main-content');
    var frame = mc ? mc.querySelector('.shop-stage-frame') : null;
    if (!mc || !frame) return;
    apkStyle(mc, 'overflow', 'hidden');
    apkStyle(mc, 'height', '100%');
    apkStyle(mc, 'max-height', '100%');
    apkStyle(frame, 'height', '100%');
    apkStyle(frame, 'max-height', '100%');
    apkStyle(frame, 'min-height', '0');
    apkStyle(frame, 'overflow', 'hidden');
  }

  /* v1.69.21：把「场景背景板」精确打到各模块的承载元素上。
     和 markMemoryScene() 同一个理由：不能给 .main-content / .child-content 铺图
     （会被里面不透明的白色 .panel 盖住，只露一圈细边），也不能依赖 :has
     （老 Android WebView 不支持）。render() 整树重建后按 data-view 重打一次。
       任务模块  = 整块两栏容器铺一张图 + 两栏面板玻璃化
       打卡日历 / 五维数据 / 审核中心 = 各自那块 panel 铺自己的图
     孩子端首页(home) 与家长端总览(overview) 复用同一套 calendar/domain 面板，
     孩子端任务清单(daily) 与家长端任务管理(tasks) 各用自己的两栏容器。 */
  function markSceneBoards() {
    var view = document.documentElement.getAttribute('data-view');
    var host = document.querySelector('.main-content') || document.querySelector('.child-content');
    if (!host) return;
    function mark(sel, cls) {
      var list = host.querySelectorAll(sel);
      for (var i = 0; i < list.length; i++) {
        list[i].classList.add('scene-surface');
        list[i].classList.add(cls);
      }
    }
    function tag(el, cls) {
      if (!el) return;
      el.classList.add('scene-surface');
      el.classList.add(cls);
    }
    if (view === 'tasks' || view === 'daily') {
      mark('.task-columns, .task-list-columns', 'scene-tasks');
    } else if (view === 'overview' || view === 'home') {
      mark('.calendar-panel', 'scene-calendar');
      mark('.domain-panel', 'scene-domain');
    } else if (view === 'review') {
      for (var j = 0; j < host.children.length; j++) {
        var el = host.children[j];
        if (el.classList && el.classList.contains('panel')) {
          el.classList.add('scene-surface');
          el.classList.add('scene-review');
        }
      }
    } else if (view === 'settings' || view === 'me') {
      /* v1.69.22：我的设置两块面板各一张背景。
         家长端 / 电脑网页版孩子端：settingsGridHTML() 的 .settings-grid 下两块 .panel
           （外观设置 / 局域网同步与更新）；
         平板 / 手机 / APK 孩子端：childMeHTML() 的 .me-card + 两块 .me-panel
           （🔊 声音 / 同步与版本）。
         按 DOM 顺序映射：外观 / 个人信息 / 声音 → 图1，局域网同步 / 同步与版本 → 图2。
         用 children 遍历取 .panel，不用 :scope / :nth-child，兼容老 WebView。 */
      var grid = host.querySelector('.settings-grid');
      if (grid) {
        var gPanels = [];
        for (var g = 0; g < grid.children.length; g++) {
          if (grid.children[g].classList && grid.children[g].classList.contains('panel')) {
            gPanels.push(grid.children[g]);
          }
        }
        tag(gPanels[0], 'scene-appearance');
        tag(gPanels[1], 'scene-sync');
      }
      tag(host.querySelector('.me-card'), 'scene-appearance');
      var mePanels = host.querySelectorAll('.me-panel');
      tag(mePanels[0], 'scene-appearance');
      tag(mePanels[1], 'scene-sync');
    }
  }

  /* v1.69.20：星币转轮场景舞台适配。
     背景板按 cover 绘制，盘面/中心圆钮/点击热区必须跟着 cover 的缩放与裁切
     一起走，否则换档位后抠出的盘面会和背景里那个转轮错开。
     基准坐标取自 1920×1080 原图：盘心 (1355,425)、扇区盘 r=252、
     中心圆钮 r=62、外圈玻璃罩/灯带 r≈330。
     v1.69.21：用户要求「点击轮盘内部部分才旋转抽奖」——热区不再覆盖外圈
     玻璃罩 / 灯带 / 支架，只保留扇区盘内部（r=248，比 face 收 4px，保证落点
     一定在扇区盘上）。背景里转轮外的区域点击不再触发抽奖。 */
  var CHEST_BASE_W = 1920, CHEST_BASE_H = 1080;
  /* v1.69.28：严格按用户手画红圈拟合（上一轮 (1370,425)/R=270 仍对不上）。
     标注图 683x639 是原始 chest-bg.jpg 按 s=0.915 缩放后 (939,78) 起的 1:1 裁剪
     （全图模板匹配 mean diff 5.0），圆周投票得红圈 (332,317)/R=253；
     换算回 1920x1080 背景：圆心 (1389.1,431.7) / R=276.5，内部发光圆 R≈164。
     故取 CHEST_WHEEL (1389,432)/face=277，旋转层 chest-wheel-disc.png 为
     以该圆心抠出的 R=277 圆盘（中心 r=64 挖空给静止轮毂），
     chest-bg.jpg 把 R≤277 的静止盘面挖成柔和延展、红圈外（玻璃罩/灯带/灯泡/小孩）原样保留。
     旋转层、挖空区、红圈三者同心同半径，静态贴合 mean diff 0.12，
     圆形绕自身圆心转覆盖区域不变 → 无双圈、无月牙错位、边缘不与静止旧扇区错开。 */
  var CHEST_WHEEL = { cx: 1389, cy: 432, face: 277, hub: 62, hot: 254 };
  /* v1.69.20 回归修复：render() 里同步调用时，平板 / APK 的 flex 分配、#app 的
     zoom(--ui-scale)、字体缩放都还没落定：stage.clientWidth 可能是 0（面板横向塌成 0，
     整片空白），也可能是 zoom 生效前的旧尺寸（970×855），之后布局变成 750×666 却
     没人重算 —— 表现为热区宽高 0 点不到、或盘面叠到背景转轮外面。
     这里每次都按「当前」尺寸幂等重写，并在 render 后多排几次重算 + resize 兜底。 */
  function fitChestStage() {
    var stage = document.querySelector('.chest-stage');
    if (!stage) return false;
    var w = stage.clientWidth || stage.getBoundingClientRect().width;
    var h = stage.clientHeight || stage.getBoundingClientRect().height;
    if (!w || !h) return false;
    var scale = Math.max(w / CHEST_BASE_W, h / CHEST_BASE_H);
    var cropX = (CHEST_BASE_W * scale - w) / 2;
    var cropY = (CHEST_BASE_H * scale - h) / 2;
    var cx = CHEST_WHEEL.cx * scale - cropX;
    var cy = CHEST_WHEEL.cy * scale - cropY;
    function place(sel, r) {
      var el = stage.querySelector(sel);
      if (!el) return;
      var d = 2 * r * scale;
      el.style.left = (cx - r * scale) + 'px';
      el.style.top = (cy - r * scale) + 'px';
      el.style.width = d + 'px';
      el.style.height = d + 'px';
    }
    place('.cw-face', CHEST_WHEEL.face);
    place('.cw-hub', CHEST_WHEEL.hub);
    place('.cw-hot', CHEST_WHEEL.hot);
    return true;
  }
  function scheduleChestFit() {
    fitChestStage();
    var delays = [0, 40, 120, 300, 700, 1400];
    for (var i = 0; i < delays.length; i++) {
      (function (d) { setTimeout(function () { fitChestStage(); }, d); })(delays[i]);
    }
  }
  window.addEventListener('resize', function () { setTimeout(fitChestStage, 60); });
  window.addEventListener('orientationchange', function () { setTimeout(fitChestStage, 260); });

  // 兼容旧调用：以下两函数保留实现，但主入口已统一走 shopStageHTML。
  function childShopLikeParentHTML() {
    var child = activeChild();
    var shop = shopData();
    var itemPg = pagedSlice('childShopTable', shop.items, 9);
    return '<div class="shop-columns child-shop-columns shop-themed">' +
      '<section class="panel shop-product-panel"><div class="panel-head"><h2>🏪 上架商品</h2>' +
        '<span class="pill">共 ' + shop.items.length + ' 件商品</span></div>' +
        (shop.items.length
          ? '<table class="review-table"><thead><tr><th>商品</th><th>说明</th><th>价格</th><th>操作</th></tr></thead><tbody>' +
            itemPg.items.map(function (it) {
              var poor = child.stars < Number(it.price);
              return '<tr><td>' + shopIconHTML(it.icon, 'shop-icon-img tt-shop-icon') + ' <b>' + esc(it.name) + '</b></td><td>' + esc(it.note || '') + '</td>' +
                '<td>⭐ ' + it.price + '</td>' +
                '<td><div class="row-actions">' +
                '<button class="btn btn-primary btn-sm" data-act="buy-item" data-id="' + esc(it.id) + '"' +
                (poor ? ' disabled' : '') + '>' + (poor ? '星币不足' : '兑换 🎫') + '</button>' +
                '</div></td></tr>';
            }).join('') + '</tbody></table>' + pagerHTML('childShopTable', itemPg.page, itemPg.pages, shop.items.length)
          : '<div class="empty-state">暂无商品</div>') +
      '</section>' +
      childShopVoucherPanelHTML() +
    '</div>';
  }

  // 孩子端「我的兑换券」：与家长端兑换券同款换页版式，但只列当前孩子的券、不带核销按钮。
  function childShopVoucherPanelHTML() {
    var child = activeChild();
    var all = vouchersOf(child.id);
    var list = all.filter(function (v) { return v.status !== 'redeemed'; })
      .sort(function (a, b) { return b.at - a.at; });
    var usedCount = all.length - list.length;
    var pg = pagedSlice('childVoucherTable', list, 2);
    return '<section class="panel shop-record-panel child-shop-record">' +
      '<div class="panel-head"><h2>🎫 我的兑换券</h2>' +
        '<span class="pill">待核销 ' + list.length + ' 张</span></div>' +
      '<div class="shop-voucher-pages">' +
        (list.length
          ? '<div class="voucher-ticket-grid">' + pg.items.map(function (v) {
              return voucherTicketHTML(v, false);
            }).join('') + '</div>' + pagerHTML('childVoucherTable', pg.page, pg.pages, list.length)
          : '<div class="empty-state">暂无兑换券</div>') +
        (usedCount ? '<p class="list-total">另有 ' + usedCount + ' 张已核销奖券已收起。</p>' : '') +
      '</div></section>';
  }

  // v1.45.0：删掉「我的星币」与兑换记录，只保留可兑换商品 + 待核销兑奖券
  function childShopHTML() {
    return shopStageHTML(false);
  }

  // v1.45.0：原「奖品兑换核销」模块已并入快乐超市，右侧面板改为「兑换券」，
  // 只展示未核销的券；券上是票券样式并保留「核销奖券」按钮。
  function shopVoucherPanelHTML() {
    var all = voucherData().filter(function (v) { return v.status !== 'redeemed'; })
      .sort(function (a, b) { return b.at - a.at; });
    var cur = activeChild();
    // v1.69.8：家长端（电脑 + 平板）都只显示当前孩子的券，不同孩子的数据不混在一起。
    var pending = (ROLE === 'parent')
      ? all.filter(function (v) {
          // 兼容历史券：部分老券的 childId 还是占位 c1，按券面孩子名归属
          return v.childId === cur.id || v.childName === cur.name;
        })
      : all;
    // v1.69.9 家长端兑换券改为「一页 2 张 + 换页控件」翻页切换（当时去掉了旧的半透明蒙版）；
    // v1.69.10 按用户要求补回白色圆角底板（样式在 styles.css 的 .shop-record-plain），
    // 翻页逻辑不变。平板 / APK 档位继续用原来的滚动列表，一行都不改。
    var pureDesk = isPureDesktop() && ROLE === 'parent';
    var pg = pagedSlice('voucher', pending, pureDesk ? 2 : fitSize('voucher'));
    return '<section class="' + (pureDesk ? 'shop-record-panel shop-record-plain' : 'panel shop-record-panel') + '">' +
      '<div class="panel-head"><h2>🎫 兑换券</h2>' +
      '<span class="pill">待核销 ' + pending.length + ' 张</span></div>' +
      '<div class="' + (pureDesk ? 'shop-voucher-pages' : 'shop-voucher-scroll') + '">' +
        (pending.length
          ? '<div class="voucher-ticket-grid">' + pg.items.map(function (v) {
              return voucherTicketHTML(v, true);
            }).join('') + '</div>' + pagerHTML('voucher', pg.page, pg.pages, pending.length)
          : '<div class="empty-state">暂无待核销的兑换券</div>') +
      '</div></section>';
  }

  function parentShopHTML() {
    return shopStageHTML(true);
  }

  function shopFormHTML(it) {
    var editing = !!it;
    var v = it || { name: '', icon: SHOP_ICONS[0], price: 10, note: '' };
    return '<div class="modal-top"><h3 id="modalTitle">' +
      (editing ? '✏️ 编辑商品' : '🏪 新增商品') + '</h3>' +
      '<button class="modal-close" data-act="close">×</button></div>' +
      '<div class="modal-body"><div class="form-grid">' +
        '<div class="full"><label>商品名称</label><input id="shopName" type="text" maxlength="18" value="' +
          esc(v.name) + '" placeholder="例如：周末去游乐场" /></div>' +
        '<div><label>图标</label><input id="shopIcon" data-icon-input type="hidden" value="' +
          esc(v.icon) + '" />' + shopIconChoices() + '</div>' +
        '<div><label>价格（星币）</label><input id="shopPrice" type="number" min="1" max="999" value="' +
          v.price + '" /></div>' +
        '<div class="full"><label>一句话说明</label><input id="shopNote" type="text" maxlength="30" value="' +
          esc(v.note || '') + '" placeholder="写清楚兑换后能做什么" /></div>' +
      '</div></div>' +
      '<div class="modal-foot"><button class="btn btn-ghost" data-act="close">取消</button>' +
      '<button class="btn btn-primary" data-act="' + (editing ? 'save-shop-edit' : 'save-shop') + '"' +
      (editing ? ' data-id="' + v.id + '"' : '') + '>' +
      (editing ? '保存修改' : '上架商品') + '</button></div>';
  }

  function openAddShopModal() { openModal(shopFormHTML(null)); }

  function openEditShopModal(id) {
    var it = shopData().items.find(function (x) { return x.id === id; });
    if (it) openModal(shopFormHTML(it));
  }

  /* ---------------- 宝箱抽奖：家长端管理 + 孩子端开箱 ---------------- */

  function chestTierHTML(tier, editable) {
    var items = chestPool().filter(function (p) { return p.tier === tier.key; });
    var pct = tier.probability;
    return '<div class="chest-tier ct-' + tier.key + '">' +
      '<div class="ct-head"><span>' + tier.icon + ' ' + tier.label + '</span>' +
        '<small>抽中 ' + pct + '% · ' + items.length + ' 份</small></div>' +
      '<div class="ct-items">' + (items.length ? items.map(function (p) {
        return '<span class="prize-chip">' + p.icon + ' ' + esc(p.name) +
          (editable
            ? '<button type="button" class="prize-del" data-act="delete-prize" data-id="' + esc(p.id) +
              '" title="删除这份奖品" aria-label="删除 ' + esc(p.name) + '">×</button>'
            : '') + '</span>';
      }).join('') : '<span class="ct-empty">这一档还没有奖品</span>') + '</div>' +
      (editable
        ? '<button type="button" class="btn btn-ghost btn-sm ct-add" data-act="add-prize-modal" data-tier="' +
          tier.key + '">＋ 添加到' + tier.label + '</button>'
        : '') +
      '</div>';
  }

  function chestParentHTML() {
    // v1.69.20：整块换成游乐园场景背景板；档位设置收进左侧抽屉，默认不遮场景。
    return '<section class="panel chest-panel chest-scene-panel">' + chestStageHTML(true) + '</section>';
  }

  function childChestMiniHTML() {
    return '<div class="chest-mini" data-act="child-nav" data-section="chest">' +
      '<span class="cm-ico">🎡</span>' +
      '<div class="cm-main"><b>星币转轮</b></div>' +
      '<span class="cm-go">去抽奖 →</span></div>';
  }

  function childChestHTML() {
    // v1.69.20：孩子端同样换成游乐园场景背景板（无档位设置），全端版式统一。
    return '<section class="child-chest-panel chest-scene-panel">' + chestStageHTML(false) + '</section>';
  }

  function openAddPrizeModal(tier) {
    var want = tier || 'common';
    openModal(
      '<div class="modal-top"><h3 id="modalTitle">🎁 添加奖品</h3>' +
      '<button class="modal-close" data-act="close">×</button></div>' +
      '<div class="modal-body"><div class="form-grid">' +
        '<div><label>奖池档位</label><select id="prizeTier">' + CHEST_TIERS.map(function (t) {
          return '<option value="' + t.key + '"' + (t.key === want ? ' selected' : '') + '>' +
            t.icon + ' ' + t.label + '（' + t.probability + '%）</option>';
        }).join('') + '</select></div>' +
        '<div><label>图标</label><input id="prizeIcon" data-icon-input type="text" maxlength="4" value="🎁" />' +
          emojiRow(['🎁', '🍬', '🍦', '🎡', '🧸', '📖', '🎨', '⚽', '👑', '🌟']) + '</div>' +
        '<div class="full"><label>奖品名称</label><input id="prizeName" type="text" maxlength="18" ' +
          'placeholder="例如：周末去一次游乐场" /></div>' +
      '</div></div>' +
      '<div class="modal-foot"><button class="btn btn-primary" data-act="save-prize">添加奖品</button>' +
      '<button class="btn btn-ghost" data-act="close">取消</button></div>'
    );
  }

  /* ---------------- 兑奖券：票券样式 + 家长核销 ---------------- */

  function voucherSourceText(v) {
    var tier = v.tier ? chestTier(v.tier) : null;
    return (v.source === 'shop' ? '🏪 快乐超市兑换' : '🎡 星币转轮（历史奖品）' + (tier ? ' · ' + tier.label : ''));
  }

  // 票券：券面用 assets/voucher-card.webp（v1.52.0 新款式，已裁到票面、去掉印刷版「兑换时间」与水印），
  // 右栏从上到下是「快乐童年兑奖券」（印在图上）→ 商品名称 → 兑换时间（具体到分钟）。
  function voucherTicketHTML(v, canRedeem) {
    // v1.69.30：用户反馈「不必显示孩子名字」——券面不再渲染 .vt-owner。
    // 券已按当前孩子过滤（v1.69.8），孩子端 / 家长端看到的都是当前孩子自己的券，
    // 底部孩子名属于冗余信息，去掉后券面更干净、文字也不再压到底边。
    var prize = String(v.name || '奖品');
    return '<article class="voucher-ticket">' +
      '<div class="vt-face">' +
        '<div class="vt-icon">' + shopIconHTML(v.icon) + '</div>' +
        '<div class="vt-col">' +
          '<div class="vt-name' + (prize.length > 13 ? ' is-long' : '') + '">' + esc(prize) + '</div>' +
          '<div class="vt-time"><span>兑换时间</span><b>' + fmtFull(v.at) + '</b></div>' +
        '</div>' +
      '</div>' +
      (canRedeem
        ? '<button type="button" class="btn btn-primary vt-redeem" data-act="redeem-voucher" data-id="' + esc(v.id) + '">核销奖券</button>'
        // v1.76.0：全端删掉券下方那排「待家长核销」文字条（平板孩子端反馈）
        : '') +
    '</article>';
  }

  // 兑换时间要具体：2026-12-08 14:32
  function fmtFull(ts) {
    if (!ts) return '—';
    var d = new Date(ts);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  /* ---------------- parent view ---------------- */

  // 待审核数：与「审核中心」列表、成长总览统计卡口径一致——只算当前孩子，
  // 否则切换孩子后角标会和列表里能看到的条数对不上（例：两个孩子各 5 条会显示 10）。
  function pendingReviewTotal() {
    var id = activeChild() ? activeChild().id : null;
    var n = 0;
    (state.tasks || []).forEach(function (t) {
      if (t.status === 'pending' && (!id || t.childId === id)) n++;
    });
    (state.dailyReviews || []).forEach(function (r) {
      if (r.status === 'pending' && (!id || r.childId === id)) n++;
    });
    return n;
  }

  function badgeHTML(n) {
    if (!n) return '';
    return '<b class="dot-badge">' + (n > 99 ? '99+' : n) + '</b>';
  }

  function sidebarHTML() {
    var items = [
      { key: 'overview', ico: QI('overview'), label: '成长总览' },
      { key: 'tasks', ico: QI('tasks'), label: '任务管理' },
      { key: 'review', ico: QI('review'), label: '审核中心' },
      { key: 'shop', ico: QI('shop'), label: '快乐超市' },
      { key: 'chest', ico: QI('chest'), label: '星币转轮' },
      { key: 'memories', ico: QI('memories'), label: '美好回忆' }
    ];
    // v1.70.0：只有完整 APK / 新版页面加载了 popcorn.js 才显示入口。
    // 老 APK 若只热更新到新 app.js（index.html 不含 popcorn.js），不该出现空白入口。
    // 用 concat / splice 而非扩展运算符，兼容老 WebView。
    if (window.Popcorn) items.splice(6, 0, { key: 'popcorn', ico: QI('popcorn'), label: '学习乐园' });
    items.push({ key: 'settings', ico: QI('settings'), label: '我的设置' });
    // v1.69.26：角标只算当前孩子的待核销券，否则切换孩子后数字不刷新
    var pendingVouchers = pendingVoucherCount(activeChild() ? activeChild().id : null);
    var pendingReviews = pendingReviewTotal();
    return '<aside class="sidebar">' +
      '<div class="brand"><img class="logo-img" src="assets/logo.webp?v=1.65.0" alt="快乐童年 logo" />' +
      '<div><h2>快乐童年</h2></div></div>' +
      '<nav class="side-nav">' + items.map(function (item) {
        var dot = item.key === 'review' ? badgeHTML(pendingReviews)
          : (item.key === 'shop' ? badgeHTML(pendingVouchers) : '');
        // v1.69.26：角标移到按钮最右侧（不再浮在图标右上角）
        return '<button class="side-link' + (parentTab === item.key ? ' active' : '') +
          '" data-act="tab" data-tab="' + item.key + '"><span class="ico">' + item.ico + '</span>' +
          '<span>' + item.label + '</span>' + dot +
          '</button>';
      }).join('') + '</nav>' +
      '<div class="side-card"><h4>孩子专属主题</h4><div class="theme-dots">' +
        themeDotsHTML() + '</div>' +
        '<div class="sync-line sidebar-sync"><span class="dot' + (syncOnline ? '' : ' off') + '"></span>' +
        (syncOnline ? '局域网已连接' : '本机保存') + '</div>' +
        '<button class="btn btn-ghost btn-sm side-back" data-act="back-child">👶 返回孩子端</button></div>' +
      '</aside>';
  }

  function themeDotsHTML() {
    return THEME_KEYS.map(function (key) {
      return '<button class="theme-dot' + (activeTheme() === key ? ' active' : '') +
        '" style="background:linear-gradient(135deg,' + THEMES[key].primary + ',' + THEMES[key].primary2 + ')"' +
        ' data-theme="' + key + '" title="' + THEMES[key].name + '" aria-label="' + THEMES[key].name + '"></button>';
    }).join('');
  }

  // 新增/编辑孩子弹窗里的主题选择器：只选中，不立即改变当前页面配色
  function themePickHTML(selected) {
    var k = THEMES[selected] ? selected : 'blue';
    return THEME_KEYS.map(function (key) {
      return '<button type="button" class="theme-dot' + (k === key ? ' active' : '') +
        '" style="background:linear-gradient(135deg,' + THEMES[key].primary + ',' + THEMES[key].primary2 + ')"' +
        ' data-theme-pick="' + key + '" title="' + THEMES[key].name + '" aria-label="' + THEMES[key].name + '"></button>';
    }).join('');
  }

  // 星币综述：余额 / 本周获得 / 累计获得 / 已兑换
  // 关键口径：累计获得 = 账户实际到账总额 = 当前余额 + 已兑换花掉的。
  // 旧实现用「当前任务 stars × 历史 done 记录」反推，有两个致命问题：
  //   1) 种子数据预置的 12/1~12/4 打卡只是为了展示日历和五维经验，从未真正发过星币；
  //   2) 任务奖励一旦被家长编辑，历史 done 会按新奖励重算，数字凭空膨胀。
  // 结果就是「累计 42 - 已兑换 20 = 22」但余额只有 3 这种自相矛盾的展示。
  // 本周获得则取真实的审核通过记录（reviewedAt），不能用 done 记录时间代替。
  function starCoinStats(childId) {
    var weekAgo = Date.now() - 7 * 86400000;
    var spent = 0, week = 0;
    (shopData().orders || []).forEach(function (o) {
      if (o.childId === childId) spent += Number(o.price) || 0;
    });
    (state.dailyReviews || []).forEach(function (r) {
      if (r.childId !== childId || r.status !== 'done') return;
      if ((r.reviewedAt || r.at || 0) >= weekAgo) week += Number(r.stars) || 0;
    });
    (state.tasks || []).forEach(function (t) {
      if (t.childId !== childId || t.status !== 'done') return;
      if ((t.reviewedAt || t.submittedAt || 0) >= weekAgo) week += Number(t.stars) || 0;
    });
    var child = state.children.find(function (c) { return c.id === childId; }) || {};
    var balance = Number(child.stars) || 0;
    return { balance: balance, earned: balance + spent, week: week, spent: spent };
  }

  function statCardsHTML() {
    var pending = childTasks().filter(function (t) { return t.status === 'pending'; }).length +
      dailyReviewsOf(activeChild().id).filter(function (r) { return r.status === 'pending'; }).length;
    var coin = starCoinStats(activeChild().id);
    // 从左到右：待审核数 → 可用星币 → 连续打卡（与侧栏任务优先级一致）
    return '<div class="stats-grid">' +
      '<div class="stat-card stat-card-link" role="button" tabindex="0" data-act="tab" data-tab="review" title="点击进入审核中心">' +
        '<div class="sc-main"><div class="label">待审核任务</div>' +
          '<div class="value">' + pending + '<span class="sc-ico">⏳</span></div></div>' +
        '<div class="sc-side"><span class="sc-go">点击进入 →</span></div></div>' +
      '<div class="stat-card coin-card stat-card-link" role="button" tabindex="0" data-act="tab" data-tab="shop" title="点击进入快乐超市">' +
        // 主数字与孩子端一致，显示「可用余额」；累计/本周/已兑换作为明细放右侧
        '<div class="sc-main"><div class="label">可用星币</div>' +
          '<div class="value">' + coin.balance + '<span class="sc-ico">⭐</span></div></div>' +
        '<div class="sc-side">' +
          '<span>📈 累计获得 <b>' + coin.earned + '</b></span>' +
          '<span>✨ 本周 <b>+' + coin.week + '</b></span>' +
          '<span>🛍️ 已兑换 <b>' + coin.spent + '</b></span>' +
        '</div></div>' +
      '<div class="stat-card stat-card-link" role="button" tabindex="0" data-act="tab" data-tab="chest" title="点击进入星币转轮">' +
        '<div class="sc-main"><div class="label">连续打卡</div>' +
          '<div class="value">' + dailyStreak(activeChild().id) + '<span class="sc-ico">🔥</span></div></div>' +
        '<div class="sc-side"><span>🎟️ 转轮 <b>' + chestAvailable(activeChild().id) + '</b> 次</span>' +
          '<span class="sc-go">去抽奖 →</span></div></div>' +
      '</div>';
  }

  /* ---------------- 打卡日历（单月 · 左右切换 · 可补签） ---------------- */

  function isoOf(y, m, d) { return y + '-' + pad2(m + 1) + '-' + pad2(d); }

  // 日历当前查看的月份默认是本月；切换只影响展示，不改动共享数据
  function calCursorMonth() {
    if (!calCursor) {
      var now = new Date();
      calCursor = { y: now.getFullYear(), m: now.getMonth() };
    }
    return calCursor;
  }

  function shiftCalendar(delta) {
    var c = calCursorMonth();
    var d = new Date(c.y, c.m + delta, 1);
    calCursor = { y: d.getFullYear(), m: d.getMonth() };
    render();
  }

  function resetCalendar() {
    var now = new Date();
    calCursor = { y: now.getFullYear(), m: now.getMonth() };
    render();
  }

  function makeupsOf(childId) {
    state.makeups = state.makeups || {};
    if (!state.makeups[childId] || typeof state.makeups[childId] !== 'object') state.makeups[childId] = {};
    return state.makeups[childId];
  }

  function checkinDayStats(childId, iso) {
    // 只统计「那一天已经生效」的任务，历史格子不会被后来新增的任务拖成部分完成
    var tasks = dailyTasksForDate(childId, iso);
    // v1.69.13：补签日必须与连续打卡同口径。
    // dailyCheckedOn / dailyStreak 把 state.makeups 里的日子算作「已打卡」，
    // 但日历以前只看 dailyTasks.done，于是出现「连续打卡 7 天、日历全白」：
    // 某孩子的补签记录是别的设备同步过来的，任务明细被重建/合并后 done 全空，
    // dailyTasksForDate 又因缺 since 对历史日返回 0 项，格子一律判成 none。
    // 补签记录本身就是独立的打卡凭据，不能依赖任务明细是否还在。
    var mk = state.makeups && state.makeups[childId];
    var rec = mk && mk[iso];
    var madeUp = !!rec;
    // v1.69.26：补签明细（ids）也是完成凭据；只补 1 项不能再被当成「全部完成」。
    // 历史日按 since 过滤后可能只剩 0~1 项，用当天全部启用的每日任务做分母，
    // 才能把「5 项里补了 1 项」正确判成部分完成。
    var ids = (rec && Object.prototype.toString.call(rec.ids) === '[object Array]') ? rec.ids : null;
    var done = tasks.filter(function (t) {
      return dailyDoneAt(t, iso) || (ids && ids.indexOf(t.id) >= 0);
    }).length;
    var total = tasks.length;
    if (madeUp) {
      /* v1.69.29：补签日不再依赖 dailyTasksForDate() 的 since 过滤。
         dailyStartKey() 会回退到 t.done 的最早日期，而补签保存正好会往 t.done
         写 mkDate —— 分母/分子会随写入时机抖动，真机上表现为「保存后首帧仍是
         部分完成色，切回来才显示全部完成」。现在补签日统一以补签弹窗列出的
         「全部启用任务」为分母、以 ids 与 t.done 的并集为分子，判定完全稳定。 */
      var active = dailyActiveOf(childId);
      total = active.length || 1;
      var doneSet = {}, activeIds = {};
      active.forEach(function (t) { activeIds[t.id] = 1; });
      (ids || []).forEach(function (tid) { doneSet[tid] = 1; });
      active.forEach(function (t) { if (dailyDoneAt(t, iso)) doneSet[t.id] = 1; });
      done = Object.keys(doneSet).filter(function (tid) { return activeIds[tid]; }).length;
      if (done > total) done = total;
    }
    return {
      total: total, done: done,
      full: total > 0 && done >= total,
      part: done > 0 && done < total,
      madeUp: madeUp
    };
  }

  // readonly=true 用于孩子端：只展示打卡情况，不提供补签入口
  function calGridHTML(y, m, child, today, makeups, readonly) {
    var firstWeekday = new Date(y, m, 1).getDay();
    var days = new Date(y, m + 1, 0).getDate();
    var week = ['日', '一', '二', '三', '四', '五', '六'];
    var blanks = '';
    for (var b = 0; b < firstWeekday; b++) blanks += '<span class="cal-blank"></span>';
    var cells = '';
    for (var d = 1; d <= days; d++) {
      var iso = isoOf(y, m, d);
      var s = checkinDayStats(child.id, iso);
      var future = iso > today;
      // v1.69.26：补签日按实际完成比例着色——只补 1 项显示「部分完成」，
      // 不再无条件套用与 full 相同的实色（用户反馈 1/2/3 号误显示全部完成）。
      var cls = future ? 'future'
        : (s.full ? 'full' : ((s.part || s.madeUp) ? 'part' : 'none'));
      if (iso === today) cls += ' today';
      var tip = iso + ' · 已完成 ' + s.done + '/' + s.total + ' 项';
      // 只有真正全部完成才打 ✓，部分完成显示中点，避免误导
      var inner = '<span class="cal-num">' + d + '</span>' +
        ((s.done > 0 || s.madeUp) && !future
          ? '<span class="cal-tick">' + (s.full ? '✓' : '·') + '</span>' : '');
      if (readonly) {
        cells += '<span class="cal-day ' + cls + '" title="' + tip + '">' + inner + '</span>';
      } else {
        cells += '<button type="button" class="cal-day ' + cls + '" data-act="cal-day" data-date="' + iso + '"' +
          (future ? ' disabled' : '') + ' title="' + tip + '">' + inner + '</button>';
      }
    }
    return '<div class="cal-week">' + week.map(function (w) { return '<span>' + w + '</span>'; }).join('') + '</div>' +
      '<div class="cal-grid">' + blanks + cells + '</div>';
  }

  function checkinCalendarHTML(opts) {
    var readonly = !!(opts && opts.readonly);
    var child = activeChild();
    var cur = calCursorMonth();
    var y = cur.y, m = cur.m;
    var now = new Date();
    var isCurrent = (y === now.getFullYear() && m === now.getMonth());
    var today = todayISO();
    var makeups = makeupsOf(child.id);
    // v1.69.14：取消「已补签」图例；补签日按完成态着色即可，不再单独标注。
    var legend = '<div class="cal-legend"><span><i class="lg-full"></i>全部完成</span>' +
      '<span><i class="lg-part"></i>部分完成</span><span><i class="lg-none"></i>未打卡</span>' +
      '<span><i class="lg-today"></i>今天</span></div>';
    return '<section class="panel calendar-panel' + (readonly ? ' calendar-readonly' : '') + '">' +
      '<div class="panel-head cal-head"><h2>🗓️ 打卡日历</h2>' +
        '<div class="cal-nav">' +
          '<button type="button" class="cal-arrow" data-act="cal-prev" title="上个月" aria-label="上个月">‹</button>' +
          '<b class="cal-now">' + y + '年' + (m + 1) + '月' + (isCurrent ? ' · 本月' : '') + '</b>' +
          '<button type="button" class="cal-arrow" data-act="cal-next" title="下个月" aria-label="下个月">›</button>' +
          (isCurrent ? '' : '<button type="button" class="btn btn-ghost btn-sm cal-today-btn" data-act="cal-today">回到本月</button>') +
        '</div></div>' +
      '<div class="cal-single">' + calGridHTML(y, m, child, today, makeups, readonly) + '</div>' + legend +
      '</section>';
  }

  /* ---------------- 孩子五维数据（总览右侧，跟随顶部头像全局切换） ---------------- */

  function domainBoardHTML() {
    var child = activeChild();
    if (!child) return '';
    var stats = domainExpAll(child.id);
    var rows = stats.map(function (s) {
      var left = Math.max(0, s.need - s.into);
      return '<div class="dsw-row" title="' + s.label + '：累计 ' + s.exp + ' 经验，离 Lv.' +
          (s.level + 1) + ' 还需 ' + left + ' 经验">' +
        '<span class="dsw-tag" title="' + s.label + '">' + domainImgHTML(s) + '</span>' +
        '<span class="dsw-label">' + s.label + '</span>' +
        '<b class="dsw-val">' + s.exp + '<small>经验</small></b>' +
        '<span class="dsw-lv">Lv.' + s.level + '</span>' +
        '<div class="dsw-meter"><span class="dsw-track"><i style="width:' + s.progress + '%"></i></span>' +
          '<small>还需 <b>' + left + '</b> 经验</small></div></div>';
    }).join('');
    return '<section class="panel domain-panel">' +
      '<div class="panel-head domain-head"><h2>📊 五维数据</h2></div>' +
      '<div class="dsw-fit"><div class="dsw">' +
        '<div class="dsw-radar">' + radarSVG(stats, 'tight') + '</div>' +
        '<div class="dsw-list">' + rows + '</div>' +
      '</div></div>' +
      '</section>';
  }

  function openMakeupModal(iso) {
    var child = activeChild();
    var tasks = dailyActiveOf(child.id);
    // v1.69.14：补签勾选明细单独持久化，重新打开弹窗时按任务明细回显，
    // 不再只依赖 t.done（局域网合并可能把它覆盖成旧快照，表现为「勾选项消失」）。
    var mkRec = (state.makeups && state.makeups[child.id] && state.makeups[child.id][iso]) || null;
    var picked = (mkRec && mkRec.ids && mkRec.ids.length) ? mkRec.ids : null;
    var body = tasks.length
      ? tasks.map(function (t) {
          var done = dailyDoneAt(t, iso) || (picked ? picked.indexOf(t.id) >= 0 : false);
          return '<label class="makeup-item"><input type="checkbox" data-makeup-id="' + esc(t.id) + '"' + (done ? ' checked' : '') + ' />' +
            '<span class="makeup-ico">' + t.icon + '</span><span class="makeup-name">' + esc(t.title) + '</span>' +
            '<span class="makeup-star">+' + t.stars + ' ⭐</span></label>';
        }).join('')
      : '<p>暂无每日任务</p>';
    var shortDate = iso.slice(0, 4) + '/' + iso.slice(5, 7) + '/' + iso.slice(8, 10);
    openModal(
      '<div class="modal-top makeup-top"><h3 id="modalTitle">📅 补签 · ' + shortDate + '</h3>' +
      '<button class="modal-close" data-act="close">×</button></div>' +
      '<div class="modal-body"><div class="makeup-list">' + body + '</div></div>' +
      '<div class="modal-foot"><button class="btn btn-ghost" data-act="close">取消</button>' +
      (tasks.length ? '<button class="btn btn-primary" data-act="save-makeup" data-date="' + iso +
        '" data-child="' + esc(child.id) + '">保存补签</button>' : '') + '</div>'
    );
  }

  // ---------- 列表分页（右下角页码 + 跳转） ----------
  function pagedSlice(kind, list, size) {
    var pages = Math.max(1, Math.ceil(list.length / size));
    var page = Math.min(Math.max(1, pageState[kind] || 1), pages);
    pageState[kind] = page;
    return { page: page, pages: pages, items: list.slice((page - 1) * size, page * size) };
  }

  // 右下角紧凑翻页：一屏放不下时才出现，不占列表高度。
  // 电视 / 遥控器场景：点页码开「快速跳页」宫格一次直达任意页；大屏额外给首尾页按钮；
  // 方向键、PgUp/PgDn、Home/End 可全局翻页，焦点不必落在按钮上。
  function pagerHTML(kind, page, pages, total) {
    if (pages <= 1) return '';
    return '<div class="fit-pager" data-pager="' + kind + '" data-page="' + page + '" data-pages="' + pages + '" data-total="' + total + '">' +
      '<span class="fp-total">共 ' + total + ' 条</span>' +
      '<button type="button" class="pg pg-edge" data-act="page" data-list="' + kind + '" data-page="1"' +
        (page <= 1 ? ' disabled' : '') + ' aria-label="首页" title="首页">«</button>' +
      '<button type="button" class="pg" data-act="page" data-list="' + kind + '" data-page="' + (page - 1) +
        '"' + (page <= 1 ? ' disabled' : '') + ' aria-label="上一页">‹</button>' +
      '<button type="button" class="pg-current" data-act="page-picker" data-list="' + kind +
        '" data-page="' + page + '" data-pages="' + pages + '" aria-label="快速跳页，当前第 ' + page +
        ' 页，共 ' + pages + ' 页" title="点这里快速跳到任意页">' + page + ' / ' + pages + '</button>' +
      '<button type="button" class="pg" data-act="page" data-list="' + kind + '" data-page="' + (page + 1) +
        '"' + (page >= pages ? ' disabled' : '') + ' aria-label="下一页">›</button>' +
      '<button type="button" class="pg pg-edge" data-act="page" data-list="' + kind + '" data-page="' + pages +
        '"' + (page >= pages ? ' disabled' : '') + ' aria-label="末页" title="末页">»</button>' +
      '</div>';
  }

  // 快速跳页宫格：页数很多时只显示当前页附近的一段，配合首尾页按钮跨段
  function openPagePicker(kind, page, pages) {
    var MAX = 24, from = 1, to = pages;
    if (pages > MAX) {
      from = Math.max(1, Math.min(page - Math.floor(MAX / 2), pages - MAX + 1));
      to = from + MAX - 1;
    }
    var nums = '';
    for (var i = from; i <= to; i++) {
      nums += '<button type="button" class="pg-pick' + (i === page ? ' active' : '') +
        '" data-act="page" data-list="' + kind + '" data-page="' + i + '">' + i + '</button>';
    }
    openModal(
      '<div class="modal-top"><h3 id="modalTitle">⚡ 快速跳页</h3>' +
      '<button class="modal-close" data-act="close">×</button></div>' +
      '<div class="modal-body">' +
        '<div class="page-grid">' + nums + '</div>' +
      '</div>' +
      '<div class="modal-foot">' +
        '<button class="btn btn-ghost btn-sm" data-act="page" data-list="' + kind + '" data-page="1">« 首页</button>' +
        '<button class="btn btn-ghost btn-sm" data-act="page" data-list="' + kind + '" data-page="' + pages + '">末页 »</button>' +
        '<button class="btn btn-primary btn-sm" data-act="close">关闭</button>' +
      '</div>'
    );
  }

  // 当前页面第一个分页器（键盘翻页作用于主列表；一页多列表时以靠前的为准）
  function activePager() {
    var el = document.querySelector('.fit-pager[data-pager]');
    if (!el) return null;
    return {
      list: el.dataset.pager,
      page: Number(el.dataset.page) || 1,
      pages: Number(el.dataset.pages) || 1
    };
  }

  // 统一翻页入口：pageState 由 pagedSlice() 再次夹到合法范围，故这里只需保证正数
  function gotoPage(list, target) {
    pageState[list] = Math.max(1, target);
    closeModal();
    render();
  }

  // v1.76.0：积分日志——只显示「当前选中孩子」的星币流水，切换孩子即更新。
  // 按反馈去掉带头像/孩子名字的蒙版条，笔数放到筛选行（与 4 个 tab 一起固定）；
  // 表头固定、内容区可上下滚动，标题只显示笔数。
  var LEDGER_KIND_LABEL = {
    task: '特殊任务奖励', review: '每日打卡奖励', makeup: '家长补签',
    shop: '快乐超市兑换', spin: '星币转轮', undo: '取消打卡', other: '其他调整'
  };
  function ledgerRowsOfCurrentChild() {
    var child = activeChild();
    var cid = child ? child.id : '';
    return (state.ledger || []).filter(function (e) { return e && e.childId === cid; })
      .sort(function (a, b) { return (Number(b.at) || 0) - (Number(a.at) || 0); });
  }
  function ledgerPanelHTML() {
    var mine = ledgerRowsOfCurrentChild();
    if (!mine.length) return '<div class="empty-state">这位孩子还没有积分记录。审核通过、兑换商品、转轮中奖后，星币增减会自动记在这里。</div>';
    var rows = mine.map(function (e) {
      var d = Number(e.delta) || 0;
      var positive = d >= 0;
      return '<tr><td>' + fmt(e.at) + '</td>' +
        '<td>' + esc(LEDGER_KIND_LABEL[e.kind] || LEDGER_KIND_LABEL.other) + '</td>' +
        '<td><b class="' + (positive ? 'rw-coin' : 'rw-exp') + '">' + (positive ? '+' : '') + d + '</b></td></tr>';
    }).join('');
    /* v1.77.0：表体包进 .review-scroll —— 唯一可滚容器（无滚动条、鼠标按住上下拖拽），
       表头 thead 粘在容器顶部固定不动，4 个 tab 在面板顶部固定不动（背景板也不动）。 */
    return '<div class="ledger-scroll review-scroll"><table class="review-table ledger-table">' +
      '<thead><tr><th>时间</th><th>收支原因</th><th>星币变动</th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table></div>';
  }

  // 审核中心统一列表：特殊任务 + 孩子端每日任务打卡，都带星币与经验字段
  function reviewTableHTML() {
    var rows = [];
    if (parentFilter !== 'daily') {
      childTasks().forEach(function (t) {
        if (parentFilter === 'all') { if (t.status === 'todo') return; }
        else if (t.status !== parentFilter) return;
        rows.push({
          kind: 'special', id: t.id, title: t.title, category: t.category,
          submittedAt: t.submittedAt, proofText: t.proofText,
          stars: t.stars, exp: Number(t.exp) || Number(t.stars) || 0,
          status: t.status, note: t.note
        });
      });
    }
    (state.dailyReviews || []).forEach(function (r) {
      if (r.childId !== activeChild().id) return;
      if (parentFilter === 'all' || parentFilter === 'daily' || r.status === parentFilter) {
        rows.push({
          kind: 'daily', id: r.id, title: r.title,
          category: '每日任务 · ' + (r.domain || '德') + '育',
          date: r.date, submittedAt: r.at, proofText: r.proofText,
          stars: r.stars, exp: r.exp, status: r.status, note: r.note
        });
      }
    });
    rows.sort(function (x, y) { return (y.submittedAt || 0) - (x.submittedAt || 0); });
    if (!rows.length) return ''; // v1.69.8：用户要求删除这行空态提示
    var labels = { pending: '待审核', done: '已通过', rejected: '已驳回' };
    /* v1.81.0：待审核 / 已通过 / 已驳回 不再分页（点「已通过」不再出现 1/4 翻页切换），
       全部行一次铺进 .review-scroll：隐藏滚动条、按住上下拖拽滚动，
       表头 thead sticky 固定，4 个 tab 固定在面板顶部。 */
    return '<div class="review-scroll"><table class="review-table review-main"><thead><tr><th>孩子 / 任务</th><th>提交时间</th><th>打卡说明</th>' +
      '<th>星币</th><th>经验</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
      rows.map(function (t) {
        var isDaily = t.kind === 'daily';
        return '<tr><td><div class="child-cell">' + childAvatarHTML(activeChild(), 'avatar') +
          '<div><b>' + (isDaily ? '📅 ' : '') + esc(t.title) + '</b><br>' +
          '<small style="color:var(--ink-soft)">' + esc(activeChild().name) + ' · ' + esc(t.category) + '</small></div></div></td>' +
          '<td>' + fmt(t.submittedAt) + '</td>' +
          '<td>' + esc(t.proofText || '—') + (isDaily && t.date ? '<small class="tt-note">' + esc(t.date) + '</small>' : '') + '</td>' +
          '<td><b class="rw-coin">⭐ +' + t.stars + '</b></td>' +
          '<td><b class="rw-exp">经验 +' + t.exp + '</b></td>' +
          '<td><span class="status ' + t.status + '">' + labels[t.status] + '</span></td>' +
          '<td><div class="row-actions">' +
          (t.status === 'pending'
            ? '<button class="btn btn-primary btn-sm" data-act="approve-review" data-kind="' + t.kind +
                '" data-id="' + t.id + '">通过</button>' +
              '<button class="btn btn-danger btn-sm" data-act="open-review" data-kind="' + t.kind +
                '" data-id="' + t.id + '">驳回</button>'
            : '<button class="btn btn-ghost btn-sm" data-act="open-review" data-kind="' + t.kind +
                '" data-id="' + t.id + '">查看详情</button>') +
          '</div></td></tr>';
      }).join('') + '</tbody></table></div>';
  }

  // 每日打卡审核详情
  function openDailyReview(reviewId) {
    var r = (state.dailyReviews || []).find(function (x) { return x.id === reviewId; });
    if (!r) return;
    var child = state.children.find(function (c) { return c.id === r.childId; }) || activeChild();
    openModal(
      '<div class="modal-top"><h3 id="modalTitle">📅 审核 · 每日打卡</h3>' +
      '<button class="modal-close" data-act="close">×</button></div>' +
      '<div class="modal-body">' +
        '<div class="big-emoji">📅</div>' +
        '<div class="proof">提交人：' + esc(child.name) + ' · 打卡日期 ' + esc(r.date) + ' · ' + fmt(r.at) +
          ' · 星币 +' + r.stars + ' · 经验 +' + r.exp + '</div>' +
        '<h4>每日任务</h4><p>' + esc(r.title) + '（' + esc(r.domain || '德') + '育维度）</p>' +
        '<h4>孩子打卡说明</h4><p>' + esc(r.proofText || '孩子已完成打卡，请确认。') + '</p>' +
        (r.note ? '<h4>上次留言</h4><p>' + esc(r.note) + '</p>' : '') +
        (r.status === 'pending'
          ? '<h4>审核留言（驳回时填写）</h4><textarea id="reviewNote" placeholder="写下鼓励和改进建议，孩子会看到哦～"></textarea>'
          : '') +
      '</div>' +
      '<div class="modal-foot">' +
        (r.status === 'pending'
          ? '<button class="btn btn-primary" data-act="approve-review" data-kind="daily" data-id="' + r.id + '">通过 ✅</button>' +
            '<button class="btn btn-danger" data-act="reject-daily-review" data-id="' + r.id + '">驳回</button>'
          : '') +
        '<button class="btn btn-ghost" data-act="close">关闭</button></div>'
    );
  }

  function approveSpecialTask(taskId) {
    var approved = state.tasks.find(function (item) { return item.id === taskId; });
    if (!approved) return;
    approved.status = 'done';
    approved._u = Date.now();
    approved.reviewedAt = Date.now();
    approved.note = '';
    var owner = state.children.find(function (c) { return c.id === approved.childId; }) || activeChild();
    owner.stars += approved.stars;
    pushLedger(owner, approved.stars, 'task');
    addLog(owner.name + ' · 审核通过：' + approved.title + '，奖励 ' + approved.stars + ' 颗星');
    closeModal();
    persist();
    resultModal('审核完成', '🎉', '已通过「' + approved.title + '」，' + approved.stars +
      ' 颗星星已同步到孩子端。');
  }

  function approveDailyReview(reviewId) {
    var r = (state.dailyReviews || []).find(function (x) { return x.id === reviewId; });
    if (!r || r.status !== 'pending') return;
    var task = (state.dailyTasks || []).find(function (t) { return t.id === r.taskId; });
    r.status = 'done';
    r._u = Date.now();
    r.reviewedAt = Date.now();
    if (task) { task.done = task.done || {}; task.done[r.date] = Date.now(); }
    var owner = state.children.find(function (c) { return c.id === r.childId; }) || activeChild();
    owner.stars += r.stars;
    pushLedger(owner, r.stars, 'review');
    addLog(owner.name + ' · 每日打卡审核通过：' + r.title + '，星币 +' + r.stars + '、经验 +' + r.exp);
    closeModal();
    persist();
    resultModal('审核完成', '🎉', '已通过「' + r.title + '」的今日打卡，星币 +' + r.stars +
      '、经验 +' + r.exp + ' 已同步。');
  }

  function dailyOverviewHTML() {
    return '<section class="panel"><div class="panel-head"><h2>📅 今日每日任务</h2>' +
      '<button class="btn btn-ghost btn-sm" data-act="tab" data-tab="tasks">去任务管理 →</button></div>' +
      '<div class="daily-overview">' + state.children.map(function (c) {
        var s = dailyDayStats(c.id, 0);
        return '<div class="daily-ov-card"><div class="daily-ov-top"><span class="avatar">' + c.avatar + '</span>' +
          '<b>' + esc(c.name) + '</b><span>' + s.done + ' / ' + s.total + ' 项</span></div>' +
          '<div class="ov-track"><i style="width:' + s.rate + '%"></i></div>' +
          '<small>完成率 ' + s.rate + '% · 连续 ' + dailyStreak(c.id) + ' 天' +
            (dailyReviewsOf(c.id).filter(function (r) { return r.status === 'pending'; }).length
              ? ' · 待审核 ' + dailyReviewsOf(c.id).filter(function (r) { return r.status === 'pending'; }).length + ' 项'
              : '') + '</small></div>';
      }).join('') + '</div></section>';
  }

  function dailyTableHTML(childId) {
    var list = dailyTasksOf(childId);
    var key = dayKey();
    if (!list.length) return '<div class="empty-state">暂无每日任务</div>';
    var pg = pagedSlice('daily', list, fitSize('daily'));
    /* v1.69.31：末列原 104px 装不下「改 / 停 / 删」三颗 31px 按钮 + 间距，
       按钮会溢出 td 6px，浅色蒙板就包不住最后的「删」字。加宽到 124px。 */
    return '<table class="review-table task-table daily-task-table"><colgroup><col style="width:48px" /><col />' +
      '<col style="width:56px" /><col style="width:60px" /><col style="width:80px" /><col style="width:124px" /></colgroup>' +
      '<thead><tr><th></th><th>每日任务</th><th class="reward-head">星币</th><th class="reward-head">经验</th>' +
      '<th>今日状态</th><th>操作</th></tr></thead><tbody>' +
      pg.items.map(function (t) {
        var done = dailyDoneAt(t, key);
        var rs = dailyReviewNote(t.id, key);
        var st = t.off ? 'rejected' : (done ? 'done' : (rs.hasPending ? 'pending' : (rs.rejected ? 'rejected' : 'todo')));
        var stLabel = t.off ? '已停用' : (done ? '已打卡' : (rs.hasPending ? '待审核' : (rs.rejected ? '需重做' : '待打卡')));
        return '<tr' + (t.off ? ' class="row-off"' : '') + '><td class="dim-cell">' + domainTagHTML(t.domain) + '</td>' +
          '<td><div class="tt-line">' + titleIconHTML(t) + '<b>' + esc(t.title) + '</b></div>' +
            (t.note ? '<small class="tt-note">' + esc(t.note) + '</small>' : '') + '</td>' +
          '<td class="reward-cell"><b class="rw-coin" title="星币奖励">⭐ +' + t.stars + '</b></td>' +
          '<td class="reward-cell"><b class="rw-exp" title="经验奖励">+' + (Number(t.exp) || Number(t.stars) || 0) + '</b></td>' +
          '<td><span class="status ' + st + '">' + stLabel + '</span></td>' +
          '<td><div class="row-actions">' +
          '<button class="btn btn-ghost btn-sm icon-act" data-act="edit-daily" data-id="' + t.id +
            '" title="编辑「' + esc(t.title) + '」" aria-label="编辑「' + esc(t.title) + '」">改</button>' +
          '<button class="btn btn-ghost btn-sm icon-act" data-act="toggle-daily-off" data-id="' + t.id +
            '" title="' + (t.off ? '启用' : '停用') + '「' + esc(t.title) + '」" aria-label="' +
            (t.off ? '启用' : '停用') + '「' + esc(t.title) + '」">' + (t.off ? '启' : '停') + '</button>' +
          '<button class="btn btn-danger btn-sm icon-act" data-act="delete-daily" data-id="' + t.id +
            '" title="删除「' + esc(t.title) + '」" aria-label="删除「' + esc(t.title) + '」">删</button>' +
          '</div></td></tr>';
      }).join('') + '</tbody></table>' + pagerHTML('daily', pg.page, pg.pages, list.length);
  }

  function specialTableHTML() {
    // 特殊任务是一次性任务：审核通过后即从列表消失，只保留进行中 / 待审核 / 需重做
    var list = childTasks().filter(function (t) { return t.status !== 'done'; });
    if (!list.length) return '<div class="empty-state">暂无特殊任务</div>';
    var pg = pagedSlice('special', list, fitSize('special'));
    var labels = { todo: '进行中', pending: '待审核', done: '已完成', rejected: '需重做' };
    return '<table class="review-table task-table special-task-table"><colgroup><col /><col style="width:56px" />' +
      '<col style="width:60px" /><col style="width:80px" /><col style="width:52px" /></colgroup>' +
      '<thead><tr><th>特殊任务</th><th class="reward-head">星币</th><th class="reward-head">经验</th>' +
      '<th>状态</th><th>操作</th></tr></thead><tbody>' +
      pg.items.map(function (t) {
        return '<tr><td><div class="tt-line"><span class="tt-icon">' + t.icon + '</span><b>' + esc(t.title) + '</b></div>' +
            '<small class="tt-note">' + esc(t.category) + ' · ' + (t.steps ? t.steps.length : 0) + ' 步</small></td>' +
          '<td class="reward-cell"><b class="rw-coin" title="星币奖励">⭐ +' + t.stars + '</b></td>' +
          '<td class="reward-cell"><b class="rw-exp" title="经验奖励">+' + (Number(t.exp) || Number(t.stars) || 0) + '</b></td>' +
          '<td><span class="status ' + t.status + '">' + labels[t.status] + '</span></td>' +
          '<td><div class="row-actions">' +
          '<button class="btn btn-danger btn-sm icon-act" data-act="delete-task" data-id="' + t.id +
            '" title="删除「' + esc(t.title) + '」" aria-label="删除「' + esc(t.title) + '」">删</button>' +
          '</div></td></tr>';
      }).join('') + '</tbody></table>' + pagerHTML('special', pg.page, pg.pages, list.length);
  }

  // v1.64.0：点击音效。开关 + 10 个音效，点 chip 即试听并保存（设置页与孩子端共用）
  function soundToggleHTML(compact) {
    var cfg = soundSetting();
    var label = compact
      ? (cfg.enabled ? '<i class="snd-ico">🔊</i> 音效开' : '<i class="snd-ico off">🔇</i> 音效关')
      : (cfg.enabled ? '已开启 · 点此关闭' : '已关闭 · 点此开启');
    return '<button class="btn ' + (cfg.enabled ? 'btn-ghost' : 'btn-primary') + ' btn-sm" data-act="toggle-sound"' +
      ' title="点击音效开关" aria-label="点击音效开关">' + label + '</button>';
  }

  function soundPickerHTML() {
    var cfg = soundSetting();
    return '<div class="sound-box" data-no-sound>' +
      '<div class="sound-grid">' + SOUND_PRESETS.map(function (s) {
        return '<button type="button" class="sound-chip' + (s.key === cfg.key ? ' active' : '') +
          '" data-act="pick-sound" data-key="' + s.key + '" title="试听并选用「' + s.name + '」">' +
          '<span class="sc-emoji" data-snd="' + s.key + '">' + s.icon + '</span><span class="sc-name">' + s.name + '</span></button>';
      }).join('') + '</div>' +
      '<p class="sound-note">点一下就能试听并保存；开启后，点击任意可操作模块（导航、按钮、卡片、日历、相框等）都会响。</p>' +
    '</div>';
  }

  // v1.65.0：背景音乐开关（与点击音效同一块设置里）
  function bgmToggleHTML(compact) {
    var cfg = bgmSetting();
    var label = compact
      ? (cfg.enabled ? '🎵 音乐开' : '🎵 音乐关')
      : (cfg.enabled ? '播放中 · 点此关闭' : '已关闭 · 点此播放');
    return '<button class="btn ' + (cfg.enabled ? 'btn-ghost' : 'btn-primary') + ' btn-sm" data-act="toggle-bgm"' +
      ' title="背景音乐开关" aria-label="背景音乐开关">' + label + '</button>';
  }

  function parentContentHTML() {
    if (parentTab === 'overview') {
      // 总览：统计卡 + 左侧单月打卡日历 / 右侧孩子五维数据
      return statCardsHTML() +
        '<div class="overview-board">' + checkinCalendarHTML() + domainBoardHTML() + '</div>';
    }
    if (parentTab === 'chest') { return chestParentHTML(); }
    if (parentTab === 'review') {
      // 每日打卡记录本就包含在审核列表里，不再单独设筛选
      // v1.75.1：旧存档/深链里的 'all'、'daily' 都归到新的「积分日志」
      if (parentFilter === 'daily' || parentFilter === 'all') parentFilter = 'ledger';
      // v1.75.1：保留原版审核中心的「待审核 / 已通过 / 已驳回」，
      // 只把原来的「全部」筛选键改为「积分日志」（按孩子分组展示星币流水）。
      var tabs = [
        { key: 'ledger', label: '积分日志' }, { key: 'pending', label: '待审核' },
        { key: 'done', label: '已通过' }, { key: 'rejected', label: '已驳回' }
      ];
      return '<section class="panel"><div class="panel-head review-tabs-head"><div class="tabs">' +
        tabs.map(function (t) {
          return '<button class="tab' + (parentFilter === t.key ? ' active' : '') +
            '" data-act="filter" data-filter="' + t.key + '">' + t.label + '</button>';
        }).join('') + '</div>' +
        // v1.76.0：笔数 pill 与 4 个 tab 同处固定筛选行，不随内容滚动（也不再用孩子名蒙版条）
        (parentFilter === 'ledger' ? '<span class="pill ledger-count-pill">共 ' + ledgerRowsOfCurrentChild().length + ' 笔</span>' : '') +
        '</div>' +
        (parentFilter === 'ledger' ? ledgerPanelHTML() : reviewTableHTML()) + '</section>';
    }
    if (parentTab === 'tasks') {
      return '<div class="task-columns">' +
          '<section class="panel task-col daily-col">' +
            '<div class="task-col-head"><h3>📅 每日任务</h3>' +
              '<div class="group-actions">' +
                '<button class="btn btn-primary btn-sm" data-act="add-daily-modal">＋ 新增每日任务</button></div></div>' +
            dailyTableHTML(activeChild().id) + '</section>' +
          '<section class="panel task-col special-col">' +
            '<div class="task-col-head"><h3>⭐ 特殊任务</h3>' +
              '<div class="group-actions"><button class="btn btn-primary btn-sm" data-act="add-task-modal">＋ 新增特殊任务</button></div></div>' +
            specialTableHTML() + '</section>' +
        '</div>';
    }
    if (parentTab === 'memories') {
      // v1.60.0：平板也不再一次铺开四个阶段，与电脑端一致按阶段标签切换
      return '<section class="panel">' + memoriesHTML(false) + '</section>';
    }
    if (parentTab === 'shop') {
      return parentShopHTML();
    }
    // v1.70.0：爆米花影院（独立模块，挂载点由 popcorn.js 接管渲染）
    if (parentTab === 'popcorn') {
      return '<div id="popcornRoot" class="popcorn-root"></div>';
    }
    // settings
    return settingsGridHTML(false);
  }

  // v1.69.10：家长端与电脑网页版孩子端共用同一套「外观设置 / 局域网同步与更新」两栏版式。
  // childMode=true 时把「家长模式密码」换成孩子端的「进入家长端」按钮。
  function settingsGridHTML(childMode) {
    var host = location.host || '电脑IP:8787';
    return '<div class="settings-grid' + (childMode ? ' child-settings-grid' : '') + '">' +
      // v1.69.14：删除「主题色选择」模块，与侧边栏的主题色切换功能重叠。
      '<section class="panel"><div class="panel-head"><h2>外观设置</h2></div>' +
        '<div class="setting-row"><span>当前主题</span><span>' + THEMES[activeTheme()].name + '（' + esc(activeChild().name) + '）</span></div>' +
        '<div class="setting-row"><span>页面底色</span><span class="bg-swatch" style="background:linear-gradient(135deg,' +
          THEMES[activeTheme()].bg + ',' + THEMES[activeTheme()].bg2 + ')"></span></div>' +
        '<div class="setting-row"><span>字体</span><span>荆南麦圆体（全平台统一）</span></div>' +
        '<div class="setting-row"><span>文字颜色</span><span>随主题变化，对比度 ≥ 4.5:1</span></div>' +
        (childMode
          ? '<div class="setting-row"><span>🔒 家长模式</span><button class="btn btn-primary btn-sm" data-act="open-parent-gate">进入家长端</button></div>'
          : '<div class="setting-row"><span>家长模式密码</span><button class="btn btn-ghost btn-sm" data-act="open-pin-settings">修改密码</button></div>') +
        '<div class="setting-row"><span><i class="snd-ico">🔊</i> 点击音效</span>' + soundToggleHTML() + '</div>' +
        '<div class="setting-row"><span>🎵 背景音乐</span>' + bgmToggleHTML() + '</div>' +
        soundPickerHTML() +
      '</section>' +
      '<section class="panel"><div class="panel-head"><h2>局域网同步与更新</h2></div>' +
        // v1.69.14：平板款的两款设备角色放在面板最上面，一进「我的设置」就能看到。
        deviceSettingsHTML() +
        // v1.69.14：APK（平板款）的连接状态只在选中「子端」时由设备设置块显示；
        // 电脑网页版仍保留常驻连接状态。
        (window.apkBridge
          ? ''
          : '<div class="setting-row"><span>连接状态</span><span class="pill sync-pill"><span class="dot' +
            (syncOnline ? '' : ' off') + '"></span>' + (syncOnline ? '局域网同步中' : '本机保存') + '</span></div>') +
        '<div class="setting-row"><span>访问地址</span><span class="mono">http://' + esc(host) + '/?role=parent</span></div>' +
        '<div class="setting-row"><span>孩子端地址</span><span class="mono">http://' + esc(host) + '/?role=child</span></div>' +
        '<div class="setting-row"><span>当前版本</span><span>v' + APP_VERSION + '</span></div>' +
        '<div class="setting-row"><span>检查更新</span><button class="btn btn-ghost btn-sm" data-act="check-update">立即检查</button></div>' +
        // v1.69.14：删掉「数据刷新 / 从服务器重新同步」按钮，改为同一 WiFi 自动同步。
        '<div class="setting-row"><span>数据同步</span><span class="pill"><span class="dot"></span>同一 WiFi 自动同步数据</span></div>' +
      '</section></div>';
  }

  // v1.69.14：平板款「我的设置 → 同步与版本」只保留两款角色：
  //   ① 服务端（以本机为服务器）：本机存档为准，其他设备连它；
  //   ② 子端（需填写服务端 IP＋端口）：选中后才显示连接状态「局域网同步中」。
  // 老的「自动 / 家长端 / 孩子端」三选一、主机勾选框、仅独立使用按钮与说明文字全部删除。
  function deviceSettingsHTML() {
    if (!window.apkBridge || typeof window.apkBridge.getDeviceConfig !== 'function') return '';
    var cfg;
    try { cfg = JSON.parse(window.apkBridge.getDeviceConfig() || '{}'); } catch (e) { cfg = {}; }
    var isServer = !!cfg.host || !cfg.sync;   // 没配同步地址时默认服务端
    var hide = isServer ? ' style="display:none"' : '';
    return '<div class="device-box" data-no-sound>' +
      '<div class="setting-row device-roles">' +
        '<label class="device-role"><input type="radio" name="deviceRole" value="server"' +
          (isServer ? ' checked' : '') + ' /> 服务端（以本机为服务器）</label>' +
        '<label class="device-role"><input type="radio" name="deviceRole" value="client"' +
          (isServer ? '' : ' checked') + ' /> 子端（填写服务端 IP＋端口）</label>' +
      '</div>' +
      '<div class="setting-row device-client-row"' + hide + '>' +
        '<span>服务端地址</span><input id="deviceSync" class="device-input" type="text" ' +
        'placeholder="例如 192.168.11.20:8787" value="' + esc(cfg.sync || '') + '" /></div>' +
      '<div class="setting-row device-conn-row"' + hide + '>' +
        '<span>连接状态</span><span class="pill"><span class="dot"></span>局域网同步中</span></div>' +
      '<div class="setting-row device-actions">' +
        '<button class="btn btn-primary btn-sm" data-act="device-save">保存并启动</button></div>' +
    '</div>';
  }

  // 手机版家长端：侧栏隐藏后由底部导航切换模块
  function parentBottomNavHTML() {
    var items = [
      { key: 'overview', ico: QI('overview'), label: '总览' },
      { key: 'tasks', ico: QI('tasks'), label: '任务' },
      { key: 'review', ico: QI('review'), label: '审核' },
      { key: 'shop', ico: QI('shop'), label: '超市' },
      { key: 'chest', ico: QI('chest'), label: '转轮' },
      { key: 'memories', ico: QI('memories'), label: '回忆' }
    ];
    // v1.70.0：同上，爆米花入口仅在模块脚本已加载时出现
    if (window.Popcorn) items.splice(6, 0, { key: 'popcorn', ico: QI('popcorn'), label: '学习乐园' });
    items.push({ key: 'settings', ico: QI('settings'), label: '我的设置' });
    var pendingReviews = pendingReviewTotal();
    var pendingVouchers = pendingVoucherCount(activeChild() ? activeChild().id : null);
    return '<nav class="parent-bottom-nav">' + items.map(function (item) {
      var dot = item.key === 'review' ? badgeHTML(pendingReviews)
        : (item.key === 'shop' ? badgeHTML(pendingVouchers) : '');
      return '<div class="nav-item' + (parentTab === item.key ? ' active' : '') +
        '" data-act="tab" data-tab="' + item.key + '"><span class="ico">' + item.ico + dot + '</span>' +
        '<span>' + item.label + '</span></div>';
    }).join('') + '</nav>';
  }

  function renderParent() {
    // v1.45.0：奖品兑换已并入快乐超市，旧深链 / 旧状态统一落到超市
    if (parentTab === 'vouchers') parentTab = 'shop';
    var titles = {
      overview: '成长总览', review: '审核中心', tasks: '任务管理',
      memories: '美好回忆', shop: '快乐超市', chest: '星币转轮',
      popcorn: '学习乐园', settings: '我的设置'
    };
    app.innerHTML = apkHTML('<div class="parent-app fit-screen">' + sidebarHTML() +
      '<main class="main"><div class="main-head"><div class="head-left">' +
      '<h1>' + titles[parentTab] + '</h1>' +
      '<div class="child-switch">' +
      state.children.map(function (c) {
        var editing = c.id === activeChild().id;
        return '<div class="child-avatar-wrap" data-id="' + esc(c.id) + '">' +
          '<button class="child-avatar' + (editing ? ' active' : '') +
            '" data-act="switch-child" data-id="' + esc(c.id) +
            '" title="' + esc(c.name) + '：单击切换，双击编辑' +
            '" aria-label="切换到 ' + esc(c.name) + '（双击编辑）">' +
            childAvatarInner(c) + '</button>' +
          (state.children.length > 1
            ? '<button class="child-del" data-act="ask-delete-child" data-id="' + esc(c.id) +
              '" title="删除 ' + esc(c.name) + '" aria-label="删除 ' + esc(c.name) + '">×</button>'
            : '') +
          '</div>';
      }).join('') +
      '<button class="child-add" data-act="add-child-modal" title="新增孩子" aria-label="新增孩子">＋</button>' +
      '</div></div>' +
      '<button class="btn btn-ghost btn-sm head-back" data-act="back-child">👶 孩子端</button>' +
      '</div>' +
      '<div class="main-content">' + parentContentHTML() + '</div></main>' +
      parentBottomNavHTML() + '</div>');
  }

  function openReview(id) {
    var t = state.tasks.find(function (item) { return item.id === id; });
    if (!t) return;
    openModal(
      '<div class="modal-top"><h3 id="modalTitle">✅ 审核 · ' + esc(t.title) + '</h3>' +
      '<button class="modal-close" data-act="close">×</button></div>' +
      '<div class="modal-body">' +
        '<div class="big-emoji">' + t.icon + '</div>' +
        '<div class="proof">提交人：' + esc((state.children.find(function (c) { return c.id === t.childId; }) || activeChild()).name) + ' · 提交时间：' + fmt(t.submittedAt) +
          ' · 星币 +' + t.stars + ' · 经验 +' + (Number(t.exp) || Number(t.stars) || 0) + '</div>' +
        '<h4>任务要求</h4><ul>' + t.steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ul>' +
        '<h4>孩子打卡说明</h4><p>' + esc(t.proofText || '孩子已完成打卡，请确认。') + '</p>' +
        (t.note ? '<h4>上次留言</h4><p>' + esc(t.note) + '</p>' : '') +
        '<h4>审核留言（驳回时填写）</h4>' +
        '<textarea id="reviewNote" placeholder="写下鼓励和改进建议，孩子会看到哦～"></textarea>' +
      '</div>' +
      '<div class="modal-foot"><button class="btn btn-ghost" data-act="close">取消</button>' +
      '<button class="btn btn-danger" data-act="reject-task" data-id="' + t.id + '">驳回</button>' +
      '<button class="btn btn-primary" data-act="approve-task" data-id="' + t.id + '">通过 ✅</button></div>'
    );
  }

  function emojiRow(values, extraClass) {
    return '<div class="emoji-picks' + (extraClass ? ' ' + extraClass : '') + '">' + values.map(function (v) {
      return '<button type="button" class="emoji-pick" data-emoji="' + v + '">' + v + '</button>';
    }).join('') + '</div>';
  }

  // 打开表单后，把与当前图标一致的按钮高亮出来
  function markIconPicks() {
    Array.prototype.forEach.call(modalInner.querySelectorAll('[data-icon-input]'), function (input) {
      var value = (input.value || '').trim();
      Array.prototype.forEach.call(input.parentNode.querySelectorAll('.emoji-pick'), function (btn) {
        btn.classList.toggle('active', btn.dataset.emoji === value);
      });
    });
  }

  // 新增任务的图标固定为 5 个，分别代表德智体美劳；点选图标会同步维度
  function domainIconRow(activeDomain) {
    return '<div class="emoji-picks domain-picks">' + DOMAINS.map(function (d) {
      return '<button type="button" class="emoji-pick domain-pick' +
        (d.key === activeDomain ? ' active' : '') + '" data-emoji="' + d.icon +
        '" data-domain="' + d.key + '" title="' + d.label + '">' + domainImgHTML(d) + '</button>';
    }).join('') + '</div>';
  }

  // v1.43.0：新增/编辑孩子统一左右布局——左侧头像照片，右侧性别 / 昵称 / 鼓励词 / 主题色
  function childFormHTML(isEdit, c) {
    var nameVal = isEdit ? esc(c.name) : '';
    var encourageVal = esc(isEdit ? childEncourage(c) : DEFAULT_ENCOURAGE);
    var photoInner = isEdit
      ? (c.photo
          ? '<img src="' + esc(c.photo) + '" alt="头像预览" />'
          : '<span class="avatar-emoji">' + esc(c.avatar || '🧒') + '</span>')
      : '＋';
    return '<div class="child-form-cols">' +
        '<div class="child-form-photo"><label>头像照片</label>' +
          '<div class="child-photo-pick">' +
            '<button type="button" class="child-photo-preview" id="childAvatarPreview" ' +
              'data-act="pick-child-avatar" title="上传头像照片" aria-label="上传头像照片">' +
              photoInner + '</button>' +
            '<small id="childAvatarHint"></small></div></div>' +
        '<div class="child-form-fields">' +
          '<div class="cf-row"><label>性别</label><div class="gender-picks">' +
            '<button type="button" class="gender-pick' + (pendingChildGender === 'boy' ? ' active' : '') +
              '" data-act="pick-child-gender" data-gender="boy"><span class="gp-ico">👦</span><span>男孩</span></button>' +
            '<button type="button" class="gender-pick' + (pendingChildGender === 'girl' ? ' active' : '') +
              '" data-act="pick-child-gender" data-gender="girl"><span class="gp-ico">👧</span><span>女孩</span></button>' +
          '</div></div>' +
          '<div class="cf-row"><label>孩子昵称</label><input id="newChildName" type="text" maxlength="12" value="' +
            nameVal + '" placeholder="例如：小星芽" /></div>' +
          '<div class="cf-row"><label>鼓励词</label><input id="newChildEncourage" type="text" maxlength="24" value="' +
            encourageVal + '" placeholder="今天也要闪闪发光 ✨" /></div>' +
          '<div class="cf-row"><label>专属主题色</label><div class="theme-dots child-theme-pick">' +
            themePickHTML(pendingChildTheme) + '</div></div>' +
        '</div></div>';
  }

  function openAddChildModal() {
    childPhotoMode = 'add';
    editingChildId = null;
    pendingChildPhoto = null;
    pendingChildGender = 'boy';
    pendingChildTheme = THEME_KEYS[state.children.length % THEME_KEYS.length];
    openModal(
      '<div class="modal-top"><h3 id="modalTitle">🧒 新增孩子</h3>' +
      '<button class="modal-close" data-act="close">×</button></div>' +
      '<div class="modal-body">' + childFormHTML(false, null) + '</div>' +
      '<div class="modal-foot"><button class="btn btn-primary" data-act="save-child">保存孩子</button>' +
      '<button class="btn btn-ghost" data-act="close">取消</button></div>'
    );
  }

  // 点击已有孩子头像：重新编辑照片、名字、性别、鼓励词与主题色
  function openEditChildModal(id) {
    var c = state.children.find(function (x) { return x.id === id; });
    if (!c) return;
    childPhotoMode = 'edit';
    editingChildId = id;
    pendingChildPhoto = c.photo || null;
    pendingChildTheme = THEMES[c.theme] ? c.theme : 'blue';
    pendingChildGender = c.gender === 'girl' ? 'girl' : 'boy';
    openModal(
      '<div class="modal-top"><h3 id="modalTitle">✏️ 编辑孩子</h3>' +
      '<button class="modal-close" data-act="close">×</button></div>' +
      '<div class="modal-body">' + childFormHTML(true, c) + '</div>' +
      '<div class="modal-foot"><button class="btn btn-primary" data-act="save-child-edit">保存修改</button>' +
      '<button class="btn btn-ghost" data-act="close">取消</button></div>'
    );
  }

  // 删除现有孩子：二次确认，避免误删
  function openDeleteChildModal(id) {
    var c = state.children.find(function (x) { return x.id === id; });
    if (!c) return;
    var tasks = (state.tasks || []).filter(function (t) { return t.childId === id; }).length;
    var daily = (state.dailyTasks || []).filter(function (t) { return t.childId === id; }).length;
    var mems = (state.memories || []).filter(function (m) { return m.childId === id; }).length;
    openModal(
      '<div class="modal-top"><h3 id="modalTitle">🗑️ 删除孩子</h3></div>' +
      '<div class="modal-body">' +
        '<div class="big-emoji">' + (c.photo
          ? '<img class="del-avatar" src="' + esc(c.photo) + '" alt="' + esc(c.name) + '" />'
          : esc(c.avatar || '🧒')) + '</div>' +
        '<p>确定要删除「<b>' + esc(c.name) + '</b>」吗？</p>' +
        '<div class="proof">删除后会一并移除 TA 的 ' + tasks + ' 个特殊任务、' + daily +
          ' 项每日任务、' + mems + ' 条美好回忆与全部补签记录，且无法恢复。</div>' +
        '<p class="del-hint">v1.69.12 起美好回忆按孩子独立，只清除 TA 自己的相册，其他孩子不受影响。</p>' +
      '</div>' +
      '<div class="modal-foot">' +
        '<button class="btn btn-danger" data-act="delete-child" data-id="' + esc(id) + '">确认删除</button>' +
        '<button class="btn btn-ghost" data-act="close">取消</button></div>'
    );
  }

  function openDeleteMemoryModal(id) {
    var m = (state.memories || []).find(function (x) { return x.id === id; });
    if (!m) return;
    openModal(
      '<div class="modal-top"><h3 id="modalTitle">🗑️ 删除记忆点</h3></div>' +
      '<div class="modal-body">' +
        (hasPhotoOf(m)
          ? '<div class="del-photo"><img src="' + esc(m.thumb || '') + '" alt="' + esc(m.title) + '" /></div>'
          : '<div class="big-emoji">' + m.icon + '</div>') +
        '<p>确定要删除「<b>' + esc(m.title) + '</b>」吗？</p>' +
      '</div>' +
      '<div class="modal-foot">' +
        '<button class="btn btn-danger" data-act="delete-memory-card" data-id="' + esc(id) + '">确认删除</button>' +
        '<button class="btn btn-ghost" data-act="close">取消</button></div>'
    );
  }

  function openAddTaskModal() {
    // v1.60.0 平板：不再单独问「所属维度」——图标那排就是五维选择器，点哪个图标就记哪个维度；
    // 电脑端保持原表单（含下拉框），避免动到网页版。
    var tForm = isTabletForm();
    // v1.69.8（仅电脑端）：删掉「任务步骤」输入框，表单更清爽；平板档位保持原样。
    var desktopForm = !isTabletLike();
    var domainField = tForm
      ? '<input type="hidden" id="newTaskDomain" value="德" />'
      : '<div><label>所属维度</label><select id="newTaskDomain">' +
          DOMAINS.map(function (d) {
            return '<option value="' + d.key + '">' + d.key + ' · ' + d.label + '</option>';
          }).join('') + '</select></div>';
    openModal(
      '<div class="modal-top"><h3 id="modalTitle">⭐ 新增特殊任务</h3>' +
      '<button class="modal-close" data-act="close">×</button></div>' +
      '<div class="modal-body"><div class="form-grid">' +
        '<div class="full"><label>任务名称</label><input id="newTaskTitle" type="text" maxlength="20" placeholder="例如：周末去植物园观察" /></div>' +
        '<div' + (tForm ? ' class="full"' : '') + '><label>图标</label><div class="icon-inline">' +
          '<input id="newTaskIcon" data-icon-input type="text" maxlength="4" value="🤝" />' + domainIconRow(tForm ? '德' : null) + '</div></div>' +
        domainField +
        '<div class="full three-col">' +
          '<div><label>类别</label><select id="newTaskCategory">' +
            '<option>亲子活动</option><option>挑战任务</option><option>节日任务</option>' +
            '<option>学习习惯</option><option>生活习惯</option><option>兴趣才艺</option>' +
          '</select></div>' +
          '<div><label>星币奖励</label><input id="newTaskStars" type="number" min="1" max="20" value="3" /></div>' +
          '<div class="exp-field"><label>经验值</label><input id="newTaskExp" type="number" min="1" max="200" value="15" /></div>' +
        '</div>' +
        (desktopForm ? '' : '<div class="full"><label>任务步骤（每行一步）</label><textarea id="newTaskSteps" placeholder="第一步：做好准备&#10;第二步：完成任务&#10;第三步：整理收纳"></textarea></div>') +
      '</div></div>' +
      '<div class="modal-foot"><button class="btn btn-ghost" data-act="close">取消</button>' +
      '<button class="btn btn-primary" data-act="save-task">保存特殊任务</button></div>'
    );
  }

  // 平板表单：删掉「所属维度」下拉，改用图标行的五维选择
  function isTabletForm() {
    return document.documentElement.dataset.device === 'tablet';
  }

  // 新增 / 编辑每日任务共用同一份表单，编辑时预填现有值
  function dailyFormHTML(t, editing) {
    var v = t || { title: '', icon: '🤝', domain: '德', stars: 2, note: '', childId: activeChild().id };
    var domain = v.domain || '德';
    var tForm = isTabletForm();
    // v1.69.14：全端删除「所属孩子」下拉，在哪个孩子下新增就自动推给哪个孩子。
    var domainField = tForm
      ? '<input type="hidden" id="newDailyDomain" value="' + esc(domain) + '" />'
      : '<div><label>所属维度</label><select id="newDailyDomain">' +
          DOMAINS.map(function (d) {
            return '<option value="' + d.key + '"' + (d.key === domain ? ' selected' : '') + '>' +
              d.key + ' · ' + d.label + '</option>';
          }).join('') + '</select></div>';
    return '<div class="modal-top"><h3 id="modalTitle">' +
        (editing ? '✏️ 编辑每日任务' : '📅 新增每日任务') + '</h3>' +
      '<button class="modal-close" data-act="close">×</button></div>' +
      '<div class="modal-body"><div class="form-grid">' +
        '<div class="full"><label>每日任务名称</label><input id="newDailyTitle" type="text" maxlength="20" value="' +
          esc(v.title) + '" placeholder="例如：练字 10 分钟" /></div>' +
        '<div' + (tForm ? ' class="full"' : '') + '><label>图标</label><div class="icon-inline">' +
          '<input id="newDailyIcon" data-icon-input type="text" maxlength="4" value="' +
          esc(v.icon || '🤝') + '" />' + domainIconRow(tForm ? domain : null) + '</div></div>' +
        domainField +
        '<div><label>每次打卡星币</label><input id="newDailyStars" type="number" min="1" max="10" value="' +
          (v.stars || 2) + '" /></div>' +
        '<div class="exp-field"><label>每次打卡经验值</label><input id="newDailyExp" type="number" min="1" max="200" value="' +
          (v.exp || (v.stars || 2) * 5) + '" /></div>' +
        '<div><label>一句话说明</label><input id="newDailyNote" type="text" maxlength="30" value="' +
          esc(v.note || '') + '" placeholder="例如：每天坚持，字会越来越漂亮" /></div>' +
      '</div></div>' +
      '<div class="modal-foot"><button class="btn btn-ghost" data-act="close">取消</button>' +
      '<button class="btn btn-primary" data-act="' + (editing ? 'save-daily-edit' : 'save-daily') + '"' +
        (editing ? ' data-id="' + v.id + '"' : '') + '>' +
        (editing ? '保存修改' : '保存每日任务') + '</button></div>';
  }

  function openAddDailyModal() { openModal(dailyFormHTML(null, false)); }

  function openEditDailyModal(id) {
    var t = (state.dailyTasks || []).find(function (x) { return x.id === id; });
    if (t) openModal(dailyFormHTML(t, true));
  }

  function openAddMemoryModal() {
    openModal(
      '<div class="modal-top"><h3 id="modalTitle">🎞️ 自定义记忆点</h3>' +
      '<button class="modal-close" data-act="close">×</button></div>' +
      '<div class="modal-body"><div class="form-grid">' +
        '<div class="full"><label>记忆点名称</label><input id="newMemoryTitle" type="text" maxlength="18" placeholder="例如：第一次登台表演" /></div>' +
        '<div><label>所属成长阶段</label><select id="newMemoryGrade">' +
          GRADES.map(function (g) {
            return '<option' + (g === memStageNow() ? ' selected' : '') + '>' + g + '</option>';
          }).join('') +
        '</select></div>' +
        '<div><label>具体时间</label><input id="newMemoryDate" type="date" value="' + todayISO() + '" /></div>' +
        '<div class="full"><label>图标</label><div class="icon-inline icon-inline-wide">' +
          '<input id="newMemoryIcon" data-icon-input type="text" maxlength="4" value="🌟" />' +
          emojiRow(MEMORY_ICONS, 'memory-picks') + '</div></div>' +
        '<div class="full"><label>一句话说明</label><input id="newMemoryNote" type="text" maxlength="30" placeholder="记录当时的心情" /></div>' +
      '</div></div>' +
      '<div class="modal-foot"><button class="btn btn-ghost" data-act="close">取消</button>' +
      '<button class="btn btn-primary" data-act="save-memory">添加记忆点</button></div>'
    );
  }

  /* v1.86.0：平板 / APK / childfit 档位（数据里有 data-tab / data-apk / data-childfit）。
     这些档位卡片外红叉取消、删除键放弹窗里；电脑桌面版反过来：弹窗里没有删除键、
     照片右上角的红叉也不显示，红叉只在鼠标移到卡片照片上时出现在相框右上角。 */
  function memTabletUI() {
    var r = document.documentElement;
    return r.dataset.tab === '1' || r.getAttribute('data-apk') === '1' || r.dataset.childfit === '1';
  }

  function openMemory(id) {
    var m = (state.memories || []).find(function (item) { return item.id === id; });
    if (!m) return;
    var memTab = memTabletUI();
    openModal(
      '<div class="modal-top"><h3 id="modalTitle">' + m.icon + ' ' + esc(m.title) + '</h3></div>' +
      '<div class="modal-body photo-detail-body">' +
        (hasPhotoOf(m)
          ? '<div class="memory-photo-wrap"><img class="memory-photo-big" data-mem-id="' + esc(m.id) +
            '" src="' + esc(m.thumb || '') +
            '" alt="' + esc(m.title) + '" />' +
            /* v1.87.0：平板 / APK 弹窗右上角的红叉取消（用户要求删除）；
               照片删除仍走弹窗内「删除」键（memTab 档），电脑版也一直没有这个红叉。 */
            '</div>'
          : '<div class="big-emoji">＋</div>') +
        '<div class="proof">' + esc(m.note || '珍贵的第一次，值得被记住。') + '</div>' +
        '<div class="memory-meta">' +
          '<span class="memory-when">📅 具体时间</span>' +
          '<input type="date" id="memoryDateInput" aria-label="回忆具体时间" value="' + esc(m.date || '') + '" />' +
          '<button class="btn btn-ghost btn-sm" data-act="save-memory-date" data-id="' + m.id + '">保存时间</button>' +
        '</div>' +
        '<div class="memory-meta">' +
          '<span class="memory-when">🎒 成长阶段</span>' +
          '<select id="memoryStageSelect" class="mem-stage-select" aria-label="移动到成长阶段">' +
            GRADES.map(function (g) {
              return '<option value="' + g + '"' + (g === m.grade ? ' selected' : '') + '>' + g + '</option>';
            }).join('') +
          '</select>' +
          '<button class="btn btn-ghost btn-sm" data-act="save-memory-stage" data-id="' + m.id + '">移动到该阶段</button>' +
        '</div>' +
        // v1.75.0：去掉「属于孩子」下拉——照片默认归属当前登录的孩子账号，
        // 在哪个孩子账号下添加就属于哪个孩子，无需手动改归属。
      '</div>' +
      '<div class="modal-foot">' +
        '<button class="btn btn-primary" data-act="upload-memory" data-id="' + m.id + '">📷 ' +
          (hasPhotoOf(m) ? '更换照片' : '上传照片') + '</button>' +
        // v1.85.0：平板端卡片外红叉取消，删除入口改到弹窗内「更换照片」与「关闭」之间；
        // v1.86.0：电脑桌面版弹窗里不要这个删除键（只给平板 / APK / childfit 输出）
        (memTab
          ? '<button class="btn btn-danger mem-del-inmodal" data-act="ask-delete-memory" data-id="' + m.id + '">删除</button>'
          : '') +
        '<button class="btn btn-ghost" data-act="close">关闭</button></div>'
    );
    /* v1.69.34：原图已外置，弹窗先用缩略图秒开，再异步换成原始画质。
       只换当前弹窗这一张 img，不触发整页 render。
       v1.87.0：卡片显示 state 里的 m.thumb，原图仓库（IndexedDB / /api/photo）却可能因
       换照片、跨设备同步而落后一拍，直接换原图就出现「外部看与点进去看不是同一张照片」。
       这里先用 makeThumb 把候选原图缩一次，与 m.thumb 逐字节比对，一致才升级，
       否则继续显示缩略图——两端永远同一张照片，且不会误开别的图。 */
    if (hasPhotoOf(m)) {
      getPhoto(id, function (p) {
        if (!p) return;
        var big = document.querySelector('.memory-photo-big[data-mem-id="' + id + '"]');
        if (!big) return;
        if (!m.thumb) { if (big.getAttribute('src') !== p) big.src = p; return; }
        if (p === m.thumb) return;   // 仓库里存的就是缩略图本身，已经是同一张
        /* 新上传的条目带 photoSig：不解码大图即可确认原图与缩略图同源 */
        if (m.photoSig && (p.length + ':' + p.slice(-48)) === m.photoSig) {
          if (big.getAttribute('src') !== p) big.src = p;
          return;
        }
        /* 老存档没有指纹：退回「把候选原图缩一次、与 m.thumb 逐字节比对」 */
        makeThumb(p, function (t) {
          if (!t || t !== m.thumb) return;   // 不是同一张照片：保持缩略图
          var cur = document.querySelector('.memory-photo-big[data-mem-id="' + id + '"]');
          if (cur && cur.getAttribute('src') !== p) cur.src = p;
        });
      });
    }
  }

  function resultModal(title, emoji, text) {
    openModal(
      '<div class="modal-top"><h3 id="modalTitle">' + esc(title) + '</h3>' +
      '<button class="modal-close" data-act="close">×</button></div>' +
      '<div class="modal-body"><div class="big-emoji">' + emoji + '</div>' +
      '<p class="result-text">' + esc(text) + '</p></div>' +
      '<div class="modal-foot"><button class="btn btn-primary" data-act="close">好的</button></div>'
    );
  }

  /* ---------------- render + events ---------------- */

  // v1.41.0：导航切换时给选中项加一次果冻回弹；普通状态刷新不重复播放动画
  var lastNavKey = '';
  var navPopUntil = 0;
  function popActiveNav(key) {
    var navKey = ROLE + ':' + key;
    if (!key || navKey === lastNavKey) return;
    lastNavKey = navKey;
    navPopUntil = Date.now() + 720;
    setTimeout(function () {
      Array.prototype.forEach.call(
        document.querySelectorAll('.side-link.active.jelly-pop, .nav-item.active.jelly-pop'),
        function (el) { el.classList.remove('jelly-pop'); }
      );
    }, 740);
  }

  // 未验密码时只给一张锁屏：不渲染任何家长端数据，也不触发分页/自适应测量
  var lockGateShown = false;
  function renderParentLock() {
    app.innerHTML = apkHTML('<div class="parent-lock">' +
        '<div class="parent-lock-card">' +
          '<div class="parent-lock-emoji">🔒</div>' +
          '<h1>家长端已锁定</h1>' +
          '<p>为了不让孩子直接翻到家长端，进入前需要输入家长密码。</p>' +
          '<button class="btn btn-primary" data-act="open-parent-gate">输入密码进入</button>' +
          '<button class="btn btn-ghost" data-act="exit-to-child">先去孩子端</button>' +
        '</div></div>');
    // v1.69.11：新装引导期间不抢先弹「进入家长端」门禁，
    // 保证用户看到的第 1 个弹窗是「设置家长密码」。
    if (!lockGateShown && !onboardingActive) {
      lockGateShown = true;
      openParentGate();
    }
  }

  /* v1.69.19：快乐超市抽屉滚动位置保持。
     render() 会整棵重建 #app，局域网同步每 2.5s 可能触发一次重绘；
     旧逻辑只在 APK / 平板档记主内容区滚动，.shop-drawer-body 不在选择器列表里，
     电脑端更是完全不记 → 刚滚下去就被弹回顶部，表现为「无法上下滑动查看」。
     这里全端统一在重绘前后记住并恢复两个抽屉的 scrollTop。 */
  function shopDrawerKey(body) {
    var d = body.parentElement;
    while (d && !(d.classList && d.classList.contains('shop-drawer'))) d = d.parentElement;
    return d ? (d.getAttribute('data-drawer') || '') : '';
  }
  function captureShopDrawerScroll() {
    var memo = {};
    try {
      var bodies = document.querySelectorAll('.shop-drawer-body');
      for (var i = 0; i < bodies.length; i++) {
        var k = shopDrawerKey(bodies[i]);
        if (k && bodies[i].scrollTop > 0) memo[k] = bodies[i].scrollTop;
      }
    } catch (e) {}
    return memo;
  }
  function restoreShopDrawerScroll(memo) {
    try {
      var bodies = document.querySelectorAll('.shop-drawer-body');
      for (var i = 0; i < bodies.length; i++) {
        var k = shopDrawerKey(bodies[i]);
        if (k && memo[k]) bodies[i].scrollTop = memo[k];
      }
    } catch (e) {}
  }

  /* ---------------- v1.89.0：平板「任务栏」固定死 ----------------
     左侧 .side-nav（成长总览 / 任务管理 / … / 我的设置）在平板档一直是
     overflow-y:auto，手指一划整条导航会跟着滚动、选中项被推走。
     CSS 已把档位限定成 overflow:hidden + touch-action:none；这里再按实测高度
     把导航项间距（老 WebView 不认 flex gap，用内联 margin）逐级压缩到刚好一屏
     放得下，避免 hidden 把最后几个入口裁掉。只命中 data-tab / data-apk /
     data-childfit 档位，电脑桌面档位一条都不执行。 */
  function fixTabletNav() {
    if (!memTabletUI()) return;
    apkEach('.side-nav', function (nav) {
      apkStyle(nav, 'overflow', 'hidden');
      apkStyle(nav, 'overflow-y', 'hidden');
      apkStyle(nav, 'overflow-x', 'hidden');
      apkStyle(nav, 'touch-action', 'none');
      apkStyle(nav, 'overscroll-behavior', 'none');
      var links = nav.querySelectorAll('.side-link, .nav-item');
      if (!links.length) return;
      var gaps = [12, 10, 8, 6, 4, 2, 0], g;
      for (g = 0; g < gaps.length; g++) {
        Array.prototype.forEach.call(links, function (el, i) {
          if (i < links.length - 1) apkStyle(el, 'margin-bottom', gaps[g] + 'px');
        });
        if (nav.scrollHeight <= nav.clientHeight + 1) break;
      }
      if (nav.scrollHeight > nav.clientHeight + 1) {
        var pads = [8, 6, 4, 2];
        for (var p = 0; p < pads.length; p++) {
          Array.prototype.forEach.call(links, function (el) {
            apkStyle(el, 'padding-top', pads[p] + 'px');
            apkStyle(el, 'padding-bottom', pads[p] + 'px');
            apkStyle(el, 'min-height', '0');
          });
          if (nav.scrollHeight <= nav.clientHeight + 1) break;
        }
      }
    });
  }

  function render() {
    var shopScrollMemo = captureShopDrawerScroll();
    // v1.86.0：整树重绘前记住回忆照片网格的滚动位置，布局落定后还原
    // （后台同步 10s 轮询一旦触发重绘，不会再把用户拖到一半的照片墙弹回顶部）
    var memScrollMemo = 0;
    if (document.documentElement.getAttribute('data-view') === 'memories') {
      var mgOld = document.querySelector('.memory-grid');
      if (mgOld) memScrollMemo = mgOld.scrollTop || 0;
    }
    // v1.69.7：render() 会把 #app 整棵重建，成长总览滑到底部后只要有一次
    // 轮询 / 打卡触发重绘，滚动位置就归零（用户反馈「不久就自动弹回」）。
    // 同一页面内重绘前记下滚动位置，重绘后原样恢复；切模块时自然从头开始。
    var prevPage = apkScrollMemo.page;
    var samePage = isTabletLike() && prevPage === apkPageKey();
    if (isTabletLike()) captureApkScroll();
    if (!autoFitRendering) autoFitHops = 0;
    // CSS 按同一档位决定大屏是否显示首尾页等快捷按钮
    document.documentElement.setAttribute('data-band', screenBand());
    if (ROLE === 'parent' && !parentUnlocked()) { renderParentLock(); return; }
    upgradeSpinLedger();
    if (bgmEl && !bgmSetting().enabled) bgmPause();
    if (ROLE === 'parent') renderParent(); else renderChild();
    // 当前模块标记：给「美好回忆」背景板等视图级样式用（不参与任何业务逻辑）
    var curView = ROLE === 'parent' ? parentTab : childSection;
    document.documentElement.setAttribute('data-view', curView);
    // v1.76.0 提速：只跑当前模块用得到的布局修正，2.5s 同步轮询触发的整树重绘
    // 不再每次都做超市舞台缩放 / 转轮热区 / 照片缩略图回填 / 拖拽绑定等全套测量。
    if (curView === 'shop') fitShopDrawers();
    if (curView === 'chest') scheduleChestFit();
    if (curView === 'memories') markMemoryScene();
    // v1.69.21：任务 / 打卡日历 / 五维数据 / 审核中心背景板（整树重建后重打）
    markSceneBoards();
    if (curView === 'shop') restoreShopDrawerScroll(shopScrollMemo);
    // v1.82.0：回忆背景钉死层（视图切换时自动建 / 自动移除）
    ensureMemoryFixedBg();
    // autoFit 可能触发二次 render，动画窗口内每次都重新给新的选中项挂 class
    if (Date.now() < navPopUntil) {
      Array.prototype.forEach.call(
        document.querySelectorAll('.side-link.active, .nav-item.active'),
        function (el) { el.classList.add('jelly-pop'); }
      );
    }
    renderDemoPanel();
    // v1.69.12：卡片 HTML 里不再嵌原图，这里把缩略图回填进去（小图同步、大图异步一次）
    if (curView === 'memories') {
      applyMemoryThumbs();
      initMemoryDrag();
    }
    // v1.69.3：老 WebView 的 aspect-ratio 兜底，重绘后按实测宽度补高度
    fixAspectBoxes();
    // v1.69.7：双栏模块外框拉到底、两栏各自内部滚动；单栏页面保持整块滚动
    apkFixPanels();
    // v1.89.0：平板「任务栏」固定死（间距按实测压缩，禁止任何方向滑动）
    fixTabletNav();
    // v1.82.0：跑完所有布局兜底后再锁一次超市主内容区，背景图彻底不能拖动
    lockShopBackground();
    // v1.86.0：美好回忆绝对定位布局（单层背景 + 绝对铺满的照片网格）+ 还原滚动位置
    if (curView === 'memories') {
      scheduleMemoryLayout();
      if (memScrollMemo > 0) {
        var mgNew = document.querySelector('.memory-grid');
        if (mgNew) mgNew.scrollTop = memScrollMemo;
      }
    }
    if (samePage) restoreApkScroll();
    // v1.69.7：字符串层已处理过所有文本，不再全树遍历 DOM（性能）
    // 布局落定后实测空白，必要时把每页条数调大并去掉多余分页
    scheduleAutoFit();
    lockParentOverview();
    requestAnimationFrame(fitParentDomain);
    /* v1.69.33：整树重绘后 DOM 全是新节点，再自愈一次选中态，
       保证主题色点 / 头像外框永远与当前主题、当前孩子一致。 */
    syncThemeUI();
    // v1.70.0：爆米花影院模块挂载。只有当前 tab 是该模块时才有 #popcornRoot。
    // mount 内部按节点引用判断是否重建，2.5s 定时重绘不会重复拉片源。
    if (window.Popcorn) {
      // v1.71.0：孩子端只读海报墙，不能添加/删除片源
      if (window.Popcorn.setReadOnly) window.Popcorn.setReadOnly(ROLE !== 'parent');
      var popRoot = document.getElementById('popcornRoot');
      if (popRoot) window.Popcorn.mount(popRoot);
    }
  }

  function renderDemoPanel() {
    document.getElementById('demoRoleText').textContent = ROLE === 'parent' ? '家长电脑端' : '孩子移动端';
    document.getElementById('demoThemes').innerHTML = apkHTML(themeDotsHTML());
    document.getElementById('demoVersionText').textContent = 'v' + APP_VERSION;
    setSync(syncOnline);
  }

  function addLog(text) {
    state.log.unshift({ text: text, at: Date.now() });
    if (state.log.length > 60) state.log.length = 60;
  }

  function handleClick(e) {
    var emojiBtn = e.target.closest('[data-emoji]');
    if (emojiBtn) {
      var iconInput = document.querySelector('[data-icon-input]');
      if (iconInput) iconInput.value = emojiBtn.dataset.emoji;
      // 点选后高亮当前图标
      Array.prototype.forEach.call(
        emojiBtn.parentNode.querySelectorAll('.emoji-pick'),
        function (btn) { btn.classList.toggle('active', btn === emojiBtn); }
      );
      // 五维图标：点选图标时同步「所属维度」下拉
      var dom = emojiBtn.dataset.domain;
      if (dom) {
        ['newDailyDomain', 'newTaskDomain'].forEach(function (fieldId) {
          var sel = document.getElementById(fieldId);
          if (sel) sel.value = dom;
        });
      }
      return;
    }

    var themePickBtn = e.target.closest('[data-theme-pick]');
    if (themePickBtn) {
      pendingChildTheme = normalizeThemeKey(themePickBtn.dataset.themePick);
      document.querySelectorAll('.child-theme-pick .theme-dot').forEach(function (dot) {
        dot.classList.toggle('active', dot.dataset.themePick === pendingChildTheme);
      });
      return;
    }

    var themeBtn = e.target.closest('[data-theme]');
    if (themeBtn) { applyTheme(themeBtn.dataset.theme, true); return; }

    var el = e.target.closest('[data-act]');
    if (!el) return;
    var act = el.dataset.act;
    var id = el.dataset.id;

    // v1.70.0：爆米花影院模块的事件交给独立模块处理（不进入主业务逻辑）
    if (act.indexOf('pop-') === 0 && window.Popcorn) {
      window.Popcorn.handle(act, el); return;
    }

    if (act === 'close') { closeModal(); return; }
    // 预览改版：左右牌子弹出抽屉，互斥（点一个另一个缩回），不遮中间人物。
    if (act === 'shop-open-products' || act === 'shop-open-vouchers') {
      shopDrawerOpen = (act === 'shop-open-products') ? 'products' : 'vouchers';
      Array.prototype.forEach.call(document.querySelectorAll('.shop-drawer'), function (d) {
        d.classList.toggle('open', d.dataset.drawer === shopDrawerOpen);
      });
      fitShopNames();
      syncShopDrawerZ();
      return;
    }
    if (act === 'shop-close-drawer') {
      shopDrawerOpen = '';
      var drawerEl = el.closest ? el.closest('.shop-drawer') : null;
      if (drawerEl) drawerEl.classList.remove('open');
      syncShopDrawerZ();
      return;
    }
    if (act === 'toggle-bgm') {
      var bc = bgmSetting();
      state.bgm = { enabled: !bc.enabled };
      if (state.bgm.enabled) bgmPlayNow(); else bgmPause();
      persist();
      return;
    }
    if (act === 'toggle-sound') {
      var sc = soundSetting();
      state.sound = { enabled: !sc.enabled, key: sc.key };
      persist();
      render();
      if (state.sound.enabled) playUiSound(sc.key);  // 打开时立刻给一声反馈
      return;
    }
    if (act === 'pick-sound') {
      var sKey = el.dataset.key;
      if (soundKeys().indexOf(sKey) < 0) return;
      if (!state.sound || typeof state.sound !== 'object') state.sound = {};
      state.sound.key = sKey;
      state.sound.enabled = true;
      persist();
      playUiSound(sKey);                              // 试听并保存
      Array.prototype.forEach.call(document.querySelectorAll('.sound-chip'), function (b) {
        b.classList.toggle('active', b.dataset.key === sKey);
      });
      Array.prototype.forEach.call(document.querySelectorAll('[data-act="toggle-sound"]'), function (b) {
        b.textContent = '已开启 · 点此关闭';
        b.classList.remove('btn-primary');
        b.classList.add('btn-ghost');
      });
      return;
    }
    if (act === 'open-parent-gate') { openParentGate(); return; }
    if (act === 'check-parent-pin') {
      var pinInput = document.getElementById('parentPinInput');
      var pinError = document.getElementById('parentPinError');
      if (pinInput && pinInput.value === parentPin()) {
        markParentUnlocked();          // v1.58.0：本次会话内不再重复问密码
        closeModal();
        lockGateShown = false;
        // 已经在 ?role=parent 上（锁屏拦截）就地渲染；从孩子端切过来的才需要跳转
        if (ROLE === 'parent') render(); else location.href = '?role=parent';
      } else {
        if (pinError) pinError.textContent = '密码不对，再试一次～';
        if (pinInput) { pinInput.value = ''; pinInput.focus(); }
      }
      return;
    }
    if (act === 'exit-to-child') { clearParentUnlocked(); location.href = '?role=child'; return; }
    if (act === 'open-pin-settings') { openPinSettings(); return; }
    // v1.69.11：首启第 1 步 → 存好家长密码后立刻接第 2 个弹窗「新增孩子」
    if (act === 'onboard-pin-next') {
      var obPinInput = document.getElementById('onboardPin');
      var obPin = obPinInput ? obPinInput.value.trim() : '';
      var obErr = document.getElementById('onboardPinError');
      if (!/^\d{4,8}$/.test(obPin)) {
        if (obErr) obErr.textContent = '请输入 4-8 位数字密码。';
        return;
      }
      localStorage.setItem(PIN_KEY, obPin);
      closeModal(true);              // 强制关闭，引导状态保持
      openOnboardChildModal();       // 第 2 个弹窗
      return;
    }
    if (act === 'save-parent-pin') {
      var newPinInput = document.getElementById('newParentPin');
      var newPin = newPinInput ? newPinInput.value.trim() : '';
      var pinErr = document.getElementById('pinSettingError');
      if (!/^\d{4,8}$/.test(newPin)) {
        if (pinErr) pinErr.textContent = '请输入 4-8 位数字密码。';
        return;
      }
      localStorage.setItem(PIN_KEY, newPin);
      closeModal();
      resultModal('密码已更新', '🔒', '家长模式密码已改为 ' + newPin + '，请记住新密码。');
      return;
    }
    // v1.58.0：离开家长端就清掉本会话的放行标记，再回到 ?role=parent 仍要验密码
    if (act === 'back-child') { clearParentUnlocked(); location.href = '?role=child'; return; }
    if (act === 'open-task') { openTask(id); return; }
    if (act === 'open-review') {
      if (el.dataset.kind === 'daily') openDailyReview(id); else openReview(id);
      return;
    }
    if (act === 'tab') {
      parentTab = el.dataset.tab; resetPages(); closeModal(); popActiveNav(parentTab); render();
      // v1.70.0：进入爆米花影院时加载片源配置与媒体库（只做一次，其它模块零开销）
      if (parentTab === 'popcorn' && window.Popcorn) window.Popcorn.onTab();
      return;
    }
    if (act === 'filter') { parentFilter = el.dataset.filter; resetPages(); render(); return; }
    if (act === 'page') { gotoPage(el.dataset.list || 'review', Number(el.dataset.page) || 1); return; }
    if (act === 'page-picker') {
      openPagePicker(el.dataset.list || 'review', Number(el.dataset.page) || 1, Number(el.dataset.pages) || 1);
      return;
    }
    if (act === 'page-jump') {
      var jumpKind = el.dataset.list || 'review';
      var jumpInput = document.querySelector('[data-page-input="' + jumpKind + '"]');
      pageState[jumpKind] = Number(jumpInput && jumpInput.value) || 1;
      render();
      return;
    }
    if (act === 'child-nav') {
      childSection = el.dataset.section; resetPages(); closeModal(); popActiveNav(childSection); render();
      // v1.71.0：点开孩子端爆米花时加载家长已配好的片源与海报
      if (childSection === 'popcorn' && window.Popcorn) window.Popcorn.onTab();
      return;
    }
    if (act === 'switch-child') {
      /* v1.69.32：删除独立 ✎ 编辑键，恢复「双击头像即可编辑」。
         单击仍一律立即切换（v1.69.30 修的「点了没反应」不能退化），双击改用
         「同 id 短间隔二次点击」自行判定：单击会整树 render 重建 DOM，原生
         dblclick 的 target 常被换掉，导致双击编辑时灵时不灵。
         只有家长端 .child-avatar-wrap 内的头像才允许双击编辑（权限边界不变）。 */
      var tapNow = Date.now();
      var canEdit = !!(el.closest && el.closest('.child-avatar-wrap'));
      var isDbl = canEdit && lastChildTapId === id && (tapNow - lastChildTapAt) < 380;
      lastChildTapId = id; lastChildTapAt = tapNow;
      if (id === state.activeChildId) {
        if (isDbl) openEditChildModal(id);
        return;
      }
      state.activeChildId = id;
      applyTheme(activeTheme(), false, true);  // 主题跟随孩子，先换配色再统一渲染
      persist();                               // persist 内部会 render
      syncChildAvatarRing();                   // 显式同步选中外框，双保险
      render();
      return;
    }
    if (act === 'add-child-modal') { openAddChildModal(); return; }
    if (act === 'edit-child-modal') { openEditChildModal(id); return; }
    if (act === 'ask-delete-child') { openDeleteChildModal(id); return; }
    if (act === 'mem-stage') {
      memStage = el.dataset.grade;
      // v1.56.0：所有阶段已经铺在同一页里，标签只负责把视图滚到对应阶段
      var allWrap = document.querySelector('.grade-list.all-stages');
      if (allWrap) {
        Array.prototype.forEach.call(document.querySelectorAll('.stage-tab'), function (t) {
          t.classList.toggle('active', t.dataset.grade === memStage);
        });
        var blk = allWrap.querySelector('.grade-block[data-grade="' + memStage + '"]');
        if (blk && blk.scrollIntoView) blk.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      pageState.memory = 1; pageState.childMemory = 1; render(); return;
    }
    if (act === 'ask-delete-memory') { openDeleteMemoryModal(id); return; }
    if (act === 'delete-memory-card') {
      var delMem = (state.memories || []).find(function (x) { return x.id === id; });
      if (!delMem) { closeModal(); return; }
      bury(id);
      if (hasPhotoOf(delMem)) dropPhoto(id);   // v1.69.34：连外置原图一起清掉
      state.memories = state.memories.filter(function (x) { return x.id !== id; });
      addLog('删除记忆点：' + delMem.title);
      closeModal();
      persist();
      resultModal('已删除', '🗑️', '「' + delMem.title + '」已从美好回忆中移除。');
      return;
    }
    if (act === 'delete-child') {
      if (state.children.length <= 1) {
        closeModal();
        resultModal('无法删除', '🙂', '至少要保留一个孩子，不能把最后一个也删掉。');
        return;
      }
      var delChild = state.children.find(function (x) { return x.id === id; });
      if (!delChild) { closeModal(); return; }
      // v1.69.8：删除孩子时把属于这个孩子的全部数据一并清掉，并逐条写墓碑。
      // 只删不写墓碑的话，同 WiFi 同步时另一台设备的旧快照会按「并集合并」把它们全复活。
      bury(id);
      var ownedByDel = function (x) {
        return x && (x.childId === id || x.childName === delChild.name);
      };
      // v1.69.12：回忆也按孩子归属，删孩子时连 TA 的相册一起清并逐条写墓碑
      ['tasks', 'dailyTasks', 'vouchers', 'dailyReviews', 'chestHistory', 'ledger', 'memories'].forEach(function (k) {
        (state[k] || []).forEach(function (x) { if (ownedByDel(x) && x.id) bury(x.id); });
        state[k] = (state[k] || []).filter(function (x) { return !ownedByDel(x); });
      });
      ((state.shop && state.shop.orders) || []).forEach(function (o) {
        if (ownedByDel(o) && o.id) bury(o.id);
      });
      if (state.shop) {
        state.shop.orders = (state.shop.orders || []).filter(function (o) { return !ownedByDel(o); });
      }
      ['makeups', 'spin', 'chestOpened'].forEach(function (k) {
        if (state[k]) delete state[k][id];
      });
      state.children = state.children.filter(function (x) { return x.id !== id; });
      if (state.activeChildId === id) state.activeChildId = state.children[0].id;
      if (calCursor) calCursor = null;
      addLog('删除孩子：' + delChild.name + '（任务、券、审核、转轮、美好回忆与星币流水已一并清除）');
      closeModal();
      persist();
      resultModal('已删除', '🗑️', '「' + delChild.name + '」的档案与全部相关数据已移除。');
      return;
    }
    if (act === 'pick-child-avatar') {
      var avatarUpload = document.getElementById('childAvatarUpload');
      if (avatarUpload) avatarUpload.click();
      return;
    }
    if (act === 'pick-child-gender') {
      pendingChildGender = el.dataset.gender === 'girl' ? 'girl' : 'boy';
      document.querySelectorAll('.gender-pick').forEach(function (b) {
        b.classList.toggle('active', b.dataset.gender === pendingChildGender);
      });
      return;
    }
    if (act === 'cal-prev') { shiftCalendar(-1); return; }
    if (act === 'cal-next') { shiftCalendar(1); return; }
    if (act === 'cal-today') { resetCalendar(); return; }
    if (act === 'cal-day') { if (!el.disabled && el.dataset.date) openMakeupModal(el.dataset.date); return; }
    if (act === 'save-makeup') {
      var mkDate = el.dataset.date;
      var mkChildId = el.dataset.child;
      var mkChild = state.children.find(function (c) { return c.id === mkChildId; }) || activeChild();
      var added = 0, removed = 0, delta = 0, pickedIds = [];
      Array.prototype.forEach.call(modalInner.querySelectorAll('[data-makeup-id]'), function (box) {
        var t = (state.dailyTasks || []).find(function (x) { return x.id === box.dataset.makeupId; });
        if (!t) return;
        if (box.checked) pickedIds.push(t.id);
        var was = dailyDoneAt(t, mkDate);
        var nowDone = box.checked;
        if (nowDone && !was) {
          t.done = t.done || {};
          t.done[mkDate] = Date.now();
          // v1.69.14：改动必须打 _u，否则 2.5s 后的定时合并会用旧快照把 done 抹掉，
          // 表现为「补签成功、重新点进去勾选全没了」。
          t._u = Math.max(Date.now(), (Number(t._u) || 0) + 1);
          delta += Number(t.stars) || 0; added++;
        } else if (!nowDone && was) {
          delete t.done[mkDate];
          t._u = Math.max(Date.now(), (Number(t._u) || 0) + 1);
          delta -= Number(t.stars) || 0; removed++;
        } else if (nowDone) {
          t._u = Math.max(Date.now(), (Number(t._u) || 0) + 1);
        }
      });
      // 勾选明细单独存一份，作为补签弹窗回显的凭据（不再依赖易被覆盖的 t.done）。
      state.makeups = state.makeups || {};
      var mk = state.makeups[mkChildId] = state.makeups[mkChildId] || {};
      if (pickedIds.length) mk[mkDate] = { ids: pickedIds };
      else {
        var mkAny = dailyActiveOf(mkChildId).some(function (x) { return dailyDoneAt(x, mkDate); });
        if (!mkAny) delete mk[mkDate];
      }
      if (added || removed) {
        mkChild.stars = Math.max(0, (Number(mkChild.stars) || 0) + delta);
        pushLedger(mkChild, delta, 'makeup');
        addLog(mkChild.name + ' · ' + formatDateCN(mkDate) + ' 补签 ' + added + ' 项' +
          (removed ? '，撤销 ' + removed + ' 项' : ''));
      }
      closeModal();
      persist();
      /* v1.69.29：真机老 WebView 上有「保存后首帧仍是旧颜色、切换回来才更新」
         的时序竞态（persist 的 render 与同步合并 / autoFit 二次 render 交错）。
         布局落定前后各幂等重绘一次，保证日历立刻按最新 makeups 着色。 */
      if (window.requestAnimationFrame) requestAnimationFrame(function () { render(); });
      setTimeout(function () { render(); }, 80);
      if (added || removed) {
        resultModal('补签成功', '📅', formatDateCN(mkDate) + ' 已补签 ' + added + ' 项，星币 ' +
          (delta >= 0 ? '+' : '') + delta + '，打卡日历已更新。');
      } else {
        resultModal('没有变化', '📅', '这一天的打卡状态没有改变。');
      }
      return;
    }
    if (act === 'add-task-modal') { openAddTaskModal(); return; }
    if (act === 'add-memory-modal') { openAddMemoryModal(); return; }
    if (act === 'save-child') {
      var nameInput = document.getElementById('newChildName');
      var name = nameInput ? nameInput.value.trim() : '';
      if (!name) { if (nameInput) nameInput.focus(); return; }
      var photoHint = document.getElementById('childAvatarHint');
      // v1.69.11：新装首启引导里允许先不传头像（稍后在孩子头像处补），
      // 否则第一次打开 APP 手上没有照片，会永远卡在「请先选择一张头像照片」。
      if (!pendingChildPhoto && !onboardingActive) {
        if (photoHint) { photoHint.textContent = '请先选择一张头像照片'; photoHint.classList.add('warn'); }
        return;
      }
      var encourageEl = document.getElementById('newChildEncourage');
      var encourage = encourageEl && encourageEl.value.trim()
        ? encourageEl.value.trim() : DEFAULT_ENCOURAGE;
      var newChild = {
        id: 'c' + Date.now(), name: name,
        avatar: pendingChildGender === 'girl' ? '👧' : '👦',
        gender: pendingChildGender, encourage: encourage,
        photo: pendingChildPhoto || null, stars: 0, streak: 0,
        theme: pendingChildTheme
      };
      pendingChildPhoto = null;
      childPhotoMode = 'add';
      editingChildId = null;
      state.children.push(newChild);
      state.activeChildId = newChild.id;
      state.makeups = state.makeups || {};
      state.makeups[newChild.id] = {};
      state.dailyTasks = (state.dailyTasks || []).concat(defaultDailyTasks(newChild.id));
      // v1.69.14：新孩子的三个阶段默认各有几个记忆点，回忆页不会是一片空白。
      state.memories = (state.memories || []).concat(defaultMemoriesForChild(newChild.id));
      // v1.69.11：纯净包 defaultState 会先造一个占位孩子「宝贝」(id c1)。
      // 引导新增的才是用户真正的第一个孩子，把占位档案连同它名下的每日任务一起清掉，
      // 避免首启结束后莫名多出一个「宝贝」。purgeOrphans 只清非 live childId 的数据。
      if (onboardingActive) {
        state.children = state.children.filter(function (x) {
          return !(x.id === 'c1' && x.name === '宝贝' && !x.photo);
        });
        if (typeof purgeOrphans === 'function') purgeOrphans(state);
      }
      addLog('新增孩子：' + name);
      var wasOnboarding = onboardingActive;
      closeModal(wasOnboarding ? true : undefined);
      applyTheme(activeTheme(), false, true);
      persist();
      if (wasOnboarding) finishOnboarding();
      resultModal('孩子已添加', '🎉', wasOnboarding
        ? '已为「' + name + '」建立独立档案，现在可以开始使用啦！'
        : '已为「' + name + '」建立独立档案，头像、星币与专属主题色都已同步。');
      return;
    }
    if (act === 'save-child-edit') {
      var editChild = state.children.find(function (x) { return x.id === editingChildId; });
      if (!editChild) { closeModal(); return; }
      var editNameEl = document.getElementById('newChildName');
      var editName = editNameEl ? editNameEl.value.trim() : '';
      if (!editName) { if (editNameEl) editNameEl.focus(); return; }
      editChild.name = editName;
      if (pendingChildPhoto) editChild.photo = pendingChildPhoto;
      editChild.theme = pendingChildTheme;
      editChild.gender = pendingChildGender;
      editChild.avatar = pendingChildGender === 'girl' ? '👧' : '👦';
      var editEncourageEl = document.getElementById('newChildEncourage');
      editChild.encourage = editEncourageEl && editEncourageEl.value.trim()
        ? editEncourageEl.value.trim() : DEFAULT_ENCOURAGE;
      addLog('编辑孩子：' + editName);
      closeModal();
      pendingChildPhoto = null;
      childPhotoMode = 'add';
      editingChildId = null;
      if (editChild.id === state.activeChildId) applyTheme(activeTheme(), false, true);
      persist();
      resultModal('已保存', '🎉', '「' + editName + '」的头像、昵称与主题色已更新。');
      return;
    }
    if (act === 'save-task') {
      var titleInput = document.getElementById('newTaskTitle');
      var title = titleInput ? titleInput.value.trim() : '';
      if (!title) { if (titleInput) titleInput.focus(); return; }
      var iconInput = document.getElementById('newTaskIcon');
      var catInput = document.getElementById('newTaskCategory');
      var taskDomainInput = document.getElementById('newTaskDomain');
      var starsInput = document.getElementById('newTaskStars');
      var expInput = document.getElementById('newTaskExp');
      var stepsInput = document.getElementById('newTaskSteps');
      var steps = stepsInput ? stepsInput.value.split('\n').map(function (s) { return s.trim(); }).filter(Boolean) : [];
      state.tasks.push({
        id: 't' + Date.now(), childId: activeChild().id, title: title,
        icon: (iconInput && iconInput.value.trim()) || '🤝',
        domain: (taskDomainInput && taskDomainInput.value) || '德',
        category: (catInput && catInput.value) || '亲子活动',
        stars: Math.max(1, Number(starsInput && starsInput.value) || 3),
        exp: Math.max(1, Number(expInput && expInput.value) || 15),
        steps: steps,   // v1.69.8：电脑端已删掉步骤输入框，不再硬塞默认步骤
        status: 'todo', submittedAt: null, reviewedAt: null, proofText: '', note: ''
      });
      addLog('新增特殊任务：' + title);
      closeModal();
      persist();
      resultModal('特殊任务已添加', '⭐', '「' + title + '」已同步到孩子端，孩子可以在任务列表里看到。');
      return;
    }
    if (act === 'add-daily-modal') { openAddDailyModal(); return; }
    if (act === 'save-daily') {
      var dTitleEl = document.getElementById('newDailyTitle');
      var dTitle = dTitleEl ? dTitleEl.value.trim() : '';
      if (!dTitle) { if (dTitleEl) dTitleEl.focus(); return; }
      var dIcon = document.getElementById('newDailyIcon');
      var dDomain = document.getElementById('newDailyDomain');
      var dStars = document.getElementById('newDailyStars');
      var dExp = document.getElementById('newDailyExp');
      var dNote = document.getElementById('newDailyNote');
      state.dailyTasks = state.dailyTasks || [];
      state.dailyTasks.push({
        // v1.69.14：不再读「所属孩子」下拉，直接归属当前打开的孩子。
        id: 'd' + Date.now(), childId: activeChild().id,
        title: dTitle, icon: (dIcon && dIcon.value.trim()) || '📅',
        domain: (dDomain && dDomain.value) || '德',
        stars: Math.max(1, Number(dStars && dStars.value) || 2),
        exp: Math.max(1, Number(dExp && dExp.value) || (Number(dStars && dStars.value) || 2) * 5),
        note: (dNote && dNote.value.trim()) || '每天坚持一点点',
        off: false, done: {}
      });
      addLog('新增每日任务：' + dTitle);
      closeModal();
      persist();
      resultModal('每日任务已添加', '📅', '「' + dTitle + '」已同步到孩子端，每天都能打卡啦。');
      return;
    }
    if (act === 'edit-daily') { openEditDailyModal(id); return; }
    if (act === 'save-daily-edit') {
      var edTask = (state.dailyTasks || []).find(function (x) { return x.id === id; });
      if (!edTask) return;
      var edTitleEl = document.getElementById('newDailyTitle');
      var edTitle = edTitleEl ? edTitleEl.value.trim() : '';
      if (!edTitle) { if (edTitleEl) edTitleEl.focus(); return; }
      var edIcon = document.getElementById('newDailyIcon');
      var edDomain = document.getElementById('newDailyDomain');
      var edStars = document.getElementById('newDailyStars');
      var edExp = document.getElementById('newDailyExp');
      var edNote = document.getElementById('newDailyNote');
      edTask.title = edTitle;
      edTask.icon = (edIcon && edIcon.value.trim()) || '🤝';
      edTask.domain = (edDomain && edDomain.value) || '德';
      edTask.stars = Math.max(1, Number(edStars && edStars.value) || 2);
      edTask.exp = Math.max(1, Number(edExp && edExp.value) || edTask.stars * 5);
      // v1.69.14：编辑任务不再改归属，保持它原本属于的那个孩子。
      edTask.childId = edTask.childId || activeChild().id;
      edTask.note = (edNote && edNote.value.trim()) || '每天坚持一点点';
      addLog('编辑每日任务：' + edTitle);
      closeModal();
      persist();
      resultModal('已保存修改', '✏️', '「' + edTitle + '」的修改已同步到孩子端。');
      return;
    }
    if (act === 'delete-task') {
      var delTask = state.tasks.find(function (x) { return x.id === id; });
      if (!delTask) return;
      bury(id);
      state.tasks = state.tasks.filter(function (x) { return x.id !== id; });
      addLog('删除特殊任务：' + delTask.title);
      persist();
      resultModal('已删除', '🗑️', '「' + delTask.title + '」已从任务管理中移除。');
      return;
    }

    /* 小卖部：商品管理与星币兑换 */
    if (act === 'add-shop-modal') { openAddShopModal(); return; }
    if (act === 'edit-shop') { openEditShopModal(id); return; }
    if (act === 'save-shop' || act === 'save-shop-edit') {
      var shNameEl = document.getElementById('shopName');
      var shName = shNameEl ? shNameEl.value.trim() : '';
      if (!shName) { if (shNameEl) shNameEl.focus(); return; }
      var shIcon = document.getElementById('shopIcon');
      var shPrice = document.getElementById('shopPrice');
      var shNote = document.getElementById('shopNote');
      var payload = {
        name: shName,
        icon: (shIcon && shIcon.value.trim()) || SHOP_ICONS[0],
        price: Math.max(1, Number(shPrice && shPrice.value) || 10),
        note: (shNote && shNote.value.trim()) || ''
      };
      var sh = shopData();
      if (act === 'save-shop-edit') {
        var shItem = sh.items.find(function (x) { return x.id === id; });
        if (shItem) {
          Object.keys(payload).forEach(function (k) { shItem[k] = payload[k]; });
          delete shItem.stock;
        }
        addLog('编辑商品：' + shName);
      } else {
        payload.id = 's' + Date.now();
        sh.items.push(payload);
        addLog('上架商品：' + shName);
      }
      closeModal();
      persist();
      resultModal(act === 'save-shop-edit' ? '商品已更新' : '商品已上架', '🏪',
        '「' + shName + '」已同步到孩子端快乐超市。');
      return;
    }
    // v1.69.19：下架商品加二次确认，避免家长一按删除就误删（原来直接删、无任何保底）
    if (act === 'delete-shop') {
      var delShopItem = shopData().items.find(function (x) { return x.id === id; });
      if (!delShopItem) return;
      openModal('<div class="modal-top"><h3 id="modalTitle">🗑️ 下架商品</h3></div>' +
        '<div class="modal-body"><div class="big-emoji">' + shopIconHTML(delShopItem.icon) + '</div>' +
        '<p>确定要删除「<b>' + esc(delShopItem.name) + '</b>」吗？</p>' +
        '<div class="proof">售价 ⭐ ' + delShopItem.price + ' 星币<br>删除后孩子端将看不到这件商品，已兑换的奖券不受影响。此操作不能撤销。</div></div>' +
        '<div class="modal-foot"><button class="btn btn-ghost" data-act="close">取消</button>' +
        '<button class="btn btn-danger" data-act="confirm-delete-shop" data-id="' + esc(id) + '">确认删除</button></div>');
      return;
    }
    if (act === 'confirm-delete-shop') {
      var shBefore = shopData().items.length;
      state.shop.items = shopData().items.filter(function (x) { return x.id !== id; });
      if (state.shop.items.length !== shBefore) { addLog('下架商品'); closeModal(); persist(); }
      else closeModal();
      resultModal('已删除', '🗑️', '商品已从快乐超市下架。');
      return;
    }
    if (act === 'buy-item') {
      var buyItem = shopData().items.find(function (x) { return x.id === id; });
      if (!buyItem) return;
      var buyer = activeChild();
      if (buyer.stars < buyItem.price) {
        resultModal('星币不够', '⭐', '还差 ' + (buyItem.price - buyer.stars) +
          ' 颗星币，再去完成几个任务吧！');
        return;
      }
      buyer.stars -= buyItem.price;
      pushLedger(buyer, -buyItem.price, 'shop');
      var orderId = 'o' + Date.now();
      var orderAt = Date.now();
      shopData().orders.unshift({
        id: orderId, itemId: buyItem.id, name: buyItem.name,
        icon: buyItem.icon, price: buyItem.price,
        childId: buyer.id, childName: buyer.name, at: orderAt
      });
      issueVoucher({
        childId: buyer.id, childName: buyer.name, source: 'shop', sourceId: orderId,
        name: buyItem.name, icon: buyItem.icon, price: buyItem.price, at: orderAt
      });
      addLog(buyer.name + ' 兑换了「' + buyItem.name + '」，花费 ' + buyItem.price + ' 星币，获得兑奖券');
      persist();
      resultModal('兑换成功！', '🎫', '「' + buyItem.name + '」已换成 1 张兑奖券，还剩 ⭐ ' + buyer.stars +
        ' 星币。请家长在「快乐超市 → 兑换券」中核销后领取奖励～');
      return;
    }
    if (act === 'redeem-voucher') {
      var voucher = voucherData().find(function (v) { return v.id === id; });
      if (!voucher || voucher.status === 'redeemed') return;
      var owner = state.children.find(function (c) { return c.id === voucher.childId; });
      // v1.69.38：核销确认弹窗去掉商品图片，只保留文字说明，避免大图挤占确认按钮空间
      openModal('<div class="modal-top"><h3 id="modalTitle">🎫 核销兑奖券</h3></div>' +
        '<div class="modal-body">' +
        '<p>确认已把「<b>' + esc(voucher.name) + '</b>」奖励交给 <b>' + esc(voucher.childName || (owner && owner.name) || '孩子') + '</b> 了吗？</p>' +
        '<div class="proof">来源：' + (voucher.source === 'shop' ? '快乐超市兑换' : '星币转轮（历史奖品）') + '<br>核销后状态将变为「已核销」，不能撤销。</div></div>' +
        '<div class="modal-foot"><button class="btn btn-ghost" data-act="close">取消</button>' +
        '<button class="btn btn-primary" data-act="confirm-redeem" data-id="' + esc(voucher.id) + '">确认已交付并核销</button></div>');
      return;
    }
    if (act === 'confirm-redeem') {
      var redeemedVoucher = voucherData().find(function (v) { return v.id === id; });
      if (!redeemedVoucher || redeemedVoucher.status === 'redeemed') { closeModal(); return; }
      redeemedVoucher.status = 'redeemed';
      redeemedVoucher._u = Date.now();
      redeemedVoucher.redeemedAt = Date.now();
      addLog((redeemedVoucher.childName || '孩子') + ' 的兑奖券已核销：' + redeemedVoucher.name);
      closeModal();
      persist();
      resultModal('核销完成', '✅', '「' + redeemedVoucher.name + '」已交付，这张兑奖券已从待核销列表消失，核销记录已保留。');
      return;
    }
    if (act === 'export-album') { exportAlbum(el.dataset.grade); return; }

    /* ---------------- 宝箱抽奖 ---------------- */
    if (act === 'add-prize-modal') { openAddPrizeModal(el.dataset.tier || 'common'); return; }
    if (act === 'save-prize') {
      var prizeNameEl = document.getElementById('prizeName');
      var prizeName = prizeNameEl ? prizeNameEl.value.trim() : '';
      if (!prizeName) { if (prizeNameEl) prizeNameEl.focus(); return; }
      var prizeTierEl = document.getElementById('prizeTier');
      var prizeIconEl = document.getElementById('prizeIcon');
      var prizeTier = (prizeTierEl && prizeTierEl.value) || 'common';
      state.chestPool = chestPool().concat([{
        id: 'p' + Date.now(), tier: prizeTier,
        icon: (prizeIconEl && prizeIconEl.value.trim()) || '🎁', name: prizeName
      }]);
      addLog('奖池新增：' + chestTier(prizeTier).label + ' · ' + prizeName);
      closeModal();
      persist();
      resultModal('奖品已添加', '🎁', '「' + prizeName + '」已加入' + chestTier(prizeTier).label + '奖池。');
      return;
    }
    if (act === 'delete-prize') {
      var pool = chestPool();
      if (pool.length <= 1) {
        resultModal('留一份吧', '🙂', '奖池至少要保留 1 份奖品，可以先添加新的再删除。');
        return;
      }
      bury(id);
      state.chestPool = pool.filter(function (x) { return x.id !== id; });
      addLog('奖池删除 1 份奖品');
      persist();
      return;
    }
    if (act === 'reset-chest-pool') {
      state.chestPool = defaultChestPool();
      addLog('奖池恢复默认');
      persist();
      resultModal('已恢复默认奖池', '🎁', '普通 / 稀有 / 特殊概率恢复为 60% / 30% / 10%。');
      return;
    }
    // v1.69.20：场景版档位设置抽屉（只切 class，不重绘，避免打断旋转动画）
    if (act === 'chest-tier-toggle') {
      var tierDrawer = document.querySelector('.cw-tier-drawer');
      chestTiersOpen = !chestTiersOpen;
      if (tierDrawer) tierDrawer.classList.toggle('open', chestTiersOpen);
      var tierBtn = document.querySelector('.cw-tier-btn');
      if (tierBtn) tierBtn.setAttribute('aria-expanded', chestTiersOpen ? 'true' : 'false');
      return;
    }
    if (act === 'reset-chest-tiers') {
      state.chestTiers = normalizeChestTiers();
      addLog('星币转轮概率恢复默认 6:3:1');
      persist();
      resultModal('已恢复默认 6:3:1', '🎡', '普通 60% / 稀有 30% / 特殊 10%，抽奖概率已同步。');
      return;
    }
    if (act === 'draw-chest') {
      if (wheelSpinning) return;
      var drawer = activeChild();
      // v1.65.0：连续打卡每满 7 天 +1 次，次数用完就不能再转
      if (chestAvailable(drawer.id) <= 0) {
        var streakNow = dailyStreak(drawer.id);
        resultModal('还没有转轮次数', '🎟️',
          '连续打卡每满 7 天会 +1 次转轮次数。当前连续 ' + streakNow + ' 天，再连续 ' +
          chestNeedDays(drawer.id) + ' 天就能 +1 次；当天完成任意 1 项每日任务（或补签）都算打卡。');
        return;
      }
      var spin = drawWheelStars();
      var spinBtn = el.closest ? el.closest('[data-act="draw-chest"]') : null;
      var wheelEl = document.getElementById('chestWheel');
      wheelSpinning = true;
      if (spinBtn) spinBtn.disabled = true;
      playSpinSound();
      // 盘面不按档位分区，旋转角度仅作动画效果
      if (wheelEl) {
        var current = wheelRotation % 360;
        var target = (360 - spin.angle) % 360;
        var delta = (target - current + 360) % 360;
        wheelRotation += 360 * 5 + delta;
        wheelEl.classList.add('spinning');
        if (wheelEl.parentElement) wheelEl.parentElement.classList.add('spinning');
        wheelEl.style.transition = 'transform 4.2s cubic-bezier(.12,.72,.12,1)';
        wheelEl.style.transform = 'rotate(' + wheelRotation + 'deg)';
      }
      var finishSpin = function () {
        wheelSpinning = false;
        var owner = state.children.find(function (c) { return c.id === drawer.id; }) || drawer;
        owner.stars = (Number(owner.stars) || 0) + spin.stars;
        pushLedger(owner, spin.stars, 'spin');
        state.chestHistory = state.chestHistory || [];
        var chestId = 'ch' + Date.now();
        var chestAt = Date.now();
        state.chestHistory.unshift({
          id: chestId, childId: drawer.id, childName: drawer.name,
          name: '⭐ ' + spin.stars + ' 星币', icon: '⭐', stars: spin.stars,
          tier: spin.tier, at: chestAt
        });
        // 消耗 1 次转轮次数（次数由连续打卡每满 7 天累积）
        // v1.69.7：只累加单调的 used，不再直接改 tickets，避免同步合并把次数捡回来
        var spinStore = spinStoreOf(drawer.id);
        spinStore.used = (Number(spinStore.used) || 0) + 1;
        spinStore.tickets = Math.max(0, spinStore.milestone - spinStore.used);
        state.chestOpened = state.chestOpened || {};
        state.chestOpened[drawer.id] = (Number(state.chestOpened[drawer.id]) || 0) + 1;
        addLog(drawer.name + ' 转动星币转轮，获得 ' + spin.stars + ' 星币（' + chestTier(spin.tier).label + '），已直接到账');
        persist();
        resultModal('转到 ⭐ ' + spin.stars + ' 星币！', '🎉',
          chestTier(spin.tier).label + '档位（' + chestTier(spin.tier).min + '–' + chestTier(spin.tier).max +
          '）· 星币已加到 ' + drawer.name + ' 的余额，不会进入奖品兑换。');
      };
      if (wheelEl) setTimeout(finishSpin, 4300);
      else finishSpin();
      return;
    }

    if (act === 'toggle-daily') {
      var dTask = (state.dailyTasks || []).find(function (item) { return item.id === id; });
      if (!dTask) return;
      var dKey = dayKey();
      var dOwner = state.children.find(function (c) { return c.id === dTask.childId; }) || activeChild();
      // 已通过审核：允许撤回（收回星币与打卡记录）
      if (dailyDoneAt(dTask, dKey)) {
        delete dTask.done[dKey];
        dOwner.stars = Math.max(0, dOwner.stars - dTask.stars);
        pushLedger(dOwner, -dTask.stars, 'undo');
        addLog(dOwner.name + ' · 取消打卡：' + dTask.title + '，收回 ' + dTask.stars + ' 颗星');
        persist();
        return;
      }
      // 还在审核中：再点一次撤回申请
      var dPending = dailyReviewFor(dTask.id, dKey, 'pending');
      if (dPending) {
        bury(dPending.id);
        state.dailyReviews = (state.dailyReviews || []).filter(function (r) { return r.id !== dPending.id; });
        addLog(dOwner.name + ' · 撤回每日打卡审核：' + dTask.title);
        persist();
        resultModal('已撤回', '↩️', '「' + dTask.title + '」的审核申请已撤回，可以重新打卡。');
        return;
      }
      // 新打卡：进入家长端审核中心，通过后才记完成、发星币
      state.dailyReviews = state.dailyReviews || [];
      state.dailyReviews.push({
        id: 'dr' + Date.now(), childId: dTask.childId, taskId: dTask.id,
        date: dKey, at: Date.now(), status: 'pending',
        title: dTask.title, domain: dTask.domain || '德',
        stars: Number(dTask.stars) || 1,
        exp: Number(dTask.exp) || Number(dTask.stars) || 0,
        proofText: '孩子已完成今日打卡，请家长确认。', note: ''
      });
      addLog(dOwner.name + ' · 每日打卡待审核：' + dTask.title);
      persist();
      resultModal('已提交审核', '📨',
        '「' + dTask.title + '」已发送到家长端审核中心，通过后星币与经验才会到账～');
      return;
    }
    if (act === 'toggle-daily-off') {
      var offTask = (state.dailyTasks || []).find(function (item) { return item.id === id; });
      if (!offTask) return;
      offTask.off = !offTask.off;
      addLog((offTask.off ? '停用' : '启用') + '每日任务：' + offTask.title);
      persist();
      return;
    }
    if (act === 'delete-daily') {
      bury(id);
      state.dailyTasks = (state.dailyTasks || []).filter(function (item) { return item.id !== id; });
      addLog('删除每日任务');
      persist();
      return;
    }
    if (act === 'add-memory' || act === 'open-memory') {
      // 刚拖拽结束时不要顺带打开详情
      if (Date.now() < memDragGuardUntil) return;
      var m = (state.memories || []).find(function (item) { return item.id === id; });
      if (m && hasPhotoOf(m)) { openMemory(id); return; }
      currentMemoryId = id;
      document.getElementById('memoryUpload').click();
      return;
    }
    if (act === 'upload-memory') {
      currentMemoryId = id;
      document.getElementById('memoryUpload').click();
      return;
    }
    if (act === 'delete-memory') {
      var target = (state.memories || []).find(function (item) { return item.id === id; });
      if (target) {
        target.hasPhoto = false; target.thumb = null; target.at = null;
        target._u = Math.max(Date.now(), (Number(target._u) || 0) + 1);
        dropPhoto(id);
        persist();
      }
      openMemory(id);
      return;
    }
    if (act === 'save-memory') {
      var memTitleInput = document.getElementById('newMemoryTitle');
      var memTitle = memTitleInput ? memTitleInput.value.trim() : '';
      if (!memTitle) { if (memTitleInput) memTitleInput.focus(); return; }
      var memIcon = document.getElementById('newMemoryIcon');
      var memNote = document.getElementById('newMemoryNote');
      var memGrade = document.getElementById('newMemoryGrade');
      var memDate = document.getElementById('newMemoryDate');
      var newGrade = (memGrade && GRADES.indexOf(memGrade.value) >= 0 && memGrade.value) || memStageNow();
      state.memories.push({
        id: 'm' + Date.now(), title: memTitle,
        icon: (memIcon && memIcon.value.trim()) || '🌟',
        grade: newGrade,
        note: (memNote && memNote.value.trim()) || '珍贵的第一次，值得被记住。',
        date: (memDate && memDate.value) || '',
        // v1.69.12：新记忆点归属当前孩子，切换孩子后不会串到别人的相册里
        childId: memoryOwnerId(), _u: Date.now(),
        photo: null, at: null
      });
      memStage = newGrade;          // 新增后直接跳到该阶段，方便立刻上传照片
      pageState.memory = 1;
      closeModal();
      persist();
      resultModal('记忆点已添加', '🎞️', '「' + memTitle + '」已加入「' + newGrade + '」。');
      return;
    }
    if (act === 'save-memory-date') {
      var datedMemory = (state.memories || []).find(function (item) { return item.id === id; });
      var dateInput = document.getElementById('memoryDateInput');
      if (!datedMemory || !dateInput) return;
      datedMemory.date = dateInput.value || '';
      /* v1.87.0：条目内容变更必须打 _u。以前只改 date 不抬版本号，下一次轮询
         mergeList→pickItem 会用对端（_u 更大）的旧条目把新时间覆盖回去，
         表现为「照片时间修改后过了一会又变了」。 */
      datedMemory._u = Math.max(Date.now(), (Number(datedMemory._u) || 0) + 1);
      addLog('更新回忆时间：' + datedMemory.title);
      persist();
      openMemory(id);
      return;
    }
    if (act === 'save-memory-stage') {
      var stageMemory = (state.memories || []).find(function (item) { return item.id === id; });
      var stageSelect = document.getElementById('memoryStageSelect');
      if (!stageMemory || !stageSelect || GRADES.indexOf(stageSelect.value) < 0) return;
      if (stageMemory.grade === stageSelect.value) { closeModal(); return; }
      stageMemory.grade = stageSelect.value;
      /* v1.87.0：与时间同理，移动阶段也要抬 _u，否则会被同步回来的旧条目覆盖 */
      stageMemory._u = Math.max(Date.now(), (Number(stageMemory._u) || 0) + 1);
      memStage = stageSelect.value;
      addLog('「' + stageMemory.title + '」移动到 ' + stageSelect.value);
      persist();
      closeModal();
      return;
    }
    if (act === 'save-memory-child') {
      var ownerMemory = (state.memories || []).find(function (item) { return item.id === id; });
      var childSelect = document.getElementById('memoryChildSelect');
      if (!ownerMemory || !childSelect) return;
      var newOwner = childSelect.value;
      var newOwnerChild = (state.children || []).filter(function (c) { return c.id === newOwner; })[0];
      if (!newOwnerChild) return;
      if (ownerMemory.childId === newOwner) { closeModal(); return; }
      ownerMemory.childId = newOwner;
      ownerMemory._u = Math.max(Date.now(), (Number(ownerMemory._u) || 0) + 1);
      addLog('回忆归属调整：「' + ownerMemory.title + '」→ ' + newOwnerChild.name);
      persist();
      closeModal();
      return;
    }
    // v1.69.14：两款角色——服务端 host=true（本机为服务器）；子端 host=false 且填同步地址。
    if (act === 'device-save' || act === 'device-standalone') {
      if (!window.apkBridge || typeof window.apkBridge.saveDeviceConfig !== 'function') return;
      var roleEl = document.querySelector('input[name="deviceRole"]:checked');
      var isClient = act !== 'device-standalone' && !!(roleEl && roleEl.value === 'client');
      var syncEl = document.getElementById('deviceSync');
      var syncV = isClient ? String((syncEl && syncEl.value) || '').trim() : '';
      if (isClient && !syncV) {
        if (syncEl) syncEl.focus();
        resultModal('请填写地址', '⚙', '子端需要填写服务端的 IP＋端口，例如 192.168.11.20:8787。');
        return;
      }
      try {
        window.apkBridge.saveDeviceConfig('auto', syncV, !isClient);
      } catch (err) {
        resultModal('保存失败', '⚙', '设备设置未能保存，请在「我的设置」里重新点一次保存并启动。');
      }
      return;
    }
    // v1.69.15：APK（平板款）的「立即检查」改走原生云端 OTA 检查。
    // 之前只查本机 /api/version（内嵌 version.json），与云端清单无关，
    // 线上发了新版本也照样显示「已是最新版本」。电脑网页版没有 apkBridge，
    // 仍走原来的局域网版本检查，保持零影响。
    if (act === 'check-update') {
      if (window.apkBridge && typeof window.apkBridge.checkCloudUpdate === 'function') {
        try { window.apkBridge.checkCloudUpdate(); } catch (e) { checkUpdate(true); }
      } else {
        checkUpdate(true);
      }
      return;
    }
    if (act === 'force-sync') { forcePullRemote(); return; }
    if (act === 'do-update') {
      localStorage.removeItem(DEMO_VERSION_KEY);
      location.reload();
      return;
    }
    if (act === 'submit-task') {
      var t = state.tasks.find(function (item) { return item.id === id; });
      if (!t) return;
      t.status = 'pending';
      t._u = Date.now();
      t.submittedAt = Date.now();
      t.proofText = '孩子已完成打卡，请家长查收。';
      addLog(t.title + ' 已提交审核');
      persist();
      resultModal('打卡成功！', '🌟', '家长端已收到审核提醒，请耐心等待确认～');
      return;
    }
    if (act === 'approve-task') { approveSpecialTask(id); return; }
    if (act === 'approve-review') {
      if (el.dataset.kind === 'daily') approveDailyReview(id); else approveSpecialTask(id);
      return;
    }
    if (act === 'reject-daily-review') {
      var dailyRejected = (state.dailyReviews || []).find(function (x) { return x.id === id; });
      if (!dailyRejected) return;
      var dailyNoteInput = document.getElementById('reviewNote');
      var dailyNote = dailyNoteInput ? dailyNoteInput.value.trim() : '';
      dailyRejected.status = 'rejected';
      dailyRejected._u = Date.now();
      dailyRejected.reviewedAt = Date.now();
      dailyRejected.note = dailyNote || '再试一次吧，相信你可以做得更好！';
      addLog('每日打卡已驳回：' + dailyRejected.title);
      closeModal();
      persist();
      resultModal('已发送反馈', '💌', '驳回原因已同步到孩子端，孩子可以重新提交打卡。');
      return;
    }
    if (act === 'reject-task') {
      var rejected = state.tasks.find(function (item) { return item.id === id; });
      if (!rejected) return;
      var noteInput = document.getElementById('reviewNote');
      var note = noteInput ? noteInput.value.trim() : '';
      rejected.status = 'rejected';
      rejected._u = Date.now();
      rejected.reviewedAt = Date.now();
      rejected.note = note || '再试一次吧，相信你可以做得更好！';
      addLog('已驳回：' + rejected.title);
      persist();
      resultModal('已发送反馈', '💌', '驳回原因已同步到孩子端，孩子可以修改后重新提交。');
      return;
    }
  }

  app.addEventListener('click', handleClick);

  // v1.64.0：点击「有效模块」发一声。捕获阶段先响，不受后续重绘/跳转影响；
  // 音效选择器自己负责试听，用 data-no-sound 排除，避免一次点击响两声。
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    var hit = t.closest('[data-act], button, a[href], .nav-item, .cal-day, .theme-dot,' +
      '.stat-card-link, .child-avatar, .daily-item, .task-card, .memory-card, .shop-item');
    if (!hit || hit.disabled) return;
    if (hit.closest('[data-no-sound]')) return;
    // v1.81.0：音效改到点击处理之后异步执行。老 WebView 首次创建 AudioContext /
    // 振荡器节点可能要上百毫秒，放在捕获阶段会直接把按钮响应拖慢半秒。
    setTimeout(function () { playUiSound(); }, 0);
    // 背景音乐被浏览器拦下时，用第一次真实点击补上起播（需保持手势上下文，仍旧同步）
    if (bgmSetting().enabled && bgmEl && bgmEl.paused) bgmPlayNow();
  }, true);

  // 档位概率：改一格，其余两格按当前比例自动平衡，保证扇形与概率合计始终 100%
  app.addEventListener('change', function (e) {
    // v1.69.14：平板款设备角色切换——选中「子端」才显示 IP 输入与连接状态。
    var modeInput = e.target.closest ? e.target.closest('input[name="deviceRole"]') : null;
    if (modeInput) {
      var client = modeInput.value === 'client';
      document.querySelectorAll('.device-client-row, .device-conn-row').forEach(function (row) {
        row.style.display = client ? '' : 'none';
      });
      return;
    }
    var input = e.target.closest ? e.target.closest('[data-tier-prob]') : null;
    if (!input || ROLE !== 'parent') return;
    var key = input.dataset.tierProb;
    var tiers = chestTiers();
    if (!tiers.some(function (t) { return t.key === key; })) return;
    var val = Math.max(0, Math.min(100, Math.round(Number(input.value) || 0)));
    tiers.find(function (t) { return t.key === key; }).probability = val;
    var others = tiers.filter(function (t) { return t.key !== key; });
    var remain = 100 - val;
    var sum = others.reduce(function (s, t) { return s + t.probability; }, 0);
    if (sum > 0) {
      others[0].probability = Math.round(remain * others[0].probability / sum);
      others[1].probability = remain - others[0].probability;
    } else {
      others[0].probability = Math.round(remain / 2);
      others[1].probability = remain - others[0].probability;
    }
    state.chestTiers = tiers;
    addLog('星币转轮概率调整：' + chestTier(key).label + ' ' + val + '%');
    persist();
  });

  /* v1.69.32：孩子头像单击立即切换、双击编辑（判定在 handleClick 的 switch-child 分支）。
     不再用 240ms 延迟与原生 dblclick —— 整树 render 会换掉 dblclick 的 target。 */
  var lastChildTapId = '', lastChildTapAt = 0;

  /* v1.69.33：主题色点 / 孩子头像的选中态必须始终与「当前主题、当前孩子」一致。
     以前只在 render() 的 HTML 字符串里算一次 active 类：只要 render 被跳过，
     或 BroadcastChannel / 2.5s 同步把孩子档案、主题覆盖回去，就会残留旧选中态 ——
     表现为「切到薄荷绿主题，选中环还停在橙黄」「切换孩子，头像外围框不跟随」。
     改为对现有 DOM 只动 class、不重建，applyTheme 与 render 之后都自愈一次。
     编辑孩子弹窗里的 .theme-dot[data-theme-pick] 不带 data-theme，不受影响。 */
  function syncThemeUI() {
    var key = activeTheme();
    Array.prototype.forEach.call(
      document.querySelectorAll('.theme-dot[data-theme]'),
      function (d) { d.classList.toggle('active', d.dataset.theme === key); }
    );
    var cur = activeChild();
    Array.prototype.forEach.call(
      document.querySelectorAll('[data-act="switch-child"]'),
      function (b) { b.classList.toggle('active', !!(cur && b.dataset.id === cur.id)); }
    );
  }

  function syncChildAvatarRing() {
    syncThemeUI();
    /* 外框色由 --primary 驱动，切换孩子后再刷一次变量，避免老 WebView 变量延迟生效
       导致「切换了孩子、头像外围框没跟着变」。 */
    applyTheme(activeTheme(), false, true);
  }

  /* ---------------- 美好回忆：vendor/photo-drag.js 的 FLIP 拖拽排序 ---------------- */
  // 持久化顺序但不触发 render：否则会重建 DOM、打断 300ms 落位补间（README 已验证过）。
  function persistSilent() {
    state.updatedAt = Date.now();
    state.deviceId = deviceId;
    saveLocal();
    if (channel) {
      try { channel.postMessage(state); } catch (e) { /* ignore */ }
    }
    if (HAS_API) {
      fetch('/api/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(state)
      }).then(function () { setSync(true); }).catch(function () { setSync(false); });
    }
  }

  // PhotoDragSort 只重排当前阶段网格内的卡片；把新顺序写回 state.memories 中本阶段的槽位，
  // 其他阶段的记忆点保持原有位置不动。
  function applyMemoryOrder(ids) {
    var list = state.memories || [];
    var stage = memStageNow();
    var cid = memoryOwnerId(), first = firstChildId();
    var byId = {};
    list.forEach(function (m) { byId[m.id] = m; });
    var ordered = ids.map(function (mid) { return byId[mid]; }).filter(Boolean);
    if (ordered.length !== ids.length) return;
    var k = 0;
    for (var i = 0; i < list.length; i++) {
      // v1.69.12：只在「当前孩子 + 当前阶段」的槽位里重排，绝不把别的孩子的
      // 回忆点挤进这个网格，也不把当前孩子的卡片写进别人的槽位。
      var owner = list[i].childId || first;
      if (owner === cid && list[i].grade === stage && ordered[k]) { list[i] = ordered[k]; k++; }
    }
    memDragGuardUntil = Date.now() + 450;
    addLog('调整回忆顺序');
    persistSilent();
  }

  // v1.77.0：两端彻底删除「拖拽调整照片位置」功能，统一按平板端做法由日期自动排序。
  // 这里只负责销毁可能残留的旧实例，不再创建 PhotoDragSort；拖拽手势全部留给上下滚动。
  function initMemoryDrag() {
    if (memSorter) { try { memSorter.destroy(); } catch (e) { /* ignore */ } memSorter = null; }
    var old = document.querySelector('.mem-drag');
    if (old && old.parentNode) old.parentNode.removeChild(old);
  }


  // 分页跳转输入框回车即跳转
  app.addEventListener('keydown', function (e) {
    var target = e.target.closest ? e.target : null;
    if ((e.key === 'Enter' || e.key === ' ') && target) {
      var spin = target.closest('[data-act="draw-chest"]');
      if (spin) { e.preventDefault(); spin.click(); return; }
    }
    if (e.key !== 'Enter') return;
    var input = target && target.closest('[data-page-input]');
    if (!input) return;
    e.preventDefault();
    pageState[input.dataset.pageInput] = Number(input.value) || 1;
    render();
  });

  // 电视遥控器 / 键盘快捷翻页：焦点不必落在按钮上，也不占用屏幕空间。
  // 弹窗打开、正在输入、当前页不足 2 页时都不抢按键。
  document.addEventListener('keydown', function (e) {
    if (backdrop.classList.contains('show')) return;
    var t = e.target, tag = (t.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || t.isContentEditable) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var info = activePager();
    if (!info || info.pages <= 1) return;
    var to = null;
    if (e.key === 'ArrowLeft' || e.key === 'PageUp') to = info.page - (e.key === 'PageUp' ? 5 : 1);
    else if (e.key === 'ArrowRight' || e.key === 'PageDown') to = info.page + (e.key === 'PageDown' ? 5 : 1);
    else if (e.key === 'Home') to = 1;
    else if (e.key === 'End') to = info.pages;
    if (to === null) return;
    e.preventDefault();
    gotoPage(info.list, to);
  });

  // 孩子端长按 logo 进入家长端（鼠标 / 触屏都支持）
  (function bindParentGate() {
    var timer = null, startX = 0, startY = 0;
    function start(e) {
      if (!e.target.closest || !e.target.closest('.parent-gate-logo')) return;
      startX = e.clientX; startY = e.clientY;
      timer = setTimeout(function () { timer = null; openParentGate(); }, 700);
    }
    function cancel() { if (timer) { clearTimeout(timer); timer = null; } }
    document.addEventListener('pointerdown', start);
    document.addEventListener('pointerup', cancel);
    document.addEventListener('pointercancel', cancel);
    document.addEventListener('pointermove', function (e) {
      if (timer && Math.hypot(e.clientX - startX, e.clientY - startY) > 10) cancel();
    });
  })();

  modalInner.addEventListener('click', handleClick);
  demoPanel.addEventListener('click', handleClick);
  if (demoFab && demoPanel) demoFab.addEventListener('click', function () { demoPanel.classList.toggle('show'); });

  document.getElementById('checkUpdateBtn').addEventListener('click', function () { checkUpdate(true); });
  document.getElementById('simulateUpdateBtn').addEventListener('click', function () {
    // 模拟服务端推送：演示版本必须大于当前 APP_VERSION 才会弹「发现新版本」，
    // 写死 '1.40.0' 在版本升到 1.41.0 后会让这个按钮失效。
    localStorage.setItem(DEMO_VERSION_KEY, String((parseInt(APP_VERSION, 10) || 1) + 1) + '.0.0');
    checkUpdate(false);
  });

  // v1.69.4：把「写入照片」抽成公共函数。
  // APK 里希沃 seewoOS 的定制 WebView 关掉了 content:// 访问，<input type=file> 拿到的
  // content URI 在 FileReader 里读不出来，表现为「选了照片但平板上不显示」。
  // 现在改由 MainActivity 用 ContentResolver 读图压缩后回调 __onApkPhotoReady，
  // 与浏览器的 <input type=file> 共用同一条保存路径，三端行为一致。
  function applyMemoryPhoto(photo, memoryId) {
    if (!photo || !memoryId) return;
    var memory = (state.memories || []).find(function (m) { return m.id === memoryId; });
    if (!memory) return;
    /* v1.69.34：原图外置到照片仓库（IndexedDB + /api/photo），state 只留
       hasPhoto + thumb。putPhoto 同步写内存与 IDB、异步推服务端，因此刷新后
       与局域网内其他设备都能按 id 取回原图，且不再撑爆 5MB 配额。 */
    putPhoto(memoryId, photo);
    memory.hasPhoto = true;
    memory.thumb = null;        // 旧缩略图作废，下面按新原图重生成
    /* v1.87.0：给 state 里的条目记一个极轻的「原图指纹」（长度 + base64 尾部），
       弹窗要升级到原图时无需再解码 2.5MB 大图就能确认是不是同一张照片。 */
    memory.photoSig = photo.length + ':' + photo.slice(-48);
    memory.at = Date.now();
    // v1.69.12：老记忆点第一次被上传照片时，就归到当前正在看的孩子名下。
    // 这样「切到孩子 B → 点空卡片上传」的照片只会留在 B 的相册。
    if (!memory.childId) memory.childId = memoryOwnerId();
    // 照片属于条目内容变更，必须打 _u，否则 2.5 秒后的合并会用旧档案把照片覆盖掉。
    memory._u = Math.max(Date.now(), (Number(memory._u) || 0) + 1);
    addLog('上传照片：' + memory.title);
    /* v1.69.34：先立即 render 一帧，再把这一张卡片的 img 指向原图（只改局部
       DOM，原图不进 state、也不进 innerHTML 模板），上传完成当帧就能看到照片；
       缩略图生成后换成 12KB 小图并落盘。即使 canvas 缩图失败，原图也已显示。 */
    render();
    var firstImg = document.querySelector('.memory-inner img[data-mem-thumb="' + memory.id + '"]');
    if (firstImg) firstImg.src = photo;
    var finished = false;
    var finish = function () {
      if (finished) return;
      finished = true;
      persist();               // persist 内部会 render，写入 thumb 后小图立即可见
      if (ROLE === 'parent' && parentTab === 'memories') openMemory(memoryId);
    };
    setTimeout(finish, 1200);
    makeThumb(photo, function (t) {
      if (t) {
        memory.thumb = t;
        THUMB_RUNTIME[thumbKey(memory)] = t;
        /* 不等整页重绘，先把当前卡片换成小图，老 WebView 上也没有空窗 */
        var cardImg = document.querySelector('.memory-inner img[data-mem-thumb="' + memory.id + '"]');
        if (cardImg && cardImg.getAttribute('src') !== t) cardImg.src = t;
      }
      finish();
    });
  }

  // 原生层图片就绪后的回调（仅 APK 会触发；网页端没有 apkBridge，直接 return）
  window.__onApkPhotoReady = function () {
    try {
      var bridge = window.apkBridge;
      if (!bridge || typeof bridge.takePendingPhoto !== 'function') return;
      var data = bridge.takePendingPhoto();
      if (data) applyMemoryPhoto(data, currentMemoryId);
    } catch (err) { /* 忽略 */ }
  };

  // 两个 file input 共用原生选图回调：在点击瞬间声明目标，
  // 记忆点由原生读图回传（见上），孩子头像仍交回 WebView 自己处理。
  ['memoryUpload', 'childAvatarUpload'].forEach(function (inputId) {
    var el = document.getElementById(inputId);
    if (!el) return;
    el.addEventListener('click', function () {
      try {
        if (window.apkBridge && typeof window.apkBridge.setPhotoTarget === 'function') {
          window.apkBridge.setPhotoTarget(inputId === 'memoryUpload' ? 'memory' : 'other');
        }
      } catch (err) { /* 网页端没有桥，忽略 */ }
    }, true);
  });

  document.getElementById('memoryUpload').addEventListener('change', function (e) {
    var file = e.target.files && e.target.files[0];
    if (!file || !currentMemoryId) return;
    var memoryId = currentMemoryId;
    var reader = new FileReader();
    reader.onload = function (event) {
      // v1.44.0：上传照片保留原始画质，不再缩到 720px / JPEG 0.82。
      // JPEG 原图直接存原始字节，导出 PDF 时可无损内嵌；超大图或非 JPEG 才解码转存（最高质量）。
      var raw = String(event.target.result || '');
      var isJpeg = /^data:image\/jpe?g;base64,/i.test(raw);
      if (isJpeg && raw.length <= 4 * 1024 * 1024) { applyMemoryPhoto(raw, memoryId); return; }
      var img = new Image();
      img.onload = function () {
        var max = 3000;   // 只防止超大图撑爆本地存储，正常照片保持原始像素
        var ratio = Math.min(1, max / Math.max(img.width, img.height));
        var canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * ratio));
        canvas.height = Math.max(1, Math.round(img.height * ratio));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        applyMemoryPhoto(canvas.toDataURL('image/jpeg', 1.0), memoryId);
      };
      img.onerror = function () { applyMemoryPhoto(raw, memoryId); };
      img.src = raw;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  });

  // 新增孩子：头像照片裁成正方形缩略图后暂存，保存时写入孩子档案
  document.getElementById('childAvatarUpload').addEventListener('change', function (e) {
    var file = e.target.files && e.target.files[0];
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function (event) {
      var img = new Image();
      img.onload = function () {
        var size = 240;
        var canvas = document.createElement('canvas');
        canvas.width = size; canvas.height = size;
        var scale = Math.max(size / img.width, size / img.height);
        var w = img.width * scale, h = img.height * scale;
        canvas.getContext('2d').drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
        pendingChildPhoto = canvas.toDataURL('image/jpeg', 0.85);
        var preview = document.getElementById('childAvatarPreview');
        if (preview) preview.innerHTML = apkHTML('<img src="' + pendingChildPhoto + '" alt="头像预览" />');
        var hint = document.getElementById('childAvatarHint');
        if (hint) {
          hint.textContent = childPhotoMode === 'edit' ? '已选好新头像，保存后生效' : '已选好头像照片，保存后生效';
          hint.classList.remove('warn');
        }
      };
      img.src = event.target.result;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  });

  /* ---------------- v1.69.9：电脑网页版「按住鼠标拖动即可上下看」 ----------------
     v1.76.0：从「只对孩子端」扩展到家长端（家长端审核中心 / 美好回忆以前拖不动），
     并把方向统一改成自然方向：往上拽 → 看下方；往下拽 → 看上方。
     优先滚指针所在的可滚动内层（回忆照片网格 / 审核面板 / 学习天地海报墙 / 超市抽屉），
     没有内层才滚整块主内容区；滚轮 / 触控板仍然原生可用。平板 / APK 不生效。 */
  (function bindDesktopDragScroll() {
    var down = false, startY = 0, startTop = 0, moved = 0, scroller = null, cursorEl = null;
    function allowed() { return isPureDesktop(); }
    function skip(t) {
      return !!(t && t.closest && t.closest(
        'button, input, select, textarea, a, label, [contenteditable="true"], ' +
        '.mem-del, .theme-dot, .sound-chip, .stage-tab, .wheel-hub, ' +
        '.pg, .pg-current, .child-avatar, .child-add, .child-del, .daily-item, ' +
        '.shop-item-card, .voucher-ticket, .stat-card-link, ' +
        /* v1.77.0：.memory-card 不再排除——回忆卡片改成仅点击查看，按住卡片可直接上下拖拽滚动 */
        /* v1.69.19：抽屉内的拖动交给 bindShopDrawerScroll 专属处理，避免两个监听器重复滚动 */
        /* v1.87.0：照片详情弹窗由 bindDesktopModalScroll 接管（滚动条隐藏、大图完整） */
        '.shop-drawer-body, .modal-body'));
    }
    /* 从指针所在元素向上找第一个真正能滚的容器；找不到就回退到主内容区。
       这样「回忆照片网格」「审核中心面板」「学习天地海报墙」各自独立滚动，
       外层整页不跟着动，背景板自然固定。 */
    function nearestScrollable(t) {
      var d = t;
      while (d && d !== document && d !== document.documentElement) {
        if (d.nodeType === 1 && d.scrollHeight > d.clientHeight + 2) {
          var oy = window.getComputedStyle(d).overflowY;
          if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') return d;
        }
        d = d.parentElement;
      }
      return null;
    }
    function pickScroller(t) {
      var cc = document.querySelector('.main-content') || document.querySelector('.child-content');
      var inner = nearestScrollable(t);
      if (inner && cc && inner !== cc) return { scroll: inner, cursor: inner };
      var panel = t && t.closest ? t.closest('.panel') : null;
      if (panel && panel.parentElement && panel.parentElement.classList &&
          panel.parentElement.classList.contains('child-settings-grid') &&
          panel.scrollHeight > panel.clientHeight + 2) {
        return { scroll: panel, cursor: panel };
      }
      return { scroll: cc, cursor: cc };
    }
    document.addEventListener('mousedown', function (e) {
      if (!allowed() || e.button !== 0 || skip(e.target)) return;
      var pick = pickScroller(e.target);
      scroller = pick.scroll; cursorEl = pick.cursor;
      if (!scroller) return;
      down = true; moved = 0; startY = e.clientY; startTop = scroller.scrollTop;
      if (cursorEl) cursorEl.classList.add('is-drag-scroll');
    }, true);
    document.addEventListener('mousemove', function (e) {
      if (!down || !scroller || !allowed()) return;
      var dy = e.clientY - startY;
      moved = Math.max(moved, Math.abs(dy));
      if (moved > 3) {
        /* v1.76.0 自然方向：往上拽（dy<0）→ 看下方；往下拽 → 看上方 */
        scroller.scrollTop = startTop - dy;
        e.preventDefault();
      }
    }, true);
    function endDrag() {
      if (!down) return;
      down = false;
      if (cursorEl) cursorEl.classList.remove('is-drag-scroll');
      // 拖动超过 5px 就吞掉紧随其后的 click，避免误触卡片 / 按钮
      if (moved > 5) {
        function stop(ev) {
          ev.stopPropagation(); ev.preventDefault();
          document.removeEventListener('click', stop, true);
        }
        document.addEventListener('click', stop, true);
        setTimeout(function () { document.removeEventListener('click', stop, true); }, 350);
      }
      scroller = null; cursorEl = null;
    }
    document.addEventListener('mouseup', endDrag, true);
    document.addEventListener('mouseleave', endDrag, true);
  })();

  /* ---------------- v1.87.0：电脑版照片详情弹窗「按住上下拖拽查看」 ----------------
     弹窗的滚动条按要求隐藏，用户既要用滚轮、也要能按住照片 / 空白处上下拖动查看。
     ① wheel：只滚指针所在的 .modal-body，阻止滚动链把整页一起带走；
     ② mousedown/mousemove：自然方向写 scrollTop，拖完吞掉紧随的 click 防误触；
     ③ 只在纯电脑网页版生效，平板 / APK 档（touch 原生滚动）一律不接管。 */
  (function bindDesktopModalScroll() {
    function enabled() { return isPureDesktop(); }
    function bodyOf(t) {
      var d = t;
      while (d && !(d.classList && d.classList.contains('modal-body'))) d = d.parentElement;
      return d && d.classList && d.classList.contains('modal-body') ? d : null;
    }
    function interactive(t) {
      var d = t, tag;
      while (d && d !== document) {
        tag = d.tagName ? d.tagName.toLowerCase() : '';
        if (tag === 'button' || tag === 'input' || tag === 'select' || tag === 'textarea' ||
            tag === 'a' || tag === 'label' || d.getAttribute('contenteditable') === 'true') return true;
        d = d.parentElement;
      }
      return false;
    }
    function scrollable(b) { return !!(b && b.scrollHeight > b.clientHeight + 2); }
    document.addEventListener('wheel', function (e) {
      if (!enabled()) return;
      var b = bodyOf(e.target);
      if (!scrollable(b)) return;
      var unit = e.deltaMode === 1 ? 16 : (e.deltaMode === 2 ? b.clientHeight : 1);
      var dy = (e.deltaY || 0) * unit;
      if (!dy) return;
      var before = b.scrollTop;
      b.scrollTop = before + dy;
      if (b.scrollTop !== before && e.cancelable !== false && e.preventDefault) e.preventDefault();
    }, { passive: false });
    var down = false, startY = 0, startTop = 0, moved = 0, el = null;
    document.addEventListener('mousedown', function (e) {
      if (!enabled() || e.button !== 0 || interactive(e.target)) return;
      var b = bodyOf(e.target);
      if (!scrollable(b)) return;
      /* 先挡掉浏览器的文字 / 图片拖选，否则按住往上拖会变成蓝底选中文字 */
      if (e.cancelable !== false && e.preventDefault) e.preventDefault();
      el = b; down = true; moved = 0; startY = e.clientY; startTop = b.scrollTop;
    }, true);
    document.addEventListener('mousemove', function (e) {
      if (!down || !el) return;
      var dy = e.clientY - startY;
      moved = Math.max(moved, Math.abs(dy));
      if (moved > 3) {
        /* 自然方向：手往上拖（dy<0）→ 内容上移 → 看下方；手往下拖 → 看上方 */
        el.scrollTop = startTop - dy;
        if (e.preventDefault) e.preventDefault();
      }
    }, true);
    function endDrag() {
      if (!down) return;
      down = false; el = null;
      if (moved > 5) {
        function stop(ev) {
          ev.stopPropagation(); if (ev.preventDefault) ev.preventDefault();
          document.removeEventListener('click', stop, true);
        }
        document.addEventListener('click', stop, true);
        setTimeout(function () { document.removeEventListener('click', stop, true); }, 350);
      }
    }
    document.addEventListener('mouseup', endDrag, true);
    window.addEventListener('blur', endDrag, true);
  })();

  /* ---------------- v1.69.19：快乐超市抽屉「上下滑动」兜底 ----------------
     抽屉滚动条按要求隐藏，用户既要用鼠标滚轮、也要能按住拖动上下查看。
     ① wheel：只滚指针所在的抽屉 body（阻止滚动链把外层页面一起带走），归一化 deltaMode；
     ② mousedown/mousemove：按住空白处拖动滚动，拖动后吞掉 click 防止误触按钮；
     平板 / APK 触摸滚动走原生（CSS 已加 touch-action:pan-y + -webkit-overflow-scrolling）。
     render() 重绘导致的滚动归零由 captureShopDrawerScroll / restoreShopDrawerScroll 兜底。 */
  (function bindShopDrawerScroll() {
    function bodyOf(t) {
      var d = t;
      while (d && !(d.classList && d.classList.contains('shop-drawer-body'))) d = d.parentElement;
      return d && d.classList && d.classList.contains('shop-drawer-body') ? d : null;
    }
    function interactive(t) {
      var d = t, tag;
      while (d && d !== document) {
        tag = d.tagName ? d.tagName.toLowerCase() : '';
        if (tag === 'button' || tag === 'input' || tag === 'select' || tag === 'textarea' ||
            tag === 'a' || tag === 'label' || d.getAttribute('contenteditable') === 'true') return true;
        d = d.parentElement;
      }
      return false;
    }
    function scrollable(b) { return !!(b && b.scrollHeight > b.clientHeight + 2); }
    document.addEventListener('wheel', function (e) {
      var b = bodyOf(e.target);
      if (!scrollable(b)) return;
      var unit = e.deltaMode === 1 ? 16 : (e.deltaMode === 2 ? b.clientHeight : 1);
      var d = (e.deltaY || 0) * unit;
      if (!d) return;
      var before = b.scrollTop;
      b.scrollTop = before + d;
      if (b.scrollTop !== before && e.cancelable !== false && e.preventDefault) e.preventDefault();
    }, { passive: false });
    var down = false, startY = 0, startTop = 0, moved = 0, scroller = null;
    document.addEventListener('mousedown', function (e) {
      if (e.button !== 0 || interactive(e.target)) return;
      var b = bodyOf(e.target);
      if (!scrollable(b)) return;
      /* 先挡掉浏览器的文本拖选：抽屉里滚动条是隐藏的，用户按住往上「滑动」
         时如果变成蓝底选中文字，看起来就是「列表完全滚不动」。 */
      if (e.cancelable !== false && e.preventDefault) e.preventDefault();
      scroller = b; down = true; moved = 0; startY = e.clientY; startTop = b.scrollTop;
    }, true);
    document.addEventListener('mousemove', function (e) {
      if (!down || !scroller) return;
      var dy = e.clientY - startY;
      moved = Math.max(moved, Math.abs(dy));
      if (moved > 3) {
        /* 自然方向：手往上拖（dy<0）→ 内容上移 → 看下方；手往下拖 → 看上方 */
        scroller.scrollTop = startTop - dy;
        if (e.preventDefault) e.preventDefault();
      }
    }, true);
    function endDrag() {
      if (!down) return;
      down = false; scroller = null;
      if (moved > 5) {
        function stop(ev) {
          ev.stopPropagation(); if (ev.preventDefault) ev.preventDefault();
          document.removeEventListener('click', stop, true);
        }
        document.addEventListener('click', stop, true);
        setTimeout(function () { document.removeEventListener('click', stop, true); }, 350);
      }
    }
    document.addEventListener('mouseup', endDrag, true);
    /* 不要监听 document 的 capture mouseleave：鼠标每移过一个子元素都会派发一次
       mouseleave，会把拖动立刻中断（实测只滚第一帧）。改用窗口失焦兜底。 */
    window.addEventListener('blur', endDrag, true);
  })();

  /* ---------------- v1.82.0：平板 / APK 触摸滚动兜底 ----------------
     老 WebView 对 overscroll-behavior / -webkit-overflow-scrolling:touch 支持不全：
     抽屉 / 照片网格滑到底后，滚动链会把外层背景板一起拖走（家长端超市下半屏露白），
     而且到底之后反向拖常常「拉不动」，看起来像列表卡死。
     这里在平板档接管这两类内层的 touch：自己按位移写 scrollTop，并吞掉默认滚动，
     任意方向都能滚、外层背景永远不参与滚动链。桌面鼠标拖拽仍走原有逻辑。 */
  (function bindTabletTouchScroll() {
    var down = false, startY = 0, startTop = 0, el = null, moved = 0;
    function enabled() {
      var r = document.documentElement;
      return r.dataset.tab === '1' || r.dataset.apk === '1' || r.dataset.childfit === '1';
    }
    function targetOf(t) {
      var d = t;
      while (d && d !== document && d !== document.documentElement) {
        if (d.nodeType === 1 && d.classList) {
          var isMem = d.classList.contains('memory-grid');
          var isShop = d.classList.contains('shop-drawer-body');
          if ((isMem || isShop) && d.scrollHeight > d.clientHeight + 1) return d;
          // v1.85.0：真机老 WebView 偶发 grid 高度算成内容高（scrollHeight≈clientHeight），
          // 但回忆视图里只要点到 memory-grid 就接管，避免「看着有照片却拖不动」。
          if (isMem && document.documentElement.getAttribute('data-view') === 'memories') return d;
        }
        d = d.parentElement;
      }
      return null;
    }
    document.addEventListener('touchstart', function (e) {
      if (!enabled() || e.touches.length !== 1) return;
      var b = targetOf(e.target);
      if (!b) return;
      el = b; down = true; moved = 0;
      startY = e.touches[0].clientY; startTop = b.scrollTop;
    }, { passive: true });
    document.addEventListener('touchmove', function (e) {
      if (!down || !el || e.touches.length !== 1) return;
      if (!document.body.contains(el)) { down = false; el = null; return; }
      var dy = e.touches[0].clientY - startY;
      moved = Math.max(moved, Math.abs(dy));
      if (moved <= 2) return;
      el.scrollTop = startTop - dy;
      /* 到达上下边界也要吞掉默认行为：不让滚动链把外层整块背景板带走 */
      if (e.cancelable !== false && e.preventDefault) e.preventDefault();
      if (e.stopPropagation) e.stopPropagation();
    }, { passive: false });
    function end() {
      if (!down) return;
      down = false; el = null;
      // 拖动后吞掉紧随的 click，避免误触商品 / 兑换按钮
      if (moved > 5) {
        function stop(ev) {
          ev.stopPropagation(); if (ev.preventDefault) ev.preventDefault();
          document.removeEventListener('click', stop, true);
        }
        document.addEventListener('click', stop, true);
        setTimeout(function () { document.removeEventListener('click', stop, true); }, 350);
      }
    }
    document.addEventListener('touchend', end, true);
    document.addEventListener('touchcancel', end, true);
  })();

  /* ---------------- boot ---------------- */

  // 支持直接打开指定模块：?role=parent&tab=shop / ?role=child&section=shop
  (function readDeepLink() {
    var params = new URLSearchParams(location.search);
    var tab = params.get('tab'), section = params.get('section');
    if (ROLE === 'parent' && ['overview', 'review', 'tasks', 'memories', 'shop', 'chest', 'vouchers', 'popcorn', 'settings'].indexOf(tab) >= 0) {
      parentTab = tab === 'vouchers' ? 'shop' : tab;   // 旧「奖品兑换」深链 → 快乐超市
    }
    if (ROLE === 'child' && ['home', 'daily', 'memories', 'shop', 'chest', 'vouchers', 'popcorn', 'me'].indexOf(section) >= 0) {
      childSection = section === 'vouchers' ? 'shop' : section;
    }
    // 便于演示与截图：?theme=blue / orange / green（兼容旧键 mint/sun/sky）
    var tp = params.get('theme');
    if (tp && (THEMES[tp] || THEME_ALIAS[tp])) {
      var tk = normalizeThemeKey(tp);
      localStorage.setItem(THEME_KEY, tk);
      var tChild = activeChild();
      if (tChild) tChild.theme = tk;   // URL 指定的主题写入当前孩子档案
    }
  })();

  // v1.69.7：本机 localStorage 里的旧乱码存档，加载时已清洗，静默写回避免每次刷新重做
  if (cleanDirty) {
    cleanDirty = false;
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) { /* 忽略 */ }
  }
  // v1.69.11：新装首启引导。必须在 applyTheme(activeTheme())（内部会首次 render）
  // 之前把 onboardingActive 立起来，家长端才不会抢先弹「进入家长端」门禁；
  // 首次 render 之后立刻盖上「设置家长密码」作为第 1 个弹窗。
  var startOnboarding = onboardNeeded();
  if (startOnboarding) onboardingActive = true;
  applyTheme(activeTheme());
  if (startOnboarding) openOnboardPinModal();
  setSync(false);
  bgmPlayNow();          // 进入就试着起背景音乐；浏览器拦下时等第一次点击再起
  // v1.67.0：独立运行改造。先花一次请求探测有没有 /api 后端：
  //  - 有（电脑上跑 node server.js）：照旧启用局域网同步与 2.5s 轮询；
  //  - 没有（发布到公网的静态站、iPad/手机独立打开）：静默走本地存储，不轮询、不报错。
  if (IS_HTTP) {
    fetch('/api/version?t=' + Date.now(), { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (info) {
        // v1.93.0：把后端探测结果暴露给 popcorn.js / LocalPopcorn；
        // 没有 /api 后端（静态站、GitHub Pages 主屏幕 Web App）时片源走本机引擎。
        if (!info || !info.version) { window.__HC_HAS_API = false; return; }
        HAS_API = true;
        window.__HC_HAS_API = true;
        return pullRemote()
          .then(function () {
            return fetch('/api/state?t=' + Date.now(), { cache: 'no-store' }).then(function (r) { return r.json(); });
          })
          .then(function (remote) {
            if (remote && !remote.updatedAt) persist();
          })
          .then(function () {
            // v1.85.0：平板 / APK 上整树重绘是最贵的同步开销，轮询间隔 7s → 10s；
            // 本地点击 / 打卡仍立刻 persist + render，同步延迟只在后台轮询上。
            setInterval(pullRemote, (document.documentElement.dataset.tab === '1' ||
              document.documentElement.getAttribute('data-apk') ||
              document.documentElement.dataset.device === 'tablet') ? 10000 : 4000);
            checkUpdate(false);
            setInterval(function () { checkUpdate(false); }, 60000);
          });
      })
      .catch(function () { window.__HC_HAS_API = false; /* 离线或静态部署：保持本地模式 */ });
  } else {
    window.__HC_HAS_API = false;   // file: / capacitor: 等无 HTTP 接口环境，片源走本机引擎
  }
})();
