/* HealthAdda web app. Screens are plain HTML strings; all data and every permission check live on the server. */
(function(){
'use strict';
var LANG=(function(){try{return localStorage.getItem('myhealth_lang')||'en';}catch(e){return 'en';}})();
var FS=(function(){try{return +localStorage.getItem('myhealth_fs')||0;}catch(e){return 0;}})();
var cared=[], callState=null;
var pub={}, db=null, metaMap={}, session=null, inviteShown=null, mine=[], view={name:'home'};
var tab={patient:'home',clinic:'queue',pharmacy:'work',scan:'work',admin:'overview'};
var editing=null, flashMsg=null, adminResult={}, scanned=null, lookupRes=null, visitPrefill=null;

var ROLES={
  patient:{ic:'&#129489;',label:'Patient',desc:'Book a doctor, see your turn in the queue, carry prescriptions and test orders as QR codes, and keep every report in one place.',demo:['PAT-1001','demo1234']},
  clinic:{ic:'&#129658;',label:'Clinic / doctor',desc:'Run the day\'s queue, write prescriptions and test orders, see past records the patient allows, and set follow-ups.',demo:['CLN-001','demo1234'],prefix:'CLN'},
  pharmacy:{ic:'&#128138;',label:'Medical shop',desc:'Scan a prescription QR or receive an order from the patient, check it and mark medicines given, in full or in part.',demo:['PHR-001','demo1234'],prefix:'PHR'},
  scan:{ic:'&#129514;',label:'Lab / scan centre',desc:'Scan a test order QR or receive a booking, confirm the date and time, and upload the report.',demo:['SCN-001','demo1234'],prefix:'SCN'},
  admin:{ic:'&#9881;&#65039;',label:'Administrator',desc:'Add partners and change settings. Cannot open any patient record.',demo:['ADMIN-01','admin1234']}
};
var KIND={order:'Medicine order',emergency:'Emergency summary',profile:'Profile',appt:'Appointment',visit:'Visit note',rx:'Prescription',scanreq:'Test order',scanacc:'Test booked',scanrep:'Test report',dispensed:'Medicines given'};
var TESTS=['Complete blood count','Blood sugar (fasting)','Lipid profile','Thyroid (TSH)','Urine routine','X-ray','Ultrasound','CT scan','MRI','ECG'];
var AREAS=['Thillai Nagar','Thiruverumbur','Srirangam','Cantonment','Woraiyur','K. K. Nagar','Thuvakudi','Chathiram','Ariyamangalam','Tennur'];
var SLOTS=['09:00','09:30','10:00','10:30','11:00','11:30','12:00','16:00','16:30','17:00','17:30','18:00'];
var DAY=86400000;

/* ---------- helpers ---------- */
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
function fmt(ts){return new Date(ts).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short'});}
function fmtD(d){if(!d)return '';var x=new Date(d+'T00:00:00');return isNaN(x)?d:x.toLocaleDateString('en-IN',{weekday:'short',day:'numeric',month:'short',year:'numeric'});}
function iso(ts){var d=new Date(ts);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');}
function today(){return iso(Date.now());}
function addDays(dstr,n){return iso(new Date(dstr+'T12:00:00').getTime()+n*DAY);}
function daysUntil(dstr){return Math.round((new Date(dstr+'T12:00:00').getTime()-new Date(today()+'T12:00:00').getTime())/DAY);}
function nm(id){var a=db.accounts[id];return a&&a.name?a.name:id;}
function $(s){return document.querySelector(s);}
function flash(t,type){flashMsg={t:t,type:type||'ok'};}
function active(role){return Object.values(db.accounts).filter(function(a){return a.role===role&&a.status==='active';}).sort(function(a,b){return a.id<b.id?-1:1;});}
function metaOf(r){return metaMap[r]||{};}
function meds(a,given){return (a||[]).map(function(i){var t=esc(i.name)+(i.dose?' - '+esc(i.dose):'')+(i.days?' for '+esc(i.days)+' days':'');return given&&given.indexOf(i.name)>=0?'<span class="given">'+t+'</span> <span class="badge ok">given</span>':t;}).join('<br>');}
function digits(s){return String(s||'').replace(/\D/g,'').slice(-10);}
function opt(list,sel){return list.map(function(x){var v=typeof x==='string'?x:x[0],l=typeof x==='string'?x:x[1];return '<option value="'+esc(v)+'"'+(v===sel?' selected':'')+'>'+esc(l)+'</option>';}).join('');}

/* ---------- talking to the server ---------- */
async function api(method,path,body){
  var r;
  try{r=await fetch('/api/'+path,{method:method,headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});}
  catch(e){throw 'No connection to HealthAdda. Check your internet and try again.';}
  var d=await r.json().catch(function(){return {};});
  if(r.ok)return d;
  if(r.status===401&&session)signedOut();
  throw d.error||'Something went wrong. Please try again.';
}
function post(path,body){return api('POST',path,body||{});}
var stateSeq=0;
async function loadState(){
  var seq=++stateSeq, d=await api('GET','state');
  if(seq!==stateSeq)return; /* a newer answer is on its way */
  metaMap={}; d.records.forEach(function(m){metaMap[m.rid]=m;});
  var acc={}; d.accounts.forEach(function(a){acc[a.id]=a;});
  if(d.me.role==='patient'){
    acc[d.me.id]={id:d.me.id,role:'patient',caregivers:d.caregivers};
    d.caredFor.forEach(function(c){acc[c.id]={id:c.id,role:'patient',rel:c.rel};});
  }
  db={accounts:acc,settings:d.settings,requests:d.requests,alerts:d.alerts,caredFor:(d.caredFor||[]).map(function(c){return c.id;}),stats:d.stats,sealed:d.sealed,log:d.log};
  pub.announce=d.settings.announce;
  session={id:d.me.id,role:d.me.role,acc:d.me};
  var own=function(p){return d.me.role!=='patient'||p.patientId===d.me.id;};
  mine=d.mine.filter(own); cared=d.mine.filter(function(p){return !own(p);});
  listen();
}
/* The server says "changed" when anything this person can see changes. A slow poll covers lost connections. */
var events=null, refreshTimer=0;
function listen(){
  if(events||!window.EventSource)return;
  events=new EventSource('/api/events');
  events.onmessage=refreshSoon;
}
function refreshSoon(){clearTimeout(refreshTimer);refreshTimer=setTimeout(refresh,250);}
async function refresh(){
  if(!session)return;
  try{await loadState();}catch(e){if(!session)render();return;}
  keepRender();
}
setInterval(function(){if(!document.hidden)refresh();},60000);
document.addEventListener('visibilitychange',function(){if(!document.hidden)refresh();});
function signedOut(){
  if(events){events.close();events=null;}
  stateSeq++;stopCam();hideSms();callState=null;session=null;db=null;metaMap={};mine=[];cared=[];scanned=null;lookupRes=null;visitPrefill=null;editing=null;inviteShown=null;adminResult={};
  view={name:'home'};tab={patient:'home',clinic:'queue',pharmacy:'work',scan:'work',admin:'overview'};
}
async function enter(){
  await loadState(); view={name:'portal'};
  if(session.role==='patient'&&(pendingReqs().length||famPending().length))flash('Someone is asking to see records. Please review it.','warn');
}
/* Draws the page again without losing what the person has typed, opened or focused. */
function keepRender(){
  var chosen=Array.prototype.some.call(document.querySelectorAll('input[type=file]'),function(i){return i.files.length;});
  if(chosen)return; /* a picked file cannot be put back, so wait for the next draw */
  var formKey=function(f){return f?f.dataset.form+'|'+(f.dataset.rid||f.dataset.pid||f.dataset.id||''):'';};
  var fields=function(){var seen={};return Array.prototype.map.call(document.querySelectorAll('#app input,#app select,#app textarea'),function(e){
    var k=formKey(e.form)+'|'+e.name+'|'+(e.type==='radio'?e.value:''); seen[k]=(seen[k]||0)+1; return [k+'|'+seen[k],e];});};
  var folds=function(){var seen={};return Array.prototype.map.call(document.querySelectorAll('#app details'),function(e){
    var k=(e.querySelector('summary')||{}).textContent; seen[k]=(seen[k]||0)+1; return [k+'|'+seen[k],e];});};
  var old={}, open={}, focus=null, y=window.scrollY;
  fields().forEach(function(x){var e=x[1]; if(!e.form)return; old[x[0]]=e.type==='checkbox'||e.type==='radio'?{c:e.checked,d:e.checked!==e.defaultChecked}:{v:e.value,d:e.tagName==='SELECT'||e.value!==e.defaultValue};
    if(e===document.activeElement)focus=[x[0],e.type==='text'||e.tagName==='TEXTAREA'?e.selectionStart:null];});
  folds().forEach(function(x){open[x[0]]=x[1].open;});
  render();
  fields().forEach(function(x){var e=x[1],o=old[x[0]]; if(o&&o.d&&!e.disabled){if('c' in o)e.checked=o.c;else if(e.tagName!=='SELECT'||Array.prototype.some.call(e.options,function(q){return q.value===o.v;}))e.value=o.v;}
    if(focus&&focus[0]===x[0]){e.focus({preventScroll:true});if(focus[1]!==null)try{e.setSelectionRange(focus[1],focus[1]);}catch(err){}}});
  folds().forEach(function(x){if(x[0] in open)x[1].open=open[x[0]];});
  window.scrollTo(0,y);
}
function caredFor(){return db.caredFor;}
function myProfile(){return mine.find(function(p){return p.kind==='profile';})||{};}
function profileOf(pid,pool){return (pool||cared).find(function(p){return p.kind==='profile'&&p.patientId===pid;})||{};}
function emergencyOf(pid,pool){return (pool||mine).find(function(p){return p.kind==='emergency'&&p.patientId===pid;});}
function alertsFor(pid){return (db.alerts||[]).filter(function(a){return a.patientId===pid&&!a.ack;});}

function showSms(code,purpose){
  var old=document.getElementById('smsbox'); if(old)old.remove();
  var d=document.createElement('div'); d.id='smsbox'; d.className='sms'; d.setAttribute('role','status');
  d.innerHTML='<div class="from">&#128241; SMS &middot; HLTADA &middot; now</div><div style="margin:6px 0 2px">'+esc(purpose)+'</div><div class="code">'+code+'</div><div class="small muted">Test mode: no real SMS is sent. The code is valid for 5 minutes.</div><div class="actions" style="margin-top:10px"><button class="sm" data-act="otpFill">Fill the code</button><button class="sm alt" data-act="smsClose">Close</button></div>';
  document.body.appendChild(d); translate(d);
}
function hideSms(){var o=document.getElementById('smsbox'); if(o)o.remove();}
/* ---------- shared view parts ---------- */
function render(){
  var u=$('#userbox'), bn=$('#banner');
  var who=session?(session.role==='patient'?(myProfile().name||'Patient'):session.acc.name):'';
  u.innerHTML=session?('<span>'+esc(who)+' &middot; <b>'+esc(session.id)+'</b></span><span class="badge ok">&#128274; Signed in securely</span><button class="alt sm" data-act="logout">Sign out</button>'):'';
  bn.innerHTML=(pub.testMode?'<div class="notice warn testbar"><b>Test version.</b> <span>Use made-up names and numbers only, never real patient details.</span></div>':'')+(pub.announce?'<div class="notice warn"><b>Notice from the administrator:</b> <span>'+esc(pub.announce)+'</span></div>':'');
  var f=flashMsg?('<div class="notice '+esc(flashMsg.type)+'" role="status">'+esc(flashMsg.t)+'</div>'):'';
  var body='';
  if(view.name==='home')body=home();
  else if(view.name==='login')body=loginView();
  else if(view.name==='activate')body=activateView();
  else if(view.name==='portal')body=portalView();
  $('#app').innerHTML=f+body;
  var v=document.getElementById('cam');
  if(v&&camStream&&v.srcObject!==camStream){v.srcObject=camStream;v.play().catch(function(){});}
  document.body.classList.remove('fs-0','fs-1','fs-2');document.body.classList.add('fs-'+FS);
  document.documentElement.lang=LANG==='en'?'en-IN':LANG;
  Array.prototype.forEach.call(document.querySelectorAll('#langseg button'),function(b){b.classList.toggle('on',b.dataset.l===LANG);b.setAttribute('aria-pressed',b.dataset.l===LANG);});
  Array.prototype.forEach.call(document.querySelectorAll('#fsseg button'),function(b){b.classList.toggle('on',+b.dataset.s===FS);b.setAttribute('aria-pressed',+b.dataset.s===FS);});
  renderCall();
  translate(document.querySelector('header.top'));translate($('#banner'));translate($('#app'));translate(document.querySelector('footer'));
  if(pendingSms){var ps=pendingSms;pendingSms=null;showSms(ps[0],ps[1]);}
}
var pendingSms=null;
function tabsHtml(role,list){
  return '<div class="tabs" role="tablist">'+list.map(function(x){return '<button role="tab" aria-selected="'+(tab[role]===x[0])+'" class="'+(tab[role]===x[0]?'on':'')+'" data-act="tab" data-tab="'+x[0]+'">'+x[1]+(x[2]?'<span class="count">'+x[2]+'</span>':'')+'</button>';}).join('')+'</div>';
}
function recBody(p,meta){
  var d=[];
  function add(k,v,raw){if(v!==undefined&&v!==''&&v!==null)d.push('<dt>'+k+'</dt><dd>'+(raw?v:esc(v))+'</dd>');}
  if(p.patientName)add('Patient',p.patientName+' ('+p.patientId+')');
  if(p.clinicId&&p.kind!=='appt')add('Clinic',nm(p.clinicId));
  if(p.kind==='appt'){add('Clinic',nm(p.clinicId));add('Date',fmtD(p.date)+(p.slot?', '+p.slot:''));add('Reason',p.reason);}
  if(p.kind==='visit'){add('Complaint',p.complaint);add('Diagnosis',p.diagnosis);add('Advice',p.advice);
    if(p.items&&p.items.length)add('Medicines',meds(p.items),true);if(p.followUp)add('Follow-up',fmtD(p.followUp));}
  if(p.kind==='rx')add('Medicines',meds(p.items,meta&&meta.given),true);
  if(p.kind==='scanreq'){add('Test',p.test);add('Reason',p.reason);}
  if(p.kind==='scanacc'){add('Test',p.test);add('Lab',nm(p.scanId));add('Date and time',p.when);}
  if(p.kind==='scanrep'){add('Test',p.test);add('Lab',nm(p.scanId));add('Findings',p.findings);
    if(p.files)add('Report file',p.files.map(function(f){return '<a href="/api/files/'+esc(f.id)+'" target="_blank" rel="noopener">Open report file</a>';}).join('<br>'),true);}
  if(p.kind==='dispensed'){add('Medical shop',nm(p.pharmacyId));add('Given',meds(p.items),true);if(p.partial)add('Note','Part of the prescription. The rest can be bought later with the same QR.');}
  if(p.kind==='profile'){add('Name',p.name);add('Phone',p.phone);}
  if(p.kind==='order'){add('Medical shop',nm(p.pharmacyId));add('How',p.mode==='delivery'?'Home delivery':'Pickup at shop');if(p.address)add('Address',p.address);}
  if(p.kind==='emergency'){add('Blood group',p.blood);add('Allergies',p.allergies);add('Conditions',p.conditions);add('Daily medicines',p.meds);add('Emergency contact',p.contact);}
  return '<dl>'+d.join('')+'</dl>';
}
function sourceOf(p){return p.kind==='scanrep'||p.kind==='scanacc'?p.scanId:p.kind==='dispensed'?p.pharmacyId:p.clinicId;}
function recList(list,empty){
  return list.map(function(p){
    return '<details class="rec"><summary><span class="badge">'+KIND[p.kind]+'</span><span>'+fmt(p.ts)+'</span><span class="muted small">'+esc(nm(sourceOf(p)))+'</span></summary><div class="body">'+recBody(p,metaOf(p.rid))+'</div></details>';
  }).join('')||'<p class="muted small">'+empty+'</p>';
}
function codeOf(p){return p.code||'';}
function qrSvg(text){
  if(typeof qrcode==='undefined')return '<p class="small muted">QR image unavailable. Use the code below.</p>';
  var q=qrcode(0,'M');q.addData(text);q.make();
  return '<div class="qrimg" role="img" aria-label="QR code">'+q.createSvgTag({cellSize:4,margin:0,scalable:true})+'</div>';
}
function rxOpen(p){var m=metaOf(p.rid);return p.kind==='rx'&&!m.dispensedAt;}
function trOpen(p){var m=metaOf(p.rid);return p.kind==='scanreq'&&!m.claimedAt;}
function queueInfo(apptRid){
  var me=metaOf(apptRid); if(!me.appt)return null;
  var a=me.appt;
  return {appt:a,ahead:a.ahead,wait:(a.ahead+(a.inRoom?1:0))*(db.settings.avgMin||10)};
}
function stateBadge(a){return a.state==='waiting'?'<span class="badge warn">Waiting</span>':a.state==='in'?'<span class="badge">With doctor</span>':a.state==='done'?'<span class="badge ok">Seen</span>':a.state==='cancelled'?'<span class="badge bad">Cancelled</span>':'<span class="badge bad">Missed</span>';}

/* ---------- home ---------- */
function home(){
  var cards=Object.keys(ROLES).map(function(r){
    return '<div class="role"><div class="ic" aria-hidden="true">'+ROLES[r].ic+'</div><h2>'+ROLES[r].label+'</h2><p>'+ROLES[r].desc+'</p><button data-act="goLogin" data-role="'+r+'">Sign in</button></div>';
  }).join('');
  var demo='<tr><td>Patient</td><td class="mono">9000000001</td><td>OTP shown on screen</td></tr>'+
    '<tr><td>Family caregiver (son of Patient A)</td><td class="mono">9000000004</td><td>OTP shown on screen</td></tr>'+
    ['clinic','pharmacy','scan','admin'].map(function(r){return '<tr><td>'+ROLES[r].label+'</td><td class="mono">'+ROLES[r].demo[0]+'</td><td class="mono">'+ROLES[r].demo[1]+'</td></tr>';}).join('')+
    '<tr><td>Patient (more)</td><td class="mono">9000000002, 9000000003</td><td>OTP shown on screen</td></tr><tr><td>Clinic, shop, lab (more)</td><td class="mono">CLN-002, PHR-002, SCN-002</td><td class="mono">demo1234</td></tr>';
  return '<section class="hero2"><div><span class="eyebrow">&#127807; Connected care for every family</span>'+
  '<h1>One health profile. <em>Every step of care.</em></h1>'+
  '<p class="lead">Book the doctor, get tests, receive reports and order medicines, all linked to one patient profile. The patient decides who sees what.</p>'+
  '<div class="cta"><button class="big" data-act="goLogin" data-role="patient">I am a patient</button><button class="big alt" data-act="goLogin" data-role="clinic">I run a clinic</button></div>'+
  '<div class="trust"><span>Encrypted records</span><span>Tamil, Hindi, English</span><span>Works on any phone</span></div></div>'+
  '<div class="art"><svg viewBox="0 0 460 380" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Illustration of the HealthAdda app on a phone"><defs><linearGradient id="g1" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#22a352"/><stop offset="1" stop-color="#0f766e"/></linearGradient><linearGradient id="g2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d9f2e1"/><stop offset="1" stop-color="#bfe6cc"/></linearGradient></defs><path d="M60 210C40 120 120 40 230 42s210 70 196 170-98 150-210 150S78 300 60 210z" fill="url(#g2)"/><path d="M28 300c30-40 70-34 84-8-34 6-58 18-84 8z" fill="#86cf9f"/><path d="M40 318c24-50 66-58 86-36-30 12-56 30-86 36z" fill="#4fb174"/><path d="M410 90c-30-20-62-4-66 22 26-6 46-8 66-22z" fill="#86cf9f"/><path d="M420 112c-34-6-58 16-56 40 22-14 40-22 56-40z" fill="#4fb174"/><rect x="160" y="40" width="150" height="300" rx="26" fill="#0d2b18"/><rect x="169" y="52" width="132" height="276" rx="18" fill="#ffffff"/><rect x="169" y="52" width="132" height="58" rx="18" fill="url(#g1)"/><rect x="169" y="90" width="132" height="20" fill="url(#g1)"/><path d="M185 70h6v6h6v6h-6v6h-6v-6h-6v-6h6z" fill="#fff"/><rect x="206" y="72" width="60" height="7" rx="3.5" fill="#fff" opacity=".9"/><rect x="206" y="84" width="40" height="5" rx="2.5" fill="#fff" opacity=".6"/><rect x="180" y="122" width="110" height="58" rx="10" fill="#eef9f1"/><text x="190" y="140" font-family="Segoe UI,Arial" font-size="9" fill="#4a5f52">Your token</text><text x="190" y="170" font-family="Segoe UI,Arial" font-size="28" font-weight="800" fill="#15803d">07</text><text x="236" y="160" font-family="Segoe UI,Arial" font-size="9" fill="#4a5f52">~12 min</text><rect x="180" y="190" width="52" height="46" rx="10" fill="#eef9f1"/><rect x="238" y="190" width="52" height="46" rx="10" fill="#eef9f1"/><text x="206" y="218" text-anchor="middle" font-size="18">💊</text><text x="264" y="218" text-anchor="middle" font-size="18">🧪</text><rect x="180" y="244" width="110" height="34" rx="10" fill="#e0f4f1"/><path d="M188 262h12l5-9 7 18 6-12 4 3h22" stroke="#0f766e" stroke-width="2.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/><rect x="180" y="286" width="110" height="28" rx="14" fill="#15803d"/><text x="235" y="304" text-anchor="middle" font-family="Segoe UI,Arial" font-size="10" font-weight="700" fill="#fff">Book a doctor</text><g><rect x="300" y="150" width="140" height="52" rx="14" fill="#fff" stroke="#cfe8d6"/><circle cx="322" cy="176" r="12" fill="#e1f4e7"/><path d="M316 176l4 4 8-8" stroke="#15803d" stroke-width="2.6" fill="none" stroke-linecap="round"/><text x="342" y="172" font-family="Segoe UI,Arial" font-size="11" font-weight="700" fill="#13261b">Report ready</text><text x="342" y="187" font-family="Segoe UI,Arial" font-size="9.5" fill="#4a5f52">Shared with doctor</text></g><g><rect x="22" y="110" width="146" height="52" rx="14" fill="#fff" stroke="#cfe8d6"/><circle cx="44" cy="136" r="12" fill="#e0f4f1"/><text x="44" y="141" text-anchor="middle" font-size="12">📞</text><text x="64" y="132" font-family="Segoe UI,Arial" font-size="11" font-weight="700" fill="#13261b">AI reminder call</text><text x="64" y="147" font-family="Segoe UI,Arial" font-size="9.5" fill="#4a5f52">Tamil · Hindi · English</text></g><g><rect x="34" y="214" width="130" height="46" rx="14" fill="#fff" stroke="#cfe8d6"/><text x="52" y="242" font-size="14">🔒</text><text x="72" y="234" font-family="Segoe UI,Arial" font-size="11" font-weight="700" fill="#13261b">Patient decides</text><text x="72" y="249" font-family="Segoe UI,Arial" font-size="9.5" fill="#4a5f52">OTP approval</text></g><path d="M355 248c0-10 14-14 20-4 6-10 20-6 20 4 0 14-20 24-20 24s-20-10-20-24z" fill="#ef4444" opacity=".9"/></svg></div></section>'+
  '<div class="sec-h" id="portals" style="margin-top:30px"><h2>Choose your portal</h2><p>Sign in as who you are. '+(pub.testMode?'Test accounts are listed at the bottom.':'')+'</p></div>'+
  '<div class="cards">'+cards+'</div>'+
  '<div class="statband"><div><b>1</b><span>profile for the whole journey</span></div><div><b>4</b><span>partners: clinic, lab, scan centre, medical shop</span></div><div><b>3</b><span>languages, with large text mode</span></div><div><b>0</b><span>patient records visible to the admin</span></div></div>'+
  '<div class="sec-h"><h2>How it works</h2><p>From the first booking to the follow-up visit, every step is connected.</p></div>'+
  '<div class="flow">'+[['Book','Token and live waiting time'],['Prescribe','Digital prescription and test orders'],['Test','Lab books it from the QR'],['Report','Goes to patient and doctor'],['Follow up','Medicines and reminders']].map(function(x){return '<div><b>'+x[0]+'</b><span>'+x[1]+'</span></div>';}).join('')+'</div>'+
  '<div class="sec-h"><h2>What makes it different</h2><p>Built for small local clinics and for families caring for elderly parents.</p></div>'+
  '<div class="feat">'+[['&#128274;','Patient-controlled privacy','Records are stored encrypted. A place that looks you up sees nothing until you approve or show your QR.'],['&#128222;','Reminders you can hear','Follow-up and test reminders in the app, read aloud in your language.'],['&#128106;','Family caregiver','A son or daughter can approve sharing and follow visits for an elderly parent.'],['&#128680;','Emergency summary','If the patient cannot answer, a doctor sees blood group and allergies, and the family is told at once.'],['&#128138;','Medicines by QR','Pick up at the shop or get home delivery, with live status from the pharmacy.'],['&#128200;','Live clinic queue','Patients see their token and estimated wait, so the waiting room stays calm.']].map(function(f){return '<div><i>'+f[0]+'</i><b>'+f[1]+'</b><p>'+f[2]+'</p></div>';}).join('')+'</div>'+

  (!pub.testMode?'':'<div class="card" style="margin-top:18px"><h2>Try the journey in 5 minutes</h2><ol class="script">'+
  '<li><b>Patient</b>: sign in with phone 9000000001 and the OTP shown on screen. Book a doctor at Kaveri Family Clinic for today. Note the token and the waiting time.</li>'+
  '<li><b>Clinic</b> CLN-001: In Today\'s queue, press <i>Call in</i>. Ask for access to past records, then approve it as the patient or as the family caregiver (phone 9000000004). Write the prescription, tick a blood test and set a follow-up date.</li>'+
  '<li><b>Patient</b>: On Home, order the medicines from Lakshmi Medicals for pickup or home delivery, and book the test at Cauvery Diagnostics. When a follow-up is due, press <i>Hear this reminder</i>.</li>'+
  '<li><b>Lab</b> SCN-001: Open the booking, confirm a date and time, then upload the report.</li>'+
  '<li><b>Medical shop</b> PHR-001: Open the order (or scan the QR), give the medicines, then update the delivery status.</li>'+
  '<li><b>Clinic</b>: Under Patient history, find 9000000001 and try <i>Emergency access</i>. The family is told at once.</li></ol></div>')+
  '<div class="card" style="margin-top:18px"><h2>How privacy works</h2><div class="steps" style="grid-template-columns:1fr">'+
  '<div><b>Stored encrypted</b>Each patient\'s records are locked with their own key before they are saved.</div>'+
  '<div><b>The patient decides</b>A QR code opens one prescription or test order. A doctor, lab or shop that finds a patient by ID or phone sees nothing until the patient or their family caregiver approves.</div>'+
  '<div><b>Emergency summary</b>If the patient cannot answer, a doctor can open only a short emergency summary. The patient and family are told straight away.</div>'+
  '<div><b>Administrator sees none of it</b>The administrator manages partners and settings. The server never sends them a patient record.</div>'+
  '</div></div>'+
  (!pub.testMode?'':'<div class="card" style="margin-top:18px"><details><summary><b>Demo sign-ins</b></summary><div class="tw" style="margin-top:10px"><table><thead><tr><th>Who</th><th>Phone or ID</th><th>Code or passcode</th></tr></thead><tbody>'+demo+'</tbody></table></div>'+
  '<p class="small muted" style="margin-top:10px">Patients sign in with their phone number and a one-time code. In test mode the code appears on screen instead of a real SMS. Clinics, shops and labs use their ID and passcode.</p></details></div>');
}

function loginView(){
  var r=view.role, R=ROLES[r], pre=view.prefill||'';
  if(r==='patient'){
    var o=view.otp;
    var formH=!o?'<form data-form="otpSend" autocomplete="off"><label for="li-phone">Mobile number</label><input id="li-phone" name="phone" inputmode="numeric" maxlength="14" placeholder="10 digit number" required autocomplete="tel"><p class="small muted" style="margin-top:8px">We will send a 6-digit code to this number.</p>'+
      '<div class="actions"><button type="submit" class="big">Send OTP</button>'+(pub.testMode?'<button type="button" class="alt" data-act="fillDemo">Fill demo number</button>':'')+'</div></form>':
      '<form data-form="otpVerify" autocomplete="off"><p>Code sent to <b>+91 ••••••'+esc(o.phone.slice(-4))+'</b></p><label for="otp-code">Enter the 6-digit code</label><input id="otp-code" name="code" inputmode="numeric" maxlength="6" autocomplete="one-time-code" required style="font-size:26px;letter-spacing:.3em;font-family:var(--mono);max-width:260px">'+
      '<div class="actions"><button type="submit" class="big">Verify and sign in</button><button type="button" class="alt" data-act="otpBack">Change number</button></div><p class="small" style="margin-top:12px"><button class="link" data-act="otpResend">Send the code again</button></p></form>';
    return '<p><button class="link" data-act="home">&larr; All portals</button></p>'+
    '<div class="card" style="max-width:500px"><h1 style="font-size:26px">Patient sign in</h1><p class="muted">For patients and family members.</p>'+formH+
    '<hr style="border:0;border-top:1px solid var(--line);margin:20px 0 14px"><p class="small"><button class="link" data-act="goActivate" data-role="patient">New here? Create a patient account</button></p></div>';
  }
  var extra='';
  if(r!=='admin')extra='<button class="link" data-act="goActivate" data-role="'+r+'">Activate invited ID</button>';
  return '<p><button class="link" data-act="home">&larr; All portals</button></p>'+
  '<div class="card" style="max-width:460px"><h1 style="font-size:21px">'+R.label+' sign in</h1>'+
  '<form data-form="login" autocomplete="off"><label for="li-id">ID</label><input id="li-id" name="id" value="'+esc(pre)+'" required autocapitalize="characters">'+
  '<label for="li-pass">Passcode</label><input id="li-pass" name="pass" type="password" required>'+
  '<div class="actions"><button type="submit">Sign in</button>'+(pub.testMode?'<button type="button" class="alt" data-act="fillDemo">Fill demo sign-in</button>':'')+'</div></form>'+
  '<p class="small muted" style="margin-top:14px">'+extra+'</p>'+
  (r!=='admin'?'<p class="small muted">Forgot your passcode? Ask the administrator for a new invite code.</p>':'')+'</div>';
}

function activateView(){
  var r=view.role, isP=r==='patient';
  if(isP){
    var rg=view.reg;
    var fh=!rg?'<form data-form="regSend" autocomplete="off"><label for="rg-name">Your name</label><input id="rg-name" name="name" required autocomplete="name"><label for="rg-ph">Mobile number</label><input id="rg-ph" name="phone" inputmode="numeric" maxlength="14" placeholder="10 digit number" required>'+
      '<div class="actions"><button type="submit" class="big">Send OTP</button></div></form>':
      '<form data-form="regVerify" autocomplete="off"><p>Code sent to <b>+91 ••••••'+esc(rg.phone.slice(-4))+'</b></p><label for="rg-code">Enter the 6-digit code</label><input id="rg-code" name="code" inputmode="numeric" maxlength="6" autocomplete="one-time-code" required style="font-size:26px;letter-spacing:.3em;font-family:var(--mono);max-width:260px">'+
      '<div class="actions"><button type="submit" class="big">Verify and create account</button><button type="button" class="alt" data-act="regBack">Back</button></div></form>';
    return '<p><button class="link" data-act="goLogin" data-role="patient">&larr; Back to sign in</button></p>'+
    '<div class="card" style="max-width:500px"><h1 style="font-size:26px">Create a patient account</h1><p class="muted">You get a patient ID to give your clinic. Your name and phone are stored encrypted, and only you and the places you allow can read them.</p>'+fh+'</div>';
  }
  return '<p><button class="link" data-act="goLogin" data-role="'+r+'">&larr; Back to sign in</button></p>'+
  '<div class="card" style="max-width:460px"><h1 style="font-size:21px">Activate invited ID</h1>'+
  '<p class="small muted">Enter the ID and invite code the administrator gave you, and choose your own passcode. Nobody else will know it.</p>'+
  '<form data-form="activate" autocomplete="off"><label for="ac-id">Invited ID</label><input id="ac-id" name="id" placeholder="'+(ROLES[r].prefix||'')+'-003" required autocapitalize="characters">'+
  '<label for="ac-code">Invite code</label><input id="ac-code" name="code" required autocapitalize="characters" spellcheck="false">'+
  '<label for="ac-pass">New passcode (at least 8 characters)</label><input id="ac-pass" name="pass" type="password" minlength="8" required autocomplete="new-password">'+
  '<label for="ac-pass2">Repeat passcode</label><input id="ac-pass2" name="pass2" type="password" minlength="8" required autocomplete="new-password">'+
  '<div class="actions"><button type="submit">Activate</button></div></form></div>';
}

function portalView(){
  var r=session.role;
  var title='<h1 style="font-size:22px">'+ROLES[r].label+' portal</h1>';
  if(r==='patient')return title+patientHtml();
  if(r==='clinic')return title+clinicHtml();
  if(r==='pharmacy')return title+partnerHtml('rx');
  if(r==='scan')return title+partnerHtml('scanreq');
  return title+adminHtml();
}

/* ---------- patient ---------- */
var SCOPES={history:'Past visits, prescriptions, test reports and medicine history',rx:'Open prescriptions only',tests:'Open test orders only'};
function pendingReqs(){return db.requests.filter(function(q){return q.patientId===session.id&&q.status==='pending';});}
function famPending(){var fam=caredFor();return db.requests.filter(function(q){return fam.indexOf(q.patientId)>=0&&q.status==='pending';});}
function famAlerts(){var out=[];caredFor().forEach(function(pid){out=out.concat(alertsFor(pid));});return out;}
function alertHtml(a,forName){
  return '<div class="card alertcard" style="margin-bottom:16px"><h2 style="color:var(--bad)">&#128680; Emergency summary opened</h2><p>'+(forName?'<b>'+esc(forName)+'</b>: ':'')+'The emergency summary was opened by <b>'+esc(nm(a.from))+'</b> on '+fmt(a.ts)+'.</p><p class="small muted">Reason given: '+esc(a.reason)+'. If you did not expect this, please call the clinic.</p><div class="actions"><button class="sm" data-act="ackAlert" data-id="'+esc(a.id)+'">OK, I have seen this</button></div></div>';
}
function patientHtml(){
  var reqs=pendingReqs(), fam=caredFor(), fr=famPending(), fa=famAlerts();
  var tl=[['home','Home'],['book','Book a doctor'],['records','My records'],['sharing','Sharing and safety',reqs.length||0]];
  if(fam.length)tl.push(['family','My family',(fr.length+fa.length)||0]);
  var t=tabsHtml('patient',tl);
  var reqBox=reqs.length?'<div class="notice warn"><b>'+reqs.length+' request'+(reqs.length>1?'s':'')+' to see your records.</b> <button class="link" data-act="tab" data-tab="sharing">Review now</button></div>':'';
  if(fr.length||fa.length)reqBox+='<div class="notice warn"><b>Someone in your family needs your attention.</b> <button class="link" data-act="tab" data-tab="family">Open My family</button></div>';
  var al=alertsFor(session.id).map(function(a){return alertHtml(a);}).join('');
  var body=tab.patient==='book'?patientBook():tab.patient==='records'?patientRecords():tab.patient==='sharing'?patientSharing():tab.patient==='family'&&fam.length?patientFamily():patientHome();
  return al+reqBox+t+body;
}
var REL=['Son','Daughter','Husband','Wife','Father','Mother','Brother','Sister','Other family member'];
function patientFamily(){
  return caredFor().map(function(pid){
    var prof=profileOf(pid), rel=db.accounts[pid].rel||'';
    var reqs=db.requests.filter(function(q){return q.patientId===pid&&q.status==='pending';}).map(function(q){
      return '<div class="scanbox"><b>'+esc(nm(q.from))+'</b> <span class="muted small">('+esc(ROLES[db.accounts[q.from].role].label)+', '+fmt(q.ts)+')</span><div class="small">Wants to see: '+SCOPES[q.scope]+'</div>'+
      '<div class="actions"><button class="sm" data-act="approve" data-id="'+q.id+'">Approve for '+esc(prof.name||pid)+'</button><button class="sm danger" data-act="decline" data-id="'+q.id+'">Decline</button></div></div>';}).join('')||'<p class="muted small">No requests waiting.</p>';
    var al=alertsFor(pid).map(function(a){return alertHtml(a,prof.name||pid);}).join('');
    var recs=cared.filter(function(p){return p.patientId===pid&&p.kind!=='profile';});
    var appts=recs.filter(function(p){var m=metaOf(p.rid).appt;return p.kind==='appt'&&m&&m.date>=today()&&(m.state==='waiting'||m.state==='in');}).map(function(p){var q=queueInfo(p.rid);
      return '<div class="scanbox"><b>'+esc(nm(p.clinicId))+'</b>, '+fmtD(p.date)+' &middot; Token <b>'+q.appt.token+'</b> '+stateBadge(q.appt)+(q.appt.date===today()&&q.appt.state==='waiting'?'<div class="small muted">'+q.ahead+' ahead, about '+q.wait+' minutes.</div>':'')+'</div>';}).join('');
    return al+'<section class="card" style="margin-bottom:18px"><h2>&#128106; '+esc(prof.name||pid)+' <span class="muted small" style="font-weight:400">'+esc(pid)+(rel?' &middot; you are their '+esc(rel.toLowerCase()):'')+'</span></h2>'+
    '<p class="small muted">You can approve sharing and follow visits for this person because they added you as their family caregiver.</p>'+
    '<h3>Requests to see their records</h3>'+reqs+(appts?'<h3>Upcoming visits</h3>'+appts:'')+
    '<h3>Recent records</h3>'+recList(recs.slice(0,8),'No records yet.')+'</section>';
  }).join('');
}
var lastRem=[];
function reminders(){
  var out=[], t0=today(); lastRem=[];
  mine.filter(function(p){return p.kind==='visit'&&p.followUp;}).forEach(function(v){
    var booked=mine.some(function(a){return a.kind==='appt'&&a.clinicId===v.clinicId&&a.ts>v.ts;});
    var d=daysUntil(v.followUp); if(d<-3||booked)return;
    out.push({d:d,html:'<b>Follow-up visit at '+esc(nm(v.clinicId))+'</b> on '+fmtD(v.followUp)+' <span class="muted small">('+(d===0?'today':d<0?Math.abs(d)+' days ago':'in '+d+' day'+(d>1?'s':''))+')</span>'+
      '<div class="small muted">'+(d<=7?'<span class="badge warn">Due soon</span>':'<span class="badge">Scheduled</span>')+(metaOf(v.rid).confirmed?' <span class="badge ok">&#10003; Confirmed</span>':'')+'</div>'+
      '<div class="actions" style="margin-top:10px"><button class="sm teal" data-act="aiCall" data-i="'+lastRem.length+'">&#128266; Hear this reminder</button><button class="sm alt" data-act="bookFollow" data-clinic="'+esc(v.clinicId)+'" data-date="'+esc(v.followUp<t0?t0:v.followUp)+'">Book this visit</button></div>'});
    lastRem.push({type:'visit',key:v.rid,place:nm(v.clinicId),clinic:v.clinicId,date:v.followUp<t0?t0:v.followUp});
  });
  mine.filter(function(p){return p.kind==='scanacc';}).forEach(function(a){
    if(mine.some(function(r){return r.kind==='scanrep'&&r.ref===a.ref;}))return;
    var d=a.when?daysUntil(a.when.slice(0,10)):0; if(d<0)return;
    out.push({d:d,html:'<b>'+esc(a.test)+' at '+esc(nm(a.scanId))+'</b> on '+esc(a.when||'')+'<div class="small muted">The report will appear here when the lab uploads it.'+(metaOf(a.rid).confirmed?' <span class="badge ok">&#10003; Confirmed</span>':'')+'</div>'+'<div class="actions" style="margin-top:10px"><button class="sm teal" data-act="aiCall" data-i="'+lastRem.length+'">&#128266; Hear this reminder</button></div>'});
    lastRem.push({type:'test',key:a.rid,place:nm(a.scanId),test:a.test,date:(a.when||'').slice(0,10),time:(a.when||'').slice(11)});
  });
  out.sort(function(a,b){return a.d-b.d;});
  return out;
}
function patientHome(){
  var appts=mine.filter(function(p){return p.kind==='appt'&&metaOf(p.rid).appt&&metaOf(p.rid).appt.date>=today()&&['waiting','in'].indexOf(metaOf(p.rid).appt.state)>=0;});
  var apptHtml=appts.map(function(p){var q=queueInfo(p.rid),a=q.appt;
    return '<div class="card" style="margin-bottom:12px"><div class="inline" style="align-items:center"><div><div class="small muted">Token at '+esc(nm(p.clinicId))+', '+fmtD(p.date)+'</div><div class="token">'+a.token+'</div></div><div>'+stateBadge(a)+
    '<div style="margin-top:6px">'+(a.state==='in'?'<b>It is your turn. Please go in.</b>':a.date===today()?(q.ahead===0?'<b>You are next.</b>':'<b>'+q.ahead+' ahead of you.</b>')+' Estimated wait about <b>'+q.wait+' minutes</b>.':'Booked for '+fmtD(a.date)+(p.slot?', '+esc(p.slot):'')+'.')+'</div>'+
    '<div class="small muted">The estimate updates as the clinic calls patients in.</div></div></div></div>';}).join('');
  var rem=reminders().map(function(r){return '<div class="scanbox" style="margin-top:8px">'+r.html+'</div>';}).join('');
  var open=mine.filter(function(p){return rxOpen(p)||trOpen(p);});
  var shops=active('pharmacy'), labs=active('scan');
  var qr=open.map(function(p){
    var isRx=p.kind==='rx', m=metaOf(p.rid);
    var title=isRx?'Prescription':'Test order: '+esc(p.test);
    var sub=isRx?meds(p.items,m.given):esc(p.reason||'');
    var sentTo=isRx?(m.orderTo?'<span class="badge ok">Order sent to '+esc(nm(m.orderTo))+'</span>'+(m.mode?' '+dBadge(m):''):''):(m.bookTo?'<span class="badge ok">Booking sent to '+esc(nm(m.bookTo))+'</span>':'');
    var list=isRx?shops:labs;
    var how=isRx?'<div class="radio-cards" role="radiogroup" aria-label="How do you want your medicines?" style="margin-top:10px"><label><input type="radio" name="mode" value="pickup" checked>&#127978; Pick up at shop</label><label><input type="radio" name="mode" value="delivery">&#128757; Home delivery</label></div>'+
      '<label for="ad-'+p.rid+'">Delivery address (only for home delivery)</label><textarea id="ad-'+p.rid+'" name="addr" rows="2" placeholder="House, street, area"></textarea>':'';
    var send=(isRx?m.orderTo:m.bookTo)?'':'<form data-form="sendTo" data-rid="'+p.rid+'" class="noprint" style="margin-top:8px"><label for="st-'+p.rid+'">'+(isRx?'Order medicines from':'Book the test at')+'</label><select id="st-'+p.rid+'" name="to">'+opt(list.map(function(a){return [a.id,a.name+', '+a.area];}))+'</select>'+how+'<div class="actions"><button type="submit">'+(isRx?'Send order':'Book test')+'</button></div></form>';
    return '<div class="qrcard" id="qc-'+p.rid+'"><b>'+title+'</b><div class="small muted">'+fmt(p.ts)+' &middot; '+esc(nm(p.clinicId))+'</div>'+qrSvg(codeOf(p))+'<div class="small">'+sub+'</div><div style="margin-top:6px">'+sentTo+(m.given&&m.given.length?' <span class="badge warn">Partly given</span>':'')+'</div>'+send+
    '<div class="actions noprint"><button class="sm alt" data-act="printQr" data-rid="'+p.rid+'">Print slip</button><details><summary class="small" style="cursor:pointer;color:var(--accent)">Show code as text</summary><div class="codebox">'+esc(codeOf(p))+'</div></details></div></div>';
  }).join('')||'<p class="muted small">No open prescriptions or test orders. New ones appear here after a clinic visit.</p>';
  var visits=mine.filter(function(p){return p.kind==='visit';}).slice(0,3);
  var journeys=visits.map(function(v){return '<div class="scanbox"><div class="small"><b>'+esc(v.diagnosis||'Visit')+'</b> &middot; '+esc(nm(v.clinicId))+' &middot; '+fmt(v.ts)+'</div>'+journeyHtml(v,mine)+'</div>';}).join('')||'<p class="muted small">Your journey will show here after your first visit.</p>';
  var orders=mine.filter(function(p){var m=metaOf(p.rid);return p.kind==='rx'&&m.orderTo&&m.mode;}).map(function(p){var m=metaOf(p.rid);
    return '<div class="scanbox"><b>'+(m.mode==='delivery'?'&#128757; Home delivery':'&#127978; Pickup')+'</b> &middot; '+esc(nm(m.orderTo))+' '+dBadge(m)+'<div class="small muted">'+meds(p.items,m.given)+'</div>'+dSteps(m)+'</div>';}).join('');
  var tiles='<div class="tiles">'+[['&#128197;','Book a doctor','tab:book'],['&#128138;','My prescriptions','rec:rx'],['&#129514;','Book a test','jump:qrsec'],['&#128196;','My reports','rec:scanrep'],['&#128757;','Order medicines','jump:qrsec'],['&#128680;','Emergency card','em']].map(function(t){
    return '<button class="tile" data-act="tile" data-go="'+t[2]+'"><span class="ic" aria-hidden="true">'+t[0]+'</span><span>'+t[1]+'</span></button>';}).join('')+'</div>';
  return tiles+apptHtml+
  (rem?'<section class="card" style="margin-bottom:18px"><h2>&#128276; Reminders</h2>'+rem+'</section>':'')+
  (orders?'<section class="card" style="margin-bottom:18px"><h2>&#128138; My medicine orders</h2>'+orders+'</section>':'')+
  '<section class="card" style="margin-bottom:18px" id="qrsec"><h2>My QR codes <span class="ta">என் QR குறியீடுகள்</span></h2><p class="small muted">Show a QR code at any medical shop or lab, print it as a slip, or send it from here. It opens only that one prescription or test order.</p><div class="qrs">'+qr+'</div></section>'+
  '<section class="card"><h2>My journey</h2><p class="small muted">What is done and what is still pending for your recent visits.</p>'+journeys+'</section>';
}
var DST={pickup:[['new','Order sent'],['ready','Ready for pickup'],['done','Picked up']],delivery:[['new','Order sent'],['packed','Packed'],['out','Out for delivery'],['done','Delivered']]};
function dLabel(m){var l=DST[m.mode]||[];var f=l.find(function(x){return x[0]===(m.dstate||'new');});return f?f[1]:'';}
function dBadge(m){return '<span class="badge '+(m.dstate==='done'?'ok':'teal')+'">'+dLabel(m)+'</span>';}
function dSteps(m){var l=DST[m.mode]||[], ix=l.findIndex(function(x){return x[0]===(m.dstate||'new');});
  return '<ol class="journey">'+l.map(function(x,i){var c=i<ix||m.dstate==='done'?'done':i===ix?'now':'';return '<li class="'+c+'"><div class="dot">'+(c==='done'?'&#10003;':i+1)+'</div><b>'+x[1]+'</b></li>';}).join('')+'</ol>';}
function journeyHtml(v,pool){
  var appt=pool.filter(function(a){return a.kind==='appt'&&a.clinicId===v.clinicId&&a.ts<=v.ts;})[0];
  var rx=pool.find(function(p){return p.kind==='rx'&&p.visit===v.rid;}), rm=rx?metaOf(rx.rid):{};
  var trs=pool.filter(function(p){return p.kind==='scanreq'&&p.visit===v.rid;});
  var reps=trs.filter(function(t){return pool.some(function(r){return r.kind==='scanrep'&&r.ref===t.rid;})||metaOf(t.rid).reported;});
  var booked=trs.filter(function(t){return metaOf(t.rid).claimedAt;});
  var steps=[
    ['Book',appt?'Token '+(metaOf(appt.rid).appt||{}).token:'Walk-in','done'],
    ['Prescribe','Seen '+new Date(v.ts).toLocaleDateString('en-IN',{day:'numeric',month:'short'}),'done'],
    ['Test',!trs.length?'None ordered':booked.length===trs.length?trs.length+' booked':(booked.length+' of '+trs.length+' booked'),!trs.length||booked.length===trs.length?'done':'now'],
    ['Report',!trs.length?'Not needed':reps.length===trs.length?'Ready':(reps.length+' of '+trs.length+' ready'),!trs.length||reps.length===trs.length?'done':'now'],
    ['Medicines',!rx?'None':rm.dispensedAt?'Given':rm.given&&rm.given.length?'Partly given':rm.orderTo?'Order sent':'Pending',!rx||rm.dispensedAt?'done':'now'],
    ['Follow up',v.followUp?fmtD(v.followUp):'Not needed',!v.followUp||daysUntil(v.followUp)<0?'done':'now']
  ];
  return '<ol class="journey">'+steps.map(function(s,i){return '<li class="'+s[2]+'"><div class="dot">'+(s[2]==='done'?'&#10003;':i+1)+'</div><b>'+s[0]+'</b><span>'+esc(s[1])+'</span></li>';}).join('')+'</ol>';
}
function patientBook(){
  var cl=active('clinic');
  var mineAppts=mine.filter(function(p){return p.kind==='appt';}).map(function(p){var a=metaOf(p.rid).appt||{};
    return '<tr><td>'+fmtD(p.date)+(p.slot?'<br><span class="muted small">'+esc(p.slot)+'</span>':'')+'</td><td>'+esc(nm(p.clinicId))+'</td><td class="mono">'+(a.token||'')+'</td><td>'+stateBadge(a)+'</td><td>'+(a.state==='waiting'?'<button class="sm danger" data-act="cancelAppt" data-rid="'+p.rid+'">Cancel</button>':'')+'</td></tr>';}).join('')||'<tr><td colspan="5" class="muted">No appointments yet.</td></tr>';
  var pre=view.book||{};
  return '<div class="grid2"><section class="card"><h2>Book a doctor <span class="ta">மருத்துவரை முன்பதிவு</span></h2>'+
  '<form data-form="book" autocomplete="off"><label for="b-c">Clinic</label><select id="b-c" name="clinic" required>'+opt(cl.map(function(a){return [a.id,a.name+', '+a.area];}),pre.clinic)+'</select>'+
  '<div class="row"><div><label for="b-d">Date</label><input id="b-d" name="date" type="date" min="'+today()+'" value="'+esc(pre.date||today())+'" required></div><div><label for="b-s">Preferred time</label><select id="b-s" name="slot">'+opt(SLOTS)+'</select></div></div>'+
  '<label for="b-r">Reason for visit</label><input id="b-r" name="reason" placeholder="For example: fever for two days" value="'+esc(pre.reason||'')+'">'+
  '<p class="small muted">Your name and reason are sealed for you and this clinic only. You get a token number and an estimated waiting time.</p>'+
  '<div class="actions"><button type="submit">Book and get token</button></div></form></section>'+
  '<section class="card"><h2>My appointments</h2><div class="tw"><table><thead><tr><th>Date</th><th>Clinic</th><th>Token</th><th>Status</th><th></th></tr></thead><tbody>'+mineAppts+'</tbody></table></div><p class="small muted" style="margin-top:10px">Online doctor visits are planned for a later stage.</p></section></div>';
}
function patientRecords(){
  var filt=view.recFilter||'all';
  var groups=[['all','All'],['visit','Visits'],['rx','Prescriptions'],['scanrep','Reports'],['dispensed','Medicines given'],['appt','Appointments']];
  var list=mine.filter(function(p){return p.kind!=='profile'&&(filt==='all'||p.kind===filt);});
  return '<section class="card"><h2>My records</h2><p class="small muted">Arranged by date. Only you can open all of them. The administrator cannot.</p>'+
  '<div class="tabs">'+groups.map(function(g){return '<button class="sm '+(filt===g[0]?'on':'')+'" data-act="recFilter" data-f="'+g[0]+'">'+g[1]+'</button>';}).join('')+'</div>'+
  recList(list,'No records yet. Give your ID to your clinic to start.')+'</section>';
}
function patientSharing(){
  var share={};
  mine.forEach(function(m){var rec=metaOf(m.rid);(rec.sharedWith||[]).forEach(function(k){share[k]=(share[k]||0)+1;});});
  var rows=Object.keys(share).map(function(k){return '<tr><td>'+esc(nm(k))+'</td><td class="mono">'+esc(k)+'</td><td>'+share[k]+'</td></tr>';}).join('')||'<tr><td colspan="3" class="muted">No records shared yet.</td></tr>';
  var SC=SCOPES;
  var reqs=pendingReqs().map(function(q){
    return '<div class="scanbox"><b>'+esc(nm(q.from))+'</b> <span class="muted small">('+esc(ROLES[db.accounts[q.from].role].label)+', '+fmt(q.ts)+')</span><div class="small">Wants to see: '+SC[q.scope]+'</div>'+
    '<div class="actions"><button class="sm" data-act="approve" data-id="'+q.id+'">Approve</button><button class="sm danger" data-act="decline" data-id="'+q.id+'">Decline</button></div></div>';
  }).join('')||'<p class="muted small">No requests waiting.</p>';
  var past=db.requests.filter(function(q){return q.patientId===session.id&&q.status!=='pending';}).slice(0,10).map(function(q){
    return '<tr><td>'+esc(nm(q.from))+'</td><td>'+esc(q.scope)+'</td><td>'+(q.status==='approved'?'<span class="badge ok">Approved</span>':'<span class="badge bad">Declined</span>')+'</td><td>'+fmt(q.done||q.ts)+'</td></tr>';}).join('');
  var pr=myProfile();
  return '<div class="grid2"><div><section class="card"><h2>Requests to see my records</h2><p class="small muted">A doctor, lab or shop that looks you up by ID or phone sees nothing until you approve here.</p>'+reqs+
  (past?'<h3>Earlier requests</h3><div class="tw"><table><tbody>'+past+'</tbody></table></div>':'')+'</section>'+
  '<section class="card" style="margin-top:16px"><h2>My ID</h2><div class="idbox">'+esc(session.id)+'</div><p class="small muted" style="margin-top:8px">'+esc(pr.name||'')+(pr.phone?' &middot; '+esc(pr.phone):'')+'<br>Give this ID or your phone number to your clinic, lab or medical shop.</p></section></div>'+
  '<section class="card"><h2>Who can open my records</h2><div class="tw"><table><thead><tr><th>Name</th><th>ID</th><th>Records</th></tr></thead><tbody>'+rows+'</tbody></table></div><p class="small muted" style="margin-top:10px">A place keeps access to records it has already opened.</p></section>'+
  caregiverHtml()+emergencyHtml()+'</div>';
}

function caregiverHtml(){
  var cg=db.accounts[session.id].caregivers;
  var list=cg.map(function(c){return '<div class="scanbox"><b>'+esc(c.name)+'</b> <span class="muted">('+esc(c.rel)+')</span> <span class="mono">'+esc(c.id)+'</span><div class="actions"><button class="sm danger" data-act="rmCare" data-id="'+esc(c.id)+'">Remove</button></div></div>';}).join('')||'<p class="muted small">No family caregiver added yet.</p>';
  return '<section class="card" style="margin-top:18px" id="famsec"><h2>&#128106; Family caregiver</h2><p class="small muted">A son, daughter or other family member can approve sharing for you, and see your records and visits. Useful for elderly parents.</p>'+list+
  '<form data-form="care" autocomplete="off"><div class="row"><div><label for="cg-ph">Their mobile number</label><input id="cg-ph" name="phone" inputmode="numeric" placeholder="9000000004" required></div><div><label for="cg-rel">They are my</label><select id="cg-rel" name="rel">'+opt(REL)+'</select></div></div>'+
  '<p class="small muted">They need their own HealthAdda account. They can see all your records until you remove them.</p><div class="actions"><button type="submit" class="sm">Add caregiver</button></div></form></section>';
}
var BLOOD=['','A+','A-','B+','B-','AB+','AB-','O+','O-'];
function emergencyHtml(){
  var e=emergencyOf(session.id)||{};
  var view2=e.rid?'<div class="emcard"><h3>&#128680; My emergency summary</h3>'+emBody(e)+'</div>':'<div class="notice warn">You have not added an emergency summary yet.</div>';
  return '<section class="card" style="margin-top:18px" id="emsec"><h2>Emergency summary</h2><p class="small muted">If you cannot answer (for example, you are unconscious), a doctor in the network can open <b>only this summary</b>. You and your family are told at once.</p>'+view2+
  '<details style="margin-top:12px"'+(e.rid?'':' open')+'><summary><b>'+(e.rid?'Change emergency summary':'Add emergency summary')+'</b></summary><form data-form="emer" autocomplete="off">'+
  '<div class="row"><div><label for="em-b">Blood group</label><select id="em-b" name="blood">'+opt(BLOOD.map(function(b){return [b,b||'Not known'];}),e.blood||'')+'</select></div><div><label for="em-a">Allergies</label><input id="em-a" name="allergies" value="'+esc(e.allergies||'')+'" placeholder="For example: penicillin"></div></div>'+
  '<label for="em-c">Long-term conditions</label><input id="em-c" name="conditions" value="'+esc(e.conditions||'')+'" placeholder="For example: diabetes">'+
  '<label for="em-m">Medicines I take every day</label><textarea id="em-m" name="meds" rows="2">'+esc(e.meds||'')+'</textarea>'+
  '<label for="em-k">Emergency contact</label><input id="em-k" name="contact" value="'+esc(e.contact||'')+'" placeholder="Name and phone">'+
  '<div class="actions"><button type="submit" class="sm">Save summary</button></div></form></details></section>';
}
function emBody(e){
  return '<dl><dt>Patient</dt><dd>'+esc(e.patientName||'')+' ('+esc(e.patientId)+')</dd><dt>Blood group</dt><dd><b>'+esc(e.blood||'Not known')+'</b></dd><dt>Allergies</dt><dd><b>'+esc(e.allergies||'None known')+'</b></dd><dt>Long-term conditions</dt><dd>'+esc(e.conditions||'None')+'</dd><dt>Daily medicines</dt><dd>'+esc(e.meds||'None')+'</dd><dt>Emergency contact</dt><dd>'+esc(e.contact||'')+'</dd></dl>';
}

/* ---------- clinic ---------- */
function clinicHtml(){
  var q=Object.values(metaMap).filter(function(r){return r.appt&&r.appt.date===today()&&(r.appt.state==='waiting'||r.appt.state==='in');}).length;
  var t=tabsHtml('clinic',[['queue','Today\'s queue',q||0],['visit','Write prescription'],['history','Patient history'],['flow','Patient flow']]);
  return t+(tab.clinic==='visit'?clinicVisit():tab.clinic==='history'?clinicHistory():tab.clinic==='flow'?clinicFlow():clinicQueue());
}
function clinicQueue(){
  var appts=mine.filter(function(p){return p.kind==='appt';}).map(function(p){return {p:p,a:metaOf(p.rid).appt||{}};})
    .filter(function(x){return x.a.date>=today();}).sort(function(x,y){return x.a.date<y.a.date?-1:x.a.date>y.a.date?1:x.a.token-y.a.token;});
  var todayL=appts.filter(function(x){return x.a.date===today();}), later=appts.filter(function(x){return x.a.date>today();});
  var waiting=todayL.filter(function(x){return x.a.state==='waiting';}).length, avg=db.settings.avgMin||10;
  function rows(l,isToday){return l.map(function(x){var a=x.a,p=x.p;
    var b=!isToday?'':a.state==='waiting'?'<button class="sm" data-act="callIn" data-rid="'+p.rid+'">Call in</button> <button class="sm alt" data-act="qstate" data-st="missed" data-rid="'+p.rid+'">Missed</button>':a.state==='in'?'<button class="sm" data-act="startVisit" data-rid="'+p.rid+'">Write prescription</button>':'';
    return '<tr><td class="token" style="font-size:20px">'+a.token+'</td><td>'+esc(p.patientName||'')+'<br><span class="mono">'+esc(p.patientId)+'</span></td><td>'+esc(p.reason||'')+'</td><td>'+(isToday?esc(p.slot||''):fmtD(a.date)+'<br>'+esc(p.slot||''))+'</td><td>'+stateBadge(a)+'</td><td>'+b+'</td></tr>';}).join('');}
  return '<div class="stat"><div class="card"><span class="muted small">Waiting now</span><b>'+waiting+'</b></div><div class="card"><span class="muted small">Seen today</span><b>'+todayL.filter(function(x){return x.a.state==='done';}).length+'</b></div><div class="card"><span class="muted small">Estimated time to clear</span><b>'+(waiting*avg)+' min</b><span class="small muted">at '+avg+' min per patient</span></div></div>'+
  '<section class="card"><h2>Today\'s queue</h2><p class="small muted">Patients see their token and an estimated wait that updates when you call someone in.</p><div class="tw"><table><thead><tr><th>Token</th><th>Patient</th><th>Reason</th><th>Time</th><th>Status</th><th></th></tr></thead><tbody>'+(rows(todayL,true)||'<tr><td colspan="6" class="muted">No bookings for today.</td></tr>')+'</tbody></table></div>'+
  '<div class="actions"><button class="alt sm" data-act="walkIn">Add a walk-in patient</button></div></section>'+
  (later.length?'<section class="card" style="margin-top:16px"><h2>Upcoming bookings</h2><div class="tw"><table><thead><tr><th>Token</th><th>Patient</th><th>Reason</th><th>Date</th><th>Status</th><th></th></tr></thead><tbody>'+rows(later,false)+'</tbody></table></div></section>':'');
}
function clinicVisit(){
  var pre=visitPrefill||{};
  var med=[0,1,2,3].map(function(i){return '<div class="row medrow"><input name="m'+i+'" placeholder="Medicine" aria-label="Medicine '+(i+1)+'"><input name="d'+i+'" placeholder="Dose and timing" aria-label="Dose '+(i+1)+'"><input name="n'+i+'" placeholder="Days" inputmode="numeric" aria-label="Days '+(i+1)+'"></div>';}).join('');
  var tests='<div class="chkgrid">'+TESTS.map(function(t,i){return '<label class="chk"><input type="checkbox" name="t'+i+'" value="'+esc(t)+'">'+esc(t)+'</label>';}).join('')+'</div>';
  var hist=pre.pid?mine.filter(function(p){return p.patientId===pre.pid&&p.kind!=='appt'&&p.kind!=='profile'&&p.kind!=='emergency';}):[];
  var other=hist.filter(function(p){return sourceOf(p)!==session.id;}).length;
  return '<div class="grid2"><section class="card"><h2>Write prescription and test orders</h2>'+
  (pre.apptRid?'<div class="notice">Seeing token '+esc((metaOf(pre.apptRid).appt||{}).token)+': '+esc(pre.pname||'')+'. The queue moves on when you save.</div>':'')+
  '<form data-form="visit" autocomplete="off"><div class="row"><div><label for="v-pid">Patient ID</label><input id="v-pid" name="pid" placeholder="PAT-1001" value="'+esc(pre.pid||'')+'" required></div><div><label for="v-name">Patient name</label><input id="v-name" name="pname" value="'+esc(pre.pname||'')+'" required></div></div>'+
  '<label for="v-comp">Complaint</label><textarea id="v-comp" name="complaint" required>'+esc(pre.reason||'')+'</textarea>'+
  '<label for="v-diag">Diagnosis</label><input id="v-diag" name="diagnosis" required>'+
  '<label for="v-adv">Advice</label><textarea id="v-adv" name="advice"></textarea>'+
  '<h3>Medicines</h3>'+med+
  '<p class="small muted">Medicines reach the patient as a prescription QR. They can show it, print it, or send it to a medical shop.</p>'+
  '<h3>Order tests</h3>'+tests+'<label for="v-sr">Reason for tests</label><input id="v-sr" name="reason">'+
  '<div class="row"><div><label for="v-fu">Follow-up date (optional)</label><input id="v-fu" name="followUp" type="date" min="'+today()+'"></div><div></div></div>'+
  '<p class="small muted">The patient sees this date as a reminder in the app.</p>'+
  '<div class="actions"><button type="submit">Save and send to patient</button>'+(pre.pid?'<button type="button" class="alt" data-act="clearVisit">Clear</button>':'')+'</div></form></section>'+
  '<section class="card"><h2>Past records for this patient</h2>'+(pre.pid?(other?'':'<p class="small muted">You only see records you wrote. To see records from other clinics, labs and shops, ask the patient. <button class="sm alt" data-act="askHistory" data-pid="'+esc(pre.pid)+'">Ask '+esc(pre.pid)+' for access</button></p>')+recList(hist,'No records you can open for this patient yet.'):'<p class="muted small">Enter or call in a patient to see their past records here.</p>')+'</section></div>';
}
function lookupForm(scopeLabel){
  var r=lookupRes;
  var res='';
  if(r&&r.error)res='<div class="notice bad" style="margin-top:10px">'+esc(r.error)+'</div>';
  else if(r){
    var q=db.requests.filter(function(x){return x.from===session.id&&x.patientId===r.pid;})[0];
    res='<div class="scanbox"><b>Patient found: <span class="mono">'+esc(r.pid)+'</span></b><div class="small muted">Nothing about this patient is shown until they approve.</div>'+
    (q&&q.status==='pending'?'<p class="small" style="margin-top:8px"><span class="badge warn">Waiting for patient approval</span> Ask the patient, or their family caregiver, to open HealthAdda and press Approve.</p>':
     q&&q.status==='approved'?'<p class="small" style="margin-top:8px"><span class="badge ok">Approved</span> '+(q.n||0)+' record'+(q.n===1?'':'s')+' shared with you.</p><div class="actions"><button class="sm alt" data-act="askAgain" data-pid="'+esc(r.pid)+'">Ask again</button></div>':
     '<div class="actions">'+(q&&q.status==='declined'?'<span class="badge bad">Declined last time</span>':'')+'<button class="sm" data-act="askAgain" data-pid="'+esc(r.pid)+'">Ask patient to share '+scopeLabel+'</button></div>')+
    (session.role==='clinic'?(r.em?'<div class="emcard" style="margin-top:14px"><h3>&#128680; Emergency summary</h3>'+emBody(r.em)+'<p class="small muted" style="margin-top:8px">Opened '+fmt(Date.now())+'. The patient and their family have been told.</p></div>':
      '<details style="margin-top:14px"><summary><b style="color:var(--bad)">&#128680; Emergency access</b></summary><form data-form="emergency" data-pid="'+esc(r.pid)+'"><p class="small muted" style="margin-top:8px">Only when the patient cannot approve (for example, unconscious) and no family caregiver can be reached. You will see only the emergency summary. The patient and family are told at once, and this is logged.</p>'+
      '<label for="em-r">Reason</label><select id="em-r" name="reason">'+opt(['Patient is unconscious','Patient cannot speak or understand','No phone and no family present'])+'</select><div class="actions"><button type="submit" class="danger">Open emergency summary</button></div></form></details>'):'')+'</div>';
  }
  return '<form data-form="lookup" autocomplete="off"><label for="lk">Find a patient by ID or phone number</label><div class="inline"><div><input id="lk" name="q" placeholder="PAT-1001 or 9000000001" required></div><button type="submit">Find</button></div></form>'+res;
}
function clinicHistory(){
  var pats={};
  mine.forEach(function(p){if(p.patientId&&p.kind!=='profile'&&p.kind!=='emergency')(pats[p.patientId]=pats[p.patientId]||[]).push(p);});
  var sel=view.histPid;
  var list=Object.keys(pats).sort().map(function(id){var ps=pats[id],n=ps[0].patientName||'';
    return '<tr><td class="mono">'+esc(id)+'</td><td>'+esc(n)+'</td><td>'+ps.length+'</td><td>'+ps.filter(function(p){return sourceOf(p)!==session.id;}).length+'</td><td><button class="sm alt" data-act="histPid" data-pid="'+esc(id)+'">Open</button></td></tr>';}).join('')||'<tr><td colspan="5" class="muted">No patients yet.</td></tr>';
  return '<div class="grid2"><div><section class="card"><h2>Look up a patient</h2>'+lookupForm('past records')+'</section>'+
  '<section class="card" style="margin-top:16px"><h2>Patients you can see</h2><div class="tw"><table><thead><tr><th>ID</th><th>Name</th><th>Records</th><th>From others</th><th></th></tr></thead><tbody>'+list+'</tbody></table></div></section></div>'+
  '<section class="card"><h2>'+(sel?'Records for '+esc(sel):'Records')+'</h2>'+(sel?recList(pats[sel]||[],'None.'):'<p class="muted small">Open a patient to see their records here, including ones the patient shared from other places.</p>')+'</section></div>';
}
function clinicFlow(){
  var visits=mine.filter(function(p){return p.kind==='visit'&&p.clinicId===session.id;});
  var flow=visits.map(function(v){
    return '<div class="scanbox"><div class="small"><b>'+esc(v.patientName||'')+'</b> <span class="mono">'+esc(v.patientId)+'</span> &middot; '+esc(v.diagnosis||'')+' &middot; '+fmt(v.ts)+'</div>'+journeyHtml(v,mine)+'</div>';
  }).join('')||'<p class="muted small">No visits recorded yet.</p>';
  var reps=mine.filter(function(p){return p.kind==='scanrep'&&p.clinicId===session.id;});
  return '<div class="grid2"><section class="card"><h2>Patient flow</h2><p class="small muted">Where each patient is in the journey after your visit.</p>'+flow+'</section>'+
  '<section class="card"><h2>Test reports received</h2>'+recList(reps,'No test reports received yet.')+'</section></div>';
}

/* ---------- medical shop and lab ---------- */
function partnerHtml(kind){
  var isRx=kind==='rx', role=session.role;
  var inbox=mine.filter(function(p){return isRx?rxOpen(p):trOpen(p);});
  var t=tabsHtml(role,[['work',isRx?'Prescriptions':'Test orders',inbox.length||0],['find','Find a patient'],['done',isRx?'Given here':'Accepted tests']]);
  if(tab[role]==='find')return t+'<div class="grid2"><section class="card"><h2>Find a patient</h2>'+lookupForm(isRx?'open prescriptions':'open test orders')+'</section><section class="card"><h2>How it works</h2><p class="small muted">Searching by ID or phone only finds that the patient exists. The patient approves in their app, and then only '+(isRx?'open prescriptions':'open test orders')+' are shared with you. They appear under '+(isRx?'Prescriptions':'Test orders')+'.</p></section></div>';
  if(tab[role]==='done')return t+(isRx?pharmacyDone():labDone());
  var rows=inbox.map(function(p){var m=metaOf(p.rid);
    return '<tr><td>'+esc(p.patientName||'')+'<br><span class="mono">'+esc(p.patientId)+'</span>'+(isRx&&m.mode&&m.orderTo===session.id?'<br>'+(m.mode==='delivery'?'<span class="badge teal">&#128757; Home delivery</span>':'<span class="badge">&#127978; Pickup</span>'):'')+'</td><td>'+(isRx?meds(p.items,m.given):esc(p.test)+'<br><span class="muted small">'+esc(p.reason||'')+'</span>')+'</td><td>'+esc(nm(p.clinicId))+'</td><td>'+((isRx?m.orderTo:m.bookTo)===session.id?'<span class="badge ok">Sent by patient</span>':'<span class="badge">Shared</span>')+'</td><td><button class="sm" data-act="openShared" data-rid="'+p.rid+'">Open</button></td></tr>';}).join('')||'<tr><td colspan="5" class="muted">Nothing waiting. Orders the patient sends you, or shares after you ask, appear here.</td></tr>';
  var dl='';
  if(isRx){
    dl=mine.filter(function(p){var m=metaOf(p.rid);return p.kind==='rx'&&m.orderTo===session.id&&m.mode;}).map(function(p){
      var m=metaOf(p.rid), od=mine.find(function(x){return x.kind==='order'&&x.ref===p.rid;})||{}, l=DST[m.mode], ix=l.findIndex(function(x){return x[0]===(m.dstate||'new');}), nx=l[ix+1];
      return '<tr><td>'+esc(p.patientName||'')+'<br><span class="mono">'+esc(p.patientId)+'</span></td><td>'+(m.mode==='delivery'?'&#128757; Home delivery<br><span class="small muted">'+esc(od.address||'')+'</span>':'&#127978; Pickup')+'</td><td>'+dBadge(m)+'</td><td>'+(nx?'<button class="sm" data-act="dstate" data-rid="'+p.rid+'" data-st="'+nx[0]+'">Mark: '+nx[1]+'</button>':'')+'</td></tr>';}).join('');
    dl='<section class="card" style="margin-top:18px"><h2>Pickups and home deliveries</h2><p class="small muted">The patient sees each update in their app.</p><div class="tw"><table><thead><tr><th>Patient</th><th>How</th><th>Status</th><th></th></tr></thead><tbody>'+(dl||'<tr><td colspan="4" class="muted">No orders yet.</td></tr>')+'</tbody></table></div></section>';
  }
  return t+'<div class="grid2 work">'+scanPanel(kind)+'<section class="card"><h2>'+(isRx?'Medicine orders':'Test bookings')+'</h2><div class="tw"><table><thead><tr><th>Patient</th><th>'+(isRx?'Medicines':'Test')+'</th><th>Clinic</th><th>From</th><th></th></tr></thead><tbody>'+rows+'</tbody></table></div></section></div>'+dl;
}
function scanPanel(kind){
  var isRx=kind==='rx';
  var s=scanned&&scanned.kind===kind?scanned:null;
  var result='';
  if(s&&s.error)result='<div class="notice bad" style="margin-top:10px">'+esc(s.error)+'</div>';
  else if(s){
    var p=s.p, m=s.meta||metaOf(s.rid), done=isRx?m.dispensedAt:m.claimedAt, given=m.given||[];
    var body='<dl><dt>Patient</dt><dd>'+esc(p.patientName||'')+' ('+esc(p.patientId)+')</dd><dt>Clinic</dt><dd>'+esc(nm(p.clinicId))+'</dd><dt>Issued</dt><dd>'+fmt(m.ts)+'</dd>'+
      (isRx?'':'<dt>Test</dt><dd>'+esc(p.test)+'</dd><dt>Reason</dt><dd>'+esc(p.reason||'')+'</dd>')+'</dl>';
    var od=isRx?mine.find(function(x){return x.kind==='order'&&x.ref===s.rid;}):null;
    if(od)body+='<div class="notice" style="margin-top:10px">'+(od.mode==='delivery'?'&#128757; <b>Home delivery</b> to: '+esc(od.address||''):'&#127978; <b>Pickup</b> at your shop')+'</div>';
    var action;
    if(done)action='<span class="badge bad">Already '+(isRx?'fully given':'booked')+' on '+fmt(done)+'</span><div class="actions"><button class="alt" data-act="clearScan">Close</button></div>';
    else if(isRx){
      var left=p.items.filter(function(i){return given.indexOf(i.name)<0;});
      action='<form data-form="dispense"><h3>Medicines to give now</h3>'+p.items.map(function(i,ix){var g=given.indexOf(i.name)>=0;
        return '<label class="chk"><input type="checkbox" name="g'+ix+'" '+(g?'disabled':'checked')+'><span class="'+(g?'given':'')+'">'+esc(i.name)+(i.dose?' - '+esc(i.dose):'')+(i.days?' for '+esc(i.days)+' days':'')+'</span>'+(g?' <span class="badge ok">given earlier</span>':'')+'</label>';}).join('')+
        '<p class="small muted">The pharmacist checks the prescription before giving. Untick anything not given today; the patient can get it later with the same QR.</p><div class="actions"><button type="submit">Mark given ('+left.length+')</button><button type="button" class="alt" data-act="clearScan">Close</button></div></form>';
    }else{
      action='<form data-form="accept"><div class="row"><div><label for="ac-d">Test date</label><input id="ac-d" name="date" type="date" min="'+today()+'" value="'+today()+'" required></div><div><label for="ac-t">Time</label><select id="ac-t" name="time">'+opt(SLOTS)+'</select></div></div><div class="actions"><button type="submit">Confirm booking</button><button type="button" class="alt" data-act="clearScan">Close</button></div></form>';
    }
    result='<div class="scanbox"><h3 style="margin-top:0">'+(isRx?'Prescription opened':'Test order opened')+'</h3>'+body+(isRx&&done?'<dl><dt>Medicines</dt><dd>'+meds(p.items,given)+'</dd></dl>':'')+action+'</div>';
  }
  var cam=scanning?'<div class="scanbox"><video id="cam" playsinline muted style="width:100%;max-height:320px;background:#000;border-radius:4px"></video><p class="small muted" style="margin:8px 0 0">Point the camera at the patient\'s QR code. <span class="ta">நோயாளியின் QR-ஐ கேமராவுக்கு நேராகப் பிடிக்கவும்.</span></p><div class="actions"><button class="alt" data-act="stopCam">Stop camera</button></div></div>':
    '<div class="actions"><button data-act="openCam">Open camera to scan <span class="ta">கேமராவைத் திற</span></button></div>';
  return '<section class="card"><h2>Scan the patient\'s QR code <span class="ta">QR-ஐ ஸ்கேன் செய்யவும்</span></h2><p class="small muted">The QR code opens one '+(isRx?'prescription':'test order')+'. Nothing else about the patient is shown.</p>'+cam+
  '<label for="qr-file">If the camera does not open: take or choose a photo of the QR</label><input id="qr-file" type="file" accept="image/*" data-act="qrfile">'+
  '<form data-form="code" autocomplete="off"><label for="qr-code">Or paste the code printed under the QR</label><div class="inline"><div><input id="qr-code" name="code" placeholder="HN1|R-..." spellcheck="false"></div><button type="submit" class="alt">Open</button></div></form>'+result+'</section>';
}
function pharmacyDone(){
  var done=mine.filter(function(p){return p.kind==='dispensed'&&p.pharmacyId===session.id;});
  var rows=done.map(function(p){
    return '<tr><td>'+esc(p.patientName||'')+'<br><span class="mono">'+esc(p.patientId)+'</span></td><td>'+(p.items||[]).map(function(i){return esc(i.name);}).join('<br>')+'</td><td>'+(p.partial?'<span class="badge warn">Part</span>':'<span class="badge ok">Full</span>')+'</td><td>'+esc(nm(p.clinicId))+'</td><td>'+fmt(p.ts)+'</td></tr>';
  }).join('')||'<tr><td colspan="5" class="muted">Nothing given yet.</td></tr>';
  return '<section class="card"><h2>Medicines given here</h2><div class="tw"><table><thead><tr><th>Patient</th><th>Medicines</th><th>Full or part</th><th>Clinic</th><th>Date</th></tr></thead><tbody>'+rows+'</tbody></table></div></section>';
}
function labDone(){
  var acc=mine.filter(function(p){return p.kind==='scanacc'&&p.scanId===session.id;});
  var rows=acc.map(function(p){
    var rp=mine.find(function(x){return x.kind==='scanrep'&&x.ref===p.ref;});
    var act=rp?'<span class="badge ok">Report uploaded</span><br><span class="muted small">'+fmt(rp.ts)+'</span>':
    '<details><summary class="small" style="cursor:pointer;color:var(--accent)">Upload report</summary><form data-form="report" data-rid="'+p.rid+'" autocomplete="off"><label for="f-'+p.rid+'">Findings</label><textarea id="f-'+p.rid+'" name="findings" required></textarea><label for="rf-'+p.rid+'">Report file, if you have one (PDF, JPG or PNG, up to 5 MB)</label><input id="rf-'+p.rid+'" name="file" type="file" accept="application/pdf,image/jpeg,image/png"><div class="actions"><button class="sm" type="submit">Upload to patient and doctor</button></div></form></details>';
    return '<tr><td>'+esc(p.patientName||'')+'<br><span class="mono">'+esc(p.patientId)+'</span></td><td>'+esc(p.test)+'<br><span class="muted small">'+esc(p.reason||'')+'</span></td><td>'+esc(p.when||'')+'</td><td>'+esc(nm(p.clinicId))+'</td><td>'+act+'</td></tr>';
  }).join('')||'<tr><td colspan="5" class="muted">No tests booked yet.</td></tr>';
  return '<section class="card"><h2>Booked tests</h2><p class="small muted">Only the patient, their family caregiver and the doctor who ordered the test can open a report.</p><div class="tw"><table><thead><tr><th>Patient</th><th>Test</th><th>Date and time</th><th>Clinic</th><th>Report</th></tr></thead><tbody>'+rows+'</tbody></table></div></section>';
}

/* ---------- admin ---------- */
function adminHtml(){
  var t=tabsHtml('admin',[['overview','Overview'],['partners','Partners'],['settings','App settings'],['activity','Activity'],['privacy','Privacy check']]);
  var a=tab.admin;
  return t+(a==='partners'?adminPartners():a==='settings'?adminSettings():a==='activity'?adminActivity():a==='privacy'?adminPrivacy():adminOverview());
}
function adminOverview(){
  var all=Object.values(db.accounts);
  function cnt(role,st){return all.filter(function(a){return a.role===role&&(!st||a.status===st);}).length;}
  var prog=['clinic','pharmacy','scan'].map(function(r){var a=cnt(r,'active'),n=cnt(r)||1;
    return '<div class="card"><span class="muted small">'+ROLES[r].label+' partners active</span><b>'+a+' of '+cnt(r)+'</b><div class="bar2"><i style="width:'+Math.min(100,a/n*100)+'%"></i></div><p class="small muted" style="margin-top:6px">'+cnt(r,'invited')+' invited, '+cnt(r,'suspended')+' suspended</p></div>';}).join('');
  var st=db.stats;
  return '<div class="notice">The administrator can manage partners and settings. Patient names, IDs, notes, prescriptions and reports are never sent to this portal.</div>'+
  '<div class="stat">'+prog+'</div>'+
  '<div class="stat"><div class="card"><span class="muted small">Patients registered</span><b>'+st.patients+'</b></div><div class="card"><span class="muted small">Encrypted records</span><b>'+st.records+'</b></div><div class="card"><span class="muted small">Bookings today</span><b>'+st.bookings+'</b></div><div class="card"><span class="muted small">Encrypted data stored</span><b>'+(st.bytes/1024).toFixed(1)+' KB</b></div></div>';
}
function adminPartners(){
  var list=Object.values(db.accounts).filter(function(a){return a.role==='clinic'||a.role==='pharmacy'||a.role==='scan';}).sort(function(a,b){return a.id<b.id?-1:1;});
  var ed=editing&&db.accounts[editing]?db.accounts[editing]:null;
  var rows=list.map(function(a){
    var st=a.status==='active'?'ok':a.status==='invited'?'warn':'bad';
    var btn=a.status==='suspended'?'<button class="sm alt" data-act="setStatus" data-id="'+a.id+'" data-st="active">Reinstate</button>':a.status==='active'?'<button class="sm danger" data-act="setStatus" data-id="'+a.id+'" data-st="suspended">Suspend</button>':'';
    if(a.status!=='suspended')btn+=' <button class="sm alt" data-act="reinvite" data-id="'+a.id+'">New invite code</button>';
    return '<tr><td class="mono">'+a.id+'</td><td>'+esc(a.name)+'</td><td>'+ROLES[a.role].label+'</td><td>'+esc(a.area)+'</td><td><span class="badge '+st+'">'+a.status+'</span></td><td><button class="sm alt" data-act="edit" data-id="'+a.id+'">Edit</button> '+btn+'</td></tr>';
  }).join('');
  var editForm=ed?'<section class="card" style="margin-bottom:16px"><h2>Edit '+esc(ed.id)+'</h2><form data-form="edit" data-id="'+ed.id+'"><div class="row"><div><label for="e-n">Name</label><input id="e-n" name="name" value="'+esc(ed.name)+'" required></div><div><label for="e-a">Area</label><input id="e-a" name="area" value="'+esc(ed.area)+'" required></div></div><div class="actions"><button type="submit">Save</button><button type="button" class="alt" data-act="cancelEdit">Cancel</button></div></form></section>':'';
  var inv=inviteShown?'<div class="notice ok"><b>Invite code for '+esc(inviteShown.id)+'</b><div class="idbox" style="margin:6px 0">'+esc(inviteShown.code)+'</div><p class="small">Give the ID and this code to the partner. It works for 7 days and is shown only now.</p><button class="sm alt" data-act="closeInvite">Done</button></div>':'';
  return inv+editForm+'<section class="card"><h2>Add a partner</h2><form data-form="add"><div class="row"><div><label for="a-t">Type</label><select id="a-t" name="role"><option value="clinic">Clinic / doctor</option><option value="pharmacy">Medical shop</option><option value="scan">Lab / scan centre</option></select></div><div><label for="a-n">Name</label><input id="a-n" name="name" required></div><div><label for="a-a">Area</label><input id="a-a" name="area" required></div></div><p class="small muted">The partner is invited with a new ID and a one-time invite code. They set their own passcode when they activate it, so the administrator never knows it.</p><div class="actions"><button type="submit">Add partner</button></div></form></section>'+
  '<section class="card" style="margin-top:16px"><h2>Partners</h2><div class="tw"><table><thead><tr><th>ID</th><th>Name</th><th>Type</th><th>Area</th><th>Status</th><th>Actions</th></tr></thead><tbody>'+rows+'</tbody></table></div></section>';
}
function adminSettings(){
  var s=db.settings;
  function chk(k,l){return '<label class="chk"><input type="checkbox" data-act="toggle" data-k="'+k+'" '+(s.open[k]?'checked':'')+'>'+l+'</label>';}
  return '<section class="card"><h2>Portals</h2><p class="small muted">Close a portal for maintenance. Partners and patients see a clear message when they try to sign in.</p>'+chk('patient','Patient portal open')+chk('clinic','Clinic portal open')+chk('pharmacy','Medical shop portal open')+chk('scan','Lab / scan centre portal open')+
  '<label class="chk"><input type="checkbox" data-act="toggleReg" '+(s.selfReg?'checked':'')+'>Patients can create their own ID</label></section>'+
  '<section class="card"><h2>Queue estimate</h2><form data-form="avg"><label for="avg">Average minutes per patient, used for the waiting time patients see</label><div class="inline"><div><input id="avg" name="avg" type="number" min="2" max="60" value="'+(s.avgMin||10)+'"></div><button type="submit">Save</button></div></form></section>'+
  '<section class="card"><h2>Announcement</h2><form data-form="announce"><label for="an">Message shown at the top of every portal</label><textarea id="an" name="announce">'+esc(s.announce)+'</textarea><div class="actions"><button type="submit">Save announcement</button></div></form></section>';
}
function adminActivity(){
  var rows=db.log.map(function(l){return '<tr><td>'+fmt(l.ts)+'</td><td class="mono">'+esc(l.actor)+'</td><td>'+esc(l.text)+'</td></tr>';}).join('');
  return '<section class="card"><h2>Activity log</h2><p class="small muted">Shows who did what and when. It never includes patient details.</p><div class="tw"><table><thead><tr><th>Time</th><th>Actor</th><th>Event</th></tr></thead><tbody>'+rows+'</tbody></table></div></section>';
}
function adminPrivacy(){
  var rows=db.sealed.map(function(r){
    var res=adminResult[r.rid];
    return '<tr><td class="mono">'+r.rid+'</td><td>'+fmt(r.ts)+'</td><td class="mono stored">'+esc(r.ct)+'&hellip;</td><td><button class="sm alt" data-act="tryopen" data-rid="'+r.rid+'">Try to open</button>'+(res?'<div class="small" style="margin-top:6px;color:var(--bad)">'+esc(res)+'</div>':'')+'</td></tr>';
  }).join('')||'<tr><td colspan="4" class="muted">No records yet.</td></tr>';
  return '<section class="card"><h2>Privacy check</h2><p class="small muted">This is everything the administrator can see about a record. Press the button to ask the server to open one.</p><div class="tw"><table><thead><tr><th>Record</th><th>Created</th><th>Stored text</th><th>Test</th></tr></thead><tbody>'+rows+'</tbody></table></div></section>';
}

/* ---------- QR scanning ---------- */
async function lookup(text){
  try{return await post('scan',{code:text});}catch(e){return {kind:session&&session.role==='pharmacy'?'rx':'scanreq',error:String(e)};}
}
var camStream=null, camRaf=0, scanning=false;
function stopCam(){
  if(camRaf)cancelAnimationFrame(camRaf);camRaf=0;
  if(camStream){camStream.getTracks().forEach(function(t){t.stop();});camStream=null;}
  scanning=false;
}
async function startCam(kind){
  stopCam();
  try{
    if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia)throw 0;
    camStream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});
  }catch(e){
    stopCam();
    scanned={kind:kind,error:'The camera could not be opened here. Use the photo or code option below instead.'};
    render();return;
  }
  scanning=true;scanned=null;render();
  var c=document.createElement('canvas'), x=c.getContext('2d',{willReadFrequently:true});
  (function tick(){
    if(!camStream)return;
    var v=document.getElementById('cam');
    if(v&&v.readyState>=2&&v.videoWidth){
      var sc=Math.min(1,640/v.videoWidth);
      c.width=Math.round(v.videoWidth*sc);c.height=Math.round(v.videoHeight*sc);
      x.drawImage(v,0,0,c.width,c.height);
      var d=x.getImageData(0,0,c.width,c.height);
      var r=typeof jsQR!=='undefined'?jsQR(d.data,d.width,d.height,{inversionAttempts:'dontInvert'}):null;
      if(r&&r.data){
        stopCam();
        lookup(r.data).then(function(s){scanned=s;render();});
        return;
      }
    }
    camRaf=requestAnimationFrame(tick);
  })();
}
function decodeImage(file){
  return new Promise(function(res){
    var url=URL.createObjectURL(file), img=new Image();
    img.onload=function(){
      var sc=Math.min(1,1200/Math.max(img.width,img.height)), c=document.createElement('canvas');
      c.width=Math.max(1,Math.round(img.width*sc));c.height=Math.max(1,Math.round(img.height*sc));
      var x=c.getContext('2d');x.fillStyle='#fff';x.fillRect(0,0,c.width,c.height);x.drawImage(img,0,0,c.width,c.height);
      var d=x.getImageData(0,0,c.width,c.height);
      var r=typeof jsQR!=='undefined'?jsQR(d.data,d.width,d.height,{inversionAttempts:'attemptBoth'}):null;
      URL.revokeObjectURL(url);res(r?r.data:null);
    };
    img.onerror=function(){URL.revokeObjectURL(url);res(null);};
    img.src=url;
  });
}

/* ---------- reminder, read aloud ---------- */
var CALLT={
 en:{visit:'Hello, this is the HealthAdda assistant calling for {name}. This is a reminder: your follow-up visit at {place} is on {date}. Press 1 to confirm. Press 2 to choose another date.',
     test:'Hello, this is the HealthAdda assistant calling for {name}. This is a reminder: your {test} at {place} is on {date} at {time}. Press 1 to confirm. Press 2 to change the time.',
     ok:'Thank you. Your visit is confirmed. Get well soon.',rebook:'Okay. We are opening the booking page so you can choose another date.',lab:'Okay. The lab will call you to change the time.'},
 ta:{visit:'வணக்கம், இது HealthAdda உதவியாளர். {name} அவர்களுக்காக அழைக்கிறோம். நினைவூட்டல்: {place}-இல் உங்கள் மறுபரிசோதனை வருகை {date} அன்று உள்ளது. உறுதிப்படுத்த 1-ஐ அழுத்தவும். வேறு தேதியைத் தேர்ந்தெடுக்க 2-ஐ அழுத்தவும்.',
     test:'வணக்கம், இது HealthAdda உதவியாளர். {name} அவர்களுக்காக அழைக்கிறோம். நினைவூட்டல்: {place}-இல் உங்கள் {test} பரிசோதனை {date} அன்று {time} மணிக்கு உள்ளது. உறுதிப்படுத்த 1-ஐ அழுத்தவும். நேரத்தை மாற்ற 2-ஐ அழுத்தவும்.',
     ok:'நன்றி. உங்கள் வருகை உறுதி செய்யப்பட்டது. விரைவில் நலம் பெறுங்கள்.',rebook:'சரி. வேறு தேதியைத் தேர்ந்தெடுக்க முன்பதிவு பக்கத்தைத் திறக்கிறோம்.',lab:'சரி. நேரத்தை மாற்ற ஆய்வகம் உங்களை அழைக்கும்.'},
 hi:{visit:'नमस्ते, मैं HealthAdda सहायक हूँ, {name} के लिए कॉल कर रही हूँ। याद दिलाना है: {place} में आपकी दोबारा जाँच की मुलाक़ात {date} को है। पुष्टि करने के लिए 1 दबाएँ। दूसरी तारीख़ चुनने के लिए 2 दबाएँ।',
     test:'नमस्ते, मैं HealthAdda सहायक हूँ, {name} के लिए कॉल कर रही हूँ। याद दिलाना है: {place} में आपकी {test} जाँच {date} को {time} बजे है। पुष्टि करने के लिए 1 दबाएँ। समय बदलने के लिए 2 दबाएँ।',
     ok:'धन्यवाद। आपकी मुलाक़ात पक्की हो गई है। जल्दी ठीक हो जाइए।',rebook:'ठीक है। दूसरी तारीख़ चुनने के लिए बुकिंग पेज खोल रहे हैं।',lab:'ठीक है। समय बदलने के लिए लैब आपको कॉल करेगी।'}
};
var LOC={en:'en-IN',ta:'ta-IN',hi:'hi-IN'};
function callScript(cs){
  var r=cs.rem, dt=r.date?new Date(r.date+'T12:00:00').toLocaleDateString(LOC[LANG],{weekday:'long',day:'numeric',month:'long'}):'';
  return CALLT[LANG][r.type].replace('{name}',cs.name||'').replace('{place}',r.place.replace(' (sample)','')).replace('{date}',dt).replace('{test}',r.test||'').replace('{time}',r.time||'');
}
function speak(t){
  try{
    if(!('speechSynthesis' in window))return;
    speechSynthesis.cancel();
    var u=new SpeechSynthesisUtterance(t); u.lang=LOC[LANG]; u.rate=.92;
    var vs=speechSynthesis.getVoices().filter(function(v){return v.lang&&v.lang.replace('_','-').toLowerCase().indexOf(LANG==='en'?'en':LANG)===0;});
    var best=vs.find(function(v){return /IN/i.test(v.lang);})||vs[0]; if(best)u.voice=best;
    speechSynthesis.speak(u);
  }catch(e){}
}
function renderCall(){
  var box=document.getElementById('callbox');
  if(!callState){if(box)box.remove();return;}
  if(!box){box=document.createElement('div');box.id='callbox';box.className='modal';box.setAttribute('role','dialog');box.setAttribute('aria-modal','true');box.setAttribute('aria-label','Reminder call');document.body.appendChild(box);}
  var c=callState, h;
  if(c.stage==='talk')h='<div class="av">&#129302;</div><h2>HealthAdda assistant</h2><div class="st">Voice reminder</div><div class="said" lang="'+LANG+'">'+esc(c.said)+'</div><div class="keys"><button class="ghost" data-act="callKey" data-k="1">1 &middot; Confirm</button><button class="ghost" data-act="callKey" data-k="2">2 &middot; Change</button></div><div class="keys" style="margin-top:10px"><button class="ghost sm" data-act="callRepeat">Repeat</button><button class="red sm" data-act="callEnd">Hang up</button></div>';
  else h='<div class="av">&#9989;</div><h2>HealthAdda assistant</h2><div class="st">Call finished</div><div class="said" lang="'+LANG+'">'+esc(c.said)+'</div><div class="keys"><button class="big" data-act="callEnd">Close</button></div>';
  box.innerHTML='<div class="call">'+h+'<p class="small" style="color:#cfe1f5;margin:14px 0 0">Preview: your phone or computer reads the reminder aloud. Real phone calls are not connected yet.</p></div>';
  translate(box);
}

/* ---------- language (words are in i18n.js) ---------- */
function translate(root){
  if(!root||typeof TR==='undefined')return;
  var dict=TR[LANG]||{};
  var w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,null), n, list=[];
  while((n=w.nextNode()))list.push(n);
  list.forEach(function(t){
    if(t.parentNode&&/^(SCRIPT|STYLE|TEXTAREA)$/.test(t.parentNode.nodeName))return;
    if(t._en===undefined)t._en=t.nodeValue;
    var raw=t._en, k=raw.trim(); if(!k)return;
    var v=dict[k];
    if(v===undefined){var k2=k.replace(/[:.]$/,'');if(k2!==k&&dict[k2]!==undefined)v=dict[k2]+k.slice(-1);}
    var out=v!==undefined?raw.replace(k,v):raw;
    if(t.nodeValue!==out)t.nodeValue=out;
  });
  Array.prototype.forEach.call(root.querySelectorAll('[placeholder],[aria-label]'),function(e){
    ['placeholder','aria-label'].forEach(function(at){var key='data-en-'+at, x=e.getAttribute(key);
      if(x===null){x=e.getAttribute(at);if(x===null)return;e.setAttribute(key,x);}
      e.setAttribute(at,dict[x]!==undefined?dict[x]:x);});
  });
}

