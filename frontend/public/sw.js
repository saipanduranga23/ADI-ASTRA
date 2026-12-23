const CACHE = "adi-astra-shell-v1";
const SHELL = ["/", "/manifest.webmanifest", "/astra.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const page = await fetch("/");
      const html = await page.clone().text();
      const assets = Array.from(html.matchAll(/(?:src|href)="([^"]+\/assets\/[^"]+)"/g), (match) => match[1]);
      const cache = await caches.open(CACHE);
      await cache.addAll([...SHELL, ...assets]);
    })(),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))),
    ),
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET" || new URL(event.request.url).origin !== self.location.origin) return;
  if (new URL(event.request.url).pathname.startsWith("/api/")) return;
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        return response;
      })
      .catch(async () => (await caches.match(event.request)) || Response.error()),
  );
});
