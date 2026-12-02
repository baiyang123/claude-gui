/* 只为了让浏览器把本页当成可安装应用：不缓存任何资源，避免界面永远是旧版本 */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {
  /* 什么都不做，走默认网络请求 */
});
