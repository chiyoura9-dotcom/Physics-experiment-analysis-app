import {hsv} from './vision.js';
import {number,finite,mm,kg,stats,calibrate,triangulate,prediction,reconstruct,detectTrials,syncMap,norm,sub,fit,eFloor,eHeight,ePair} from './core.js';
import {metrics,measureRun,comparable,kinematic} from './results.js';
import {initial,saveProject,getProject,getProjects,restoreProject,csv,download} from './storage.js';
import {graph,orbit} from './charts.js';
const $=id=>document.getElementById(id), ce=(tag,txt)=>{const x=document.createElement(tag);if(txt!==undefined)x.textContent=txt;return x;};
const f=(v,n=3)=>finite(v)?Number(v.toFixed(n)).toString():'—';
const fmt=(v,unit='',n=3)=>finite(v)?f(v,n)+(unit?' '+unit:''):'—';
const cameraNames=['A','B'], balls=['L','S'];
const pages={experiment:'実験',coefficients:'反発係数',calibration:'校正・同期',tracking:'追跡',analysis:'3D解析',theory:'理論計算',report:'レポート'};
let s=initial(), rows=[], scratchRows=null, files=[null,null], dirty=false, active=null, paused=false, backing=false;
let selectedPoint=-1, currentPage='experiment', clock=0, orbitYaw=.68,orbitPitch=.46,playing=null;
let viewCache=[null,null], previewPanels={cal:[],track:[]}, loadedProjects=[], cardCandidates=[null,null], fastQuality=null;
let estimateCache=new Map();
const guideOptions=['糸','ビーズ','ストロー','ガイドなし','その他'];
const sourceOptions=[['baseline','手入力の基準値'],['independent','独立した事前測定'],['direct','今回の実験から直接測定'],['inferred','モデルから逆算']];
const modeOptions=[['double','重ね落とし'],['floor','単球–床'],['pair','独立二球衝突'],['free','単球自由落下']];
const sourceName=x=>sourceOptions.find(r=>r[0]===x)?.[1]||'—';
const mediaScale=i=>number(s.p[i?'scaleB':'scaleA']);
const mediaDt=i=>finite(s.media[i]?.median)?s.media[i].median*mediaScale(i):null;
const actualDt=()=>finite(s.recordDt?.[0])?s.recordDt[0]:mediaDt(0)||null;
const selectedRun=()=>s.runs[s.runIndex];
const emptyResult=()=>({values:{},partialU:{},data:[]});
const take=(options)=>options.map(x=>Array.isArray(x)?x:[x,x]);
function message(txt,error=false){
  const bar=$('notice');bar.hidden=!txt;bar.textContent=txt||'';bar.dataset.error=String(error);
}
function changed(){
  dirty=true;estimateCache.clear();$('save-state').textContent='未保存';
}
function bind(id,ev,cb){
  $(id).addEventListener(ev,e=>{
    try{const result=cb(e);if(result?.catch)result.catch(error=>message(error.message||String(error),true));}
    catch(error){message(error.message||String(error),true);}
  });
}
function selectOptions(el,items,value){
  el.replaceChildren(...take(items).map(([v,l])=>new Option(l,v)));
  if(value!==undefined) el.value=value;
}
function field(name,desc,type='text',opts={},data=s.p,onchange=()=>{changed();if(currentPage==='theory') renderTheory();}){
  const l=ce('label'), title=ce('span',desc);
  if(opts.wide)l.className='wide';
  let el;
  if(type==='select'){el=ce('select');selectOptions(el,opts.values,data[name]);}
  else{el=ce('input');el.type=type;if(type==='number'){el.step=opts.step||'any';el.inputMode='decimal';} el.value=data[name]??'';}
  el.dataset.field=name;
  if(opts.placeholder)el.placeholder=opts.placeholder;
  l.append(title,el);
  el.addEventListener('input',()=>{
    data[name]=type==='checkbox'?el.checked:el.value;
    try{onchange(name,el.value);}catch(error){message(error.message,true);}
  });
  if(type==='checkbox'){el.checked=!!data[name];l.classList.add('check');}
  return l;
}
function fields(id,defs,data,onchange){$(id).replaceChildren(...defs.map(d=>field(...[d[0],d[1],d[2]||'text',d[3]||{},data,onchange])));}
function table(id,heads,data){
  const tab=$(id);
  const head=ce('thead'),tr=ce('tr');
  head.append(tr);for(const h of heads)tr.append(ce('th',h));
  const body=ce('tbody');
  for(const row of data){
    const tr=ce('tr');if(row.selected)tr.className='selected';
    for(const value of row){const td=ce('td');td.append(value instanceof Node?value:document.createTextNode(value??'—'));tr.append(td);}
    body.append(tr);
  }
  tab.replaceChildren(head,body);
}
function readout(parent,text,style=''){
  const el=ce('p',text);
  el.className='readout '+style;$(parent).append(el);
}
function fileName(prefix,ext){return (s.p.name||'実験').replace(/[\\/:*?"<>|]/g,'_')+'_'+prefix+'.'+ext;}
function dlCSV(prefix,data){download(fileName(prefix,'csv'),csv(data),'text/csv;charset=utf-8');}
function png(id,label){$(id).toBlob(b=>{if(b)download(fileName(label,'png'),b,'image/png');});}
function displayPage(){
  const key=location.hash.slice(1);
  const v=Object.hasOwn(pages,key)?key:'experiment';
  currentPage=v;
  if(v!=='analysis')stopPlay();
  for(const [k,name] of Object.entries(pages)){
    $(k).hidden=k!==v;
    const link=document.querySelector('#nav a[href="#'+k+'"]');
    if(k===v)link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');
  }
  $('crumb').textContent=(s.p.name||'実験')+'  /  '+pages[v];
  if(v==='report'){renderRuns();renderReport();}
  if(v==='theory'){renderTheoryFields();renderTheory();}
  if(v==='analysis')renderAnalysis();
}
const workerPool=[0,1].map(()=>{
  try{return new Worker('./worker.js',{type:'module'});}catch{return null;}
});
let serial=0;
function work(i,action,payload,onprogress){
  const worker=workerPool[i],id=++serial;
  if(!worker)throw Error('このブラウザは解析用のモジュールワーカーに対応していません。');
  return new Promise((resolve,reject)=>{
    const dispose=()=>{worker.removeEventListener('message',receive);worker.removeEventListener('error',error);};
    const error=e=>{dispose();reject(Error(e.message||'動画処理ワーカーを起動できません。'));};
    const receive=e=>{
      if(e.data.id!==id)return;
      if(e.data.type==='progress'){onprogress?.(e.data.value);return;}
      dispose();
      if(e.data.type==='error')reject(Error(e.data.value));else resolve(e.data.value);
    };
    worker.addEventListener('message',receive);worker.addEventListener('error',error);
    worker.postMessage({id,action,payload});
  });
}
async function job(task){
  if(active)throw Error('動画処理中です。');
  active={cancelled:false};paused=false;
  $('pause').disabled=$('cancel').disabled=false;
  $('pause').textContent='一時停止';
  $('progress').value=0;
  message('');
  try{await task();}catch(error){
    $('progress-text').textContent=error.message;throw error;
  }finally{active=null;paused=false;$('pause').disabled=$('cancel').disabled=true;}
}
bind('pause','click',()=>{
  paused=!paused;
  workerPool.forEach(w=>w?.postMessage({action:'pause',payload:paused}));
  $('pause').textContent=paused?'再開':'一時停止';
});
bind('cancel','click',()=>{
  if(active)active.cancelled=true;
  workerPool.forEach(w=>w?.postMessage({action:'cancel'}));
  $('progress-text').textContent='中止を要求しました。';
});
function requestTiming(i){
  const m=s.media[i],value=mediaScale(i);
  if(!files[i]||!m) throw Error('カメラ'+cameraNames[i]+'の動画を選んでください。');
  if(!(value>0&&value<=4))throw Error('撮影秒への倍率は0より大きく4以下です。');
  if(!s.p[i?'timeOKB':'timeOKA'])throw Error('カメラ'+cameraNames[i]+'の撮影時刻を実験タブで確認してください。');
  return m;
}
function cameraSignature(i){
  const m=s.media[i];
  return m?{width:m.width,height:m.height,orientation:m.orientation}:null;
}
function checkGeometry(){
  if(!s.cal)throw Error('両カメラの三次元校正を先に計算してください。');
  for(let i=0;i<2;i++){
    const ref=s.geometry?.[i];
    const now=cameraSignature(i);
    if(ref&&now&&(ref.width!==now.width||ref.height!==now.height||String(ref.orientation)!==String(now.orientation)))
      throw Error('カメラ'+cameraNames[i]+'の映像サイズ・回転が校正時と異なります。');
    if(!ref&&now&&!s.p.geometryOK)throw Error('静止画校正と動画が同一の画角・向きであることを校正タブで確認してください。');
  }
}
function regenerate(){
  const limit=number(s.p.errorPx);
  if(!s.cal||!s.sync||!s.raw[0].length||!s.raw[1].length||!(limit>0)){
    rows=[];estimateCache.clear();return;
  }
  rows=[];estimateCache.clear();
  checkGeometry();
  rows=reconstruct(...s.raw,s.cal,s.sync,Math.max(.006,1.55*(s.recordDt?.[1]||mediaDt(1)||.01)),limit);
  estimateCache.clear();
}
function refreshCamera(i){
  for(const key of Object.keys(previewPanels)) paintPreview(previewPanels[key][i],i,key);
}
function invalidateSync(){s.sync=null;rows=[];scratchRows=null;fastQuality=null;changed();}
function syncDirty(){invalidateSync();cardCandidates=[null,null];renderSync();}
async function openMovie(i,file,loadingSaved=false){
  if(!file)return;
  if(!passActive()) return;
  const former=s.media[i];
  const reattach=!!(former&&file.name===former.name&&file.size===former.size&&file.lastModified===former.modified);
  if(!loadingSaved&&!reattach&&s.raw[i].length&&!confirm('この動画側の追跡座標を置き換えます。続行しますか？'))return;
  await job(async()=>{
    $('media-info-'+i).textContent='映像トラックを調べています…';
    try{
      const meta=await work(i,'load',file);
      files[i]=file;s.media[i]={...meta,name:file.name||'動画',size:file.size,modified:file.lastModified};
      if(!loadingSaved&&!reattach){
        s.cards[i]=null;
        for(const prefix of ['sync','end','syncSearch','syncTo'])delete s.p[prefix+cameraNames[i]];
        s.raw[i]=[];if(s.recordDt)s.recordDt[i]=null;s.quality[i]=null;
        s.p[i?'timeOKB':'timeOKA']=false;s.p.geometryOK=false;
        s.corrections=s.corrections.filter(q=>q.camera!==cameraNames[i]);
        viewCache[i]=null;syncDirty();changed();
      }
      renderFields();refreshCamera(i);renderTracking();
    }catch(e){
      s.media[i]=former;
      if(files[i])try{await work(i,'load',files[i]);}catch{files[i]=null;viewCache[i]=null;}
      refreshCamera(i);renderFields();
      $('media-info-'+i).textContent='動画読み込み失敗 · '+e.message;
      throw e;
    }
  });
}
function passActive(){
  if(active)throw Error('動画処理が完了してから操作してください。');
  return true;
}
function renderFields(){
  fields('experiment-fields',[
    ['name','実験名','text',{wide:true}],['date','実験日','date'],['mode','測定の種類','select',{values:modeOptions}],['guide','ガイド','select',{values:guideOptions}],['guideOther','ガイドの詳細'],['floorMaterial','床の材質'],['h','落下距離 (mm)','number'],['planned','予定回数','number'],['shooting','撮影設定・機材'],['notes','実験メモ','text',{wide:true}]
  ],s.p,(name)=>{
    changed();
    if(name==='mode'){renderTracking();renderRuns();}
    if(name==='name')$('crumb').textContent=(s.p.name||'実験')+'  /  '+pages[currentPage];
  });
  for(const [prefix,target] of [['L','large-fields'],['S','small-fields']]){
    fields(target,[[prefix+'ID','識別名'],[prefix==='L'?'M':'m','質量 (g)','number'],['d'+prefix,'直径 (mm)','number'],[prefix+'Material','材質'],[prefix+'Color','色'],[prefix+'Notes','備考']],s.p);
  }
  const saved=$('video-fields');
  if(!saved.children.length){
    for(let i=0;i<2;i++){
      const shell=ce('div');shell.className='camera';shell.append(ce('h3','カメラ '+cameraNames[i]));
      const input=ce('input');input.type='file';input.accept='.mov,.mp4,.m4v,video/quicktime,video/mp4';input.setAttribute('aria-label','カメラ'+cameraNames[i]+'の動画');input.id='movie-'+i;
      const info=ce('p');info.id='media-info-'+i;info.className='preview-info';
      const timing=ce('div');timing.id='timing-'+i;
      const detach=ce('button','動画を取り外す');detach.addEventListener('click',()=>{
        try{passActive();files[i]=null;viewCache[i]=null;input.value='';changed();renderFields();refreshCamera(i);}
        catch(e){message(e.message,true);}
      });
      input.addEventListener('change',()=>openMovie(i,input.files[0]).catch(e=>message(e.message,true)));
      shell.append(input,info,timing,detach);saved.append(shell);
    }
  }
  for(let i=0;i<2;i++){
    const key=i?'B':'A',meta=s.media[i];
    $('media-info-'+i).textContent=meta?(files[i]?'読込済み':'動画未接続')+' · '+meta.name+' · '+meta.width+'×'+meta.height+' · '+meta.codec+' · '+meta.count.toLocaleString()+' サンプル / 中央 '+f(meta.fps,2)+' fps（映像トラック上） · PTS重複 '+meta.duplicates+' / 大間隔 '+meta.gaps+' / 不規則 '+meta.irregular+' · 編集リスト '+meta.edits.length+' 区間'+(meta.supported&&meta.canvas?'':' · この端末の復号または画像処理機能が未対応'):'未登録';
    const stage=$('timing-'+i);stage.replaceChildren();
    if(!meta||!files[i])continue;
    const label=field('scale'+key,'撮影秒 ÷ トラック秒','number',{},s.p,()=>{
      s.p['timeOK'+key]=false;
      const box=stage.querySelector('[type=checkbox]');if(box)box.checked=false;
      syncDirty();s.raw=[[],[]];s.quality=[null,null];s.recordDt=null;renderTracking();
    });
    if(s.raw[i].length){label.querySelector('input').disabled=true;label.title='解析済みの動画は解析時刻の倍率を保持します。'}
    const checkbox=field('timeOK'+key,'原本・撮影時刻を確認した','checkbox',{},s.p,()=>{
      if(!s.p['timeOK'+key])syncDirty();else changed();
    });
    const timingNote=ce('p',meta.edits.some(e=>e.rate!==1)||meta.edits.length>1?
      '複数区間または速度編集の情報があります。撮影時刻が一定倍率で復元できる原本に切り替えるか、その根拠を確認してください。':
      '編集前のカメラ原本で、トラック時刻が撮影時刻と一致すると確認できた場合は倍率1。');
    timingNote.className='muted';
    const probe=ce('button','短区間の復号を確認');probe.addEventListener('click',()=>probeMovie(i).catch(e=>message(e.message,true)));
    stage.append(label,checkbox,timingNote,probe);
  }
  $('remember-media').checked=s.remember;
}
async function probeMovie(i){
  if(!s.media[i]||!files[i])throw Error('動画を選んでください。');
  await job(async()=>{
    const m=s.media[i],w=await work(i,'probe',{from:0,to:Math.min(1,m.duration)});
    const q=w.summary;
    message('カメラ'+cameraNames[i]+' · 冒頭最大1トラック秒 · 選定 '+q.planned+'、一意の復号 '+(q.decoded-q.duplicates)+'、欠落 '+q.missing+'、復号重複 '+q.duplicates+'。撮影時刻は原本の設定と照合してください。',q.missing>0||q.decoded-q.duplicates!==q.planned);
  });
}
function normalizedRect(a,b){return [Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[0],b[0]),Math.max(a[1],b[1])];}
function padRect(x,y,r){return [Math.max(0,x-r),Math.max(0,y-r),Math.min(1,x+r),Math.min(1,y+r)];}
function previewColor(image,[u,v]){
  const bitmap=image.bitmap;
  const x=Math.max(1,Math.min(bitmap.naturalWidth-2,Math.floor(u*bitmap.naturalWidth)));
  const y=Math.max(1,Math.min(bitmap.naturalHeight-2,Math.floor(v*bitmap.naturalHeight)));
  const sample=ce('canvas');sample.width=sample.height=3;
  const c=sample.getContext('2d');
  c.drawImage(bitmap,x-1,y-1,3,3,0,0,3,3);
  const px=c.getImageData(0,0,3,3).data;
  return [0,1,2].map(channel=>Math.round(px.filter((_,j)=>j%4===channel).reduce((a,b)=>a+b,0)/9));
}
function previewPanel(parent,i,key){
  const host=ce('div');host.className='camera';host.append(ce('h3','カメラ '+cameraNames[i]));
  const controls=ce('div');controls.className='row preview-controls';
  const time=ce('input');time.type='number';time.min='0';time.step='any';time.value='0';time.setAttribute('aria-label','カメラ'+cameraNames[i]+'の表示時刻');
  const go=ce('button','フレームを表示'),prev=ce('button','−1'),next=ce('button','+1');
  const select=ce('select');select.setAttribute('aria-label','画像タップの機能');
  selectOptions(select,key==='cal'?[['point','基準点'],['card','同期カードを指定']]:[['L','大球の色'],['S','小球の色'],['correctL','大球の中心を修正'],['correctS','小球の中心を修正'],['roi','追跡範囲']],key==='cal'?'point':'L');
  controls.append(time,go,prev,next,select);
  const canvas=ce('canvas');canvas.width=640;canvas.height=360;canvas.className='preview';canvas.setAttribute('aria-label','カメラ'+cameraNames[i]+'の画像');
  const detail=ce('p');detail.className='preview-info';
  const extra=ce('div');extra.className='row';
  if(key==='cal'){
    const input=ce('input');input.type='file';input.accept='image/*';input.setAttribute('aria-label','カメラ'+cameraNames[i]+'の校正画像');
    extra.append(input);
    input.addEventListener('change',async()=>{
      try{
        if(!input.files[0])return;
        const loaded=await still(input.files[0]);
        viewCache[i]=loaded;refreshCamera(i);
      }catch(e){message('静止画を表示できません。JPEG / PNGをお試しください。 '+e.message,true);}
    });
    for(const [label,name] of [['開始フレームに設定','sync'+cameraNames[i]],['終了フレームに設定','end'+cameraNames[i]]]){
      const b=ce('button',label);
      b.addEventListener('click',()=>{
        if(!finite(viewCache[i]?.t)){message('動画フレームを表示してください。',true);return;}
        s.p[name]=String(viewCache[i].t);invalidateSync();renderSync();
      });extra.append(b);
    }
  } else {
    const missing=ce('button','選択球を欠損にする'),reset=ce('button','全画面を追跡');
    missing.addEventListener('click',()=>{
      try{
        const key=select.value.at(-1);if(!balls.includes(key))throw Error('大球または小球を選択してください。');
        correction(i,key,null);
      }catch(e){message(e.message,true);}
    });
    reset.addEventListener('click',()=>{s.trackRoi[i]=null;changed();refreshCamera(i);});
    extra.append(missing,reset);
  }
  host.append(controls,canvas,detail,extra);$(parent).append(host);
  const panel={time,select,canvas,detail,first:null};
  for(const [button,direction] of [[go,0],[prev,-1],[next,1]])button.addEventListener('click',()=>{
    const now=direction&&finite(viewCache[i]?.t)?viewCache[i].t:number(time.value);
    const t=finite(now)?now:0;
    showFrame(i,Math.max(0,t),direction).catch(e=>message(e.message,true));
  });
  canvas.addEventListener('pointerdown',e=>{
    try{
      const image=viewCache[i];if(!image) return;
      const rect=canvas.getBoundingClientRect();
      const normalized=[(e.clientX-rect.left)/rect.width,(e.clientY-rect.top)/rect.height];
      const xy=normalized.map((v,k)=>+(v*image.size[k]).toFixed(2)), mode=select.value;
      if(mode==='point'){
        if(!s.points[selectedPoint])throw Error('三次元基準点の行を選択してください。');
        const prior=calSourceGeometry[i];
        if(prior&&String(prior.size)!==String(image.size))throw Error('同じカメラの校正画像は同じピクセル座標系で撮影してください。');
        calSourceGeometry[i]={size:image.size,still:!!(prior?.still||image.still)};s.points[selectedPoint].uv[i]=xy;invalidateCal();
      }else if(mode==='card'||mode==='roi'){
        if(!panel.first){panel.first=normalized;detail.textContent='反対側の角をタップしてください。';return;}
        const region=normalizedRect(panel.first,normalized);panel.first=null;
        if(mode==='card'){
          if(!finite(image.t))throw Error('カードが映っている動画のフレームを表示してください。');
          if(region[2]-region[0]<.008||region[3]-region[1]<.008)throw Error('カードの内側で少し広めに範囲を囲ってください。');
          const color=previewColor(image,[(region[0]+region[2])/2,(region[1]+region[3])/2]);
          if(hsv(...color)[1]<.30)throw Error('白や灰色の部分が選ばれています。鮮やかなカードの内側を囲ってください。');
          s.cards[i]={roi:region,color};cardCandidates[i]=null;
          renderSync();
        }else s.trackRoi[i]=region[2]-region[0]<.003||region[3]-region[1]<.003?padRect(...normalized,.008):region;
        changed();
      }else if(mode.startsWith('correct')) correction(i,mode.at(-1),{uv:xy,q:1,manual:true});
      else{
        s.colors[i][mode]=previewColor(image,normalized);
        changed();
      }
      refreshCamera(i);renderCalibration();renderTracking();
    }catch(e){message(e.message,true);}
  });
  select.addEventListener('input',()=>{panel.first=null;});
  return panel;
}
async function decodedImage(blob){
  const url=URL.createObjectURL(blob);
  try{
    const image=new Image();image.src=url;
    await image.decode();return image;
  }finally{URL.revokeObjectURL(url);}
}
async function still(file){
  const bitmap=await decodedImage(file);
  return {bitmap,size:[bitmap.naturalWidth,bitmap.naturalHeight],t:null,still:true};
}
async function showFrame(i,t,direction=0){
  if(!files[i]||!s.media[i])throw Error('カメラ'+cameraNames[i]+'の動画を選んでください。');
  const scale=mediaScale(i);if(!(scale>0))throw Error('動画の時刻倍率を入力してください。');
  await job(async()=>{
    const result=await work(i,'preview',{from:Math.min(s.media[i].duration,Math.max(0,t/scale)),direction});
    const meta=s.media[i];viewCache[i]={bitmap:await decodedImage(result.blob),size:[meta.width,meta.height],t:result.t*scale};
    refreshCamera(i);
  });
}
function closest(data,t){
  let lo=0,hi=data.length;
  while(lo<hi){const mid=(lo+hi)>>1;if(data[mid].t<t)lo=mid+1;else hi=mid;}
  if(!lo)return data[0];if(lo===data.length)return data.at(-1);
  return Math.abs(data[lo].t-t)<Math.abs(data[lo-1].t-t)?data[lo]:data[lo-1];
}
function paintPreview(panel,i,key){
  if(!panel)return;
  const {canvas,detail,time}=panel, image=viewCache[i], c=canvas.getContext('2d');
  if(!image){
    canvas.width=640;canvas.height=360;c.fillStyle='#e9f0fa';c.fillRect(0,0,640,360);c.fillStyle='#4a607b';c.textAlign='center';c.font='23px system-ui';c.fillText('フレームまたは静止画を表示',320,186);
    detail.textContent='';return;
  }
  const bitmap=image.bitmap, width=bitmap.naturalWidth,height=bitmap.naturalHeight;
  const shrink=Math.min(1,1280/width);
  canvas.width=Math.round(width*shrink);canvas.height=Math.round(height*shrink);
  c.drawImage(bitmap,0,0,canvas.width,canvas.height);
  c.lineWidth=Math.max(2,canvas.width/270);
  const label=(uv,text,color)=>{
    const x=uv[0]*canvas.width/image.size[0],y=uv[1]*canvas.height/image.size[1];
    c.strokeStyle=color;c.fillStyle=color;
    c.beginPath();c.arc(x,y,canvas.width/90,0,2*Math.PI);c.stroke();
    c.font='bold '+Math.max(13,canvas.width/35)+'px system-ui';
    c.strokeStyle='#0b192b';c.strokeText(text,x+11,y-8);c.fillText(text,x+11,y-8);
  };
  const r=key==='cal'?s.cards[i]?.roi:s.trackRoi[i];
  if(r){c.strokeStyle='#ffe277';c.strokeRect(r[0]*canvas.width,r[1]*canvas.height,(r[2]-r[0])*canvas.width,(r[3]-r[1])*canvas.height);}
  if(key==='cal')s.points.forEach((p,j)=>{if(p.uv[i])label(p.uv[i],String(j+1),j===selectedPoint?'#ffe277':p.check?'#f4a6ff':'#66ffe0');});
  else if(finite(image.t)){
    const a=closest(s.raw[i],image.t);
    if(a&&Math.abs(a.t-image.t)<.000002)for(const [ball,color] of [['L','#6ff5d4'],['S','#ffc278']])if(a[ball])label(a[ball].uv,ball+(a[ball].manual?'*':''),color);
  }
  if(finite(image.t))time.value=image.t.toFixed(6);
  detail.textContent=finite(image.t)?f(image.t,6)+' 撮影秒（倍率 '+f(mediaScale(i),5)+'） · '+image.size.join(' × '):'校正静止画 · '+image.size.join(' × ');
}
function correction(i,ball,value){
  const image=viewCache[i];
  if(!finite(image?.t))throw Error('修正する動画フレームを表示してください。');
  const q=closest(s.raw[i],image.t);
  if(!q||Math.abs(q.t-image.t)>.000002||q.decodeMissing)throw Error('この時刻の追跡済み・復号済みフレームがありません。');
  s.corrections.push({camera:cameraNames[i],t:q.t,ball,from:q[ball],to:value,date:new Date().toISOString()});
  q[ball]=value;changed();regenerate();renderTracking();refreshCamera(i);
}
function invalidateCal(){
  s.cal=null;s.validation=null;rows=[];scratchRows=null;estimateCache.clear();changed();
}
function renderCalibration(){
  const body=s.points.map((r,j)=>{
    const choose=ce('button',String(j+1));choose.setAttribute('aria-label','基準点 '+(j+1));choose.addEventListener('click',()=>{selectedPoint=j;renderCalibration();[0,1].forEach(refreshCamera);});
    const coords=r.xyz.map((v,i)=>{
      const el=ce('input');el.type='number';el.step='any';el.value=finite(v)?Number((v*1000).toFixed(6)):'';
      el.setAttribute('aria-label','基準点 '+(j+1)+' '+['X','Y','Z'][i]);
      el.addEventListener('input',()=>{r.xyz[i]=mm(el.value);invalidateCal();$('cal-result').textContent='座標が変更されました。校正を再計算してください。';});return el;
    });
    const chk=ce('input');chk.type='checkbox';chk.checked=r.check;chk.setAttribute('aria-label','基準点 '+(j+1)+' を検証に使用');chk.addEventListener('change',()=>{r.check=chk.checked;invalidateCal();renderCalibration();});
    const del=ce('button','削除');del.setAttribute('aria-label','基準点 '+(j+1)+' を削除');del.addEventListener('click',()=>{s.points.splice(j,1);selectedPoint=Math.min(selectedPoint,s.points.length-1);invalidateCal();renderCalibration();[0,1].forEach(refreshCamera);});
    const out=[choose,...coords,r.uv[0]?.map(x=>f(x,1)).join(', '),r.uv[1]?.map(x=>f(x,1)).join(', '),chk,del];out.selected=j===selectedPoint;return out;
  });
  table('cal-table',['点','X','Y','Z','A (u, v)','B (u, v)','検証','操作'],body);
  $('cal-result').replaceChildren();
  if(!s.cal){readout('cal-result','未校正 · 校正点6点以上を各カメラに登録し、検証用の点も別に確保してください。');return;}
  s.cal.forEach((c,i)=>{
    readout('cal-result','カメラ'+cameraNames[i]+' · '+c.n+' 点 · 再投影RMS '+fmt(c.rms,'px')+' · DLTランク '+c.rank+' · 有効条件数 '+f(c.condition,1)+' · 特異値分離比 '+f(c.separation,1),c.rms>3?'warn':'ok');
  });
  if(s.validation?.length){
    const ok=s.validation.filter(x=>finite(x.error));
    readout('cal-result','独立検証 '+ok.length+'/'+s.validation.length+' 点 · 三次元位置RMS '+fmt(stats(ok.map(x=>x.error*1e3)).rmse,'mm',2)+' · 最大 '+fmt(stats(ok.map(x=>x.error*1e3)).max,'mm',2),ok.length?'ok':'warn');
    for(const v of s.validation)readout('cal-result','点 '+v.point+' · 三次元位置差 '+fmt(finite(v.error)?v.error*1000:null,'mm',2)+' · 再投影 '+fmt(v.repro,'px',2)+' · 視線角 '+fmt(v.angle,'°',1),v.angle<5?'warn':'');
  }else readout('cal-result','独立した既知点による三次元精度の検証が保留です。','warn');
}
const calInput={x:'0',y:'0',z:'0',axis:'Z',count:'6',step:'250'};
function renderCalFields(){
  fields('cal-fields',[
    ['x','開始 X (mm)','number'],['y','開始 Y (mm)','number'],['z','開始 Z (mm)','number'],['axis','並べる方向','select',{values:['X','Y','Z']}],['count','点数','number'],['step','間隔 (mm)','number']
  ],calInput,()=>{});
  for(const i of [0,1]){
    const l=field('k'+cameraNames[i],cameraNames[i]+' の既知の放射歪み k₁','number',{},s.p,()=>{invalidateCal();renderCalibration();});
    $('cal-fields').append(l);
  }
  $('cal-fields').append(field('geometryOK','静止画と動画の画角・向きを確認','checkbox',{},s.p,()=>{changed();regenerate();}));
}
function addPointGroup(all){
  const xyz=[calInput.x,calInput.y,calInput.z].map(mm), n=all?number(calInput.count):1, k=['X','Y','Z'].indexOf(calInput.axis),step=mm(calInput.step);
  if(!xyz.every(finite)||!Number.isInteger(n)||n<1||n>100||all&&(!finite(step)||!step))throw Error('原点座標・間隔・点数を確認してください。');
  selectedPoint=s.points.length;
  for(let j=0;j<n;j++)s.points.push({xyz:xyz.map((v,i)=>v+(all&&i===k?step*j:0)),uv:[null,null],check:false});
  invalidateCal();renderCalibration();[0,1].forEach(refreshCamera);
}
bind('add-point','click',()=>addPointGroup(false));
bind('add-axis','click',()=>addPointGroup(true));
const calSourceGeometry=[null,null];
bind('solve-cal','click',()=>{
  const images=cameraNames.map((_,i)=>calSourceGeometry[i]);
  const cal=cameraNames.map((name,i)=>{
    const im=images[i]||viewCache[i], dim=im?.size;
    const rows=s.points.map(p=>({...p,uv:p.uv[i]})),k=number(s.p['k'+name]);
    if(finite(k)&&Math.abs(k)>.35)throw Error('既知の k₁ は −0.35〜0.35 の範囲で指定してください。');
    if(k&&!dim)throw Error('レンズ補正のために画像を表示してください。');
    if(im?.still&&s.media[i]&&String(dim)!==String([s.media[i].width,s.media[i].height])) throw Error('静止画は解析動画と同一画角・同一ピクセル座標系で登録してください。');
    const lens=k?{k,cx:dim[0]/2,cy:dim[1]/2,f:Math.max(...dim)}:null;
    return calibrate(rows,lens);
  });
  const geometry=cameraNames.map((_,i)=>images[i]?.still?null:images[i]?.size&&cameraSignature(i)||null);
  const validation=s.points.flatMap((p,j)=>{
    if(!p.check||!p.uv.every(x=>x?.every(finite))||!p.xyz.every(finite))return [];
    const q=triangulate(...cal,...p.uv);
    return [{point:j+1,error:q?norm(sub(q.xyz,p.xyz)):null,repro:q?.error,angle:q?.angle}];
  });
  if(norm(sub(cal[0].center,cal[1].center))<.05)throw Error('推定カメラ間距離が5 cm未満です。対応付けを確認してください。');
  s.cal=cal;s.geometry=geometry;s.validation=validation;changed();renderCalibration();regenerate();
  message('三次元校正を計算しました。独立検証点の誤差と再投影誤差を確認してください。');
});
bind('export-cal','click',()=>{
  if(!s.cal)throw Error('校正を計算してください。');
  download(fileName('校正','json'),JSON.stringify({kind:'3d-calibration',points:s.points,cal:s.cal,validation:s.validation,geometry:s.geometry},null,2),'application/json');
});
bind('import-cal','change',async e=>{
  const file=e.target.files[0];if(!file)return;
  const q=JSON.parse(await file.text());
  if(!q||q.kind!=='3d-calibration'||!Array.isArray(q.points)||!Array.isArray(q.cal)||q.cal.length!==2)throw Error('校正ファイルの形式が異なります。');
  if(!confirm('同じカメラ位置・解像度・画角の校正を読み込みますか？'))return;
  const data=restoreProject({...initial(),cal:q.cal,points:q.points});
  calSourceGeometry.fill(null);
  s.cal=data.cal;s.points=data.points;s.validation=q.validation;s.geometry=q.geometry;s.p.geometryOK=false;selectedPoint=-1;
  changed();renderCalFields();renderCalibration();[0,1].forEach(refreshCamera);regenerate();
});
function renderSync(){
  fields('sync-fields',[
    ['syncA','開始 A (撮影秒)','number'],['syncB','開始 B (撮影秒)','number'],['endA','終了 A (撮影秒)','number'],['endB','終了 B (撮影秒)','number'],['syncSearchA','A 探索開始 (撮影秒)','number'],['syncSearchB','B 探索開始 (撮影秒)','number'],['syncToA','A 探索終了 (撮影秒)','number'],['syncToB','B 探索終了 (撮影秒)','number']
  ],s.p,name=>{
    if(/^(sync[AB]|end[AB])$/.test(name)&&s.sync){invalidateSync();updateSyncResult();}
    else changed();
  });
  updateSyncResult();
}
function updateSyncResult(){
  $('sync-result').replaceChildren();
  if(s.sync)readout('sync-result','B = '+f(s.sync.rate,8)+' × A '+(s.sync.offset<0?'− ':'+ ')+f(Math.abs(s.sync.offset)*1000,3)+' ms · 時刻の量子化標準不確かさ '+fmt(s.sync.sigma*1000,'ms')+(s.sync.last===null?' · 開始信号のみ。以後のドリフトは未評価。':' · ドリフト補正 '+fmt((s.sync.rate-1)*1e6,'ppm',0)+' · 両信号間に適用。'));
  else readout('sync-result','未同期 · 開始信号は両カメラで必須です。');
  for(const [i,entry] of cardCandidates.entries()){
    if(!entry)continue;
    const list=ce('div');list.className='row';
    list.append(ce('span','カメラ'+cameraNames[i]+'の候補 '+entry.edges.length+'件'));
    for(const edge of entry.edges.slice(0,20)){
      const button=ce('button',f(edge.t,5)+' s');
      button.addEventListener('click',()=>showFrame(i,edge.t).catch(e=>message(e.message,true)));
      list.append(button);
    }
    if(entry.edges.length>20) list.append(ce('span','探索範囲を絞ってください。'));
    $('sync-result').append(list);
  }
}
function applySync(){
  for(let i=0;i<2;i++)requestTiming(i);
  const a=number(s.p.syncA),b=number(s.p.syncB),a2=number(s.p.endA),b2=number(s.p.endB);
  for(const [j,t] of [a,b,a2,b2].entries()){
    const i=j%2;
    if(finite(t)&&(t<0||t>s.media[i].duration*mediaScale(i)+1e-5))throw Error('同期信号が動画の時刻範囲外です。');
  }
  const unc=i=>(mediaDt(i)||0)/Math.sqrt(12);
  s.sync=syncMap(a,b,a2,b2,unc(0),unc(1),'manual');
  scratchRows=null;changed();regenerate();renderSync();renderTracking();
  message('表示の時刻で同期しました。');
}
bind('manual-sync','click',()=>applySync());
bind('auto-sync','click',()=>job(async()=>{
  const requests=cameraNames.map((cap,i)=>{
    const m=requestTiming(i),card=s.cards[i],sc=mediaScale(i);
    if(!card)throw Error('カメラ'+cap+'でカードが映っているフレームを表示し、カードの内側を囲ってください。');
    const start=number(s.p['syncSearch'+cap]),end=number(s.p['syncTo'+cap]);
    const from=finite(start)?Math.max(0,start/sc):0,to=finite(end)?Math.min(m.duration,end/sc):m.duration;
    if(!(to>from))throw Error('カメラ'+cap+'の探索範囲を確認してください。');
    return {from,to,scale:sc,...card};
  });
  cardCandidates=[null,null];updateSyncResult();
  for(const [i,request] of requests.entries()){
    message('カメラ'+cameraNames[i]+'でカードが消えたフレームを探しています…');
    const r=await work(i,'card',request);
    cardCandidates[i]={edges:r.edges.map(edge=>({t:edge.t*request.scale}))};
    updateSyncResult();
  }
  const count=cardCandidates[0].edges.length;
  if(![1,2].includes(count)||count!==cardCandidates[1].edges.length)
    throw Error('カードが消えた候補が各カメラで同じ1件または2件になるよう、探索範囲を調整してください。候補ボタンから表示して、時刻を手動で設定することもできます。');
  for(const [i,cap] of cameraNames.entries()){
    s.p['sync'+cap]=String(cardCandidates[i].edges[0].t);
    s.p['end'+cap]=count===2?String(cardCandidates[i].edges[1].t):'';
  }
  invalidateSync();renderSync();
  message('カードの候補を入力欄に入れました。両方の動画で同じ合図か確認して「入力時刻で同期」を押してください。');
}));
function renderTrackFields(){
  fields('track-fields',[
    ['trackFrom','A 開始 (撮影秒)','number'],['trackTo','A 終了 (撮影秒)','number'],
    ['width','解析幅 (px、元幅が上限)','select',{values:[['480','480 · 高速'],['960','960 · 標準'],['4096','元の解像度']]}],
    ['hue','色相の許容幅 (°)','number'],['sat','彩度の許容幅','number'],['val','明度の許容幅','number'],['minDiameter','最小像径 (元動画px)','number'],['maxDiameter','最大像径 (元動画px)','number'],['errorPx','再投影誤差の上限 (px)','number']
  ],s.p,name=>{changed();if(name==='errorPx'){regenerate();renderTracking();}});
}
function renderTracking(){
  $('track-result').replaceChildren();
  const parts=s.colors.map((c,i)=>'カメラ'+cameraNames[i]+' '+balls.map((b,j)=>(j?'小球':'大球')+' '+(c[b]?'RGB '+c[b].join(','):'未指定')).join(' / '));
  parts.forEach(x=>readout('track-result',x));
  const quality=s.quality.some(x=>x)?s.quality:fastQuality||[null,null];
  for(const [i,q] of quality.entries()){
    if(!q)continue;
    const incomplete=q.decoded-q.duplicates!==q.planned;
    readout('track-result','カメラ'+cameraNames[i]+' '+(q.fast?'区間探索':'追跡')+' · '+q.processingWidth+' px · 選定 '+q.planned+' / 一意の復号 '+(q.decoded-q.duplicates)+' · PTS重複スキップ '+(q.planned-q.expected)+' · 欠落 '+q.missing+' · 復号重複 '+q.duplicates+' · 連続画像の類似候補 '+q.duplicatesSuspected,incomplete?'warn':'');
  }
  if(rows.length){
    const good=rows.flatMap(x=>balls.map(b=>x[b])).filter(x=>x?.good), count=rows.length*(s.p.mode==='floor'||s.p.mode==='free'?1:2);
    readout('track-result','3D座標 '+good.length+' / '+count+' · 時刻を補間した座標 '+good.filter(x=>x.interpolated).length+' · 測定採用候補の再投影RMS '+fmt(stats(good.map(x=>x.error)).rmse,'px'));
  }
}
function matchingCorrection(i,t,key){
  for(let j=s.corrections.length-1;j>=0;j--){
    const q=s.corrections[j];
    if(q.camera===cameraNames[i]&&q.ball===key&&Math.abs(t-q.t)<.000002)return q;
  }
  return null;
}
function updateRuns(items,replace=false){
  const previous=s.runs.slice();
  if(!replace){
    for(const q of items){
      if(previous.some(r=>Math.max(number(r.start),q.start)<Math.min(number(r.end),q.end)))continue;
      s.runs.push(q);
    }
  }else s.runs=items;
  s.runs.sort((a,b)=>number(a.start)-number(b.start));
  s.runIndex=Math.min(s.runIndex,Math.max(0,s.runs.length-1));changed();renderRuns();
}
function inferredIntervals(points){
  const items=detectTrials(points);
  for(const r of items){
    r.floorOK=false;r.pairOK=false;r.postOK=false;r.separate=false;r.post=null;r.id=crypto.randomUUID();
  }
  return items;
}
async function runTracking(mode){
  await job(async()=>{
    checkGeometry();
    if(!s.sync) throw Error('先にカメラの時刻同期を行ってください。');
    const m=[requestTiming(0),requestTiming(1)], sync=s.sync;
    const config={width:number(s.p.width),hue:number(s.p.hue),sat:number(s.p.sat),val:number(s.p.val),min:number(s.p.minDiameter),max:number(s.p.maxDiameter)};
    if(!(config.hue>0&&config.hue<=180&&config.sat>0&&config.sat<=1&&config.val>0&&config.val<=1&&config.min>=1&&config.max>=config.min&&number(s.p.errorPx)>0))throw Error('色・球径・再投影の設定範囲を確認してください。');
    const run=mode==='range'?selectedRun():null;
    if(mode==='range'&&!run)throw Error('再解析する試行を選択してください。');
    const src=run?[number(run.start),number(run.end)]:[number(s.p.trackFrom),number(s.p.trackTo)];
    const bDuration=m[1].duration*mediaScale(1),aDuration=m[0].duration*mediaScale(0);
    const low=Math.max(0,-sync.offset/sync.rate),high=Math.min(aDuration,(bDuration-sync.offset)/sync.rate);
    const start=Math.max(low,finite(src[0])?src[0]:low),end=Math.min(high,finite(src[1])?src[1]:high);
    if(!(end>start))throw Error('カメラの重複範囲に有効な解析区間がありません。');
    const full=mode!=='fast', short=mode==='range';
    if(short&&s.raw.some(x=>x.length)&&s.recordDt?.some((x,i)=>finite(x)&&Math.abs(x-mediaDt(i))>1e-6)) throw Error('区間の再解析には通常のフレーム解析データが必要です。');
    const raw=[],quality=[],dts=[];
    const started=performance.now();
    for(let i=0;i<2;i++){
      const sc=mediaScale(i), interval=i?[start*sync.rate+sync.offset,end*sync.rate+sync.offset]:[start,end];
      const useSmall=s.p.mode==='double'||s.p.mode==='pair';
      const colors=[s.colors[i].L,useSmall?s.colors[i].S:null];
      if(!colors[0]||useSmall&&!colors[1])throw Error('カメラ'+cameraNames[i]+'で必要な球の色を選択してください。');
      const stride=full?1:Math.max(1,Math.round(1/(Math.max(.0001,mediaDt(i))*45)));
      const padding=i?mediaDt(i)*1.6:0;
      dts[i]=mediaDt(i)*stride;
      $('progress-text').textContent='カメラ'+cameraNames[i]+'を処理しています…';
      message('カメラ'+cameraNames[i]+'の動画を解析中。追跡タブで一時停止・中止できます。');
      const out=await work(i,'track',{from:Math.max(0,(interval[0]-padding)/sc),to:Math.min(m[i].duration,(interval[1]+padding)/sc),stride,
        roi:s.trackRoi[i],width:full?config.width:480,settings:{...config,colors}},v=>{
        const fraction=(i+v.submitted/v.total)/2;
        $('progress').value=Math.min(99,Math.round(fraction*100));
        const spent=(performance.now()-started)/1000;
        $('progress-text').textContent='カメラ'+cameraNames[i]+' · '+v.decoded+' / '+v.target+' フレーム取得 · 残りの目安 '+(fraction>.03?f(spent*(1-fraction)/fraction,0)+' 秒':'計算中');
      });
      raw[i]=out.points.map(q=>{
        const t=q.t*sc, copy={...q,t};
        if(full&&s.raw[i].length&&!q.decodeMissing)for(const b of balls){
          const edit=matchingCorrection(i,t,b);if(edit)copy[b]=edit.to;
        }
        return copy;
      });
      quality[i]={...out.summary,fast:!full,from:interval[0],to:interval[1],name:m[i].name};
    }
    $('progress-text').textContent='両カメラの座標から三次元位置を復元しています…';
    if(full){
      const merged=raw.map((series,i)=>{
        if(!short||!s.raw[i].length)return series;
        const a=series[0]?.t,b=series.at(-1)?.t;
        return [...s.raw[i].filter(r=>r.t<a-1e-7||r.t>b+1e-7),...series].sort((x,y)=>x.t-y.t);
      });
      const computed=await work(0,'reconstruct',[...merged,s.cal,s.sync,Math.max(.006,1.55*dts[1]),config.errorPx]);
      if(active?.cancelled)throw Error('解析を中止しました。');
      s.raw=merged;s.quality=quality;s.recordDt=dts;rows=computed;changed();
      renderFields();
      if(!s.runs.length)updateRuns(inferredIntervals(rows));
    }else{
      const computed=await work(0,'reconstruct',[...raw,s.cal,s.sync,Math.max(.006,1.55*dts[1]),config.errorPx]);
      if(active?.cancelled)throw Error('解析を中止しました。');
      scratchRows=computed;fastQuality=quality;updateRuns(inferredIntervals(scratchRows));
    }
    $('progress').value=100;
    $('progress-text').textContent=full?'追跡と三次元復元が完了しました。':'区間探索が完了しました。候補を確認し、全範囲または試行ごとに解析できます。';
    message($('progress-text').textContent);renderTracking();renderRuns();[0,1].forEach(refreshCamera);
  });
}
bind('scan','click',()=>runTracking('fast'));
bind('track-all','click',()=>runTracking('full'));
bind('track-range','click',()=>runTracking('range'));
bind('detect','click',()=>{
  const source=rows.length?rows:scratchRows;
  if(!source?.length)throw Error('先に動画を解析してください。');
  const found=inferredIntervals(source);
  updateRuns(found);
  message('落下・跳ね返り候補 '+found.length+' 件。範囲と衝突時刻を映像で確認してください。',!found.length);
});
function newRun(a,b){return {id:crypto.randomUUID(),start:a,end:b,floor:null,pair:null,post:null,floorOK:false,pairOK:false,postOK:false,separate:false,reason:''};}
bind('add-run','click',()=>{
  const start=number(s.p.trackFrom),end=number(s.p.trackTo);
  const r=newRun(finite(start)?start:rows[0]?.t??0,finite(end)?end:rows.at(-1)?.t??1);
  if(!(number(r.end)>number(r.start)))throw Error('試行の終了時刻が開始より後になるように設定してください。');
  s.runs.push(r);s.runIndex=s.runs.length-1;changed();renderRuns();
});
function eventClear(r){
  for(const key of ['floor','pair','post'])if(finite(number(r[key]))&&(number(r[key])<number(r.start)||number(r[key])>number(r.end))){r[key]=null;r[key+'OK']=false;}
  if(!r.floorOK||!r.pairOK)r.separate=false;
  return r;
}
bind('split-run','click',()=>{
  const r=selectedRun();if(!r)throw Error('分割する試行を選択してください。');
  const a=number(r.start),b=number(r.end),mid=(a+b)/2;
  if(!(b>a))throw Error('試行の時刻を確認してください。');
  s.runs.splice(s.runIndex,1,eventClear({...r,end:mid}),eventClear({...r,id:crypto.randomUUID(),start:mid}));
  changed();renderRuns();
});
bind('merge-run','click',()=>{
  const r=selectedRun(),next=s.runs[s.runIndex+1];
  if(!r||!next)throw Error('統合する試行とその次の試行を登録してください。');
  if((r.reason||next.reason)&&!confirm('両試行の除外理由を保持したまま統合しますか？'))return;
  s.runs.splice(s.runIndex,2,eventClear({...r,end:Math.max(number(r.end),number(next.end)),start:Math.min(number(r.start),number(next.start)),reason:[r.reason,next.reason].filter(Boolean).join(' / ')}));
  changed();renderRuns();
});
function renderRuns(){
  const body=s.runs.map((r,i)=>{
    const choose=ce('button','試行 '+(i+1));
    choose.addEventListener('click',()=>{s.runIndex=i;changed();renderRuns();});
    const input=(key,title,type='number')=>{
      const el=ce('input');el.type=type;el.step='any';
      if(type==='checkbox')el.checked=!!r[key];else el.value=r[key]??'';
      el.setAttribute('aria-label','試行 '+(i+1)+' '+title);
      el.addEventListener('input',()=>{
        r[key]=type==='checkbox'?el.checked:el.value;
        if(['floor','pair','post'].includes(key)){
          r[key+'OK']=false;const check=el.parentElement.nextElementSibling?.querySelector('input');if(check)check.checked=false;
        }
        changed();
      });
      return el;
    };
    const del=ce('button','区間を削除');del.addEventListener('click',()=>{
      if(!confirm('解析区間の指定を削除しますか？ 動画から取得した座標は保持されます。'))return;
      s.runs.splice(i,1);s.runIndex=Math.max(0,Math.min(s.runIndex,s.runs.length-1));changed();renderRuns();
    });
    const row=[choose,input('start','開始'),input('end','終了'),input('floor','床衝突'),input('floorOK','床衝突を確認','checkbox'),
      input('pair','二球衝突'),input('pairOK','二球衝突を確認','checkbox'),input('post','飛出基準'),input('postOK','飛出基準を確認','checkbox'),
      input('separate','独立した衝突を確認','checkbox'),input('reason','除外理由','text'),del];
    row.selected=i===s.runIndex;return row;
  });
  table('runs',['選択','開始','終了','床衝突','確認','二球衝突','確認','飛出基準','確認','個別衝突を確認','除外理由','操作'],body);
  const previous=$('run-count');if(previous)previous.remove();
  const count=ce('p','登録 '+s.runs.length+' 試行 / 予定 '+(s.p.planned||'—')+' · 選択 '+(s.runs.length?s.runIndex+1:'—'));
  count.id='run-count';count.className='muted';$('run-buttons').after(count);
  selectOptions($('report-run'),s.runs.length?s.runs.map((r,i)=>[i,'試行 '+(i+1)+(r.reason?.trim()?' · 除外':'')]):[['','試行なし']],s.runs.length?s.runIndex:'');
}
const independent={type:'e1',method:'floor-v'};
const methodList=[['floor-v','床衝突 · 速度比'],['floor-h','床衝突 · 高さ比'],['pair','二球衝突 · 法線相対速度'],['entered','別装置で測った係数を入力']];
function measurements(){
  return [...new Map([...loadedProjects.flatMap(x=>x.memories||[]),...s.memories].map(x=>[x.id,x])).values()];
}
function renderCoefficients(){
  $('coeff-fields').replaceChildren();
  for(const key of ['e1','e2']){
    const card=ce('article');card.className='card';card.append(ce('h2',key==='e1'?'e₁ · 床と大球':'e₂ · 大球と小球'));
    const stage=ce('div');stage.className='fields';
    for(const [k,t,type,opts] of [[key,'係数','number'],[key+'Source','取得方法','select',{values:sourceOptions}],['u'+key,'標準不確かさ','number'],[key+'N','測定回数','number'],[key+'SD','標本標準偏差','number'],[key+'Speed','衝突速度 (m/s)','number'],[key+'Method','測定法・条件','text',{wide:true}]]){
      stage.append(field(k,t,type,opts||{},s.p,()=>{changed();}));
    }
    card.append(stage);$('coeff-fields').append(card);
  }
  fields('measure-fields',[
    ['type','測定対象','select',{values:[['e1','e₁ 床–大球'],['e2','e₂ 大球–小球']]}],
    ['method','測定法','select',{values:methodList}],['before','鉛直・法線の接近速度 (m/s、負)','number'],
    ['after','鉛直・法線の離反速度 (m/s、正)','number'],['drop','落下距離 (mm)','number'],['rise','跳ね返り距離 (mm)','number'],['entered','別装置・動画の係数','number'],
    ['unc','標準不確かさ','number'],['speed','衝突速度 (m/s)','number'],['group','反復測定の同一条件名'],['conditions','測定条件・温度・出典','text',{wide:true}]
  ],independent,()=>{});
  const rec=measurements();
  const groups=[...new Set(rec.map(r=>JSON.stringify([r.type,r.method,r.group])))];
  selectOptions($('measure-group'),groups.length?groups.map(id=>{const [t,m,g]=JSON.parse(id);return [id,t+' · '+(methodList.find(x=>x[0]===m)?.[1]||m)+' · '+g];}):[['','保存した測定なし']]);
  table('measure-history',['測定対象','測定法','条件名','測定値','不確かさ','衝突速度','測定条件・出典'],rec.map(r=>[r.type,methodList.find(x=>x[0]===r.method)?.[1],r.group,f(r.value,5),f(r.unc,5),fmt(r.speed,'m/s'),r.conditions]));
}
function coefficient(){
  const x=independent;
  if((x.method.startsWith('floor')&&x.type!=='e1')||(x.method==='pair'&&x.type!=='e2'))throw Error('測定対象と測定法の組み合わせを確認してください。');
  const before=number(x.before),after=number(x.after);
  const value=x.method==='floor-h'?eHeight(mm(x.drop),mm(x.rise)):x.method==='entered'?number(x.entered):x.method==='pair'?ePair([0,0,0],[0,0,before],[0,0,0],[0,0,after],[0,0,1]):eFloor(before,after);
  if(!finite(value)||value<0)throw Error('反発係数を計算できません。速度の符号と高さを確認してください。');
  return value;
}
bind('measure-compute','click',()=>{$('measure-result').textContent='計算値 '+f(coefficient(),6);});
bind('measure-save','click',()=>{
  const x=independent, value=coefficient();
  if(!x.group?.trim()||!x.conditions?.trim())throw Error('反復条件名と独立した測定の出典を記録してください。');
  if(x.fromProject&&x.fromProject===s.id&&s.p.mode==='double')throw Error('重ね落とし試行は独立測定の履歴に登録できません。');
  if(finite(number(x.unc))&&number(x.unc)<0)throw Error('標準不確かさは0以上です。');
  const speed=number(x.speed);s.memories.push({...x,value,id:crypto.randomUUID(),unc:number(x.unc),speed:finite(speed)?speed:Math.abs(number(x.before)),date:new Date().toISOString()});
  changed();renderCoefficients();$('measure-result').textContent='独立測定を登録しました。';
});
bind('measure-from-run','click',()=>{
  const run=selectedRun(), result=run?resultFor(run):null;
  if(!result||!['floor','pair'].includes(s.p.mode))throw Error('独立した単球–床実験か二球衝突実験を選択してください。');
  const value=s.p.mode==='floor'?result.e1:result.e2;
  if(!finite(value))throw Error('選択試行では反発係数を分離測定できません。');
  Object.assign(independent,{type:s.p.mode==='floor'?'e1':'e2',method:'entered',entered:String(value),fromProject:s.id,conditions:s.p.name+' · 試行 '+(s.runIndex+1),speed:finite(result.values.fall)?String(result.values.fall):''});
  renderCoefficients();$('measure-result').textContent='独立実験の速度測定値を入力しました。'+(finite(result.eH)?' 高さ比の比較値 '+f(result.eH,5)+'。':'');
});
bind('use-measurement','click',()=>{
  if(!$('measure-group').value)throw Error('読み込む測定グループを選択してください。');
  const [key,method,name]=JSON.parse($('measure-group').value);
  const records=measurements().filter(x=>x.type===key&&x.group===name&&x.method===method);
  if(records.some(r=>r.fromProject===s.id))throw Error('現在のプロジェクトの測定は、同じプロジェクトの独立予測には使えません。別の実験を開いてください。');
  const st=stats(records.map(r=>r.value)),uf=records.every(r=>finite(r.unc))?norm(records.map(r=>r.unc))/st.n:null;
  const u=finite(uf)?Math.hypot(uf,st.n>1?st.sd/Math.sqrt(st.n):0):null;
  s.p[key]=String(st.mean);s.p[key+'Source']='independent';s.p['u'+key]=finite(u)?String(u):'';
  s.p[key+'N']=String(st.n);s.p[key+'SD']=finite(st.sd)?String(st.sd):'';s.p[key+'Method']=name+' / '+(methodList.find(x=>x[0]===method)?.[1]||method)+' / '+[...new Set(records.map(x=>x.conditions))].join(' / ');
  s.p[key+'History']=records.map(r=>r.id);s.p[key+'Speed']=stats(records.map(r=>r.speed)).mean??'';
  changed();renderCoefficients();message(key+' に '+st.n+' 回の平均値を適用しました。');
});
function resultFor(run){
  if(!run)return emptyResult();
  if(!estimateCache.has(run)){
    estimateCache.set(run,measureRun(rows,run,s.p,s.sync,actualDt()||0));
  }
  return estimateCache.get(run);
}
function pxValidation(){
  return stats((s.validation||[]).map(x=>x.error));
}
function renderTheoryFields(){
  fields('theory-fields',[
    ['M','大球質量 (g)','number'],['m','小球質量 (g)','number'],['h','落下距離 (mm)','number'],['g','重力加速度 (m/s²)','number'],['uM','大球質量 u (g)','number'],['um','小球質量 u (g)','number'],['uh','落下距離 u (mm)','number']
  ],s.p,()=>{changed();renderTheory();});
}
function displayTheoryRow(metric,name,unit,result){
  return [name+' ('+unit+')',fmt(result.a?.[metric]),fmt(result.b?.[metric])];
}
function renderTheory(){
  const result=prediction(s.p), selected=resultFor(selectedRun());
  const actual=finite(selected.values.fall)?prediction(s.p,selected.values.fall):null;
  const parent=$('theory-result');parent.replaceChildren();
  if(!result.a){readout('theory-result','大球と小球の正の質量、落下距離、重力加速度を入力してください。','warn');return;}
  const tab=ce('table');tab.id='predictions';const wrap=ce('div');wrap.className='table-wrap';wrap.append(tab);parent.append(wrap);
  table('predictions',['項目','完全弾性 A','反発係数 B','A · 実測落下速度条件','B · 実測落下速度条件'],metrics.map(([key,name,unit])=>[...displayTheoryRow(key,name,unit,result),fmt(actual?.a?.[key]),fmt(actual?.b?.[key])]));
  if(!result.b) readout('theory-result','モデルBには e₁ と e₂ の事前測定値または入力基準値が必要です。','warn');
  else if(result.allowed)readout('theory-result','独立測定として登録された反発係数を使用しています。');
  else readout('theory-result','入力基準値を含む参考予測です。独立した予測精度の検証には両係数の測定出典を確認してください。');
}
function renderFitFields(){
  fields('fit-fields',[
    ['window','衝突前後のフィット窓 (ms)','number'],['guard','衝突前後の除外幅 (ms)','number'],
    ['freeStart','自由落下検証 開始 (撮影秒)','number'],['freeEnd','自由落下検証 終了 (撮影秒)','number'],
    ['heightRef','定規による上昇距離 (mm)','number']
  ],s.p,()=>{changed();renderAnalysis();});
}
function derivedData(result){
  const run=selectedRun(), eventTimes=run?[run.floorOK?number(run.floor):NaN,run.pairOK?number(run.pair):NaN,run.postOK?number(run.post):NaN].filter(finite):[];
  const guard=Math.max(number(s.p.guard)/1000,actualDt()||.001);
  if(!eventTimes.length&&s.p.mode!=='free')return result.data.map(x=>({...x,break:true}));
  return result.data.map(r=>({...r,break:eventTimes.some(t=>Math.abs(r.t-t)<=guard)}));
}
function seriesData(result,key,kind){
  const data=derivedData(result), mass=kg(s.p[key==='L'?'M':'m']),g=number(s.p.g);
  return data.map((r,i)=>{
    let y=null;
    if(r[key]?.good){
      const coords=r[key].xyz;
      if(['x','y','z'].includes(kind)) y=coords['xyz'.indexOf(kind)];
      else if(kind==='pe'&&mass>0&&g>0)y=mass*g*coords[2];
      else {
        const q=kinematic(data,i,key);
        if(q){
          if(kind==='speed')y=norm(q.v);
          else if(kind==='vz')y=q.v[2];
          else if(kind==='az')y=q.a[2];
          else if(kind==='momentum'&&mass>0)y=mass*q.v[2];
          else if((kind==='ke'||kind==='total')&&mass>0&&g>0)y=mass*norm(q.v)**2/2+(kind==='total'?mass*g*coords[2]:0);
        }
      }
    }
    const breakLine=i>0&&r.t-data[i-1].t>Math.max(.02,2.6*(actualDt()||.02));
    if(breakLine)y=null;
    return {x:r.t,y};
  });
}
function modelPath(result,metric='z'){
  const pred=prediction(s.p), g=number(s.p.g),base=result.smallAfter?.xyz;
  if(metric!=='z'||!base||!(pred.b?.small>0)||!(g>0)||!finite(result.postTime))return [];
  const duration=2*pred.b.small/g;
  return Array.from({length:101},(_,i)=>{
    const t=duration*i/100;
    return {t:t+result.postTime,xyz:[base[0],base[1],base[2]+pred.b.small*t-.5*g*t*t]};
  });
}
function renderOrbit(){
  const run=selectedRun(),result=resultFor(run);
  const data=$('overlay').checked?rows:result.data;
  const tracks=balls.map((k,i)=>({points:data.map(r=>r[k]?.good?{xyz:r[k].xyz,t:r.t}:null),color:i?'#cb5d2e':'#008976'}));
  if($('theory-overlay').checked)tracks.push({points:modelPath(result),color:'#7644a5',ghost:true});
  orbit($('orbit'),tracks,{projection:$('projection').value,zoom:number($('zoom').value),yaw:orbitYaw,pitch:orbitPitch,time:clock});
  $('time-label').textContent=fmt(clock,'s',4);
}
function renderAnalysis(){
  const run=selectedRun(),r=resultFor(run),scrub=$('scrub'),kind=$('series-kind').value;
  if(run&&finite(number(run.start))&&number(run.end)>number(run.start)){
    scrub.min=run.start;scrub.max=run.end;
    clock=Math.max(number(run.start),Math.min(number(run.end),clock));scrub.value=clock;
  }
  const units={z:'高さ (m)',x:'X (m)',y:'Y (m)',speed:'速さ (m/s)',vz:'鉛直速度 (m/s)',az:'鉛直加速度 (m/s²)',ke:'運動エネルギー (J)',pe:'位置エネルギー (J)',total:'力学的エネルギー (J)',momentum:'鉛直運動量 (kg m/s)'};
  const series=balls.map((b,i)=>({label:i?'小球':'大球',points:seriesData(r,b,kind),color:i?'#cb5d2e':'#008976'}));
  if(kind==='z'&&$('theory-overlay').checked)series.push({label:'小球 理論B',points:modelPath(r).map(p=>({x:p.t,y:p.xyz[2]})),color:'#7644a5'});
  graph($('series'),series,units[kind]);
  renderOrbit();
  $('analysis-result').replaceChildren();
  if(!run||!r.data.length){readout('analysis-result','動画追跡後に、確認する試行区間を登録してください。');return;}
  readout('analysis-result','試行 '+(s.runIndex+1)+' · 有効座標 '+r.good+' · 補間 '+r.interpolated+' · 手動修正を使用 '+r.manual+' · 再投影RMS '+fmt(r.repro,'px'));
  readout('analysis-result','大球 衝突前 v = '+(r.floorBefore?.v.map(x=>f(x)).join(', ')||'—')+' m/s · 大球 衝突後 v = '+(r.bigAfter?.v.map(x=>f(x)).join(', ')||'—')+' m/s · 小球 飛出 v = '+(r.smallAfter?.v.map(x=>f(x)).join(', ')||'—')+' m/s');
  readout('analysis-result','小球 飛出角 '+fmt(r.angle,'°')+' · 冒頭から頂点までの水平移動 '+fmt(r.displacement,'m')+' · 自由落下の鉛直 −a_z '+fmt(r.fitG,'m/s²')+' · 設定値との差 '+fmt(finite(r.fitG)?r.fitG-number(s.p.g):null,'m/s²')+'.');
  const h=mm(s.p.heightRef);
  if(finite(h))readout('analysis-result','独立した上昇距離 '+fmt(h,'m')+' · 動画測定との差（動画 − 定規） '+fmt(finite(r.values.rise)?r.values.rise-h:null,'m'));
  readout('analysis-result','e₁ 速度法 '+f(r.e1,5)+' · e₁ 高さ法（単球） '+f(r.eH,5)+' · e₂ 法線速度法 '+f(r.e2,5)+(r.enoughSeparation?'':' · 個別衝突の分離条件は未確認。'));
  if(!r.validPost||!finite(r.values.small)&&s.p.mode==='double')readout('analysis-result','飛出基準時刻の確認と、直後の十分な連続フレームが必要です。','warn');
}
bind('scrub','input',e=>{clock=number(e.target.value);renderOrbit();});
for(const id of ['projection','zoom','overlay'])bind(id,'input',renderOrbit);
for(const id of ['theory-overlay','series-kind'])bind(id,'input',renderAnalysis);
bind('series-png','click',()=>png('series','時系列'));
let drag;
$('orbit').classList.add('thumb-mover');
bind('orbit','pointerdown',e=>{
  drag=[e.clientX,e.clientY];e.target.setPointerCapture(e.pointerId);
});
bind('orbit','pointermove',e=>{
  if(!drag)return;
  orbitYaw+=(e.clientX-drag[0])/135;orbitPitch=Math.max(-1.5,Math.min(1.5,orbitPitch+(e.clientY-drag[1])/135));drag=[e.clientX,e.clientY];renderOrbit();
});
for(const ev of ['pointerup','pointercancel'])bind('orbit',ev,()=>{drag=null;});
function stopPlay(){if(playing){cancelAnimationFrame(playing);playing=null;$('play').textContent='スロー再生';}}
bind('play','click',()=>{
  if(playing){stopPlay();return;}
  const run=selectedRun();if(!run)throw Error('再生する試行を選択してください。');
  let stamp=null;const end=number(run.end);
  if(clock>=end)clock=number(run.start);
  $('play').textContent='停止';
  const step=now=>{
    if(stamp!==null)clock=Math.min(end,clock+(now-stamp)*.00025);
    stamp=now;$('scrub').value=clock;renderOrbit();
    if(clock<end)playing=requestAnimationFrame(step);else stopPlay();
  };
  playing=requestAnimationFrame(step);
});
bind('sync-preview','click',async()=>{
  if(!s.sync)throw Error('先に同期してください。');
  await showFrame(0,clock);await showFrame(1,clock*s.sync.rate+s.sync.offset);
  location.hash='tracking';
});
function metricInfo(key){return metrics.find(m=>m[0]===key)||[key,key==='e1'?'床–大球の反発係数':'二球間の反発係数','',.001];}
function compareFor(project,result,basis,key,reference){
  if(project.p.mode!=='double')return {measured:result.values[key],u:result.partialU[key],rA:{},rB:{}};
  return comparable(project.p,result,basis,key,reference);
}
function restitutionFor(p,r,key){
  const measured=r[key], baseline=number(p[key]);
  const known=finite(baseline)&&baseline>=0&&['independent','baseline'].includes(p[key+'Source']);
  return {measured,t:known?baseline:null,b:known?baseline:null,uB:known?number(p['u'+key]):null,...residual(measured,known?baseline:null,.001)};
}
function addKpis(data){
  const root=$('report-kpis');
  root.replaceChildren(...data.map(([a,b])=>{const el=ce('div');el.className='metric';el.append(ce('span',a),ce('strong',b));return el;}));
}
function inferredE2(r){
  const v=r.values.fall, small=r.values.small, M=number(s.p.M),m=number(s.p.m),e1=number(s.p.e1);
  if(!(v>0&&finite(small)&&M>0&&m>0&&e1>=0)||!['baseline','independent'].includes(s.p.e1Source))return null;
  return ((small/v*(M+m)+m)/M-e1)/(1+e1);
}
const heightColumns=[
  ['initialL','落下前・大球 (mm)'],['initialS','落下前・小球 (mm)'],['drop','大球の落下距離 (mm)'],
  ['peakL','大球の最初の頂点 (mm)'],['peakS','小球の最初の頂点 (mm)'],
  ['modelA','小球頂点 モデルA (mm)'],['modelB','小球頂点 モデルB (mm)'],
  ['delta','小球頂点 実測−B (mm)'],['e1','単球 e₁ (高さ比)'],['e2Estimate','二球 e₂ (モデル逆算)']
];
const heightInMM=new Set(heightColumns.slice(0,8).map(x=>x[0]));
function heightRows(){
  return s.runs.map((run,i)=>{
    const h=resultFor(run).heights||{},delta=finite(h.peakS)&&finite(h.modelB)?h.peakS-h.modelB:null;
    return {run,i:i+1,h:{...h,delta}};
  });
}
function heightValue(h,key){
  if(!finite(h[key]))return null;
  return heightInMM.has(key)?h[key]*1000:h[key];
}
function renderHeights(){
  const list=heightRows(),valid=list.filter(q=>!q.run.reason?.trim()), double=s.p.mode==='double';
  const keys=double?heightColumns.filter(([k])=>k!=='e1'):heightColumns.filter(([k])=>['initialL','drop','peakL','e1'].includes(k));
  const stat=key=>{
    const r=stats(valid.map(q=>heightValue(q.h,key)));
    return r.n?f(r.mean,heightInMM.has(key)?2:4)+(heightInMM.has(key)?' mm':'')+'（'+r.n+'回）':'—';
  };
  $('heights-summary').replaceChildren();
  readout('heights-summary','大球の落下距離 平均 '+stat('drop')+' · 大球の頂点 平均 '+stat('peakL')+(double?' · 小球の頂点 平均 '+stat('peakS'):' · e₁ 平均 '+stat('e1')));
  const validHeight=valid.filter(q=>finite(q.h.initialL)&&finite(q.h.peakL)&&(!double||finite(q.h.initialS)&&finite(q.h.peakS))).length;
  readout('heights-summary','全高さが揃った試行 '+validHeight+' / '+list.length+' 回 · 欠測や誤認識は座標、範囲、頂点を確認してください。');
  table('heights-table',['試行',...keys.map(x=>x[1]),'品質・除外理由'],list.map(({run,i,h})=>[
    i,...keys.map(([k])=>f(heightValue(h,k),heightInMM.has(k)?2:4)),[...(h.notes||[]),run.reason].filter(Boolean).join(' / ')||'–'
  ]));
}
bind('heights-csv','click',()=>{
  const list=heightRows();
  if(!list.length)throw Error('解析区間を登録してください。');
  dlCSV('高さ測定',[['run','start_s','end_s',...heightColumns.map(x=>x[1]),'quality','exclusion_reason'],
    ...list.map(({run,i,h})=>[i,run.start,run.end,...heightColumns.map(([k])=>heightValue(h,k)),h.notes?.join(' / '),run.reason])]);
});
function renderReport(){
  renderHeights();
  const basis=$('speed-basis').value,ref=$('compare-model').value,metric=$('report-metric').value;
  const activeRun=selectedRun(),r=resultFor(activeRun);
  const eligible=s.runs.filter(run=>!run.reason?.trim()).map(run=>resultFor(run));
  const primary=s.p.mode==='floor'?'large':s.p.mode==='free'?'fall':'small';
  const valid=eligible.filter(q=>s.p.mode==='free'?finite(q.fitG):finite(q.values[primary])).length;
  const validation=pxValidation();
  const ckey=k=>{const v=number(s.p[k]);return finite(v)?f(v,5)+' · '+sourceName(s.p[k+'Source']):'未入力';};
  const guide=s.p.guide==='その他'?(s.p.guideOther||s.p.guide):s.p.guide;
  addKpis([
    ['実験・ガイド',(s.p.name||'実験')+' / '+guide],
    ['質量 大球 / 小球',fmt(number(s.p.M),'g')+' / '+fmt(number(s.p.m),'g')],
    ['落下距離',fmt(number(s.p.h),'mm')],
    ['e₁ 床–大球',ckey('e1')],['e₂ 二球間',ckey('e2')],
    [s.p.mode==='free'?'加速度の有効試行':'衝突後速度の有効試行',valid+' / '+s.runs.length+' 回'],
    ['独立検証 RMS',fmt(finite(validation.rmse)?1000*validation.rmse:null,'mm',2)],
    ['再投影 RMS（選択試行）',fmt(r.repro,'px',2)]
  ]);
  const grid=metrics.map(([key,name,unit])=>{
    const q=compareFor(s,r,basis,key,ref);
    const u=[q.uA,q.uB,q.u].map(x=>f(x,5)).join(' / ');
    return [name+' ('+unit+')',f(q.a,5),f(q.b,5),f(q.measured,5),f(q.delta,5),fmt(q.rate,'%',2),fmt(q.absoluteRate,'%',2),u];
  });
  table('comparison',['測定項目','完全弾性 A','反発係数 B','実測 C','符号付き差','符号付き誤差率','絶対誤差率','標準不確かさ A / B / C*'],grid);
  $('evaluation').replaceChildren();
  readout('evaluation','差は実測 − モデル'+ref.toUpperCase()+'。分母が測定項目の表示しきい値以下の場合、誤差率欄は空欄です。');
  if(activeRun?.reason?.trim())readout('evaluation','選択試行を統計から除外 · '+activeRun.reason,'warn');
  if(r.good)readout('evaluation','採用座標 '+r.good+' · 時刻補間 '+r.interpolated+' · 手動修正 '+r.manual+' · 欠損・低品質 '+fmt(r.gapRate*100,'%',1)+' · この時刻の同期量子化成分 '+fmt(finite(r.timeUncertainty)?r.timeUncertainty*1000:null,'ms',2));
  if(s.p.mode==='double'){
    const q=compareFor(s,r,basis,'small',ref);
    if(finite(q.delta))readout('evaluation','小球の鉛直飛出速度はモデル'+ref.toUpperCase()+'より '+fmt(Math.abs(q.delta),'m/s',4)+(q.delta>0?' 高い。':q.delta<0?' 低い。':' の差でした。'));
    else readout('evaluation','小球の飛出速度の比較には、入力した物理条件と、衝突後の有効なフレームが必要です。','warn');
    const pair=eligible.map(q=>compareFor(s,q,basis,'small','b')).filter(q=>finite(q.rA.delta)&&finite(q.rB.delta));
    if(pair.length){
      const a=stats(pair.map(q=>q.rA.delta)).mae,b=stats(pair.map(q=>q.rB.delta)).mae;
      const relation=Math.abs(a-b)<1e-6?'同程度でした。':b<a?'モデルBの平均絶対誤差が小さくなりました。':'モデルAの平均絶対誤差が小さくなりました。';
      readout('evaluation','同じ '+pair.length+' 試行の平均絶対誤差（飛出速度） A '+fmt(a,'m/s',4)+'、B '+fmt(b,'m/s',4)+'。'+relation+(pair.every(q=>q.allowed)?'':' モデルBは入力基準値を含む参考比較です。'));
    }
    const uTheory=ref==='a'?q.uA:q.uB;
    if(basis==='height'&&finite(q.delta)&&finite(uTheory)&&finite(q.u)){
      const band=Math.hypot(uTheory,q.u);
      readout('evaluation','既知の成分だけを合成した暫定の 1u は '+fmt(band,'m/s',4)+'。小球の飛出速度差は '+(Math.abs(q.delta)<=band?'この範囲内です。':'この範囲外です。')+' 測定系全体の一致判定は保留です。');
    }
  }
  readout('evaluation','* Cはフィット残差と評価可能な時刻成分の部分不確かさです。校正・検出・ブラーなどの系統成分は別途検証が必要です。実測落下速度を使う比較では理論側と実測側に共通のデータが含まれます。','warn');
  if(!validation.n)readout('evaluation','独立検証点のデータがありません。既知点の三次元誤差を測定してください。','warn');
  readout('evaluation','反発係数の事前測定・入力基準 e₁ '+f(number(s.p.e1),5)+'、e₂ '+f(number(s.p.e2),5)+' · 直接測定 e₁ '+f(r.e1,5)+'、e₂ '+f(r.e2,5)+' · 単球高さ比 e₁ '+f(r.eH,5));
  if(s.p.e1Method||s.p.e2Method)readout('evaluation','反発係数の測定出典 · e₁ '+(s.p.e1Method||'未記録')+' · e₂ '+(s.p.e2Method||'未記録'));
  const inverse=s.p.mode==='double'?inferredE2(r):null;
  if(finite(inverse))readout('evaluation','モデル適合（参考） · e₂の逆算 '+f(inverse,5)+' · 事前のe₁と今回の速度を用いた値です。'+(inverse<0||inverse>1?' 受動的な一次元衝突の通常範囲外です。':''));
  reportCharts(metric,basis,ref);
}
function reportCharts(metric,basis,ref){
  const type=$('report-chart').value, isE=metric==='e1'||metric==='e2';
  const admissible=s.runs.map((run,i)=>({run,i:i+1,point:isE?restitutionFor(s.p,resultFor(run),metric):compareFor(s,resultFor(run),basis,metric,ref)})).filter(o=>!o.run.reason?.trim());
  const [,label,unit]=metricInfo(metric);
  const points=(key,u)=>admissible.map(({i,point})=>({x:i,y:point[key],u:u?point[u]:null}));
  const series=type==='bars'?(isE?[
    {label:'事前測定・入力基準',points:points('b','uB')},{label:'直接測定',points:points('measured'),color:'#008c7c'}
  ]:[
    {label:'モデルA',points:points('a','uA')},{label:'モデルB',points:points('b','uB')},{label:'実測',points:points('measured','u')}
  ]):[{label:type==='delta'?'符号付き残差':'符号付き相対誤差率',points:points(type==='delta'?'delta':'rate')}];
  graph($('report-graph'),series,type==='rate'?'誤差率 (%)':label+(unit?' ('+unit+')':''),type==='bars'?'bars':'line','試行番号');
  const summarize=(list)=>{const {n,mean,median,sd,variance,min,max,mae,rmse}=stats(list);return [n,f(mean,5),f(median,5),f(sd,5),f(variance,5),f(min,5),f(max,5),f(mae,5),f(rmse,5)];};
  table('statistics',['系列','有効 n','平均','中央値','標本SD','分散','最小','最大','平均絶対値','RMS'],[
    ['測定',...summarize(admissible.map(o=>o.point.measured))],
    ['残差',...summarize(admissible.map(o=>o.point.delta))],
    ['相対誤差率 (%)',...summarize(admissible.map(o=>o.point.rate))]
  ]);
}
bind('report-run','input',e=>{s.runIndex=number(e.target.value)||0;changed();renderRuns();renderReport();});
for(const id of ['report-metric','report-chart','compare-model','speed-basis'])bind(id,'input',renderReport);
bind('report-png','click',()=>png('report-graph','比較グラフ'));
bind('condition-stats','click',async()=>{
  const list=[...(await getProjects()).filter(q=>q.id!==s.id),s], data=new Map();
  for(const q of list){
    if(q.p.mode!=='double'||!q.cal||!q.sync||!q.raw[0].length||!q.raw[1].length)continue;
    const guide=q.p.guide==='その他'?(q.p.guideOther||q.p.guide):q.p.guide;
    const group=data.get(guide)||{n:0,a:[],b:[],rates:[],independent:0};
    data.set(guide,group);
    const positions=q===s?rows:reconstruct(...q.raw,q.cal,q.sync,Math.max(.006,1.55*(q.recordDt?.[1]||.01)),number(q.p.errorPx));
    for(const run of q.runs){
      if(run.reason?.trim())continue;
      group.n++;
      const a=measureRun(positions,run,q.p,q.sync,q.recordDt?.[0]||0), c=comparable(q.p,a,'height','small','b');
      if(finite(c.rA.delta)&&finite(c.rB.delta)){group.a.push(c.rA.delta);group.b.push(c.rB.delta);if(c.allowed)group.independent++;}
      if(finite(c.rate))group.rates.push(c.rate);
    }
  }
  const values=[...data].map(([k,g])=>[k,g.n,g.b.length,g.independent,f(stats(g.a).mae,4),f(stats(g.b).mae,4),f(stats(g.rates).mean,3),f(stats(g.rates).sd,3)]);
  table('conditions',['ガイド','試行','同一条件比較 n','独立係数 n','A MAE (m/s)','B MAE (m/s)','B 平均誤差率 (%)','B 誤差率SD (%)'],values);
  if(!values.length)message('比較できる保存プロジェクトがありません。');else{
    const note=values.filter(x=>x[2]>0).sort((a,b)=>Number(a[5])-Number(b[5]));
    if(note.length>1)message('小球飛出速度のモデルB平均絶対誤差は '+note.map(x=>x[0]+' '+x[5]+' m/s（'+x[2]+' 試行）').join('、')+'。ガイド以外の条件の差も確認してください。');
  }
});
bind('report-csv','click',()=>{
  const out=[['project','guide','run','start_s','end_s','floor_s','pair_s','post_s','exclusion_reason','basis','reference_model','metric','unit','model_A','model_B','measurement','signed_delta','signed_relative_pct','absolute_pct','u_A','u_B','u_C_partial','e1_input','e1_source','e2_input','e2_source','valid_positions','interpolated_positions','reprojection_rms_px','sync_u_partial_s']];
  const basis=$('speed-basis').value,ref=$('compare-model').value;
  const ranges=s.runs.length?s.runs:[null];
  for(const [i,run] of ranges.entries()){
    const r=resultFor(run);
    for(const [key,,unit] of [...metrics,['e1','','1'],['e2','','1']]){
      const q=key[0]==='e'&&key!=='energy'?restitutionFor(s.p,r,key):compareFor(s,r,basis,key,ref);
      out.push([s.p.name,s.p.guide==='その他'?s.p.guideOther:s.p.guide,run?i+1:null,number(run?.start),number(run?.end),number(run?.floor),number(run?.pair),r.postTime,run?.reason,basis,key==='e1'||key==='e2'?'baseline':ref,key,unit,q.a,q.b,q.measured,q.delta,q.rate,q.absoluteRate,q.uA,q.uB,q.u,number(s.p.e1),s.p.e1Source,number(s.p.e2),s.p.e2Source,r.good,r.interpolated,r.repro,r.timeUncertainty]);
    }
  }
  dlCSV('比較結果',out);
});
bind('trajectory-csv','click',()=>{
  if(!rows.length)throw Error('出力できる三次元座標がありません。');
  const out=[['project','run','camera_A_capture_s','ball','x_m','y_m','z_m','vx_m_s','vy_m_s','vz_m_s','ax_m_s2','ay_m_s2','az_m_s2','position_quality','tracking_score','reprojection_px','ray_angle_deg','manual','time_interpolated','exclusion_reason']];
  const ranges=s.runs.length?s.runs:[{start:rows[0].t,end:rows.at(-1).t}];
  for(const [i,run] of ranges.entries()){
    const data=rows.filter(r=>r.t>=number(run.start)&&r.t<=number(run.end));
    const events=[run.floorOK?number(run.floor):NaN,run.pairOK?number(run.pair):NaN,run.postOK?number(run.post):NaN].filter(finite);
    const guard=Math.max(number(s.p.guard)/1000,actualDt()||.001);
    const kData=data.map(r=>({...r,break:!events.length&&s.p.mode!=='free'||events.some(t=>Math.abs(t-r.t)<=guard)}));
    for(const [j,r] of data.entries())for(const key of balls){
      if((s.p.mode==='floor'||s.p.mode==='free')&&key==='S')continue;
      const p=r[key],d=kinematic(kData,j,key);
      out.push([s.p.name,i+1,r.t,key,...(p?.xyz||[null,null,null]),...(d?.v||[null,null,null]),...(d?.a||[null,null,null]),p?p.good?p.interpolated?'interpolated':'observed':'low_quality':'missing',p?.q,p?.error,p?.angle,!!p?.manual,!!p?.interpolated,run.reason]);
    }
  }
  dlCSV('三次元軌跡',out);
});
async function updateProjects(){
  loadedProjects=await getProjects();
  loadedProjects.sort((a,b)=>(b.saved||'').localeCompare(a.saved||''));
  const items=loadedProjects.map(q=>[q.id,(q.p.name||'実験')+' · '+(q.p.date||'')]);
  selectOptions($('projects'),items.length?items:[['','保存なし']],items.find(x=>x[0]===s.id)?.[0]||items[0]?.[0]);
}
function snapshot(){
  const measurements=s.runs.map(run=>{
    const {data,...r}=resultFor(run);
    return {runId:run.id,...r};
  });
  const included=measurements.filter((_,i)=>!s.runs[i].reason?.trim());
  const comparisons=included.map(r=>metrics.map(([key])=>[key,compareFor(s,r,'height',key,'b')]));
  return {version:'1.0.2',positions3D:rows,measurements,predictions:prediction(s.p),comparisons,
    statistics:Object.fromEntries(metrics.map(([key])=>[key,stats(included.map(r=>r.values[key]))]))};
}
function all(){
  renderFields();renderCoefficients();renderCalFields();renderCalibration();renderSync();renderTrackFields();renderTracking();renderRuns();renderFitFields();renderTheoryFields();
  [0,1].forEach(refreshCamera);displayPage();
}
async function switchTo(project){
  passActive();stopPlay();
  s=project;s.cards??=[null,null];delete s.analysis;files=[null,null];rows=[];cardCandidates=[null,null];viewCache=[null,null];calSourceGeometry.fill(null);
  selectedPoint=-1;scratchRows=null;fastQuality=null;estimateCache.clear();clock=0;
  for(let i=0;i<2;i++){$('movie-'+i).value='';}
  $('conditions').replaceChildren();
  regenerate();all();
  const linked=s.files?.slice();
  delete s.files;
  if(linked)for(const [i,file] of linked.entries())if(file)await openMovie(i,file,true);
  dirty=false;$('save-state').textContent=s.saved?'端末に保存済み':'';
}
bind('save','click',async()=>{
  if(backing)return;
  passActive();backing=true;
  try{
    const saved=new Date().toISOString();
    await saveProject({...s,saved,analysis:snapshot(),files:s.remember?files:undefined},s.saved);
    s.saved=saved;dirty=false;$('save-state').textContent='端末に保存済み';
    await updateProjects();renderCoefficients();message('実験プロジェクトを端末に保存しました。');
    try{await navigator.storage?.persist?.();}catch{}
  }finally{backing=false;}
});
bind('remember-media','change',e=>{s.remember=e.target.checked;changed();});
bind('new-project','click',async()=>{
  if(dirty&&!confirm('保存していない変更があります。新規実験を開きますか？'))return;
  await switchTo(initial());message('新規実験を開きました。');
});
bind('open-project','click',async()=>{
  if(!$('projects').value)throw Error('保存済みプロジェクトがありません。');
  if(dirty&&!confirm('保存していない変更があります。選択した実験を開きますか？'))return;
  const q=await getProject($('projects').value);
  if(!q)throw Error('プロジェクトが見つかりません。');
  await switchTo(q);message('保存した実験を開きました。');
});
bind('backup','click',()=>{
  const out={...s,analysis:snapshot(),files:undefined,remember:false};
  download(fileName('バックアップ','json'),JSON.stringify(out,null,2),'application/json');
});
bind('restore','change',async e=>{
  const file=e.target.files[0];if(!file)return;e.target.value='';
  if(dirty&&!confirm('保存していない変更があります。バックアップを開きますか？'))return;
  const restored=restoreProject(await file.text());
  await switchTo(restored);changed();message('バックアップを開きました。必要に応じて新しい実験として端末に保存してください。');
});
window.addEventListener('hashchange',displayPage);
window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue='';}});
for(let i=0;i<2;i++){
  previewPanels.cal[i]=previewPanel('cal-images',i,'cal');
  previewPanels.track[i]=previewPanel('track-images',i,'track');
}
all();
updateProjects().then(renderCoefficients).catch(e=>message('端末保存を開始できません。 '+e.message,true));
async function offline(){
  if(!('serviceWorker' in navigator)){ $('offline').textContent='オフライン準備不可';return; }
  try{
    await navigator.serviceWorker.register('./sw.js',{scope:'./'});
    const registration=await navigator.serviceWorker.ready;
    const channel=new MessageChannel();
    channel.port1.onmessage=e=>{$('offline').textContent=e.data.ready?'オフライン準備完了':'一部未取得';};
    registration.active.postMessage({type:'cache-check'},[channel.port2]);
  }catch{ $('offline').textContent='オフライン準備失敗'; }
}
offline();
