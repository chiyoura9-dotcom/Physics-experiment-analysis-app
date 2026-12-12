import {norm,sub,mul,finite,number,mm,kg,fit,eFloor,eHeight,ePair,stats,prediction,residual,uncertainty,synchronizedSigma,detectTrials} from './core.js';

export const metrics=[
  ['fall','衝突直前の鉛直落下速度','m/s',0.001],
  ['large','大球の衝突後鉛直速度','m/s',0.001],
  ['small','小球の飛出鉛直速度','m/s',0.001],
  ['horizontal','小球の飛出水平速度','m/s',0.001],
  ['rise','小球の最大上昇距離','m',0.001],
  ['energy','二球の衝突直後の運動エネルギー','J',0.00001]
];
export function speedPoints(rows,key,t,side,window,guard,limit=null,floorRadius=null,maxGap=null){
  let points=rows.filter(r=>r[key]?.good&&side*(r.t-t)>=guard-1e-8&&side*(r.t-t)<=window+1e-8&&
    (!finite(limit)||(side>0?r.t<=limit:r.t>=limit))).map(r=>({t:r.t,xyz:r[key].xyz}));
  if(side>0&&floorRadius>0){
    const next=points.findIndex((p,j)=>j>0&&p.xyz[2]<floorRadius+0.002&&p.xyz[2]<points[j-1].xyz[2]);
    if(next>=0) points=points.slice(0,next);
  }
  if(maxGap>0&&points.length){
    const ordered=side>0?points:points.slice().reverse(), firstGap=ordered.findIndex((p,j)=>j>0&&Math.abs(p.t-ordered[j-1].t)>maxGap);
    if(firstGap>=0) points=(side>0?ordered.slice(0,firstGap):ordered.slice(0,firstGap).reverse());
    if(Math.abs(ordered[0].t-t)>guard+maxGap) return [];
  }
  return points;
}
// Heights are measured from the calibrated floor. No confirmed collision time is required.
export function measureHeights(data,run,p,dt){
  const single=p.mode==='floor'||p.mode==='free';
  const result={initialL:null,initialS:null,peakL:null,peakS:null,drop:null,e1:null,e2Estimate:null,modelA:null,modelB:null,notes:[]};
  if(!data.length){result.notes.push('座標なし');return result;}
  const inferred=detectTrials(data)[0];
  const floor=run.floorOK?number(run.floor):finite(number(run.floor))?number(run.floor):inferred?.floor;
  const release=finite(number(run.release))?number(run.release):inferred?.release;
  const radius=mm(p.dL)/2, smallRadius=mm(p.dS)/2;
  const gap=Math.max(0.045,3*(dt||.01));
  const series=key=>data.filter(r=>r[key]?.good&&finite(r[key].xyz[2])).map(r=>({t:r.t,z:r[key].xyz[2]}));
  function initial(points){
    if(!finite(floor))return null;
    const end=finite(release)?release:floor;
    const before=points.filter(q=>q.t<end);
    // Choose the latest stable, directly observed group before falling.
    const count=Math.max(3,Math.ceil(.025/(dt||.01))+1);
    for(let i=before.length-1;i>=count-1;i--){
      const window=before.slice(i-count+1,i+1);
      const zs=window.map(q=>q.z);
      if(window.at(-1).t-window[0].t<Math.max(.015,1.5*(dt||.01))||
         window.at(-1).t-window[0].t>gap*2||window.some((q,j)=>j&&q.t-window[j-1].t>gap))continue;
      if(Math.max(...zs)-Math.min(...zs)<=.003&&end-window.at(-1).t<=.35)return stats(zs).median;
    }
    return null;
  }
  function peak(points){
    if(!finite(floor))return null;
    let low=null,best=null,rising=false,lower=0,previous=null;
    for(const point of points.filter(q=>q.t>=floor)){
      if(!previous&&point.t-floor>gap||previous&&point.t-previous.t>gap)return null;
      if(!rising&&point.t-floor>Math.max(.12,4*(dt||.01)))return null;
      previous=point;
      if(!low||point.z<low.z&&!rising)low=point;
      if(!rising){
        if(point.z-low.z>=.003){rising=true;best=point;}
        continue;
      }
      if(point.z>best.z){best=point;lower=0;}
      else if(best.z-point.z>=.002)lower++;
      if(lower>=2)return best.z;
    }
    return null;
  }
  const big=series('L'),small=single?[]:series('S');
  result.initialL=initial(big);result.initialS=single?null:initial(small);
  result.peakL=peak(big);result.peakS=single?null:peak(small);
  if(!finite(result.initialL))result.notes.push('大球の落下前静止点が不足');
  if(!single&&!finite(result.initialS))result.notes.push('小球の落下前静止点が不足');
  if(!finite(result.peakL))result.notes.push('大球の最初の頂点が未確認');
  if(!single&&!finite(result.peakS))result.notes.push('小球の最初の頂点が未確認');
  if(finite(result.initialL)&&radius>0&&result.initialL>radius)result.drop=result.initialL-radius;
  const tolerance=finite(result.drop)?Math.max(.012,2*Math.sqrt(2*9.80665*result.drop)*(dt||.01)):.012;
  const nearFloor=finite(floor)&&radius>0&&big.some(q=>Math.abs(q.t-floor)<=Math.max(.06,3*(dt||.01))&&Math.abs(q.z-radius)<=tolerance);
  if(!nearFloor)result.notes.push('床付近の大球位置を確認できません');
  if(p.mode==='floor'&&nearFloor&&finite(result.peakL)&&result.peakL>=radius&&result.drop>0)
    result.e1=eHeight(result.drop,result.peakL-radius);
  if(p.mode==='double'&&result.drop>0&&radius>0&&smallRadius>0){
    // Nominal launch center in the existing ideal sequential-collision model.
    const launch=2*radius+smallRadius, pred=prediction({...p,h:result.drop*1000});
    result.launch=launch;
    result.modelA=finite(pred.a?.rise)?launch+pred.a.rise:null;
    result.modelB=finite(pred.b?.rise)?launch+pred.b.rise:null;
    const M=kg(p.M),m=kg(p.m),e1=number(p.e1);
    const stacked=finite(result.initialS)&&Math.abs(result.initialS-result.initialL-radius-smallRadius)<=.008;
    if(!stacked)result.notes.push('落下前の球間接触を高さから確認できません');
    if(nearFloor&&stacked&&result.peakS>launch&&M>0&&m>0&&e1>=0&&['independent','baseline'].includes(p.e1Source)){
      // g cancels in the ratio of height-derived vertical speeds.
      const ratio=Math.sqrt((result.peakS-launch)/result.drop);
      result.e2Estimate=((ratio*(M+m)+m)/M-e1)/(1+e1);
    }
    if(!finite(pred.b?.rise))result.notes.push('モデルBには事前係数が必要');
  }
  return result;
}
export function measureRun(rows,run,p,sync,dt){
  const data=rows.filter(r=>r.t>=number(run.start)&&r.t<=number(run.end));
  const floor=number(run.floor),pair=number(run.pair), post=number(run.post), guarded=number(p.guard)/1000,window=number(p.window)/1000;
  const guard=Math.max(0,finite(guarded)?guarded:.005,dt||0.001), gap=Math.max(2.65*(dt||0.01),0.012);
  const intervalOk=t=>finite(t)&&t>=number(run.start)&&t<=number(run.end);
  const postTime=p.mode==='floor'?floor:finite(post)?post:pair;
  const M=kg(p.M),m=kg(p.m), radius=mm(p.dL)/2;
  const validFloor=run.floorOK&&intervalOk(floor);
  const validPair=run.pairOK&&intervalOk(pair)&&(!validFloor||pair>=floor);
  const validPost=p.mode==='floor'?validFloor:intervalOk(postTime)&&((run.postOK&&finite(post))||(validPair&&!finite(post)))&&(!validFloor||postTime>=floor)&&(!validPair||postTime>=pair);
  const f=(key,t,side,limit=null,r=null)=>window>guard?fit(speedPoints(data,key,t,side,window,guard,limit,r,gap),t):null;
  const floorBefore=validFloor?f('L',floor,-1):null;
  const bigAfter=validPost?f('L',postTime,1,null,radius):null;
  const smallAfter=validPost&&p.mode!=='floor'?f('S',postTime,1,null,mm(p.dS)/2):null;
  const smallV=smallAfter?.v;
  const energy=bigAfter&&smallAfter&&M>0&&m>0?(M*norm(bigAfter.v)**2+m*norm(smallV)**2)/2:null;
  const values={fall:floorBefore?.v[2]<0?-floorBefore.v[2]:null,large:bigAfter?.v[2],small:smallV?.[2],horizontal:smallV?Math.hypot(...smallV.slice(0,2)):null,rise:null,energy};
  const empirical={fall:floorBefore?.uV[2],large:bigAfter?.uV[2],small:smallAfter?.uV[2],
    horizontal:smallV?norm(smallAfter.uV.slice(0,2)):null,
    energy:energy===null?null:norm([...bigAfter.v.map((v,i)=>M*v*bigAfter.uV[i]),...smallV.map((v,i)=>m*v*smallAfter.uV[i])])};
  // Framing uncertainty is a separate timing component. Spatial systematics are not inferred from residuals.
  const partialU={};
  for(const [key,q,index] of [['fall',floorBefore,2],['large',bigAfter,2],['small',smallAfter,2],['horizontal',smallAfter,null]]){
    if(!q) continue;
    const time=key==='fall'?floor:postTime, sc=sync?synchronizedSigma(sync,time):null;
    const eventSigma=(dt||0)/Math.sqrt(12);
    const a=index===null?norm(q.a.slice(0,2)):Math.abs(q.a[index]);
    partialU[key]=Math.hypot(empirical[key],a*Math.hypot(eventSigma,sc??0));
  }
  partialU.energy=empirical.energy;
  let riseData=null, e1=null,e2=null,eH=null;
  function apex(key,t,q){
    if(!q||q.v[2]<=0) return null;
    const a=data.filter(r=>r.t>=t+guard-1e-8&&r[key]?.good);
    let best=0, lower=0;
    if(!a.length) return null;
    for(let j=1;j<a.length;j++){
      if(a[j].t-a[j-1].t>gap) break;
      const z=a[j][key].xyz[2];
      if(z>a[best][key].xyz[2]){best=j;lower=0;}
      else if(z<a[best][key].xyz[2]-0.002) lower++;
      if(lower>=2&&best>0){
        return {sample:a[best],rise:a[best][key].xyz[2]-q.xyz[2],bracketed:true};
      }
    }
    return null;
  }
  if(smallAfter){
    riseData=apex('S',postTime,smallAfter);
    if(riseData?.rise>0) values.rise=riseData.rise;
  }
  const enoughSeparation=validFloor&&validPair&&run.separate&&pair-floor>=2*guard+3*dt;
  if(p.mode==='floor'&&validFloor){
    e1=eFloor(floorBefore?.v[2],bigAfter?.v[2]);
    const high=apex('L',floor,bigAfter);
    eH=eHeight(mm(p.h),high?.rise);
  } else if(enoughSeparation){
    const betweenAfter=f('L',floor,1,pair-guard);
    e1=eFloor(floorBefore?.v[2],betweenAfter?.v[2]);
  }
  if(p.mode==='pair' ? validPair&&run.separate&&!validFloor : enoughSeparation){
    const beforeLimit=validFloor?floor+guard:null;
    const L=f('L',pair,-1,beforeLimit),S=f('S',pair,-1,beforeLimit),La=f('L',pair,1,null,radius),Sa=f('S',pair,1,null,mm(p.dS)/2);
    if(L&&S&&La&&Sa){
      const n=sub(S.xyz,L.xyz), contact=(mm(p.dL)+mm(p.dS))/2;
      if(contact>0&&Math.abs(norm(n)-contact)<=Math.max(.004,.2*contact)){
        e2=ePair(L.v,S.v,La.v,Sa.v,mul(n,1/norm(n)));
      }
    }
  }
  const good=data.flatMap(r=>[r.L,r.S]).filter(p=>p?.good);
  const syncU=sync&&finite(postTime)?synchronizedSigma(sync,postTime):null;
  const angle=smallV&&norm(smallV)>0? Math.atan2(values.horizontal,smallV[2])*180/Math.PI:null;
  const gapRate=data.length?1-good.length/(data.length*(p.mode==='floor'?1:2)):null;
  const start=data.find(x=>x.S?.good), end=riseData?.sample;
  const down=floorBefore&&p.mode!=='pair'?floorBefore.a[2]:null;
  const freeStart=number(p.freeStart), freeEnd=number(p.freeEnd);
  const freeData=finite(freeStart)&&finite(freeEnd)&&freeEnd>freeStart?data.filter(r=>r.t>=freeStart&&r.t<=freeEnd&&r.L?.good).map(r=>({t:r.t,xyz:r.L.xyz})):null;
  const freeFit=freeData?.length?fit(freeData,(freeStart+freeEnd)/2):null;
  return {values,partialU,e1,e2,eH,heights:measureHeights(data,run,p,dt),angle,interpolated:good.filter(x=>x.interpolated).length, manual:good.filter(x=>x.manual).length,good:good.length,
    repro:stats(good.map(x=>x.error)).rmse,gapRate,fitG:freeFit?-freeFit.a[2]:finite(down)?-down:null,
    timeUncertainty:syncU, displacement:start&&end?norm(sub(start.S.xyz,end.S.xyz).slice(0,2)):null,
    data,validFloor,validPost,postTime,smallAfter,bigAfter, floorBefore, enoughSeparation};
}
export function comparable(p,result,basis,metric,reference='b'){
  const measured=result.values[metric], speed=basis==='measured'?result.values.fall:null;
  const predicted=basis==='measured'&&!finite(speed)?{a:null,b:null,allowed:false}:prediction(p,speed);
  const a=predicted.a?.[metric],b=predicted.b?.[metric], limit=metrics.find(m=>m[0]===metric)?.[3];
  const t=predicted[reference]?.[metric], u=result.partialU[metric];
  const uncertaintyFor=model=>{
    if(!finite(predicted[model]?.[metric])) return null;
    const values=[number(p.M),number(p.m),number(p.h),number(p.g),model==='a'?1:number(p.e1),model==='a'?1:number(p.e2),finite(speed)?speed:0];
    const speedU=result.partialU.fall;
    const dynamics=metric!=='fall'&&metric!=='horizontal', hasFall=metric!=='horizontal';
    const sigmas=[dynamics?number(p.uM):0,dynamics?number(p.um):0,finite(speed)||!hasFall?0:number(p.uh),0,!dynamics||model==='a'?0:number(p.ue1),!dynamics||model==='a'?0:number(p.ue2),finite(speed)&&hasFall?speedU:0];
    return uncertainty((M,m,h,g,e1,e2,v)=>prediction({...p,M,m,h,g,e1,e2},finite(speed)?v:null)[model]?.[metric],values,sigmas);
  };
  const uA=uncertaintyFor('a'),uB=uncertaintyFor('b');
  return {a,b,measured,t,u,uA,uB,allowed:predicted.allowed,...residual(measured,t,limit),rA:residual(measured,a,limit),rB:residual(measured,b,limit)};
}
export function kinematic(data,index,key){
  const t=data[index].t, points=[];
  // A centered window is valid only away from excluded collision frames and gaps.
  for(let j=Math.max(0,index-3);j<=Math.min(data.length-1,index+3);j++){
    const r=data[j];if(!r[key]?.good||r.break||Math.abs(r.t-t)>.075) return null;
    if(j>Math.max(0,index-3)&&r.t-data[j-1].t>0.05) return null;
    points.push({t:r.t,xyz:r[key].xyz});
  }
  return fit(points,t);
}
