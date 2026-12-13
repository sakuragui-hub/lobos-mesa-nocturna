import { ROLES, SOURCES } from './catalog.js';
import { createGame, currentStep, applyAction, validateGame } from './engine.js';
import { normalizeSeatName, rosterProblem, validateRosterNames } from './roster.js';

const $ = (s, root = document) => root.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const role = id => ROLES.find(r => r.id === id);
const supported = ROLES.filter(r => r.supported);
const teamNames = {village:'La aldea',wolves:'La manada',solo:'Objetivo propio',variable:'Bando variable',office:'Cargo adicional'};
const KEY = 'lobos.cuaderno.v1';
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const defaultCounts = n => ({villager:n-(n<12?2:n<18?3:n<23?4:5)-3,wolf:n<12?2:n<18?3:n<23?4:5,seer:1,witch:1,hunter:1,cupid:0,guard:0,bear:0,whitewolf:0});
const fresh = () => ({version:2,stage:'players',count:20,names:Array(20).fill(''),seatingConfirmed:false,resumeStage:null,counts:defaultCounts(20),mayor:false,assignments:[],registerIndex:0,game:null,undo:[]});
let data = fresh(), view = '', selected = [], votes = {}, heal = false, poison = '', locked = false, storageError = '', loadError = '';
let voteMode = 'quick', quickTie = false, wakeSentinel = null, wakeActive = false, wakePending = false;
let timerSeconds = 180, timerRunning = false, timerId = null;

function shouldHoldWake() {
  return document.visibilityState === 'visible' && !locked && ['names', 'cards', 'register', 'review', 'game'].includes(data.stage);
}
async function syncWakeLock() {
  if (!('wakeLock' in navigator)) return;
  const shouldHold = shouldHoldWake();
  if (!shouldHold) {
    wakeActive = false;
    const badge = $('#wake-status');
    if (badge) badge.hidden = true;
    if (wakeSentinel) {
      const current = wakeSentinel;
      wakeSentinel = null;
      try { await current.release(); } catch {}
    }
    return;
  }
  if (wakeSentinel || wakePending) return;
  wakePending = true;
  try {
    const sentinel = await navigator.wakeLock.request('screen');
    if (!shouldHoldWake()) {
      try { await sentinel.release(); } catch {}
      return;
    }
    wakeSentinel = sentinel;
    wakeActive = true;
    sentinel.addEventListener('release', () => {
      if (wakeSentinel === sentinel) {
        wakeSentinel = null;
        wakeActive = false;
        const badge = $('#wake-status');
        if (badge) badge.hidden = true;
      }
    });
    const badge = $('#wake-status');
    if (badge) badge.hidden = false;
  } catch {} finally {
    wakePending = false;
  }
}
try {
  const raw = localStorage.getItem(KEY);
  if(raw) { data = validateSave(JSON.parse(raw)); locked = ['names','register','review','game'].includes(data.stage); }
} catch(e) { loadError = 'No se ha podido recuperar el guardado. Puedes importar una copia o preparar una partida nueva.'; }

function validateSave(x) {
  if(!x || ![1,2].includes(x.version) || !['players','names','cards','register','review','game'].includes(x.stage) || !Number.isInteger(x.count) || x.count<8 || x.count>24 || !x.counts || !Array.isArray(x.assignments) || !Array.isArray(x.undo) || x.undo.length>60) throw Error('Este archivo no es una partida compatible.');
  const legacy=x.version===1;
  const resumeStage=x.stage==='names'?x.resumeStage:null;
  if(x.stage==='names' && (legacy||!['cards','register','review','game'].includes(resumeStage))) throw Error('El paso posterior a los nombres no es válido.');
  const phase=resumeStage||x.stage;
  const names=legacy?Array(x.count).fill(''):validateRosterNames(x.names,x.count,{allowIncomplete:['players','names'].includes(x.stage)});
  if(!legacy && (typeof x.seatingConfirmed!=='boolean'||(!['players','names'].includes(x.stage)&&!x.seatingConfirmed))) throw Error('Falta confirmar el orden de los asientos.');
  if(Object.keys(x.counts).length!==supported.length || Object.keys(x.counts).some(id=>!supported.some(r=>r.id===id))) throw Error('El reparto contiene campos desconocidos.');
  for(const r of supported) if(!Number.isInteger(x.counts[r.id]) || x.counts[r.id]<0 || x.counts[r.id]>r.max) throw Error('El reparto guardado no es válido.');
  if(x.assignments.some(id => id!==null && !supported.some(r=>r.id===id)) || x.assignments.length>24) throw Error('Los asientos guardados no son válidos.');
  if(!Number.isInteger(x.registerIndex)||x.registerIndex<0||x.registerIndex>8) throw Error('El registro de personajes no es válido.');
  if(['register','review','game'].includes(phase)) {
    if(x.assignments.length!==x.count || Object.values(x.counts).reduce((a,b)=>a+b,0)!==x.count) throw Error('El registro no coincide con el reparto.');
    const knownRoles=supported.filter(r=>r.id!=='villager'&&x.counts[r.id]>0);
    if(x.counts.whitewolf&&(!x.counts.wolf||x.counts.cupid)) throw Error('La combinación de personajes no es compatible.');
    if(!x.counts.wolf&&!x.counts.whitewolf) throw Error('El reparto necesita una manada.');
    if(phase==='register') {
      if(x.registerIndex>=knownRoles.length) throw Error('El paso de registro está fuera del reparto.');
      for(const r of supported) {
        const expected=knownRoles.slice(0,x.registerIndex).some(v=>v.id===r.id)?x.counts[r.id]:0;
        if(x.assignments.filter(id=>id===r.id).length!==expected) throw Error('La identificación está incompleta o es incoherente.');
      }
    } else for(const r of supported) if(x.assignments.filter(id=>id===r.id).length!==x.counts[r.id]) throw Error('Las cartas registradas no coinciden con la baraja.');
  }
  if(phase==='game') {
    const check = g => { validateGame(g); if(g.players.length!==x.count) throw Error('El número de jugadores no coincide.'); };
    check(x.game); x.undo.forEach(check);
    if(!legacy && x.stage!=='names' && [x.game,...x.undo].some(g=>g.players.some((p,i)=>p.name!==names[i]))) throw Error('Los nombres de la partida no coinciden con los asientos.');
    if(x.game.players.some((p,i)=>p.role!==x.assignments[i]) || x.undo.some(g=>g.players.some((p,i)=>p.role!==x.assignments[i]))) throw Error('Las identidades de la copia no coinciden con el reparto.');
  }
  return {version:2,stage:legacy&&x.stage!=='players'?'names':x.stage,count:x.count,names,seatingConfirmed:legacy?false:x.seatingConfirmed,resumeStage:legacy&&x.stage!=='players'?x.stage:resumeStage,counts:Object.fromEntries(supported.map(r=>[r.id,x.counts[r.id]])),mayor:x.mayor===true,assignments:[...x.assignments],registerIndex:x.registerIndex,game:x.game||null,undo:x.undo};
}
function save() {
  if(loadError) return;
  try { localStorage.setItem(KEY,JSON.stringify(data)); storageError=''; }
  catch(e) { storageError='El navegador no permite guardar esta partida. Descarga una copia antes de cerrar.'; }
}
function toast(s) { const e=$('#toast'); e.textContent=s; e.classList.add('show'); clearTimeout(toast.t); toast.t=setTimeout(()=>e.classList.remove('show'),4500); }
function resetInput(){selected=[]; votes={}; heal=false; poison=''; quickTie=false;}
function stopTimer(){clearInterval(timerId);timerId=null;timerRunning=false;}
function changeStage(stage){data.stage=stage;view='';resetInput();save();render();window.scrollTo(0,0);}
function countTotal(){return Object.values(data.counts).reduce((a,b)=>a+b,0);}
function deckErrors(){const err=[];const total=countTotal();if(total!==data.count)err.push(`Necesitas ${data.count} cartas: ${total<data.count?`faltan ${data.count-total}`:`sobran ${total-data.count}`}.`);if(!data.counts.wolf&&!data.counts.whitewolf)err.push('Añade al menos un hombre lobo.');if(data.counts.wolf+data.counts.whitewolf>=data.count)err.push('Tiene que haber jugadores de la aldea.');if(data.counts.whitewolf&&!data.counts.wolf)err.push('El Albino necesita al menos otro hombre lobo en el reparto.');if(data.counts.whitewolf&&data.counts.cupid)err.push('Albino y Cupido no se combinan en esta versión: sus objetivos pueden entrar en conflicto.');return err;}
function registerRoles(){return supported.filter(r=>r.id!=='villager'&&data.counts[r.id]>0);}
function unassignedSeats(){return Array.from({length:data.count},(_,i)=>i+1).filter(n=>data.assignments[n-1]===null);}
function saveRegistration(){
  const r=registerRoles()[data.registerIndex];
  if(!r || selected.length!==data.counts[r.id])return;
  const eligible=unassignedSeats();
  if(new Set(selected).size!==selected.length || selected.some(n=>!eligible.includes(n))){
    resetInput();render();toast('Cada persona solo puede tener una carta. Elige a quienes sigan disponibles.');return;
  }
  const assignments=[...data.assignments];
  selected.forEach(n=>assignments[n-1]=r.id);
  const registerIndex=data.registerIndex+1;
  const complete=registerIndex===registerRoles().length;
  const next={...data,assignments:complete?assignments.map(id=>id||'villager'):assignments,registerIndex,stage:complete?'review':'register'};
  try{validateSave(next);}catch(e){toast(e.message);return;}
  data=next;resetInput();save();render();window.scrollTo(0,0);
}

