import {inspectMovie,decoderSupport,decodeMovie} from './media.js';
import {reconstruct} from './core.js';
import {tracker,cardCoverage,cardEdges} from './vision.js';
let file,movie,job;
const send=(id,type,value)=>postMessage({id,type,value});
onmessage=async({data})=>{
  const {id,action,payload}=data;
  if(action==='pause'){if(job) job.paused=payload;return;}
  if(action==='cancel'){if(job) job.aborted=true;return;}
  if(job){send(id,'error','処理中です。完了後に操作してください。');return;}
  job={paused:false,aborted:false};
  try{
    if(action==='load'){
      file=payload;movie=null;movie=await inspectMovie(file);
      send(id,'done',{...movie.meta,supported:await decoderSupport(movie.decoder),canvas:typeof OffscreenCanvas!=='undefined'});return;
    }
    if(action==='reconstruct'){send(id,'done',reconstruct(...payload));return;}
    if(!movie) throw Error('動画を読み込んでください。');
    if(action==='probe'){
      const summary=await decodeMovie(file,movie,{...payload,aborted:()=>job.aborted,paused:()=>job.paused,frame(){}});
      send(id,'done',{summary});return;
    }
    if(typeof OffscreenCanvas==='undefined') throw Error('オフスクリーンキャンバスに対応したSafariが必要です。');
    let {from,to}=payload, preview, useFrame, points=[], same=0, lastHash=null, lastT=null;
    if(action==='preview'){
      const samples=movie.samples.filter(s=>movie.timestampCounts.get(s.us)===1);
      if(!samples.length)throw Error('一意に復号できるフレームがありません。');
      const relative=samples.filter(s=>payload.direction>0?s.t>from+1e-7:payload.direction<0?s.t<from-1e-7:true);
      const best=(relative.length?relative:samples).reduce((a,b)=>Math.abs(a.t-from)<Math.abs(b.t-from)?a:b);
      from=to=best.t;
    }
    const shrink=action==='preview'?Math.min(1,1280/movie.meta.width):action==='card'?Math.min(1,480/movie.meta.width):Math.min(1,payload.width/movie.meta.width);
    const w=Math.max(1,Math.round(movie.meta.width*shrink)),h=Math.max(1,Math.round(movie.meta.height*shrink));
    const c=new OffscreenCanvas(w,h),ctx=c.getContext('2d',{willReadFrequently:true});
    const scaleX=movie.meta.width/w,scaleY=movie.meta.height/h;
    if(action==='track'){
      const roi=payload.roi?.map((v,i)=>Math.max(0,Math.min(i%2?h:w,Math.round(v*(i%2?h:w)))));
      const recognize=tracker(w,h,{...payload.settings,roi,min:payload.settings.min/scaleX,max:payload.settings.max/scaleX});
      useFrame=t=>{
        const data=ctx.getImageData(0,0,w,h).data, result=recognize(data,t);
        let hash=2166136261;
        for(let j=0;j<data.length;j+=1132) hash=Math.imul(hash^data[j],16777619);
        if(hash===lastHash&&t>lastT) same++;
        lastHash=hash;lastT=t;
        for(const p of Object.values(result)) if(p){p.uv=[p.uv[0]*scaleX,p.uv[1]*scaleY];p.diameter*=scaleX;}
        points.push({t,...result});
      };
    }else if(action==='card'){
      const [l,t,r,b]=payload.roi;
      const x=Math.max(0,Math.min(w-1,Math.floor(l*w))),y=Math.max(0,Math.min(h-1,Math.floor(t*h)));
      const dw=Math.max(1,Math.min(w-x,Math.ceil(r*w)-x)),dh=Math.max(1,Math.min(h-y,Math.ceil(b*h)-y));
      useFrame=time=>points.push({t:time,value:cardCoverage(ctx.getImageData(x,y,dw,dh).data,dw,dh,payload.color)});
    }else useFrame=t=>{preview={t};};
    const summary=await decodeMovie(file,movie,{from,to,stride:payload.stride,
      aborted:()=>job.aborted,paused:()=>job.paused,progress:v=>send(id,'progress',v),
      frame(f,t){ctx.drawImage(f,0,0,w,h);useFrame(t);}
    });
    if(action==='preview'){
      if(!preview||summary.duplicates) throw Error('フレームを一意に復号できません。');
      preview.blob=await c.convertToBlob({type:'image/png'});send(id,'done',preview);
    }else if(action==='card'){
      const bad=new Set(summary.duplicateTimes);
      send(id,'done',{edges:cardEdges(points.filter(p=>!bad.has(p.t)),movie.meta.median),summary});
    }else{
      const bad=new Set(summary.duplicateTimes);
      points=points.filter(p=>!bad.has(p.t));
      for(const t of [...summary.missingTimes,...summary.duplicateTimes,...summary.containerDuplicateTimes]) points.push({t,L:null,S:null,decodeMissing:true});
      points.sort((a,b)=>a.t-b.t);
      send(id,'done',{points,summary:{...summary,duplicatesSuspected:same,processingWidth:w}});
    }
  }catch(error){send(id,'error',error.message||String(error));}finally{job=null;}
};
