// Editor check-in: one script for both pages.
// index.html (data-mode="editor"): each editor's own dashboard, who's working, leaderboard.
// admin/index.html (data-mode="admin"): every pipeline, history, leaderboard, hours, editor approvals.
// Privacy is enforced by firestore.rules, not by this script.
import {initializeApp} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {getAuth,onAuthStateChanged,GoogleAuthProvider,signInWithPopup,signInWithRedirect,createUserWithEmailAndPassword,signInWithEmailAndPassword,sendPasswordResetEmail,sendEmailVerification,updateProfile,signOut} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {initializeFirestore,doc,collection,getDoc,getDocs,setDoc,deleteDoc,onSnapshot,query,where} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import {firebaseConfig} from './config.js';

const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const H=36e5,M=6e4,DAY=24*H;
const NPT=(5*60+45)*M,OPEN=18*H; // Nepal is UTC+5:45; a shift is filed under the Nepal date it started and stays open until check-out
const ST=[['q','Up next'],['e','Editing'],['b','Blocked'],['r','In review'],['d','Delivered']];
const STN=Object.fromEntries(ST);
const RS=[['client','Waiting on client feedback'],['footage','Waiting on footage or assets'],['revisions','Extra revisions'],['scope','Bigger job than expected'],['tech','Tech or render issue'],['other','Other']];
const RSN=Object.fromEntries(RS);
const LB={day:['Today',0],week:['Last 7 days',6],month:['Last 30 days',29]};
const pad=n=>String(n).padStart(2,'0');
const wday=t=>{const d=new Date(t+NPT);return d.getUTCFullYear()+'-'+pad(d.getUTCMonth()+1)+'-'+pad(d.getUTCDate())};
const keyLabel=(k,long)=>new Date(k+'T12:00:00Z').toLocaleDateString([],long?{weekday:'long',month:'long',day:'numeric',timeZone:'UTC'}:{weekday:'short',month:'short',day:'numeric',timeZone:'UTC'});
const tm=t=>new Date(t).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'});
const dayName=t=>new Date(t).toLocaleDateString([],{weekday:'short',month:'short',day:'numeric'});
const dur=ms=>{ms=Math.max(0,ms);const h=Math.floor(ms/H),m=Math.floor(ms%H/M);return h?h+'h '+m+'m':m+'m'};
const hhmm=t=>{const d=new Date(t);return pad(d.getHours())+':'+pad(d.getMinutes())};
const fromHHMM=(v,base)=>{if(!v)return null;const[h,m]=v.split(':').map(Number);const d=new Date(base);d.setHours(h,m,0,0);let t=d.getTime();if(t<base-6*H)t+=DAY;return t};
// job types, ETAs on later days, progress updates
const TY=[['s','Short-form'],['t','Trailer'],['l','Long-form'],['o','Other']],TYN=Object.fromEntries(TY);
const ldate=t=>{const d=new Date(t);return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())};
const dshort=t=>new Date(t).toLocaleDateString([],{weekday:'short',day:'numeric',month:'short'});
const etaTxt=(t,now)=>{
  now=now||Date.now();const k=ldate(t);if(k===ldate(now))return tm(t);if(k===ldate(now+DAY))return 'Tomorrow '+tm(t);
  const days=Math.round((new Date(k+'T12:00')-new Date(ldate(now)+'T12:00'))/DAY);
  return days>0&&days<7?new Date(t).toLocaleDateString([],{weekday:'short'})+' '+tm(t):new Date(t).toLocaleDateString([],{month:'short',day:'numeric'})+', '+tm(t);
};
const farDur=ms=>ms>=DAY?Math.floor(ms/DAY)+'d '+Math.floor(ms%DAY/H)+'h':dur(ms);
// due on a later day than the shift started (and not just a late-night ETA): needs progress updates
const multiDay=(i,base)=>!!i&&i.st!=='d'&&!!i.eta&&ldate(i.eta)>ldate(base)&&i.eta-base>12*H;
const progSince=(i,t)=>Array.isArray(i.prog)&&i.prog.some(p=>p&&p.at>=t);
function progTxt(i,now){
  const a=Array.isArray(i.prog)?i.prog.filter(p=>p&&p.at):[],l=a[a.length-1];if(!l)return '';
  return 'Update '+(ldate(l.at)===ldate(now||Date.now())?tm(l.at):dshort(l.at))+(l.pct?' · '+l.pct+'%':'')+(l.note?' · '+l.note:'');
}
const etaFrom=(key,v)=>{if(!v)return null;if(!key||key===ldate(Date.now()))return fromHHMM(v,Date.now());const[y,m,d]=key.split('-').map(Number),[h,mi]=v.split(':').map(Number);return new Date(y,m-1,d,h,mi).getTime()};
function dayOpts(sel){
  const now=Date.now(),o=[];
  for(let k=0;k<31;k++){const t=now+k*DAY;o.push([ldate(t),k===0?'Today':k===1?'Tomorrow':dshort(t)])}
  if(sel&&sel>o[0][0]&&!o.some(([v])=>v===sel)){const[y,m,d]=sel.split('-').map(Number);o.push([sel,dshort(new Date(y,m-1,d,12).getTime())])}
  return o.map(([v,l])=>`<option value="${v}"${v===sel?' selected':''}>${esc(l)}</option>`).join('');
}
// backlog: projects given but not started; backlog/<uid>/items/<id> = {t,ty,due:'YYYY-MM-DD'|'',at,by:'admin'|'editor'}
const parseLines=v=>String(v||'').split(/\r?\n/).map(l=>l.replace(/^\s*(?:[-*•·]|\d+[.)])\s*/,'').replace(/\s+/g,' ').trim().slice(0,120)).filter(Boolean).slice(0,50);
const dayDiff=k=>Math.round((new Date(k+'T12:00')-new Date(ldate(Date.now())+'T12:00'))/DAY);
function dueTxt(k){const n=dayDiff(k),[y,m,d]=k.split('-').map(Number),t=new Date(y,m-1,d,12);return n===0?'today':n===1?'tomorrow':n>1&&n<7?t.toLocaleDateString([],{weekday:'short'}):t.toLocaleDateString([],{month:'short',day:'numeric'})}
const blSort=(a,b)=>(a[1].due||'9999')<(b[1].due||'9999')?-1:(a[1].due||'9999')>(b[1].due||'9999')?1:(+a[1].at||0)-(+b[1].at||0);
const blDue=b=>b&&/^\d{4}-\d{2}-\d{2}$/.test(b.due||'')?b.due:'';
const tyOpts=sel=>(sel?'':'<option value="">Type…</option>')+TY.map(([v,l])=>`<option value="${v}"${v===sel?' selected':''}>${l}</option>`).join('');
const pctOpts=sel=>'<option value="">How far along?</option>'+[10,20,30,40,50,60,70,80,90].map(p=>`<option value="${p}"${String(p)===String(sel)?' selected':''}>${p}%</option>`).join('');
const clone=o=>JSON.parse(JSON.stringify(o));
const newId=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,7);
const plural=(n,w)=>n+' '+w+(n===1?'':'s');
const ADMIN=document.body.dataset.mode==='admin';
// ETA history: each push back (or removal) of an ETA is kept on the job with its reason
function delayTxt(i){
  const d=Array.isArray(i.delays)?i.delays.filter(x=>x&&typeof x==='object'&&x.from):[];
  if(!d.length)return '';
  const l=d[d.length-1],why=(RSN[l.why]||'Other')+(l.note?': '+l.note:'');
  if(d.length===1)return (l.to?'Pushed back from '+etaTxt(l.from):'ETA removed, was '+etaTxt(l.from))+' · '+why;
  return 'Moved '+d.length+' times, first ETA '+etaTxt(d[0].from)+(l.to?'':', ETA now removed')+' · Latest: '+why;
}
const ME=$('me'),dayIn=$('day');

let fs=null,auth=null,db=null,me=null,myName='',isOwner=false,readOnly=false,boot=false;
let tdocs=new Map(),tSeen=false,tReady=false;   // team/<uid>: public status, no job names
let mine=null,mSeen=false,myOff=null;             // pipes/<my uid>: my private shift
let pdocs=new Map(),pSeen=false,hist=null;        // admin: pipes/*
let reqs=new Map(),mems=new Map();
const bls=new Map(),blSubs=new Map();                // admin: backlog/<uid>/items/*                // admin: requests/*, members/*
let pendDelay=null,names={},pend=null,busy=false,lastMe=null,lbMode='day',pendingName='',authMode='in';
let viewDay=wday(Date.now());

function setToday(){const t=wday(Date.now());if(dayIn)dayIn.max=t;$('today').textContent=keyLabel(t,true);return t}
setToday();if(dayIn)dayIn.value=viewDay;

const say=(id,t)=>{const e=$(id);if(e){e.textContent=t;e.hidden=!t}};
const nm=id=>names[id]||(id===me?'You':'Someone');
const initial=n=>esc((n.trim()[0]||'?').toUpperCase());
const youTag=id=>id===me&&!ADMIN?' <small>(you)</small>':'';
const focusedIn=()=>{const a=document.activeElement;return !!ME&&!!a&&ME.contains(a)&&/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)};

const brkList=s=>Array.isArray(s&&s.breaks)?s.breaks.filter(b=>b&&b.s):[];
const openBrk=s=>{const l=brkList(s),b=l[l.length-1];return b&&!b.e?b:null};
const brkMs=(s,now)=>brkList(s).reduce((t,b)=>t+Math.max(0,(b.e||s.checkOut||now)-b.s),0);
const worked=(s,now)=>s&&s.checkIn?Math.max(0,(s.checkOut||now)-s.checkIn-brkMs(s,now)):0;
// the same from a public team doc, which only carries break totals
const liveWorked=(t,now)=>t&&t.checkIn?Math.max(0,(t.checkOut||now)-t.checkIn-(+t.bms||0)-(t.brk&&!t.checkOut?now-t.brk:0)):0;
const onBreak=s=>!!s&&!s.checkOut&&!!(s.brk||openBrk(s));
function liveState(s,now,today){
  const off=!!s&&Array.isArray(s.offDays)&&s.offDays.includes(today);
  if(!s||!s.checkIn)return off?'dayoff':'none';
  if(!s.checkOut)return now-s.checkIn<OPEN?(onBreak(s)?'break':'work'):'stale';
  return s.date===today||now-s.checkOut<12*H?'out':off?'dayoff':'none';
}
const histState=s=>!s||!s.checkIn?'none':s.checkOut?'out':'stale';
function myState(now){
  if(!mine||!mine.checkIn)return 'none';
  if(!mine.checkOut)return now-mine.checkIn<OPEN?'work':'stale';
  return 'off';
}

/* on-time maths: a job is late once its ETA has passed undelivered (miss sticks even if the ETA moves) */
function calc(items,now){
  let n=0,done=0,onTime=0,lateDone=0,overdue=0;
  for(const i of items){
    n++;
    if(i.st==='d'){done++;if(i.miss||(i.eta&&i.done&&i.done>i.eta))lateDone++;else if(i.eta)onTime++}
    else if(i.miss||(i.eta&&now>i.eta))overdue++;
  }
  return{n,done,onTime,lateDone,overdue};
}
const overdueOf=(t,now)=>(Array.isArray(t.open)?t.open:[]).filter(o=>o&&typeof o==='object'&&(o.miss||(o.eta&&now>o.eta))).length;
function score(t,now,from,to){
  let onTime=0,late=0,done=0;
  for(const[k,v]of Object.entries(t.hist&&typeof t.hist==='object'?t.hist:{})){
    if(!v||k===t.shift)continue;
    const d=String(v.d||'');if(d<from||d>to)continue;
    onTime+=+v.onTime||0;late+=+v.late||0;done+=+v.done||0;
  }
  const d=String(t.date||''),cur=!!t.checkIn&&d>=from&&d<=to;
  if(cur){onTime+=+t.onTime||0;late+=(+t.lateDone||0)+overdueOf(t,now);done+=+t.done||0}
  const due=onTime+late;
  return{onTime,late,done,due,pct:due?onTime/due:null,active:cur||done>0||due>0};
}

