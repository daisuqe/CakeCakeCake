// Cake! Cake! Cake! のオフラインモード。ヘルプのスイッチをオンにしたときだけ登録される。
// ネットワーク優先: つながれば最新版を使って保存し直し、つながらないときだけ保存した版を返す
const CACHE='cakecakecake-offline',BASE=new URL('./',self.location).href,WAIT=5000; // WAIT=電波が弱くて返事がないとき、保存した版に切り替えるまでの時間
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',e=>{
  const r=e.request;
  if(r.method==='GET'&&r.url.startsWith(BASE))e.respondWith(serve(r)); // 外部のサーバーへの通信には関わらない
});
async function serve(r){
  const c=await caches.has(CACHE)&&await caches.open(CACHE); // スイッチをオフにした直後は保存先がない
  const key=r.url.split(/[?#]/)[0],saved=c&&await c.match(key,{ignoreSearch:true,ignoreVary:true}); // ?v= などが付いていても見つける
  if(!saved)return fetch(r);
  const net=fetch(r,{cache:'no-cache'}).then(async s=>{if(s.status===200&&!s.redirected&&await caches.has(CACHE))await c.put(key,s.clone());return s.status>=500?saved:s});
  net.catch(()=>{});
  try{return await Promise.race([net,new Promise((_,ng)=>setTimeout(ng,WAIT))])}catch{return saved}
}
