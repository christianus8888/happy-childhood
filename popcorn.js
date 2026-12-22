/* ============================================================
   爆米花影院 · 前端模块（v1.74.0）
   ------------------------------------------------------------
   独立 IIFE，暴露 window.Popcorn。只依赖同源后端 /api/popcorn/*
   与一个挂载点 #popcornRoot。不碰 app.js 的 state / localStorage。

   接入（app.js）：
   - 家长端导航加 { key:'popcorn', ico:QI('popcorn'), label:'爆米花' }
   - renderParent 里 parentTab==='popcorn' 时渲染 <div id="popcornRoot">
     并调用 window.Popcorn.mount(document.getElementById('popcornRoot'))
   - handleClick 里：if (act.indexOf('pop-')===0 && window.Popcorn) {
       window.Popcorn.handle(act, el); return; }

   设计要点：
   - 「硬解优先、软解兜底」：优先用原生 <video>（走系统 MediaCodec / 硬解），
     .m3u8 用 hls.js（MSE 软解），原生不支持的格式提示改用外部播放器 Intent。
   - 「儿童友好」：默认过滤成人分级（adult / rating>阈值），海报缺失用渐变占位，
     大字、圆角、主题色、纯文字按钮，无外部跳转。
   - app.js 每 2.5s 整树重绘：本模块状态存在 JS 内存，mount 只在节点重建时重新
     绑定；播放器 <video> 挂到 body 的独立 overlay，不受 render() 影响。
   ============================================================ */
