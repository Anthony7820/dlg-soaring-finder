"use strict";
// Lift Club: private leaderboards. Database tables call a club a "crew"; the rules that keep
// clubs private live in supabase/migrations, not here. Text from other people only ever goes
// into the page through textContent (see h()), never as HTML.
const BRAND='Lift Club';
const SUPA_URL='https://xascgdvviwghsimdvhpz.supabase.co', SUPA_KEY='eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inhhc2NnZHZ2aXdnaHNpbWR2aHB6Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODE3OTU5OTAsImV4cCI6MjA5NzM3MTk5MH0.LO9PggjvhA226sDh8r4nSVrSmR6_7W6IB2J5-Yvjiro';
const sb=supabase.createClient(SUPA_URL,SUPA_KEY,{auth:{flowType:'pkce',storageKey:'liftClubAuth'}});
const app=document.getElementById('app'), toastBox=document.getElementById('toast');
const HOME=location.origin+location.pathname.replace(/\.html$/,'');
let me=null, club=null, metric='time', period='today', timer=null, drawSeq=0;

// ---------------------------------------------------------------- helpers
function h(tag,props,...kids){
  const el=document.createElement(tag);
  for(const [k,v] of Object.entries(props||{})){
    if(v==null||v===false) continue;
    if(k.startsWith('on')) el.addEventListener(k.slice(2),v);
    else if(k==='class') el.className=v;
    else el.setAttribute(k,v===true?'':v);
  }
  el.append(...kids.flat().filter(x=>x!=null&&x!==false));
  return el;
}
function show(...els){ clearInterval(timer); timer=null; app.replaceChildren(...els); }
let toastTimer;
function toast(msg){                 // an open dialog covers the page, so the message has to go inside it
  (document.querySelector('dialog[open]')||document.body).append(toastBox);
  toastBox.textContent=msg; toastBox.hidden=false; clearTimeout(toastTimer); toastTimer=setTimeout(()=>{toastBox.hidden=true;},4500);
}
async function ask(query){           // run a database call; throw something readable
  const {data,error}=await query;
  if(error){
    if(error.code==='P0001') throw new Error(error.message.replace(/\bcrew/g,'club'));              // our own wording
    if(/fetch|network|load failed/i.test(error.message||'')) throw new Error("Can't reach the server. Check your signal and try again.");
    console.error(error); throw new Error("That didn't work. Refresh and try again.");
  }
  return data;
}
function busy(fn){                   // disable the button while its work runs, show failures
  return async ev=>{
    ev.preventDefault();
    const b=ev.submitter||(ev.currentTarget.tagName==='BUTTON'?ev.currentTarget:null);
    if(b) b.disabled=true;
    try{ await fn(ev); }catch(e){ toast(e.message); }finally{ if(b) b.disabled=false; }
  };
}
const within=(ms,p)=>Promise.race([p,new Promise(ok=>setTimeout(ok,ms,null))]);     // null if it takes too long
const pad=n=>String(n).padStart(2,'0');
const dayStr=d=>d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());   // local day, not UTC
const daysAgo=n=>{ const d=new Date(); d.setDate(d.getDate()-n); return dayStr(d); };
const clock=s=>s>=3600?Math.floor(s/3600)+':'+pad(Math.floor(s%3600/60))+':'+pad(s%60):Math.floor(s/60)+':'+pad(s%60);
function niceDay(s){
  if(s===daysAgo(0)) return 'Today';
  if(s===daysAgo(1)) return 'Yesterday';
  const [y,m,d]=s.split('-').map(Number), opts={month:'short',day:'numeric'};
  if(y!==new Date().getFullYear()) opts.year='numeric';
  return new Date(y,m-1,d).toLocaleDateString(undefined,opts);
}
const store={
  get(k){ try{return localStorage.getItem(k);}catch(e){return null;} },
  set(k,v){ try{v==null?localStorage.removeItem(k):localStorage.setItem(k,v);}catch(e){} }
};
function readInvite(){               // an invite has to survive the trip to Google and back
  const m=/^#join=([a-z0-9]{8,64})$/i.exec(location.hash);
  if(m){ store.set('liftInvite',m[1]); history.replaceState(null,'',location.pathname); }
  return store.get('liftInvite');
}

