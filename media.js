import {stats} from './core.js';

const MOOV_LIMIT=96*1024*1024;
const SAMPLE_LIMIT=1_000_000;
const asc=(d,o,n)=>String.fromCharCode(...new Uint8Array(d.buffer,d.byteOffset+o,n));
const u=(d,o)=>d.getUint32(o);
const i=(d,o)=>d.getInt32(o);
const u64=(d,o)=>Number(d.getBigUint64(o));
const i64=(d,o)=>Number(d.getBigInt64(o));
const hex=(n,width=2)=>n.toString(16).toUpperCase().padStart(width,'0');
function header(d,pos,max){
  if(pos+8>max) throw Error('動画のボックスヘッダーが途中で終わっています。');
  let size=u(d,pos), h=8;
  if(size===1){
    if(pos+16>max) throw Error('動画の拡張ヘッダーが途中で終わっています。');
    size=u64(d,pos+8);h=16;
  }
  if(size===0) size=max-pos;
  if(!Number.isSafeInteger(size)||size<h) throw Error('動画のボックス長が不正です。');
  return {type:asc(d,pos+4,4),start:pos+h,end:pos+size};
}
function boxes(d,start,end){
  const result=[];
  for(let pos=start;pos<end;){
    const b=header(d,pos,end);
    if(b.end>end) throw Error('動画のボックス境界が不正です。');
    result.push(b);pos=b.end;
  }
  return result;
}
const requireBox=(xs,type)=>{const b=xs.find(x=>x.type===type);if(!b) throw Error(type+' がありません。非断片化の MOV / MP4 原本を使用してください。');return b;};
const children=(d,b)=>boxes(d,b.start,b.end);
function rows(d,b,width){
  const count=u(d,b.start+4);
  if(count>SAMPLE_LIMIT||b.start+8+count*width>b.end) throw Error(b.type+' のテーブル長が不正です。');
  return Array.from({length:count},(_,j)=>b.start+8+j*width);
}
function config(d,stsd){
  const entries=boxes(d,stsd.start+8,stsd.end);
  if(entries.length!==1) throw Error('複数の映像サンプル形式を含む動画には未対応です。');
  const entry=entries[0], width=d.getUint16(entry.start+24),height=d.getUint16(entry.start+26);
  const avc=['avc1','avc3'].includes(entry.type), hevc=['hvc1','hev1'].includes(entry.type);
  if(!avc&&!hevc) throw Error('対応する動画コーデックは AVC (H.264) と HEVC (H.265) です。');
  const c=requireBox(boxes(d,entry.start+78,entry.end),avc?'avcC':'hvcC');
  const bytes=new Uint8Array(d.buffer,d.byteOffset+c.start,c.end-c.start);
  if(!width||!height||width*height>9_000_000||bytes.length<(avc?7:23)) throw Error('映像サイズまたはコーデック設定が範囲外です。');
  let codec;
  if(avc) codec=entry.type+'.'+Array.from(bytes.slice(1,4),n=>hex(n)).join('');
  else {
    const space=['','A','B','C'][bytes[1]>>6], profile=bytes[1]&31, tier=bytes[1]&32?'H':'L', level=bytes[12];
    const compatibility=parseInt(new DataView(bytes.buffer,bytes.byteOffset).getUint32(2).toString(2).padStart(32,'0').split('').reverse().join(''),2);
    const constraints=Array.from(bytes.slice(6,12));while(constraints.at(-1)===0) constraints.pop();
    codec=[entry.type,space+profile,hex(compatibility,1),tier+level,...constraints.map(n=>hex(n))].join('.');
  }
  return {codec,codedWidth:width,codedHeight:height,description:bytes.slice()};
}
export async function inspectMovie(file){
  let data=null, fragmented=false;
  for(let pos=0;pos<file.size;){
    const d=new DataView(await file.slice(pos,pos+16).arrayBuffer());
    const b=header(d,0,d.byteLength);
    // Size 0 extends to the end of the file, not just to this header read.
    const size=u(d,0)===0?file.size-pos:b.end;
    if(size>file.size-pos) throw Error('動画ファイルの末尾が欠けています。');
    if(b.type==='moof') fragmented=true;
    if(b.type==='moov'){
      if(size>MOOV_LIMIT) throw Error('動画の索引が大きすぎます。');
      data=new DataView(await file.slice(pos+b.start,pos+size).arrayBuffer());
    }
    pos+=size;
  }
  if(!data||fragmented) throw Error('非断片化の MOV / MP4 原本を選んでください。');
  const d=data, top=boxes(d,0,d.byteLength);
  if(top.some(b=>b.type==='mvex')) throw Error('断片化された動画には未対応です。');
  const tracks=top.filter(b=>b.type==='trak').map(b=>children(d,b));
  const candidates=tracks.map(t=>({t,m:children(d,requireBox(t,'mdia'))})).filter(({m})=>asc(d,requireBox(m,'hdlr').start+8,4)==='vide');
  if(candidates.length!==1) throw Error('主映像が1トラックの動画を選んでください。');
  const {t,m}=candidates[0], md=requireBox(m,'mdhd');
  const timescale=u(d,md.start+(d.getUint8(md.start)===1?20:12));
  if(!timescale) throw Error('映像タイムスケールが不正です。');
  const trackHeader=requireBox(t,'tkhd'), matrixOffset=trackHeader.start+(d.getUint8(trackHeader.start)===1?52:40);
  const orientation=[i(d,matrixOffset),i(d,matrixOffset+4),i(d,matrixOffset+12),i(d,matrixOffset+16)].map(x=>x/65536);
  const edits=t.find(x=>x.type==='edts');
  const editList=edits?children(d,edits).find(x=>x.type==='elst'):null;
  const movieHeader=requireBox(top,'mvhd'), movieTimescale=u(d,movieHeader.start+(d.getUint8(movieHeader.start)===1?20:12));
  const editVersion=editList?d.getUint8(editList.start):0;
  const editRows=editList?rows(d,editList,editVersion===1?20:12).map(o=>({
    duration:(editVersion===1?u64(d,o):u(d,o))/movieTimescale,
    start:(editVersion===1?i64(d,o+8):i(d,o+4))/timescale,
    rate:i(d,o+(editVersion===1?16:8))/65536
  })):[];
  const table=children(d,requireBox(children(d,requireBox(m,'minf')),'stbl'));
  const decoder=config(d,requireBox(table,'stsd'));
  const sizeTable=requireBox(table,'stsz'), sizeDefault=u(d,sizeTable.start+4), count=u(d,sizeTable.start+8);
  if(!count||count>SAMPLE_LIMIT||(!sizeDefault&&sizeTable.start+12+count*4>sizeTable.end)) throw Error('サンプル数が対応範囲外です。');
  const samples=Array.from({length:count},(_,k)=>({size:sizeDefault||u(d,sizeTable.start+12+k*4)}));
  const offsets=table.find(x=>x.type==='co64')||requireBox(table,'stco');
  const chunkOffsets=rows(d,offsets,offsets.type==='co64'?8:4).map(o=>offsets.type==='co64'?u64(d,o):u(d,o));
  const chunks=rows(d,requireBox(table,'stsc'),12).map(o=>[u(d,o),u(d,o+4),u(d,o+8)]);
  if(chunks[0]?.[0]!==1||chunks.some(([first,n,description],j)=>!n||description!==1||first>chunkOffsets.length||(j>0&&first<=chunks[j-1][0]))) throw Error('映像チャンク表が不正です。');
  let index=0, rule=0;
  for(const [j,start] of chunkOffsets.entries()){
    if(chunks[rule+1]?.[0]===j+1) rule++;
    let at=start;
    for(let k=0;k<chunks[rule][1];k++){
      const s=samples[index++];
      if(!s||!Number.isSafeInteger(at)||s.size<1||s.size>48*1024*1024||at+s.size>file.size) throw Error('サンプル位置が動画の範囲外です。');
      s.offset=at;at+=s.size;
    }
  }
  if(index!==count) throw Error('映像チャンクのサンプル数が一致しません。');
  let clock=0;index=0;
  for(const o of rows(d,requireBox(table,'stts'),8)){
    const n=u(d,o),step=u(d,o+4);
    if(index+n>count) throw Error('DTSテーブルのサンプル数が不正です。');
    for(let k=0;k<n;k++){Object.assign(samples[index++],{pts:clock,duration:step});clock+=step;}
  }
  if(index!==count) throw Error('DTSテーブルのサンプル数が一致しません。');
  const ct=table.find(x=>x.type==='ctts');
  if(ct){
    index=0;
    for(const o of rows(d,ct,8)){
      const n=u(d,o),delta=d.getUint8(ct.start)===1?i(d,o+4):u(d,o+4);
      if(index+n>count) throw Error('PTSテーブルのサンプル数が不正です。');
      for(let k=0;k<n;k++) samples[index++].pts+=delta;
    }
    if(index!==count) throw Error('PTSテーブルのサンプル数が一致しません。');
  }
  const ss=table.find(x=>x.type==='stss');
  const keys=ss?new Set(rows(d,ss,4).map(o=>u(d,o)-1)):null;
  const ordered=samples.map(s=>s.pts).sort((a,b)=>a-b), origin=ordered[0];
  const gaps=ordered.slice(1).map((p,j)=>(p-ordered[j])/timescale);
  const median=stats(gaps.filter(x=>x>0)).median;
  const timestampCounts=new Map();
  samples.forEach((s,j)=>{
    s.t=(s.pts-origin)/timescale;s.us=Math.round(s.t*1e6);s.key=!keys||keys.has(j);
    timestampCounts.set(s.us,(timestampCounts.get(s.us)||0)+1);
  });
  const meta={count,median,fps:median?1/median:null,duration:(ordered.at(-1)-origin)/timescale,
    ptsOrigin:origin/timescale, duplicates:count-timestampCounts.size, gaps:gaps.filter(x=>x>1.5*median).length,
    irregular:gaps.filter(x=>x>0&&Math.abs(x-median)>Math.max(0.00025,median*0.04)).length,edits:editRows,
    codec:decoder.codec,width:decoder.codedWidth,height:decoder.codedHeight,orientation};
  return {samples,decoder,timestampCounts,meta,timescale};
}
export async function decoderSupport(decoder){
  if(typeof VideoDecoder==='undefined') return false;
  try{return (await VideoDecoder.isConfigSupported(decoder)).supported;}catch{return false;}
}
export async function decodeMovie(file,movie,options){
  const {from=0,to=Infinity,stride=1,frame,progress,paused,aborted}=options;
  const samples=movie.samples;
  let first=-1,last=-1;
  const expected=new Map(), repeatedContainer=new Set();
  const selected=samples.filter(s=>s.t>=from-1e-7&&s.t<=to+1e-7).sort((a,b)=>a.t-b.t);
  selected.forEach((s,j)=>{
    if(j%stride!==0)return;
    if(movie.timestampCounts.get(s.us)===1)expected.set(s.us,s);else repeatedContainer.add(s.t);
  });
  samples.forEach((s,j)=>{if(expected.has(s.us)){if(first<0) first=j;last=j;}});
  if(first<0) throw Error('指定範囲に一意のフレームがありません。');
  while(first>0&&!samples[first].key) first--;
  if(!samples[first].key) throw Error('デコード開始用のキーフレームがありません。');
  // Outputs can be reordered. Include the rest of the final GOP so dependent pictures are available.
  while(last+1<samples.length&&!samples[last+1].key) last++;
  const seen=new Set(), duplicateOutputs=new Set();
  let failure;
  if(!(await decoderSupport(movie.decoder))) throw Error('この端末の WebCodecs では '+movie.meta.codec+' をデコードできません。H.264 の原本または別の撮影設定を試してください。');
  const decoder=new VideoDecoder({
    output(videoFrame){
      try{
        const ts=videoFrame.timestamp;
        if(aborted()||failure||!expected.has(ts)) return;
        if(seen.has(ts)){duplicateOutputs.add(ts);return;}
        seen.add(ts);frame(videoFrame,expected.get(ts).t);
      }catch(error){failure=error;}finally{videoFrame.close();}
    },
    error(error){failure=error;}
  });
  const wait=()=>new Promise(resolve=>setTimeout(resolve,15));
  try{
    decoder.configure(movie.decoder);
    let groupStart=-1,groupEnd=-1,groupBuffer;
    for(let j=first;j<=last;j++){
      while((paused()||decoder.decodeQueueSize>=8)&&!aborted()&&!failure) await wait();
      if(aborted()) throw Error('解析を中止しました。');
      if(failure) throw failure;
      const s=samples[j];
      if(s.offset<groupStart||s.offset+s.size>groupEnd){
        groupStart=s.offset;groupEnd=Math.min(file.size,s.offset+Math.max(2*1024*1024,s.size));
        groupBuffer=await file.slice(groupStart,groupEnd).arrayBuffer();
      }
      decoder.decode(new EncodedVideoChunk({type:s.key?'key':'delta',timestamp:s.us,duration:Math.round(s.duration/movie.timescale*1e6)||undefined,data:new Uint8Array(groupBuffer,s.offset-groupStart,s.size)}));
      if(j%24===0){progress?.({decoded:seen.size,target:expected.size,submitted:j-first+1,total:last-first+1});await new Promise(resolve=>setTimeout(resolve,0));}
    }
    await decoder.flush();
    if(aborted()) throw Error('解析を中止しました。');
    if(failure) throw failure;
    return {expected:expected.size,planned:selected.length,decoded:seen.size,missing:expected.size-seen.size,duplicates:duplicateOutputs.size,containerDuplicateTimes:[...repeatedContainer],duplicateTimes:[...duplicateOutputs].map(x=>expected.get(x).t),missingTimes:[...expected].filter(([ts])=>!seen.has(ts)).map(([,s])=>s.t)};
  }finally{if(decoder.state!=='closed') decoder.close();}
}