/* ---------- actions ---------- */
async function done(req){var r=await req;await loadState();return r;}
async function act(a,el){
  flashMsg=null;
  var d=el.dataset||{}, keep=false;
  if(a==='home'){stopCam();if(session&&view.name==='home')view={name:'portal'};else view={name:'home'};}
  else if(a==='goLogin'){hideSms();if(session){view={name:'portal'};}else view={name:'login',role:d.role};}
  else if(a==='goActivate'){hideSms();view={name:'activate',role:d.role};}
  else if(a==='fillDemo'){if($('#li-phone')){$('#li-phone').value='9000000001';return;}var dm=ROLES[view.role].demo;$('#li-id').value=dm[0];$('#li-pass').value=dm[1];return;}
  else if(a==='lang'){LANG=d.l;try{localStorage.setItem('myhealth_lang',LANG);}catch(e){}keep=true;}
  else if(a==='fs'){FS=+d.s;try{localStorage.setItem('myhealth_fs',FS);}catch(e){}keep=true;}
  else if(a==='otpBack'){view.otp=null;hideSms();}
  else if(a==='regBack'){view.reg=null;hideSms();}
  else if(a==='otpResend'){if(view.otp)await sendCode(view.otp,'Your HealthAdda sign-in code is');}
  else if(a==='otpFill'){var o2=view.reg||view.otp, inp=$('#otp-code')||$('#rg-code');if(o2&&inp){inp.value=o2.testCode;inp.focus();}hideSms();return;}
  else if(a==='smsClose'){hideSms();return;}
  else if(a==='tile'){var g=d.go.split(':');
    if(g[0]==='tab'){tab.patient=g[1];}
    else if(g[0]==='rec'){tab.patient='records';view.recFilter=g[1];}
    else if(g[0]==='jump'){var el2=document.getElementById(g[1]);if(el2){el2.scrollIntoView({behavior:'smooth',block:'start'});}return;}
    else if(g[0]==='em'){tab.patient='sharing';render();var e3=document.getElementById('emsec');if(e3)e3.scrollIntoView({behavior:'smooth',block:'start'});return;}
  }
  else if(a==='aiCall'){var rm=lastRem[+d.i];if(!rm)return;callState={stage:'talk',rem:rm,name:myProfile().name||''};callState.said=callScript(callState);keepRender();speak(callState.said);return;}
  else if(a==='callRepeat'){speak(callState.said);return;}
  else if(a==='callKey'){var cs=callState;
    if(d.k==='1'){await done(post('reminders/'+cs.rem.key+'/confirm'));cs.said=CALLT[LANG].ok;}
    else{cs.said=cs.rem.type==='visit'?CALLT[LANG].rebook:CALLT[LANG].lab;cs.rebook=cs.rem.type==='visit';}
    cs.stage='done';keepRender();speak(cs.said);return;}
  else if(a==='callEnd'){var cs2=callState;callState=null;try{speechSynthesis.cancel();}catch(e){}
    if(cs2&&cs2.rebook){tab.patient='book';view.book={clinic:cs2.rem.clinic,date:cs2.rem.date,reason:'Follow-up visit'};}else keep=true;}
  else if(a==='ackAlert'){await done(post('alerts/'+d.id+'/ack'));keep=true;}
  else if(a==='rmCare'){await done(post('caregivers/'+d.id+'/remove'));flash('Caregiver removed. They can no longer see your records.');}
  else if(a==='dstate'){await done(post('orders/'+d.rid+'/state',{state:d.st}));flash('Status updated: '+dLabel(metaOf(d.rid))+'. The patient can see it.');keep=true;}
  else if(a==='logout'){await post('logout');signedOut();}
  else if(a==='tab'){stopCam();tab[session.role]=d.tab;scanned=null;lookupRes=null;view={name:'portal'};}
  else if(a==='recFilter'){view.recFilter=d.f;}
  else if(a==='histPid'){view.histPid=d.pid;}
  else if(a==='edit'){editing=d.id;}
  else if(a==='cancelEdit'){editing=null;}
  else if(a==='closeInvite'){inviteShown=null;}
  else if(a==='reinvite'){inviteShown=await done(post('admin/partners/'+d.id+'/invite'));window.scrollTo({top:0});}
  else if(a==='setStatus'){await done(post('admin/partners/'+d.id+'/status',{status:d.st}));keep=true;}
  else if(a==='toggle'||a==='toggleReg'){await done(post('admin/settings',{key:a==='toggle'?'open.'+d.k:'selfReg',value:el.checked}));keep=true;}
  else if(a==='clearScan'){scanned=null;}
  else if(a==='openCam'){await startCam(session.role==='pharmacy'?'rx':'scanreq');return;}
  else if(a==='stopCam'){stopCam();}
  else if(a==='qrfile'){
    var file=el.files&&el.files[0]; if(!file)return;
    var txt=await decodeImage(file);
    scanned=txt?await lookup(txt):{kind:session.role==='pharmacy'?'rx':'scanreq',error:'No QR code could be read from that photo. Try a clearer picture, or paste the code printed under the QR.'};
  }
  else if(a==='openShared'){var p=mine.find(function(x){return x.rid===d.rid;});if(p)scanned={kind:p.kind,rid:p.rid,p:p};}
  else if(a==='printQr'){
    var card=document.getElementById('qc-'+d.rid); if(!card)return;
    card.classList.add('print-me');document.body.classList.add('printing');
    var fin=function(){card.classList.remove('print-me');document.body.classList.remove('printing');window.removeEventListener('afterprint',fin);};
    window.addEventListener('afterprint',fin);window.print();setTimeout(fin,1500);return;
  }
  else if(a==='bookFollow'){tab.patient='book';view.book={clinic:d.clinic,date:d.date,reason:'Follow-up visit'};}
  else if(a==='cancelAppt'){await done(post('appointments/'+d.rid+'/cancel'));flash('Appointment cancelled.');}
  else if(a==='callIn'){await done(post('appointments/'+d.rid+'/state',{state:'in'}));openVisit(d.rid);}
  else if(a==='startVisit'){openVisit(d.rid);}
  else if(a==='qstate'){await done(post('appointments/'+d.rid+'/state',{state:d.st}));}
  else if(a==='walkIn'){visitPrefill=null;tab.clinic='visit';}
  else if(a==='clearVisit'){visitPrefill=null;}
  else if(a==='askHistory'||a==='askAgain'){await done(post('requests',{pid:d.pid}));if(a==='askAgain')lookupRes={pid:d.pid};flash('Request sent. The patient approves it in their app.');keep=true;}
  else if(a==='approve'){var q=await done(post('requests/'+d.id+'/approve'));flash('Shared '+q.n+' record'+(q.n===1?'':'s')+' with '+nm(q.from)+'.');}
  else if(a==='decline'){await done(post('requests/'+d.id+'/decline'));flash('Declined. Nothing was shared.');}
  else if(a==='tryopen'){try{await api('GET','records/'+d.rid);adminResult[d.rid]='Opened.';}catch(e){adminResult[d.rid]=String(e);}}
  if(keep)keepRender();else render();
}
function openVisit(rid){var p=mine.find(function(x){return x.rid===rid;});visitPrefill={pid:p.patientId,pname:p.patientName,reason:p.reason,apptRid:p.rid};tab.clinic='visit';}
async function sendCode(o,label){
  var r=await post('otp/send',{phone:o.phone});
  o.testCode=r.testCode;
  if(r.testCode)pendingSms=[r.testCode,label];
}
function readFile(file){
  return new Promise(function(res,rej){
    if(file.size>5*1024*1024)return rej('The report file must be smaller than 5 MB.');
    var fr=new FileReader(); fr.onload=function(){res({mime:file.type,data:fr.result.split(',')[1]});}; fr.onerror=function(){rej('That file could not be read.');}; fr.readAsDataURL(file);
  });
}

