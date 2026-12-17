//bump this when you change any file, so phones get the update
const V='fatloss-v15';
const FILES=['./','index.html','manifest.json','icon-192.png','icon-512.png','fonts/anton.woff2','fonts/courier-400.woff2','fonts/courier-700.woff2'];

//save app files for offline use
//cache:'reload' skips the browser's http cache, so an update never stores old files
self.addEventListener('install',e=>{e.waitUntil(caches.open(V).then(c=>c.addAll(FILES.map(f=>new Request(f,{cache:'reload'})))));self.skipWaiting()});
//delete old versions
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==V).map(x=>caches.delete(x)))));self.clients.claim()});
//serve from cache first, network if missing
self.addEventListener('fetch',e=>{e.respondWith(caches.match(e.request,{ignoreSearch:true}).then(r=>r||fetch(e.request)))});
