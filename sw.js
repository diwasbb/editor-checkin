// Network first: pages always load fresh from the site. Only when there is
// no connection does a page load fall back to a small offline screen.
const C='checkin-offline-1';
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.add('offline.html')).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==C).map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{
  if(e.request.mode!=='navigate')return;
  e.respondWith(fetch(e.request).catch(()=>caches.match('offline.html')));
});
// Tapping a focus-timer notification brings the app back to the front.
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(cs=>{const c=cs.find(x=>'focus' in x);return c?c.focus():self.clients.openWindow('./')}));
});