function seatName(n){return data.names[n-1]||`Jugador ${n}`;}
function seatLabel(n){return `${seatName(n)} (n.º ${n})`;}
function seatsLabel(numbers){return numbers.map(n=>esc(seatLabel(n))).join(', ');}
function seatContent(n){return `<strong class="seat-number">${n}</strong><span class="seat-name">${esc(seatName(n))}</span>`;}
function updateNamesForm(){
  const issue=rosterProblem(data.names);
  const filled=data.names.filter(n=>normalizeSeatName(n)).length;
  $('#name-status').textContent=issue||'Todos los nombres están listos. Comprueba el círculo antes de continuar.';
  $('#name-count').textContent=`${filled} de ${data.count} nombres`;
  $('[data-action="names-next"]').disabled=!!issue||!data.seatingConfirmed;
  $('#seating-confirm').checked=data.seatingConfirmed;
  for(let n=1;n<=data.count;n++){
    const marker=$(`[data-ring-seat="${n}"]`);
    if(marker){marker.title=seatLabel(n);marker.setAttribute('aria-label',seatLabel(n));marker.classList.toggle('filled',!!normalizeSeatName(data.names[n-1]));}
  }
  $('#circle-neighbors').textContent=`${seatLabel(data.count)} se sienta junto a ${seatLabel(1)} para cerrar el círculo.`;
}
function finishNames(){
  try{
    const names=validateRosterNames(data.names,data.count);
    if(!data.seatingConfirmed)throw Error('Confirma que el orden de la lista coincide con vuestro círculo.');
    const rename=g=>g?{...g,players:g.players.map((p,i)=>({...p,name:names[i]}))}:null;
    const next={...data,names,stage:data.resumeStage||'cards',resumeStage:null,game:rename(data.game),undo:data.undo.map(rename)};
    data=validateSave(next);resetInput();save();render();window.scrollTo(0,0);
  }catch(e){toast(e.message);}
}
function namesPage(){
  const issue=rosterProblem(data.names);
  return `<p class="eyebrow">01 / Los nombres y vuestro círculo</p><h1>Un nombre, un lugar<br>en la aldea.</h1><p class="lead">Empieza por una persona y sigue alrededor de la mesa en un único sentido. La segunda se sienta junto a la primera; la tercera junto a la segunda.</p>${data.resumeStage!=='cards'?'<div class="notice">Tu partida anterior está guardada. Añade los nombres en el mismo orden de los asientos para continuar donde la dejaste.</div>':''}<div class="names-layout"><section aria-label="Nombres en orden de asiento"><p class="small muted">Puedes usar un nombre o un apodo. Si se repite, añade una inicial para distinguirlo.</p><div class="name-fields">${data.names.map((name,i)=>`<div class="name-field"><label for="name-${i+1}"><span class="seat-index">${i+1}</span> Asiento ${i+1}</label><input id="name-${i+1}" data-name-index="${i}" type="text" maxlength="40" value="${esc(name)}" placeholder="Nombre o apodo" autocomplete="off" autocapitalize="words" spellcheck="false" aria-describedby="name-status" required></div>`).join('')}</div><p id="name-count" class="name-count">${data.names.filter(n=>normalizeSeatName(n)).length} de ${data.count} nombres</p><p id="name-status" class="name-status" role="status">${esc(issue||'Todos los nombres están listos. Comprueba el círculo antes de continuar.')}</p><label class="check-label"><input type="checkbox" id="seating-confirm" ${data.seatingConfirmed?'checked':''}><span>Confirmo que este es el orden de la mesa y que el asiento ${data.count} está junto al 1.</span></label><div class="action-row names-actions">${data.resumeStage==='cards'?'<button class="secondary" data-action="names-back">← Número de jugadores</button>':''}<button class="primary" data-action="names-next" ${issue||!data.seatingConfirmed?'disabled':''}>${data.resumeStage==='cards'?'Elegir las cartas':'Guardar nombres y continuar'} →</button></div><p class="small muted" style="margin-top:20px">Los nombres y las decisiones se guardan solo en este navegador y en las copias que descargues.</p></section><aside class="seating-preview"><p class="eyebrow">Así os sentáis</p><div class="seating-ring" role="group" aria-label="Círculo de asientos en el orden de la lista">${data.names.map((name,i)=>{const angle=2*Math.PI*i/data.count-Math.PI/2;return `<div class="ring-seat ${normalizeSeatName(name)?'filled':''}" data-ring-seat="${i+1}" style="--x:${50+42*Math.cos(angle)}%;--y:${50+42*Math.sin(angle)}%" title="${esc(seatLabel(i+1))}" aria-label="${esc(seatLabel(i+1))}"><strong>${i+1}</strong></div>`;}).join('')}<div class="ring-center">Vuestra mesa<small>${data.count} junto a 1</small></div></div><p id="circle-neighbors" class="circle-order">${esc(seatLabel(data.count))} se sienta junto a ${esc(seatLabel(1))} para cerrar el círculo.</p><p class="small muted">Conservad los sitios durante la partida. Si alguien es eliminado, el cuaderno recordará qué personas siguen a cada lado.</p></aside></div>`;
}

