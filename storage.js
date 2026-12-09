export function initial(){
  return {schema:1,id:crypto.randomUUID(), p:{name:'新しい実験',date:new Date(Date.now()+9*3600e3).toISOString().slice(0,10),guide:'糸',mode:'double',g:'9.80665',planned:'10',h:'150',
    guard:'5',window:'65',errorPx:'4',width:'960',hue:'20',sat:'.55',val:'.55',minDiameter:'6',maxDiameter:'250',e1Source:'baseline',e2Source:'baseline',scaleA:'1',scaleB:'1'},
  media:[null,null],points:[],cal:null,geometry:null,sync:null,cards:[null,null],trackRoi:[null,null],colors:[{L:null,S:null},{L:null,S:null}],raw:[[],[]], quality:[null,null],runs:[],corrections:[],runIndex:0, memories:[], remember:false};
}
function db(){
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open('3d-physics-lab',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('projects',{keyPath:'id'});
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
    request.onblocked=()=>reject(Error('別のタブを閉じてから保存してください。'));
  });
}
async function transaction(mode, operation){
  const conn=await db();
  return new Promise((resolve,reject)=>{
    const tx=conn.transaction('projects',mode), q=operation(tx.objectStore('projects'));
    tx.oncomplete=()=>{conn.close();resolve(q.result);};
    tx.onabort=tx.onerror=()=>{conn.close();reject(tx.error||Error('端末ストレージを更新できませんでした。'));};
  });
}
export async function saveProject(project,expectedSaved){
  const conn=await db();
  return new Promise((resolve,reject)=>{
    const tx=conn.transaction('projects','readwrite'),store=tx.objectStore('projects');
    const current=store.get(project.id);let conflict=false;
    current.onsuccess=()=>{
      if(current.result&&current.result.saved!==expectedSaved){conflict=true;tx.abort();return;}
      store.put(project);
    };
    tx.oncomplete=()=>{conn.close();resolve();};
    tx.onabort=tx.onerror=()=>{
      conn.close();reject(conflict?Error('別のタブで更新されています。JSONバックアップを作成し、最新の保存済み実験を開いてください。'):tx.error||Error('保存できませんでした。'));
    };
  });
}
export const getProject=id=>transaction('readonly',s=>s.get(id));
export const getProjects=()=>transaction('readonly',s=>s.getAll());
export function restoreProject(json){
  const x=typeof json==='string'?JSON.parse(json):json;
  if(!x||x.schema!==1||typeof x.p!=='object'||!x.p||!Array.isArray(x.points)||!Array.isArray(x.runs)||!Array.isArray(x.raw)||x.raw.length!==2||!x.raw.every(Array.isArray)) throw Error('対応する実験バックアップではありません。');
  const source=initial();
  if(x.cal&&(!Array.isArray(x.cal)||x.cal.length!==2||x.cal.some(c=>!Array.isArray(c.P)||c.P.length!==3||c.P.some(r=>!Array.isArray(r)||r.length!==4||!r.every(Number.isFinite))))) throw Error('バックアップの校正データが不正です。');
  return {...source,...x,p:{...source.p,...x.p},media:Array.isArray(x.media)&&x.media.length===2?x.media:[null,null],files:undefined,remember:false,id:crypto.randomUUID()};
}
export function csv(rows){
  return '\uFEFF'+rows.map(row=>row.map(value=>{
    if(value===null||value===undefined||(typeof value==='number'&&!Number.isFinite(value)))return '';
    let x=String(value);
    if(typeof value==='string'&&/^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/.test(x)) x="'"+x;
    return '"'+x.replaceAll('"','""')+'"';
  }).join(',')).join('\r\n')+'\r\n';
}
export function download(name,value,type){
  const link=document.createElement('a'), url=URL.createObjectURL(value instanceof Blob?value:new Blob([value],{type}));
  link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),15000);
}
