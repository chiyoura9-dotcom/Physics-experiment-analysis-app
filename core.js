export const G = 9.80665;
export const number = x => typeof x === 'number' ? x : typeof x === 'string' && x.trim() ? Number(x) : NaN;
export const finite = Number.isFinite;
export const mm = x => number(x) / 1000;
export const dot = (a,b) => a.reduce((s,v,i) => s+v*b[i],0);
export const norm = a => Math.hypot(...a);
export const sub = (a,b) => a.map((v,i) => v-b[i]);
export const mul = (a,k) => a.map(v => v*k);
export const kg = x => number(x) / 1000;
const avg = a => a.reduce((s,v)=>s+v,0)/a.length;
export function stats(data) {
  const a = data.filter(finite).sort((x,y)=>x-y);
  if (!a.length) return {n:0};
  const n=a.length, mean=avg(a), variance=n>1 ? a.reduce((s,v)=>s+(v-mean)**2,0)/(n-1) : null;
  return {n,mean,median:(a[Math.floor((n-1)/2)]+a[Math.floor(n/2)])/2,sd:variance===null?null:Math.sqrt(variance),variance,min:a[0],max:a[n-1],rmse:Math.sqrt(avg(a.map(x=>x*x))),mae:avg(a.map(Math.abs))};
}
export function model(M,m,v,e1,e2,g=G) {
  if (![M,m,v,e1,e2,g].every(finite) || M<=0 || m<=0 || v<0 || e1<0 || e2<0 || g<=0) return null;
  const large=v*(M*e1-m-m*e2*(1+e1))/(M+m);
  const small=v*(M*(e1+e2+e1*e2)-m)/(M+m);
  return {fall:v,large,small,horizontal:0,rise:small>0?small**2/(2*g):null,energy:(M*large**2+m*small**2)/2};
}
export function prediction(p,speed=null,includeApprovedManual=true) {
  const M=kg(p.M), m=kg(p.m), h=mm(p.h), g=number(p.g);
  const v=finite(speed)?speed:h>=0&&g>0?Math.sqrt(2*g*h):NaN;
  const allowed=p.e1Source==='independent'&&p.e2Source==='independent';
  const usable=allowed || (includeApprovedManual && [p.e1Source,p.e2Source].every(x=>['independent','baseline'].includes(x)));
  const a=model(M,m,v,1,1,g), b=usable?model(M,m,v,number(p.e1),number(p.e2),g):null;
  return {a,b,allowed};
}
export function residual(measured,theory,minimum=1e-9) {
  if (!finite(measured)||!finite(theory)) return {};
  const delta=measured-theory, rate=Math.abs(theory)>minimum?100*delta/Math.abs(theory):null;
  return {delta,rate,absoluteRate:rate===null?null:Math.abs(rate)};
}
export function uncertainty(fn,values,sigmas) {
  if(!sigmas.every(s=>finite(s)&&s>=0)) return null;
  const parts=values.map((x,i)=>{
    if(!sigmas[i]) return 0;
    const dx=Math.max(1e-7,Math.abs(x)*1e-5), a=values.slice(), b=values.slice();
    a[i]+=dx;b[i]-=dx;
    const fa=fn(...a),fb=fn(...b),f=fn(...values);
    if (finite(fa)&&finite(fb)) return (fa-fb)*sigmas[i]/(2*dx);
    if (finite(fa)&&finite(f)) return (fa-f)*sigmas[i]/dx;
    if (finite(fb)&&finite(f)) return (f-fb)*sigmas[i]/dx;
    return NaN;
  });
  return parts.every(finite)?norm(parts):null;
}
// One-sided Jacobi SVD. Rotations act on columns, avoiding squared condition numbers.
export function svd(rows) {
  const a=rows.map(r=>r.slice()), n=a[0].length;
  const v=Array.from({length:n},(_,i)=>Array.from({length:n},(_,j)=>+(i===j)));
  for(let sweep=0;sweep<100;sweep++){
    let changed=false;
    for(let p=0;p<n;p++) for(let q=p+1;q<n;q++){
      let pp=0,qq=0,pq=0;
      for(const r of a){pp+=r[p]**2;qq+=r[q]**2;pq+=r[p]*r[q];}
      if(Math.abs(pq)<=1e-13*Math.sqrt(pp*qq)||Math.min(pp,qq)<1e-28) continue;
      const z=(qq-pp)/(2*pq), t=(Math.sign(z)||1)/(Math.abs(z)+Math.hypot(1,z));
      const c=1/Math.hypot(1,t),s=c*t;
      for(const mat of [a,v]) for(const r of mat){const x=r[p],y=r[q];r[p]=c*x-s*y;r[q]=s*x+c*y;}
      changed=true;
    }
    if(!changed) break;
  }
  const order=Array.from({length:n},(_,j)=>[j,norm(a.map(r=>r[j]))]).sort((x,y)=>y[1]-x[1]);
  return {s:order.map(x=>x[1]),right:order.map(([j])=>v.map(r=>r[j])),av:order.map(([j])=>a.map(r=>r[j]))};
}
function least(a,b) {
  const {s,av,right}=svd(a);
  if(s.at(-1)<s[0]*1e-10) return null;
  const x=right[0].map(()=>0);
  s.forEach((sigma,j)=>{const scale=dot(av[j],b)/(sigma*sigma);right[j].forEach((v,i)=>x[i]+=v*scale);});
  return x;
}
const product = (a,b) => a.map(r=>b[0].map((_,j)=>dot(r,b.map(x=>x[j]))));
function normalize(points) {
  const d=points[0].length, center=points[0].map((_,i)=>avg(points.map(p=>p[i])));
  const spread=avg(points.map(p=>norm(sub(p,center))));
  if(spread<1e-10) throw Error('基準点が重複しています。');
  const s=Math.sqrt(d)/spread;
  return {points:points.map(p=>mul(sub(p,center),s)),matrix:[...center.map((x,i)=>[...center.map((_,j)=>i===j?s:0),-s*x]),[...center.map(()=>0),1]],inverse:[...center.map((x,i)=>[...center.map((_,j)=>i===j?1/s:0),x]),[...center.map(()=>0),1]]};
}
function distort(uv,lens,inverse=false) {
  if(!lens || !lens.k) return uv;
  const {k,cx,cy,f}=lens;
  const u=(uv[0]-cx)/f,w=(uv[1]-cy)/f,r=u*u+w*w;
  let scale=1+k*r;
  if(inverse){
    scale=1;
    for(let i=0;i<15;i++) scale=1/(1+k*r*scale*scale);
    if (!finite(scale) || scale<=0 || Math.abs(scale*(1+k*r*scale*scale)-1)>1e-5) throw Error('レンズ補正の係数が範囲外です。');
  }
  return [cx+f*u*scale,cy+f*w*scale];
}
export function project(camera,xyz) {
  const h=camera.P.map(r=>dot(r,[...xyz,1]));
  return distort([h[0]/h[2],h[1]/h[2]],camera.lens);
}
export function calibrate(points,lens=null) {
  const p=points.filter(x=>!x.check&&x.xyz?.every(finite)&&x.uv?.every(finite));
  if(p.length<6) throw Error('各カメラに校正用の対応点が6点以上必要です。');
  const world=normalize(p.map(x=>x.xyz)), image=normalize(p.map(x=>distort(x.uv,lens,true)));
  const rows=world.points.flatMap((x,i)=>{
    const X=[...x,1],[u,v]=image.points[i], z=[0,0,0,0];
    return [[...X,...z,...mul(X,-u)],[...z,...X,...mul(X,-v)]];
  });
  const {s,right}=svd(rows),condition=s[0]/s[10], separation=s[10]/Math.max(s[11],1e-15);
  const rank=s.filter(x=>x>s[0]*1e-7).length;
  if(rank<11||condition>1e4||separation<2) throw Error('校正が不安定です。高さと奥行きの異なる位置に補助棒を追加してください。');
  let P=product(product(image.inverse,[right[11].slice(0,4),right[11].slice(4,8),right[11].slice(8)]),world.matrix);
  const depth=p.map(q=>dot(P[2],[...q.xyz,1]));
  if(depth.some(d=>d*depth[0]<=0)) throw Error('投影の奥行きが矛盾しています。対応点を見直してください。');
  P=P.map(r=>mul(r,Math.sign(depth[0])/norm(P[2].slice(0,3))));
  const center=least(P.map(r=>r.slice(0,3)),P.map(r=>-r[3]));
  if(!center) throw Error('カメラ位置を解けません。');
  const camera={P,center,lens,condition,separation,rank,n:p.length};
  camera.errors=p.map(q=>norm(sub(project(camera,q.xyz),q.uv)));
  camera.rms=stats(camera.errors).rmse;
  return camera;
}
export function triangulate(a,b,u,v) {
  const pixels=[u,v], rows=[], rhs=[];
  for(const [i,c] of [a,b].entries()){
    const coord=distort(pixels[i],c.lens,true);
    for(const [j,w] of coord.entries()){
      const r=sub(c.P[j],mul(c.P[2],w)), n=norm(r.slice(0,3));
      rows.push(mul(r.slice(0,3),1/n)); rhs.push(-r[3]/n);
    }
  }
  let xyz=least(rows,rhs);
  if(!xyz) return null;
  const repro=x=>[...project(a,x),...project(b,x)];
  const observed=[...u,...v];
  for(let i=0;i<4;i++){
    const prediction=repro(xyz);
    const columns=xyz.map((_,k)=>{const x=xyz.slice();x[k]+=1e-5;return mul(sub(repro(x),prediction),1e5);});
    const step=least(prediction.map((_,j)=>columns.map(c=>c[j])),sub(observed,prediction));
    if(!step||norm(step)<1e-8) break;
    const candidate=xyz.map((x,j)=>x+step[j]);
    if(norm(sub(repro(candidate),observed))>=norm(sub(prediction,observed))) break;
    xyz=candidate;
  }
  if(!xyz.every(finite)||[a,b].some(c=>dot(c.P[2],[...xyz,1])<=0)) return null;
  const ra=sub(xyz,a.center), rb=sub(xyz,b.center);
  const angle=Math.acos(Math.min(1,Math.abs(dot(ra,rb)/(norm(ra)*norm(rb)))))*180/Math.PI;
  const error=norm(sub(repro(xyz),observed))/Math.sqrt(2);
  return finite(error)&&finite(angle)?{xyz,error,angle}:null;
}
export function fit(points,at,order=2) {
  if(points.length<order+2) return null;
  const duration=Math.max(...points.map(p=>Math.abs(p.t-at)));
  if(duration<1e-7) return null;
  const matrix=points.map(({t})=>Array.from({length:order+1},(_,i)=>((t-at)/duration)**i));
  const coeff=points[0].xyz.map((_,i)=>least(matrix,points.map(p=>p.xyz[i])));
  if(coeff.some(x=>!x)) return null;
  const {s,right}=svd(matrix), k=1;
  const factor=Math.sqrt(right.reduce((sum,r,i)=>sum+(r[k]/s[i])**2,0))/duration;
  const err=coeff.map((c,j)=>Math.sqrt(points.reduce((sum,p,i)=>sum+(p.xyz[j]-dot(c,matrix[i]))**2,0)/(points.length-order-1)));
  return {xyz:coeff.map(c=>c[0]),v:coeff.map(c=>c[1]/duration),a:coeff.map(c=>2*(c[2]||0)/duration**2),rms:norm(err),uV:err.map(x=>x*factor),n:points.length};
}
export function impactFit(rows,ball,time,side,window,guard) {
  const points=rows.filter(r=>r[ball]?.good&&side*(r.t-time)>=guard-1e-9&&side*(r.t-time)<=window).map(r=>({t:r.t,xyz:r[ball].xyz}));
  return fit(points,time,2);
}
export function eFloor(before,after) {
  return finite(before)&&finite(after)&&before<0&&after>=0?after/-before:null;
}
export function eHeight(drop,rise) {
  return finite(drop)&&finite(rise)&&drop>0&&rise>=0?Math.sqrt(rise/drop):null;
}
export function ePair(bigBefore,smallBefore,bigAfter,smallAfter,normal) {
  if(![bigBefore,smallBefore,bigAfter,smallAfter,normal].every(x=>x?.length===3&&x.every(finite))||norm(normal)<1e-9) return null;
  return eFloor(dot(sub(smallBefore,bigBefore),normal),dot(sub(smallAfter,bigAfter),normal));
}
export function syncMap(a,b,a2,b2,uncA,uncB,mode='frame') {
  if(![a,b,uncA,uncB].every(finite)||uncA<0||uncB<0) throw Error('両カメラの同期時刻と時刻分解能を確認してください。');
  const paired=finite(a2)&&finite(b2);
  if(finite(a2)!==finite(b2)) throw Error('終了信号は両カメラ分を指定してください。');
  if(paired&&(a2<=a||b2<=b)) throw Error('終了信号は開始信号より後です。');
  const rate=paired?(b2-b)/(a2-a):1;
  if(rate<0.8||rate>1.2) throw Error('時刻倍率と同期信号の対応を確認してください。');
  return {rate,offset:b-a*rate,sigma:Math.hypot(uncA*rate,uncB),first:a,last:paired?a2:null,mode};
}
export function synchronizedSigma(sync,t) {
  if(sync.last===null) return Math.abs(t-sync.first)<1e-8?sync.sigma:null;
  const f=(t-sync.first)/(sync.last-sync.first);
  return f>=0&&f<=1?sync.sigma*Math.hypot(f,1-f):null;
}
export function sampleAt(series,t,maxGap) {
  let lo=0,hi=series.length;
  while(lo<hi){const mid=(lo+hi)>>1;if(series[mid].t<t-1e-7) lo=mid+1;else hi=mid;}
  const end=series[lo];
  if(end&&Math.abs(end.t-t)<1e-7) return end.point?{...end.point,interpolated:false}:null;
  const start=series[lo-1];
  if(!start?.point||!end?.point||end.t-start.t>maxGap) return null;
  const f=(t-start.t)/(end.t-start.t);
  if(f<0||f>1) return null;
  return {uv:start.point.uv.map((x,i)=>x+(end.point.uv[i]-x)*f),q:Math.min(start.point.q,end.point.q),interpolated:true,manual:!!(start.point.manual||end.point.manual)};
}
export function reconstruct(A,B,cameras,sync,maxGap,maxError) {
  const b=['L','S'].map(key=>B.map(x=>({t:x.t,point:x[key]})));
  return A.map(a=>{
    const r={t:a.t};
    for(const [i,key] of ['L','S'].entries()){
      const x=a[key],y=sampleAt(b[i],a.t*sync.rate+sync.offset,maxGap);
      if(!x||!y){r[key]=null;continue;}
      const p=triangulate(...cameras,x.uv,y.uv);
      r[key]=p&&{...p,interpolated:y.interpolated,manual:!!(x.manual||y.manual),q:Math.min(x.q,y.q),good:p.error<=maxError&&p.angle>=5&&Math.min(x.q,y.q)>=0.35};
    }
    return r;
  });
}
export function detectTrials(rows) {
  const pts=rows.filter(r=>r.L?.good);
  const found=[];
  let stillStart=null,dropStart=null,minZ=0,dropZ=0,lastSlow=-Infinity;
  for(let i=1;i<pts.length;i++){
    const a=pts[i-1],b=pts[i],dt=b.t-a.t;
    if(dt>0.12){stillStart=null;dropStart=null;continue;}
    if(dt<=0) continue;
    const dz=(b.L.xyz[2]-a.L.xyz[2])/dt;
    if(Math.abs(dz)<0.12){stillStart??=a.t;if(b.t-stillStart>=0.22) lastSlow=b.t;}
    else stillStart=null;
    if(dropStart===null&&dz<-0.35&&a.t-lastSlow<0.26&&a.t>(found.at(-1)?.floor??-Infinity)+0.2){
      dropStart=a.t;dropZ=minZ=a.L.xyz[2];lastSlow=-Infinity;
    }
    if(dropStart!==null){
      minZ=Math.min(minZ,b.L.xyz[2]);
      const drop=dropZ-minZ;
      const smallRise=a.S?.good&&b.S?.good&&(b.S.xyz[2]-a.S.xyz[2])/dt>0.3;
      if((dz>0.12||smallRise)&&drop>0.025&&b.t-dropStart>0.06){
        const start=Math.max(pts[0].t,dropStart-0.18);
        if(found.length)found.at(-1).end=Math.min(found.at(-1).end,start);
        found.push({start,end:Math.min(pts.at(-1).t,b.t+1.5),release:dropStart,floor:a.t,pair:null,reason:''});
        dropStart=null;
      } else if(b.t-dropStart>0.7) dropStart=null;
    }
  }
  return found;
}
