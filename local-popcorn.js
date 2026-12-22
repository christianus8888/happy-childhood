/* ============================================================
   快乐童年 · 本机片源引擎（v1.93.0）
   ------------------------------------------------------------
   用途：当页面不是由电脑 node 服务端提供（例如 GitHub Pages 上的
   主屏幕 Web App / 静态站点）时，/api/popcorn/* 没有后端可连，
   由本文件在浏览器内直接完成片源管理、Emby / Jellyfin 登录、
   目录浏览、海报地址与播放直链生成——不再依赖家长端电脑。

   工作方式：
   - 片源配置（含账号密码）只保存在本机 localStorage；
   - popcorn.js 的 api() 在 /api/popcorn 不可用时回退到 LocalPopcorn.api()；
   - 海报 / 视频地址由 LocalPopcorn.posterURL() / streamURL() 直接给出，
     带 api_key 查询参数直连媒体服务器（Emby / Jellyfin 允许跨域）；
   - 电脑 node 服务端、Android APK 本机服务仍走各自原有接口，本文件不介入。

   注意：浏览器 / WebView 需允许跨域读取媒体服务器；Emby / Jellyfin
   默认会在响应里回显请求的 Origin，可满足。HTTPS 页面直连 HTTP 片源
   会被浏览器混合内容策略拦截，所以本引擎用于 HTTP 页面（或原生 App）。
   ============================================================ */
