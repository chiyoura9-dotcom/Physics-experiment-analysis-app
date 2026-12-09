const prefix='3d-physics-lab-'+self.registration.scope+'-';
const cacheName=prefix+'1.0.1';
const files=['./','./index.html','./style.css','./app.js','./core.js','./media.js','./vision.js','./worker.js','./results.js','./storage.js','./charts.js','./guide.html','./manifest.webmanifest','./icon-192.png','./icon-512.png'];
const assets=new Set(files.map(path=>new URL(path,self.registration.scope).href));
self.addEventListener('install',event=>{
  // A complete new cache is installed before activation. Existing tabs retain their worker until they close.
  event.waitUntil(caches.open(cacheName).then(cache=>cache.addAll([...assets].map(url=>new Request(url,{cache:'reload'})))));
});
self.addEventListener('activate',event=>{
  event.waitUntil((async()=>{
    const names=await caches.keys();
    await Promise.all(names.filter(x=>x.startsWith(prefix)&&x!==cacheName).map(x=>caches.delete(x)));
    await self.clients.claim();
  })());
});
self.addEventListener('fetch',event=>{
  if(event.request.method!=='GET')return;
  const url=new URL(event.request.url);
  if(url.origin!==location.origin||!url.href.startsWith(self.registration.scope))return;
  url.hash='';url.search='';
  if(!assets.has(url.href))return;
  event.respondWith(caches.open(cacheName).then(async cache=>await cache.match(url.href)||fetch(event.request)));
});
self.addEventListener('message',event=>{
  if(event.data?.type!=='cache-check'||!event.ports[0])return;
  event.waitUntil(caches.open(cacheName).then(async cache=>{
    const status=await Promise.all([...assets].map(url=>cache.match(url)));
    event.ports[0].postMessage({ready:status.every(Boolean)});
  }));
});