// ---------------------------------------------------------------- front door
function climbArt(){                 // a glider's track, circling up through lift
  const s=(t,a,txt)=>{ const e=document.createElementNS('http://www.w3.org/2000/svg',t); for(const k in a) e.setAttribute(k,a[k]); if(txt) e.textContent=txt; return e; };
  const svg=s('svg',{viewBox:'0 0 460 440',class:'climb',role:'img','aria-label':'A glider circling upward in rising air'});
  [['100 ft',330],['200 ft',235],['300 ft',140],['400 ft',45]].forEach(([l,y])=>svg.append(s('line',{x1:62,y1:y,x2:450,y2:y,class:'tick'}),s('text',{x:4,y:y+5},l)));
  svg.append(s('path',{class:'ground',d:'M0 418 C90 402 150 424 240 412 S390 396 460 410'}));
  let d='M96 412 C116 350 200 340 200 250', x=0, y=0;
  for(let i=0,N=220;i<=N;i++){
    const t=i/N, a=Math.PI+t*4.25*2*Math.PI, r=62+t*44;
    x=262+t*20+r*Math.cos(a); y=250-t*185+r*.24*Math.sin(a); d+=' L'+x.toFixed(1)+' '+y.toFixed(1);
  }
  svg.append(s('path',{class:'track',d,pathLength:1}));
  const g=s('g',{transform:'translate('+x.toFixed(1)+' '+y.toFixed(1)+') rotate(8)'}), ship=s('g',{class:'ship'});
  ship.append(s('path',{d:'M-46 -7 Q-24 -2 0 -3 Q24 -2 46 -7 Q24 5 0 4 Q-24 5 -46 -7Z'}),s('path',{d:'M-2.4 -13 L2.4 -13 L1.4 30 L-1.4 30Z'}),s('path',{d:'M-13 28 L13 28 L10 33 L-10 33Z'}));
  g.append(ship); svg.append(g); return svg;
}
async function googleReady(){
  try{ const r=await fetch(SUPA_URL+'/auth/v1/settings',{headers:{apikey:SUPA_KEY}}); return !!(await r.json()).external.google; }catch(e){ return true; }
}
// Google refuses to sign people in inside other apps' built-in browsers
const inApp=()=>/FBAN|FBAV|Instagram|Messenger|Snapchat|TikTok|musical_ly|Line\/|; wv\)/i.test(navigator.userAgent);
async function copy(text,done){ try{ await navigator.clipboard.writeText(text); }catch(e){ throw new Error("Couldn't copy it. Press and hold the link to copy it yourself."); } toast(done); }
async function frontDoor(){
  const code=readInvite(); let inv=null, dead=false;
  const [ready,peek]=await Promise.all([within(4000,googleReady()), code?within(4000,sb.rpc('peek_invite',{invite_code:code})):null]);   // don't leave someone staring at a blank page on weak signal
  if(me) return;                     // signed in while we were asking
  if(peek&&!peek.error){ inv=peek.data[0]||null; dead=!inv; if(dead) store.set('liftInvite',null); }
  const stuck=inApp(), here=HOME+(inv?'#join='+code:'');
  const go=stuck?h('button',{onclick:busy(()=>copy(here,'Link copied. Now open Safari or Chrome.'))},'Copy link'):h('button',{class:'google',disabled:ready===false,onclick:busy(async()=>{
    const {error}=await sb.auth.signInWithOAuth({provider:'google',options:{redirectTo:HOME}});
    if(error) throw new Error("Couldn't open Google sign-in. Try again.");
  })},'Continue with Google');
  const fine=ready===false?"Sign-in isn't switched on yet. Check back soon."
    :stuck?'Google blocks sign-in inside this app. Copy the link, then open it in Safari or Chrome.'
    :dead?'That invite has expired or been used up. Ask for a fresh link, or start your own club.'
    :'Invite only. Your club sees your handle, never your email.';
  show(
    h('div',{class:'hero'},
      h('div',{},
        h('h1',{},inv?"You're invited.":'Lunch is a contest.'),
        h('p',{class:'lede'},inv?inv.invited_by+' wants you in '+inv.crew_name+', a private leaderboard for glider flights. Sign in to take your spot.'
          :'Throw it. Find lift. Stay up longest. '+BRAND+' keeps score for you and the friends you fly with.'),
        go, h('p',{class:'fine'},fine)),
      climbArt()),
    inv?'':h('div',{class:'how'},
      h('div',{},h('h2',{},'Start a club'),h('p',{},'Name it. It stays private: only members see the board or where you fly.')),
      h('div',{},h('h2',{},'Text the link'),h('p',{},'Ten spots per link, and it dies after a week. You decide who gets one.')),
      h('div',{},h('h2',{},'Settle it'),h('p',{},'Longest flight, highest launch, most airtime. The board remembers.'))));
}