function stats(list){if(!$('stats'))return;$('stats').innerHTML=list.map(([l,v,a])=>`<div class="stat${a?' hot':''}"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('')}

/* ---- team status + leaderboard (both pages) ---- */
function srow(id,t,st,now){
  const name=nm(id);let sub;
  if(st==='work')sub='Since '+tm(t.checkIn)+' · '+dur(liveWorked(t,now))+' worked';
  else if(st==='break')sub='On break since '+tm(t.brk)+' · '+dur(now-t.brk);
  else if(st==='out')sub=tm(t.checkIn)+' – '+tm(t.checkOut)+' · '+dur(liveWorked(t,now))+' worked';
  else if(st==='stale')sub='Checked in '+dayName(t.checkIn)+', never checked out';
  else if(st==='dayoff')sub='Off today';
  else sub=t.checkIn?'Last in '+keyLabel(String(t.date||wday(t.checkIn))):'No check-ins yet';
  const pill={work:'Working',break:'On break',stale:"Didn't check out",out:'Checked out',dayoff:'Day off',none:'Not in'}[st];
  return `<li class="k-${st}"><span class="av" aria-hidden="true">${initial(name)}</span><div><span class="nm">${esc(name)}${youTag(id)}</span><span class="sub">${esc(sub)}</span></div><div class="end"><span class="pill">${pill}</span></div></li>`;
}
function renderLb(rows,now){
  if(!$('lb'))return;
  const to=wday(now),from=wday(now-LB[lbMode][1]*DAY);
  $('lbr').textContent=LB[lbMode][0]+(lbMode==='day'?', '+keyLabel(to):', '+keyLabel(from)+' to '+keyLabel(to));
  const L=rows.map(([id,t])=>({id,...score(t,now,from,to)})).filter(r=>r.active);
  L.sort((a,b)=>(b.pct??-1)-(a.pct??-1)||b.onTime-a.onTime||b.done-a.done||nm(a.id).localeCompare(nm(b.id)));
  $('lb').innerHTML=L.length?L.map((r,i)=>{
    const p=r.pct==null?null:Math.round(r.pct*100);
    const sub=(r.due?r.onTime+' of '+r.due+' on time':'Nothing due yet')+(r.done?' · '+r.done+' delivered':'');
    return `<li class="${i===0&&p!=null?'first':''}${p!=null&&p<60?' low':''}"><span class="rk">${p==null?'–':i+1}</span><div><span class="nm">${esc(nm(r.id))}${youTag(r.id)}</span><span class="sub">${esc(sub)}</span></div><b class="pc">${p==null?'—':p+'%'}</b><div class="meter" aria-hidden="true"><i style="width:${p||0}%"></i></div></li>`;
  }).join(''):`<li class="none">${lbMode==='day'?'No one has checked in yet today.':'No shifts in this period yet.'}</li>`;
}
function renderTeam(){
  const now=Date.now(),today=wday(now);
  if(!tSeen){stats(['Working now','On break','Checked out','Day off','Not in','Delivered today','Past ETA'].map(l=>[l,'–']));return}
  const ord={work:0,break:1,stale:2,out:3,dayoff:4,none:5};
  const rows=[...tdocs].map(([id,t])=>[id,t,liveState(t,now,today)]).sort((a,b)=>ord[a[2]]-ord[b[2]]||nm(a[0]).localeCompare(nm(b[0])));
  let work=0,brk=0,out=0,off=0,none=0,del=0,late=0;
  for(const[,t,st]of rows){
    if(st==='work')work++;else if(st==='break')brk++;else if(st==='out')out++;else if(st==='dayoff')off++;else none++;
    if(st==='work'||st==='break'||st==='out'){del+=+t.done||0;late+=overdueOf(t,now)}
  }
  stats([['Working now',work],['On break',brk],['Checked out',out],['Day off',off],['Not in',none],['Delivered today',del],['Past ETA',late,late>0]]);
  if($('rows'))$('rows').innerHTML=rows.length?rows.map(r=>srow(r[0],r[1],r[2],now)).join(''):`<li class="none">No one has checked in yet. Editors show up here after their first check-in.</li>`;
  renderLb(rows,now);
}

/* ---- admin: every pipeline ---- */
function li(i,now,lateOk,rel){
  const late=lateOk&&i.st!=='d'&&i.eta&&now>i.eta;
  let e;
  if(i.st==='d')e=i.done?'Delivered '+tm(i.done):'Delivered';
  else if(i.eta)e='ETA '+etaTxt(i.eta,now)+(rel?(late?' · '+farDur(now-i.eta)+' late':' · in '+farDur(i.eta-now)):(late?' · past ETA':''))+(lateOk&&!late&&i.miss?' · counted late':'');
  else e='No ETA yet';
  const dl=delayTxt(i),pg=progTxt(i,now),ty=TYN[i.ty]?i.ty:'';
  return `<li class="s-${esc(i.st)}${late?' late':''}"><span class="dot"></span><span class="t">${ty?`<span class="tyc t-${ty}">${TYN[ty]}</span>`:''}${esc(i.t)}</span><span class="tag">${esc(STN[i.st]||'')}</span><span class="eta">${esc(e)}</span>${pg?`<span class="pg">${esc(pg)}</span>`:''}${dl?`<span class="dl">${esc(dl)}</span>`:''}</li>`;
}
const openCbl=new Set();
function blBlock(id){
  const items=[...(bls.get(id)||new Map())].sort(blSort),nd=items.find(([,b])=>blDue(b));
  const head=`<span>Backlog</span><span class="count">${items.length}</span>${nd?`<span class="meta">next due ${esc(dueTxt(blDue(nd[1])))}</span>`:''}`;
  const asg=`<button type="button" class="lnk" data-asg="${esc(id)}">Assign</button>`;
  if(!items.length)return `<div class="cbl"><p class="cbh">${head}${asg}</p></div>`;
  return `<div class="cbl"><details data-cbl="${esc(id)}"${openCbl.has(id)?' open':''}><summary class="cbh">${head}</summary>
<ul class="items">${items.map(([k,b])=>{const ty=TYN[b.ty]?b.ty:'',due=blDue(b);return `<li class="s-q${due&&dayDiff(due)<0?' late':''}"><span class="dot"></span><span class="t">${ty?`<span class="tyc t-${ty}">${TYN[ty]}</span>`:''}${esc(b.t)}</span><button type="button" class="rm" data-blrm="${esc(id)}" data-blid="${esc(k)}">Remove</button><span class="eta">${due?'Due '+esc(dueTxt(due)):'No due date'} · ${b.by==='admin'?'assigned by you':'added by editor'}</span></li>`}).join('')}</ul></details>${asg}</div>`;
}
function card(id,s,st,now,isLive){
  s=s||{};
  const items=Array.isArray(s.items)?s.items:[],n=items.length,done=items.filter(i=>i.st==='d').length;
  const moved=items.filter(i=>Array.isArray(i.delays)&&i.delays.length).length;
  const wrap=Math.max(0,...items.filter(i=>i.st!=='d'&&!multiDay(i,s.checkIn||now)).map(i=>i.eta||0));
  const name=nm(id);let sub;
  const bl=brkList(s),ob=openBrk(s)||(s.brk&&!s.checkOut?{s:s.brk}:null);
  if(st==='work')sub='In '+tm(s.checkIn)+' · '+dur(worked(s,now))+' worked so far';
  else if(st==='break')sub='On break since '+tm(ob.s)+' · '+dur(now-ob.s);
  else if(st==='out')sub=tm(s.checkIn)+' – '+tm(s.checkOut)+' · '+dur(worked(s,now))+' worked';
  else if(st==='stale')sub=isLive?'In since '+dayName(s.checkIn)+', '+tm(s.checkIn):'In '+tm(s.checkIn)+' · no check-out';
  else if(st==='dayoff')sub='Off today';
  else sub=isLive&&s.checkIn?'Last in '+keyLabel(String(s.date)):isLive?'No check-ins yet':'No check-in';
  const pill=(isLive?{work:'Working',break:'On break',stale:"Didn't check out",out:'Checked out',dayoff:'Day off',none:'Not in'}:{stale:'No check-out',out:'Worked',none:'Off'})[st];
  const body=st==='none'||st==='dayoff'?'':`<div class="bar" role="img" aria-label="${done} of ${n} delivered"><i style="width:${n?Math.round(done/n*100):0}%"></i></div>
<p class="cnt">${n?done+' of '+n+' delivered':'No jobs listed'}${moved?' · '+plural(moved,'job')+' pushed back':''}${(st==='work'||st==='break')&&wrap?(wrap<now?' · all ETAs passed':' · wraps around '+esc(tm(wrap))):''}</p>
${n?`<ul class="items">${items.map(i=>li(i,now,isLive,st==='work'||st==='break')).join('')}</ul>`:''}
${bl.length?`<p class="brks"><b>Breaks</b>${esc(bl.map(b=>tm(b.s)+'–'+(b.e?tm(b.e):s.checkOut?tm(s.checkOut):'now')).join(', '))} · ${dur(brkMs(s,now))} total</p>`:''}
${s.note?`<p class="note"><b>Note</b>${esc(s.note)}</p>`:''}`;
  return `<article class="card k-${st}"><header><span class="av" aria-hidden="true">${initial(name)}</span><div><span class="nm">${esc(name)}</span><span class="sub">${esc(sub)}</span></div><span class="pill">${pill}</span></header>${body}${isLive&&ADMIN&&mems.has(id)?blBlock(id):''}</article>`;
}
function renderOwn(){
  if(!$('board')||!boot)return;
  const now=Date.now(),today=wday(now);
  if(viewDay!==today)return renderOwnHist();
  $('tod').hidden=true;$('oh').textContent='Team today';$('osub').textContent='Live, '+keyLabel(today,true)+'. Every editor\'s status and full pipeline.';
  if(!pSeen||!tSeen){$('board').innerHTML='<p class="empty">Loading the team…</p>';return}
  const ord={work:0,break:1,stale:2,out:3,dayoff:4,none:5};
  const ids=[...new Set([...mems.keys(),...tdocs.keys(),...pdocs.keys()])];
  const rows=ids.map(id=>{const t=tdocs.get(id),s=pdocs.get(id)||t;return[id,s,liveState(t||s,now,today)]}).sort((a,b)=>ord[a[2]]-ord[b[2]]||nm(a[0]).localeCompare(nm(b[0])));
  $('board').innerHTML=rows.length?rows.map(r=>card(r[0],r[1],r[2],now,true)).join(''):'<p class="empty">No editors yet. Send them the editor page link below and approve them when they sign up.</p>';
}
function renderOwnHist(){
  $('tod').hidden=false;$('oh').textContent='Team on '+keyLabel(viewDay);$('osub').textContent='Every shift filed under '+keyLabel(viewDay,true)+'.';
  if(!hist){$('board').innerHTML='<p class="empty">Loading that day…</p>';return}
  const rows=hist.filter(([,s])=>s&&s.checkIn).sort((a,b)=>a[1].checkIn-b[1].checkIn);
  $('board').innerHTML=rows.length?rows.map(([id,s])=>card(id,s,histState(s),Date.now(),false)).join(''):'<p class="empty">No one checked in that day.</p>';
}
async function loadHist(day){
  hist=null;renderOwn();
  const ids=[...new Set([...mems.keys(),...tdocs.keys(),...pdocs.keys()])];
  const res=await Promise.all(ids.map(id=>db.collection('pipes/'+id+'/days').where('date','==',day).get().then(q=>q.docs.map(x=>[id,x.data()]),()=>[])));
  if(viewDay===day){hist=res.flat();renderOwn()}
}
function renderHours(){
  if(!$('hbody')||!boot)return;
  const now=Date.now(),today=wday(now),f7=wday(now-6*DAY),f30=wday(now-29*DAY);
  const rows=[...tdocs].map(([id,t])=>{
    let a=0,b=0,c=0;const add=(d,ms)=>{if(d>today||d<f30)return;if(d===today)a+=ms;if(d>=f7)b+=ms;c+=ms};
    for(const[k,v]of Object.entries(t.hist&&typeof t.hist==='object'?t.hist:{}))if(v&&k!==t.shift)add(String(v.d||''),+v.ms||0);
    if(t.checkIn)add(String(t.date||''),t.checkOut||now-t.checkIn<OPEN?liveWorked(t,now):0);
    const off=(Array.isArray(t.offDays)?t.offDays:[]).filter(d=>d>=f30&&d<=today).length;
    return{id,a,b,c,off};
  }).sort((x,y)=>y.c-x.c||nm(x.id).localeCompare(nm(y.id)));
  const f=ms=>ms?dur(ms):'–';
  $('hbody').innerHTML=rows.length?rows.map(r=>`<tr><td>${esc(nm(r.id))}</td><td>${f(r.a)}</td><td>${f(r.b)}</td><td>${f(r.c)}</td><td>${r.off||'–'}</td></tr>`).join(''):'<tr><td colspan="5">No shifts yet.</td></tr>';
}
function renderAssign(){
  const sel=$('aed');if(!sel||!boot)return;
  const v=sel.value,m=[...mems].sort((a,b)=>String(a[1].name||'').localeCompare(String(b[1].name||'')));
  sel.innerHTML='<option value="">Pick an editor</option>'+m.map(([id,d])=>`<option value="${esc(id)}">${esc(d.name||d.email||'Editor')}</option>`).join('');
  if(mems.has(v))sel.value=v;
  if(!$('aty').options.length)$('aty').innerHTML=tyOpts('');
}
function renderEditors(){
  if(!$('reqs')||!boot)return;
  const person=d=>`<span><b>${esc(d.name||'No name')}</b><br><span class="sub">${esc(d.email||'')}</span></span>`;
  const r=[...reqs].filter(([id])=>!mems.has(id)).sort((a,b)=>(+a[1].at||0)-(+b[1].at||0));
  $('reqs').innerHTML=r.length?r.map(([id,d])=>`<li>${person(d)}<span class="acts"><button type="button" class="btn sm" data-ok="${esc(id)}">Approve</button><button type="button" class="rm" data-no="${esc(id)}">Decline</button></span></li>`).join(''):'<li class="none">No one waiting.</li>';
  const m=[...mems].sort((a,b)=>String(a[1].name||'').localeCompare(String(b[1].name||'')));
  $('mems').innerHTML=m.length?m.map(([id,d])=>`<li>${person(d)}<button type="button" class="rm" data-rm="${esc(id)}">Remove</button></li>`).join(''):'<li class="none">No editors approved yet.</li>';
}

/* ---- editor: your board ---- */
function wrapTxt(){const w=Math.max(0,...(mine.items||[]).filter(i=>i.st!=='d'&&!multiDay(i,mine.checkIn)).map(i=>i.eta||0));return !w?'':w<Date.now()?' · all your ETAs have passed':' · wrapping up around '+tm(w)}
const isLate=(i,now)=>i.st!=='d'&&i.eta&&now>i.eta;
function delayForm(i,pd,now){
  const k=esc(i.id),when=`<div class="dtrow"><label for="dt-${k}">${pd.set?'ETA':'New ETA'}</label><div class="dtw"><label class="vh" for="dd-${k}">Day</label><select id="dd-${k}" class="dd">${dayOpts(pd.day)}</select><input id="dt-${k}" class="dt" type="time" value="${esc(pd.v||'')}"></div></div>`;
  if(pd.set)return `<div class="dly" role="group" aria-label="Set the ETA"><p class="dq">Set ETA</p>${when}
<div class="dacts"><button type="button" class="btn sm dsave">Save ETA</button><button type="button" class="lnk dcancel">Cancel</button></div>
<p class="err dmsg" role="alert" hidden></p></div>`;
  return `<div class="dly" role="group" aria-label="Update the ETA"><p class="dq">Update ETA <span class="sub">Was due ${esc(etaTxt(i.eta,now))}</span></p>
${when}
<label class="vh" for="dw-${k}">Reason</label><select id="dw-${k}" class="dw"><option value="">Why the delay? Pick a reason</option>${RS.map(([v,l])=>`<option value="${v}"${v===pd.why?' selected':''}>${l}</option>`).join('')}</select>
<label class="vh" for="dn-${k}">Note</label><input id="dn-${k}" class="dn" maxlength="140" placeholder="${pd.why==='other'?'What happened? Needed for Other':'Short note, optional'}" value="${esc(pd.note||'')}">
<div class="dacts"><button type="button" class="btn sm dsave">Save new ETA</button><button type="button" class="lnk dcancel">Keep ${esc(etaTxt(i.eta,now))}</button></div>
<p class="${now>i.eta?'dlate">The old ETA has already passed, so this job counts as late either way.':'dhint">Moving it before it\'s due doesn\'t count against you. Your admin sees the reason.'}</p>
<p class="err dmsg" role="alert" hidden></p></div>`;
}
function progForm(i,pp){
  const k=esc(i.id);
  return `<div class="dly pgf" role="group" aria-label="Progress update"><p class="dq">Progress update <span class="sub">Due ${esc(etaTxt(i.eta))}</span></p>
<label class="vh" for="pp-${k}">How far along</label><select id="pp-${k}" class="ppct">${pctOpts(pp.pct)}</select>
<label class="vh" for="pn-${k}">What's done, what's next</label><input id="pn-${k}" class="pnote" maxlength="200" placeholder="What's done, what's next" value="${esc(pp.note||'')}">
<div class="dacts"><button type="button" class="btn sm psave">Save update</button><button type="button" class="lnk pcancel">Cancel</button></div>
<p class="err pmsg" role="alert" hidden></p></div>`;
}
function dropDelay(){
  if(!pendDelay)return;
  const id=pendDelay.id,i=(mine&&mine.items||[]).find(x=>x.id===id);pendDelay=null;
  const r=document.querySelector('#mylist li[data-id="'+CSS.escape(id)+'"]');if(!r)return;
  const f=r.querySelector('.dly:not(.pgf)');if(f)f.remove();
  const b=r.querySelector('.dopen');if(b)b.hidden=false;
}
function openDelay(r,i){
  if(pendDelay&&pendDelay.id===i.id){const d=r.querySelector('.dt');if(d)d.focus();return}
  if(pendDelay)dropDelay();
  pendDelay={id:i.id,v:i.eta?hhmm(i.eta):'',day:ldate(i.eta||Date.now()),why:'',note:'',set:!i.eta};
  r.insertAdjacentHTML('beforeend',delayForm(i,pendDelay,Date.now()));
  const b=r.querySelector('.dopen');if(b)b.hidden=true;
  const d=r.querySelector('.dt');if(d){d.focus();if(d.showPicker)try{d.showPicker()}catch(e){}}
}
let pendProg=null,coPend=false,coDraft={},lastTy=(()=>{try{return localStorage.getItem('lastTy')||''}catch(e){return ''}})();
function dropProg(){
  if(!pendProg)return;const id=pendProg.id;pendProg=null;
  const r=document.querySelector('#mylist li[data-id="'+CSS.escape(id)+'"]');if(!r)return;
  const f=r.querySelector('.pgf');if(f)f.remove();const b=r.querySelector('.popen');if(b)b.hidden=false;
}
function openProg(r,i){
  if(pendProg&&pendProg.id===i.id)return;
  if(pendProg)dropProg();
  pendProg={id:i.id,pct:'',note:''};
  r.insertAdjacentHTML('beforeend',progForm(i,pendProg));
  const b=r.querySelector('.popen');if(b)b.hidden=true;
  const n=r.querySelector('.pnote');if(n)n.focus();
}
function saveProg(r){
  const i=r&&(mine.items||[]).find(x=>x.id===r.dataset.id);if(!i||!pendProg)return dropProg();
  const note=r.querySelector('.pnote').value.replace(/\s+/g,' ').trim().slice(0,200),pct=+r.querySelector('.ppct').value||0,m=r.querySelector('.pmsg');
  if(!note){m.textContent='Add a short note on what\'s done and what\'s next.';m.hidden=false;r.querySelector('.pnote').focus();return}
  i.prog=[...(Array.isArray(i.prog)?i.prog:[]),{at:Date.now(),pct,note}].slice(-20);pendProg=null;save();renderMe();
}
// check-out asks for progress on unfinished jobs due on a later day
const coNeed=()=>(mine.items||[]).filter(i=>multiDay(i,mine.checkIn)&&!progSince(i,mine.checkIn));
function coView(now){
  const need=coNeed();if(!need.length){coPend=false;return ''}
  return `<section class="cog" aria-label="Progress before check-out"><div><h3>Before you check out</h3><p class="sub">Quick progress update on the ${need.length===1?'job':'jobs'} due on a later day, so your admin knows where ${need.length===1?'it stands':'they stand'}.</p></div>
<ul>${need.map(i=>{const k=esc(i.id),d=coDraft[i.id]||{},ty=TYN[i.ty]?i.ty:'';return `<li data-co="${k}"><p class="ct">${ty?`<span class="tyc t-${ty}">${TYN[ty]}</span>`:''}${esc(i.t)}<span class="sub">Due ${esc(etaTxt(i.eta,now))}</span></p>
<label class="vh" for="cn-${k}">What's done, what's next</label><input id="cn-${k}" class="cnote" maxlength="200" placeholder="What's done, what's next" value="${esc(d.note||'')}">
<label class="vh" for="cp-${k}">How far along</label><select id="cp-${k}" class="cpct">${pctOpts(d.pct)}</select></li>`}).join('')}</ul>
<div class="dacts"><button type="button" id="cosave" class="btn sm">Save and check out</button><button type="button" id="cocancel" class="lnk">Not yet</button></div>
<p class="err" id="coerr" role="alert" hidden></p></section>`;
}
let bl=new Map(),blDirty=false,blDraft='',blDueV='',blTy=lastTy;
function blView(work){
  const items=[...bl].sort(blSort),n=items.length,nd=items.find(([,b])=>blDue(b)),adm=items.filter(([,b])=>b.by==='admin').length;
  const meta=n?(nd?'Next due '+dueTxt(blDue(nd[1])):'No due dates')+(adm?' · '+adm+' from your admin':''):'Nothing waiting';
  const rows=items.map(([k,b])=>{const ty=TYN[b.ty]?b.ty:'',due=blDue(b),dd=due?dayDiff(due):99;
    return `<li class="bli${dd<0?' late':dd<=1?' soon':''}" data-bl="${esc(k)}"${work?' draggable="true"':''}><div class="blm">${ty?`<span class="tyc t-${ty}">${TYN[ty]}</span>`:''}<span class="blt">${esc(b.t)}</span><span class="sub">${due?'Due '+esc(dueTxt(due)):'No due date'}${b.by==='admin'?' · from your admin':''}</span></div><div class="bla">${work?'<button type="button" class="btn sm blgo">Start</button>':''}<button type="button" class="x blx" aria-label="Remove from backlog">×</button></div></li>`}).join('');
  return `<details class="fold blf" data-fold="bl"${openFolds.has('bl')?' open':''}><summary><span>Backlog</span>${n?`<span class="count">${n}</span>`:''}<span class="meta">${esc(meta)}</span></summary><div class="fbody">
${n?`<ul class="bll">${rows}</ul><p class="sub">${work?'Start a project, or drag it onto the board, when you begin it. It counts toward today from then on.':'Check in to start a project from here.'}</p>`:'<p class="sub">Projects you\'ve been given but haven\'t started. They don\'t count toward today until you start them.</p>'}
<form id="bladd" class="bladd" autocomplete="off"><label for="blt" class="vh">Projects to add, one per line</label><textarea id="blt" rows="3" placeholder="Paste projects, one per line">${esc(blDraft)}</textarea>
<div class="blrow"><label for="blty" class="vh">Type of video</label><select id="blty" class="${blTy?'':'empty'}">${tyOpts(blTy)}</select><label for="bldue" class="eta-l">Due</label><input type="date" id="bldue" value="${esc(blDueV)}"><button class="btn sm">Add to backlog</button></div></form>
</div></details>`;
}
async function addBl(){
  const lines=parseLines($('blt').value);if(!lines.length){$('blt').focus();return}
  const ty=$('blty').value;if(!TYN[ty]){$('blty').setCustomValidity('Pick what kind of video these are');$('blty').reportValidity();return}
  const due=$('bldue').value||'',now=Date.now(),b=$('bladd').querySelector('button');b.disabled=true;
  lastTy=blTy=ty;try{localStorage.setItem('lastTy',ty)}catch(e){}
  try{
    await Promise.all(lines.map((t,k)=>db.doc('backlog/'+me+'/items/'+newId()+k).set({t,ty,due,at:now+k,by:'editor'})));
    blDraft='';blDueV='';openFolds.add('bl');renderMe();
  }catch(e){b.disabled=false;fail(e)}
}
async function startBl(id,st){
  const b=bl.get(id);if(!b||!mine||myState(Date.now())!=='work')return;
  if(!ST.some(([v])=>v===st))st='q';
  const now=Date.now(),it={id:newId(),t:String(b.t||'').slice(0,120)||'Untitled',st,ty:TYN[b.ty]?b.ty:'',eta:null};
  if(st==='d')it.done=now;
  (mine.items=mine.items||[]).push(it);bl.delete(id);
  // ask for an ETA straight away, starting from the due date if there is one
  if(st!=='d'){const due=blDue(b);pendDelay={id:it.id,v:'',day:due&&dayDiff(due)>=0&&dayDiff(due)<31?due:ldate(now),why:'',note:'',set:true}}
  save();renderMe();
  const r=document.querySelector('#mylist li[data-id="'+CSS.escape(it.id)+'"]');if(r){r.scrollIntoView({block:'nearest'});const d=r.querySelector('.dt');if(d)d.focus()}
  try{await db.doc('backlog/'+me+'/items/'+id).delete()}catch(e){fail(e)}
}
async function dropBl(id){
  const b=bl.get(id);if(!b)return;
  if(b.by==='admin'&&!confirm('Remove "'+b.t+'" from your backlog? Your admin assigned it.'))return;
  try{await db.doc('backlog/'+me+'/items/'+id).delete()}catch(e){fail(e)}
}
function doCheckout(){
  pendDelay=null;pendProg=null;coPend=false;coDraft={};pStop();
  mine.note=($('note')?$('note').value:'').trim();mine.checkOut=Date.now();
  const b=openBrk(mine);if(b)b.e=mine.checkOut;save();renderMe();
}
function coSave(){
  const now=Date.now(),need=coNeed(),err=$('coerr');
  for(const i of need){
    const d=coDraft[i.id]||{},note=String(d.note||'').replace(/\s+/g,' ').trim();
    if(!note){err.textContent='Add a short note for each job.';err.hidden=false;const n=document.querySelector('[data-co="'+CSS.escape(i.id)+'"] .cnote');if(n)n.focus();return}
  }
  for(const i of need){const d=coDraft[i.id];i.prog=[...(Array.isArray(i.prog)?i.prog:[]),{at:now,pct:+d.pct||0,note:String(d.note).replace(/\s+/g,' ').trim().slice(0,200)}].slice(-20)}
  doCheckout();
}
const LOCK='<svg class="ic" viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M4.5 7V5a3.5 3.5 0 0 1 7 0v2h.5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h.5Zm1.5 0h4V5a2 2 0 0 0-4 0v2Z"/></svg>';
const openFolds=new Set();
let dragId=null;
const fold=(key,title,meta,body)=>`<details class="fold" data-fold="${key}"${openFolds.has(key)?' open':''}><summary><span>${title}</span>${meta?`<span class="meta">${esc(meta)}</span>`:''}</summary><div class="fbody">${body}</div></details>`;
function relTxt(i,now){
  if(i.st==='d')return i.done?'Delivered '+tm(i.done):'Delivered';
  if(!i.eta)return 'No ETA yet';
  return now>i.eta?farDur(now-i.eta)+' late':'in '+farDur(i.eta-now)+(i.miss?' · counted late':'');
}
const CLK='<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 4.6V8l2.3 1.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
function jobCard(i,now){
  const k=esc(i.id),d=i.st==='d',pd=pendDelay&&pendDelay.id===i.id&&!d?pendDelay:null,pp=pendProg&&pendProg.id===i.id&&!d?pendProg:null;
  const dl=delayTxt(i),pg=progTxt(i,now),ty=TYN[i.ty]?i.ty:'',md=multiDay(i,mine.checkIn);
  return `<li data-id="${k}" class="job s-${esc(i.st)}${isLate(i,now)?' late':''}" draggable="true">
<div class="jty"><label class="vh" for="y-${k}">Type</label><select id="y-${k}" class="ity t-${ty}">${tyOpts(ty)}</select></div>
<div class="jt"><label class="vh" for="t-${k}">Job</label><textarea id="t-${k}" class="it" rows="1" maxlength="120">${esc(i.t)}</textarea><button type="button" class="x" aria-label="Remove job">×</button></div>
<div class="jm">${d?'':`<button type="button" class="ie${i.eta?'':' none'}" aria-label="${i.eta?'Change ETA, now '+esc(etaTxt(i.eta,now)):'Set ETA'}">${CLK}<span>${i.eta?esc(etaTxt(i.eta,now)):'Set ETA'}</span></button>`}<span class="rel">${esc(relTxt(i,now))}</span></div>
${pg?`<p class="pg">${esc(pg)}</p>`:''}${dl?`<p class="dl">${esc(dl)}</p>`:''}
<div class="jf"><label class="vh" for="s-${k}">Status</label><select id="s-${k}" class="ist">${ST.map(([v,l])=>`<option value="${v}"${v===i.st?' selected':''}>${l}</option>`).join('')}</select>${!d&&i.eta?`<button type="button" class="lnk dopen"${pd?' hidden':''}>Delayed? Update ETA</button>`:''}</div>
${md?`<button type="button" class="lnk popen"${pp?' hidden':''}>Add progress update</button>`:''}
${pd?delayForm(i,pd,now):''}${pp?progForm(i,pp):''}</li>`;
}
function workView(now){
  const it=mine.items||[],n=it.length,done=it.filter(i=>i.st==='d').length;
  const cols=ST.map(([s,l])=>{
    const xs=it.filter(i=>i.st===s);
    return `<section class="col c-${s}" data-col="${s}" aria-label="${l}"><header><span class="cd" aria-hidden="true"></span><h3>${l}</h3><span class="count">${xs.length}</span></header>
<ul class="cl">${xs.length?xs.map(i=>jobCard(i,now)).join(''):`<li class="drop">${s==='q'&&!n?'Add your first job above':'Drop a job here'}</li>`}</ul></section>`;
  }).join('');
  const ob=openBrk(mine),bt=brkMs(mine,now);
  const top=ob?`<div class="sl"><span class="live"><i></i>On break</span><p class="clock" id="bdur">${dur(now-ob.s)}</p><p class="sub">Since ${esc(tm(ob.s))} · <span id="dur">${dur(worked(mine,now))}</span> worked so far</p></div>`
    :`<div class="sl"><span class="live"><i></i>Working</span><p class="clock" id="dur">${dur(worked(mine,now))}</p><p class="sub">Since ${esc(tm(mine.checkIn))}${bt?' · '+dur(bt)+' on break':''}<span id="wrapl">${esc(wrapTxt())}</span></p></div>`;
  return `<section class="shift k-${ob?'break':'work'}">
${top}
<div class="sp">${n?`<div class="bar" role="img" aria-label="${done} of ${n} delivered"><i style="width:${Math.round(done/n*100)}%"></i></div><p class="cnt">${done} of ${n} delivered</p>`:'<p class="cnt">No jobs yet. Add them below with an ETA so they count.</p>'}</div>
<div class="sa">${ob?'<button type="button" id="back" class="btn pri">I\'m back</button>':'<button type="button" id="brk" class="btn">Take a break</button>'}<button type="button" id="cout" class="btn">Check out</button></div>
</section>
${ob?'':coPend?coView(now):pomoView()}
<form id="add" class="add" autocomplete="off"><span class="plus" aria-hidden="true">+</span><label for="nty" class="vh">Type of video</label><select id="nty" class="nty${lastTy?'':' empty'}">${tyOpts(lastTy)}</select><label for="nt" class="vh">New job</label><input id="nt" placeholder="Add a job, e.g. Brand reel v2" maxlength="120"><label for="nd" class="eta-l">ETA</label><select id="nd" class="nd">${dayOpts(ldate(now))}</select><label for="ne" class="vh">ETA time</label><input id="ne" type="time"><button class="btn sm">Add job</button></form>
${blView(true)}
<div id="mylist" class="kb">${cols}</div>`;
}
function offView(now){
  if(now-mine.checkOut>=12*H)return inView('');
  const it=mine.items||[],n=it.length,done=it.filter(i=>i.st==='d').length;
  return `<section class="shift k-out"><div class="sl"><span class="live">Checked out</span><p class="clock">${dur(worked(mine,now))}</p><p class="sub">${esc(tm(mine.checkIn))} – ${esc(tm(mine.checkOut))}${brkMs(mine,now)?' · '+dur(brkMs(mine,now))+' on break':''}${n?' · '+done+' of '+n+' delivered':''}</p></div><div class="sa"><button type="button" id="undo" class="btn">Undo check out</button></div></section>
${n?`<ul class="items done-list">${it.map(i=>li(i,0,false,false)).join('')}</ul>`:''}
${mine.note?`<p class="note"><b>Note</b>${esc(mine.note)}</p>`:''}
${inView('Next shift')}`;
}
const staleView=()=>`<section class="shift k-stale"><div class="sl"><span class="live">Still checked in</span><p class="clock">Since ${esc(dayName(mine.checkIn))}</p><p class="sub">You checked in at ${esc(tm(mine.checkIn))} and didn't check out. When did you finish?</p></div>
<div class="sa fix"><label for="fixt" class="vh">Finished at</label><input type="time" id="fixt" value="18:00"><button type="button" id="fixb" class="btn">Set check-out</button></div></section>`;
const offList=()=>myOff||(()=>{const t=tdocs.get(me);return t&&Array.isArray(t.offDays)?t.offDays.filter(x=>typeof x==='string'):[]})();
function offFold(){
  const today=wday(Date.now()),ahead=offList().filter(d=>d>today).sort();
  return fold('off','Days off',ahead.length?plural(ahead.length,'day')+' planned':'None planned',
`<div class="fix"><label for="offd" class="vh">Day off date</label><input type="date" id="offd" min="${today}"><button type="button" id="offadd" class="btn">Add day off</button></div>
${ahead.length?`<ul class="offs">${ahead.map(d=>`<li><span>${esc(keyLabel(d))}</span><button type="button" class="rm" data-unoff="${esc(d)}">Remove</button></li>`).join('')}</ul>`:'<p class="sub">Add the days you won\'t be working, so teammates see "Day off" instead of "Not in".</p>'}`);
}
const noteFold=()=>fold('note','Handoff note',mine.note?'Added':'For your admin',`<label for="note" class="vh">Handoff note</label><textarea id="note" rows="3" maxlength="600" placeholder="Blockers, files to pick up, anything your admin should know">${esc(mine.note||'')}</textarea>`);
async function setOff(list){
  const cut=wday(Date.now()-40*DAY);
  myOff=[...new Set(list)].filter(d=>/^\d{4}-\d\d-\d\d$/.test(d)&&d>=cut).sort();
  tdocs.set(me,Object.assign({},tdocs.get(me)||{},{offDays:myOff,name:myName}));
  renderMe();renderTeam();
  if(mine)return save();
  try{await db.doc('team/'+me).set(Object.assign({},tdocs.get(me)))}catch(e){fail(e)}
}
function inView(lead){
  const now=Date.now(),open=mine?(mine.items||[]).filter(i=>i.st!=='d'):[],fut=open.filter(i=>i.eta&&i.eta>now),left=open.filter(i=>!(i.eta&&i.eta>now));
  const carry=(fut.length?`<p class="sub">${plural(fut.length,'job')} not due yet ${fut.length===1?'comes':'come'} with you, ETA kept.</p>`:'')+(left.length?`<label class="chk"><input type="checkbox" id="carry" checked> Bring over ${fut.length?plural(left.length,'other unfinished job'):plural(left.length,'unfinished job')}</label>`:'');
  if(lead)return `<section class="shift k-next"><div class="sl"><span class="live">${esc(lead)}</span><p class="sub">Starts a fresh board. Add your jobs and their ETAs right after.</p>${carry}</div><div class="sa"><button type="button" id="cin" class="btn pri">Check in</button></div></section>`;
  const today=wday(Date.now()),offToday=offList().includes(today);
  const last=mine&&mine.checkIn&&mine.checkOut?'Last shift '+keyLabel(String(mine.date))+' · '+dur(worked(mine,Date.now()))+' worked':'';
  return `<section class="shift hero k-${offToday?'dayoff':'none'}"><div class="sl"><span class="live">${offToday?'Day off':'Not checked in'}</span><p class="clock">${offToday?'Enjoy your day off':'Ready to start?'}</p><p class="sub">${esc(offToday?'You can still check in if plans change.':last||'Check in, then add your jobs with an ETA.')}</p>${carry}</div>
<div class="sa"><button type="button" id="cin" class="btn pri">Check in</button>${offToday?`<button type="button" class="btn" data-unoff="${today}">Cancel day off</button>`:'<button type="button" id="offtoday" class="btn">I\'m off today</button>'}</div></section>`;
}
function renderMe(){
  if(!ME)return;
  const b=$('mebody'),now=Date.now();
  lastMe=null;
  if(readOnly){b.innerHTML=`<p class="big">No access</p><p>Your account can't save check-ins anymore. Ask your admin to approve you again.</p>`;return}
  if(!mSeen){b.innerHTML='<p class="big">Loading your day…</p>';return}
  const st=lastMe=myState(now);
  const top=st==='work'?workView(now):st==='off'?offView(now):st==='stale'?staleView()+inView('Or start a new shift'):inView('');
  b.innerHTML=top+(st==='work'?'':blView(false))+(st==='stale'?'':`<div class="folds">${st==='work'?noteFold():''}${offFold()}</div>`);
  for(const t of b.querySelectorAll('textarea.it'))fit(t);
}
// job titles wrap: grow the title box to fit its text
function fit(t){t.style.height='auto';t.style.height=t.scrollHeight+'px'}
function tickMe(){
  if(!mine||myState(Date.now())!=='work')return;
  const now=Date.now(),d=$('dur'),w=$('wrapl'),bd=$('bdur'),ob=openBrk(mine);
  if(d)d.textContent=dur(worked(mine,now));
  if(bd&&ob)bd.textContent=dur(now-ob.s);
  if(w)w.textContent=wrapTxt();
  for(const r of document.querySelectorAll('#mylist li[data-id]')){
    const i=(mine.items||[]).find(x=>x.id===r.dataset.id);if(!i)continue;
    r.classList.toggle('late',!!isLate(i,now));
    const x=r.querySelector('.rel');if(x)x.textContent=relTxt(i,now);
  }
}
function moveJob(id,st){
  const i=(mine&&mine.items||[]).find(x=>x.id===id);
  if(!i||!ST.some(([v])=>v===st)||i.st===st){renderMe();return}
  const now=Date.now();
  if(pendDelay&&pendDelay.id===id)pendDelay=null;
  i.st=st;
  if(st==='d'){i.done=now;if(i.eta&&now>i.eta)i.miss=1}else delete i.done;
  save();renderMe();
}

/* ---- saving: private shift first, then the public status that holds no job names ---- */
function pubOf(s){
  const now=Date.now(),c=calc(s.items||[],now);
  const prev=tdocs.get(me),h=Object.assign({},prev&&prev.hist&&typeof prev.hist==='object'?prev.hist:{}),cut=wday(now-40*DAY);
  for(const k of Object.keys(h))if(!h[k]||!h[k].d||h[k].d<cut)delete h[k];
  h[s.id]={d:s.date,n:c.n,done:c.done,onTime:c.onTime,late:c.lateDone+c.overdue,ms:s.checkIn&&s.checkOut?worked(s,s.checkOut):0};
  const ob=s.checkOut?null:openBrk(s),bms=brkList(s).filter(b=>b.e).reduce((t,b)=>t+Math.max(0,b.e-b.s),0);
  return{name:myName,shift:s.id,date:s.date,checkIn:s.checkIn||null,checkOut:s.checkOut||null,n:c.n,done:c.done,onTime:c.onTime,lateDone:c.lateDone,
    open:(s.items||[]).filter(i=>i.st!=='d').map(i=>({eta:i.eta||0,miss:i.miss?1:0})),hist:h,offDays:offList().filter(d=>d>=cut),brk:ob?ob.s:null,bms};
}
function fail(e){
  const c=e&&e.code;
  if(c==='permission-denied'){readOnly=true;renderMe()}
  else if(c==='resource-exhausted')say('mymsg',"Today's free database allowance is used up. Saving starts working again tomorrow.");
  else say('mymsg',"Couldn't save your last change. Check your connection and try again.");
}
function save(){
  if(!mine||!db||!me)return;
  const now=Date.now();
  for(const i of mine.items||[])if(i.st!=='d'&&i.eta&&now>i.eta)i.miss=1;
  pend=clone(mine);if(!busy)flush();
}
async function flush(){
  busy=true;
  while(pend){
    const s=pend;pend=null;
    try{
      await db.doc('pipes/'+me).set(s);
      await db.doc('pipes/'+me+'/days/'+s.id).set(s);
      await db.doc('team/'+me).set(pubOf(s));
      say('mymsg','');
    }catch(e){fail(e)}
  }
  busy=false;
}
async function checkIn(btn){
  btn.disabled=true;btn.textContent='Checking in…';
  try{
    const[ps,ts]=await Promise.all([db.doc('pipes/'+me).get(),db.doc('team/'+me).get()]);
    if(ts.exists)tdocs.set(me,ts.data());
    const cur=ps.exists?clone(ps.data()):null,now=Date.now(),today=wday(now);
    if(cur&&cur.checkIn&&!cur.checkOut&&now-cur.checkIn<OPEN){mine=cur;renderMe();return}
    const all=!!($('carry')&&$('carry').checked);
    const carry=cur?(cur.items||[]).filter(i=>i.st!=='d'&&(all||(i.eta&&i.eta>now))).map(i=>{
      const keep=!!(i.eta&&i.eta>now),o={id:i.id,t:i.t,st:i.st,ty:TYN[i.ty]?i.ty:'',eta:keep?i.eta:null};
      if(keep&&Array.isArray(i.delays))o.delays=i.delays;if(Array.isArray(i.prog))o.prog=i.prog.slice(-20);return o}):[];
    mine={id:today+'_'+now,date:today,checkIn:now,checkOut:null,items:carry,note:''};
    if(offList().includes(today))myOff=offList().filter(d=>d!==today);
    save();renderMe();
    if(!carry.length&&$('nt'))$('nt').focus();
  }catch(e){fail(e);if(btn.isConnected){btn.disabled=false;btn.textContent='Check in'}}
}

if(ME){
  ME.addEventListener('click',e=>{
    const t=e.target.closest('button');if(!t||!db)return;
    if(t.id==='offtoday')return setOff([...offList(),wday(Date.now())]);
    if(t.id==='offadd'){const v=$('offd').value;if(!v||v<wday(Date.now())){$('offd').focus();return}return setOff([...offList(),v])}
    if(t.dataset.unoff)return setOff(offList().filter(d=>d!==t.dataset.unoff));
    if(t.id==='cin')return checkIn(t);
    if(t.classList.contains('blx'))return dropBl(t.closest('[data-bl]').dataset.bl);
    if(t.classList.contains('blgo'))return startBl(t.closest('[data-bl]').dataset.bl,'q');
    if(!mine)return;
    if(t.classList.contains('dcancel'))return dropDelay();
    if(t.classList.contains('dopen')||t.classList.contains('ie')){const r=t.closest('li[data-id]'),i=(mine.items||[]).find(x=>x.id===r.dataset.id);if(!i||i.st==='d')return;openDelay(r,i);return}
    if(t.classList.contains('popen')){const r=t.closest('li[data-id]'),i=(mine.items||[]).find(x=>x.id===r.dataset.id);if(i)openProg(r,i);return}
    if(t.classList.contains('pcancel'))return dropProg();
    if(t.classList.contains('psave'))return saveProg(t.closest('li[data-id]'));
    if(t.id==='cosave')return coSave();
    if(t.id==='cocancel'){coPend=false;coDraft={};renderMe();return}
    if(t.classList.contains('dsave'))return saveDelay(t.closest('li[data-id]'));
    if(t.id==='brk'){if(openBrk(mine))return;pPause();mine.breaks=[...brkList(mine),{s:Date.now(),e:null}].slice(-30);save();renderMe();return}
    if(t.id==='back'){const b=openBrk(mine);if(b)b.e=Date.now();save();renderMe();return}
    if(t.id==='cout'){
      if(coNeed().length){mine.note=($('note')?$('note').value:'').trim();coPend=true;pPause();renderMe();const n=document.querySelector('.cog .cnote');if(n){n.scrollIntoView({block:'center'});n.focus()}return}
      return doCheckout();
    }
    if(t.id==='undo'){mine.checkOut=null;save();renderMe();return}
    if(t.id==='fixb'){let v=fromHHMM($('fixt').value,mine.checkIn);if(!v)return;if(v<=mine.checkIn)v+=DAY;mine.checkOut=v;const b=openBrk(mine);if(b)b.e=Math.max(b.s,v);save();renderMe();return}
    if(t.classList.contains('x')){const id=t.closest('li').dataset.id;if(pendDelay&&pendDelay.id===id)pendDelay=null;mine.items=(mine.items||[]).filter(i=>i.id!==id);save();renderMe()}
  });
  ME.addEventListener('submit',e=>{
    e.preventDefault();
    if(e.target.id==='bladd')return addBl();
    if(!mine)return;
    const t=$('nt').value.trim();if(!t){$('nt').focus();return}
    const ty=$('nty').value;if(!ty){$('nty').setCustomValidity('Pick what kind of video this is');$('nty').reportValidity();return}
    lastTy=ty;try{localStorage.setItem('lastTy',ty)}catch(e){}
    (mine.items=mine.items||[]).push({id:newId(),t,st:'q',ty,eta:etaFrom($('nd').value,$('ne').value)});
    save();renderMe();$('nt').focus();
  });
  ME.addEventListener('change',e=>{
    const el=e.target;
    if(el.id==='blty'){blTy=el.value;el.setCustomValidity('');el.classList.toggle('empty',!el.value);return}
    if(el.id==='bldue'){blDueV=el.value;return}
    if(el.id==='blt'){blDraft=el.value;return}
    if(!mine)return;
    if(el.id==='note'){mine.note=el.value.trim();save();return}
    if(el.id==='nty'){el.setCustomValidity('');el.classList.toggle('empty',!el.value);return}
    if(el.id==='nd'||el.id==='ne')return;
    if(el.classList.contains('dt')){if(pendDelay)pendDelay.v=el.value;return}
    if(el.classList.contains('dd')){if(pendDelay)pendDelay.day=el.value;return}
    if(el.classList.contains('ppct')){if(pendProg)pendProg.pct=el.value;return}
    if(el.classList.contains('pnote')){if(pendProg)pendProg.note=el.value;return}
    if(el.classList.contains('cpct')||el.classList.contains('cnote')){const c=el.closest('[data-co]').dataset.co;coDraft[c]=Object.assign(coDraft[c]||{},el.classList.contains('cpct')?{pct:el.value}:{note:el.value});return}
    if(el.classList.contains('dw')){if(pendDelay)pendDelay.why=el.value;const n=el.closest('.dly').querySelector('.dn');if(n)n.placeholder=el.value==='other'?'What happened? Needed for Other':'Short note, optional';return}
    if(el.classList.contains('dn')){if(pendDelay)pendDelay.note=el.value.trim();return}
    const r=el.closest('li[data-id]');if(!r)return;
    const i=(mine.items||[]).find(x=>x.id===r.dataset.id);if(!i)return;
    const now=Date.now();
    if(el.classList.contains('it')){const v=el.value.replace(/\s+/g,' ').trim();if(!v){el.value=i.t;fit(el);return}i.t=v;el.value=v}
    else if(el.classList.contains('ist')){moveJob(i.id,el.value);return}
    else if(el.classList.contains('ity')){if(!TYN[el.value])return;i.ty=el.value;save();renderMe();return}
    else return;
    save();tickMe();
  });
}

function saveDelay(r){
  const i=r&&(mine.items||[]).find(x=>x.id===r.dataset.id);
  if(!i||!pendDelay||pendDelay.id!==i.id)return dropDelay();
  const w=r.querySelector('.dw'),n=r.querySelector('.dn'),m=r.querySelector('.dmsg'),dt=r.querySelector('.dt');
  const dd=r.querySelector('.dd'),now=Date.now(),nx=etaFrom(dd?dd.value:'',dt?dt.value:'');
  if(!i.eta){if(nx===null){m.textContent='Pick a time first.';m.hidden=false;if(dt)dt.focus();return}i.eta=nx;pendDelay=null;save();renderMe();return}
  const why=w.value,note=n.value.trim().slice(0,140);
  const mins=t=>Math.floor(t/6e4);
  if(nx!==null&&mins(nx)===mins(i.eta)){m.textContent='Pick the new ETA first.';m.hidden=false;if(dt)dt.focus();return}
  if(nx!==null&&mins(nx)<mins(i.eta)){if(i.st!=='d'&&now>i.eta)i.miss=1;i.eta=nx;pendDelay=null;save();renderMe();return}
  if(!why){m.textContent='Pick a reason first.';m.hidden=false;w.focus();return}
  if(why==='other'&&!note){m.textContent='Add a short note for Other.';m.hidden=false;n.focus();return}
  if(i.st!=='d'&&i.eta&&now>i.eta)i.miss=1;
  if(i.eta&&(nx===null||nx>i.eta))i.delays=[...(Array.isArray(i.delays)?i.delays:[]),{from:i.eta,to:nx,why,note,at:now}].slice(-20);
  i.eta=nx;pendDelay=null;save();renderMe();
}
if(ME){
  ME.addEventListener('toggle',e=>{const f=e.target;if(f&&f.dataset&&f.dataset.fold){if(f.open)openFolds.add(f.dataset.fold);else openFolds.delete(f.dataset.fold)}},true);
  ME.addEventListener('dragstart',e=>{
    const c=e.target.closest&&e.target.closest('li.job,li.bli[draggable]');
    if(!c||/^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(e.target.tagName))return;
    dragId=c.dataset.id||'bl:'+c.dataset.bl;e.dataTransfer.effectAllowed='move';try{e.dataTransfer.setData('text/plain',dragId)}catch(x){}
    c.classList.add('dragging');
  });
  ME.addEventListener('dragend',()=>{dragId=null;for(const x of document.querySelectorAll('.dragging,.col.over'))x.classList.remove('dragging','over')});
  ME.addEventListener('dragover',e=>{
    const col=dragId&&e.target.closest&&e.target.closest('.col');if(!col)return;
    e.preventDefault();e.dataTransfer.dropEffect='move';
    for(const x of document.querySelectorAll('.col.over'))if(x!==col)x.classList.remove('over');
    col.classList.add('over');
  });
  ME.addEventListener('drop',e=>{const col=dragId&&e.target.closest&&e.target.closest('.col');if(!col)return;e.preventDefault();const id=dragId;dragId=null;if(id.startsWith('bl:'))return startBl(id.slice(3),col.dataset.col);moveJob(id,col.dataset.col)});
  ME.addEventListener('input',e=>{
    const el=e.target;
    if(el.classList.contains('dn')&&pendDelay)pendDelay.note=el.value.trim();
    if(el.classList.contains('pnote')&&pendProg)pendProg.note=el.value;
    if(el.classList.contains('cnote')){const c=el.closest('[data-co]').dataset.co;coDraft[c]=Object.assign(coDraft[c]||{},{note:el.value})}
    if(el.classList.contains('it'))fit(el);
    if(el.id==='blt')blDraft=el.value;
  });
  ME.addEventListener('keydown',e=>{
    const el=e.target;if(e.key!=='Enter')return;
    if(el.classList.contains('it')){e.preventDefault();el.blur();return}
    if(el.classList.contains('dn')){e.preventDefault();saveDelay(el.closest('li[data-id]'));return}
    if(el.classList.contains('pnote')){e.preventDefault();saveProg(el.closest('li[data-id]'));return}
    if(el.classList.contains('cnote')){e.preventDefault();coSave()}
  });
}

/* ---- board controls ---- */
for(const b of document.querySelectorAll('#seg button'))b.addEventListener('click',()=>{lbMode=b.dataset.m;for(const x of document.querySelectorAll('#seg button'))x.setAttribute('aria-pressed',x===b);renderTeam()});
if(dayIn){
  dayIn.addEventListener('change',()=>{
    const t=wday(Date.now());let v=dayIn.value||t;if(v>t)v=t;dayIn.value=viewDay=v;
    if(v===t)renderOwn();else if(db)loadHist(v);
  });
  $('tod').addEventListener('click',()=>{dayIn.value=viewDay=wday(Date.now());renderOwn()});
}
// admin: assign projects to an editor's backlog
if($('asg')){
  $('asg').addEventListener('submit',async e=>{
    e.preventDefault();if(!db||!isOwner)return;
    const uid=$('aed').value,lines=parseLines($('atx').value),ty=$('aty').value,due=$('adue').value||'',btn=$('asg').querySelector('button');
    if(!uid){$('aed').focus();return say('amsg','Pick an editor first.')}
    if(!lines.length){$('atx').focus();return say('amsg','Paste at least one project, one per line.')}
    if(!TYN[ty]){$('aty').focus();return say('amsg','Pick what kind of video these are.')}
    btn.disabled=true;say('amsg','Adding…');const now=Date.now();
    try{
      await Promise.all(lines.map((t,k)=>db.doc('backlog/'+uid+'/items/'+newId()+k).set({t,ty,due,at:now+k,by:'admin'})));
      $('atx').value='';say('amsg','Added '+plural(lines.length,'project')+' to '+nm(uid)+'\'s backlog.');
    }catch(err){say('amsg',err&&err.code==='permission-denied'?'Not allowed yet. Publish the updated Firebase rules first.':'Couldn\'t add them. Check your connection and try again.')}
    btn.disabled=false;
  });
  document.addEventListener('click',async e=>{
    const a=e.target.closest('[data-asg]');
    if(a){$('aed').value=a.dataset.asg;$('asg').scrollIntoView({behavior:'smooth',block:'center'});$('atx').focus({preventScroll:true});return}
    const r=e.target.closest('[data-blrm]');if(!r||!db)return;
    r.disabled=true;try{await db.doc('backlog/'+r.dataset.blrm+'/items/'+r.dataset.blid).delete()}catch(err){r.disabled=false;r.textContent="Couldn't remove"}
  });
  document.addEventListener('toggle',e=>{const d=e.target;if(d&&d.dataset&&d.dataset.cbl){if(d.open)openCbl.add(d.dataset.cbl);else openCbl.delete(d.dataset.cbl)}},true);
}
// admin actions: approve, decline, remove (two clicks for the last two)
document.addEventListener('click',async e=>{
  if(!isOwner||!fs)return;
  const b=e.target.closest('[data-ok],[data-no],[data-rm]');if(!b)return;
  if(b.dataset.ok){
    const id=b.dataset.ok,d=reqs.get(id)||{};b.disabled=true;
    try{await setDoc(doc(fs,'members',id),{email:String(d.email||''),name:String(d.name||''),at:Date.now()});await deleteDoc(doc(fs,'requests',id))}catch(err){b.disabled=false;b.textContent="Couldn't approve"}
    return;
  }
  if(!b.dataset.sure){b.dataset.sure='1';b.textContent='Click again';return}
  b.disabled=true;
  try{
    if(b.dataset.no)await deleteDoc(doc(fs,'requests',b.dataset.no));
    else{const id=b.dataset.rm;await deleteDoc(doc(fs,'members',id));await deleteDoc(doc(fs,'team',id));await deleteDoc(doc(fs,'pipes',id))}
  }catch(err){b.textContent="Couldn't do that"}
});
if($('ecopy')){
  const link=new URL('../',location.href).href;
  $('elink').textContent=link;
  $('ecopy').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(link);$('ecopy').textContent='Copied'}catch(e){$('ecopy').textContent='Copy failed'}});
}

