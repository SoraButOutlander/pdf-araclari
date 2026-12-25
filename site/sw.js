// Uygulama dosyalarını telefonda saklar; açılış hızlı olur.
// Kodu değiştirdiğinizde SURUM'ü artırın ki herkese yeni sürüm gitsin.
const SURUM = "v14";
const DOSYALAR = [
  "./",
  "./index.html",
  "./app.js",
  "./tema.js",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png",
  "./vendor/pdf-lib.min.js",
  "./img/kedi-kontrol.webp",
  "./img/kedi-uyaniyor.webp",
  "./img/kedi-hazir.webp",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SURUM).then((c) => c.addAll(DOSYALAR)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((anahtarlar) => Promise.all(anahtarlar.filter((a) => a !== SURUM).map((a) => caches.delete(a))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const istek = e.request;
  if (istek.method !== "GET") return; // dönüştürme istekleri asla önbelleğe alınmaz
  const url = new URL(istek.url);
  if (url.origin !== location.origin || url.pathname.endsWith("/config.js")) return;

  // Önce ağ, olmazsa önbellek: güncellemeler hemen gelir, internet yoksa da açılır.
  e.respondWith(
    fetch(istek)
      .then((yanit) => {
        if (yanit.ok) {
          const kopya = yanit.clone();
          caches.open(SURUM).then((c) => c.put(istek, kopya));
        }
        return yanit;
      })
      .catch(() => caches.match(istek).then((r) => r || caches.match("./index.html")))
  );
});