var FORMS={
  login:async function(f){await post('login',{role:view.role,id:f.id.value,pass:f.pass.value});await enter();},
  activate:async function(f){
    if(f.pass.value!==f.pass2.value)throw 'The two passcodes do not match.';
    var id=f.id.value.trim().toUpperCase(), r=await post('activate',{id:id,code:f.code.value,pass:f.pass.value});
    flash(r.name+' is active. Sign in with your ID and passcode.');view={name:'login',role:view.role,prefill:id};
  },
  otpSend:async function(f){var o={phone:digits(f.phone.value)};await sendCode(o,'Your HealthAdda sign-in code is');view.otp=o;},
  otpVerify:async function(f){await post('otp/verify',{phone:view.otp.phone,code:f.code.value});hideSms();await enter();},
  regSend:async function(f){
    if(!pub.selfReg)throw 'Patient registration is closed by the administrator.';
    var o={name:f.name.value.trim(),phone:digits(f.phone.value)};
    if(!o.name)throw 'Please enter your name.';
    await sendCode(o,'Your HealthAdda account code is');view.reg=o;
  },
  regVerify:async function(f){
    var r=await post('otp/verify',{phone:view.reg.phone,name:view.reg.name,code:f.code.value});
    hideSms();await enter();
    flash(r.created?'Welcome. Your patient ID is '+r.id+'. You can also just give your phone number at the clinic.':'This number already had an account, so you are signed in to it.');
  },
  book:async function(f){
    var cid=f.clinic.value, date=f.date.value; if(!cid)throw 'No clinic is open for booking yet.';
    var r=await done(post('appointments',{clinic:cid,date:date,slot:f.slot.value,reason:f.reason.value}));
    view.book=null;tab.patient='home';
    flash('Booked at '+nm(cid)+'. Your token is '+r.token+(date===today()?'. Estimated wait about '+queueInfo(r.rid).wait+' minutes.':' for '+fmtD(date)+'.'));
  },
  sendTo:async function(f){
    var isRx=Boolean(f.mode), to=f.to.value; if(!to)throw 'No partner is available yet.';
    if(isRx&&f.mode.value==='delivery'&&!f.addr.value.trim())throw 'Please enter the delivery address.';
    await done(post('send',{rid:f.dataset.rid,to:to,mode:isRx?f.mode.value:undefined,address:isRx?f.addr.value:undefined}));
    flash((isRx?'Prescription sent to ':'Test order sent to ')+nm(to)+'. Only that one record was shared.');
  },
  visit:async function(f){
    var items=[0,1,2,3].map(function(i){return {name:f['m'+i].value.trim(),dose:f['d'+i].value.trim(),days:f['n'+i].value.trim()};});
    if(items.some(function(i){return !i.name&&(i.dose||i.days);}))throw 'A dose is filled in without a medicine name.';
    items=items.filter(function(i){return i.name;});
    var tests=TESTS.filter(function(t,i){return f['t'+i].checked;}), fu=f.followUp.value;
    await done(post('visits',{pid:f.pid.value,pname:f.pname.value,complaint:f.complaint.value,diagnosis:f.diagnosis.value,advice:f.advice.value,items:items,tests:tests,reason:f.reason.value,followUp:fu,apptRid:visitPrefill&&visitPrefill.apptRid}));
    var sent=['visit note']; if(items.length)sent.push('prescription QR'); if(tests.length)sent.push(tests.length+' test order QR'+(tests.length>1?'s':'')); if(fu)sent.push('follow-up on '+fmtD(fu));
    visitPrefill=null;tab.clinic='queue';
    flash('Saved and sent to the patient: '+sent.join(', ')+'.');
  },
  care:async function(f){await done(post('caregivers',{phone:f.phone.value,rel:f.rel.value}));flash('Caregiver added. They can now approve sharing for you and follow your visits.');},
  emer:async function(f){await done(post('emergency-summary',{blood:f.blood.value,allergies:f.allergies.value,conditions:f.conditions.value,meds:f.meds.value,contact:f.contact.value}));flash('Emergency summary saved.');},
  emergency:async function(f){var r=await post('emergency',{pid:f.dataset.pid,reason:f.reason.value});lookupRes={pid:f.dataset.pid,em:r.em};flash('Emergency summary opened. The patient and their family have been told.','warn');},
  lookup:async function(f){try{lookupRes=await post('lookup',{q:f.q.value});if(session.role==='clinic')view.histPid=lookupRes.pid;}catch(e){lookupRes={error:String(e)};}},
  code:async function(f){scanned=await lookup(f.code.value);},
  dispense:async function(f){
    var now=scanned.p.items.map(function(x,i){return i;}).filter(function(i){return f['g'+i].checked&&!f['g'+i].disabled;});
    var r=await done(post('dispense',{rid:scanned.rid,code:scanned.code,items:now}));scanned=null;
    flash(r.full?'Marked as given in full. The patient and clinic can see it, and the QR code cannot be used again.':'Marked as given in part. The patient can get the rest later with the same QR.');
  },
  accept:async function(f){
    var r=await done(post('tests/accept',{rid:scanned.rid,code:scanned.code,date:f.date.value,time:f.time.value}));scanned=null;
    flash('Test booked for '+r.when+'. The patient can see it. Upload the report under Accepted tests when it is ready.');
  },
  report:async function(f){
    var file=f.file.files[0];
    await done(post('reports',{rid:f.dataset.rid,findings:f.findings.value,file:file?await readFile(file):undefined}));
    f.file.value='';flash('Report uploaded to the patient and the doctor.');
  },
  add:async function(f){inviteShown=await done(post('admin/partners',{role:f.role.value,name:f.name.value,area:f.area.value}));},
  edit:async function(f){await done(post('admin/partners/'+f.dataset.id,{name:f.name.value,area:f.area.value}));editing=null;flash('Partner updated.');},
  avg:async function(f){await done(post('admin/settings',{key:'avgMin',value:Number(f.avg.value)}));flash('Saved.');},
  announce:async function(f){await done(post('admin/settings',{key:'announce',value:f.announce.value}));flash('Announcement saved.');}
};
function problem(e){if(typeof e!=='string')console.error(e);flash(typeof e==='string'?e:'Something went wrong. Please try again.','bad');}
async function submitForm(name,f){
  flashMsg=null;
  var btn=f.querySelector('button[type=submit]'), ok=true; if(btn)btn.disabled=true;
  try{await FORMS[name](f);}catch(e){ok=false;problem(e);}
  if(ok)render();
  else{
    /* Keep everything the person typed. If a file is picked, only show the message. */
    if(btn)btn.disabled=false;
    var picked=f.isConnected&&f.file&&f.file.files&&f.file.files.length;
    if(picked)$('#app').insertAdjacentHTML('afterbegin','<div class="notice bad" role="alert">'+esc(flashMsg.t)+'</div>');else keepRender();
  }
  window.scrollTo({top:0,behavior:'smooth'});
}

var CHANGE_ACTS={toggle:1,toggleReg:1,qrfile:1};
function run(a,t){act(a,t).catch(function(e){problem(e);keepRender();window.scrollTo({top:0,behavior:'smooth'});});}
document.addEventListener('click',function(e){var t=e.target.closest('[data-act]');if(!t||CHANGE_ACTS[t.dataset.act])return;e.preventDefault();run(t.dataset.act,t);});
document.addEventListener('change',function(e){var t=e.target;if(t.dataset&&CHANGE_ACTS[t.dataset.act])run(t.dataset.act,t);});
document.addEventListener('submit',function(e){e.preventDefault();var f=e.target;if(f.dataset.form)submitForm(f.dataset.form,f);});

(async function init(){
  try{pub=await api('GET','public');if(pub.signedIn)await enter();}
  catch(e){problem(e);}
  render();
})();
})();