function art(id,cls='') {
  const frame=(bg,tint='#ffffff17')=>`<rect x="2" y="2" width="84" height="84" rx="7" fill="#12100f" stroke="#4a4036" stroke-width="1.8"/><rect x="7" y="7" width="74" height="74" rx="3.5" fill="${bg}"/><path d="M7 7h74v29L7 53Z" fill="${tint}"/><rect x="7" y="7" width="74" height="74" rx="3.5" fill="none" stroke="#12100f78" stroke-width="1.8"/>`;
  const cards={
    villager:frame('#dfc075')+
      '<g fill="#5c2d18"><path d="M23 18 33 31 28 35 17 24Z"/><path d="M65 18 55 31 60 35 71 24Z"/><path d="M23 70 33 57 28 53 17 64Z"/><path d="M65 70 55 57 60 53 71 64Z"/><circle cx="20" cy="20" r="3.4"/><circle cx="68" cy="20" r="3.4"/><circle cx="20" cy="68" r="3.4"/><circle cx="68" cy="68" r="3.4"/></g>'+
      '<g fill="#a66829"><rect x="41.5" y="13" width="5" height="13" rx="2.5"/><rect x="41.5" y="62" width="5" height="13" rx="2.5"/><rect x="13" y="41.5" width="13" height="5" rx="2.5"/><rect x="62" y="41.5" width="13" height="5" rx="2.5"/></g>'+
      '<circle cx="44" cy="44" r="15.5" fill="#f7e29c" stroke="#331b0e" stroke-width="2.4"/>'+
      '<path d="M44 44c0-2.6 2.6-3.6 4.2-2s1 5.2-2.6 6.2-7.8-1.6-8.3-6.3 3.2-9.8 8.8-9.8 10.3 4.6 10.3 10.8" fill="none" stroke="#8f541c" stroke-width="2.1" stroke-linecap="round"/>',
    wolf:frame('#a62420','#ffffff10')+
      '<g fill="#131010"><path d="M44 26C31 15 20 15 14 21l7 4-6 3 8 2c5-4 12-3 17 2Z"/><path d="M62 44c11-13 11-24 5-30l-4 7-3-6-2 8c4 5 3 12-2 17Z"/><path d="M44 62c13 11 24 11 30 5l-7-4 6-3-8-2c-5 4-12 3-17-2Z"/><path d="M26 44c-11 13-11 24-5 30l4-7 3 6 2-8c-4-5-3-12 2-17Z"/><circle cx="44" cy="44" r="19"/></g>'+
      '<path d="M31 28 37 38 49 32 56 24 54 39 60 46 43 56 28 51 34 42Z" fill="#181313"/>'+
      '<path d="M55 39 30 49l6 6 19-6-3-3 6-4Z" fill="#f2ddc0"/>'+
      '<path d="M33 49l3 3 3-2 3 2 3-2 3 1" fill="none" stroke="#181313" stroke-width="1.4" stroke-linejoin="round"/>'+
      '<ellipse cx="46.5" cy="41.5" rx="3.2" ry="2.2" transform="rotate(-18 46.5 41.5)" fill="#d62b24"/><circle cx="46.5" cy="41.5" r="1" fill="#131010"/>',
    witch:frame('#d86a20')+
      '<path d="M18 22c14 4 22 15 30 25s14 17 23 20" fill="none" stroke="#232c22" stroke-width="9" stroke-linecap="round" opacity=".55"/>'+
      '<path d="M19 21c14 5 22 16 30 25s14 16 22 19" fill="none" stroke="#f4ce6a" stroke-width="3.2" stroke-linecap="round"/>'+
      '<g fill="#181413"><path d="M19 52h10l-1.5 4 4.5 9c1.2 2.8-.8 6-4 6h-8c-3.2 0-5.2-3.2-4-6l4.5-9Z"/><rect x="18" y="49.5" width="12" height="3" rx="1.2"/><path d="M59 17h10l-1.5 4 4.5 9c1.2 2.8-.8 6-4 6h-8c-3.2 0-5.2-3.2-4-6l4.5-9Z"/><rect x="58" y="14.5" width="12" height="3" rx="1.2"/></g>'+
      '<path d="M24 59c-3 1.5 3 4 0 6.5" fill="none" stroke="#f2ca65" stroke-width="1.8" stroke-linecap="round"/>'+
      '<path d="M64 23v6m-3-3h6" stroke="#8ad484" stroke-width="2" stroke-linecap="round"/>'+
      '<path d="M16 74c3-3 5-1 8-4 3 3 5 1 8 4" fill="none" stroke="#f7df86" stroke-width="2" stroke-linecap="round"/>'+
      '<g fill="#fae295"><circle cx="46" cy="24" r="2"/><circle cx="37" cy="30" r="1.5"/><circle cx="52" cy="58" r="2"/><circle cx="43" cy="64" r="1.5"/></g>',
    seer:frame('#7a3785')+
      '<path d="M20 79c2-16 11-24 24-24s22 8 24 24Z" fill="#511e5c"/><circle cx="44" cy="20" r="7" fill="#511e5c"/>'+
      '<g fill="#c99ad1" opacity=".55"><circle cx="25" cy="70" r="1.3"/><circle cx="30" cy="66" r="1.3"/><circle cx="63" cy="70" r="1.3"/><circle cx="58" cy="66" r="1.3"/></g>'+
      '<path d="M17 51c-3-8-1-16 4-21l4 3c-3 5-4 11-2 16Zm54 0c3-8 1-16-4-21l-4 3c3 5 4 11 2 16Z" fill="#e5aa7e"/>'+
      '<circle cx="44" cy="45" r="17.5" fill="#f3ce66" stroke="#371540" stroke-width="2.2"/><circle cx="44" cy="45" r="13.8" fill="none" stroke="#fae5a2" stroke-width="1.2"/>'+
      '<path d="M31.5 45c3.6-6.2 8-9 12.5-9s8.9 2.8 12.5 9c-3.6 6.2-8 9-12.5 9s-8.9-2.8-12.5-9Z" fill="#faf0d7" stroke="#361c14" stroke-width="1.8"/>'+
      '<circle cx="44" cy="45" r="5.2" fill="#994d1c"/><circle cx="44" cy="45" r="2.4" fill="#161018"/><circle cx="45.8" cy="43.4" r="1.1" fill="#fff"/>',
    hunter:frame('#386641')+
      '<circle cx="44" cy="44" r="22" fill="#214228" stroke="#e6c478" stroke-width="1.8"/><path d="M44 17v10m0 34v10M17 44h10m34 0h10" stroke="#e6c478" stroke-width="1.8" stroke-linecap="round"/>'+
      '<path d="M22 63 63 22" stroke="#cfd8e0" stroke-width="4.2" stroke-linecap="round"/><path d="M19 66l14-14 5 4-13 14Z" fill="#8f5026" stroke="#18241a" stroke-width="1.5"/>'+
      '<path d="M27 33c5-9 19-9 24 0l9 3c-10 4-32 4-42 0Z" fill="#17261a"/><path d="M49 27c4-4 9-4 12-1-4 3-8 4-12 1Z" fill="#ebd08e"/>'+
      '<circle cx="63" cy="22" r="3.5" fill="#fae19c"/>',
    cupid:frame('#b53e67')+
      '<circle cx="44" cy="44" r="24" fill="#ffffff17"/>'+
      '<path d="M44 67 22 45c-9-10 3-25 16-17 3 2 5 4.5 6 7 1-2.5 3-5 6-7 13-8 25 7 16 17Z" fill="#e6486e" stroke="#2e0f1b" stroke-width="2.2"/>'+
      '<path d="M30 31c-4 2-6 7-3 12" fill="none" stroke="#fde8ef" stroke-width="2.2" stroke-linecap="round"/>'+
      '<path d="M20 68 67 21" stroke="#f5cf70" stroke-width="3.2" stroke-linecap="round"/>'+
      '<path d="M58 20h10v10l-3-7Z" fill="#f5cf70"/><path d="M17 65l6-1 2 6-5 2Zm5-5 6-1 2 6-5 2Z" fill="#fbe7ee"/>',
    guard:frame('#295887')+
      '<path d="M44 15c11 8 23 9.5 23 9.5v20.5c0 16.5-23 27.5-23 27.5S21 61.5 21 45V24.5S33 23 44 15Z" fill="#dce7f3" stroke="#142940" stroke-width="2.4"/>'+
      '<path d="M44 21c8.5 6 17.5 7.2 17.5 7.2v16.3c0 12.5-17.5 21.5-17.5 21.5S26.5 57 26.5 44.5V28.2S35.5 27 44 21Z" fill="#1a3a5c" stroke="#e6c171" stroke-width="1.8"/>'+
      '<path d="M35 44.5 41.5 51 54 37.5" fill="none" stroke="#f5d584" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>',
    bear:frame('#8c522b')+
      '<circle cx="44" cy="46" r="23" fill="#4f2b14" opacity=".55"/>'+
      '<g fill="#edd1a6" stroke="#21120a" stroke-width="2"><path d="M29 61c-6-5 2-15 6-19 4-4 14-4 18 0 4 4 12 14 6 19-5 4-9 0-15 0s-10 4-15 0Z"/><ellipse cx="23.5" cy="39" rx="4.8" ry="7" transform="rotate(-22 23.5 39)"/><ellipse cx="36" cy="27.5" rx="5" ry="7.5" transform="rotate(-7 36 27.5)"/><ellipse cx="52" cy="27.5" rx="5" ry="7.5" transform="rotate(7 52 27.5)"/><ellipse cx="64.5" cy="39" rx="4.8" ry="7" transform="rotate(22 64.5 39)"/></g>'+
      '<circle cx="44" cy="69" r="5" fill="none" stroke="#e5b363" stroke-width="2.2"/>',
    whitewolf:frame('#223850')+
      '<path d="M57 15a8.5 8.5 0 1 0 9 12 9.5 9.5 0 0 1-9-12Z" fill="#dce9f7"/>'+
      '<path d="M22 21 27 52l17 19 17-19 5-31-15 12H37Z" fill="#f0f5fa" stroke="#101d2b" stroke-width="2.2" stroke-linejoin="round"/>'+
      '<path d="M44 33v38l17-19 5-31-15 12Z" fill="#cad8e8" opacity=".55"/>'+
      '<path d="M27 52l13 5.5 4 13.5 4-13.5L61 52M39.5 58h9L44 63.5Z" fill="#152436"/>'+
      '<circle cx="35.5" cy="44" r="2.5" fill="#e0352f"/><circle cx="52.5" cy="44" r="2.5" fill="#e0352f"/>',
    sheriff:frame('#1c2d42')+
      '<circle cx="44" cy="44" r="24" fill="#111c2b" stroke="#8c6928" stroke-width="1.6"/>'+
      '<path d="m44 19 6.8 14.8 16.2 2-11.9 11.1 3.1 16.1L44 55.1 29.8 63l3.1-16.1L21 35.8l16.2-2Z" fill="#f0c765" stroke="#5e4110" stroke-width="2" stroke-linejoin="round"/>'+
      '<circle cx="44" cy="44" r="6.5" fill="#1c2d42" stroke="#fae3a2" stroke-width="1.5"/>',
    littlegirl:frame('#274570')+
      '<circle cx="24" cy="23" r="5.5" fill="#f5d97e"/><rect x="7" y="42" width="27" height="39" fill="#dfc9a6"/>'+
      '<circle cx="31" cy="55" r="7" fill="#f2d6bd" stroke="#241a14" stroke-width="1.6"/><circle cx="33" cy="54.5" r="1.5" fill="#1a1817"/>'+
      '<path d="M55 23 49 35l7 5-8 5 9 6-5 24h29V21l-12 9Z" fill="#101c2e"/>'
  };
  if(cards[id]) return `<svg class="symbol ${cls}" viewBox="0 0 88 88" aria-hidden="true">${cards[id]}</svg>`;
  const r=role(id);
  const teamBg={village:'#33536b',wolves:'#7d201d',solo:'#59356e',variable:'#2f5c56',office:'#594622'}[r?.team]||'#33485c';
  const glyph=esc(r?.icon||'✦');
  return `<svg class="symbol ${cls}" viewBox="0 0 88 88" aria-hidden="true">${frame(teamBg)}<circle cx="44" cy="44" r="22" fill="#0d131a59" stroke="#f0d59680" stroke-width="1.5"/><text x="44" y="52" text-anchor="middle" fill="#f5e6c4" font-size="${glyph.length>1?20:27}" font-family="Georgia,serif">${glyph}</text></svg>`;
}

