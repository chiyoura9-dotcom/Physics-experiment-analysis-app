import {finite} from './core.js';
export function hsv(r,g,b){
  const high=Math.max(r,g,b),low=Math.min(r,g,b),d=high-low;
  let h=0;
  if(d) h=(high===r?(g-b)/d:high===g?(b-r)/d+2:(r-g)/d+4)*60;
  return [(h+360)%360,high?d/high:0,high/255];
}
function labeler(w,h){
  const label=new Uint8Array(w*h),queue=new Int32Array(w*h);
  return {label,queue};
}
export function tracker(w,h,settings){
  const {label,queue}=labeler(w,h), previous=[null,null],velocity=[null,null];
  const refs=settings.colors.map(x=>x?hsv(...x):null);
  return (data,t)=>{
    label.fill(0);
    const [left,top,right,bottom]=settings.roi||[0,0,w,h];
    for(let y=top;y<bottom;y++) for(let x=left;x<right;x++){
      const off=y*w+x,j=off*4, r=data[j],g=data[j+1],b=data[j+2];
      const hi=Math.max(r,g,b),lo=Math.min(r,g,b);
      if(hi<30||hi-lo<18) continue;
      const d=hi-lo,s=d/hi,v=hi/255;
      let hue=(hi===r?(g-b)/d:hi===g?(b-r)/d+2:(r-g)/d+4)*60;
      if(hue<0) hue+=360;
      let best=Infinity;
      for(let k=0;k<2;k++){
        const ref=refs[k]; if(!ref) continue;
        const dh=Math.min(Math.abs(hue-ref[0]),360-Math.abs(hue-ref[0]));
        const ds=Math.abs(s-ref[1]),dv=Math.abs(v-ref[2]);
        if(dh<=settings.hue&&ds<=settings.sat&&dv<=settings.val){
          const score=dh/settings.hue+ds/settings.sat+dv/settings.val;
          if(score<best){label[off]=k+1;best=score;}
        }
      }
    }
    const candidates=[[],[]];
    for(let y=top;y<bottom;y++) for(let x=left;x<right;x++){
      const origin=y*w+x,id=label[origin];
      if(!id) continue;
      let len=1,used=0,sx=0,sy=0,x0=x,x1=x,y0=y,y1=y;
      queue[0]=origin;label[origin]=0;
      const add=p=>{if(label[p]===id){label[p]=0;queue[len++]=p;}};
      while(used<len){
        const p=queue[used++], px=p%w,py=(p-px)/w;
        sx+=px;sy+=py;x0=Math.min(x0,px);x1=Math.max(x1,px);y0=Math.min(y0,py);y1=Math.max(y1,py);
        if(px>left) add(p-1);
        if(px+1<right) add(p+1);
        if(py>top) add(p-w);
        if(py+1<bottom) add(p+w);
      }
      const rw=x1-x0+1,rh=y1-y0+1,diameter=2*Math.sqrt(len/Math.PI);
      const axis=Math.min(rw,rh)/Math.max(rw,rh), fill=len/(rw*rh);
      if(diameter<settings.min||diameter>settings.max||axis<0.42||fill<0.37) continue;
      const edge=(x0===left||y0===top||x1===right-1||y1===bottom-1);
      const q=Math.min(1,axis*1.2)*Math.max(0,1-Math.abs(fill-0.78))* (edge?0.40:1);
      const uv=[sx/len+0.5,sy/len+0.5],k=id-1;
      const last=previous[k], recent=last&&Math.abs(t-last.t)<0.12, v=velocity[k]||[0,0];
      const distance=recent?Math.hypot(...uv.map((p,i)=>p-last.uv[i]-v[i]*(t-last.t)))/Math.max(diameter,4):0;
      const sizePenalty=recent?Math.abs(Math.log(diameter/last.diameter)):0;
      candidates[k].push({uv,diameter,q,score:q-0.07*Math.min(distance,10)-0.18*sizePenalty});
    }
    return Object.fromEntries(candidates.map((list,k)=>{
      list.sort((x,y)=>y.score-x.score);
      const best=list[0];
      if(!best) return [k?'S':'L',null];
      const last=previous[k];
      if(list[1]&&best.score-list[1].score<0.09) return [k?'S':'L',null];
      if(last&&t>last.t) velocity[k]=best.uv.map((p,i)=>(p-last.uv[i])/(t-last.t));
      previous[k]={...best,t};
      return [k?'S':'L',{uv:best.uv,q:best.q,diameter:best.diameter}];
    }));
  };
}
export function cardCoverage(data,w,h,reference){
  const [hue,saturation]=hsv(...reference);
  let matching=0;
  for(let i=0;i<data.length;i+=4){
    const [h,s,v]=hsv(data[i],data[i+1],data[i+2]);
    const distance=Math.abs(h-hue);
    if(Math.min(distance,360-distance)<=22&&s>=Math.max(.24,saturation*.55)&&v>=.14) matching++;
  }
  return matching/(w*h);
}
export function cardEdges(events,interval){
  const sorted=events.filter(e=>finite(e.value)).sort((a,b)=>a.t-b.t);
  if(!(interval>0))return [];
  let present=0, armed=false, absent=null, previous=null;
  const out=[];
  for(const sample of sorted){
    if(previous&&sample.t-previous.t>interval*1.8){present=0;armed=false;absent=null;}
    if(sample.value>=.6){
      present++;if(present>=2)armed=true;
      absent=null;
    }else{
      present=0;
      if(sample.value<=.25&&armed){
        if(absent){
          out.push({t:absent.t});armed=false;absent=null;
        }else absent=sample;
      }else absent=null;
    }
    previous=sample;
  }
  return out;
}