(function () {
  'use strict';

  var CFG_KEY = 'xingya_popcorn_local_cfg_v1';
  var SESS_KEY = 'xingya_popcorn_local_sess_v1';
  var MEDIA_CLIENT = 'MediaBrowser Client="HappyChildhood", Device="HappyChildhood", DeviceId="happy-childhood-popcorn", Version="1.0"';
  var VIDEO_EXT = /\.(mp4|mkv|avi|mov|m4v|webm|ts|flv|wmv|3gp|m3u8)$/i;
  var sessMem = {};

  /* ---------------- 本机持久化 ---------------- */
  function readCfg() {
    try {
      var o = JSON.parse(localStorage.getItem(CFG_KEY) || 'null');
      if (o && Array.isArray(o.sources)) return o;
    } catch (e) { /* 忽略损坏数据 */ }
    return { sources: [], settings: {} };
  }
  function saveCfg(cfg) {
    try { localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); } catch (e) { /* 存储已满等 */ }
  }
  function readSess() {
    try {
      var o = JSON.parse(localStorage.getItem(SESS_KEY) || '{}');
      return (o && typeof o === 'object') ? o : {};
    } catch (e) { return {}; }
  }
  function saveSess(map) {
    // 只保留最近 12 条登录会话，避免 localStorage 无限增长
    var keys = Object.keys(map);
    if (keys.length > 12) {
      keys.sort(function (a, b) { return (map[a].at || 0) - (map[b].at || 0); });
      keys.slice(0, keys.length - 12).forEach(function (k) { delete map[k]; });
    }
    try { localStorage.setItem(SESS_KEY, JSON.stringify(map)); } catch (e) { /* 忽略 */ }
  }

  function sanitize(s) {
    var out = {
      id: s.id, type: s.type, name: s.name, url: s.url || '',
      enabled: s.enabled !== false, createdAt: s.createdAt || 0
    };
    if (s.type === 'oauth') {
      out.provider = s.provider || 'generic';
      out.authorized = !!(s.oauth && s.oauth.access_token);
      out.user = (s.oauth && s.oauth.user) || '';
    }
    if (s.type === 'jellyfin' || s.type === 'emby') {
      out.user = s.user || (s.basic && s.basic.user) || '';
      out.hasPass = !!(s.basic && s.basic.pass);
    }
    return out;
  }
  function sourceById(id) {
    return readCfg().sources.filter(function (s) { return s.id === id; })[0] || null;
  }
  function mediaBase(s) { return String(s.url || '').replace(/\/+$/, ''); }
  function mediaKey(s) {
    return s.id + '|' + (s.url || '') + '|' + ((s.basic && s.basic.user) || s.user || '') + '|' + (s.apiKey || '');
  }
  function authHeaders(s, tok) {
    var h = {};
    var token = tok || s.apiKey || '';
    if (s.type === 'jellyfin' || s.type === 'emby') {
      h['X-Emby-Authorization'] = MEDIA_CLIENT + (token ? ', Token="' + token + '"' : '');
      if (token) h['X-Emby-Token'] = token;
    }
    return h;
  }

  /* ---------------- 请求帮助 ---------------- */
  function fetchText(url, opts, timeoutMs) {
    opts = opts || {};
    var ctrl = null, timer = null;
    if (typeof AbortController !== 'undefined') {
      ctrl = new AbortController();
      opts.signal = ctrl.signal;
      timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, timeoutMs || 15000);
    }
    return fetch(url, opts).then(function (r) {
      return r.text().then(function (t) {
        if (timer) clearTimeout(timer);
        return { status: r.status, text: t };
      });
    }).catch(function (e) {
      if (timer) clearTimeout(timer);
      throw e;
    });
  }
  function fetchJSON(url, opts, timeoutMs) {
    return fetchText(url, opts, timeoutMs).then(function (r) {
      if (r.status >= 400) throw new Error('HTTP ' + r.status + ' ' + r.text.slice(0, 160));
      try { return JSON.parse(r.text); } catch (e) { throw new Error('bad json: ' + r.text.slice(0, 160)); }
    });
  }

  /* ---------------- Emby / Jellyfin ---------------- */
  function mediaSession(s, force) {
    var base = mediaBase(s);
    if (!base) return Promise.reject(new Error('未填写服务地址'));
    // iPhone / iPad 浏览器与主屏幕 Web App 会拦截 HTTPS 页面发起的 HTTP 请求（混合内容）；
    // 线上更新站是 HTTPS，而 Emby 多为 HTTP，给出明确指引而不是只报 Failed to fetch。
    if (typeof location !== 'undefined' && location.protocol === 'https:' && /^http:\/\//i.test(base)) {
      return Promise.reject(new Error('当前页面是 HTTPS，浏览器不允许直连 HTTP 片源；请改用 http:// 开头的地址打开（并添加到主屏幕）'));
    }
    if (s.apiKey) return Promise.resolve({ token: s.apiKey, userId: '', apiKey: true });
    var user = (s.basic && s.basic.user) || s.user || '';
    var pass = (s.basic && s.basic.pass) || '';
    if (!user) return Promise.reject(new Error('未填写用户名'));
    var key = mediaKey(s);
    var hit = sessMem[key] || readSess()[key];
    if (!force && hit && Date.now() - (hit.at || 0) < 20 * 3600 * 1000) {
      sessMem[key] = hit;
      return Promise.resolve(hit);
    }
    var headers = {
      'X-Emby-Authorization': MEDIA_CLIENT,
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    };
    var body = JSON.stringify({ Username: user, Pw: pass });
    return fetchText(base + '/Users/AuthenticateByName', {
      method: 'POST', headers: headers, body: body
    }, 15000).catch(function (e) {
      throw new Error('无法连接 ' + base + '（' + ((e && e.message) || '网络错误') + '）');
    }).then(function (r) {
      if (r.status === 401 || r.status === 403) throw new Error('用户名或密码不正确（HTTP ' + r.status + '）');
      if (r.status === 404) {
        var low = r.text.slice(0, 400).toLowerCase();
        var webish = low.indexOf('nginx') >= 0 || low.indexOf('<html') >= 0 || low.indexOf('站点创建成功') >= 0;
        throw new Error(webish
          ? '这个端口打开的是网站页面（nginx），不是 Emby / Jellyfin 服务；请向分享方确认 Emby 的实际端口（常见 8096 / 8090 / 8011 / 8920）'
          : '该地址不是 Emby / Jellyfin 服务（HTTP 404），请检查地址、端口与协议');
      }
      if (r.status >= 400) throw new Error('服务器返回 HTTP ' + r.status + '，请检查地址 / 端口 / 协议');
      var data;
      try { data = JSON.parse(r.text); } catch (e) {
        throw new Error('该地址返回的是网页而不是 Emby / Jellyfin 数据，请检查端口（常见 8096 / 8090 / 8011 / 8920）');
      }
      var token = data.AccessToken || data.accessToken || '';
      var userId = (data.User && data.User.Id) || data.UserId || '';
      if (!token) throw new Error('登录成功但未返回 AccessToken');
      var sess = { token: token, userId: userId, at: Date.now() };
      sessMem[key] = sess;
      var map = readSess();
      map[key] = sess;
      saveSess(map);
      return sess;
    });
  }
  function getSessSync(s) {
    var key = mediaKey(s);
    var hit = sessMem[key] || readSess()[key];
    if (!hit && s.apiKey) return { token: s.apiKey, userId: '', apiKey: true };
    return hit || null;
  }

  function embyQuery(sess, parentId, deep, includeTypes) {
    var q = [];
    if (sess.userId) q.push('UserId=' + encodeURIComponent(sess.userId));
    if (parentId) q.push('ParentId=' + encodeURIComponent(parentId));
    q.push('Recursive=' + (parentId && !deep ? 'false' : 'true'));
    q.push('IncludeItemTypes=' + encodeURIComponent(includeTypes));
    q.push('Fields=' + encodeURIComponent('Overview,ProductionYear,CommunityRating,ImageTags,Path'));
    q.push('SortBy=' + encodeURIComponent('SortName'));
    q.push('Limit=' + (parentId ? 500 : 1000));
    if (sess.token) q.push('api_key=' + encodeURIComponent(sess.token));
    return q.join('&');
  }
  function browseEmby(s, parentId, deep) {
    var base = mediaBase(s);
    var rootTypes = 'Movie,Series,Video';
    return mediaSession(s).then(function (sess) {
      function pull(types) {
        var url = base + '/Items?' + embyQuery(sess, parentId, deep, types);
        return fetchJSON(url, { headers: authHeaders(s, sess.token) }, 25000).catch(function () {
          // token 可能过期 / 被别处登录作废：强制重登一次再试
          return mediaSession(s, true).then(function (fresh) {
            sess = fresh;
            return fetchJSON(base + '/Items?' + embyQuery(fresh, parentId, deep, types), {
              headers: authHeaders(s, fresh.token)
            }, 25000);
          });
        });
      }
      var types = parentId ? (deep ? 'Episode,Movie,Video' : 'Movie,Episode,Video,Folder') : rootTypes;
      return pull(types).then(function (data) {
        var raw = (data && data.Items) || [];
        if (!parentId && !raw.length) {
          // 只有分集、没有剧集 / 电影的老式媒体库：根目录退回拉分集，避免海报墙空白
          return pull('Movie,Episode,Video').then(function (d2) {
            return (d2 && d2.Items) || [];
          }).catch(function () { return raw; });
        }
        return raw;
      });
    }).then(function (raw) {
      return (raw || []).filter(function (it) {
        return it.Type === 'Series' || it.IsFolder || it.MediaType === 'Video' ||
          it.Type === 'Movie' || it.Type === 'Episode';
      }).map(function (it) {
        return {
          id: it.Id, name: it.Name, dir: !!it.IsFolder && it.Type !== 'Series', sourceId: s.id,
          itemType: it.Type, mediaType: it.MediaType, path: it.Path || '',
          overview: it.Overview || '', year: it.ProductionYear ? String(it.ProductionYear) : '',
          rating: it.CommunityRating || 0,
          posterId: (it.ImageTags && it.ImageTags.Primary) ? it.Id : ''
        };
      });
    });
  }

  /* ---------------- 片源操作 ---------------- */
  function autoName(s) {
    if ((s.type === 'emby' || s.type === 'jellyfin') && s.url) {
      var base = mediaBase(s);
      return fetchJSON(base + '/System/Info/Public', { headers: authHeaders(s) }, 5000)
        .then(function (info) {
          if (info && info.ServerName) return String(info.ServerName);
          throw new Error('no name');
        })
        .catch(function () {
          try {
            var u = new URL(s.url);
            return (s.type === 'emby' ? 'Emby' : 'Jellyfin') + ' · ' + u.host;
          } catch (e) { return ''; }
        });
    }
    try {
      var u2 = new URL(s.url || '');
      return (s.type === 'emby' ? 'Emby' : s.type === 'jellyfin' ? 'Jellyfin' : '片源') + ' · ' + u2.host;
    } catch (e2) { return ''; }
  }
  function saveSource(body) {
    var cfg = readCfg();
    var old = body.id ? cfg.sources.filter(function (x) { return x.id === body.id; })[0] : null;
    var s = old ? Object.assign({}, old, body) : Object.assign({}, body);
    if (!s.type) return Promise.resolve({ ok: false, error: '缺少片源类型' });
    if (old) {
      // v1.92.0：编辑时密码留空沿用旧密码，用户名以新填为准
      var nb = body.basic || {};
      var ob = old.basic || {};
      s.basic = { user: nb.user || body.user || ob.user || '', pass: nb.pass || ob.pass || '' };
    }
    var p = String(s.name || '').trim() ? Promise.resolve(String(s.name).trim()) : autoName(s);
    return p.then(function (name) {
      s.name = name;
      if (!s.name) return { ok: false, error: '无法自动获取名称，请手动填写' };
      s.id = s.id || 'src' + Date.now();
      s.createdAt = s.createdAt || Date.now();
      var idx = cfg.sources.findIndex(function (x) { return x.id === s.id; });
      if (idx >= 0) cfg.sources[idx] = Object.assign({}, cfg.sources[idx], s);
      else cfg.sources.push(s);
      saveCfg(cfg);
      return { ok: true, source: sanitize(s) };
    });
  }
  function removeSource(id) {
    var cfg = readCfg();
    cfg.sources = cfg.sources.filter(function (x) { return x.id !== id; });
    saveCfg(cfg);
    var map = readSess();
    Object.keys(map).forEach(function (k) { if (k.indexOf(id + '|') === 0) delete map[k]; });
    saveSess(map);
    return { ok: true };
  }

  /* ---------------- 路由 ---------------- */
  function parseQuery(qs) {
    var q = {};
    if (!qs) return q;
    qs.split('&').forEach(function (kv) {
      if (!kv) return;
      var i = kv.indexOf('=');
      var k = i >= 0 ? kv.slice(0, i) : kv;
      var v = i >= 0 ? kv.slice(i + 1) : '';
      try { q[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, ' ')); } catch (e) { q[k] = v; }
    });
    return q;
  }
  function route(path, method, q, body) {
    if (path === '/config' && method === 'GET') {
      var cfg = readCfg();
      return Promise.resolve({
        ok: true, version: 'local-1.0',
        decode: { hardware: true, hls: true, externalFallback: true },
        tmdbConfigured: false,
        sources: cfg.sources.map(sanitize),
        settings: { kidsMaxRating: (cfg.settings && cfg.settings.kidsMaxRating) || 7 },
        localPlay: true, localOnly: true
      });
    }
    if (path === '/settings' && method === 'POST') {
      var c = readCfg();
      c.settings = Object.assign({}, c.settings || {}, body || {});
      saveCfg(c);
      return Promise.resolve({ ok: true });
    }
    if (path === '/sources' && method === 'GET') {
      return Promise.resolve({ ok: true, sources: readCfg().sources.map(sanitize) });
    }
    if (path === '/sources' && method === 'POST') {
      return saveSource(body || {});
    }
    if (path === '/sources' && method === 'DELETE') {
      return Promise.resolve(removeSource(q.id || ''));
    }
    if (path === '/browse' && method === 'GET') {
      var s = sourceById(q.source || '');
      if (!s) return Promise.resolve({ ok: false, error: '视频源不存在或已禁用' });
      if (s.enabled === false) return Promise.resolve({ ok: false, error: '视频源不存在或已禁用' });
      var parentId = q.path || '';
      var deep = q.deep === '1';
      if (s.type === 'emby' || s.type === 'jellyfin') {
        return browseEmby(s, parentId, deep).then(function (items) {
          return { ok: true, sourceId: s.id, items: items };
        });
      }
      if (s.type === 'webdav' || s.type === 'nas' || s.type === 'local' || s.type === 'oauth') {
        return Promise.resolve({
          ok: false,
          error: '本机独立运行模式暂不支持「' + (s.type === 'oauth' ? '网盘' : s.type === 'local' ? '本地视频' : 'WebDAV / NAS') +
            '」片源，请改用 Emby / Jellyfin 片源'
        });
      }
      return Promise.resolve({ ok: false, error: '未知片源类型 ' + s.type });
    }
    if (path === '/scrape' && method === 'POST') {
      // 没有服务端 TMDB 代理：保留原名，不耗时刮削
      return Promise.resolve({ ok: true, meta: { title: (body && body.title) || '', year: (body && body.year) || '' } });
    }
    if (path === '/oauth/start' || path === '/oauth/token') {
      return Promise.resolve({ ok: false, error: '本机独立运行模式暂不支持网盘授权，请使用 Emby / Jellyfin 片源' });
    }
    return Promise.resolve({ ok: false, error: '本机片源引擎不支持该操作：' + path });
  }

  function api(path, opts) {
    opts = opts || {};
    return Promise.resolve().then(function () {
      var qIdx = path.indexOf('?');
      var p = qIdx >= 0 ? path.slice(0, qIdx) : path;
      var query = qIdx >= 0 ? parseQuery(path.slice(qIdx + 1)) : {};
      var method = String(opts.method || 'GET').toUpperCase();
      var body = {};
      if (opts.body) {
        try { body = typeof opts.body === 'string' ? JSON.parse(opts.body) : opts.body; } catch (e) { body = {}; }
      }
      return route(p, method, query, body);
    }).catch(function (e) {
      return { ok: false, error: String((e && e.message) || e || '未知错误') };
    });
  }

  /* ---------------- 资源直链 ---------------- */
  function posterURL(sourceId, itemId) {
    var s = sourceById(sourceId);
    if (!s || (s.type !== 'emby' && s.type !== 'jellyfin')) return '';
    var sess = getSessSync(s);
    var token = (sess && sess.token) || s.apiKey || '';
    if (!token) return '';
    return mediaBase(s) + '/Items/' + encodeURIComponent(itemId) +
      '/Images/Primary?maxHeight=520&quality=90&api_key=' + encodeURIComponent(token);
  }
  function streamURL(item) {
    if (!item) return '';
    var s = sourceById(item.source);
    if (!s || (s.type !== 'emby' && s.type !== 'jellyfin')) return '';
    var sess = getSessSync(s);
    var token = (sess && sess.token) || s.apiKey || '';
    if (!token) return '';
    return mediaBase(s) + '/Videos/' + encodeURIComponent(item.id) + '/stream?Static=true&api_key=' + encodeURIComponent(token);
  }

  window.LocalPopcorn = {
    // 仅在 app.js 探测到没有 /api/version 后端时启用（静态站点 / 主屏幕 Web App）
    enabled: function () { return window.__HC_HAS_API === false; },
    api: api,
    posterURL: posterURL,
    streamURL: streamURL,
    _debug: function () {
      var c = readCfg();
      return { local: true, sources: c.sources.map(sanitize), rawSources: c.sources.length };
    },
    _reset: function () {
      try { localStorage.removeItem(CFG_KEY); localStorage.removeItem(SESS_KEY); } catch (e) {}
      sessMem = {};
    }
  };
})();