(function () {
  'use strict';

  var API = '/api/popcorn';
  var root = null;
  // v1.71.0：孩子端只读——片源由家长端（同一台服务端）统一配置，孩子不需要填任何东西。
  var readOnly = (document.documentElement.dataset.role || 'child') !== 'parent';
  var cfg = null;                 // { decode, sources, settings, tmdbConfigured }
  var library = [];               // 聚合后的影片列表（扁平，供播放 / 刮削 / 调试用）
  var libraryGroups = [];         // v1.76.0：按媒体库 / 目录分组，海报墙分区展示
  var sourceMovies = {};          // sourceId -> raw items
  var sourceErrors = {};          // v1.73.0：sourceId -> 连接失败原因（Emby 登录失败 / 地址不对等）
  var libIsCached = false;        // v1.84.0：当前海报墙是否来自本机离线缓存
  var loading = false;
  var reloadQueued = false;       // 刷新途中又收到配置变化时，结束后再拉一次
  var player = null;              // { el, video, hls, item, url }
  // v1.80.0：播放器内「视频列表」——记录当前播放列表（同一剧集的分集 / 同一片源的其他视频）
  var playlist = { title: '', items: [], index: 0 };
  var seriesEps = {};             // 剧集 key -> 分集数组（已加载过的剧集）
  var pollTimer = null;           // v1.72.0：定时检查家长端片源配置，变了就自动重绘
  var lastPollAt = 0;
  var POLL_MS = 6000;             // v1.76.0：3s 轮询与整树重绘叠加拖慢平板，放慢到 6s
  // v1.81.0：当前选中的片源（'' = 全部）。多个片源时点「已设置片源」里的名称即可切换，
  // 家长端与孩子端共用同一份选择，孩子端只读但同样能切换浏览。
  var SRC_FILTER_KEY = 'xingya_popcorn_src_filter_v1';
  var activeSourceId = '';
  try { activeSourceId = localStorage.getItem(SRC_FILTER_KEY) || ''; } catch (e) {}

  /* ---------------- v1.78.0：最近播放 ----------------
     海报墙顶部新增「最近播放」一排：记下最近看过的片源条目（电影记电影，剧集记到具体一集），
     按屏幕宽度适配——海报墙一排能放几张，最近播放就展示几个；点击卡片直接跳进该片源继续播放，
     并从上一次看到的位置接着播。记录存在本机 localStorage，不依赖服务端。 */
  var RECENT_KEY = 'xingya_popcorn_recent_v1';
  var RECENT_MAX = 30;
  var recentList = loadRecent();
  function loadRecent() {
    try {
      var raw = localStorage.getItem(RECENT_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Object.prototype.toString.call(arr) === '[object Array]'
        ? arr.filter(function (x) { return x && x.key && x.source; }) : [];
    } catch (e) { return []; }
  }
  function saveRecent() {
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(recentList.slice(0, RECENT_MAX))); } catch (e) {}
  }

  /* ---------------- v1.79.0：本机片源配置备份 ----------------
     反馈：更新后原先保存的片源不见了。原因是片源列表只存在服务端 / 本机
     popcorn.json，一旦配置接口失败、返回空（更新、服务端没起来、APK 换了同步方式），
     前端直接当成「没有片源」。
     这里把每次成功读到的片源列表（脱敏字段，不含密码）另存一份在 localStorage：
       · 配置接口失败 / 非 ok → 用备份兜底显示（并提示是备份）；
       · 本机离线模式返回空但备份非空 → 用备份兜底（本机配置文件被清也能找回列表）；
       · 在线服务正常返回空 → 以服务端为准，清掉备份（用户确实删光了，不复活旧片源）；
       · 用户成功删除某个片源 → 立即从备份里移除，避免下次又被兜底带回来。 */
  var SRC_CACHE_KEY = 'xingya_popcorn_src_cache_v1';
  function normalizeSrc(s) {
    if (!s || !s.id) return null;
    return {
      id: String(s.id), type: String(s.type || ''), name: String(s.name || ''),
      url: String(s.url || ''), enabled: s.enabled !== false,
      createdAt: Number(s.createdAt) || 0, user: String(s.user || ''),
      hasPass: !!s.hasPass, provider: String(s.provider || ''), authorized: !!s.authorized
    };
  }
  function readSrcCache() {
    try {
      var raw = localStorage.getItem(SRC_CACHE_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Object.prototype.toString.call(arr) === '[object Array]'
        ? arr.map(normalizeSrc).filter(Boolean) : [];
    } catch (e) { return []; }
  }
  function writeSrcCache(list) {
    try {
      var arr = (list || []).map(normalizeSrc).filter(Boolean);
      localStorage.setItem(SRC_CACHE_KEY, JSON.stringify(arr));
    } catch (e) {}
  }
  function dropSrcCache(id) {
    if (!id) return;
    writeSrcCache(readSrcCache().filter(function (s) { return s.id !== id; }));
  }

  /* v1.84.0：影片库离线缓存。
     反馈：更新 APP 后片源「链接失效」——其实片源配置还在（有本机备份），
     但同步主机（家长端电脑 node server.js）暂时不可达时 /browse 失败，
     海报墙整个空掉，看起来就像片源文件全丢了。
     这里把每次成功加载的分组片库（分区名 / 片名 / 剧集 id / 选集所需字段）存本机，
     同步主机不可达时用缓存渲染，至少片名、分区、选集结构不丢；
     海报是 /api/poster 实时代理、离线取不到，用占位图；主机恢复后自动刷新覆盖。 */
  var LIB_CACHE_KEY = 'xingya_popcorn_lib_cache_v1';
  function writeLibCache(groups) {
    try {
      var slim = (groups || []).map(function (g) {
        return { name: String(g.name || ''), items: (g.items || []).slice(0, MAX_PER_GROUP).map(function (m) {
          return {
            key: String(m.key || ''), source: String(m.source || ''), sourceName: String(m.sourceName || ''),
            sourceType: String(m.sourceType || ''), group: String(m.group || ''),
            id: String(m.id || ''), path: String(m.path || ''), fileId: String(m.fileId || ''),
            rawTitle: String(m.rawTitle || ''), title: String(m.title || ''),
            year: String(m.year || ''), episode: String(m.episode || ''),
            overview: String(m.overview || ''), rating: Number(m.rating) || 0,
            poster: String(m.poster || ''), nativePoster: !!m.nativePoster,
            adult: !!m.adult, isEpisode: !!m.isEpisode, isSeries: !!m.isSeries,
            placeholder: m.placeholder || makePlaceholder(m.rawTitle || m.title || '')
          };
        }) };
      });
      localStorage.setItem(LIB_CACHE_KEY, JSON.stringify({ at: Date.now(), groups: slim }));
    } catch (e) {}
  }
  function readLibCache() {
    try {
      var o = JSON.parse(localStorage.getItem(LIB_CACHE_KEY) || '{}');
      return Object.prototype.toString.call(o.groups) === '[object Array]' ? o.groups : [];
    } catch (e) { return []; }
  }
  function libCacheAt() {
    try { return Number((JSON.parse(localStorage.getItem(LIB_CACHE_KEY) || '{}')).at) || 0; } catch (e) { return 0; }
  }
  function fmtClock(sec) {
    sec = Math.max(0, Math.floor(Number(sec) || 0));
    var m = Math.floor(sec / 60), s = sec % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }
  /* v1.81.0：同一部剧的分集归为一组。老记录没有 seriesKey，但有 parentTitle（剧名），
     所以优先用「片源 + 剧名」，两者都能覆盖；电影/单集则各自独立。 */
  function seriesGroupKey(e) {
    if (!e) return 'k:';
    if (e.parentTitle) return 'pt:' + (e.source || '') + '|' + e.parentTitle;
    if (e.seriesKey) return 'sk:' + e.seriesKey;
    return 'k:' + (e.key || '');
  }
  /* v1.81.0：当前选中的片源过滤（'' = 全部片源） */
  function inActiveSource(m) {
    return !activeSourceId || (m && m.source === activeSourceId);
  }
  function switchSource(id) {
    var sources = (cfg && cfg.sources) || [];
    var valid = !id || sources.some(function (s) { return s.id === id && s.enabled !== false; });
    if (!valid) { activeSourceId = ''; }
    else { activeSourceId = (activeSourceId === id) ? '' : id; }
    try { localStorage.setItem(SRC_FILTER_KEY, activeSourceId); } catch (e) {}
    if (root) render();
  }
  function rememberPlay(item) {
    if (!item || !item.key || !item.source || item.source === '__test__') return;
    var old = recentList.filter(function (x) { return x.key === item.key; })[0];
    var entry = {
      key: item.key, source: item.source, sourceName: item.sourceName || '',
      sourceType: item.sourceType || '', id: item.id, path: item.path || '',
      fileId: item.fileId || '', rawTitle: item.rawTitle || item.title || '',
      title: item.title || '', episode: item.episode || '',
      poster: item.poster || recentPosterOf(item), year: item.year || '', overview: item.overview || '',
      parentTitle: item.parentTitle || '', epLabel: item.epLabel || '', at: Date.now(),
      // v1.80.0：记住所属剧集，点「最近播放」续播时也能拉起整部剧的视频列表
      seriesKey: item.seriesKey || '', seriesTitle: item.seriesTitle || '',
      pos: old && old.pos > 3 ? old.pos : 0
    };
    // v1.81.0：同一部剧只留最新看过的那一集（用户反馈「最近播放里应该只留最新的一个」）。
    // 组键用「片源 + 剧名」，兼容升级前没有 seriesKey 的老记录。
    var group = seriesGroupKey(entry);
    recentList = [entry].concat(recentList.filter(function (x) {
      return x.key !== item.key && seriesGroupKey(x) !== group;
    })).slice(0, RECENT_MAX);
    saveRecent();
  }
  function updateRecentPos(key, pos) {
    if (!key) return;
    var e = recentList.filter(function (x) { return x.key === key; })[0];
    if (!e) return;
    e.pos = Math.max(0, Number(pos) || 0);
    saveRecent();
  }
  function activeRecent() {
    var ids = ((cfg && cfg.sources) || []).filter(function (s) { return s.enabled !== false; })
      .map(function (s) { return s.id; });
    var list = recentList.filter(function (e) { return ids.indexOf(e.source) >= 0 && inActiveSource(e); })
      .sort(function (a, b) { return (Number(b.at) || 0) - (Number(a.at) || 0); });
    // v1.81.0：兼容旧存档里同剧多集并存的记录，展示时按剧去重只留最新一集
    var seen = {}, out = [];
    list.forEach(function (e) {
      var g = seriesGroupKey(e);
      if (seen[g]) return;
      seen[g] = 1; out.push(e);
    });
    return out;
  }
  /* v1.82.0：最近播放也要显示真实海报。
     从「最近播放」点进去再切选集时，分集是拿 seriesMovieOf() 造的临时剧集卡片反查出来的，
     旧版那张临时卡没有 poster，于是 rememberPlay 存进去的分集 poster 为空，
     最近播放卡片退回 makePlaceholder() 的渐变 + 🍿 占位（用户反馈「海报墙变成两张色块卡」）。
     这里按 seriesKey → 剧名 → 已缓存分集的顺序反查片库封面，新旧记录都能补回来。 */
  function recentPosterOf(e) {
    if (!e) return '';
    var src = e.source || '', hit;
    if (e.seriesKey) {
      hit = library.filter(function (x) { return x.key === e.seriesKey; })[0];
      if (hit && hit.poster) return hit.poster;
    }
    var name = e.parentTitle || e.seriesTitle || e.title || '';
    if (name) {
      var flat = name.replace(/\s/g, '').toLowerCase();
      hit = library.filter(function (x) {
        return x.source === src && x.poster &&
          ((x.title || '').replace(/\s/g, '').toLowerCase() === flat ||
           (x.rawTitle || '').replace(/\s/g, '').toLowerCase() === flat);
      })[0];
      if (hit) return hit.poster;
    }
    var keys = Object.keys(seriesEps);
    for (var i = 0; i < keys.length; i++) {
      if (e.seriesKey && keys[i] !== e.seriesKey) continue;
      var eps = seriesEps[keys[i]] || [];
      for (var j = 0; j < eps.length; j++) {
        if (eps[j] && eps[j].poster && eps[j].key === e.key) return eps[j].poster;
      }
      if (e.seriesKey && eps.length && eps[0].poster) return eps[0].poster;
    }
    return '';
  }
  function recentCardHTML(e) {
    var m = { poster: e.poster || recentPosterOf(e), placeholder: makePlaceholder(e.title || '影片'), title: e.title };
    // 剧集：主标题用剧名，副标题用分集友好名（第 N 集）；电影：主标题片名
    var dispTitle = e.parentTitle || e.title || '影片';
    var sub = e.parentTitle ? (e.epLabel || e.episode || '')
      : ((e.episode && e.episode !== e.title) ? e.episode : '');
    return '<article class="pc-card pc-card-recent" data-act="pop-play-recent" data-id="' + esc(e.key) +
      '" title="继续播放：' + esc(dispTitle) + '">' +
      '<div class="pc-art">' + artHTML(m) +
      '<span class="pc-resume-badge">▶ 继续播放</span>' +
      (e.pos > 3 ? '<span class="pc-resume-pos">看到 ' + fmtClock(e.pos) + '</span>' : '') +
      '</div>' +
      '<div class="pc-info"><h4>' + esc(dispTitle) + '</h4>' +
      (sub ? '<div class="pc-meta">' + esc(sub) + '</div>' : '') +
      '<div class="pc-src">' + esc(e.sourceName || '') + '</div></div></article>';
  }
  /* 每次渲染 / 窗口尺寸变化后重排「最近播放」：先量出这排海报在当前宽度下能放几个格，
     再只渲染这么多个最近条目（能放 3 个就 3 个、能放 4 个就 4 个）。 */
  function fillRecent() {
    if (!root) return;
    var host = root.querySelector('.pc-recent');
    if (!host) return;
    var wall = host.querySelector('.pc-wall-recent');
    if (!wall) return;
    var list = activeRecent();
    if (!list.length) { if (host.parentNode) host.parentNode.removeChild(host); return; }
    var cols = 0;
    var w = wall.clientWidth;
    if (w > 0) {
      var tracks = (window.getComputedStyle(wall).gridTemplateColumns || '').trim();
      if (tracks && tracks !== 'none') {
        cols = tracks.split(/\s+/).filter(function (x) { return !!x; }).length;
      }
    }
    if (!cols) cols = 4;
    var show = list.slice(0, cols);
    wall.innerHTML = show.map(recentCardHTML).join('');
    var cnt = host.querySelector('.pc-recent-count');
    if (cnt) cnt.textContent = '共 ' + list.length + ' 个';
    host.setAttribute('data-cols', String(cols));
    host.setAttribute('data-shown', String(show.length));
  }
  /* 播放结束回到海报墙时：若无「最近播放」区块则补建，有则刷新顺序与进度标签 */
  function syncRecentSection() {
    if (!root || !document.body.contains(root)) return;
    var area = root.querySelector('.pc-wall-area');
    if (!area) return;
    var host = root.querySelector('.pc-recent');
    if (!activeRecent().length) { if (host && host.parentNode) host.parentNode.removeChild(host); return; }
    if (!host) {
      host = document.createElement('section');
      host.className = 'pc-group pc-recent';
      host.innerHTML = '<h3 class="pc-group-title">最近播放<small class="pc-recent-count"></small></h3>' +
        '<div class="pc-wall pc-wall-group pc-wall-recent"></div>';
      area.insertBefore(host, area.firstChild);
    }
    fillRecent();
  }
  var _recentRT = null;
  window.addEventListener('resize', function () {
    clearTimeout(_recentRT);
    _recentRT = setTimeout(fillRecent, 120);
  });

  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function api(path, opts) {
    return fetch(API + path, Object.assign({ credentials: 'same-origin' }, opts || {}))
      .then(function (r) {
        return r.text().then(function (t) {
          var j = null;
          try { j = t ? JSON.parse(t) : null; } catch (e) { /* 非 JSON（静态站点 404 页面等） */ }
          if (j && typeof j === 'object') {
            window.__HC_HAS_API = true;
            return j;
          }
          throw new Error('HTTP ' + r.status);
        });
      })
      .catch(function (e) {
        // v1.93.0：静态站点 / 主屏幕 Web App 没有 /api/popcorn 后端，改由本机片源引擎直连
        if (window.LocalPopcorn && window.LocalPopcorn.api) {
          window.__HC_HAS_API = false;
          return window.LocalPopcorn.api(path, opts);
        }
        throw e;
      });
  }
  function useLocalPopcorn() {
    return !!(window.LocalPopcorn && window.LocalPopcorn.enabled && window.LocalPopcorn.enabled());
  }
  function postJSON(path, body) {
    return api(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
  }

  /* ---------------- 配置加载 ---------------- */
  function resolveConfig(r) {
    var cached = readSrcCache();
    if (!r || !r.ok) {
      return { decode: {}, sources: cached, settings: {}, tmdbConfigured: false, offline: true, _restored: cached.length > 0 };
    }
    var list = (r.sources || []).filter(Boolean);
    if (list.length) {
      writeSrcCache(list);
      r._restored = false;
      return r;
    }
    if (r.offline && cached.length) {
      r.sources = cached;
      r._restored = true;
      return r;
    }
    if (!r.offline) writeSrcCache([]);
    r._restored = false;
    return r;
  }
  function loadConfig() {
    return api('/config').then(function (r) {
      cfg = resolveConfig(r);
      return cfg;
    }).catch(function () {
      var cached = readSrcCache();
      cfg = { decode: {}, sources: cached, settings: {}, tmdbConfigured: false, offline: true, _restored: cached.length > 0 };
      return cfg;
    });
  }

  // v1.72.0：按反馈删除搜索框 / 片源下拉 / 「只看儿童友好」筛选条。
  // 海报墙只展示儿童友好的影片，不需要家长或孩子再切换选项。
  function kidSafe(m) {
    if (m.adult) return false;
    var max = (cfg && cfg.settings && cfg.settings.kidsMaxRating) || 7;
    if (m.rating && Number(m.rating) > max + 3) return false; // 成人分级一般 10+/18+
    return true;
  }

  /* ---------------- 聚合媒体库（v1.76.0：按目录 / 媒体库分组，分类更全） ----------------
     参考「网易爆米花」媒体库：根目录里的每个文件夹 / 媒体库都是一个分类，
     分类里的影片（含 Series 剧集卡）放在该分类区块下；根目录直接的文件归到片源名。
     旧版只展开前 8 个目录并把所有文件平铺，分类少、海报墙一大片。 */
  var MAX_GROUPS = 40;            // 分类总数上限，防止超大媒体库拖慢首屏
  var MAX_PER_GROUP = 60;         // 每个分类最多取多少部
  /* v1.76.0：片名里的「动物植物 · 哺乳动物」「科技工程 · 航空航天」这类
     主题前缀本身就是现成分类。根目录平铺的剧集库按前缀细分，分类更全，
     展示方式更接近参考的「媒体库 / 最新斑马百科 / 最新斑马专题」多区块。 */
  function topicOf(name) {
    var n = cleanSeriesName(name || '');
    var parts = n.split(/\s*[·・•\-—_]\s*|\s{2,}/);
    var head = (parts[0] || '').trim();
    if (head && head.length >= 2 && head.length <= 10 && head !== n && parts.length > 1) return head;
    return '';
  }
  function pushGroup(groups, name, it) {
    var g = groups.filter(function (x) { return x.name === name; })[0];
    if (!g) { g = { name: name, items: [] }; groups.push(g); }
    if (g.items.length < MAX_PER_GROUP) g.items.push(it);
  }
  function refreshLibrary() {
    if (loading) { reloadQueued = true; return Promise.resolve(); }
    loading = true;
    var sources = (cfg && cfg.sources || []).filter(function (s) { return s.enabled !== false; });
    if (!sources.length) {
      library = []; libraryGroups = []; sourceMovies = {}; loading = false; render();
      if (reloadQueued) { reloadQueued = false; return refreshLibrary(); }
      return Promise.resolve();
    }
    var tasks = sources.map(function (s) {
      return api('/browse?source=' + encodeURIComponent(s.id) + '&path=')
        .then(function (r) {
          if (!r || !r.ok) throw new Error((r && r.error) || '连接失败');
          var items = r.items || [];
          delete sourceErrors[s.id];
          sourceMovies[s.id] = items;
          var groups = [];
          var rootFiles = items.filter(function (it) { return !it.dir; });
          if (rootFiles.length) {
            // 根目录平铺：先按片名主题前缀细分，没有前缀的才归到片源名
            var byTopic = [], plain = [];
            rootFiles.forEach(function (it) {
              var t = topicOf(it.name);
              if (t) byTopic.push({ t: t, it: it });
              else plain.push(it);
            });
            byTopic.forEach(function (x) { pushGroup(groups, x.t, x.it); });
            plain.forEach(function (it) { pushGroup(groups, s.name || '媒体库', it); });
            groups = groups.slice(0, MAX_GROUPS);
          }
          // 展开所有一级目录（不再只取前 8 个），每个目录就是一个分类
          var dirs = items.filter(function (it) { return !!it.dir; }).slice(0, MAX_GROUPS);
          return Promise.all(dirs.map(function (d) {
            var p = (s.type === 'jellyfin' || s.type === 'emby') ? d.id : (d.path || d.name || '');
            return api('/browse?source=' + encodeURIComponent(s.id) + '&path=' + encodeURIComponent(p))
              .then(function (rr) {
                var sub = (rr && rr.ok && rr.items) ? rr.items : [];
                // 目录里若还有子目录（剧集库常见），作为 Series 卡保留，点开选分集
                var filesAndDirs = sub.filter(function (it) { return !it.dir || it.itemType === 'Series'; });
                return { name: cleanSeriesName(d.name || '分类'), items: filesAndDirs.slice(0, MAX_PER_GROUP) };
              })
              .catch(function () { return { name: cleanSeriesName(d.name || '分类'), items: [] }; });
          })).then(function (subGroups) {
            return groups.concat(subGroups);
          });
        })
        .then(function (groups) {
          return groups.map(function (g) {
            return { name: g.name, items: g.items.map(function (it) { return normalizeMovie(it, s, g.name); }) };
          });
        })
        .catch(function (e) {
          sourceMovies[s.id] = [];
          sourceErrors[s.id] = String((e && e.message) || e || '连接失败');
          return [];
        });
    });
    return Promise.all(tasks).then(function (all) {
      libraryGroups = [];
      all.forEach(function (gs) {
        gs.forEach(function (g) {
          if (!g || !g.name) return;
          var exist = libraryGroups.filter(function (x) { return x.name === g.name; })[0];
          if (exist) exist.items = exist.items.concat(g.items).slice(0, MAX_PER_GROUP * 2);
          else libraryGroups.push({ name: g.name, items: g.items.slice() });
        });
      });
      libraryGroups = libraryGroups.slice(0, MAX_GROUPS);
      library = [];
      libraryGroups.forEach(function (g) { library = library.concat(g.items); });
      Object.keys(sourceErrors).forEach(function (id) {
        if (!sources.some(function (s) { return s.id === id; })) delete sourceErrors[id];
      });
      // v1.84.0：只要有任一分区成功拉取，就把整份片库存本机做离线兜底。
      // 即便某个片源暂时失败，也不清掉缓存（下次成功会整体覆盖）。
      if (libraryGroups.length) {
        writeLibCache(libraryGroups);
        libIsCached = false;
      } else {
        // 全部片源都失败（同步主机不可达）——用本机缓存片库兜底，别让海报墙全空。
        var cachedGroups = readLibCache();
        if (cachedGroups.length) {
          libraryGroups = cachedGroups;
          library = [];
          libraryGroups.forEach(function (g) { library = library.concat(g.items || []); });
          libIsCached = true;
        }
      }
      loading = false;
      render();
      // 异步刮削（无 key 时用文件名兜底，快且不依赖网络）；原生封面不再刮削，避免标题被改名
      library.forEach(function (m) { if (!m.nativePoster) scrapeOne(m); });
      if (reloadQueued) { reloadQueued = false; refreshLibrary(); }
    }).catch(function () {
      // v1.84.0：极端异常（如缓存解析失败）也用缓存兜底一次
      if (!libraryGroups.length) {
        var cachedGroups = readLibCache();
        if (cachedGroups.length) {
          libraryGroups = cachedGroups;
          library = [];
          libraryGroups.forEach(function (g) { library = library.concat(g.items || []); });
          libIsCached = true;
        }
      }
      loading = false; render();
      if (reloadQueued) { reloadQueued = false; refreshLibrary(); }
    });
  }

  /* ---------------- 配置自动同步（v1.72.0） ----------------
     家长端在另一端添加 / 停用 / 删除片源后，孩子端无需切 tab 或手动刷新：
     每 3 秒比对一次片源配置签名，发现变化就自动重绘并重新拉取海报墙；
     切回前台 / 窗口重新聚焦时也立刻检查一次。 */
  function cfgSignature(c) {
    try {
      return JSON.stringify({
        sources: (c && c.sources) || [],
        settings: (c && c.settings) || {},
        decode: (c && c.decode) || null,
        tmdb: !!(c && c.tmdbConfigured),
        offline: !!(c && c.offline)
      });
    } catch (e) { return ''; }
  }
  function pollConfig() {
    lastPollAt = Date.now();
    if (!root || !document.body.contains(root)) return;   // 已离开爆米花页面
    if (loading) return;                                  // 等这一轮拉取结束
    if (player) return;                                   // v1.80.0：播放中不轮询配置，避免抢带宽 / 打断解码
    api('/config').then(function (r) {
      if (!r || !r.ok) return;
      var next = resolveConfig(r);
      if (cfg && cfgSignature(next) === cfgSignature(cfg)) return;
      cfg = next;
      render();
      refreshLibrary();
    }).catch(function () { /* 离线时静默，下一次轮询再试 */ });
  }
  function ensurePolling() {
    if (pollTimer) return;
    pollTimer = setInterval(pollConfig, POLL_MS);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) pollConfig();
    });
    window.addEventListener('focus', function () { pollConfig(); });
  }

  /* v1.74.0：Emby 剧集库的根节点是 Series（如「-动物植物-哺乳动物」），点开先选分集再播放。 */
  function cleanSeriesName(name) {
    var t = String(name || '').replace(/^[\s\-_.·]+/, '').replace(/[-_]+/g, ' · ').replace(/\s+/g, ' ').trim();
    return t || String(name || '剧集');
  }
  function stripSeriesPrefix(epName, seriesRaw) {
    var n = String(epName || '').trim();
    if (seriesRaw) {
      var base = String(seriesRaw).replace(/^[\s\-_.·]+/, '');
      var variants = [String(seriesRaw), base, base.replace(/[-_]+/g, ''), base.replace(/[-_]+/g, ' ')];
      for (var i = 0; i < variants.length; i++) {
        if (variants[i] && n.toLowerCase().indexOf(variants[i].toLowerCase()) === 0) {
          n = n.slice(variants[i].length).replace(/^[\s\-_.·]+/, '');
          break;
        }
      }
    }
    return n || String(epName || '');
  }
  function posterURL(it, s) {
    if (useLocalPopcorn() && window.LocalPopcorn.posterURL) {
      return window.LocalPopcorn.posterURL(s.id, it.posterId) || '';
    }
    return API + '/poster?source=' + encodeURIComponent(s.id) + '&item=' + encodeURIComponent(it.posterId);
  }
  function normalizeMovie(it, s, group) {
    var name = String(it.name || '影片');
    var parsed = parseNameLocal(name);
    var ptype = (it.itemType === 'Movie' || it.itemType === 'Episode' || it.itemType === 'Series') ? it.itemType : '';
    var isSeries = ptype === 'Series';
    return {
      key: s.id + '|' + it.id, source: s.id, sourceName: s.name, sourceType: s.type || '',
      group: group || s.name || '媒体库',
      id: it.id, path: it.path || '', fileId: it.fileId || '',
      rawTitle: name,
      title: isSeries ? cleanSeriesName(name) : (it.overview ? name : (parsed.title || name)),
      year: it.year || parsed.year || '', episode: parsed.episode || '',
      overview: it.overview || '', rating: it.rating || 0,
      // v1.73.0：Emby / Jellyfin 自带封面；电脑服务端走带 token 代理，
      // v1.93.0：本机模式直接生成带 api_key 的图片直链
      poster: it.posterId ? posterURL(it, s) : '',
      nativePoster: !!it.posterId,
      placeholder: makePlaceholder(name),
      adult: false, scraped: false, isEpisode: ptype === 'Episode', isSeries: isSeries
    };
  }
  function parseNameLocal(name) {
    var s = String(name).replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[._]+/g, ' ');
    var year = '';
    var ym = s.match(/\b(19|20)\d{2}\b/);
    if (ym) { year = ym[0]; s = s.replace(ym[0], ' '); }
    var episode = '';
    var em = s.match(/\bS(\d{1,2})[\s.-]*E(\d{1,3})\b/i) || s.match(/第\s*(\d{1,3})\s*集/);
    if (em) episode = em[0];
    s = s.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
    return { title: s, year: year, episode: episode };
  }
  function makePlaceholder(seed) {
    var palettes = [
      ['#FFB26B', '#FF6F91'], ['#7BC8F6', '#4A90D9'], ['#A8E6CF', '#3CB371'],
      ['#FFD86F', '#FC6262'], ['#C3AED6', '#8E6BB5'], ['#F9A8D4', '#F472B6']
    ];
    var h = 0, s = String(seed);
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    var p = palettes[h % palettes.length];
    return { gradient: p, emoji: '🍿', title: s };
  }

  function scrapeOne(m) {
    return postJSON('/scrape', { title: m.title, year: m.year }).then(function (r) {
      var meta = r && r.meta;
      if (!meta) return;
      if (meta.title) m.title = meta.title;
      if (meta.overview) m.overview = meta.overview;
      if (meta.year) m.year = meta.year;
      if (meta.poster && !m.poster) m.poster = meta.poster;
      if (meta.backdrop) m.backdrop = meta.backdrop;
      if (meta.rating) m.rating = meta.rating;
      if (meta.adult) m.adult = true;
      if (meta.placeholder) m.placeholder = meta.placeholder;
      m.scraped = true;
      // 只重绘卡片缩略区域，避免整树重建打断用户滚动 / 播放
      patchCard(m);
    }).catch(function () { m.scraped = true; });
  }
  function patchCard(m) {
    if (!root) return;
    var card = root.querySelector('[data-key="' + cssEsc(m.key) + '"]');
    if (!card) return;
    var art = card.querySelector('.pc-art');
    if (!art) return;
    art.innerHTML = artHTML(m);
  }
  function cssEsc(s) { return String(s).replace(/["\\]/g, '\\$&'); }

  /* ---------------- 渲染 ---------------- */
  function artHTML(m) {
    if (m.poster) {
      // v1.93.0：本机模式的封面是带 api_key 的直链，原样使用不再套 /poster?u=
      var pu = (m.poster.indexOf(API + '/') === 0 || /^https?:\/\//i.test(m.poster))
        ? m.poster : API + '/poster?u=' + encodeURIComponent(m.poster);
      return '<img class="pc-poster" src="' + esc(pu) + '" alt="" loading="lazy" />';
    }
    var g = m.placeholder && m.placeholder.gradient || ['#FFB26B', '#FF6F91'];
    var emoji = m.placeholder && m.placeholder.emoji || '🍿';
    return '<div class="pc-ph" style="background:linear-gradient(135deg,' + g[0] + ',' + g[1] + ')">' +
      '<span class="pc-ph-emoji">' + emoji + '</span></div>';
  }
  function cardHTML(m) {
    var meta = [m.year, m.episode, m.isSeries ? '点开选分集' : ''].filter(Boolean).join(' · ');
    var overview = m.overview ? esc(m.overview.slice(0, 56)) + (m.overview.length > 56 ? '…' : '') : '';
    return '<article class="pc-card" data-key="' + esc(m.key) + '" data-act="pop-play" data-id="' + esc(m.key) + '">' +
      '<div class="pc-art">' + artHTML(m) + '<span class="pc-play">▶</span></div>' +
      '<div class="pc-info"><h4>' + esc(m.title) + '</h4>' +
      (meta ? '<div class="pc-meta">' + esc(meta) + '</div>' : '') +
      (overview ? '<p class="pc-desc">' + overview + '</p>' : '') +
      '<div class="pc-src">' + esc(m.sourceName) + '</div></div></article>';
  }
  function visibleMovies() {
    // v1.81.0：切换片源后海报墙、最近播放都只显示该片源的内容
    return library.filter(function (m) { return kidSafe(m) && inActiveSource(m); });
  }

  function render() {
    if (!root) return;
    var sources = cfg && cfg.sources || [];
    // v1.81.0：片源被删除 / 停用后，清掉已失效的筛选，避免海报墙空白
    if (activeSourceId && !sources.some(function (s) { return s.id === activeSourceId && s.enabled !== false; })) {
      activeSourceId = '';
      try { localStorage.setItem(SRC_FILTER_KEY, ''); } catch (e) {}
    }

    // v1.73.0：按反馈删除顶部横幅（hero），页面直接从操作条 / 海报墙开始
    var shore = ['<div class="popcorn-app">'];
    // v1.72.0：搜索 / 片源筛选 / 儿童友好开关整条删除；家长端只保留管理按钮。
    if (!readOnly) {
      shore.push('<section class="pc-toolbar pc-actions">' +
        '<button class="btn btn-ghost btn-sm pop-act" data-act="pop-pick-local">📂 打开本地视频</button>' +
        '<button class="btn btn-primary btn-sm pop-act" data-act="pop-add-source">＋ 添加片源</button>' +
        '<button class="btn btn-ghost btn-sm pop-act" data-act="pop-refresh"' + (loading ? ' disabled' : '') + '>↻ 刷新</button>' +
        '</section>');
    }
    // 家长端额外列出已配置片源，支持停用 / 删除；孩子端完全看不到这些管理按钮。
    // v1.81.0：片源多于一个时，点片源名称即可切换当前浏览的片源（孩子端只读也能切换）。
    if (sources.length && (!readOnly || sources.length > 1)) {
      var canSwitch = sources.length > 1;
      shore.push('<section class="pc-srcbar"><span class="pc-srcbar-label">已设置片源</span>' +
        (canSwitch ? '<span class="pc-src-chip pc-src-switch' + (activeSourceId ? '' : ' active') +
          '" data-act="pop-switch-source" data-id="" title="显示全部片源">全部</span>' : '') +
        sources.map(function (s) {
          // v1.92.0：单击切换片源、双击编辑片源；停用 / 删除收进编辑弹窗，标签保持干净。
          var sw = canSwitch || !readOnly;
          var cls = 'pc-src-chip' + (sw ? ' pc-src-switch' : '') +
            (canSwitch && activeSourceId === s.id ? ' active' : '') + (s.enabled === false ? ' off' : '');
          return '<span class="' + cls + '"' +
            (sw ? ' data-act="pop-switch-source" data-id="' + esc(s.id) + '"' : '') +
            (readOnly ? (canSwitch ? ' title="只看这个片源"' : '')
              : ' title="单击切换片源，双击编辑片源"') + '>' +
            esc(s.name) + '</span>';
        }).join('') + '</section>');
    }
    // v1.79.0：片源列表来自本机备份时的提示（不遮挡操作，只在配置区下方一行说明）
    if (cfg && cfg._restored && sources.length && !cfg.localPlay) {
      shore.push('<div class="pc-src-restored">' +
        (readOnly
          ? '当前显示的是本机保存的片源；连上家长端电脑后会自动刷新海报。'
          : '已从本机备份恢复片源列表；连上家长端电脑服务（或将同步地址填对）后，海报和播放会自动恢复。') +
        '</div>');
    }
    // v1.84.0：把生硬的英文错误译成家长能懂的中文，并说明已用离线缓存兜底
    function friendlyErr(msg) {
      var m = String(msg || '');
      if (m.indexOf('sync server unavailable') >= 0) return '家长端电脑服务暂时连不上，请确认电脑已开机、与平板在同一 WiFi，并已运行服务端';
      if (m.indexOf('fetch') >= 0 || m.indexOf('Failed') >= 0) return '网络连接失败，请检查 WiFi 或同步地址';
      return m;
    }
    // v1.73.0：片源连接失败时明确告诉家长原因（旧版静默吞错，海报墙看起来就是「没刷新」）
    var errIds = Object.keys(sourceErrors);
    if (errIds.length) {
      shore.push('<section class="pc-src-err">' +
        '<div class="pc-src-err-title">⚠️ ' + (readOnly ? '片源连接失败，请让爸爸妈妈检查片源设置' : '有片源连接失败，暂时显示上次保存的影片') + '</div>' +
        errIds.map(function (id) {
          var src = (cfg && cfg.sources || []).filter(function (x) { return x.id === id; })[0];
          return '<div class="pc-src-err-item"><b>' + esc((src && src.name) || id) + '</b>：' + esc(friendlyErr(sourceErrors[id])) + '</div>';
        }).join('') + '</section>');
    }
    // v1.84.0：离线缓存生效时的明确提示（片名 / 分区 / 选集都在，海报暂用占位，恢复后自动刷新）
    if (libIsCached) {
      var mins = Math.round((Date.now() - libCacheAt()) / 60000);
      shore.push('<div class="pc-lib-cached">当前显示上次保存的影片' +
        (mins > 0 ? '（' + (mins >= 60 ? Math.floor(mins / 60) + ' 小时前' : mins + ' 分钟前') + '）' : '') +
        '，片名和选集可正常查看；连上家长端电脑后海报会自动恢复。</div>');
    }
    var srcError = '';
    if (cfg && cfg.offline && !cfg.localPlay) {
      // v1.75.0：APK 本机已能保存片源配置，但海报刮削 / 播放仍需家长端电脑服务端。
      // v1.91.0：cfg.localPlay 表示 APK 本机已内置完整片源服务（浏览/海报/播放），
      // 不再提示「需连接家长端电脑服务端」。
      // v1.79.0：若已用本机备份兜底显示片源，由上方 .pc-src-restored 提示条说明，
      // 这里不再叠加「离线模式 / 还没有片源」的大段空状态，避免自相矛盾。
      if (!cfg._restored) srcError = readOnly
        ? '<div class="pc-empty">当前是离线模式：请让爸爸妈妈在家长端连接电脑服务端并添加片源。</div>'
        : '<div class="pc-empty">片源可在本机添加并保存；要抓取海报和播放影片，需在「我的设置 → 局域网同步」连接家长端所在的电脑服务端（<code>node server.js</code>）。</div>';
    } else if (!sources.length) {
      srcError = readOnly
        ? '<div class="pc-empty">还没有影片。请让爸爸妈妈在家长端添加片源，添加后这里会自动刷新出海报。</div>'
        : '<div class="pc-empty">还没有片源。点右上角「＋ 添加片源」，可接入 <b>本地视频 / WebDAV / NAS / 网盘 / Jellyfin / Emby</b>。</div>';
    }

    shore.push('<section class="pc-wall-area">');
    var list = visibleMovies();
    // v1.78.0：海报墙最上方「最近播放」占位（实际条目由 fillRecent 按屏宽能放几张就填几张）
    if (activeRecent().length) {
      shore.push('<section class="pc-group pc-recent" data-cols="0" data-shown="0">' +
        '<h3 class="pc-group-title">最近播放<small class="pc-recent-count"></small></h3>' +
        '<div class="pc-wall pc-wall-group pc-wall-recent"></div></section>');
    }
    // v1.76.0：按媒体库 / 目录分区展示，每个分类一个标题 + 一排小海报；
    // 分类不够全、海报太大这两条反馈一并解决（卡片尺寸在 popcorn.css 里缩小）。
    var grouped = [];
    libraryGroups.forEach(function (g) {
      var items = g.items.filter(function (it) { return kidSafe(it) && inActiveSource(it); });
      if (items.length) grouped.push({ name: g.name, items: items });
    });
    if (grouped.length) {
      shore.push(grouped.map(function (g) {
        return '<section class="pc-group">' +
          '<h3 class="pc-group-title">' + esc(g.name) + '<small>共 ' + g.items.length + ' 部</small></h3>' +
          '<div class="pc-wall pc-wall-group">' + g.items.map(cardHTML).join('') + '</div>' +
          '</section>';
      }).join(''));
    } else if (list.length) {
      shore.push('<div class="pc-wall">' + list.map(cardHTML).join('') + '</div>');
    } else if (!srcError && !errIds.length) {
      shore.push('<div class="pc-empty">' + (cfg && cfg._restored ? '已从本机备份恢复片源列表；联网后会自动加载影片海报。' : '暂时没有适合小朋友看的影片。') + '</div>');
    }
    shore.push('</section>');
    if (srcError) shore.push(srcError);
    shore.push('<div class="pc-foot">海报与简介自动刮削（TMDB 可选），无网络时用文件名解析与内置配色海报兜底 · 视频解码：硬解优先，软解兜底</div>');
    shore.push('</div>');
    root.innerHTML = shore.join('');
    fillRecent();
  }

  function renderWallOnly() {
    if (!root) return;
    var wall = $('.pc-wall', root);
    if (!wall) return render();
    var list = visibleMovies();
    wall.innerHTML = list.length ? list.map(cardHTML).join('') :
      '<div class="pc-empty">' + (cfg && cfg._restored ? '已从本机备份恢复片源列表；联网后会自动加载影片海报。' : '暂时没有适合小朋友看的影片。') + '</div>';
  }
  function debounce(fn, ms) {
    var t; return function () { clearTimeout(t); t = setTimeout(fn, ms); };
  }

  /* ---------------- 片源管理弹窗 ---------------- */
  var TYPES = [
    { k: 'local', label: '📁 本机视频目录', hint: '电脑 data/popcorn-media 文件夹里的视频' },
    { k: 'webdav', label: '🌐 WebDAV', hint: '支持 WebDAV 的网盘 / 服务器（含账号密码）' },
    { k: 'nas', label: '🗄️ NAS 网络存储', hint: '群晖 / 威联通等，走 WebDAV 协议' },
    { k: 'jellyfin', label: '🎬 Jellyfin', hint: '家庭影音服务器（API Key）' },
    { k: 'emby', label: '🎞️ Emby', hint: '家庭影音服务器（API Key）' },
    { k: 'oauth', label: '☁️ OAuth 网盘', hint: 'Google Drive / OneDrive / Dropbox（授权登录）' }
  ];
  var pendingType = 'local';
  function openAddSource() {
    pendingType = 'local';
    showModal(addSourceHTML(null), true);
    bindForm();
  }
  /* v1.92.0：双击片源标签进入编辑；复用添加表单，预填已有配置，停用 / 删除放到弹窗底部。 */
  function openEditSource(id) {
    var src = ((cfg && cfg.sources) || []).filter(function (x) { return x.id === id; })[0];
    if (!src) return;
    pendingType = src.type || 'local';
    showModal(addSourceHTML(src), true);
    fillEditForm(src);
    bindForm();
  }
  function addSourceHTML(edit) {
    var t = edit ? (edit.type || 'local') : pendingType;
    pendingType = t;
    var opts = TYPES.map(function (x) {
      return '<button class="pc-type' + (t === x.k ? ' active' : '') + '" data-act="pop-type" data-type="' + x.k + '">' +
        '<span class="pc-type-label">' + x.label + '</span><small>' + x.hint + '</small></button>';
    }).join('');
    var tLabel = (TYPES.filter(function (x) { return x.k === t; })[0] || {}).label || t;
    return '<div class="modal-top"><h3 id="modalTitle">' + (edit ? '编辑片源' : '添加片源') +
      '</h3><button class="modal-close" data-act="close">×</button></div>' +
      '<div class="modal-body pc-form' + (edit ? ' pc-chosen' : '') + '">' +
      (edit ? '<div class="pc-edit-type">片源类型：' + esc(tLabel) + '（编辑时不可更改）</div>' : '<div class="pc-types">' + opts + '</div>') +
      formForType(t) +
      (edit ? '<input type="hidden" id="popEditId" value="' + esc(edit.id) + '" />' : '') +
      '</div><div class="modal-foot">' +
      (edit
        ? '<button class="btn btn-ghost btn-sm" data-act="pop-toggle-source" data-id="' + esc(edit.id) + '">' +
            (edit.enabled === false ? '启用片源' : '停用片源') + '</button>' +
          '<button class="btn btn-ghost btn-sm pc-danger" data-act="pop-remove-source" data-id="' + esc(edit.id) + '">删除片源</button>' +
          '<span class="pc-foot-spacer"></span>'
        : '') +
      /* v1.78.0：按反馈把「保存片源」与「取消」位置对调（保存片源在左，取消在右） */
      '<button class="btn btn-primary" data-act="pop-save-source">保存片源</button>' +
      '<button class="btn btn-ghost" data-act="close">取消</button></div>';
  }
  function fillEditForm(src) {
    setVal('popFName', src.name || '');
    if (isNetworkType(src.type)) {
      var raw = String(src.url || '');
      var m = raw.match(/^(https?):\/\/([^\/]+)(\/.*)?$/i);
      if (m) {
        setVal('popFProtocol', m[1].toLowerCase());
        var host = m[2], port = '';
        var hm = host.match(/^(.*):(\d+)$/);
        if (hm) { host = hm[1]; port = hm[2]; }
        setVal('popFHost', host + (m[3] && m[3] !== '/' ? m[3] : ''));
        if (port) setVal('popFPort', port);
      }
      setVal('popFUser', src.user || (src.basic && src.basic.user) || '');
      var pw = $('#popFPass');
      if (pw) pw.placeholder = src.hasPass ? '不修改请留空（已保存密码）' : '选填';
    } else if (src.type === 'oauth') {
      setVal('popFProvider', src.provider || 'generic');
      setVal('popFClientId', src.clientId || '');
    }
    // 编辑时不提供「更换片源类型」，避免把隐藏的编辑 id 和已填内容冲掉
    var ch = $('.pc-change', $('#modalInner'));
    if (ch) ch.style.display = 'none';
  }
  function formForType(t) {
    var common = '<button type="button" class="pc-smart pc-change" data-act="pop-change-type">更换片源类型 ▾</button>' +
      '<label class="pc-field"><span>名称</span><input id="popFName" placeholder="选填，自动获取名称" /></label>';
    if (t === 'local') {
      return common + '<label class="pc-field"><span>目录</span><span class="pc-static">data/popcorn-media（把视频文件放进去即可）</span></label>';
    }
    // v1.71.0：按网易爆米花的「添加 Emby」样式填写：协议 / 地址 / 端口 / 用户名 / 密码 / 智能粘贴。
    if (t === 'webdav' || t === 'nas' || t === 'jellyfin' || t === 'emby') {
      var isMedia = (t === 'jellyfin' || t === 'emby');
      var defPort = isMedia ? '8096' : '5005';
      var title = isMedia ? (t === 'emby' ? 'Emby' : 'Jellyfin') : (t === 'nas' ? 'NAS' : 'WebDAV');
      return common +
        '<label class="pc-field"><span>协议</span><select id="popFProtocol">' +
          '<option value="http">HTTP</option><option value="https">HTTPS</option></select></label>' +
        '<label class="pc-field"><span>地址<b class="pc-req">*</b></span>' +
          '<input id="popFHost" placeholder="请输入 IP 或域名" /></label>' +
        '<label class="pc-field"><span>端口</span><input id="popFPort" inputmode="numeric" value="' + defPort + '" /></label>' +
        '<label class="pc-field"><span>用户名<b class="pc-req">*</b></span><input id="popFUser" placeholder="必填" /></label>' +
        '<label class="pc-field"><span>密码</span><span class="pc-pass-row">' +
          '<input id="popFPass" type="password" placeholder="选填" />' +
          '<button type="button" class="pc-eye" data-act="pop-toggle-pass" aria-label="显示密码">👁</button></span></label>' +
        '<div class="pc-paste" id="popSmartBox">' +
          '<textarea id="popFPaste" rows="4" placeholder="粘贴文本到此处，将自动识别配置信息。&#10;例如：协议: HTTPS 地址: example.com 端口:443 账号: bmh 密码: password"></textarea>' +
          '<button type="button" class="btn btn-ghost btn-sm" data-act="pop-paste-parse">粘贴并识别</button></div>' +
        '<button type="button" class="pc-smart" data-act="pop-toggle-smart">智能粘贴 <span>▲</span></button>' +
        '<div class="pc-note">客户端使用 ' + title + ' 官方 API 直连媒体服务器，使用过程中不会扫描识别媒体库文件。' +
          (isMedia ? '用户名 / 密码只保存在服务端，不会下发到平板或网页。' : '') + '</div>';
    }
    if (t === 'oauth') {
      return common +
        '<label class="pc-field"><span>服务商</span><select id="popFProvider">' +
        '<option value="gdrive">Google Drive</option><option value="onedrive">OneDrive</option>' +
        '<option value="dropbox">Dropbox</option><option value="generic">自定义</option></select></label>' +
        '<label class="pc-field"><span>Client ID</span><input id="popFClientId" /></label>' +
        '<label class="pc-field"><span>Client Secret</span><input id="popFClientSecret" type="password" /></label>' +
        '<div class="pc-note">保存后点片源卡片上的「授权」，在浏览器完成登录，再把地址栏里的 code 粘贴回来。</div>';
    }
    return common;
  }
  function val(id) { var e = $('#' + id); return e ? e.value.trim() : ''; }
  function setVal(id, v) { var e = $('#' + id); if (e) e.value = v == null ? '' : String(v); }
  function isNetworkType(t) { return ['webdav', 'nas', 'jellyfin', 'emby'].indexOf(t) >= 0; }

  // 把「协议 + 地址 + 端口」合成后端要的 url；地址里已有的 scheme / 端口以表单为准。
  function composeURL(proto, host, port) {
    var h = String(host || '').trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
    if (!h) return '';
    var m = h.match(/^(\[[^\]]+\]|[^:\/]+)(:\d+)?(\/.*)?$/);
    if (!m) return proto + '://' + h;
    var authority = m[1] + (port ? ':' + String(port).replace(/\D/g, '') : (m[2] || ''));
    return proto + '://' + authority + (m[3] || '');
  }

  // 智能粘贴（v1.74.0）：兼容分享方给的「用户名 / 密码 / 服务器 / 协议 / 端口号」多行文本，
  // 也兼容「协议: HTTPS 地址: example.com 端口:443 账号: bmh 密码: password」和完整 URL。
  function parsePasteText(text) {
    var v = String(text || '').replace(/\r/g, '');
    var out = {}, m;
    var SEP = '\\s*[:：=]\\s*';
    function grab(re) { var r = v.match(re); return r && r[1] ? r[1].trim() : ''; }
    out.protocol = grab(new RegExp('(?:协议|protocol|scheme)' + SEP + '(https?)', 'i')).toLowerCase();
    out.host = grab(new RegExp('(?:服务器(?:地址)?|服务端|地址|域名|主机|host|server|address|ip)' + SEP + '([^\\s,;，；]+)', 'i'));
    out.port = grab(new RegExp('(?:端口号|端口|port)' + SEP + '(\\d{2,5})', 'i'));
    out.user = grab(new RegExp('(?:用户名|账号|帐号|账户|用户|user(?:name)?|account|login)' + SEP + '([^\\s,;，；]+)', 'i'));
    out.pass = grab(new RegExp('(?:密码|口令|password|passwd|pass|pwd)' + SEP + '([^\\s,;，；]+)', 'i'));
    // 名称只认行首 / 空白后的 name，避免把 Username 里的 name 当名称
    out.name = grab(new RegExp('(?:^|[\\n\\s,;，；])(?:名称|备注|name)' + SEP + '([^\\n,;，；]+)', 'im'));
    if (out.host) {
      // 地址里可能自带 scheme / 端口 / 子路径，拆开后分别写回表单
      var sm = out.host.match(/^([a-z][a-z0-9+.-]*):\/\//i);
      if (sm) {
        if (!out.protocol) out.protocol = sm[1].toLowerCase();
        out.host = out.host.slice(sm[0].length);
      }
      var hp = out.host.match(/^(\[[^\]]+\]|[^:\/]+)(?::(\d{2,5}))?(\/.*)?$/);
      if (hp) {
        out.host = hp[1];
        if (!out.port && hp[2]) out.port = hp[2];
        if (hp[3] && hp[3] !== '/') out.basePath = hp[3].replace(/\/+$/, '');
      }
    } else if ((m = v.match(/(https?):\/\/([^\s\/:]+)(?::(\d+))?([^\s]*)?/i))) {
      out.protocol = m[1].toLowerCase(); out.host = m[2]; out.port = out.port || m[3] || '';
      if (m[4] && m[4] !== '/') out.basePath = m[4].replace(/\/+$/, '');
    } else if ((m = v.match(/\b((?:\d{1,3}\.){3}\d{1,3}|(?:[a-z0-9-]+\.)+[a-z]{2,})(?::(\d{2,5}))?/i))) {
      out.host = m[1]; out.port = out.port || m[2] || '';
    }
    // 服务器一栏也可能跟着「:端口」，host 里只剩主机名
    if (out.host) out.host = out.host.replace(/^\/+|\/+$/g, '');
    return out;
  }
  function applyPaste(silent) {
    var raw = val('popFPaste');
    if (!raw) { if (!silent) alertModal('请先把配置文本粘贴到上面的输入框。'); return false; }
    var p = parsePasteText(raw);
    if (!p.host) { if (!silent) alertModal('没有识别出地址，请检查粘贴内容（需要包含「服务器 / 地址」）。'); return false; }
    if (p.protocol) setVal('popFProtocol', p.protocol);
    setVal('popFHost', p.host + (p.basePath || ''));
    if (p.port) setVal('popFPort', p.port);
    if (p.user) setVal('popFUser', p.user);
    if (p.pass) setVal('popFPass', p.pass);
    if (p.name) setVal('popFName', p.name);
    syncSaveState();
    return true;
  }

  // 必填项未填时「添加」按钮保持禁用，与网易爆米花一致。
  function syncSaveState() {
    var btn = $('[data-act="pop-save-source"]');
    if (!btn) return;
    btn.disabled = isNetworkType(pendingType) && (!val('popFHost') || !val('popFUser'));
  }
  function bindForm() {
    var inner = $('#modalInner');
    if (!inner) return;
    Array.prototype.forEach.call(inner.querySelectorAll('input, textarea, select'), function (e) {
      e.addEventListener('input', syncSaveState);
      e.addEventListener('change', syncSaveState);
    });
    // v1.74.0：粘贴 / 输入即自动识别回填，不用再点一次「粘贴并识别」；识别不到时保持安静
    var ta = $('#popFPaste');
    if (ta && !ta.dataset.autoParse) {
      ta.dataset.autoParse = '1';
      var auto = function () { setTimeout(function () { if ($('#popFPaste') && $('#popFHost')) applyPaste(true); }, 0); };
      ta.addEventListener('input', auto);
      ta.addEventListener('paste', auto);
    }
    syncSaveState();
  }

  function saveSource() {
    var name = val('popFName');
    var editId = val('popEditId');
    // v1.92.0：编辑态不带 enabled，避免把已停用片源重新启用；密码留空时也不提交 basic，
    // 由服务端沿用原密码（前端拿不到脱敏后的密码）。
    var s = editId ? { type: pendingType, name: name, id: editId } : { type: pendingType, name: name, enabled: true };
    if (isNetworkType(pendingType)) {
      var host = val('popFHost'), user = val('popFUser');
      if (!host) return alertModal('请填写地址');
      if (!user) return alertModal('请填写用户名');
      s.url = composeURL(val('popFProtocol') || 'http', host, val('popFPort'));
      var pass = val('popFPass');
      if (!editId || pass) s.basic = { user: user, pass: pass };
      s.user = user;
    } else if (pendingType === 'oauth') {
      s.provider = val('popFProvider') || 'generic';
      s.clientId = val('popFClientId');
      s.clientSecret = val('popFClientSecret');
    }
    postJSON('/sources', s).then(function (r) {
      closeModal();
      if (!r || !r.ok) return alertModal('保存失败：' + ((r && r.error) || '未知错误'));
      return loadConfig().then(function () { render(); refreshLibrary(); });
    }).catch(function (e) { alertModal('保存失败：' + e.message); });
  }
  function authorizeSource(id) {
    postJSON('/oauth/start', { id: id }).then(function (r) {
      if (!r || !r.ok) return alertModal('授权失败：' + ((r && r.error) || ''));
      showModal('<div class="modal-top"><h3 id="modalTitle">网盘授权</h3><button class="modal-close" data-act="close">×</button></div>' +
        '<div class="modal-body pc-form">' +
        '<p class="pc-note">① 点下面按钮在新窗口登录并授权；② 复制浏览器地址栏里 <code>?code=…</code> 的值；③ 粘贴到下面输入框，点「完成授权」。</p>' +
        '<button class="btn btn-primary pop-act" data-act="pop-open-auth" data-url="' + esc(r.authUrl) + '">🔗 打开授权页面</button>' +
        '<label class="pc-field"><span>授权码 code</span><input id="popAuthCode" placeholder="粘贴 code" /></label>' +
        '<input type="hidden" id="popAuthId" value="' + esc(id) + '" />' +
        '</div><div class="modal-foot"><button class="btn btn-ghost" data-act="close">取消</button>' +
        '<button class="btn btn-primary" data-act="pop-oauth-token">完成授权</button></div>');
    }).catch(function (e) { alertModal(e.message); });
  }
  function exchangeToken() {
    var id = val('popAuthId'), code = val('popAuthCode');
    if (!code) return alertModal('请先粘贴授权码');
    postJSON('/oauth/token', { id: id, code: code }).then(function (r) {
      closeModal();
      if (!r || !r.ok) return alertModal('授权失败：' + ((r && r.error) || ''));
      alertModal('已授权成功，正在刷新影片…');
      loadConfig().then(function () { render(); refreshLibrary(); });
    }).catch(function (e) { alertModal(e.message); });
  }

  /* ---------------- 剧集（Emby / Jellyfin Series）：点开选分集再播放 ---------------- */
  var epIndex = {};   // episode key -> 分集对象（弹窗点哪一集就播哪一集）
  function epLabel(ep, idx) {
    var raw = String(ep.title || '').trim();
    var onlyCode = !raw || /^(?:S\d{1,2})?[\s._-]*E\d{1,3}$/i.test(raw) || /^第\s*\d{1,3}\s*集$/.test(raw);
    return onlyCode ? ('第 ' + (idx + 1) + ' 集') : raw;
  }
  function epRowHTML(ep, idx) {
    return '<button type="button" class="pc-ep" data-act="pop-play-ep" data-key="' + esc(ep.key) + '">' +
      '<span class="pc-ep-idx">▶</span>' +
      '<span class="pc-ep-name">' + esc(ep.epLabel || epLabel(ep, idx)) + '</span>' +
      '<span class="pc-ep-go">播放</span></button>';
  }
  function openSeries(m) {
    showModal('<div class="modal-top"><h3 id="modalTitle">' + esc(m.title) + '</h3><button class="modal-close" data-act="close">×</button></div>' +
      '<div class="modal-body"><div class="pc-ep-list" id="popEpList"><div class="pc-ep-tip">正在加载剧集…</div></div></div>' +
      '<div class="modal-foot"><button class="btn btn-ghost" data-act="close">关闭</button></div>', true);
    fetchEpisodes(m).then(function (eps) {
      var box = $('#popEpList');
      if (!box) return;
      box.innerHTML = eps.length
        ? eps.map(epRowHTML).join('')
        : '<div class="pc-ep-tip">这部剧集里暂时没有找到可播放的视频。</div>';
    }).catch(function (e) {
      var box = $('#popEpList');
      if (box) box.innerHTML = '<div class="pc-ep-tip">加载剧集失败：' + esc((e && e.message) || '请稍后再试') + '</div>';
    });
  }
  /* v1.80.0：把剧集分集解析抽出来，弹窗选分集与播放器内的「视频列表」共用同一份数据 */
  function buildEpisodes(m, rawItems) {
    var srcObj = { id: m.source, name: m.sourceName, type: m.sourceType || '' };
    var eps = (rawItems || []).filter(function (it) { return !it.dir; }).map(function (it, idx) {
      var ep = normalizeMovie(it, srcObj);
      ep.title = stripSeriesPrefix(ep.rawTitle || ep.title, m.rawTitle);
      ep.parentTitle = m.title;
      // v1.78.0：分集没有自带封面时沿用剧集封面；记下分集友好名（第 N 集 / 原名）给最近播放用
      ep.epLabel = epLabel({ title: ep.title }, idx);
      if (/^第\s*\d+\s*集$/.test(ep.epLabel)) { ep.title = m.title; ep.episode = ep.epLabel; }
      if (!ep.poster) ep.poster = m.poster || '';
      // v1.80.0：标记所属剧集，播放时可据此展开同一部剧的全部分集
      ep.seriesKey = m.key; ep.seriesTitle = m.title;
      epIndex[ep.key] = ep;
      return ep;
    });
    seriesEps[m.key] = eps;
    return eps;
  }
  function fetchEpisodes(m) {
    return api('/browse?source=' + encodeURIComponent(m.source) + '&path=' + encodeURIComponent(m.id) + '&deep=1')
      .then(function (r) {
        if (!r || !r.ok) throw new Error((r && r.error) || '加载剧集失败');
        return buildEpisodes(m, r.items || []);
      });
  }
  function seriesMovieOf(item) {
    if (!item || !item.seriesKey) return null;
    var sk = String(item.seriesKey), p = sk.indexOf('|');
    if (p < 0) return null;
    // v1.82.0：反查片库里那张真正的剧集卡，把封面一起带回来；
    // buildEpisodes() 会把这张封面继承给每个分集，最近播放续播/切选集不再退化成渐变占位卡。
    var real = library.filter(function (x) { return x.key === sk; })[0] || null;
    return {
      key: sk, source: sk.slice(0, p), id: sk.slice(p + 1),
      sourceName: item.sourceName || (real && real.sourceName) || '',
      sourceType: item.sourceType || (real && real.sourceType) || '',
      rawTitle: item.seriesTitle || (real && real.rawTitle) || '',
      title: item.seriesTitle || (real && real.title) || '',
      poster: (real && real.poster) || ''
    };
  }
  /* v1.81.0：升级前的「最近播放」记录没有 seriesKey（v1.80 才引入），点进去
     播放器视频列表会是空的。这里用剧名 parentTitle 在已加载片库里反查剧集，
     补回 seriesKey / seriesTitle，让老记录也能拉出整部剧的分集。 */
  function resolveSeries(item) {
    if (!item || item.seriesKey || !item.parentTitle) return item;
    var m = library.filter(function (x) {
      return x.isSeries && x.source === item.source &&
        (x.title === item.parentTitle || x.rawTitle === item.parentTitle);
    })[0];
    if (m) { item.seriesKey = m.key; item.seriesTitle = m.title; }
    return item;
  }

  /* ---------------- 播放器：硬解优先，软解兜底 ---------------- */
  var HLS_LOADED = false;
  function ensureHLS(cb) {
    if (window.Hls) return cb(window.Hls);
    if (HLS_LOADED) return cb(null);
    HLS_LOADED = true;
    var s = document.createElement('script');
    s.src = 'vendor/hls.min.js?v=1.74.0';
    s.onload = function () { cb(window.Hls || null); };
    s.onerror = function () { cb(null); };
    document.head.appendChild(s);
  }
  function streamURL(item) {
    if (useLocalPopcorn() && window.LocalPopcorn.streamURL) {
      var localURL = window.LocalPopcorn.streamURL(item);
      if (localURL) return localURL;
    }
    return API + '/stream?source=' + encodeURIComponent(item.source) +
      '&id=' + encodeURIComponent(item.id) + '&path=' + encodeURIComponent(item.path);
  }
  function playerTitleText(item) {
    return (item.title || '') + (item.episode && item.episode !== item.title ? ' · ' + item.episode : '');
  }
  function play(item, opts) {
    var src = (cfg && cfg.sources || []).filter(function (s) { return s.id === item.source; })[0];
    // OAuth 网盘未授权时先引导授权
    if (src && src.type === 'oauth' && src.authorized === false) {
      return alertModal('这个网盘还没授权，请先回到片源列表点「授权」。');
    }
    resolveSeries(item);   // v1.81.0：老的最近播放记录补回所属剧集
    rememberPlay(item);
    openPlayer(item, streamURL(item), opts);
  }

  /* ---------------- v1.80.0：播放器内「视频列表」 ----------------
     用户点进一个片源（某部剧 / 某个片源）后，只能看到正在播的这一条，没法切别的；
     现在按当前播放条目找出「同剧集的全部分集」或「同片源的其他视频」，
     播放界面右上角加「☰ 选集」按钮，滑出列表点一下即可切换，不用退出再去找。 */
  function setPlaylistFor(item, opts) {
    var list = [], title = '';
    if (opts && opts.list && opts.list.length) {
      list = opts.list.slice(); title = opts.title || '';
    } else if (item.seriesKey && seriesEps[item.seriesKey] && seriesEps[item.seriesKey].length) {
      list = seriesEps[item.seriesKey].slice();
      title = item.seriesTitle || item.parentTitle || '选集';
    } else {
      list = library.filter(function (m) {
        return m.source === item.source && !m.isSeries && !m.isEpisode && m.key !== item.key && kidSafe(m);
      });
      list.unshift(item);
      title = item.sourceName || '片源列表';
    }
    var idx = -1;
    for (var i = 0; i < list.length; i++) { if (list[i] && list[i].key === item.key) { idx = i; break; } }
    if (idx < 0) { list.unshift(item); idx = 0; }
    playlist = { title: title, items: list, index: idx };
  }
  function fillPlaylistUI() {
    var box = $('#popPlaylist');
    if (!box) return;
    var n = playlist.items.length;
    var btn = $('.pc-player-listbtn', player && player.el);
    if (btn) { btn.style.display = n > 1 ? '' : 'none'; }
    var ti = $('#popPlaylistTitle');
    if (ti) ti.textContent = (playlist.title || '选集') + ' · 共 ' + n + ' 个';
    var listEl = $('#popPlaylistItems');
    if (!listEl) return;
    if (n <= 1) {
      box.classList.remove('open');
      listEl.innerHTML = '<div class="pc-pl-empty">这个片源下暂时没有别的视频。</div>';
      return;
    }
    listEl.innerHTML = playlist.items.map(function (it, i) {
      var isEp = !!it.seriesKey;
      var label = isEp ? (it.epLabel || it.episode || it.title || '第 ' + (i + 1) + ' 集') : (it.title || '影片');
      var sub = isEp ? '' : (it.year || '');
      return '<button type="button" class="pc-pl-item' + (i === playlist.index ? ' active' : '') +
        '" data-act="pop-play-item" data-idx="' + i + '">' +
        '<span class="pc-pl-idx">' + (i === playlist.index ? '▶' : (i + 1)) + '</span>' +
        '<span class="pc-pl-name">' + esc(label) + '</span>' +
        (sub ? '<span class="pc-pl-sub">' + esc(sub) + '</span>' : '') +
        '</button>';
    }).join('');
    if (box.classList.contains('open')) {
      var act = listEl.querySelector('.pc-pl-item.active');
      if (act && act.scrollIntoView) { try { act.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
    }
  }
  function hydratePlaylist(item) {
    // v1.81.0：缓存里是空数组（上次没拉到分集）时也要重试，避免老记录选集一直为空
    if (!item || !item.seriesKey || (seriesEps[item.seriesKey] && seriesEps[item.seriesKey].length)) return;
    var m = seriesMovieOf(item);
    if (!m) return;
    fetchEpisodes(m).then(function () {
      // 用户可能已经切走 / 关掉播放器：只在还停在同一条时才刷新列表
      if (player && player.item && player.item.key === item.key) {
        setPlaylistFor(item);
        fillPlaylistUI();
      }
    }).catch(function () {});
  }
  function saveCurrentPos() {
    try {
      var it = player && player.item, v = player && player.video;
      if (it && it.key && it.source !== '__test__' && v && isFinite(v.currentTime) && v.currentTime > 3) {
        var nearEnd = (isFinite(v.duration) && v.duration > 0 && v.currentTime >= v.duration - 8);
        updateRecentPos(it.key, (v.ended || nearEnd) ? 0 : v.currentTime);
      }
    } catch (e) {}
  }
  function playFromPlaylist(idx) {
    if (!player || !playlist.items.length) return;
    idx = parseInt(idx, 10);
    if (!(idx >= 0 && idx < playlist.items.length)) return;
    if (idx === playlist.index) {
      var opened = $('#popPlaylist');
      if (opened) opened.classList.remove('open');
      return;
    }
    saveCurrentPos();
    var it = playlist.items[idx];
    playlist.index = idx;
    rememberPlay(it);
    var rec = recentList.filter(function (x) { return x.key === it.key; })[0];
    startMedia(it, streamURL(it), { startAt: rec && rec.pos > 3 ? rec.pos : 0 });
  }

  /* ---------------- v1.80.0：画质 ----------------
     排查结论：mp4 直链走的是服务端 Static=true 原始文件透传，不存在转码降级；
     只有 HLS（m3u8）会被 hls.js 的 ABR 初始策略先拉最低码率档再慢慢升。
     这里改为：默认直接从最高清晰度档起步（capLevelToPlayerSize=false、不靠测速起步、
     起始带宽估计给足），网络真跟不上时 ABR 再自动往下降；并在播放器标题栏显示
     当前实际画面分辨率，方便确认播的是原画还是被降了。 */
  function calcQualityTag(w, h) {
    if (!w || !h) return '';
    if (h >= 2160) return '4K';
    if (h >= 1080) return '1080P';
    if (h >= 720) return '720P';
    if (h >= 480) return '480P';
    return h + 'P';
  }
  function setQuality(w, h) {
    var el = $('#popQuality');
    if (!el) return;
    var tag = calcQualityTag(w, h);
    if (!tag) { el.textContent = ''; el.style.display = 'none'; return; }
    el.textContent = tag;
    el.title = '当前画面 ' + w + '×' + h;
    el.style.display = '';
  }
  function updateQuality() {
    if (!player) return;
    var v = player.video;
    if (v && v.videoWidth && v.videoHeight) setQuality(v.videoWidth, v.videoHeight);
  }
  function updateQualityFromHls(hls) {
    try {
      var lv = hls && hls.levels && hls.levels[hls.currentLevel];
      if (lv && lv.width && lv.height) setQuality(lv.width, lv.height);
      else updateQuality();
    } catch (e) { updateQuality(); }
  }

  function openPlayer(item, url, opts) {
    closePlayer();
    // v1.88.0：视频一打开就让背景音乐停下（放在 closePlayer 之后，
    // 避免切分集时 closePlayer 的恢复逻辑把 hold 清掉）
    try { if (window.__bgmDuckForVideo) window.__bgmDuckForVideo(); } catch (e) {}
    setPlaylistFor(item, opts);
    var ov = document.createElement('div');
    ov.className = 'pc-player';
    // v1.76.0：点「观看」即铺满整屏（fixed overlay 已占满屏幕，这里把顶栏/底栏改成
    // 悬浮层，video 直接撑满容器）。
    ov.innerHTML =
      '<div class="pc-player-top"><span class="pc-player-title">' + esc(playerTitleText(item)) + '</span>' +
      '<span class="pc-player-q" id="popQuality" style="display:none"></span>' +
      '<button type="button" class="pc-player-listbtn" data-act="pop-toggle-list" aria-label="视频列表">☰ 选集</button>' +
      '<button class="pc-player-close" data-act="pop-close-player" aria-label="关闭">×</button></div>' +
      '<video id="popVideo" class="pc-video" controls playsinline webkit-playsinline preload="metadata"></video>' +
      '<aside class="pc-player-list" id="popPlaylist" aria-label="视频列表">' +
        '<div class="pc-pl-head"><b id="popPlaylistTitle">选集</b>' +
        '<button type="button" class="pc-pl-close" data-act="pop-toggle-list" aria-label="收起列表">×</button></div>' +
        '<div class="pc-pl-items" id="popPlaylistItems"></div>' +
      '</aside>';
    document.body.appendChild(ov);
    // 支持 Fullscreen API 的浏览器/内核再进一次系统级全屏；老 WebView 静默忽略，
    // 上面 fixed 全屏 overlay 已经保证视频铺满，不依赖这一步。
    try {
      var fs = ov.requestFullscreen || ov.webkitRequestFullscreen || ov.webkitEnterFullscreen;
      if (fs) { var fp = fs.call(ov); if (fp && fp.catch) fp.catch(function () {}); }
    } catch (e) {}
    var video = $('#popVideo', ov);
    player = { el: ov, video: video, hls: null, item: item, url: url, hlsOpts: null };
    // 播完一遍：最近播放里的进度归零，下次从头开始
    video.addEventListener('ended', function () {
      if (player && player.item) updateRecentPos(player.item.key, 0);
    });
    ['loadedmetadata', 'resize', 'playing'].forEach(function (ev) {
      video.addEventListener(ev, updateQuality);
    });
    // overlay 挂在 document.body 上，不在 #app 的点击委托范围里，所以这里自己派发 data-act；
    // 点 ×（以及点视频四周的黑边）都能立即关闭并退出系统全屏。
    ov.addEventListener('click', function (e) {
      var actEl = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
      if (actEl) {
        var act = actEl.getAttribute('data-act') || '';
        if (act === 'pop-close-player') { e.preventDefault(); closePlayer(); return; }
        if (act === 'pop-external') { e.preventDefault(); openExternal(actEl.dataset.url || ''); return; }
        if (act.indexOf('pop-') === 0) { e.preventDefault(); handle(act, actEl); return; }
      }
      // v1.80.0：点列表以外的视频区域时不关闭播放器，只有点最外层黑底才关闭
      if (e.target === ov) closePlayer();
    });
    fillPlaylistUI();
    hydratePlaylist(item);
    startMedia(item, url, opts);
  }
  // 加载 / 切换当前播放的视频（复用同一个播放器 overlay 与 <video>，不重建全屏）
  function startMedia(item, url, opts) {
    if (!player) return;
    var video = player.video;
    if (player.hls) { try { player.hls.destroy(); } catch (e) {} player.hls = null; }
    if (player.seekOnce) { try { video.removeEventListener('loadedmetadata', player.seekOnce); } catch (e) {} player.seekOnce = null; }
    player.item = item; player.url = url; player.hlsOpts = null;
    var titleEl = $('.pc-player-title', player.el);
    if (titleEl) titleEl.textContent = playerTitleText(item);
    setQuality(0, 0);
    try { video.pause(); video.removeAttribute('src'); video.load(); } catch (e) {}
    fillPlaylistUI();
    // v1.78.0：从「最近播放」/ 视频列表续播——拿到元数据后跳到上次看到的位置（快结束的从头播）
    var startAt = Number(opts && opts.startAt) || 0;
    if (startAt > 3) {
      player.seekOnce = function () {
        try {
          var d = video.duration;
          if (!isFinite(d) || startAt < d - 5) video.currentTime = startAt;
        } catch (e) {}
        video.removeEventListener('loadedmetadata', player.seekOnce);
        player.seekOnce = null;
      };
      video.addEventListener('loadedmetadata', player.seekOnce);
    }
    var ext = /\.(m3u8)(\?|$)/i.test(url) || /m3u8/.test(item.path || '');
    var canPlay = video.canPlayType('video/mp4') || video.canPlayType('video/webm');
    if (ext) {
      // HLS：交给 hls.js（MSE 软解）；老 WebView 无 MSE 时回退系统播放器
      ensureHLS(function (Hls) {
        if (!player || player.video !== video) return;
        if (Hls && Hls.isSupported()) {
          // v1.80.0：直接从最高清晰度档起步，避免首屏先播低码率档被误以为「自动降级」
          var hlsOpts = {
            enableWorker: true, lowLatencyMode: false,
            testBandwidth: false, capLevelToPlayerSize: false,
            abrEwmaDefaultEstimate: 20000000, startLevel: -1
          };
          player.hlsOpts = hlsOpts;
          var hls = new Hls(hlsOpts);
          player.hls = hls;
          hls.loadSource(url); hls.attachMedia(video);
          setDecode('硬解优先 · HLS 软解兜底（hls.js）');
          hls.on(Hls.Events.MANIFEST_PARSED, function (_e, data) {
            try {
              var lv = (data && data.levels) || [], best = -1, bh = -1;
              for (var i = 0; i < lv.length; i++) {
                var hh = Number(lv[i] && lv[i].height) || 0;
                if (hh > bh) { bh = hh; best = i; }
              }
              if (best >= 0) hls.startLevel = best;   // 最高档起步；后续 ABR 只在卡顿时再降
              if (lv.length > 1) setDecode('硬解优先 · HLS 软解兜底（hls.js）· ' + lv.length + ' 档清晰度，默认最高档');
            } catch (e) {}
          });
          hls.on(Hls.Events.LEVEL_SWITCHED, function () { updateQualityFromHls(hls); });
          hls.on(Hls.Events.ERROR, function (_e, data) {
            if (data && data.fatal) setDecode('软解失败，请点「用系统播放器打开」');
          });
          video.play().catch(function () {});
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = url; setDecode('系统原生 HLS（硬解）'); video.play().catch(function () {});
        } else {
          setDecode('本设备不支持网页软解，请用系统播放器打开');
        }
      });
    } else if (canPlay) {
      video.src = url;
      setDecode('原生硬解优先（MediaCodec / 浏览器）· 原始文件直通，无转码');
      video.play().catch(function () {
        setDecode('自动播放受限，点播放键即可；格式不支持请用系统播放器');
      });
    } else {
      setDecode('该格式网页无法解码，请用系统播放器打开');
    }
  }
  function setDecode(t) { var e = $('#popDecode'); if (e) e.textContent = '解码：' + t; }
  function closePlayer() {
    if (!player) return;
    // v1.78.0：关闭前记下播放进度，下次从「最近播放」点进来接着播
    saveCurrentPos();
    try { if (player.hls) player.hls.destroy(); player.video.pause(); player.video.removeAttribute('src'); player.video.load(); } catch (e) {}
    // v1.76.0：若进过系统级全屏，退出时一并退出来，避免只关掉 overlay 还留全屏壳
    try {
      if (document.fullscreenElement || document.webkitFullscreenElement) {
        var ex = document.exitFullscreen || document.webkitExitFullscreen;
        if (ex) { var p = ex.call(document); if (p && p.catch) p.catch(function () {}); }
      }
    } catch (e) {}
    if (player.el && player.el.parentNode) player.el.parentNode.removeChild(player.el);
    player = null;
    syncRecentSection();
    // v1.88.0：关闭视频后按用户原来的开关把背景音乐接回来
    try { if (window.__bgmUnduckFromVideo) window.__bgmUnduckFromVideo(); } catch (e) {}
  }
  function openExternal(url) {
    if (window.apkBridge && typeof window.apkBridge.playUri === 'function') {
      try { window.apkBridge.playUri(url); return; } catch (e) {}
    }
    if (window.apkBridge && typeof window.apkBridge.playVideo === 'function') {
      try { window.apkBridge.playVideo(url); return; } catch (e) {}
    }
    // 网页端：新标签直接打开同源流（浏览器自行硬解）
    window.open(url, '_blank');
  }
  function pickLocalVideo() {
    if (window.apkBridge && typeof window.apkBridge.pickLocalVideo === 'function') {
      try { window.apkBridge.pickLocalVideo(); return; } catch (e) {}
    }
    alertModal('本地视频选择需在平板 / 手机 App 中使用；网页端请添加本机视频目录或 WebDAV 片源。');
  }

  /* ---------------- 通用弹窗（复用 app.js 的 modal DOM） ---------------- */
  function showModal(html, big) {
    var inner = $('#modalInner');
    var back = $('#modalBackdrop');
    if (!inner || !back) return alertModal(html);
    var card = back.querySelector('.modal-card');
    if (card) {
      card.classList.remove('form-modal');
      card.classList.toggle('pc-big-modal', !!big);
    }
    inner.classList.remove('form-modal');
    // v1.72.0：清掉 app.js / 旧版写过的内联尺寸与定位，统一交给 popcorn.css 的
    // 白色圆角卡片布局；也不再写内联 display，关闭时去掉 .show 就能真正隐藏。
    ['top', 'right', 'bottom', 'left', 'width', 'height', 'max-height', 'min-height'].forEach(function (p) {
      inner.style.removeProperty(p);
      if (card) card.style.removeProperty(p);
    });
    inner.style.removeProperty('--modal-scale');
    back.style.removeProperty('display');
    inner.innerHTML = html;
    back.classList.add('show');
    // 强制移除 modal-close 由 app.js decorateModalTitle 处理；这里保证自带关闭键可见
    $$('.modal-close', inner).forEach(function (b) {
      b.style.display = ''; b.style.visibility = 'visible'; b.style.opacity = '1';
    });
  }
  function closeModal() {
    var back = $('#modalBackdrop');
    if (!back) return;
    back.classList.remove('show');
    back.style.removeProperty('display');
    var card = back.querySelector('.modal-card');
    if (card && card.classList.contains('pc-big-modal')) {
      card.classList.remove('pc-big-modal');
      ['top', 'right', 'bottom', 'left', 'width', 'height', 'max-height', 'min-height'].forEach(function (p) {
        card.style.removeProperty(p);
        var inner = $('#modalInner');
        if (inner) inner.style.removeProperty(p);
      });
    }
  }
  function alertModal(text) {
    // v1.90.0：短提示也走独立白卡。绿板相框弹窗在平板老 WebView 上会把
    // .modal-inner 的 inset 压成极窄一列，文字逐字竖排、× 孤悬在半空。
    showModal('<div class="modal-top"><h3 id="modalTitle">提示</h3><button class="modal-close" data-act="close">×</button></div>' +
      '<div class="modal-body"><p class="result-text">' + esc(text) + '</p></div>' +
      '<div class="modal-foot"><button class="btn btn-primary" data-act="close">好的</button></div>', true);
  }

  /* ---------------- 事件入口 ---------------- */
  function handle(act, el) {
    // v1.71.0：孩子端只读，任何写操作直接忽略（即使有人伪造了 data-act）
    if (readOnly && /^pop-(add|save|type|change-type|paste|toggle-pass|toggle-smart|remove|toggle-source|oauth|open-auth)/.test(act)) return;
    if (act === 'pop-switch-source') {
      // v1.81.0：点片源名称切换浏览范围（孩子端只读也允许）
      switchSource(el && el.dataset.id || '');
    } else if (act === 'pop-refresh') {
      loadConfig().then(function () { render(); return refreshLibrary(); });
    } else if (act === 'pop-pick-local') {
      pickLocalVideo();
    } else if (act === 'pop-add-source') {
      openAddSource();
    } else if (act === 'pop-type') {
      pendingType = el && el.dataset.type || 'local';
      var body = $('.pc-form', $('#modalInner'));
      if (body) {
        body.innerHTML = '<div class="pc-types">' + TYPES.map(function (t) {
          return '<button class="pc-type' + (pendingType === t.k ? ' active' : '') + '" data-act="pop-type" data-type="' + t.k + '">' +
            '<span class="pc-type-label">' + t.label + '</span><small>' + t.hint + '</small></button>';
        }).join('') + '</div>' + formForType(pendingType);
        // 选中后把六类按钮收成一个，填写区立刻露出来
        body.classList.add('pc-chosen');
        bindForm();
      }
    } else if (act === 'pop-change-type') {
      var formBody = $('.pc-form', $('#modalInner'));
      if (formBody) formBody.classList.remove('pc-chosen');
    } else if (act === 'pop-paste-parse') {
      applyPaste();
    } else if (act === 'pop-toggle-pass') {
      var pw = $('#popFPass');
      if (pw) { pw.type = pw.type === 'password' ? 'text' : 'password'; pw.focus(); }
    } else if (act === 'pop-toggle-smart') {
      var box = $('#popSmartBox');
      if (box) box.classList.toggle('folded');
    } else if (act === 'pop-toggle-source') {
      var src = ((cfg && cfg.sources) || []).filter(function (x) { return x.id === (el && el.dataset.id); })[0];
      if (!src) return;
      closeModal(); // v1.92.0：停用 / 启用按钮移进编辑弹窗，点完直接关掉弹窗
      postJSON('/sources', { id: src.id, enabled: src.enabled === false }).then(function () {
        loadConfig().then(function () { render(); refreshLibrary(); });
      });
    } else if (act === 'pop-remove-source') {
      var rid = el && el.dataset.id;
      if (!rid) return;
      // v1.90.0：改用 .pc-big-modal 独立白卡（头/正文/按钮三段、宽度自适应、文字横排），
      // 避开绿板相框弹窗在平板档 inset 被压窄导致的竖排文字与孤悬 ×。
      showModal('<div class="modal-top"><h3 id="modalTitle">删除片源</h3><button class="modal-close" data-act="close">×</button></div>' +
        '<div class="modal-body"><p class="result-text">确定删除这个片源吗？孩子端将不再显示它的影片。</p></div>' +
        '<div class="modal-foot"><button class="btn btn-ghost" data-act="close">取消</button>' +
        '<button class="btn btn-primary" data-act="pop-remove-yes" data-id="' + esc(rid) + '">删除</button></div>', true);
    } else if (act === 'pop-remove-yes') {
      var delId = el && el.dataset.id || '';
      api('/sources?id=' + encodeURIComponent(delId), { method: 'DELETE' }).then(function () {
        dropSrcCache(delId);
        closeModal(); loadConfig().then(function () { render(); refreshLibrary(); });
      });
    } else if (act === 'pop-save-source') {
      saveSource();
    } else if (act === 'pop-open-auth') {
      var u = el && el.dataset.url;
      if (u) window.open(u, '_blank');
    } else if (act === 'pop-oauth-token') {
      exchangeToken();
    } else if (act === 'pop-play') {
      var key = el && el.dataset.id;
      var m = library.filter(function (x) { return x.key === key; })[0];
      if (!m) return;
      // v1.74.0：剧集卡片先弹分集列表，选好再播；电影 / 单集直接播
      if (m.isSeries) openSeries(m); else play(m);
    } else if (act === 'pop-play-recent') {
      // v1.78.0：点最近播放卡片 → 直接跳进该片源继续播放（剧集记到具体一集，带上上次进度）
      var rk = el && el.dataset.id;
      var re = recentList.filter(function (x) { return x.key === rk; })[0];
      if (!re) return;
      var srcOk = ((cfg && cfg.sources) || []).some(function (s) { return s.id === re.source && s.enabled !== false; });
      if (!srcOk) { alertModal('这个片源已被停用或删除，暂时不能继续播放。'); return; }
      var rItem = {
        key: re.key, source: re.source, sourceName: re.sourceName, sourceType: re.sourceType || '',
        id: re.id, path: re.path || '', fileId: re.fileId || '', rawTitle: re.rawTitle || re.title,
        title: re.title, episode: re.episode || '', poster: re.poster || '', year: re.year || '',
        overview: re.overview || '', parentTitle: re.parentTitle || '', epLabel: re.epLabel || '',
        seriesKey: re.seriesKey || '', seriesTitle: re.seriesTitle || '', isSeries: false
      };
      play(rItem, { startAt: Number(re.pos) || 0 });
    } else if (act === 'pop-play-ep') {
      var ep = epIndex[el && el.dataset.key];
      if (ep) { closeModal(); play(ep); }
    } else if (act === 'pop-toggle-list') {
      var plBox = $('#popPlaylist');
      if (plBox) {
        plBox.classList.toggle('open');
        if (plBox.classList.contains('open')) {
          var cur = plBox.querySelector('.pc-pl-item.active');
          if (cur && cur.scrollIntoView) { try { cur.scrollIntoView({ block: 'center' }); } catch (e) {} }
        }
      }
    } else if (act === 'pop-play-item') {
      playFromPlaylist(el && el.dataset.idx);
    } else if (act === 'pop-close-player') {
      closePlayer();
    } else if (act === 'pop-external') {
      openExternal(el && el.dataset.url || '');
    }
  }

  /* ---------------- 生命周期 ---------------- */
  /* v1.92.0：双击片源打开编辑，单击切换片源。
     用 click 计时而不是原生 dblclick —— 希沃平板老 WebView 在 user-scalable=no 时
     不一定派发 dblclick；捕获阶段拦住自己处理，避免 app.js 的全局委托重复响应。 */
  function bindChipDbl() {
    if (!root || root.dataset.chipDbl === '1') return;
    root.dataset.chipDbl = '1';
    var timer = null, last = null, lastEdit = 0;
    function chipOf(e) {
      var t = e.target;
      return t && t.closest ? t.closest('.pc-src-chip[data-act="pop-switch-source"]') : null;
    }
    function open(id) {
      if (Date.now() - lastEdit < 400) return;
      lastEdit = Date.now();
      if (timer) { clearTimeout(timer); timer = null; }
      last = null;
      openEditSource(id);
    }
    root.addEventListener('click', function (e) {
      var c = chipOf(e);
      if (!c || readOnly) return;
      var id = c.dataset.id || '';
      if (!id) return; // 「全部」保持原来的即时切换
      e.stopPropagation(); e.preventDefault();
      var now = Date.now();
      if (last && last.id === id && now - last.t < 340) { open(id); return; }
      last = { id: id, t: now };
      if (timer) clearTimeout(timer);
      var el = c;
      timer = setTimeout(function () { timer = null; handle('pop-switch-source', el); }, 250);
    }, true);
    // 鼠标 / 支持原生双击的 WebView 兜底
    root.addEventListener('dblclick', function (e) {
      var c = chipOf(e);
      if (!c || readOnly) return;
      var id = c.dataset.id || '';
      if (!id) return;
      e.stopPropagation(); e.preventDefault();
      open(id);
    }, true);
  }
  function mount(node) {
    if (!node) return;
    ensurePolling();
    var rebuilt = root !== node;
    root = node;
    bindChipDbl();
    if (!cfg) {
      loadConfig().then(function () { render(); refreshLibrary(); });
    } else if (rebuilt) {
      render();
    }
  }
  function onTab() {
    closePlayer();
    ensurePolling();
    if (!cfg) loadConfig().then(function () { render(); refreshLibrary(); });
    else pollConfig();
  }

  window.Popcorn = {
    mount: mount, onTab: onTab, handle: handle, closePlayer: closePlayer,
    // v1.71.0：由 app.js 按当前角色设定；孩子端只有海报墙，没有片源管理入口。
    setReadOnly: function (v) {
      var next = !!v;
      if (next !== readOnly) { readOnly = next; if (root) render(); }
    },
    // 供验收读取内部状态（只读）
    _debug: function () {
      return {
        cfg: cfg, libraryCount: library.length, visible: visibleMovies().length, player: !!player,
        seriesCount: library.filter(function (x) { return x.isSeries; }).length,
        episodesLoaded: Object.keys(epIndex).length,
        readOnly: readOnly, polling: !!pollTimer, lastPollAt: lastPollAt, sourceErrors: sourceErrors,
        activeSourceId: activeSourceId, sourceCount: (cfg && cfg.sources || []).length,
        restored: !!(cfg && cfg._restored),
        recent: recentList.length,
        recentKeys: recentList.map(function (x) { return x.key; }),
        playlistTitle: playlist.title, playlistCount: playlist.items.length, playlistIndex: playlist.index,
        playerTitle: player && player.item ? player.item.title : '',
        playerQuality: (function () { var q = $('#popQuality'); return q && q.style.display !== 'none' ? q.textContent : ''; })(),
        hlsOpts: player && player.hlsOpts ? player.hlsOpts : null
      };
    },
    // 仅供验收：用一条临时影片触发播放器，验证解码策略与兜底按钮（不写任何状态）
    // v1.80.0：传 {list:['第1集','第2集',...], index:0} 可验证播放器内视频列表；
    // 列表项也可写成 {title:'名称', path:'a.m3u8'} 以验证 HLS 分支。
    _testPlay: function (opts) {
      if (opts && opts.list && opts.list.length) {
        var list = opts.list.map(function (t, i) {
          var o = (t && typeof t === 'object') ? t : { title: String(t) };
          return { key: '__test__|t' + i, source: '__test__', sourceName: '验收片源', id: 't' + i, path: o.path || ('movie' + i + '.mp4'), title: o.title || ('第 ' + (i + 1) + ' 个'), episode: o.episode || '' };
        });
        var idx = Math.max(0, Math.min(list.length - 1, Number(opts.index) || 0));
        play(list[idx], { list: list, title: opts.title || '验收列表' });
        return;
      }
      play({ source: '__test__', id: 't1', path: 'movie.mp4', title: '验收样片', episode: '' });
    },
    // 仅供验收：读取 / 清空 / 写入本机最近播放记录并重绘海报墙
    _recent: function () { return recentList.slice(); },
    _clearRecent: function () { recentList = []; saveRecent(); if (root) render(); },
    _setRecent: function (arr) { recentList = (arr || []).slice(); saveRecent(); if (root) render(); },
    _qualityTag: function (w, h) { return calcQualityTag(w, h); },
    _hlsConfig: function () { return (player && player.hlsOpts) ? player.hlsOpts : null; }
  };
})();