setInterval(()=>{
  const now=Date.now(),old=dayIn?dayIn.max:'',t=setToday();
  if(dayIn&&old!==t&&viewDay===old){viewDay=t;dayIn.value=t}
  renderTeam();renderHours();if(viewDay===t)renderOwn();
  if(boot&&(blDirty||mine&&myState(now)!==lastMe)&&!focusedIn()){blDirty=false;renderMe()}else tickMe();
},30000);

/* ---- sign-in ---- */
function gate(state,msg){
  document.body.classList.add('gated');
  $('gt').textContent={loading:'Loading…',auth:authMode==='up'?(ADMIN?'Create the admin account':'Create your account'):(ADMIN?'Admin sign in':'Sign in'),wait:'Waiting for approval',denied:ADMIN?'Admins only':'No access',setup:'Almost ready'}[state];
  $('gm').textContent=msg||'';
  $('authui').hidden=state!=='auth';
  $('waitui').hidden=!(state==='wait'||state==='denied');
  $('vfy').hidden=!(state==='denied'&&ADMIN&&auth&&auth.currentUser&&!auth.currentUser.emailVerified);
}
function authMsg(){return ADMIN?'Sign in with the admin account to see every editor\'s pipeline.':'Sign in or create an account to check in.'}
function setAuthMode(m){
  authMode=m;const up=m==='up';
  $('an').hidden=$('anl').hidden=!up;
  $('ap').autocomplete=up?'new-password':'current-password';
  $('asub').textContent=up?'Create account':'Sign in';
  $('amode').textContent=up?'Have an account? Sign in':(ADMIN?'First time? Create the admin account':'New here? Create an account');
  $('aerr').hidden=true;
  gate('auth',authMsg());
}
function authErr(e){
  const c=(e&&e.code)||'';
  const pwHelp='Wrong email or password. If you have ever used Continue with Google with this email, use that button instead: it replaces the password. Otherwise reset your password below.';
  const m={'auth/invalid-credential':pwHelp,'auth/wrong-password':pwHelp,'auth/user-not-found':'No account with that email. Create one instead.','auth/email-already-in-use':'That email already has an account. Sign in instead.','auth/weak-password':'Use a password of at least 6 characters.','auth/invalid-email':'That email address doesn\'t look right.','auth/too-many-requests':'Too many tries. Wait a few minutes and try again.','auth/popup-closed-by-user':'Sign-in window was closed before finishing.','auth/unauthorized-domain':'This web address isn\'t allowed to sign in yet. Add it under Firebase Authentication → Settings → Authorized domains.'}[c];
  $('aerr').textContent=m||('Couldn\'t sign in ('+(c||'unknown error')+').');$('aerr').hidden=false;
}

