//bump this when you change any file, so phones get the update
const V='fatloss-v1';
const FILES=['./','index.html','manifest.json','icon-192.png','icon-512.png'];

//save app files for offline use
self.addEventListener('install',e=>{e.waitUntil(caches.open(V).then(c=>c.addAll(FILES)));self.skipWaiting()});
//delete old versions
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==V).map(x=>caches.delete(x)))));self.clients.claim()});
//serve from cache first, network if missing
self.addEventListener('fetch',e=>{e.respondWith(caches.match(e.request,{ignoreSearch:true}).then(r=>r||fetch(e.request)))});
