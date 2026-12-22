/* 快乐童年 · 离线缓存（v1.93.0）
   目的：iPad / 手机从网址打开过一次后，全部静态资源落到设备本地，
   之后即使断网、电脑关机、甚至托管地址下线，仍能正常打开使用。
   注意：只在 https 下注册（局域网 http 不是安全上下文，浏览器不给注册），
   所以本地 node 服务 + 局域网访问的行为完全不受影响。 */

var CACHE = 'happy-childhood-v1.93.0';

var CORE = [
  './',
  './index.html',
  './apk-bootstrap.js',
  './styles.css',
  './app.js',
  './popcorn.css',
  './popcorn.js',
  './local-popcorn.js',
  './vendor/hls.min.js',
  './version.json',
  './manifest.webmanifest',
  './manifest-parent.webmanifest',
  './vendor/photo-drag.css',
  './vendor/photo-drag.js',
  './assets/logo.webp',
  './assets/bgm.mp3',
  './assets/wheel.webp',
  './assets/voucher-card.webp',
  './assets/review-frame.jpg',
  './assets/album/album-frame-v177.jpg',
  './assets/dialog-frame.webp',
  './assets/dialog-frame-tall.webp',
  './assets/app-icon-180.png',
  './assets/app-icon-192.png',
  './assets/app-icon-512.png',
  './assets/fonts/KNMaiyuan-Regular.woff2',
  './assets/fonts/ZCOOLKuaiLe-Regular.ttf',
  './assets/domain/de.webp',
  './assets/domain/zhi.webp',
  './assets/domain/ti.webp',
  './assets/domain/mei.webp',
  './assets/domain/lao.webp',
  './assets/nav/home.webp',
  './assets/nav/tasks.webp',
  './assets/nav/shop.webp',
  './assets/nav/chest.webp',
  './assets/nav/memories.webp',
  './assets/nav/settings.webp',
  './assets/nav/review.webp',
  './popcorn-icon.webp'
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (cache) {
      // 逐个添加：任何一个 404 都不该让整个安装失败，否则永远进不了离线可用状态
      return Promise.all(CORE.map(function (url) {
        return cache.add(new Request(url, { cache: 'reload' })).catch(function () { return null; });
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        return k === CACHE ? null : caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;

  var url = new URL(req.url);
  if (url.origin !== location.origin) return;          // 跨域一律放行
  if (url.pathname.indexOf('/api/') === 0) return;     // 后端接口不缓存（有后端时才存在）

  // 页面导航：先走网络拿新版，失败再用缓存兜底（保证离线可开）
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put('./index.html', copy); });
        }
        return res;
      }).catch(function () {
        return caches.match('./index.html').then(function (hit) {
          return hit || caches.match('./');
        });
      })
    );
    return;
  }

  // 静态资源：缓存优先，回落到网络并顺手补进缓存
  e.respondWith(
    caches.match(req).then(function (hit) {
      if (hit) return hit;
      return fetch(req).then(function (res) {
        if (res && res.ok && res.type === 'basic') {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put(req, copy); });
        }
        return res;
      }).catch(function () { return hit; });
    })
  );
});