async function enterEditor(u){
  const email=(u.email||'').toLowerCase();
  myName=pendingName||u.displayName||email.split('@')[0];
  let mem;
  try{mem=await getDoc(doc(fs,'members',u.uid))}catch(e){return gate('denied','Couldn\'t check your access ('+(e.code||'error')+'). Try again in a minute.')}
  if(mem.exists()){const d=mem.data();if(d&&d.name&&!pendingName&&!u.displayName)myName=String(d.name);return start(u)}
  try{await setDoc(doc(fs,'requests',u.uid),{email,name:myName,at:Date.now()})}catch(e){}
  gate('wait',`You're signed in as ${email}. Your admin needs to approve your account before you can check in. This page opens your dashboard as soon as they do.`);
  const un=onSnapshot(doc(fs,'members',u.uid),s=>{if(s.exists()){un();start(u)}},()=>{});
}
async function enterAdmin(u){
  // a just-verified email only reaches the access rules after the sign-in token refreshes
  if(!u.emailVerified){try{await u.reload();if(auth.currentUser&&auth.currentUser.emailVerified)await auth.currentUser.getIdToken(true)}catch(e){}}
  try{await getDoc(doc(fs,'meta','admin'))}
  catch(e){
    if(e&&e.code!=='permission-denied')return gate('denied',"Couldn't check your access ("+(e.code||'error')+'). Check your connection and reload.');
    const v=auth.currentUser&&auth.currentUser.emailVerified;
    return gate('denied',`${u.email||'This account'} isn't the admin account for this dashboard.`+(v?'':' If it should be, verify the email address first: send the email below, click its link, then reload.'));
  }
  isOwner=true;myName=u.displayName||(u.email||'').split('@')[0];start(u);
}
function start(u){
  if(boot)return;
  me=u.uid;names[me]=myName;db=DB;boot=true;
  document.body.classList.remove('gated');$('out').hidden=false;
  if($('who'))$('who').textContent=myName;
  renderMe();renderTeam();renderOwn();renderHours();renderEditors();renderAssign();
  const lt=setTimeout(()=>{if(!tReady)say('bmsg',tSeen?'Showing saved data. The board may be out of date.':"Can't reach the board yet. Still trying…")},10000);
  db.collection('team').onSnapshot(q=>{
    tSeen=true;tdocs=new Map(q.docs.map(d=>[d.id,d.data()]));
    for(const[id,t]of tdocs)if(id!==me&&typeof t.name==='string'&&t.name)names[id]=t.name;
    if(!busy&&!pend)myOff=null;
    if(!q.metadata.fromCache&&!tReady){tReady=true;clearTimeout(lt);say('bmsg','')}
    renderTeam();renderOwn();renderHours();
  },e=>{clearTimeout(lt);say('bmsg',e&&e.code==='permission-denied'?'Your access to the board was removed. Ask your admin.':'Live updates stopped. Reload the page to reconnect.')});
  if(!ADMIN)db.doc('pipes/'+me).onSnapshot(s=>{
    const first=!mSeen;mSeen=true;
    if(busy||pend||focusedIn()){if(first)renderMe();return}
    const d=s.exists?s.data():null,nx=d?JSON.stringify(d):'null';
    if(first||nx!==JSON.stringify(mine)){mine=d?clone(d):null;renderMe()}
  },e=>{if(e&&e.code==='permission-denied')readOnly=true;mSeen=true;renderMe()});
  if(!ADMIN)db.collection('backlog/'+me+'/items').onSnapshot(q=>{
    bl=new Map(q.docs.map(d=>[d.id,d.data()]));
    if(busy||pend||focusedIn()){blDirty=true;return}
    renderMe();
  },()=>{});
  if(ADMIN){
    db.collection('pipes').onSnapshot(q=>{pSeen=true;pdocs=new Map(q.docs.map(d=>[d.id,d.data()]));renderOwn()},()=>{pSeen=true;renderOwn()});
    onSnapshot(collection(fs,'members'),q=>{
      mems=new Map(q.docs.map(d=>[d.id,d.data()]));
      for(const[id,d]of mems)if(!names[id]&&d&&d.name)names[id]=String(d.name);
      for(const id of mems.keys())if(!blSubs.has(id))blSubs.set(id,db.collection('backlog/'+id+'/items').onSnapshot(q=>{bls.set(id,new Map(q.docs.map(d=>[d.id,d.data()])));renderOwn()},()=>{}));
      for(const[id,un]of blSubs)if(!mems.has(id)){un();blSubs.delete(id);bls.delete(id)}
      renderEditors();renderAssign();renderTeam();renderOwn();renderHours();
    },()=>{});
    onSnapshot(collection(fs,'requests'),q=>{reqs=new Map(q.docs.map(d=>[d.id,d.data()]));renderEditors()},()=>{});
  }
}