// ---------------------------------------------------------------- signed-in steps
function pickHandle(){
  const name=h('input',{name:'handle',required:true,minlength:2,maxlength:24,autocomplete:'off',autocapitalize:'off'});
  show(h('div',{class:'step'},h('h1',{},'Pick a handle'),h('p',{},'This is the name your club sees. A nickname or first name works, and you can change it later.'),
    h('form',{onsubmit:busy(async()=>{
      const v=name.value.trim(); if(v.length<2) throw new Error('Use at least 2 characters.');
      const r=await sb.from('pilots').insert({id:me.id,handle:v});
      if(r.error&&r.error.code==='23505') return catchUp();               // already picked in another tab
      await ask(r); me.handle=v; await enter();
    })},h('label',{},'Handle',name),h('div',{class:'btns'},h('button',{},'Save handle')))));
  name.focus();
}
async function catchUp(){            // another tab may have picked the handle while this one sat waiting
  if(!me||me.handle) return;
  const who=me, p=await ask(sb.from('pilots').select('handle').eq('id',who.id).maybeSingle());
  if(p&&me===who&&!who.handle){ who.handle=p.handle; await enter(); }
}
async function enter(openId){
  const code=readInvite();
  if(code){
    const r=await sb.rpc('peek_invite',{invite_code:code});
    if(!r.error&&!r.data[0]){ store.set('liftInvite',null); toast('That invite has expired or been used up.'); }
    else if(!r.error) return acceptInvite(code,r.data[0]);
  }
  const clubs=await ask(sb.from('crews').select('id,name,owner_id').order('created_at'));
  if(!clubs.length) return startClub(false);
  const want=openId||store.get('liftLast');
  return openClub(clubs.find(c=>c.id===want)||clubs[0],clubs);
}
function acceptInvite(code,inv){
  show(h('div',{class:'step'},h('h1',{},'Join '+inv.crew_name+'?'),h('p',{},inv.invited_by+' invited you. Members see your handle and the flights you log here.'),
    h('div',{class:'btns'},
      h('button',{onclick:busy(async()=>{ const id=await ask(sb.rpc('join_crew',{invite_code:code})); store.set('liftInvite',null); await enter(id); toast("You're in."); })},'Join the club'),
      h('button',{class:'quiet',onclick:busy(async()=>{ store.set('liftInvite',null); await enter(); })},'No thanks'))));
}
function startClub(canCancel){
  const name=h('input',{name:'club',required:true,minlength:2,maxlength:40,autocomplete:'off'});
  show(h('div',{class:'step'},h('h1',{},'Start a club'),h('p',{},"You run it: you decide who gets the link and who gets removed. Got a friend's invite instead? Open their link."),
    h('form',{onsubmit:busy(async()=>{
      const v=name.value.trim(); if(v.length<2) throw new Error('Use at least 2 characters.');
      await enter(await ask(sb.rpc('create_crew',{crew_name:v})));
    })},h('label',{},'Club name',name),h('div',{class:'btns'},h('button',{},'Start club'),
      canCancel&&h('button',{type:'button',class:'quiet',onclick:busy(()=>enter())},'Cancel')))));
  name.focus();
}

