(function(){
"use strict";
/* ---------- basics ---------- */
const LET=['C','C♯','D','E♭','E','F','F♯','G','A♭','A','B♭','B'];
const SOL=['ド','ド♯','レ','ミ♭','ミ','ファ','ファ♯','ソ','ラ♭','ラ','シ♭','シ'];
const FULL_LET=['C','C♯ / D♭','D','D♯ / E♭','E','F','F♯ / G♭','G','G♯ / A♭','A','A♯ / B♭','B'];
const FULL_SOL=['ド','ド♯ / レ♭','レ','レ♯ / ミ♭','ミ','ファ','ファ♯ / ソ♭','ソ','ソ♯ / ラ♭','ラ','ラ♯ / シ♭','シ'];
let LOW=48, HIGH=84;
const pc=m=>((m%12)+12)%12;
const isBlack=m=>[1,3,6,8,10].includes(pc(m));
const KEYMAP={a:60,w:61,s:62,e:63,d:64,f:65,t:66,g:67,y:68,h:69,u:70,j:71,k:72,o:73,l:74,p:75,';':76,"'":77};
const KEYMAP_INV={}; Object.keys(KEYMAP).forEach(k=>KEYMAP_INV[KEYMAP[k]]=k.toUpperCase());

const store={
  get(k,d){try{const v=localStorage.getItem('kenban:'+k);return v==null?d:JSON.parse(v)}catch(e){return d}},
  set(k,v){try{localStorage.setItem('kenban:'+k,JSON.stringify(v))}catch(e){}}
};
let labelMode=store.get('labels','letters');
const nm=p=>labelMode==='solfege'?SOL[p]:LET[p];
const toastEl=document.getElementById('toast');
let toastT; function toast(msg){toastEl.textContent=msg;clearTimeout(toastT);toastT=setTimeout(()=>toastEl.textContent='',6000);}
/* ---------- server + practice tracking ---------- */
function csrf(){const m=document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/); return m?decodeURIComponent(m[1]):'';}
async function api(path,opts={}){
  const r=await fetch(path,{credentials:'same-origin',...opts,headers:{'Content-Type':'application/json','X-CSRFToken':csrf(),...(opts.headers||{})}});
  const data=await r.json().catch(()=>({}));
  if(!r.ok) throw Object.assign(new Error(data.error||('The server returned an error ('+r.status+').')),{status:r.status});
  return data;
}
const OUTBOX='kenban:outbox';
const readOutbox=()=>{try{return JSON.parse(localStorage.getItem(OUTBOX)||'[]');}catch(e){return [];}};
const writeOutbox=a=>{try{localStorage.setItem(OUTBOX,JSON.stringify(a.slice(-200)));}catch(e){}};
async function sendSession(s){
  try{await api('/api/sessions/',{method:'POST',body:JSON.stringify(s),keepalive:true});}
  catch(e){if(!e.status||e.status>=500){const a=readOutbox(); a.push(s); writeOutbox(a);}}
}
async function flushOutbox(){const a=readOutbox(); if(!a.length) return; writeOutbox([]); for(const s of a) await sendSession(s);}
const SOURCE_NAMES={ptr:'screen',kbd:'computer-keyboard',midi:'usb',ble:'bluetooth'};
let lastSource='screen';
const Tracker={cur:null,resume:null,pending:Promise.resolve(),
  start(activity,meta={}){
    if(this.cur&&this.cur.activity===activity){Object.assign(this.cur.meta,meta);return;}
    this.end(); this.resume=[activity,meta];
    this.cur={activity,meta:{...meta},lesson:LESSONS[current]?LESSONS[current].title:'',started:Date.now(),last:Date.now(),correct:0,wrong:0,extra:0,notes:0,rt:[],off:[],conf:{},missed:{},sources:{}};
  },
  _c(){if(!this.cur&&this.resume) this.start(...this.resume); return this.cur;},
  note(){const c=this._c(); if(!c)return; c.notes++; c.last=Date.now(); c.sources[lastSource]=(c.sources[lastSource]||0)+1;},
  hit(label,rt,off){const c=this._c(); if(!c)return; c.correct++; c.last=Date.now(); if(rt!=null&&rt<30000)c.rt.push(Math.round(rt)); if(off!=null)c.off.push(Math.round(off));},
  miss(expected,played){const c=this._c(); if(!c)return; c.wrong++; c.last=Date.now(); c.missed[expected]=(c.missed[expected]||0)+1; if(played){const k=expected+' → '+played; c.conf[k]=(c.conf[k]||0)+1;}},
  extra(){const c=this._c(); if(!c)return; c.extra++; c.last=Date.now();},
  end(final){
    const c=this.cur; this.cur=null; if(final) this.resume=null;
    if(!c||(c.correct+c.wrong===0&&c.notes<5)) return this.pending;
    const avg=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:null, half=Math.floor(c.rt.length/2);
    const top=o=>Object.entries(o).sort((a,b)=>b[1]-a[1]).slice(0,15);
    const src=Object.entries(c.sources).sort((a,b)=>b[1]-a[1])[0];
    this.pending=sendSession({activity:c.activity,lesson:c.lesson,meta:c.meta,started_at:new Date(c.started).toISOString(),
      duration_sec:Math.max(1,(c.last-c.started)/1000),input_source:src?src[0]:'screen',correct:c.correct,wrong:c.wrong,extra:c.extra,
      notes_played:c.notes,avg_response_ms:avg(c.rt),timing_mean_ms:avg(c.off),timing_mean_abs_ms:avg(c.off.map(Math.abs)),
      details:{response_first_half_ms:half?avg(c.rt.slice(0,half)):null,response_second_half_ms:half?avg(c.rt.slice(half)):null,
        early_notes:c.off.filter(x=>x<-60).length,late_notes:c.off.filter(x=>x>60).length,confusions:top(c.conf),missed_targets:top(c.missed)}});
    return this.pending;
  }
};
setInterval(()=>{if(Tracker.cur&&Date.now()-Tracker.cur.last>90000) Tracker.end();},15000);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden') Tracker.end();});


/* ---------- sound ---------- */
let ctx=null, master=null;
function audio(){
  if(!ctx){
    const AC=window.AudioContext||window.webkitAudioContext; ctx=new AC();
    master=ctx.createGain(); master.gain.value=0.55;
    const comp=ctx.createDynamicsCompressor(); comp.threshold.value=-14; comp.ratio.value=4;
    master.connect(comp); comp.connect(ctx.destination);
  }
  if(ctx.state==='suspended') ctx.resume();
  return ctx;
}
function playNote(m,t=0,dur=1.4,vel=0.8){
  const c=audio(); const start=c.currentTime+Math.max(0,t); const f=440*Math.pow(2,(m-69)/12);
  const g=c.createGain(); const filt=c.createBiquadFilter(); filt.type='lowpass';
  filt.frequency.setValueAtTime(Math.min(9000,f*7),start);
  filt.frequency.setTargetAtTime(Math.max(500,f*2.2),start,0.35);
  const peak=0.28*vel;
  g.gain.setValueAtTime(0,start);
  g.gain.linearRampToValueAtTime(peak,start+0.006);
  g.gain.setTargetAtTime(peak*0.3,start+0.006,0.35);
  g.gain.setTargetAtTime(0,start+Math.max(0.12,dur),0.09);
  [[1,'triangle',1],[2,'sine',0.32],[3,'sine',0.1],[4,'sine',0.05]].forEach(([mul,type,amp])=>{
    const o=c.createOscillator(); o.type=type; o.frequency.value=f*mul;
    const og=c.createGain(); og.gain.value=amp; o.connect(og); og.connect(filt);
    o.start(start); o.stop(start+Math.max(0.12,dur)+0.6);
  });
  filt.connect(g); g.connect(master);
}

/* ---------- keyboard ---------- */
const keysEl=document.getElementById('keys'), kbScroll=document.getElementById('kbScroll');
const kbEl=document.querySelector('.kb');
let keyEls={}, whites=[];
let dragging=false;
function makeKey(m,cls){
  const el=document.createElement('button'); el.type='button'; el.className='key '+cls; el.dataset.m=m;
  const lbl=document.createElement('span'); lbl.className='lbl'; el.appendChild(lbl);
  el.addEventListener('pointerdown',e=>{e.preventDefault();dragging=e.pointerType==='mouse';noteOn(m,'ptr');});
  el.addEventListener('pointerenter',()=>{if(dragging)noteOn(m,'ptr');});
  el.addEventListener('click',e=>{if(e.detail===0)noteOn(m,'ptr');});
  keyEls[m]=el; return el;
}
window.addEventListener('pointerup',()=>dragging=false);
function buildKeyboard(lo,hi){
  LOW=lo; HIGH=hi; keysEl.innerHTML=''; keyEls={}; whites=[];
  for(let m=lo;m<=hi;m++) if(!isBlack(m)) whites.push(m);
  whites.forEach(m=>{const el=makeKey(m,'white'); if(m===60){const d=document.createElement('span');d.className='mc';el.appendChild(d);} keysEl.appendChild(el);});
  for(let m=lo;m<=hi;m++) if(isBlack(m)){
    const el=makeKey(m,'black'); const wi=whites.indexOf(m-1);
    el.style.left=((wi+1)/whites.length*100)+'%'; el.style.width=(100/whites.length*0.6)+'%'; keysEl.appendChild(el);
  }
  const minW=Math.max(860,whites.length*24+24); kbEl.style.minWidth=minW+'px'; kbEl.style.maxWidth=Math.max(1260,minW)+'px';
  refreshLabels();
  requestAnimationFrame(()=>{const el=keyEls[60]||keyEls[lo]; kbScroll.scrollLeft=el.offsetLeft-kbScroll.clientWidth/2+80;});
}
function refreshLabels(){
  for(const m in keyEls){
    const el=keyEls[m], p=pc(+m), lbl=el.querySelector('.lbl');
    let t='';
    if(labelMode==='letters') t=LET[p]+(p===0?(+m/12-1):'');
    else if(labelMode==='solfege') t=SOL[p];
    else if(labelMode==='computer') t=KEYMAP_INV[m]||'';
    lbl.textContent=t;
    el.setAttribute('aria-label',FULL_LET[p]+(+m===60?' (middle C)':''));
  }
}
buildKeyboard(48,84);

function clearMarks(keepScale=true){
  for(const m in keyEls){const el=keyEls[m]; el.classList.remove('target','hit','miss','lh'); if(!keepScale)el.classList.remove('scale'); delete el.dataset.finger;}
}
function setTargets(notes,fingers){notes.forEach((m,i)=>{const el=keyEls[m]; if(!el)return; el.classList.add('target'); if(fingers&&fingers[i])el.dataset.finger=fingers[i];});}
function setLH(m,finger){const el=keyEls[m]; if(!el)return; el.classList.add('lh'); if(finger)el.dataset.finger=finger;}
function flash(m,cls,ms=380){const el=keyEls[m]; if(!el)return; el.classList.add(cls); setTimeout(()=>el.classList.remove(cls),ms);}

let handler=null;
function noteOn(m,src){
  lastSource=SOURCE_NAMES[src]||'screen'; Tracker.note();
  if(src!=='midi'&&src!=='ble') playNote(m);
  const el=keyEls[m]; if(el){el.classList.add('down'); setTimeout(()=>el.classList.remove('down'),170);}
  if(handler) handler(m);
}
document.addEventListener('keydown',e=>{
  if(e.repeat||e.metaKey||e.ctrlKey||e.altKey) return;
  const tg=e.target; if(tg&&(tg.tagName==='SELECT'||tg.tagName==='TEXTAREA'||(tg.tagName==='INPUT'&&tg.type!=='range'))) return;
  const m=KEYMAP[e.key.toLowerCase()]; if(m!=null){e.preventDefault(); noteOn(m,'kbd');}
});

/* ---------- MIDI ---------- */
const midiBtn=document.getElementById('midi');
midiBtn.addEventListener('click',async()=>{
  if(!navigator.requestMIDIAccess){toast('This browser can’t read a digital piano. Chrome or Edge on a computer can.');return;}
  try{
    const acc=await navigator.requestMIDIAccess();
    const hook=()=>{let n=0; acc.inputs.forEach(inp=>{inp.onmidimessage=ev=>{const [st,note,vel]=ev.data; if((st&0xf0)===0x90&&vel>0) noteOn(note,'midi');}; n++;});
      midiBtn.textContent=n?'USB piano connected':'USB piano';
      toast(n?'Your piano is connected. Play on it and the app follows along.':'No piano found. Plug it in by USB, then press Connect again.');};
    hook(); acc.onstatechange=hook;
  }catch(err){toast('Couldn’t connect. Plug the piano in by USB and allow MIDI access when the browser asks.');}
});

/* ---------- Bluetooth MIDI (BLE-MIDI over Web Bluetooth) ---------- */
const BLE_SVC='03b80e5a-ede8-4b33-a751-6ce34ec4c700', BLE_CHR='7772e5db-3868-4112-a1a9-f2669d106bf3';
const bleBtn=document.getElementById('ble'); let bleDev=null, bleShowAll=false;
function parseBleMidi(d){
  // Packet: header byte, then [timestamp byte][status][data...] with running status allowed.
  let i=1, run=0, sysex=false;
  while(i<d.length){
    let b=d[i];
    if(b&0x80){                       // timestamp-low byte
      i++; if(i>=d.length) break; b=d[i];
      if(b&0x80){                     // status byte
        i++;
        if(b===0xF0){sysex=true; continue;}
        if(b===0xF7){sysex=false; continue;}
        if(b>=0xF8) continue;         // real-time (clock, active sensing)
        if(b>=0xF0){run=0; continue;}
        run=b;
      }
      continue;
    }
    if(sysex||!run){i++; continue;}
    const ty=run&0xF0, len=(ty===0xC0||ty===0xD0)?1:2;
    const a=d[i], v=len===2?d[i+1]:0; i+=len;
    if(ty===0x90&&v>0) noteOn(a,'ble');
  }
}
bleBtn.addEventListener('click',async()=>{
  if(!navigator.bluetooth){toast('This browser can’t use Bluetooth pianos. Use Chrome or Edge on a computer or an Android phone.');return;}
  if(bleDev&&bleDev.gatt.connected){bleDev.gatt.disconnect();return;}
  try{
    // Some budget pianos don't advertise the MIDI service, so they only appear in the full device list.
    bleDev=await navigator.bluetooth.requestDevice(bleShowAll?{acceptAllDevices:true,optionalServices:[BLE_SVC]}:{filters:[{services:[BLE_SVC]}]});
    bleDev.addEventListener('gattserverdisconnected',()=>{bleBtn.textContent='Bluetooth piano'; toast('Bluetooth piano disconnected.');});
    const server=await bleDev.gatt.connect();
    let svc;
    try{svc=await server.getPrimaryService(BLE_SVC);}
    catch(e){bleDev.gatt.disconnect(); toast('“'+(bleDev.name||'That device')+'” doesn’t offer Bluetooth MIDI. Make sure the piano’s Bluetooth is on, then try again and pick the piano.'); return;}
    const chr=await svc.getCharacteristic(BLE_CHR);
    chr.addEventListener('characteristicvaluechanged',e=>{const v=e.target.value; parseBleMidi(new Uint8Array(v.buffer,v.byteOffset,v.byteLength));});
    await chr.startNotifications();
    bleBtn.textContent=(bleDev.name||'Piano')+' connected';
    toast('Connected over Bluetooth. Play on your piano and the app follows along. Press the button again to disconnect.');
  }catch(err){
    if(err&&err.name==='NotFoundError'){ // picker closed without choosing
      if(!bleShowAll){bleShowAll=true; toast('Piano not in the list? Click Bluetooth piano again to show every nearby Bluetooth device.');}
      return;}
    toast('Couldn’t connect over Bluetooth. Turn on the piano’s Bluetooth MIDI, close other piano apps that may be using it, and try again.');
  }
});

/* ---------- labels select ---------- */
const labSel=document.getElementById('labels'); labSel.value=labelMode;
labSel.addEventListener('change',()=>{labelMode=labSel.value; store.set('labels',labelMode); refreshLabels(); if(LESSONS[current].onLabels) LESSONS[current].onLabels();});

/* ---------- helpers ---------- */
let seqTimers=[];
function stopSeq(){seqTimers.forEach(clearTimeout); seqTimers=[];}
function playSeq(steps,bpm,after){
  stopSeq(); audio(); const beat=60/bpm; let t=0.05;
  steps.forEach(s=>{const d=(s.dur||1)*beat;
    s.notes.forEach(n=>playNote(n,t,d*0.95,0.75));
    seqTimers.push(setTimeout(()=>{clearMarks(); setTargets(s.notes,s.fingers); if(s.lh!=null)setLH(s.lh);},t*1000));
    t+=d;});
  seqTimers.push(setTimeout(()=>{if(after)after();},t*1000+150));
}
function makeRunner({steps,matchPC=false,onStep,onDone,track=false}){
  let i=0, got=new Set(), shownAt=Date.now();
  const label=s=>s.label||s.notes.map(noteName).join('+');
  function show(){clearMarks(); if(i>=steps.length){if(onDone)onDone();return;} const s=steps[i]; shownAt=Date.now(); setTargets(s.notes,s.fingers); if(onStep)onStep(i,s);}
  function press(m){
    if(i>=steps.length) return; const s=steps[i];
    const ok=matchPC?s.notes.some(n=>pc(n)===pc(m)):s.notes.includes(m);
    if(ok){
      got.add(matchPC?pc(m):m); if(keyEls[m]) keyEls[m].classList.add('hit');
      const need=matchPC?new Set(s.notes.map(pc)).size:s.notes.length;
      if(got.size>=need){if(track)Tracker.hit(label(s),Date.now()-shownAt); got=new Set(); i++; setTimeout(show,200);}
    }else if(!(s.allow&&s.allow.includes(pc(m)))){flash(m,'miss'); if(track)Tracker.miss(label(s),matchPC?LET[pc(m)]:noteName(m));}
  }
  return {press,show,skip(){got=new Set();i++;show();},reset(){i=0;got=new Set();show();},get i(){return i}};
}
function seg(el,opts,val,onChange){
  el.innerHTML=opts.map(([v,l])=>`<button type="button" class="segb" data-v="${v}" aria-pressed="${v===val}">${l}</button>`).join('');
  el.onclick=e=>{const b=e.target.closest('.segb'); if(!b)return; el.querySelectorAll('.segb').forEach(x=>x.setAttribute('aria-pressed',x===b)); onChange(b.dataset.v);};
}
const QUAL={'':[0,4,7],m:[0,3,7],'7':[0,4,7,10],maj7:[0,4,7,11],m7:[0,3,7,10]};
const QNAME={'':'major',m:'minor','7':'dominant 7th',maj7:'major 7th',m7:'minor 7th'};
function parseChord(s){
  const t=s.match(/^([A-G])([#b♯♭]?)(maj7|m7|m|7)?$/);
  let r={C:0,D:2,E:4,F:5,G:7,A:9,B:11}[t[1]]+((t[2]==='#'||t[2]==='♯')?1:(t[2]==='b'||t[2]==='♭')?-1:0);
  r=(r+12)%12; const q=t[3]||''; return {root:r,q,pcs:QUAL[q].map(i=>(r+i)%12)};
}
function voice(up,prev,lh){
  const cands=[];
  for(let b=Math.max(57,lh+1);b<=69;b++){
    if(!up.includes(pc(b))) continue;
    cands.push([b,...up.filter(p=>p!==pc(b)).map(p=>b+((p-pc(b)+12)%12))].sort((a,c)=>a-c));
  }
  let best=cands[0],bc=Infinity;
  for(const c of cands){
    const avg=c.reduce((a,b)=>a+b,0)/c.length;
    const cost=prev&&prev.length===c.length?c.reduce((s,n,k)=>s+Math.abs(n-prev[k]),0)+Math.abs(avg-64)*0.15:Math.abs(avg-64);
    if(cost<bc){bc=cost;best=c;}
  }
  return best;
}
const fingersFor=rh=>rh.length===3?((rh[2]-rh[1]===5)?[1,2,5]:[1,3,5]):[1,2,3,5];
const PROGS=[
  {id:'oudou',jp:'王道進行',en:'Royal Road',roman:'IV – V – iii – vi',chords:['F','G','Em','Am'],beats:[4,4,4,4],
   desc:'The most-used progression in J-pop and anime songs. Bittersweet and hopeful at once: it keeps pulling forward and never quite settles, which is why it suits big emotional choruses.'},
  {id:'komuro',jp:'小室進行',en:'Komuro progression',roman:'vi – IV – V – I',chords:['Am','F','G','C'],beats:[4,4,4,4],
   desc:'Named after producer Tetsuya Komuro. It starts in a minor, slightly wistful place and climbs to a bright landing. A staple of 90s J-pop that still drives a lot of anime and vocaloid music.'},
  {id:'canon',jp:'カノン進行',en:'Canon progression',roman:'I – V – vi – iii – IV – I – IV – V',chords:['C','G','Am','Em','F','C','F','G'],beats:[4,4,4,4,4,4,4,4],
   desc:'Borrowed from Pachelbel’s Canon. Warm, nostalgic and steady, with a bass line that walks down step by step. A favourite for ballads and graduation songs.'},
  {id:'marusa',jp:'丸サ進行',en:'Just the Two of Us progression',roman:'IVmaj7 – III7 – vim7 – v7 I7',chords:['Fmaj7','E7','Am7','Gm7','C7'],beats:[4,4,4,2,2],
   desc:'The smooth, city-pop flavoured loop behind a lot of recent J-pop. Seventh chords give it that jazzy, late-night colour. Your right hand plays three notes; the left hand covers the root.'}
];
function buildProg(p){let prev=null; return p.chords.map(n=>{const c=parseChord(n); const up=c.pcs.length>3?c.pcs.slice(1):c.pcs; const lh=48+c.root; const rh=voice(up,prev,lh); prev=rh; return {name:n,lh,rh,pcs:c.pcs,fingers:fingersFor(rh)};});}

const Player={iv:null,vt:[],
  start(o){
    this.stop(); const c=audio(); let ci=0,b=0,next=c.currentTime+0.12;
    this.iv=setInterval(()=>{
      const spb=60/o.bpm();
      while(next<c.currentTime+0.15){
        const ch=o.chords[ci],beats=o.beats[ci],t=Math.max(0,next-c.currentTime),pat=o.pattern(),v=o.vol||1;
        if(b===0) playNote(ch.lh,t,beats*spb*0.98,0.75*v);
        if(pat==='hold'&&b===0) ch.rh.forEach(n=>playNote(n,t,beats*spb*0.98,0.5*v));
        if(pat==='ballad'&&b%2===0) ch.rh.forEach(n=>playNote(n,t,Math.min(2,beats-b)*spb*0.95,0.5*v));
        if(pat==='pop') ch.rh.forEach(n=>{playNote(n,t,spb*0.42,(b===0?0.55:0.4)*v); playNote(n,t+spb/2,spb*0.42,0.3*v);});
        const ci0=ci,b0=b; this.vt.push(setTimeout(()=>o.onBeat&&o.onBeat(ci0,b0),t*1000));
        if(this.vt.length>64) this.vt=this.vt.slice(-32);
        next+=spb; b++; if(b>=beats){b=0;ci=(ci+1)%o.chords.length;}
      }
    },25);
  },
  stop(){clearInterval(this.iv); this.iv=null; this.vt.forEach(clearTimeout); this.vt=[];},
  get on(){return !!this.iv;}
};

/* ---------- progress & tabs ---------- */
const done=store.get('done',{});
function markDone(i){if(done[i])return; done[i]=true; store.set('done',done); renderTabs(); toast('Lesson '+(i+1)+' complete. Nice work.');}
const tabsEl=document.getElementById('tabs'), panel=document.getElementById('panel');
let current=0, cleanup=null;
function renderTabs(){
  tabsEl.innerHTML=LESSONS.map((L,i)=>`<button class="tab${done[i]?' done':''}" role="tab" aria-selected="${i===current}" data-i="${i}">${L.num?`<span class="n">${done[i]?'✓':L.num}</span>`:''}${L.title}</button>`).join('');
}
tabsEl.addEventListener('click',e=>{const b=e.target.closest('.tab'); if(b) open(+b.dataset.i);});
function open(i){
  if(cleanup){cleanup();cleanup=null;}
  Tracker.end(true);
  handler=null; Player.stop(); stopSeq(); clearMarks(false);
  current=i; store.set('lesson',i); renderTabs();
  panel.innerHTML=''; cleanup=LESSONS[i].render(panel)||null;
}

/* ---------- MIDI files ---------- */
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const noteName=m=>LET[pc(m)]+(Math.floor(m/12)-1);
function decodeText(bytes){
  for(const enc of ['utf-8','shift_jis']){try{return new TextDecoder(enc,{fatal:true}).decode(bytes);}catch(e){}}
  let s=''; bytes.forEach(b=>s+=String.fromCharCode(b)); return s;
}
function parseMidi(buf){
  const u=new Uint8Array(buf); let p=0;
  const need=n=>{if(p+n>u.length) throw new Error('the file looks damaged or incomplete.');};
  const u8=()=>{need(1);return u[p++];};
  const u16=()=>{need(2);const v=(u[p]<<8)|u[p+1];p+=2;return v;};
  const u32=()=>{need(4);const v=((u[p]<<24)>>>0)+(u[p+1]<<16)+(u[p+2]<<8)+u[p+3];p+=4;return v;};
  const id=()=>{need(4);const s=String.fromCharCode(u[p],u[p+1],u[p+2],u[p+3]);p+=4;return s;};
  const vlq=()=>{let v=0,b,k=0;do{b=u8();v=v*128+(b&0x7f);}while((b&0x80)&&++k<4);return v;};
  if(u.length<14||id()!=='MThd') throw new Error('it isn’t a standard MIDI file.');
  const hl=u32(); u16(); const ntr=u16(), div=u16(); p=8+hl;
  if(div&0x8000) throw new Error('it uses SMPTE timing, which isn’t supported.');
  const tpq=div||480, tempos=[], sigs=[], parts=new Map(); let lastTick=0;
  for(let t=0;t<ntr&&p+8<=u.length;t++){
    const cid=id(), len=u32(), end=Math.min(u.length,p+len);
    if(cid!=='MTrk'){p=end;continue;}
    let tick=0,run=0,tname=''; const open={};
    while(p<end){
      tick+=vlq(); let st=u[p];
      if(st&0x80){p++; if(st<0xf0) run=st;} else st=run;
      if(st===0xff){const ty=u8(),l=vlq();
        if(ty===0x51&&l>=3) tempos.push({tick,us:(u[p]<<16)|(u[p+1]<<8)|u[p+2]});
        else if(ty===0x58&&l>=2) sigs.push({tick,num:u[p],den:Math.pow(2,u[p+1])});
        else if(ty===0x03&&!tname) tname=decodeText(u.subarray(p,Math.min(end,p+l))).trim();
        p+=l;}
      else if(st===0xf0||st===0xf7){const l=vlq(); p+=l;}
      else if(st>=0x80){
        const ty=st&0xf0,ch=st&15,a=u8(),b=(ty===0xc0||ty===0xd0)?0:u8();
        if(ch===9) continue;
        const key=ch*128+a;
        if(ty===0x90&&b>0){(open[key]||(open[key]=[])).push({tick,v:b});}
        else if(ty===0x80||ty===0x90){const q=open[key]; if(q&&q.length){const s0=q.shift(), pk=t*16+ch;
          if(!parts.has(pk)) parts.set(pk,{track:t,ch,name:'',notes:[]});
          parts.get(pk).notes.push({tk:s0.tick,tkEnd:tick,m:a,v:s0.v/127}); if(tick>lastTick) lastTick=tick;}}
      } else break;
    }
    parts.forEach(pt=>{if(pt.track===t&&!pt.name) pt.name=tname;});
    p=end;
  }
  tempos.sort((a,b)=>a.tick-b.tick);
  const tm=[{tick:0,us:500000,sec:0}];
  tempos.forEach(x=>{const pr=tm[tm.length-1]; if(x.tick===pr.tick){pr.us=x.us;return;} tm.push({tick:x.tick,us:x.us,sec:pr.sec+(x.tick-pr.tick)*pr.us/1e6/tpq});});
  const t2s=tk=>{let i=tm.length-1; while(i>0&&tm[i].tick>tk) i--; const s0=tm[i]; return s0.sec+(tk-s0.tick)*s0.us/1e6/tpq;};
  const all=[...parts.values()].filter(pt=>pt.notes.length);
  const list=all.map((pt,i)=>{
    pt.notes.forEach(n=>{n.t=t2s(n.tk); n.d=Math.max(0.08,t2s(n.tkEnd)-n.t);});
    pt.notes.sort((a,b)=>a.t-b.t);
    let lo=127,hi=0,sum=0; pt.notes.forEach(n=>{lo=Math.min(lo,n.m);hi=Math.max(hi,n.m);sum+=n.m;});
    pt.lo=lo; pt.hi=hi; pt.avg=sum/pt.notes.length; pt.id=i;
    const sameTrack=all.filter(x=>x.track===pt.track).length>1;
    pt.name=(pt.name||('Track '+(pt.track+1)))+(sameTrack?' (channel '+(pt.ch+1)+')':'');
    return pt;
  });
  const sig=sigs.sort((a,b)=>a.tick-b.tick)[0]||{num:4,den:4};
  return {tpq,parts:list,t2s,lastTick,barTicks:tpq*4*sig.num/sig.den,duration:t2s(lastTick)};
}
function b64(buf){let s='';const u=new Uint8Array(buf);for(let i=0;i<u.length;i+=0x8000)s+=String.fromCharCode.apply(null,u.subarray(i,i+0x8000));return btoa(s);}
function unb64(str){const s=atob(str);const u=new Uint8Array(s.length);for(let i=0;i<s.length;i++)u[i]=s.charCodeAt(i);return u.buffer;}
let SONG=null;
function makeSong(buf,name){
  const mid=parseMidi(buf);
  if(!mid.parts.length) throw new Error('it has no notes a piano can play (it may only contain drums).');
  const assign={}; mid.parts.forEach(pt=>assign[pt.id]='off');
  const piano=mid.parts.filter(pt=>/piano|pno|pf|ピアノ/i.test(pt.name));
  if(mid.parts.length===1) assign[mid.parts[0].id]='split';
  else if(piano.length===1) assign[piano[0].id]='split';
  else if(piano.length===2){const [a,b]=piano.sort((x,y)=>y.avg-x.avg); assign[a.id]='R'; assign[b.id]='L';}
  else {const ps=[...mid.parts].sort((a,b)=>b.avg-a.avg); assign[ps[0].id]='R'; assign[ps[ps.length-1].id]='L';}
  return {mid,name,assign};
}

/* ---------- lessons ---------- */
const HINT=['C is just left of a group of two black keys.','C♯ / D♭ is the first black key in a group of two.','D sits between the two black keys.','D♯ / E♭ is the second black key in a group of two.','E is just right of a group of two black keys.','F is just left of a group of three black keys.','F♯ / G♭ is the first black key in a group of three.','G sits between the first and second black keys of a group of three.','G♯ / A♭ is the middle black key in a group of three.','A sits between the second and third black keys of a group of three.','A♯ / B♭ is the last black key in a group of three.','B is just right of a group of three black keys.'];

const LESSONS=[
{num:1,title:'Find the keys',render(p){
  p.innerHTML=`<div class="grid">
    <div class="prose">
      <h2>Find your way around</h2>
      <p>A piano is the same 12 notes repeated over and over. The black keys are your map: they come in groups of <b>two</b> and <b>three</b>.</p>
      <ul>
        <li><b>C</b> (ド) is always just left of a group of two black keys.</li>
        <li><b>D</b> (レ) sits between the two.</li>
        <li><b>F</b> (ファ) is always just left of a group of three.</li>
      </ul>
      <p>The C closest to the middle of your piano, usually right under the brand name, is <b>middle C</b>. It has a small dot on the keyboard below. Every lesson here starts from it.</p>
      <div class="row"><button class="btn ghost" id="showC" type="button">Show every C</button><button class="btn ghost" id="showLand" type="button">Show C, D and F</button></div>
      <p class="muted">Tip: on a computer you can also play with the A, S, D, F… row (black keys on W, E, T, Y, U).</p>
    </div>
    <div class="card">
      <h3>Key finder</h3>
      <div id="mode"></div>
      <p class="center muted" style="margin:18px 0 4px">Press this note, in any octave</p>
      <div class="big" id="t"></div><div class="sub" id="ta"></div>
      <div class="stats"><div><b id="sc">0</b>correct</div><div><b id="ss">0</b>streak</div><div><b id="sb">0</b>best streak</div></div>
      <p class="fb" id="fb" aria-live="polite"></p>
      <div class="row" style="justify-content:center"><button class="btn ghost" id="reveal" type="button">Show me</button><button class="btn ghost" id="skip" type="button">New note</button></div>
    </div></div>`;
  let mode=store.get('findMode','white'), target=null, streak=0, correct=0, best=store.get('findBest',0), shownAt=Date.now();
  Tracker.start('key-finder',{label:'Key finder'});
  const $=s=>p.querySelector(s), tEl=$('#t'), taEl=$('#ta'), fb=$('#fb');
  const upd=()=>{$('#sc').textContent=correct;$('#ss').textContent=streak;$('#sb').textContent=best;};
  function next(){
    const pool=(mode==='white'?[0,2,4,5,7,9,11]:[...Array(12).keys()]).filter(x=>x!==target);
    target=pool[Math.floor(Math.random()*pool.length)];
    tEl.textContent=FULL_LET[target]; tEl.classList.toggle('long',FULL_LET[target].length>2); taEl.textContent=FULL_SOL[target];
    clearMarks(); fb.textContent=''; shownAt=Date.now();
  }
  seg($('#mode'),[['white','White keys'],['all','All 12 notes']],mode,v=>{mode=v;store.set('findMode',v);next();});
  handler=m=>{
    if(pc(m)===target){
      if(keyEls[m]) keyEls[m].classList.add('hit');
      Tracker.hit(FULL_LET[target],Date.now()-shownAt); streak++; correct++; if(streak>best){best=streak;store.set('findBest',best);}
      fb.textContent=['Yes!','Got it.','Right.','That’s the one.','Nice.'][correct%5];
      upd(); if(correct===10) markDone(0); setTimeout(next,450);
    }else{Tracker.miss(FULL_LET[target],FULL_LET[pc(m)]); flash(m,'miss'); streak=0; upd(); fb.textContent=`That was ${FULL_LET[pc(m)]}. ${HINT[target]}`;}
  };
  $('#reveal').onclick=()=>{clearMarks(); for(let m=LOW;m<=HIGH;m++) if(pc(m)===target) setTargets([m]); fb.textContent=HINT[target];};
  $('#skip').onclick=next;
  $('#showC').onclick=()=>{clearMarks(); for(let m=LOW;m<=HIGH;m++) if(pc(m)===0) setTargets([m]);};
  $('#showLand').onclick=()=>{clearMarks(); for(let m=LOW;m<=HIGH;m++) if([0,2,5].includes(pc(m))) setTargets([m]);};
  upd(); next();
}},

{num:2,title:'Hand position',render(p){
  const fmap={60:1,62:2,64:3,65:4,67:5};
  const S=(n,f,d)=>n.map((x,i)=>({notes:[x],fingers:[f[i]],dur:d?d[i]:1}));
  const EX=[
    {id:'rh5',title:'Right hand: five-finger walk',desc:'Thumb (1) on middle C, one finger per key. Walk up to G with your pinky (5), then back down.',steps:S([60,62,64,65,67,65,64,62,60],[1,2,3,4,5,4,3,2,1])},
    {id:'rh135',title:'Right hand: skipping',desc:'Fingers 1, 3 and 5 only. This is the shape of a C major chord, which you’ll use constantly later.',steps:S([60,64,67,64,60,64,67],[1,3,5,3,1,3,5])},
    {id:'lh5',title:'Left hand: five-finger walk',desc:'Left pinky (5) on the C below middle C. Walk up to G with your thumb (1), then back down.',steps:S([48,50,52,53,55,53,52,50,48],[5,4,3,2,1,2,3,4,5])},
    {id:'both',title:'Both hands together',desc:'Both hands move up together. Pinky and thumb start the left and right hand on C, an octave apart.',steps:[48,50,52,53,55,53,52,50,48].map((l,i)=>({notes:[l,l+12],fingers:[[5,4,3,2,1,2,3,4,5][i],[1,2,3,4,5,4,3,2,1][i]]}))},
    {id:'ode',title:'First tune: Ode to Joy',desc:'Beethoven’s melody fits entirely under your five right-hand fingers. Hold the last note a little longer.',steps:S([64,64,65,67,67,65,64,62,60,60,62,64,64,62,62],[64,64,65,67,67,65,64,62,60,60,62,64,64,62,62].map(n=>fmap[n]),[1,1,1,1,1,1,1,1,1,1,1,1,1.5,.5,2])}
  ];
  const exDone=store.get('exDone',{});
  let sel=0, runner=null;
  p.innerHTML=`<div class="grid">
    <div class="prose">
      <h2>Hands on the keys</h2>
      <p>Your fingers have numbers: <b>thumb is 1, pinky is 5</b>, on both hands. The number on each pink key tells you which finger to use.</p>
      <ul>
        <li>Sit so your forearms are level with the keys, elbows a little away from your body.</li>
        <li>Curve your fingers as if holding a small ball, and play with the fingertips.</li>
        <li>Go slowly. Even, relaxed notes beat fast ones every time.</li>
      </ul>
      <p>Practising on your own piano? Play each pink key there, then press <b>Next note</b> here. With a digital piano connected by USB, the app follows you on its own.</p>
    </div>
    <div class="card">
      <div class="exlist" id="exl" role="radiogroup" aria-label="Exercises"></div>
      <p id="exd" style="margin:14px 0 0"></p>
      <div class="dots" id="dots"></div>
      <p class="status" id="st" aria-live="polite"></p>
      <div class="row"><button class="btn ghost" id="ls" type="button">Listen</button><button class="btn pink" id="go" type="button">Start practice</button><button class="btn ghost" id="nx" type="button" disabled>Next note</button></div>
    </div></div>`;
  const $=s=>p.querySelector(s), st=$('#st');
  function list(){
    $('#exl').innerHTML=EX.map((e,i)=>`<button type="button" role="radio" class="exitem" aria-checked="${i===sel}" data-i="${i}"><span>${e.title}</span>${exDone[e.id]?'<span class="ok">✓</span>':''}</button>`).join('');
  }
  function dots(k){$('#dots').innerHTML=EX[sel].steps.map((_,j)=>`<span class="${j<k?'past':j===k?'now':''}"></span>`).join('');}
  function choose(i){
    sel=i; runner=null; handler=null; stopSeq(); list(); $('#exd').textContent=EX[i].desc; st.textContent=''; $('#nx').disabled=true;
    const s=EX[i].steps[0]; clearMarks(); setTargets(s.notes,s.fingers); dots(0);
  }
  $('#exl').onclick=e=>{const b=e.target.closest('.exitem'); if(b) choose(+b.dataset.i);};
  $('#ls').onclick=()=>{handler=null; runner=null; $('#nx').disabled=true; st.textContent='Listen and watch the keys.'; playSeq(EX[sel].steps,80,()=>{st.textContent='Your turn: press Start practice.';});};
  $('#go').onclick=()=>{
    stopSeq(); const ex=EX[sel]; Tracker.start('exercise:'+ex.id,{label:ex.title});
    runner=makeRunner({track:true,steps:ex.steps,onStep:i=>{dots(i); st.textContent=`Note ${i+1} of ${ex.steps.length}`;},
      onDone:()=>{dots(ex.steps.length); st.textContent='Done! Play it again until it feels easy, then try the next one.'; exDone[ex.id]=true; store.set('exDone',exDone); list(); $('#nx').disabled=true; if(EX.every(e=>exDone[e.id])) markDone(1);}});
    handler=runner.press; runner.show(); $('#nx').disabled=false;
  };
  $('#nx').onclick=()=>{if(runner) runner.skip();};
  choose(0);
}},

{num:3,title:'Chords',render(p){
  let root=store.get('chRoot',0), q=store.get('chQ',''), quiz=null;
  p.innerHTML=`<div class="grid">
    <div class="prose">
      <h2>Your first chords</h2>
      <p>A chord is a few notes played together. Almost every J-pop song is a melody sitting on top of chords, so they are the fastest way to start sounding like real music.</p>
      <p>Chords are built by counting <b>half-steps</b>, which means moving to the very next key, black or white.</p>
      <ul>
        <li><b>Major</b> (bright): root, up 4, up 3. C major is C E G.</li>
        <li><b>Minor</b> (sad, tender): root, up 3, up 4. A minor is A C E.</li>
        <li><b>7th chords</b> add one more note on top for a jazzier colour.</li>
      </ul>
      <p>Right hand plays the pink keys with fingers 1, 3 and 5. Left hand plays the blue root note with finger 5.</p>
    </div>
    <div>
      <div class="card">
        <h3>Chord builder</h3>
        <div class="roots" id="roots"></div>
        <div style="margin-top:10px" id="qs"></div>
        <div class="chordname" id="cn" style="margin-top:16px"></div>
        <div class="muted" id="cq"></div>
        <div class="notes" id="cnotes"></div>
        <div class="row"><button class="btn" id="pl" type="button">Hear it</button></div>
      </div>
      <div class="card">
        <h3>Chord quiz</h3>
        <p class="muted" style="margin:0">Play the chord shown, any octave, any order. These six chords cover a huge share of J-pop in the key of C.</p>
        <div class="big" id="qz" style="margin-top:10px">?</div>
        <p class="fb" id="qfb" aria-live="polite"></p>
        <div class="row" style="justify-content:center"><button class="btn pink" id="qgo" type="button">Start quiz</button><button class="btn ghost" id="qshow" type="button" disabled>Show me</button></div>
      </div>
    </div></div>`;
  const $=s=>p.querySelector(s);
  function rootBtns(){$('#roots').innerHTML=LET.map((n,i)=>`<button type="button" class="rootb" aria-pressed="${i===root}" data-r="${i}">${labelMode==='solfege'?SOL[i]:n}</button>`).join('');}
  function voicing(r,qq){const base=60+r; const rh=QUAL[qq].map(i=>base+i); return {rh,lh:48+r,fingers:rh.length===3?[1,3,5]:[1,2,3,5]};}
  function show(){
    const v=voicing(root,q); $('#cn').textContent=LET[root]+(q==='m'?'m':q); $('#cq').textContent=QNAME[q];
    $('#cnotes').textContent=QUAL[q].map(i=>nm((root+i)%12)).join('  ');
    if(!quiz){clearMarks(); setTargets(v.rh,v.fingers); setLH(v.lh,5);}
  }
  $('#roots').onclick=e=>{const b=e.target.closest('.rootb'); if(!b)return; root=+b.dataset.r; store.set('chRoot',root); rootBtns(); stopQuiz(); show(); hear();};
  seg($('#qs'),[['','Major'],['m','Minor'],['7','7'],['maj7','maj7'],['m7','m7']],q,v=>{q=v; store.set('chQ',q); stopQuiz(); show(); hear();});
  function hear(){const v=voicing(root,q); audio(); playNote(v.lh,0,1.8,0.6); v.rh.forEach((n,i)=>playNote(n,0.12*i,1.8-0.12*i,0.6)); v.rh.forEach(n=>playNote(n,0.75,1.6,0.6));}
  $('#pl').onclick=hear;
  const POOL=['C','Dm','Em','F','G','Am']; let qn=null, got=new Set(), qc=0, qAt=0;
  function stopQuiz(){quiz=null; handler=null; $('#qz').textContent='?'; $('#qfb').textContent=''; $('#qshow').disabled=true; $('#qgo').textContent='Start quiz';}
  function nextQ(){qAt=Date.now(); const pool=POOL.filter(x=>x!==qn); qn=pool[Math.floor(Math.random()*pool.length)]; quiz=parseChord(qn); got=new Set(); $('#qz').textContent=qn; $('#qfb').textContent=''; clearMarks();}
  $('#qgo').onclick=()=>{Tracker.start('chord-quiz',{label:'Chord quiz'}); qc=0; $('#qshow').disabled=false; $('#qgo').textContent='Restart quiz'; nextQ();
    handler=m=>{ if(!quiz)return;
      if(quiz.pcs.includes(pc(m))){got.add(pc(m)); if(keyEls[m])keyEls[m].classList.add('hit');
        if(got.size===quiz.pcs.length){Tracker.hit(qn,Date.now()-qAt); qc++; $('#qfb').textContent=qc+' right. '+(qc>=6?'You know your basic chords!':'Next one…'); if(qc===6)markDone(2); setTimeout(nextQ,700);}}
      else{Tracker.miss(qn,LET[pc(m)]); flash(m,'miss'); got=new Set(); clearMarks(); $('#qfb').textContent=`${FULL_LET[pc(m)]} isn’t in ${qn}. It’s ${quiz.pcs.map(nm).join(', ')}. Start the chord again.`;}
    };};
  $('#qshow').onclick=()=>{if(!quiz)return; const v=voicing(quiz.root,quiz.q); clearMarks(); setTargets(v.rh,v.fingers);};
  rootBtns(); show();
  LESSONS[2].onLabels=()=>{rootBtns(); show();};
}},

{num:4,title:'J-pop progressions',render(p){
  let sel=0, prog=null, built=null, bpm=store.get('bpm',76), pat=store.get('pat','ballad'), runner=null, loops=0;
  p.innerHTML=`<div class="prose" style="margin-bottom:22px"><h2>The chord loops behind J-pop</h2>
    <p>Most J-pop songs are built from a handful of chord progressions that repeat through the verse and chorus, usually moved into a different key. Learn these four in C and you’ll start hearing them everywhere, including in the songs you want to play.</p></div>
    <div class="grid">
      <div class="proglist" id="pl"></div>
      <div class="card">
        <div class="pjp" id="pj"></div><h2 id="pe" style="font-size:1.25rem;margin:2px 0 0"></h2>
        <div class="roman" id="pr"></div><p id="pd" style="margin:0"></p>
        <div class="chips" id="chips"></div><div class="beats" id="beats"></div>
        <div class="row"><button class="btn" id="play" type="button">Play loop</button>
          <label class="tempo">Tempo <input type="range" id="bpm" min="50" max="132" value="${bpm}"> <output id="bo">${bpm}</output> BPM</label></div>
        <div class="row"><span class="muted">Right-hand rhythm</span><span id="pat"></span></div>
        <div class="row"><button class="btn pink" id="wait" type="button">Practice: wait for me</button><button class="btn ghost" id="nx" type="button" disabled>Next chord</button></div>
        <p class="status" id="st" aria-live="polite"></p>
        <div class="legend"><span><span class="sw pink"></span>right hand</span><span><span class="sw blue"></span>left hand (root)</span></div>
      </div></div>`;
  const $=s=>p.querySelector(s), st=$('#st');
  function chipNow(i){p.querySelectorAll('.chip').forEach((c,k)=>c.classList.toggle('now',k===i));}
  function showChord(i){const c=built[i]; clearMarks(); setTargets(c.rh,c.fingers); setLH(c.lh,5); chipNow(i);}
  function beatsUI(n,b){$('#beats').innerHTML=Array.from({length:n},(_,k)=>`<span class="${k===b?'on':''}"></span>`).join('');}
  function stopAll(){Player.stop(); runner=null; handler=null; $('#play').textContent='Play loop'; $('#nx').disabled=true; $('#wait').textContent='Practice: wait for me';}
  function choose(i){
    stopAll(); sel=i; prog=PROGS[i]; built=buildProg(prog); loops=0;
    $('#pl').innerHTML=PROGS.map((g,k)=>`<button type="button" class="prog" aria-pressed="${k===i}" data-i="${k}"><div class="jp">${g.jp}</div><div class="en">${g.en}  ·  ${g.chords.join(' ')}</div></button>`).join('');
    $('#pj').textContent=prog.jp; $('#pe').textContent=prog.en; $('#pr').textContent=prog.roman; $('#pd').textContent=prog.desc;
    $('#chips').innerHTML=prog.chords.map(c=>`<span class="chip">${c}</span>`).join(''); beatsUI(4,-1); st.textContent=''; showChord(0);
  }
  $('#pl').onclick=e=>{const b=e.target.closest('.prog'); if(b) choose(+b.dataset.i);};
  $('#bpm').oninput=e=>{bpm=+e.target.value; $('#bo').textContent=bpm; store.set('bpm',bpm);};
  seg($('#pat'),[['hold','Hold'],['ballad','Ballad'],['pop','Pop 8ths']],pat,v=>{pat=v;store.set('pat',v);});
  $('#play').onclick=()=>{
    if(Player.on){stopAll(); return;}
    stopAll(); $('#play').textContent='Stop';
    st.textContent='Watch the keys and play along, or just listen first.';
    Player.start({chords:built,beats:prog.beats,bpm:()=>bpm,pattern:()=>pat,onBeat:(ci,b)=>{if(b===0)showChord(ci); beatsUI(prog.beats[ci],b);}});
  };
  $('#wait').onclick=()=>{
    stopAll(); loops=0; $('#wait').textContent='Restart practice'; $('#nx').disabled=false;
    const steps=built.map(c=>({notes:c.rh,fingers:c.fingers,lh:c.lh,allow:[pc(c.lh)],label:c.name}));
    Tracker.start('progression:'+prog.id,{label:prog.jp+' ('+prog.en+')'});
    runner=makeRunner({track:true,steps,matchPC:true,
      onStep:(i,s)=>{setLH(s.lh,5); chipNow(i); st.textContent=`Play ${prog.chords[i]} with your right hand. Any octave works.`;},
      onDone:()=>{loops++; st.textContent=loops>=2?'Two full loops. You’ve got this progression!':'One full loop. Go round again!'; if(loops===2)markDone(3); setTimeout(()=>runner&&runner.reset(),900);}});
    handler=runner.press; runner.show();
  };
  $('#nx').onclick=()=>{if(runner)runner.skip();};
  choose(sel);
  return ()=>Player.stop();
}},

{num:5,title:'Jam',render(p){
  let sel=store.get('jamProg',0), built=null, bpm=store.get('jamBpm',84), count=0;
  const PENTA=[0,2,4,7,9];
  p.innerHTML=`<div class="grid">
    <div class="prose">
      <h2>Make up your own melody</h2>
      <p>Press play and a J-pop chord loop starts. Your right hand improvises on top in the upper half of the keyboard.</p>
      <p>Keys with a <b>dot</b> are the C major pentatonic scale: C D E G A, or ドレミソラ. These five notes sit behind countless J-pop hooks, and none of them clash with the loop. <b>Pink</b> keys are the notes of the chord playing right now, the safest places to land.</p>
      <ul>
        <li>Start with just three neighbouring dotted notes.</li>
        <li>Play a short phrase, repeat it, then change only its last note.</li>
        <li>End each phrase on a pink key and leave a little silence after it.</li>
      </ul>
    </div>
    <div class="card">
      <h3>Backing loop</h3>
      <div id="ps"></div>
      <div class="chips" id="chips"></div>
      <div class="row"><button class="btn pink" id="play" type="button">Start jamming</button>
        <label class="tempo">Tempo <input type="range" id="bpm" min="56" max="132" value="${bpm}"> <output id="bo">${bpm}</output> BPM</label></div>
      <p class="status" id="st" aria-live="polite"></p>
      <div class="legend"><span><span class="sw dot"></span>scale note</span><span><span class="sw pink"></span>chord note now</span></div>
    </div></div>`;
  const $=s=>p.querySelector(s);
  function scaleMarks(){for(let m=60;m<=HIGH;m++) if(PENTA.includes(pc(m))) keyEls[m].classList.add('scale');}
  function choose(i){
    sel=i; store.set('jamProg',i); built=buildProg(PROGS[i]);
    $('#chips').innerHTML=PROGS[i].chords.map(c=>`<span class="chip">${c}</span>`).join('');
    if(Player.on) startLoop();
  }
  seg($('#ps'),PROGS.map((g,k)=>[String(k),g.jp]),String(sel),v=>choose(+v));
  function startLoop(){
    $('#play').textContent='Stop'; Tracker.start('jam:'+PROGS[sel].id,{label:'Jam over '+PROGS[sel].jp});
    Player.start({chords:built,beats:PROGS[sel].beats,bpm:()=>bpm,pattern:()=>'ballad',vol:0.75,onBeat:(ci,b)=>{
      if(b!==0) return; p.querySelectorAll('.chip').forEach((c,k)=>c.classList.toggle('now',k===ci));
      clearMarks(); const pcs=built[ci].pcs; for(let m=72;m<=HIGH;m++) if(pcs.includes(pc(m))) setTargets([m]);
    }});
  }
  $('#play').onclick=()=>{ if(Player.on){Player.stop(); $('#play').textContent='Start jamming'; clearMarks(); return;} startLoop(); };
  $('#bpm').oninput=e=>{bpm=+e.target.value; $('#bo').textContent=bpm; store.set('jamBpm',bpm);};
  handler=m=>{if(!Player.on)return; count++; if(count===40){markDone(4); $('#st').textContent='That’s a real improvisation. Try switching to a different loop.';}};
  scaleMarks(); choose(sel);
  return ()=>{Player.stop(); clearMarks(false);};
}},

{title:'Your songs',render(p){
  const fall=document.getElementById('fall'), g2=fall.getContext('2d');
  let mode=store.get('sMode','play'), hand=store.get('sHand','R'), speed=store.get('sSpeed',60)/100, mute=store.get('sMute',true), loop=false;
  let notes=[], maxDur=0.1, steps=[], si=0, got=new Set(), pos=0, disp=0, playing=false, last=performance.now(), schedIdx=0;
  let stepAt=Date.now(), pendIdx=0, runStart=0, playedRun=false;
  let rStart=0, rEnd=0, bar1=1, bar2=1, nBars=1, raf=0, shown=new Map(), geom={}, cols={}, seeking=false, frameN=0, advancing=false;
  p.innerHTML=`<div class="songtop">
      <div class="prose"><h2>Learn your songs from MIDI files</h2>
        <p>Open a MIDI file (.mid) and its notes fall onto the keys like a rhythm game. Practise one hand at a time, slow it down, loop the bars you keep missing, or switch to <b>Wait for me</b> so the song pauses until you play the right keys.</p>
        <p class="muted">Your file is opened on your device. Nothing is uploaded.</p></div>
      <div class="card drop" id="drop"><p style="margin-top:0"><b>Drop a .mid file here</b></p>
        <button class="btn pink" id="pick" type="button">Open MIDI file</button><input type="file" id="file" accept=".mid,.midi,audio/midi,audio/x-midi" hidden>
        <p class="muted" id="fname" aria-live="polite" style="margin-bottom:0"></p></div>
    </div>
    <div id="songui" hidden><div class="grid">
      <div class="card"><h3>Parts</h3>
        <p class="muted" style="margin-top:0">Choose which part each hand plays. Usually the melody or vocal part goes to the right hand and the bass or piano left hand to the left. Split sends notes from middle C up to the right hand and the rest to the left.</p>
        <div id="parts"></div></div>
      <div class="card"><h3>Practice</h3>
        <div class="row" style="margin-top:0"><span id="mode"></span></div>
        <div class="row"><span id="hand"></span></div>
        <div class="row tempo"><span class="muted">Speed</span><input type="range" id="spd" min="20" max="100" step="5"><output id="so"></output></div>
        <div class="row"><label><input type="checkbox" id="mute">Mute my part while playing along</label></div>
        <div class="row"><span class="muted">Bars</span><input type="number" id="b1" min="1" aria-label="First bar"><span>to</span><input type="number" id="b2" min="1" aria-label="Last bar"><span class="muted" id="nb"></span><label><input type="checkbox" id="loop">Loop</label></div>
        <input type="range" id="seek" class="seek" min="0" max="1000" value="0" aria-label="Song position">
        <div class="row"><button class="btn" id="play" type="button">Play</button><button class="btn ghost" id="nx" type="button">Next</button><button class="btn ghost" id="rst" type="button">Back to bar start</button></div>
        <p class="status" id="st" aria-live="polite"></p></div>
    </div></div>
    <details><summary>Getting good MIDI files</summary>
      <p>MIDI files vary a lot in quality. The easiest to learn from are made for piano, with one part per hand. Files that come with sheet music you’ve bought, or that you export from notation software like MuseScore, tend to be the most accurate. Many free files online are unofficial fan uploads, so stick to sites that have the right to share what they offer.</p>
      <p>For sheet music, Japanese sites rate difficulty: search the song title with <b>ピアノ 初級</b> (piano, beginner). ぷりんと楽譜 (Print Gakufu) and Piascore sell licensed arrangements, often for a few hundred yen.</p></details>
    <details><summary>A practice routine that works</summary><ul>
      <li>Learn 4 bars at a time using the Bars and Loop controls.</li>
      <li>Hands separately first, in Wait for me mode, then Play along at 50–60% speed.</li>
      <li>Only raise the speed once you can play the section twice without mistakes.</li>
      <li>Fifteen minutes a day beats two hours once a week.</li></ul></details>`;
  const $=s=>p.querySelector(s), st=$('#st'), seekEl=$('#seek');
  const lb=(arr,t)=>{let a=0,b=arr.length;while(a<b){const m=(a+b)>>1;if(arr[m].t<t)a=m+1;else b=m;}return a;};
  const mine=n=>hand==='B'||n.h===hand;
  function readCols(){const cs=getComputedStyle(document.documentElement); cols={R:cs.getPropertyValue('--sakura').trim(),L:cs.getPropertyValue('--sky').trim(),line:cs.getPropertyValue('--line').trim(),muted:cs.getPropertyValue('--muted').trim()};}
  function computeGeom(){geom={}; for(const m in keyEls){const el=keyEls[m],w=el.offsetWidth,bl=el.classList.contains('black'); geom[m]={x:bl?el.offsetLeft-w/2:el.offsetLeft,w,bl};}}
  function applyMarks(want){
    shown.forEach((c,m)=>{if(want.get(m)!==c&&keyEls[m]) keyEls[m].classList.remove(c);});
    want.forEach((c,m)=>{if(shown.get(m)!==c&&keyEls[m]) keyEls[m].classList.add(c);});
    shown=want;
  }
  function rebuild(){
    notes=[]; const A=SONG.assign;
    SONG.mid.parts.forEach(pt=>{const a=A[pt.id]; if(a==='off')return; pt.notes.forEach(n=>notes.push({t:n.t,d:n.d,m:n.m,v:n.v,h:a==='split'?(n.m>=60?'R':'L'):a}));});
    notes.sort((a,b)=>a.t-b.t||a.m-b.m);
    maxDur=notes.reduce((x,n)=>Math.max(x,n.d),0.1);
    let lo=48,hi=84;
    if(notes.length){lo=127;hi=0;notes.forEach(n=>{lo=Math.min(lo,n.m);hi=Math.max(hi,n.m);});
      lo-=pc(lo); hi+=(12-pc(hi))%12;
      while(hi-lo<36){if(lo>24)lo-=12; if(hi-lo<36&&hi<108)hi+=12; if(lo<=24&&hi>=108)break;}
      lo=Math.max(21,lo); hi=Math.min(108,hi);}
    shown=new Map(); buildKeyboard(lo,hi); requestAnimationFrame(computeGeom);
    nBars=Math.max(1,Math.ceil(SONG.mid.lastTick/SONG.mid.barTicks));
    $('#b1').max=nBars; $('#b2').max=nBars; $('#nb').textContent='of '+nBars;
    bar1=Math.min(bar1,nBars); bar2=bar2>nBars||bar2<bar1?nBars:bar2; $('#b1').value=bar1; $('#b2').value=bar2;
    updateRange(); buildSteps(); seekTo(Math.max(rStart,Math.min(pos,rEnd-0.01)));
    if(!notes.length) st.textContent='Every part is off. Choose Right, Left or Split for at least one part.';
  }
  function updateRange(){const M=SONG.mid; rStart=M.t2s((bar1-1)*M.barTicks); rEnd=bar2>=nBars?M.duration+0.05:M.t2s(bar2*M.barTicks);}
  function buildSteps(){
    steps=[]; notes.forEach(n=>{if(!mine(n)||n.t<rStart-0.001||n.t>=rEnd)return; const s=steps[steps.length-1];
      if(s&&n.t-s.t<0.045){if(!s.notes.some(x=>x.m===n.m)) s.notes.push({m:n.m,h:n.h});} else steps.push({t:n.t,notes:[{m:n.m,h:n.h}]});});
  }
  function seekTo(x){pos=x; disp=x; schedIdx=lb(notes,x); pendIdx=schedIdx; runStart=x; playedRun=false; stepAt=Date.now(); notes.forEach(n=>n.hit=false); si=Math.min(lb(steps,x-0.001),Math.max(0,steps.length-1)); got=new Set(); clearHits();}
  function clearHits(){for(const m in keyEls) keyEls[m].classList.remove('hit');}
  function startPlay(){audio(); if(pos>=rEnd-0.02||pos<rStart-0.01) seekTo(rStart); playing=true; last=performance.now(); $('#play').textContent='Pause'; st.textContent='Play each note as it lands on the keys.';}
  function stopPlay(){playing=false; $('#play').textContent='Play';}
  function schedule(){
    while(schedIdx<notes.length&&notes[schedIdx].t<pos+0.2*speed){const n=notes[schedIdx++];
      if(n.t<pos-0.05||n.t>=rEnd) continue; if(mute&&mine(n)) continue;
      playNote(n.m,(n.t-pos)/speed,n.d/speed,0.35+0.55*n.v);}
  }
  function advance(){
    const s=steps[si]; if(!s){advancing=false;return;}
    const nx=steps[si+1], tEnd=nx?nx.t:Math.min(rEnd,s.t+2);
    if(hand!=='B') for(let i=lb(notes,s.t-0.001);i<notes.length&&notes[i].t<tEnd;i++){const n=notes[i]; if(!mine(n)) playNote(n.m,(n.t-s.t)/speed,n.d/speed,0.3+0.45*n.v);}
    clearHits(); got=new Set(); si++; stepAt=Date.now();
    if(si>=steps.length){si=0; st.textContent='You played the whole section! Starting it again.';}
    else st.textContent=`Step ${si+1} of ${steps.length}`;
    advancing=false;
  }
  function marks(){
    const want=new Map();
    if(mode==='wait'){const s=steps[si]; if(s) s.notes.forEach(x=>want.set(x.m,x.h==='L'?'lh':'target'));}
    else for(let i=lb(notes,pos-maxDur);i<notes.length&&notes[i].t<=pos+0.01;i++){const n=notes[i]; if(n.t+n.d>pos&&(playing||n.t>=pos-0.01)) want.set(n.m,n.h==='L'?'lh':'target');}
    applyMarks(want);
  }
  function draw(){
    const W=fall.clientWidth,H=fall.clientHeight; if(!W||!H) return; const dpr=window.devicePixelRatio||1;
    if(fall.width!==Math.round(W*dpr)||fall.height!==Math.round(H*dpr)){fall.width=Math.round(W*dpr);fall.height=Math.round(H*dpr);}
    g2.setTransform(dpr,0,0,dpr,0,0); g2.clearRect(0,0,W,H);
    g2.fillStyle=cols.line; for(const m in geom) if(pc(+m)===0) g2.fillRect(geom[m].x,0,1,H);
    const pps=160, P=disp, horizon=H/pps*speed;
    if(rEnd<SONG.mid.duration){const y=H-(rEnd-P)/speed*pps; if(y>0&&y<H){g2.fillStyle=cols.muted; g2.fillRect(0,y,W,2);}}
    for(let i=lb(notes,P-maxDur);i<notes.length&&notes[i].t<P+horizon;i++){
      const n=notes[i],k=geom[n.m]; if(!k) continue;
      const yb=H-(n.t-P)/speed*pps, h=Math.max(5,n.d/speed*pps-2); if(yb-h>H) continue;
      g2.globalAlpha=mine(n)?1:0.25; g2.fillStyle=n.h==='L'?cols.L:cols.R;
      const x=k.x+(k.bl?0:3), w=k.w-(k.bl?0:6);
      if(g2.roundRect){g2.beginPath(); g2.roundRect(x,yb-h,w,h,4); g2.fill();} else g2.fillRect(x,yb-h,w,h);
    }
    g2.globalAlpha=1;
  }
  function frame(now){
    const dt=Math.min(0.1,(now-last)/1000); last=now;
    if(SONG){
      if(mode==='play'&&playing){pos+=dt*speed; schedule(); disp=pos;
        while(pendIdx<notes.length&&notes[pendIdx].t<pos-0.35*speed){const n=notes[pendIdx++]; if(playedRun&&mine(n)&&!n.hit&&n.t>=runStart&&n.t<rEnd) Tracker.miss(noteName(n.m),null);}
        if(pos>=rEnd){if(loop) seekTo(rStart); else {stopPlay(); pos=disp=rEnd; st.textContent='End of the section. Press Play to go again.';}}}
      else if(mode==='wait'){const tg=steps[si]?steps[si].t:pos; disp+=(tg-disp)*Math.min(1,dt*8); pos=disp;}
      if(frameN++%60===0) readCols();
      marks(); draw();
      if(!seeking) seekEl.value=Math.round(pos/Math.max(0.1,SONG.mid.duration)*1000);
    }
    raf=requestAnimationFrame(frame);
  }
  function setModeUI(){
    $('#play').hidden=mode!=='play'; $('#nx').hidden=mode!=='wait';
    st.textContent=mode==='wait'?'Play the lit keys. The song waits for you. On an acoustic piano, play them there and press Next.':'Press Play. Notes fall onto the keys; play each one as it lands.';
  }
  function showSong(){
    $('#songui').hidden=false; fall.hidden=false; $('#fname').textContent=SONG.name;
    $('#parts').innerHTML=SONG.mid.parts.map(pt=>`<div class="part"><div><div class="pn">${esc(pt.name)}</div><div class="pm">${pt.notes.length} notes, ${noteName(pt.lo)} to ${noteName(pt.hi)}</div></div><span class="seg" data-id="${pt.id}"></span></div>`).join('');
    p.querySelectorAll('.part .seg').forEach(el=>{const id=+el.dataset.id; seg(el,[['R','Right'],['L','Left'],['split','Split'],['off','Off']],SONG.assign[id],v=>{SONG.assign[id]=v; stopPlay(); rebuild();});});
    bar1=1; bar2=Infinity; pos=0; stopPlay(); readCols(); rebuild(); setModeUI();
  }
  function load(buf,name){
    try{SONG=makeSong(buf,name); try{localStorage.setItem('kenban:lastMidi',b64(buf)); store.set('lastMidiName',name);}catch(e){} showSong();}
    catch(err){$('#fname').textContent='Couldn’t open that file: '+(err&&err.message&&/[a-z]/.test(err.message)&&err.message.endsWith('.')?err.message:'the file looks damaged or incomplete.');}
  }
  const fileEl=$('#file');
  $('#pick').onclick=()=>fileEl.click();
  fileEl.onchange=()=>{const f=fileEl.files[0]; if(f) f.arrayBuffer().then(b=>load(b,f.name)); fileEl.value='';};
  const drop=$('#drop');
  drop.addEventListener('dragover',e=>{e.preventDefault(); drop.classList.add('over');});
  drop.addEventListener('dragleave',()=>drop.classList.remove('over'));
  drop.addEventListener('drop',e=>{e.preventDefault(); drop.classList.remove('over'); const f=e.dataTransfer.files[0]; if(f) f.arrayBuffer().then(b=>load(b,f.name));});
  seg($('#mode'),[['play','Play along'],['wait','Wait for me']],mode,v=>{mode=v; store.set('sMode',v); stopPlay(); if(SONG){seekTo(pos);} setModeUI();});
  seg($('#hand'),[['R','Right hand'],['L','Left hand'],['B','Both hands']],hand,v=>{hand=v; store.set('sHand',v); if(SONG){buildSteps(); seekTo(pos);}});
  $('#spd').value=Math.round(speed*100); $('#so').textContent=Math.round(speed*100)+'%';
  $('#spd').oninput=e=>{speed=e.target.value/100; $('#so').textContent=e.target.value+'%'; store.set('sSpeed',+e.target.value);};
  $('#mute').checked=mute; $('#mute').onchange=e=>{mute=e.target.checked; store.set('sMute',mute);};
  $('#loop').onchange=e=>{loop=e.target.checked;};
  const barsChanged=()=>{if(!SONG)return; bar1=Math.max(1,Math.min(nBars,parseInt($('#b1').value)||1)); bar2=Math.max(bar1,Math.min(nBars,parseInt($('#b2').value)||nBars)); $('#b1').value=bar1; $('#b2').value=bar2; stopPlay(); updateRange(); buildSteps(); seekTo(rStart);};
  $('#b1').onchange=barsChanged; $('#b2').onchange=barsChanged;
  seekEl.addEventListener('pointerdown',()=>seeking=true);
  seekEl.addEventListener('input',()=>{if(!SONG)return; seeking=true; seekTo(seekEl.value/1000*SONG.mid.duration);});
  seekEl.addEventListener('change',()=>seeking=false);
  window.addEventListener('pointerup',()=>seeking=false);
  $('#play').onclick=()=>{if(!SONG)return; playing?stopPlay():startPlay();};
  $('#nx').onclick=()=>{if(mode==='wait'&&!advancing){advancing=true; advance();}};
  $('#rst').onclick=()=>{if(SONG){stopPlay(); seekTo(rStart);}};
  handler=m=>{
    if(!SONG) return;
    if(mode==='wait'){const s=steps[si]; if(!s||advancing) return;
      songTrack(); const lbl=s.notes.map(x=>noteName(x.m)).join('+');
      if(s.notes.some(x=>x.m===m)){got.add(m); if(keyEls[m]) keyEls[m].classList.add('hit'); if(got.size>=s.notes.length){Tracker.hit(lbl,Date.now()-stepAt); advancing=true; setTimeout(advance,120);}}
      else{flash(m,'miss'); Tracker.miss(lbl,noteName(m));}}
    else if(playing) playHit(m);
  };
  function songTrack(){Tracker.start(`song:${SONG.name}:${mode}:${hand}`,{label:SONG.name+(mode==='wait'?' (wait for me, ':' (play along, ')+({R:'right hand',L:'left hand',B:'both hands'})[hand]+')',song:SONG.name,mode,hand,speed_percent:Math.round(speed*100),bars:[bar1,bar2]});}
  function playHit(m){
    songTrack(); playedRun=true; let best=null,bd=1e9;
    for(let i=lb(notes,pos-0.35*speed);i<notes.length&&notes[i].t<pos+0.35*speed;i++){const n=notes[i]; if(n.m!==m||!mine(n)||n.hit) continue; const dd=Math.abs(n.t-pos); if(dd<bd){bd=dd;best=n;}}
    if(best){best.hit=true; flash(m,'hit',250); Tracker.hit(noteName(m),null,(pos-best.t)/speed*1000);}
    else{flash(m,'miss',200); Tracker.extra();}
  }
  const onResize=()=>computeGeom(); window.addEventListener('resize',onResize);
  if(!SONG){try{const saved=localStorage.getItem('kenban:lastMidi'); if(saved) SONG=makeSong(unb64(saved),store.get('lastMidiName','Last song'));}catch(e){SONG=null;}}
  if(SONG) showSong();
  raf=requestAnimationFrame(frame);
  return ()=>{cancelAnimationFrame(raf); stopPlay(); window.removeEventListener('resize',onResize); fall.hidden=true; if(LOW!==48||HIGH!==84) buildKeyboard(48,84);};
}},
{title:'Progress',render(p){
  p.innerHTML=`<div class="grid">
    <div>
      <div class="card"><h3>Last 7 days</h3><div class="kpis" id="kpis"><p class="muted">Loading…</p></div></div>
      <div class="card"><h3>Minutes practised, last 14 days</h3><div id="chart"></div></div>
      <div class="card"><h3>Notes you mix up most</h3><div id="conf"></div></div>
      <div class="card"><h3>Recent sessions</h3><div id="recent"></div></div>
    </div>
    <div>
      <div class="card"><h3>Teacher’s notes</h3>
        <p class="muted" style="margin-top:0">Claude reads your practice history from the last 30 days and tells you what’s improving and what to work on next.</p>
        <button class="btn pink" id="an" type="button">Analyze my progress</button>
        <p class="status" id="ast" aria-live="polite"></p>
        <div class="report" id="rep"></div>
        <details id="older" hidden><summary>Earlier notes</summary><div id="olderList"></div></details>
      </div>
    </div></div>`;
  const $=s=>p.querySelector(s);
  const fmtDate=iso=>new Date(iso).toLocaleDateString(undefined,{month:'short',day:'numeric'});
  const pct=x=>x==null?'–':Math.round(x*100)+'%';
  function mdLite(src){
    const inline=t=>t.replace(/\*\*(.+?)\*\*/g,'<b>$1</b>').replace(/(^|[^*])\*([^*]+)\*/g,'$1<i>$2</i>');
    let html='',list=false;
    esc(src).split('\n').forEach(raw=>{const l=raw.trim(); const li=l.match(/^(?:[-*•]|\d+\.)\s+(.*)/);
      if(li){if(!list){html+='<ul>';list=true;} html+='<li>'+inline(li[1])+'</li>'; return;}
      if(list){html+='</ul>';list=false;}
      const h=l.match(/^#{1,4}\s+(.*)/); if(h){html+='<h4>'+inline(h[1])+'</h4>'; return;}
      if(l) html+='<p>'+inline(l)+'</p>';});
    if(list) html+='</ul>'; return html;
  }
  function chart(daily){
    const W=560,H=150,bw=W/daily.length, max=Math.max(10,...daily.map(d=>d.minutes));
    $('#chart').innerHTML=`<svg viewBox="0 0 ${W} ${H+22}" width="100%" role="img" aria-label="Minutes practised per day">`+
      daily.map((d,i)=>{const h=d.minutes/max*H; const lbl=new Date(d.date+'T12:00:00').getDate();
        return `<rect x="${i*bw+4}" y="${H-h}" width="${bw-8}" height="${Math.max(h,d.minutes?2:0)}" rx="5" fill="var(--sakura)"><title>${d.date}: ${Math.round(d.minutes)} min</title></rect>
        <rect x="${i*bw+4}" y="${H}" width="${bw-8}" height="2" fill="var(--line)"/>
        <text x="${i*bw+bw/2}" y="${H+17}" text-anchor="middle" font-size="12" fill="var(--muted)">${lbl}</text>`;}).join('')+`</svg>`;
  }
  function render(d){
    const t=d.totals;
    $('#kpis').innerHTML=`<div class="kpi"><b>${t.minutes_week>0&&t.minutes_week<1?'<1':Math.round(t.minutes_week)}</b>minutes</div><div class="kpi"><b>${t.sessions_week}</b>sessions</div>
      <div class="kpi"><b>${pct(t.accuracy_week)}</b>accuracy</div><div class="kpi"><b>${t.streak_days}</b>day streak</div>`;
    chart(d.daily);
    $('#conf').innerHTML=d.confusions.length?'<ul class="plain">'+d.confusions.slice(0,6).map(([k,n])=>`<li><span>Wanted ${esc(k.replace(' → ',', played '))}</span><span class="muted">${n}×</span></li>`).join('')+'</ul>':'<p class="muted">No mix-ups recorded yet. Try the Key finder or a song in Wait for me mode.</p>';
    $('#recent').innerHTML=d.recent.length?'<ul class="plain">'+d.recent.slice(0,10).map(r=>`<li><span>${esc(r.label)}<br><span class="muted">${fmtDate(r.started_at)}, ${Math.max(1,Math.round(r.minutes))} min${r.input_source==='bluetooth'||r.input_source==='usb'?', on your piano':''}</span></span><span>${pct(r.accuracy)}</span></li>`).join('')+'</ul>':'<p class="muted">Nothing yet. Every lesson you do is saved here automatically.</p>';
  }
  function showReports(list){
    if(!list.length){$('#rep').innerHTML=''; return;}
    $('#rep').innerHTML=`<p class="muted">${fmtDate(list[0].created_at)}</p>`+mdLite(list[0].content);
    if(list.length>1){$('#older').hidden=false; $('#olderList').innerHTML=list.slice(1).map(r=>`<div class="old"><p class="muted">${fmtDate(r.created_at)}</p>${mdLite(r.content)}</div>`).join('');}
  }
  const offline=()=>{$('#kpis').innerHTML='<p class="muted">Progress needs the Kenban server. Start it with <b>python manage.py runserver</b> and open <b>http://localhost:8000</b>.</p>'; $('#an').disabled=true;};
  (async()=>{
    try{await Tracker.pending; await flushOutbox(); render(await api('/api/stats/?days=30&tz='+new Date().getTimezoneOffset())); showReports((await api('/api/reports/')).reports);}
    catch(e){if(!e.status) offline(); else $('#kpis').innerHTML=`<p class="muted">${esc(e.message)}</p>`;}
  })();
  $('#an').onclick=async()=>{
    const b=$('#an'); b.disabled=true; $('#ast').textContent='Reading your practice history…';
    try{const r=await api('/api/analyze/',{method:'POST',body:JSON.stringify({tz:new Date().getTimezoneOffset()})}); $('#ast').textContent='';
      showReports((await api('/api/reports/')).reports);}
    catch(e){$('#ast').textContent=e.message;}
    finally{b.disabled=false;}
  };
}}


];

current=Math.min(store.get('lesson',0),LESSONS.length-1);
open(current);
flushOutbox();
})();