function brandMark(){
  return reducedMotion.matches
    ? '<img class="brand-mark" src="brand-poster.webp" alt="">'
    : '<video class="brand-mark" src="brand-loop.mp4" poster="brand-poster.webp" autoplay muted loop playsinline preload="auto" disablepictureinpicture aria-hidden="true" tabindex="-1"></video>';
}
function frame(content){
  const stages=['players','cards','register','game'];let ix=stages.indexOf(data.stage);if(data.stage==='review')ix=2;if(data.stage==='names')ix=0;
  const nav=['La mesa','Las cartas','Quién es quién','La partida'].map((n,i)=>`<div class="nav-step ${ix===i?'active':ix>i?'done':''}" ${ix===i?'aria-current="step"':''}><span class="number">${ix>i?'✓':i+1}</span><span>${n}</span></div>`).join('');
  return `<div class="shell"><aside class="sidebar"><a class="brand" href="#" data-action="home">${brandMark()}<div><strong>LOBOS</strong><span>CUADERNO DEL NARRADOR</span></div></a><div class="side-line"></div><div class="side-title">Vuestra próxima partida</div><nav class="side-nav" aria-label="Preparación de la partida">${nav}</nav><div class="side-bottom"><button class="nav-link" data-action="catalog">◇ &nbsp; Biblioteca de personajes</button><button class="nav-link" data-action="help">? &nbsp; Cómo dirigir la partida</button><button class="nav-link" data-action="backup">↓ &nbsp; Guardar / recuperar</button><p>Una mesa. Una historia.<br>Tú pones la voz.</p></div></aside><div class="workspace"><header class="topbar"><div class="context"><span class="dot"></span>${data.stage==='game'?`Partida en curso · ${data.count} jugadores`:'Tu ayudante de mesa'}<span id="wake-status" class="wake-pill desktop-only" ${wakeActive?'':'hidden'}>Pantalla activa</span><span class="desktop-only">· ${storageError?'Guardado no disponible':'Guardado en este navegador'}</span></div><div class="top-actions"><button class="ghost desktop-only" data-action="catalog">Personajes</button><button class="ghost" data-action="menu" aria-label="Abrir ayuda y opciones">Ayuda</button><button class="ghost" data-action="lock" aria-label="Ocultar pantalla privada">◐ &nbsp; Ocultar</button></div></header><main id="main" tabindex="-1">${storageError?`<div class="notice error storage-warning" role="alert">${esc(storageError)} <button class="text-btn" data-action="export">Descargar copia</button></div>`:''}${loadError?`<div class="notice error" role="alert">${esc(loadError)} <button class="text-btn" data-action="backup">Recuperar copia</button> <button class="text-btn" data-action="dismiss-load">Empezar de nuevo</button></div>`:''}${content}</main><footer class="footer-note"><span>LOBOS · Ayuda independiente para Los Hombres Lobo de Castronegro</span><span>Vuestra mesa · Partida guardada en este navegador</span></footer></div></div>`;
}
function render(){
  const focused=document.activeElement;
  const ref=focused?.matches('button[data-action]')&&['seat','role-minus','role-plus','count-minus','count-plus','vote-mode','timer-reset'].includes(focused.dataset.action)?{...focused.dataset}:null;
  if(locked){syncWakeLock();$('#app').innerHTML=`<div class="veil"><div><img src="icon.svg" alt=""><p class="eyebrow">Solo para quien narra</p><h1>La aldea guarda<br>sus secretos.</h1><p>Esta pantalla contiene las identidades y decisiones de la partida. Coloca el dispositivo fuera de la vista del grupo.</p><button class="primary" data-action="unlock">Soy el narrador · continuar</button><p class="small" style="margin-top:20px">La partida sigue donde la dejaste.</p></div></div>`;return;}
  let content = view==='catalog'?catalogPage():data.stage==='players'?playersPage():data.stage==='names'?namesPage():data.stage==='cards'?cardsPage():data.stage==='register'?registerPage():data.stage==='review'?reviewPage():gamePage();
  $('#app').innerHTML=frame(content);
  updateTimerDisplay();
  syncWakeLock();
  if(ref){const target=[...document.querySelectorAll('button[data-action]')].find(b=>Object.entries(ref).every(([k,v])=>b.dataset[k]===v));if(target&&!target.disabled)target.focus({preventScroll:true});}
}
function playersPage(){return `<div class="intro-grid"><section><p class="eyebrow">01 / Preparar la mesa</p><h1>Esta noche,<br>tú llevas la historia.</h1><p class="lead">Lee el guion, anota las decisiones y deja que el cuaderno recuerde el resto.</p><details class="quick-guide"><summary>✦ ¿Primera vez narrando hoy? Guía rápida (20 s)</summary><ol><li><strong>Tú diriges, no recibes carta:</strong> mantén el móvil fuera de la vista del grupo. Si alguien se acerca, pulsa <strong>«◐ Ocultar»</strong> arriba a la derecha.</li><li><strong>Orden real de la mesa:</strong> escribe los nombres siguiendo el círculo en un único sentido (el último se sienta junto al n.º 1) y no cambiéis de sitio.</li><li><strong>Reparte las cartas físicas antes del paso 3:</strong> cada jugador mira la suya en secreto; después la app te dirá qué frase leer para anotar quién tiene cada personaje con los ojos cerrados.</li><li><strong>Lee solo la caja «◌ Lee en voz alta»:</strong> lo demás son notas privadas para ti. Al votar puedes resolver a mano alzada en un toque o voto a voto.</li></ol></details><label class="label" for="player-count">¿Cuántas personas van a jugar?</label><div class="player-counter"><button data-action="count-minus" aria-label="Un jugador menos" ${data.count<=8?'disabled':''}>−</button><input id="player-count" type="number" min="8" max="24" value="${data.count}" aria-describedby="count-help"><button data-action="count-plus" aria-label="Un jugador más" ${data.count>=24?'disabled':''}>+</button></div><input class="range" id="player-range" type="range" min="8" max="24" value="${data.count}" aria-label="Número de jugadores"><p id="count-help" class="count-caption">Sin contar al narrador · De 8 a 24 jugadores</p><p class="small muted">Sentaos en círculo, en orden del <strong>1 al <span id="last-seat">${data.count}</span></strong>.<br>En el siguiente paso pondrás un nombre a cada sitio.</p><div class="action-row"><button class="primary" data-action="to-names">Añadir los nombres <span class="arrow">→</span></button></div><div id="size-note" class="notice" ${data.count>18?'':'hidden'}>De 19 a 24 jugadores usamos una adaptación de mesa. El equilibrio del reparto es orientativo.</div></section></div><div class="below-intro"><div class="mini-step"><b>01</b><strong>Prepara la mesa</strong><p>Pon los nombres en círculo y elige el reparto.</p></div><div class="mini-step"><b>02</b><strong>Identifica a cada persona</strong><p>Con los ojos cerrados, identifica cada personaje.</p></div><div class="mini-step"><b>03</b><strong>Sigue el guion</strong><p>Una indicación y una decisión cada vez.</p></div></div>`;}
function card(r,catalog=false){const n=data.counts[r.id]||0;return `<article class="role-card ${n&&!catalog?'chosen':''} ${catalog?'catalog-card':''}"><div class="role-art ${r.id}">${art(r.id)}</div><div class="role-body"><span class="role-team">${esc(teamNames[r.team])}</span><h3>${esc(r.name)}</h3><p>${esc(r.summary)}</p>${catalog?`<span class="${r.supported||r.id==='sheriff'?'supported':'unsupported'}">${r.supported?'✓ Automatizado':r.id==='sheriff'?'✓ Cargo opcional':'Solo consulta · no seleccionable'}</span>`:''}</div><div class="role-bottom"><button class="info-btn" data-action="role-info" data-role="${r.id}" aria-label="Ver reglas de ${esc(r.name)}">Ver carta</button>${!catalog?`<div class="stepper"><button data-action="role-minus" data-role="${r.id}" aria-label="Quitar ${esc(r.name)}" ${n===0?'disabled':''}>−</button><span aria-live="polite">${n}</span><button data-action="role-plus" data-role="${r.id}" aria-label="Añadir ${esc(r.name)}" ${n>=r.max||countTotal()>=data.count?'disabled':''}>+</button></div>`:`<span class="small muted">${esc(r.expansion)}</span>`}</div></article>`;}
function cardsPage(){const errors=deckErrors();return `<div class="page-heading"><div><p class="eyebrow">02 / Elegir el reparto</p><h1>¿Quién vive en la aldea?</h1><p class="muted small">Prepara estas cartas físicas. El registro de personajes viene después.</p></div><span class="pill">${data.count} asientos</span></div><div class="toolbar"><button class="ghost" data-action="preset">Reparto inicial sugerido</button><button class="ghost" data-action="fill">Completar con aldeanos</button><button class="text-btn" data-action="clear-deck">Vaciar reparto</button></div><div class="deck-layout"><div class="card-grid">${supported.map(r=>card(r)).join('')}</div><aside class="deck-summary"><p class="eyebrow">Vuestra baraja</p><div class="total">${countTotal()} <small>/ ${data.count}</small></div><p class="small muted">cartas preparadas</p><div class="summary-lines">${supported.filter(r=>data.counts[r.id]).map(r=>`<div class="summary-line"><span>${esc(r.name)}</span><strong>${data.counts[r.id]}</strong></div>`).join('')}</div><label class="check-label"><input type="checkbox" id="mayor" ${data.mayor?'checked':''}><span>Elegir un alguacil<br><span class="small muted">Cargo extra: su voto vale doble.</span></span></label>${errors.map(e=>`<div class="notice ${countTotal()>data.count?'error':''}">${esc(e)}</div>`).join('')}${data.counts.whitewolf?'<p class="small muted">Albino: ataque extra en noches pares. Protección y curación se aplican al ataque de la manada.</p>':''}<button class="primary" data-action="start-register" ${errors.length?'disabled':''}>Registrar personajes →</button><button class="text-btn" data-action="edit-names">Revisar nombres y asientos</button><button class="text-btn" data-action="to-players">Volver al número de jugadores</button></aside></div><div class="notice">Esta versión guía 9 personajes y el cargo de alguacil. Las demás cartas se pueden consultar en la <button class="text-btn" data-action="catalog">biblioteca de 32 fichas</button>, pero no añadir a una partida.</div>`;}
function seatsGrid(eligible,sel=selected,all=true){const allSeats=all?Array.from({length:data.count},(_,i)=>i+1):eligible;return `<div class="seat-grid">${allSeats.map(n=>`<button class="seat ${sel.includes(n)?'selected':''}" data-action="seat" data-seat="${n}" aria-label="${esc(seatLabel(n))}" aria-pressed="${sel.includes(n)}" ${eligible.includes(n)?'':'disabled'}>${seatContent(n)}${!eligible.includes(n)?'<small>no disponible</small>':''}</button>`).join('')}</div>`;}
function registerPage(){const list=registerRoles(),r=list[data.registerIndex];if(!r){data.stage='review';save();return reviewPage();}const eligible=unassignedSeats();return `<section class="register-layout"><p class="eyebrow">03 / Primera identificación · ${data.registerIndex+1} de ${list.length}</p><div class="progress-track"><div style="width:${data.registerIndex/list.length*100}%"></div></div><div class="register-heading">${art(r.id)}<h1>${esc(r.name)}</h1></div>${data.registerIndex===0?'<div class="notice">Antes de empezar: reparte las cartas boca abajo y pide que cada persona mire la suya. No leas en voz alta los nombres que registres.</div>':''}<div class="script-box"><div class="script-label">◌ Lee en voz alta</div><p class="script-text">${data.registerIndex===0?'«Toda la aldea cierra los ojos. ': '«'}${r.id==='wolf'?'Los hombres lobo normales abren los ojos y levantan la mano. El Albino espera su propia llamada.':r.id==='whitewolf'?'El Hombre Lobo Albino abre los ojos y levanta la mano.':`El personaje ${esc(r.name)} abre los ojos y levanta la mano.`}»</p></div><p class="private-label">Solo para ti · no leer</p><p class="private-note">Marca ${data.counts[r.id]===1?'el nombre de esta persona':`los nombres de estas ${data.counts[r.id]} personas`}. Es una identificación: todavía no se usa ningún poder.</p><p class="small muted">Solo aparecen las personas que aún no tienen carta asignada. Para cambiar una carta guardada, usa «Corregir paso anterior».</p>${seatsGrid(eligible,selected,false)}<div class="selection-caption" aria-live="polite">${selected.length} de ${data.counts[r.id]} seleccionados${selected.length?' · '+seatsLabel(selected):''}</div><p class="small muted">Antes de continuar, lee: «${esc(r.name)}, vuelve a cerrar los ojos.»</p><div class="action-row"><button class="secondary" data-action="register-back">← Corregir paso anterior</button><button class="primary" data-action="register-next" ${selected.length!==data.counts[r.id]?'disabled':''}>Guardar y seguir →</button></div></section>`;}
function reviewPage(){return `<p class="eyebrow">03 / Comprobación privada</p><h1>Cada carta, en su sitio.</h1><p class="muted">Los asientos restantes son aldeanos. Comprueba que el reparto coincide con las cartas físicas.</p><p class="small muted">El registro termina aquí. Durante la partida volverás a elegir personas como objetivos de los poderes o de la votación; su carta seguirá siendo la misma.</p><div class="notice">Esta lista es solo para el narrador. Mantén los personajes en secreto.</div><div class="review-grid" style="margin-top:22px">${data.assignments.map((id,i)=>`<div class="review-seat"><strong class="seat-number">${i+1}</strong><div><span class="seat-name">${esc(seatName(i+1))}</span><small>${esc(role(id)?.name||'Sin registrar')}</small></div></div>`).join('')}</div><div class="action-row"><button class="secondary" data-action="correct-register">Corregir identificación</button><button class="primary" data-action="begin-game">Todo correcto · empezar →</button></div><p class="small muted" style="margin-top:22px">La app llamará ahora a los personajes en el orden de juego. Nadie usa su poder durante el registro anterior.</p>`;}
function catalogPage(){return `<div class="page-heading"><div><p class="eyebrow">La biblioteca</p><h1>Personajes de Castronegro</h1><p class="muted small">Base, Luna Nueva y Personajes · fichas de consulta con iconos propios.</p></div><button class="secondary" data-action="close-catalog">Volver a la partida</button></div><div class="toolbar"><input class="field" id="catalog-search" type="search" placeholder="Buscar personaje, albino, bruja…" aria-label="Buscar personaje"><select id="catalog-filter" aria-label="Filtrar biblioteca"><option value="all">Todos los personajes</option><option value="supported">Disponibles en la partida</option><option value="Base">Juego base</option><option value="Luna Nueva">Luna Nueva</option><option value="Personajes">Personajes</option></select></div><div class="card-grid" id="catalog-results">${ROLES.map(r=>card(r,true)).join('')}</div><p class="small muted" style="margin-top:24px">Las cartas marcadas «Solo consulta» no se automatizan todavía. Las profesiones de La Aldea y los eventos de Luna Nueva no están incluidos.</p><div class="inline-links">${SOURCES.map(s=>`<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title)} ↗</a>`).join('')}</div>`;}
function gamePage(){const g=data.game,st=currentStep(g),alive=g.players.filter(p=>p.alive);if(g.winner)return winnerPage();
  let control='';
  if(st.kind==='select') control=`<p class="private-label">${st.max>1?`Elige ${st.min===st.max?st.max:`hasta ${st.max}`} personas`:'Marca una decisión'}</p>${seatsGrid(st.eligible||[])}<div class="selection-caption" aria-live="polite">${selected.length?'Selección: '+seatsLabel(selected):st.min===0?'Sin selección: '+esc(st.optionalLabel||'no usar el poder'):'Selecciona una persona para continuar.'}</div>`;
  if(st.kind==='witch') control=`<div class="potions"><section class="potion"><h3>Curación</h3><p>${st.canHeal?(st.victim?`Víctima de la manada: ${esc(seatLabel(st.victim))}.`:'No hay víctima de la manada.'):'Poción gastada o sin víctima curable.'}</p><label class="check-label"><input id="heal" type="checkbox" ${heal?'checked':''} ${!st.canHeal?'disabled':''}><span>Usar la curación</span></label></section><section class="potion"><h3>Veneno</h3><p>${st.canPoison?'Disponible · una vez por partida':'Poción ya gastada'}</p><label for="poison" class="small">Decisión de la bruja</label><select id="poison" ${!st.canPoison?'disabled':''}><option value="">No usar veneno</option>${(st.eligible||alive.map(p=>p.seat)).map(n=>`<option value="${n}" ${String(n)===poison?'selected':''}>${esc(seatLabel(n))}</option>`).join('')}</select></section></div>`;
  const mayorAlive=Boolean(g.mayor&&g.players.find(p=>p.seat===g.mayor)?.alive);
  const loversAlive=g.lovers?.length===2&&g.lovers.every(n=>g.players.find(p=>p.seat===n)?.alive);
  if(st.kind==='vote') {
    const modeTabs=`<div class="vote-modes" role="tablist" aria-label="Modo de recuento"><button type="button" role="tab" aria-selected="${voteMode==='quick'&&!quickTie}" class="vote-mode-btn ${voteMode==='quick'&&!quickTie?'active':''}" data-action="vote-mode" data-mode="majority">⚡ Mayoría (1 toque)</button><button type="button" role="tab" aria-selected="${voteMode==='quick'&&quickTie}" class="vote-mode-btn ${voteMode==='quick'&&quickTie?'active':''}" data-action="vote-mode" data-mode="tie">⚖ Empate en cabeza</button><button type="button" role="tab" aria-selected="${voteMode==='detailed'}" class="vote-mode-btn ${voteMode==='detailed'?'active':''}" data-action="vote-mode" data-mode="detailed">📋 Voto a voto</button></div>`;
    if(voteMode==='quick') {
      const reminders=[mayorAlive?`★ El voto de ${esc(seatLabel(g.mayor))} (alguacil) cuenta doble en mesa.`:'',loversAlive?`♡ Privado: ${seatsLabel(g.lovers)} son pareja y no pueden votarse entre sí.`:''].filter(Boolean).join('<br>');
      control=`${modeTabs}<p class="small muted">${quickTie?'Toca a las <strong>2 o más personas</strong> que han empatado con más votos.':`Cuenta las manos en la mesa y toca directamente a la <strong>persona más votada</strong>.`}</p>${reminders?`<div class="notice" style="margin:12px 0 16px">${reminders}</div>`:''}${seatsGrid(st.eligible||[])}<div class="selection-caption" aria-live="polite">${quickTie?(selected.length>=2?'Empatan en cabeza: '+seatsLabel(selected):'Selecciona al menos 2 personas empatadas.'):(selected.length===1?'Mayoría contra: '+seatsLabel(selected):'Toca a la persona elegida por mayoría.')}</div>`;
    } else {
      control=`${modeTabs}<p class="small muted">Anota a quién señala cada persona. El cuaderno aplica el voto doble y resuelve los empates.</p><div class="votes">${st.voters.map(n=>`<div class="vote-item"><label for="vote-${n}">Vota ${esc(seatLabel(n))}${st.weights?.[n]===2?' · alguacil ×2':''}</label><select id="vote-${n}" data-voter="${n}"><option value="">Seleccionar…</option>${st.eligible.filter(t=>!(st.forbiddenTargets?.[n]||[]).includes(t)).map(t=>`<option value="${t}" ${votes[n]===t?'selected':''}>${esc(seatLabel(t))}</option>`).join('')}</select></div>`).join('')}</div><div class="vote-summary" id="vote-summary">${voteSummary(st)}</div>`;
    }
  }
  const can=st.kind==='select'?selected.length>=st.min&&selected.length<=st.max:st.kind==='vote'?(voteMode==='detailed'?st.voters.every(n=>votes[n]):quickTie?selected.length>=2:selected.length===1):true;
  const actionLabel=st.kind==='vote'?(voteMode==='quick'?(quickTie?(mayorAlive?'Pasar al desempate del alguacil':st.id==='revote'?'Confirmar segundo empate (nadie muere)':'Repetir votación por empate'):(selected.length===1?`Eliminar a ${seatName(selected[0])}`:'Confirmar mayoría')):'Resolver votación'):st.kind==='witch'?'Confirmar pociones':st.kind==='select'?'Confirmar decisión':'Hecho · continuar';
  return `<div class="game-layout"><section class="game-main"><div class="game-header"><div class="phase-orb">${g.phase==='night'?'☾':'☀'}</div><div><p class="eyebrow">${g.phase==='night'?'Noche':'Día'} ${g.phase==='night'?g.night:g.day||g.night}</p><div class="muted">${alive.length} personas vivas · ${g.players.length-alive.length} eliminadas</div></div></div><h1 class="game-title">${esc(st.title)}</h1><div class="script-box"><div class="script-label">◌ Lee en voz alta</div><p class="script-text">${esc(st.publicText)}</p></div><p class="private-label">Solo para ti · no leer</p>${st.actors?.length?`<p class="active-players">Actúa${st.actors.length===1?'':'n'}: ${seatsLabel(st.actors)}</p>`:''}<p class="private-note">${esc(st.privateText||'Comprueba que todos han seguido la indicación antes de avanzar.')}</p>${st.reveal?`<div class="notice ok"><strong>${esc(seatLabel(st.reveal.seat))}</strong> · <strong>${esc(role(st.reveal.role)?.name||st.reveal.role)}</strong><br><button class="text-btn" data-action="seer-view">Mostrar solo esta carta a la vidente →</button></div>`:''}${control}${st.id==='discussion'||st.id==='debate'?`<div class="timer"><output id="timer">${formatTime()}</output><button class="ghost" data-action="timer">${timerRunning?'Pausar':'3 min de debate'}</button><button class="text-btn" data-action="timer-reset">Reiniciar</button></div>`:''}<div class="action-row"><button class="secondary" data-action="undo" ${data.undo.length?'':'disabled'}>↶ Deshacer</button><button id="game-next" class="primary" data-action="game-next" ${can?'':'disabled'}>${esc(actionLabel)} →</button></div><p class="small muted" style="margin-top:16px">El siguiente paso aparece cuando confirmas. Puedes deshacer una decisión registrada por error.</p></section><aside class="table-panel"><p class="eyebrow">Tu mesa</p><h3>El círculo sigue aquí.</h3><div class="seat-grid">${g.players.map(p=>`<div class="seat ${p.alive?'':'dead'} ${(st.actors||[]).includes(p.seat)?'actor':''}" title="${esc(seatLabel(p.seat))} · ${p.alive?'vive':'eliminado'}">${seatContent(p.seat)}</div>`).join('')}</div><p class="small muted">Dorado: personaje activo.<br>Tachado: persona eliminada.</p><details><summary>Ver identidades y vínculos</summary>${g.players.map(p=>`<div class="role-row"><span>${esc(seatLabel(p.seat))} ${!p.alive?'†':''}</span><em>${esc(role(p.role)?.name)}${g.mayor===p.seat?' · ★':''}${g.lovers?.includes(p.seat)?' · ♡':''}</em></div>`).join('')}</details><details><summary>Historial de decisiones</summary>${g.log.slice(-25).reverse().map(e=>`<div class="log-item">${esc(typeof e==='string'?e:e.text)}</div>`).join('')||'<p>Todavía no hay decisiones.</p>'}</details><button class="text-btn" data-action="export">Descargar copia de la partida</button></aside></div>`;
}
function voteSummary(st){const tally={};for(const [n,t]of Object.entries(votes))tally[t]=(tally[t]||0)+(st.weights?.[n]||1);return `<span>${Object.keys(votes).length} / ${st.voters.length} votos</span>`+Object.entries(tally).sort((a,b)=>b[1]-a[1]).map(([n,c])=>`<span>${esc(seatLabel(Number(n)))}: ${c}</span>`).join('');}
function winnerPage(){const g=data.game;return `<section class="winner"><p class="eyebrow">La historia llega a su fin</p>${art(g.winner.team==='wolves'?'wolf':g.winner.team==='whitewolf'?'whitewolf':'villager')}<h1>${esc(g.winner.title)}</h1><div class="script-box"><p class="script-label">Lee en voz alta</p><p class="script-text">${esc(currentStep(g).publicText||g.winner.title)} Todos podéis mostrar vuestras cartas.</p></div><div class="review-grid">${g.players.map(p=>`<div class="review-seat"><strong class="seat-number">${p.seat}</strong><div><span class="seat-name">${esc(seatName(p.seat))}</span><small>${esc(role(p.role)?.name)} · ${p.alive?'Superviviente':'Eliminado'}</small></div></div>`).join('')}</div><div class="action-row"><button class="primary" data-action="new-game">Preparar otra partida</button><button class="secondary" data-action="undo" ${data.undo.length?'':'disabled'}>Corregir última decisión</button><button class="text-btn" data-action="export">Guardar esta partida</button></div></section>`;}