// ---------------------------------------------------------------- the club
function segment(label,opts,cur,set){
  const box=h('div',{class:'pick',role:'group','aria-label':label});
  opts.forEach(([v,text])=>box.append(h('button',{type:'button','aria-pressed':String(v===cur),onclick:e=>{
    set(v); for(const b of box.children) b.setAttribute('aria-pressed',String(b===e.currentTarget)); drawBoard();
  }},text)));
  return box;
}
async function openClub(c,clubs){
  const here=club={...c,mine:c.owner_id===me.id,flights:[],members:[],names:new Map()};
  store.set('liftLast',c.id);
  await loadClub(here); if(here!==club) return;
  const since=n=>here.flights.some(f=>f.flown_on>=daysAgo(n));     // open on the newest board that has something on it
  period=since(0)?'today':since(6)?'week':here.flights.length?'all':'today';
  show(
    h('div',{class:'clubhead'},
      h('div',{},h('h1',{},club.name),h('p',{id:'count'})),
      h('div',{class:'btns'},h('button',{onclick:logFlight},'Log a flight'),
        club.mine&&h('button',{class:'quiet',onclick:()=>document.getElementById('invite').scrollIntoView({behavior:'smooth',block:'center'})},'Invite friends'))),
    h('div',{class:'cols'},
      h('div',{},
        h('section',{},h('div',{class:'filters'},
            segment('Score by',[['time','Longest'],['launch','Highest'],['air','Airtime']],metric,v=>{metric=v;}),
            segment('Period',[['today','Today'],['week','7 days'],['all','All time']],period,v=>{period=v;})),
          h('ol',{class:'board',id:'board'})),
        h('section',{},h('h2',{},'Latest flights'),h('ul',{class:'list',id:'flights'}))),
      h('div',{},
        club.mine&&h('section',{class:'panel invite',id:'invite'}),
        h('section',{},h('h2',{},'Members'),h('ul',{class:'list',id:'members'})),
        h('section',{},h('h2',{},'Your clubs'),h('div',{class:'btns'},
          clubs.filter(k=>k.id!==c.id).map(k=>h('button',{class:'quiet',onclick:busy(()=>openClub(k,clubs))},k.name)),
          h('button',{class:'quiet',onclick:()=>startClub(true)},'Start another club'))),
        h('section',{class:'btns'},
          h('button',{class:'link',onclick:busy(changeHandle)},'Change handle'),
          club.mine&&h('button',{class:'link',onclick:busy(renameClub)},'Rename club'),
          club.mine?h('button',{class:'link',onclick:busy(deleteClub)},'Delete this club'):h('button',{class:'link',onclick:busy(leaveClub)},'Leave this club')))));
  draw(); if(club.mine) drawInvite();
  timer=setInterval(()=>{ if(!document.hidden) refresh(); },30000);
}
async function loadClub(c){
  const [members,pilots,flights]=await Promise.all([
    ask(sb.from('crew_members').select('pilot_id,joined_at').eq('crew_id',c.id).order('joined_at')),
    ask(sb.from('pilots').select('id,handle')),
    ask(sb.from('crew_flights').select('id,pilot_id,flown_on,secs,launch_ft,spot,lat,lon,notes,created_at').eq('crew_id',c.id)
      .order('flown_on',{ascending:false}).order('created_at',{ascending:false}).limit(1000))]);
  c.members=members; c.flights=flights; c.names=new Map(pilots.map(p=>[p.id,p.handle]));
}
async function refresh(){            // quiet background update; a missed one is caught next time
  const c=club, n=++drawSeq; if(!c||!document.getElementById('board')) return;
  try{ await loadClub(c); if(c===club&&n===drawSeq&&document.getElementById('board')) draw(); }catch(e){}
}
const nameOf=id=>club.names.get(id)||'Former member';
function draw(){ drawBoard(); drawFlights(); drawMembers(); }

