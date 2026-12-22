(function () {
  'use strict';
  try {
    // v1.86.0：这份脚本现在也随网页资源一起发布（并会被 OTA 写进 www-update）。
    // 只有 APK 外壳注入了 apkBridge；浏览器 / 普通网页里直接退出，
    // 避免网页版被误标成 APK（否则 apkFixPanels 等 APK 专属兜底会跑错档位）。
    // 兼容两种情况：真机 APK 一定注入 apkBridge；本地直接双击/测试用 file:// 打开 APK 的 www 也视为 APK。
    if ((typeof window.apkBridge === 'undefined' || window.apkBridge === null) && location.protocol !== 'file:') return;
    document.documentElement.setAttribute('data-apk', '1');

    // 0) v1.69.2：安装包是「纯净版」——不预置任何示例任务、示例回忆、示例打卡历史，
    //    也不带任何真实孩子的数据。app.js 读到这个标记就只建一个空档案。
    window.__CLEAN_BUILD = true;

    // 1) 先问一句「这台设备是独立跑，还是已经连了同步主机」。
    //    这一步必须在 app.js 之前完成，否则首屏会先闪一下「局域网已连接」。
    var mode = null;
    try {
      var m = new XMLHttpRequest();
      m.open('GET', '/api/mode?t=' + Date.now(), false);
      m.send();
      if (m.status === 200) mode = JSON.parse(m.responseText);
    } catch (e) { /* 拿不到就按独立模式处理 */ }
    if (!mode || !mode.sync) window.__APK_LOCAL = true;

    // 2) 本机存档为空时，用内置 /api/state 的种子数据起步。
    //    纯净版的种子是空的（{"updatedAt":0,"tasks":[]}），这时不写 localStorage，
    //    交给 app.js 走空档案流程，避免把空壳当成「已有存档」。
    var KEY = 'xingya_state_v1';
    if (!localStorage.getItem(KEY)) {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', '/api/state?seed=' + Date.now(), false);
      xhr.send();
      if (xhr.status === 200) {
        var data = JSON.parse(xhr.responseText);
        var hasTasks = data && Object.prototype.toString.call(data.tasks) === '[object Array]' &&
          data.tasks.length > 0;
        var hasChildren = data && Object.prototype.toString.call(data.children) === '[object Array]' &&
          data.children.length > 0;
        if (hasTasks || hasChildren) {
          localStorage.setItem(KEY, JSON.stringify(data));
        }
      }
    }
  } catch (e) {
    // 启动引导失败时仍可进入 app.js 的默认数据。
  }
})();