/* Firestore, shaped like the small store API the page logic was written against */
const wrapDoc=s=>({id:s.id,exists:s.exists(),data:()=>s.data(),metadata:s.metadata});
const wrapQ=q=>({docs:q.docs.map(wrapDoc),size:q.size,empty:q.empty,metadata:q.metadata});
const DB={
  doc:p=>{const r=doc(fs,p);return{get:async()=>wrapDoc(await getDoc(r)),set:d=>setDoc(r,d),delete:()=>deleteDoc(r),onSnapshot:(n,e)=>onSnapshot(r,s=>n(wrapDoc(s)),e)}},
  collection:p=>{const c=collection(fs,p);return{onSnapshot:(n,e)=>onSnapshot(c,q=>n(wrapQ(q)),e),where:(f,o,v)=>({get:async()=>wrapQ(await getDocs(query(c,where(f,o,v))))})}}
};

renderTeam();
gate('loading');
if(String(firebaseConfig.apiKey||'').startsWith('PASTE')){
  gate('setup','This page isn\'t connected to its Firebase project yet. Add the project\'s settings to config.js.');
}else{
  const app=initializeApp(firebaseConfig);
  auth=getAuth(app);
  fs=initializeFirestore(app,{ignoreUndefinedProperties:true});
  const google=new GoogleAuthProvider();
  $('gg').addEventListener('click',()=>{
    $('aerr').hidden=true;
    signInWithPopup(auth,google).catch(e=>{
      if(e&&(e.code==='auth/popup-blocked'||e.code==='auth/operation-not-supported-in-this-environment'))signInWithRedirect(auth,google);else authErr(e);
    });
  });
  $('af').addEventListener('submit',async e=>{
    e.preventDefault();$('aerr').hidden=true;
    const email=$('ae').value.trim(),pw=$('ap').value,name=$('an').value.trim();
    if(!email){$('ae').focus();return}
    if(pw.length<6){authErr({code:'auth/weak-password'});$('ap').focus();return}
    if(authMode==='up'&&!name){$('aerr').textContent='Add your name so your admin knows who you are.';$('aerr').hidden=false;$('an').focus();return}
    $('asub').disabled=true;
    try{
      if(authMode==='up'){
        pendingName=name;
        const cred=await createUserWithEmailAndPassword(auth,email,pw);
        await updateProfile(cred.user,{displayName:name});
        if(ADMIN)await sendEmailVerification(cred.user);
      }else await signInWithEmailAndPassword(auth,email,pw);
    }catch(err){pendingName='';authErr(err)}
    $('asub').disabled=false;
  });
  $('amode').addEventListener('click',()=>setAuthMode(authMode==='up'?'in':'up'));
  $('areset').addEventListener('click',async()=>{
    const email=$('ae').value.trim();
    if(!email){$('aerr').textContent='Type your email above first.';$('aerr').hidden=false;$('ae').focus();return}
    try{await sendPasswordResetEmail(auth,email)}catch(e){}
    $('aerr').textContent='If that email has an account, a reset link is on its way.';$('aerr').hidden=false;
  });
  $('vfy').addEventListener('click',async()=>{try{await sendEmailVerification(auth.currentUser);$('gm').textContent='Verification email sent. Click the link in it, then reload this page.'}catch(e){$('gm').textContent='Couldn\'t send it. Try again in a minute.'}});
  const bye=()=>signOut(auth).then(()=>location.reload());
  $('out').addEventListener('click',bye);$('gout').addEventListener('click',bye);
  onAuthStateChanged(auth,u=>{
    if(!u){if(!boot)setAuthMode(authMode);else location.reload();return}
    if(boot)return;
    gate('loading','Checking your access…');
    ADMIN?enterAdmin(u):enterEditor(u);
  });
}