function standings(flights,metric,from){
  const best=new Map();
  for(const f of flights){
    if(from&&f.flown_on<from) continue;
    const v=metric==='launch'?f.launch_ft:f.secs; if(v==null) continue;
    const r=best.get(f.pilot_id);
    if(metric==='air') best.set(f.pilot_id,{v:(r?r.v:0)+v,n:(r?r.n:0)+1,f});
    else if(!r||v>r.v) best.set(f.pilot_id,{v,n:1,f});
  }
  const rows=[...best].map(([id,r])=>({id,...r})).sort((a,b)=>b.v-a.v);
  rows.forEach((r,i)=>{ r.pos=i&&rows[i-1].v===r.v?rows[i-1].pos:i+1; });      // ties share a place
  return rows;
}
function drawBoard(){
  const box=document.getElementById('board'); if(!box) return;
  const from=period==='today'?daysAgo(0):period==='week'?daysAgo(6):null, rows=standings(club.flights,metric,from);
  if(!rows.length){ box.replaceChildren(h('li',{class:'empty'},club.flights.some(f=>!from||f.flown_on>=from)?(metric==='launch'?'No launch heights logged yet.':'No flight times logged yet.')
    :period==='today'?'Nobody has flown today. First throw takes the lead.':'No flights here yet.')); return; }
  box.replaceChildren(...rows.map(r=>h('li',{class:r.pos===1?'lead':''},h('span',{class:'pos'},r.pos),
    h('span',{class:'who'},nameOf(r.id),h('small',{},metric==='air'?r.n+(r.n===1?' flight':' flights'):[niceDay(r.f.flown_on),r.f.spot].filter(Boolean).join(', '))),
    h('span',{class:'val'},metric==='launch'?r.v+' ft':clock(r.v)))));
}
function drawFlights(){
  const box=document.getElementById('flights');
  if(!club.flights.length){ box.replaceChildren(h('li',{class:'empty'},'Flights show up here as people log them.')); return; }
  box.replaceChildren(...club.flights.slice(0,25).map(f=>h('li',{},
    h('span',{},nameOf(f.pilot_id)+', '+[f.secs!=null&&clock(f.secs),f.launch_ft!=null&&f.launch_ft+' ft launch'].filter(Boolean).join(', '),
      h('small',{},[niceDay(f.flown_on),f.spot,f.notes].filter(Boolean).join(', '),f.lat!=null&&' ',
        f.lat!=null&&h('a',{href:'https://www.google.com/maps?q='+Number(f.lat)+','+Number(f.lon),target:'_blank',rel:'noopener noreferrer'},'Map'))),
    (f.pilot_id===me.id||club.mine)&&h('button',{class:'link','aria-label':'Delete flight by '+nameOf(f.pilot_id),onclick:busy(async()=>{
      if(!confirm('Delete this flight?')) return;
      await ask(sb.from('crew_flights').delete().eq('id',f.id)); await refresh();
    })},'Delete'))));
}
function drawMembers(){
  document.getElementById('count').textContent=club.members.length===1?'Just you so far':club.members.length+' members';
  document.getElementById('members').replaceChildren(...club.members.map(m=>h('li',{},
    h('span',{},nameOf(m.pilot_id)+(m.pilot_id===me.id?' (you)':''),m.pilot_id===club.owner_id&&h('small',{},'Runs the club')),
    club.mine&&m.pilot_id!==me.id&&h('button',{class:'link','aria-label':'Remove '+nameOf(m.pilot_id),onclick:busy(async()=>{
      if(!confirm('Remove '+nameOf(m.pilot_id)+'? Their flights stay on the board, and your current invite link stops working.')) return;
      await ask(sb.from('crew_members').delete().eq('crew_id',club.id).eq('pilot_id',m.pilot_id)); await refresh(); await drawInvite();
    })},'Remove'))));
}
async function drawInvite(){
  const c=club, box=document.getElementById('invite'); if(!box) return;
  let inv; try{ inv=(await ask(sb.from('crew_invites').select('id,code,uses,max_uses,expires_at').eq('crew_id',c.id)))[0]; }catch(e){ toast(e.message); return; }
  if(c!==club) return;
  const live=inv&&new Date(inv.expires_at)>new Date()&&inv.uses<inv.max_uses;
  const make=label=>h('button',{class:live?'quiet':'',onclick:busy(async()=>{
    if(live&&!confirm('Make a new link? The old one stops working.')) return;
    await ask(sb.rpc('create_invite',{crew:c.id})); await drawInvite();
  })},label);
  if(!live){ box.replaceChildren(h('h2',{},'Invite friends'),h('p',{},'Make a link and text it. It works for 10 people over 7 days.'),make('Make invite link')); return; }
  const url=HOME+'#join='+inv.code, left=inv.max_uses-inv.uses, until=new Date(inv.expires_at).toLocaleDateString(undefined,{month:'short',day:'numeric'});
  const field=h('input',{readonly:true,value:url,'aria-label':'Invite link',onfocus:e=>e.target.select()});
  box.replaceChildren(h('h2',{},'Invite friends'),h('p',{},left+(left===1?' spot':' spots')+' left, good until '+until+'. Anyone with this link can join.'),field,
    h('div',{class:'btns'},
      h('button',{onclick:busy(async()=>{
        if(navigator.share){
          try{ await navigator.share({title:BRAND,text:'Join '+c.name+' on '+BRAND,url}); }
          catch(e){ if(e.name!=='AbortError') throw new Error("Couldn't open sharing. Copy the link instead."); }
          return;
        }
        try{ await navigator.clipboard.writeText(url); toast('Link copied.'); }catch(e){ field.focus(); toast('Copy the selected link.'); }
      })},navigator.share?'Share link':'Copy link'),
      make('New link'),
      h('button',{class:'link',onclick:busy(async()=>{ await ask(sb.from('crew_invites').delete().eq('id',inv.id)); await drawInvite(); toast('Link turned off.'); })},'Turn off')));
}