function modal(title,content,buttons=[]){const el=$('#modal');el.innerHTML=`<button class="close-modal" aria-label="Cerrar" data-action="close-modal">×</button><h2>${esc(title)}</h2>${content}<div class="action-row">${buttons.map(b=>`<button class="${b.primary?'primary':'secondary'}" data-action="${b.action}">${esc(b.label)}</button>`).join('')}</div>`;el.showModal();}
function closeModal(){const el=$('#modal');if(el.open)el.close();}
function help(){modal('Tú pones la voz.',`<p>1. Cuenta solo a los jugadores e introduce sus nombres en el orden del círculo. El último asiento está junto al primero.</p><p>2. Prepara y reparte las cartas físicas. Lee cada llamada de identificación y marca el nombre de quien tiene ese personaje. Mantened los sitios durante la partida.</p><p>3. Durante la partida, lee únicamente el bloque «Lee en voz alta». Registra las decisiones debajo: todo lo demás es privado. Al votar puedes resolver rápido a mano alzada (mayoría en un toque o empate) o anotar voto a voto.</p><p>El cuaderno recuerda las pociones, la protección, los enamorados, los vecinos del domador, el voto y las eliminaciones. Mantiene la pantalla activa mientras diriges y no usa micrófono, cámara ni voz automática.</p><p><strong>Ocultar</strong> tapa la pantalla. <strong>Deshacer</strong> revierte la última decisión; no puede borrar lo que ya se haya dicho en voz alta.</p><p>Guardado local en este navegador. La pantalla oculta evita miradas accidentales; no es una contraseña. No uses una pantalla compartida.</p><div class="inline-links">${SOURCES.map(s=>`<a target="_blank" rel="noopener noreferrer" href="${esc(s.url)}">${esc(s.title)}</a>`).join('')}</div>`,[{label:'Entendido',action:'close-modal',primary:true}]);}
function roleInfo(id){const r=role(id);const details={
  villager:'No actúa de noche. Durante el día debate y participa en la votación.',wolf:'Los lobos se reconocen y acuerdan una víctima viva. Si no llegan a un acuerdo, esa noche no hay víctima. Su objetivo es eliminar a los aldeanos; el empate numérico no finaliza la partida.',seer:'Cada noche señala a una persona viva y conoce su identidad. El resultado es privado: el narrador se lo muestra sin pronunciarlo.',witch:'Dispone de una curación para la víctima de la manada y de un veneno para otra elección. Cada poción se usa una vez. Puede usar ambas en la misma noche y curarse a sí misma.',hunter:'Al morir debe elegir a otra persona viva para eliminarla. El cuaderno resuelve después los vínculos y las acciones que esa muerte desencadene.',cupid:'Solo en la primera noche une a dos personas, incluido él mismo si quiere. Al morir una, muere la otra. No pueden votarse entre sí. Si son de bandos distintos deben quedar solos para ganar.',guard:'También llamado Salvador. Protege a una persona del ataque de la manada. Puede protegerse a sí mismo, pero no repetir objetivo en noches consecutivas. No evita el veneno.',bear:'Cada amanecer, si sigue vivo, su oso gruñe cuando al menos uno de sus dos vecinos vivos es lobo. El círculo une el último asiento con el primero; los eliminados se saltan.',whitewolf:'También conocido como Lobo Blanco. Participa con la manada y, desde la noche 2, en noches pares puede eliminar a otro lobo. Solo gana si es el último superviviente. En esta versión no se combina con Cupido; su ataque extra no recibe la protección ni la curación de la víctima de la manada.',sheriff:'Es un cargo que se añade a la carta de personaje. Actívalo con «Elegir un alguacil», sin ocupar una carta del reparto. Su voto cuenta doble, decide los empates y designa sucesor al morir.'};modal(r.name,`<div class="role-art ${r.id}">${art(r.id)}</div><p>${esc(details[id]||r.summary)}</p><p class="${r.supported||id==='sheriff'?'supported':'unsupported'}">${r.supported?'✓ Este personaje tiene su flujo automatizado.':id==='sheriff'?'✓ Disponible como cargo opcional en el reparto.':'Solo consulta. Esta versión no automatiza este personaje.'}</p><p class="small">${esc(r.expansion)} · ${esc(teamNames[r.team])}</p><p><a href="${esc(SOURCES.find(s=>s.title.includes(r.expansion==='Base'?'base':r.expansion))?.url||SOURCES[0].url)}" target="_blank" rel="noopener noreferrer">Consultar reglamento oficial ↗</a></p>`,[{label:'Volver',action:'close-modal',primary:true}]);}