// ---- installable app: install button, offline screen, new-version notice
const standalone=()=>matchMedia('(display-mode: standalone)').matches||navigator.standalone===true;
let installEvt=null;
addEventListener('beforeinstallprompt',e=>{e.preventDefault();installEvt=e});
addEventListener('appinstalled',()=>{installEvt=null;if($('inst'))$('inst').hidden=true});
function instSteps(){
  const ua=navigator.userAgent,ios=/iPhone|iPad|iPod/.test(ua)||(/Macintosh/.test(ua)&&navigator.maxTouchPoints>1);
  const firefox=/Firefox|FxiOS/.test(ua),safari=/Safari\//.test(ua)&&!/Chrome|Chromium|CriOS|Edg|OPR|FxiOS|Firefox/.test(ua);
  if(ios)return['On iPhone or iPad','Tap the Share button (the square with an arrow), then <b>Add to Home Screen</b>, then <b>Add</b>.','Open it from your home screen and sign in once more. The app keeps its own sign-in, separate from the browser.'];
  if(firefox)return['Firefox can\'t install apps','Open this page in Chrome, Edge, Brave or Safari, then press <b>Install app</b> there.'];
  if(safari)return['In Safari on a Mac','Open the <b>File</b> menu and choose <b>Add to Dock</b>.','It then opens from your Dock in its own window.'];
  if(/Android/.test(ua))return['On Android','Open the browser menu (⋮) and choose <b>Install app</b> or <b>Add to Home screen</b>.'];
  return['In Chrome, Edge or Brave','Click the install icon at the right end of the address bar (a screen with a down arrow), or open the browser menu and choose <b>Install</b>.','It then opens from your Dock, Start menu or taskbar in its own window.'];
}
function showInstall(){
  if(installEvt){const e=installEvt;e.prompt();e.userChoice.finally(()=>{if(installEvt===e)installEvt=null});return}
  const[h,...ps]=instSteps();let d=$('instd');
  if(!d){d=document.createElement('dialog');d.id='instd';d.className='instd';document.body.appendChild(d);
    d.addEventListener('click',e=>{if(e.target===d||e.target.id==='instx')d.close()})}
  d.innerHTML=`<h2>Install the app</h2><p class="sub">${h}</p>${ps.map(p=>`<p>${p}</p>`).join('')}<button type="button" class="btn" id="instx">Got it</button>`;
  d.showModal();
}
if($('inst')){$('inst').hidden=standalone();$('inst').addEventListener('click',showInstall)}
if('serviceWorker' in navigator&&isSecureContext)navigator.serviceWorker.register(new URL('sw.js',import.meta.url).href).catch(()=>{});
// Installed apps have no reload button, so say when a newer version is live.
const myV=new URL(import.meta.url).searchParams.get('v');let lastChk=0;
async function checkUpdate(){
  if(!myV||$('updb')||Date.now()-lastChk<5*6e4)return;lastChk=Date.now();
  try{
    const m=(await (await fetch(location.pathname+'?fresh='+Date.now(),{cache:'no-store'})).text()).match(/app\.js\?v=([\w.-]+)/);
    if(!m||m[1]===myV)return;
    const b=document.createElement('div');b.id='updb';b.className='updb';b.setAttribute('role','status');
    b.innerHTML='<span>A new version is ready.</span><button type="button" class="btn">Reload</button>';
    b.querySelector('button').addEventListener('click',()=>location.reload());document.body.appendChild(b);
  }catch(e){}
}
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')checkUpdate()});
setInterval(checkUpdate,15*6e4);