// ---------------------------------------------------------------- logging
function logFlight(){
  const num=(name,max)=>h('input',{name,type:'number',min:0,max,step:1,inputmode:'numeric',placeholder:'0'});
  const min=num('min',599), sec=num('sec',59), ft=num('ft',1500);
  const spots=[...new Set(club.flights.map(f=>f.spot).filter(Boolean))].slice(0,20);
  const spot=h('input',{name:'spot',maxlength:60,list:'spots',autocomplete:'off',value:store.get('liftSpot')});
  const day=h('input',{name:'day',type:'date',required:true,value:daysAgo(0),max:daysAgo(0)});
  const pin=h('input',{type:'checkbox',name:'pin'}), notes=h('input',{name:'notes',maxlength:200,autocomplete:'off'});
  const box=h('dialog',{'aria-label':'Log a flight',onclose:()=>{ document.body.append(toastBox); box.remove(); }},h('h2',{},'Log a flight'),
    h('p',{class:'hint'},'A time or a launch height is all you need.'),
    h('form',{onsubmit:busy(async()=>{
      const secs=(+min.value||0)*60+(+sec.value||0), feet=+ft.value||0;
      if(!secs&&!feet) throw new Error('Add a flight time or a launch height.');
      const save=box.querySelector('form .btns button'); save.textContent='Saving';
      try{
      const row={crew_id:club.id,pilot_id:me.id,flown_on:day.value,secs:secs||null,launch_ft:feet||null,spot:spot.value.trim()||null,notes:notes.value.trim()||null};
      if(pin.checked){
        save.textContent='Getting location';
        const pos=await new Promise((ok,no)=>navigator.geolocation?navigator.geolocation.getCurrentPosition(ok,no,{timeout:10000,maximumAge:120000}):no()).catch(()=>null);
        if(!pos) throw new Error("Couldn't get your location. Untick it, or allow location and try again.");
        row.lat=+pos.coords.latitude.toFixed(5); row.lon=+pos.coords.longitude.toFixed(5);
      }
      await ask(sb.from('crew_flights').insert(row)); store.set('liftSpot',row.spot); box.close(); await refresh(); toast('Flight logged.'+placed(row));
      }finally{ save.textContent='Log flight'; }
    })},
      h('div',{class:'row'},h('label',{},'Minutes',min),h('label',{},'Seconds',sec),h('label',{},'Launch (ft)',ft)),
      h('div',{class:'row'},h('label',{},'Spot (optional)',spot,h('datalist',{id:'spots'},spots.map(s=>h('option',{value:s})))),h('label',{},'Date',day)),
      h('label',{},'Notes (optional)',notes),
      h('label',{class:'check'},pin,'Add my location. Only the club sees it.'),
      h('div',{class:'btns'},h('button',{},'Log flight'),h('button',{type:'button',class:'quiet',onclick:()=>box.close()},'Cancel'))));
  document.body.append(box); box.showModal(); min.focus();
}
function placed(row){                // tell them where that throw put them
  if(row.flown_on!==daysAgo(0)||!row.secs) return '';
  const mine=standings(club.flights,'time',daysAgo(0)).find(r=>r.id===me.id); if(!mine||club.members.length<2) return '';
  return mine.pos===1?" You're leading today.":" You're number "+mine.pos+' today.';
}
async function changeHandle(){
  const v=(prompt('New handle (2 to 24 characters)',me.handle)||'').trim(); if(!v||v===me.handle) return;
  if(v.length<2||v.length>24) throw new Error('Use 2 to 24 characters.');
  await ask(sb.from('pilots').update({handle:v}).eq('id',me.id)); me.handle=v; await refresh();
}
async function renameClub(){
  const v=(prompt('New club name (2 to 40 characters)',club.name)||'').trim(); if(!v||v===club.name) return;
  if(v.length<2||v.length>40) throw new Error('Use 2 to 40 characters.');
  await ask(sb.from('crews').update({name:v}).eq('id',club.id)); await enter(club.id); toast('Club renamed.');
}
async function leaveClub(){
  if(!confirm('Leave '+club.name+'? Your flights stay on its board.')) return;
  await ask(sb.from('crew_members').delete().eq('crew_id',club.id).eq('pilot_id',me.id)); club=null; await enter();
}
async function deleteClub(){
  const typed=prompt('This deletes the club and every flight in it for everyone. Type '+club.name+' to confirm.');
  if(typed==null) return;
  if(typed.trim()!==club.name){ toast("That didn't match, so nothing was deleted."); return; }
  await ask(sb.from('crews').delete().eq('id',club.id)); club=null; await enter();
}

// ---------------------------------------------------------------- start
async function start(session){
  document.getElementById('signOut').hidden=!session;
  if(!session){ me=null; club=null; return frontDoor(); }
  me={id:session.user.id,handle:null};
  const p=await ask(sb.from('pilots').select('handle').eq('id',me.id).maybeSingle());
  if(!p) return pickHandle();
  me.handle=p.handle; return enter();
}
function failed(e){ show(h('div',{class:'step'},h('h1',{},'No signal'),h('p',{},e.message),h('button',{onclick:()=>location.reload()},'Try again'))); }
document.getElementById('signOut').onclick=busy(async()=>{ await sb.auth.signOut({scope:'local'}); });
document.addEventListener('visibilitychange',()=>{ if(!document.hidden){ refresh(); catchUp().catch(()=>{}); } });
window.addEventListener('hashchange',()=>{ if(location.hash.startsWith('#join=')) location.reload(); });
let current;                         // rebuild the page only when the person changes, not on token refreshes
sb.auth.onAuthStateChange((ev,session)=>{
  const id=session?session.user.id:null; if(id===current) return; current=id;
  setTimeout(()=>start(session).catch(failed),0);
});
