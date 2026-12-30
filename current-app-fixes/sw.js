// PGS USA Time Clock — Copyright (c) 2026 Eddy Alvarado, Eliezer Jorro & Francisco Vasallo. All rights reserved.
// Owned by Eddy Alvarado, Eliezer Jorro and Francisco Vasallo (not PGS USA); used by PGS USA with the owners' permission. No copying or reuse without written permission.
// Time Clock service worker: lets the app open fast and install to the home screen,
// and shows push notifications (buddy-punch alerts, "still on shift?" reminders).
// The app page is always fetched fresh when online, so new uploads show up right away.
const CACHE = 'pgs-clock-v81-13';
const SHELL = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './apple-touch-icon.png', './privacy.html', './logo-light.png', './logo-color.png', './icon-512-maskable.png'];
const CDN_HOSTS = ['www.gstatic.com', 'cdnjs.cloudflare.com', 'fonts.googleapis.com', 'fonts.gstatic.com', 'cdn.jsdelivr.net', 'storage.googleapis.com'];

self.addEventListener('install', e=>{
  e.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting()));
});
self.addEventListener('activate', e=>{
  e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));
});
self.addEventListener('fetch', e=>{
  const req = e.request;
  if(req.method !== 'GET') return;
  const url = new URL(req.url);

  // App page: network first, saved copy if offline OR if the network is too slow (audit fixes C5 + H5).
  // - Only a good copy of the app page itself replaces the saved one. Before, ANY page opened (privacy.html,
  //   a Netlify error page, a 404) overwrote the saved app, so the next offline start showed that page instead.
  // - On a weak signal the saved copy is shown after 4 seconds instead of a blank screen for a minute or more;
  //   the fresh copy still downloads and is saved for next time, and the app's own version check updates it.
  if(req.mode === 'navigate'){
    const path = url.pathname;
    const isApp = path.endsWith('/') || path.endsWith('/index.html');
    const savedKey = isApp ? './index.html' : '.' + path.slice(path.lastIndexOf('/'));
    const net = fetch(req).then(res=>{
      if(isApp && res.ok && res.type === 'basic'){ const copy = res.clone(); caches.open(CACHE).then(c=>c.put('./index.html', copy)); }
      return res;
    });
    e.waitUntil(net.catch(()=>{}));
    e.respondWith(caches.match(savedKey).then(saved=>{
      if(!saved) return net;
      const slow = new Promise(r=> setTimeout(()=> r(saved), 4000));
      return Promise.race([net.then(res=> res.ok ? res : saved), slow]).catch(()=> saved);
    }));
    return;
  }
  // Icons and manifest: cache first.
  if(url.origin === self.location.origin){
    e.respondWith(caches.match(req).then(hit=> hit || fetch(req)));
    return;
  }
  // Libraries and fonts from CDNs: serve cached, refresh in the background.
  if(CDN_HOSTS.includes(url.hostname)){
    e.respondWith(caches.open(CACHE).then(c=>c.match(req).then(hit=>{
      const net = fetch(req).then(res=>{ if(res.ok || res.type==='opaque') c.put(req, res.clone()); return res; }).catch(()=>hit);
      return hit || net;
    })));
  }
  // Everything else (database, map tiles, address search) goes straight to the network.
});

// Push messages sent by the notification add-on (Firebase Cloud Messaging, data messages).
self.addEventListener('push', e=>{
  let p = {};
  try{ p = e.data ? e.data.json() : {}; }catch(err){ p = {data:{body: e.data ? e.data.text() : ''}}; }
  const d = p.data || p;
  const n = p.notification || {};
  const title = d.title || n.title || 'Time Clock';
  const opts = {
    body: d.body || n.body || '',
    tag: d.tag || undefined,
    renotify: !!d.tag,
    icon: 'icon-192.png', badge: 'icon-192.png',
    requireInteraction: d.sticky === '1',
    data: {url: d.url || './'}
  };
  if(d.kind === 'ask') opts.actions = [{action:'continue', title:"I'm still on shift"}];
  e.waitUntil(self.registration.showNotification(title, opts));
});
self.addEventListener('notificationclick', e=>{
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({type:'window', includeUncontrolled:true}).then(list=>{
    for(const c of list){ if(c.url.startsWith(self.registration.scope) && 'focus' in c){ c.navigate(url).catch(()=>{}); return c.focus(); } }
    return self.clients.openWindow(url);
  }));
});