function backup(){modal('Guardar y recuperar',`<p>La partida se guarda automáticamente en este navegador. Una copia permite continuar si cambias de dispositivo o borras los datos del navegador.</p><p>El archivo contiene <strong>los nombres, todas las identidades y decisiones</strong>. Guárdalo solo para el narrador.</p><input id="import-file" type="file" accept=".json,application/json" hidden>`,[{label:'Descargar copia',action:'export',primary:true},{label:'Importar una copia',action:'import'}]);}
function exportSave(){const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=`LOBOS-${new Date().toISOString().slice(0,10)}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);toast('Copia descargada. Contiene las identidades secretas.');}
function setCount(n){const count=Math.min(24,Math.max(8,Math.round(Number(n)||8)));if(count!==data.count){data.names=Array.from({length:count},(_,i)=>data.names[i]||'');data.seatingConfirmed=false;data.assignments=[];data.game=null;data.undo=[];data.registerIndex=0;}data.count=count;data.counts=defaultCounts(count);data.resumeStage=null;}
function changeCount(n){setCount(n);save();render();}
function actGame(){const st=currentStep(data.game);let action={};if(st.kind==='select')action={targets:[...selected]};if(st.kind==='witch')action={heal,poison:poison?Number(poison):null};if(st.kind==='vote')action=voteMode==='detailed'?{votes}:{quickTargets:[...selected]};try{const next=applyAction(data.game,action);data.undo.push(data.game);if(data.undo.length>50)data.undo.shift();data.game=next;stopTimer();timerSeconds=180;resetInput();save();render();window.scrollTo(0,0);}catch(e){toast(e.message);}}
function formatTime(){return `${Math.floor(timerSeconds/60)}:${String(timerSeconds%60).padStart(2,'0')}`;}
function updateTimerDisplay(){if($('#timer'))$('#timer').textContent=formatTime();}
function filterCatalog(){const q=$('#catalog-search').value.toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g,'');const filter=$('#catalog-filter').value;const list=ROLES.filter(r=>(filter==='all'||filter==='supported'&&(r.supported||r.id==='sheriff')||filter===r.expansion)&&`${r.name} ${r.summary}`.toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g,'').includes(q));$('#catalog-results').innerHTML=list.map(r=>card(r,true)).join('')||'<p class="empty">No hay personajes con ese nombre.</p>';}

document.addEventListener('click',e=>{const b=e.target.closest('[data-action]');if(!b||b.disabled)return;const a=b.dataset.action;e.preventDefault();
  if(a==='to-names'||a==='edit-names'){data.resumeStage='cards';changeStage('names');}
  else if(a==='names-next')finishNames();
  else if(a==='names-back'){data.resumeStage=null;changeStage('players');}
  else if(a==='to-players'){data.resumeStage=null;changeStage('players');}
  else if(a==='count-minus')changeCount(data.count-1);
  else if(a==='count-plus')changeCount(data.count+1);
  else if(a==='role-plus'||a==='role-minus'){const r=role(b.dataset.role);data.counts[r.id]=Math.max(0,Math.min(r.max,data.counts[r.id]+(a==='role-plus'?1:-1)));save();render();}
  else if(a==='preset'){data.counts=defaultCounts(data.count);save();render();toast('Reparto sugerido cargado. Puedes cambiarlo.');}
  else if(a==='fill'){data.counts.villager=Math.max(0,data.count-data.counts.wolf-Object.entries(data.counts).filter(([id])=>!['villager','wolf'].includes(id)).reduce((n,[,v])=>n+v,0));save();render();}
  else if(a==='clear-deck'){data.counts=Object.fromEntries(supported.map(r=>[r.id,0]));save();render();}
  else if(a==='start-register'){if(deckErrors().length)return;if(rosterProblem(data.names)||!data.seatingConfirmed){data.resumeStage='cards';changeStage('names');return;}data.assignments=Array(data.count).fill(null);data.registerIndex=0;changeStage('register');}
  else if(a==='vote-mode'){const m=b.dataset.mode;if(m==='detailed'){voteMode='detailed';quickTie=false;selected=[];}else if(m==='tie'){voteMode='quick';quickTie=true;}else{voteMode='quick';quickTie=false;if(selected.length>1)selected=selected.slice(0,1);}render();}
  else if(a==='seat'){const n=Number(b.dataset.seat);if(data.stage==='register'&&!unassignedSeats().includes(n)){toast('Esta persona ya tiene carta asignada. Elige a otra persona disponible.');return;}const stNow=data.stage==='game'?currentStep(data.game):null;const max=data.stage==='register'?data.counts[registerRoles()[data.registerIndex].id]:(stNow.kind==='vote'?(quickTie?stNow.eligible.length:1):stNow.max);if(selected.includes(n))selected=selected.filter(x=>x!==n);else if(max===1)selected=[n];else if(selected.length<max)selected.push(n);else toast(`Selecciona como máximo ${max} personas.`);render();}
  else if(a==='register-next')saveRegistration();
  else if(a==='register-back'){if(data.registerIndex===0){changeStage('cards');return;}data.registerIndex--;const id=registerRoles()[data.registerIndex].id;data.assignments=data.assignments.map(r=>r===id?null:r);resetInput();save();render();}
  else if(a==='correct-register'){modal('Repetir la identificación', '<p>Volverás a registrar qué carta tiene cada asiento. El reparto elegido se mantiene.</p>',[{label:'Cancelar',action:'close-modal'},{label:'Repetir registro',action:'reset-register',primary:true}]);}
  else if(a==='reset-register'){closeModal();data.assignments=Array(data.count).fill(null);data.registerIndex=0;changeStage('register');}
  else if(a==='begin-game'){try{validateSave(data);data.game=createGame(data.assignments,{mayorEnabled:data.mayor,names:data.names});data.undo=[];changeStage('game');}catch(e){toast(e.message);}}
  else if(a==='game-next')actGame();
  else if(a==='undo'){if(!data.undo.length)return;data.game=data.undo.pop();stopTimer();timerSeconds=180;resetInput();save();render();toast('Última decisión deshecha. Revisa el guion antes de leer.');}
  else if(a==='catalog'){view='catalog';render();window.scrollTo(0,0);}
  else if(a==='close-catalog'){view='';render();}
  else if(a==='role-info')roleInfo(b.dataset.role);
  else if(a==='seer-view'){const reveal=currentStep(data.game).reveal;if(reveal){const r=role(reveal.role);view='seer-private';$('#app').innerHTML=`<div class="veil seer-private"><div><p class="eyebrow">Respuesta para la vidente</p><p class="label">${esc(seatLabel(reveal.seat))}</p>${art(r.id)}<h1>${esc(r.name)}</h1><p>Memoriza la carta y devuelve el dispositivo al narrador.</p><button class="primary" data-action="seer-close">Ocultar carta y devolver</button></div></div>`;}}
  else if(a==='seer-close'){view='';locked=true;render();}
  else if(a==='help')help();
  else if(a==='menu')modal('Tu cuaderno', '<p>Las decisiones y las identidades están guardadas en este navegador.</p>',[{label:'Cómo dirigir',action:'menu-help',primary:true},{label:'Personajes',action:'menu-catalog'},{label:'Guardar / recuperar',action:'menu-backup'},{label:'Nueva partida',action:'new-game'}]);
  else if(a==='menu-help'){closeModal();help();}
  else if(a==='menu-catalog'){closeModal();view='catalog';render();}
  else if(a==='menu-backup'){closeModal();backup();}
  else if(a==='backup')backup();
  else if(a==='export')exportSave();
  else if(a==='import')$('#import-file').click();
  else if(a==='lock'){closeModal();locked=true;render();}
  else if(a==='unlock'){locked=false;render();}
  else if(a==='close-modal')closeModal();
  else if(a==='home'){view='';render();}
  else if(a==='new-game') {closeModal();modal('Preparar otra partida', '<p>La partida actual dejará de ser el guardado activo. Descarga una copia si quieres conservarla.</p>',[{label:'Descargar copia',action:'export'},{label:'Cancelar',action:'close-modal'},{label:'Nueva partida',action:'confirm-new',primary:true}]);}
  else if(a==='confirm-new'){closeModal();stopTimer();data=fresh();view='';resetInput();loadError='';save();render();}
  else if(a==='dismiss-load'){modal('Usar una partida nueva','<p>Se sustituirá el guardado que no se pudo recuperar.</p>',[{label:'Cancelar',action:'close-modal'},{label:'Crear nueva partida',action:'confirm-new',primary:true}]);}
  else if(a==='timer'){if(timerRunning){stopTimer();b.textContent='Continuar';}else{if(timerSeconds===0)timerSeconds=180;timerRunning=true;b.textContent='Pausar';timerId=setInterval(()=>{timerSeconds=Math.max(0,timerSeconds-1);updateTimerDisplay();if(!timerSeconds){stopTimer();const tb=$('[data-action="timer"]');if(tb)tb.textContent='3 min de debate';toast('Han terminado los 3 minutos. Podéis pasar a votar.');}},1000);}}
  else if(a==='timer-reset'){stopTimer();timerSeconds=180;render();}
});
document.addEventListener('change',async e=>{const el=e.target;if(el.id==='player-count'){setCount(el.value);el.value=data.count;$('#player-range').value=data.count;$('#last-seat').textContent=data.count;$('#size-note').hidden=data.count<=18;$('[data-action="count-minus"]').disabled=data.count<=8;$('[data-action="count-plus"]').disabled=data.count>=24;save();}else if(el.id==='player-range')changeCount(el.value);else if(el.id==='seating-confirm'){data.seatingConfirmed=el.checked;save();updateNamesForm();}else if(el.id==='mayor'){data.mayor=el.checked;save();}else if(el.id==='heal')heal=el.checked;else if(el.id==='poison')poison=el.value;else if(el.dataset.voter){if(el.value)votes[el.dataset.voter]=Number(el.value);else delete votes[el.dataset.voter];const st=currentStep(data.game);$('#vote-summary').innerHTML=voteSummary(st);$('#game-next').disabled=!st.voters.every(n=>votes[n]);}else if(el.id==='catalog-filter')filterCatalog();else if(el.id==='import-file'){const file=el.files[0];if(!file)return;try{if(file.size>20000000)throw Error('La copia es demasiado grande.');const imported=validateSave(JSON.parse(await file.text()));closeModal();window._pendingLobosImport=imported;modal('Recuperar esta partida',`<p>${imported.count} jugadores. Se sustituirá el guardado activo por esta copia.</p>`,[{label:'Cancelar',action:'close-modal'},{label:'Recuperar',action:'confirm-import',primary:true}]);}catch(err){toast(err.message||'No se ha podido abrir la copia.');}}});
document.addEventListener('click',e=>{if(e.target.closest('[data-action="confirm-import"]')){closeModal();stopTimer();data=window._pendingLobosImport;delete window._pendingLobosImport;loadError='';view='';resetInput();save();locked=['names','register','review','game'].includes(data.stage);render();toast('Partida recuperada.');}});
document.addEventListener('input',e=>{if(e.target.id==='catalog-search')filterCatalog();else if(e.target.dataset.nameIndex!==undefined){data.names[Number(e.target.dataset.nameIndex)]=e.target.value;data.seatingConfirmed=false;save();updateNamesForm();}});
document.addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.dataset.nameIndex!==undefined){e.preventDefault();const next=Number(e.target.dataset.nameIndex)+2;($(`#name-${next}`)||$('#seating-confirm')).focus();}if(e.key==='Escape'&&!$('#modal').open&&!locked&&['names','register','review','game'].includes(data.stage)){locked=true;render();}});
document.addEventListener('visibilitychange',()=>{if(document.hidden&&['names','register','review','game'].includes(data.stage)){closeModal();locked=true;render();}else{syncWakeLock();}});
window.addEventListener('pagehide',save);
reducedMotion.addEventListener('change',()=>{
  const mark=$('.brand-mark');
  if(!mark)return;
  if(mark.tagName==='VIDEO')mark.pause();
  mark.outerHTML=brandMark();
});
if('serviceWorker' in navigator && location.protocol==='https:'){
  let refreshing=false;
  const hadController=Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange',()=>{
    if(hadController && !refreshing){refreshing=true;location.reload();}
  });
  navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).then(r=>r.update()).catch(()=>{});
}
render();
