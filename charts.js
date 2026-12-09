const colors=['#4777dc','#a15eb4','#008c7c'];
const ink='#334d6d';
function base(canvas){
  const x=canvas.getContext('2d'),w=canvas.width,h=canvas.height;
  x.fillStyle='#f8fbff';x.fillRect(0,0,w,h);
  x.font='13px system-ui';x.textBaseline='middle';x.fillStyle=ink;
  return {x,w,h};
}
function blank(x,w,h){
  x.fillStyle=ink;x.textAlign='center';x.fillText('表示できる測定値がありません',w/2,h/2);x.textAlign='left';
}
const finite=Number.isFinite;
function extent(values){
  let a=Infinity,b=-Infinity;
  for(const v of values){if(finite(v)){a=Math.min(a,v);b=Math.max(b,v);}}
  if(!finite(a)) return null;
  if(a===b) return [a-1,b+1];
  return [a,b];
}
export function graph(canvas,series,ylabel,mode='line',xlabel='撮影時刻 (s)'){
  const {x,w,h}=base(canvas), pts=series.flatMap(s=>s.points);
  const xx=extent(pts.filter(p=>finite(p.y)).map(p=>p.x)), yy=extent(pts.flatMap(p=>finite(p.y)?[p.y-(p.u||0),p.y+(p.u||0)]:[]));
  if(!xx||!yy){blank(x,w,h);return;}
  let [xmin,xmax]=xx,[ymin,ymax]=yy;
  if(mode==='bars'){ymin=Math.min(0,ymin);ymax=Math.max(0,ymax);xmin-=.55;xmax+=.55;}
  const padding=(ymax-ymin)*.06; ymin-=padding;ymax+=padding;
  const l=75,r=w-24,t=50,b=h-47,X=v=>l+(v-xmin)/(xmax-xmin)*(r-l),Y=v=>b-(v-ymin)/(ymax-ymin)*(b-t);
  x.strokeStyle='#d6e2f0';x.fillStyle=ink;
  for(let j=0;j<=5;j++){
    const value=ymin+(ymax-ymin)*j/5,y=Y(value);
    x.beginPath();x.moveTo(l,y);x.lineTo(r,y);x.stroke();
    x.textAlign='right';x.fillText(Number(value.toPrecision(4)),l-8,y);
  }
  x.textAlign='center';
  const trial=mode==='bars'||xlabel==='試行番号';
  if(trial){
    const start=Math.max(1,Math.ceil(xmin)),last=Math.floor(xmax),step=Math.max(1,Math.ceil((last-start)/10));
    for(let v=start;v<=last;v+=step) x.fillText(v,X(v),b+14);
  }else for(let j=0;j<=5;j++){
    const v=xmin+(xmax-xmin)*j/5;x.fillText(Number(v.toFixed(3)),X(v),b+14);
  }
  x.fillText(xlabel,(l+r)/2,h-13);x.textAlign='left';x.fillText(ylabel,l,30);
  let legend=l;
  series.forEach((s,i)=>{
    const color=s.color||colors[i%colors.length];
    x.fillStyle=color;x.fillRect(legend,10,12,9);x.fillStyle=ink;x.fillText(s.label,legend+17,15);legend+=x.measureText(s.label).width+34;
    x.lineWidth=2;x.strokeStyle=color;x.fillStyle=color;
    if(mode==='bars'){
      const groups=Math.max(1,xmax-xmin), width=Math.min(38,(r-l)/groups/(series.length+1));
      for(const p of s.points){
        if(!finite(p.y)) continue;
        const left=X(p.x)+(i-(series.length-1)/2)*width-width/2;
        x.fillRect(left,Y(Math.max(0,p.y)),width-2,Math.max(1,Math.abs(Y(0)-Y(p.y))));
        if(finite(p.u)&&p.u>0){
          const mid=left+(width-2)/2,y1=Y(p.y-p.u),y2=Y(p.y+p.u);
          x.beginPath();x.moveTo(mid,y1);x.lineTo(mid,y2);x.moveTo(mid-4,y1);x.lineTo(mid+4,y1);x.moveTo(mid-4,y2);x.lineTo(mid+4,y2);x.stroke();
        }
      }
    }else{
      x.beginPath();let active=false;const valid=[];
      for(const p of s.points){
        if(!finite(p.y)){active=false;continue;}
        if(active) x.lineTo(X(p.x),Y(p.y));else x.moveTo(X(p.x),Y(p.y));
        active=!p.break;valid.push(p);
      }
      x.stroke();
      if(valid.length<=200) for(const p of valid){x.beginPath();x.arc(X(p.x),Y(p.y),2.6,0,Math.PI*2);x.fill();}
    }
  });
}
export function orbit(canvas,tracks,{projection='3d',yaw=.7,pitch=.42,zoom=1,time=0}={}){
  const {x,w,h}=base(canvas), all=tracks.flatMap(t=>t.points.filter(p=>p?.xyz));
  if(!all.length){blank(x,w,h);return;}
  const ranges=[0,1,2].map(i=>extent(all.map(p=>p.xyz[i])));
  const center=ranges.map(([a,b])=>(a+b)/2), size=Math.max(.035,...ranges.map(([a,b],i)=>all.some(p=>p.xyz[i]!==all[0].xyz[i])?b-a:0));
  const scale=zoom*Math.min(w,h)*.69/size;
  const view=xyz=>{
    const [a,b,c]=xyz.map((v,i)=>v-center[i]);
    let u,v;
    if(projection==='XY') [u,v]=[a,b];
    else if(projection==='XZ') [u,v]=[a,c];
    else if(projection==='YZ') [u,v]=[b,c];
    else{u=a*Math.cos(yaw)-b*Math.sin(yaw);v=c*Math.cos(pitch)-(a*Math.sin(yaw)+b*Math.cos(yaw))*Math.sin(pitch);}
    return [w/2+scale*u,h/2-scale*v];
  };
  const o=center.map((v,i)=>v-size*.5);
  x.lineWidth=1.3;
  ['X','Y','Z'].forEach((letter,i)=>{
    const p=o.slice();p[i]+=size;
    const [u,v]=view(p);
    x.strokeStyle=['#ae5961','#3d8b73','#5777be'][i];x.fillStyle=x.strokeStyle;
    x.beginPath();x.moveTo(...view(o));x.lineTo(u,v);x.stroke();x.fillText(letter,u+6,v-7);
  });
  for(const track of tracks){
    x.strokeStyle=track.color;x.fillStyle=track.color;x.lineWidth=track.ghost?1.3:2.4;x.globalAlpha=track.ghost?.42:1;
    x.beginPath();let active=false,last=-Infinity,nearest=null;
    for(const p of track.points){
      if(!p?.xyz){active=false;continue;}
      if(active&&p.t-last<.11)x.lineTo(...view(p.xyz));else x.moveTo(...view(p.xyz));
      active=true;last=p.t;
      if(!nearest||Math.abs(p.t-time)<Math.abs(nearest.t-time)) nearest=p;
    }
    x.stroke();x.globalAlpha=1;
    if(nearest&&!track.ghost&&Math.abs(nearest.t-time)<.045){x.beginPath();x.arc(...view(nearest.xyz),5,0,Math.PI*2);x.fill();}
  }
  x.fillStyle=ink;x.fillText('座標単位 m',12,h-16);
}