// ---- pomodoro focus timer: personal, kept on this device only, never synced
// and never subtracted from hours. Focus blocks, short breaks, a long break
// after every 4th focus block.
const PLEN={'25':{f:25,s:5,l:15},'50':{f:50,s:10,l:20}};
const PLAB={f:'Focus',s:'Short break',l:'Long break'};
const ICO={reset:'<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4.5 10a5.5 5.5 0 1 0 1.7-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M5.5 2.8v3.6h3.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  skip:'<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 4.5l7 5.5-7 5.5z" fill="currentColor"/><path d="M15 4.5v11" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>'};
let P=null,pKey='',pTimer=0,actx=null;const baseTitle=document.title;
const mmss=ms=>{const t=Math.ceil(ms/1000);return Math.floor(t/60)+':'+String(t%60).padStart(2,'0')};
function pState(){
  if(!me)return null;
  if(pKey!=='pomo:'+me){pKey='pomo:'+me;try{P=JSON.parse(localStorage.getItem(pKey))}catch(e){P=null}}
  if(!P||typeof P!=='object'||!PLAB[P.mode])P={mode:'f',run:false,end:0,left:null,n:0,len:'25',day:'',today:0};
  if(!PLEN[P.len])P.len='25';
  const now=Date.now(),d=wday(now);if(P.day!==d){P.day=d;P.today=0}
  // never more time left than a whole block (e.g. after the device clock changed)
  if(P.run&&P.end-now>pTot(P.mode))P.end=now+pTot(P.mode);
  if(P.left!=null&&!(P.left>=0&&P.left<=pTot(P.mode)))P.left=null;
  return P;
}
const pSave=()=>{try{localStorage.setItem(pKey,JSON.stringify(P))}catch(e){}};
const pTot=m=>PLEN[P.len][m]*6e4;
const pLeft=now=>P.run?Math.max(0,P.end-now):P.left!=null?P.left:pTot(P.mode);
function pArm(){clearTimeout(pTimer);if(P&&P.run)pTimer=setTimeout(pTick,Math.max(0,P.end-Date.now())+60)}
function pomoView(){
  if(!pState())return '';
  const now=Date.now(),left=pLeft(now),tot=pTot(P.mode),brk=P.mode!=='f';
  const go=P.run?'Pause':left<tot?'Resume':brk?'Start break':'Start focus';
  const dots=[0,1,2,3].map(i=>`<i class="${i<P.n?'on':''}"></i>`).join('');
  return `<section class="pomo m-${P.mode}${P.run?' run':''}" aria-label="Focus timer">
<div class="pl"><span class="pk">${PLAB[P.mode]}</span><p class="pc" id="pclock">${mmss(left)}</p></div>
<div class="pm"><div class="pbar"><i id="pbar" style="width:${Math.round((1-left/tot)*1000)/10}%"></i></div><p class="sub"><span class="pd" role="img" aria-label="${P.n} of 4 focus blocks before a long break">${dots}</span><span>${P.today?plural(P.today,'focus block')+' today':'Focus, then a short break'}</span></p></div>
<div class="pa"><label class="vh" for="plen">Minutes of focus and break</label><select id="plen" class="plen" title="Minutes of focus / break">${Object.keys(PLEN).map(v=>`<option value="${v}"${P.len===v?' selected':''}>${v} / ${PLEN[v].s}</option>`).join('')}</select>
<button type="button" class="btn pgo" data-pomo="go">${go}</button><button type="button" class="btn pic" data-pomo="reset" aria-label="Restart this block" title="Restart this block">${ICO.reset}</button><button type="button" class="btn pic" data-pomo="skip" aria-label="${brk?'Skip break':'Skip to break'}" title="${brk?'Skip break':'Skip to break'}">${ICO.skip}</button></div>
</section>`;
}
function pRender(){const el=document.querySelector('.pomo');if(el)el.outerHTML=pomoView();pTitle(Date.now())}
function pTitle(now){document.title=P&&P.run?mmss(pLeft(now))+' '+PLAB[P.mode]+' · Check-in':baseTitle}
function pAdvance(done,at){
  // done: the block ran to the end (count it, start a break automatically)
  if(P.mode==='f'){
    if(done){P.n++;P.today++}
    P.mode=P.n>=4?'l':'s';
    P.run=done;P.end=done?at+pTot(P.mode):0;P.left=null;
  }else{
    if(P.mode==='l')P.n=0;
    P.mode='f';P.run=false;P.end=0;P.left=null;
  }
}
function chime(up){
  try{
    actx=actx||new(window.AudioContext||window.webkitAudioContext)();if(actx.state==='suspended')actx.resume();
    const t0=actx.currentTime+.05;
    (up?[523.25,659.25,783.99]:[783.99,659.25,523.25]).forEach((f,i)=>{const o=actx.createOscillator(),g=actx.createGain(),t=t0+i*.2;
      o.type='sine';o.frequency.value=f;g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(.2,t+.02);g.gain.exponentialRampToValueAtTime(.001,t+1.1);
      o.connect(g).connect(actx.destination);o.start(t);o.stop(t+1.2)});
  }catch(e){}
}
async function pNotify(title,body){
  if(!('Notification' in window)||Notification.permission!=='granted')return;
  const o={body,tag:'pomo',renotify:true,icon:new URL('icons/icon-192.png',import.meta.url).href};
  try{const r=navigator.serviceWorker&&await navigator.serviceWorker.getRegistration();if(r){await r.showNotification(title,o);return}}catch(e){}
  try{new Notification(title,o)}catch(e){}
}
function pTick(){
  if(!me||!P)return;
  const now=Date.now();
  // the shift ended or a break started elsewhere: stop counting
  if(P.run&&mSeen&&(!mine||myState(now)!=='work'||openBrk(mine))){pPause();return}
  let ended=null;
  while(P.run&&now>=P.end){ended={mode:P.mode,late:now-P.end>9e4};pAdvance(true,P.end)}
  if(ended){
    pSave();pArm();pRender();
    if(!ended.late){
      const wasFocus=ended.mode==='f';chime(!wasFocus);
      if(wasFocus)pNotify('Focus block done',`Take ${PLEN[P.len][P.mode]} minutes. Your break has started.`);
      else pNotify('Break\'s over','Ready for the next focus block? Press Start focus.');
    }
    return;
  }
  const c=$('pclock'),b=$('pbar');
  if(P.run){const l=pLeft(now);if(c)c.textContent=mmss(l);if(b)b.style.width=Math.round((1-l/pTot(P.mode))*1000)/10+'%'}
  pTitle(now);
}
function pPause(){if(!P||!P.run)return;P.left=pLeft(Date.now());P.run=false;P.end=0;pSave();pArm();pRender()}
function pStop(){if(!P)return;P.run=false;P.end=0;P.left=null;P.mode='f';P.n=0;pSave();pArm();pTitle(Date.now())}
document.addEventListener('click',e=>{
  const b=e.target.closest('[data-pomo]');if(!b||!pState())return;
  const now=Date.now(),a=b.dataset.pomo;
  if(a==='go'){
    if(P.run){pPause();return}
    if('Notification' in window&&Notification.permission==='default')Notification.requestPermission().catch(()=>{});
    chime.ready||(actx=actx||new(window.AudioContext||window.webkitAudioContext)(),actx.resume&&actx.resume(),chime.ready=1);
    P.end=now+pLeft(now);P.run=true;P.left=null;
  }else if(a==='reset'){P.left=null;if(P.run)P.end=now+pTot(P.mode)}
  else if(a==='skip')pAdvance(false,now);
  pSave();pArm();pRender();
});
document.addEventListener('change',e=>{if(e.target.id!=='plen'||!pState())return;P.len=e.target.value;if(!P.run)P.left=null;pSave();pRender()});
setInterval(pTick,1000);
