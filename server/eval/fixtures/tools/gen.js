const fs = require('fs');
const path = require('path');
const {P, NEUTRAL, NEON, ACHROMATIC, OUTER, MID, wardrobes} = require('./wardrobes');
const OUT = path.join(__dirname, '..');

// ---------- scenarios ----------
const wx = (t, f, d, p, w) => ({temperature_f:t, feels_like_f:f, description:d, precipitation:p, wind_mph:w});
const scenarios = [
 {id:'s01', occasion:'casual', weather:wx(92,96,'sunny and hot','none',5)},
 {id:'s02', occasion:'business', weather:wx(88,93,'clear and hot','none',6)},
 {id:'s03', occasion:'athletic', weather:wx(86,90,'sunny and humid','none',4)},
 {id:'s04', occasion:'date', weather:wx(90,94,'hot evening','none',3)},
 {id:'s05', occasion:'casual', weather:wx(70,70,'partly cloudy','none',7)},
 {id:'s06', occasion:'smart_casual', weather:wx(68,67,'mild and clear','none',8)},
 {id:'s07', occasion:'business', weather:wx(64,62,'overcast','none',9)},
 {id:'s08', occasion:'party', weather:wx(62,60,'cool clear evening','none',5)},
 {id:'s09', occasion:'casual', weather:wx(35,28,'cold and windy','none',15)},
 {id:'s10', occasion:'business', weather:wx(38,31,'cold and cloudy','none',12)},
 {id:'s11', occasion:'formal', weather:wx(33,25,'freezing night','none',10)},
 {id:'s12', occasion:'date', weather:wx(40,34,'cold clear evening','none',8)},
 {id:'s13', occasion:'business', weather:wx(52,49,'moderate rain','rain',11)},
 {id:'s14', occasion:'casual', weather:wx(48,43,'steady rain','rain',14)},
 {id:'s15', occasion:'smart_casual', weather:wx(58,56,'light rain','rain',8)},
 {id:'s16', occasion:'casual', weather:wx(28,19,'light snow','snow',10)},
 {id:'s17', occasion:'party', weather:wx(31,24,'snow showers','snow',9)},
 {id:'s18', occasion:'athletic', weather:wx(65,65,'mild and dry','none',5)},
 {id:'s19', occasion:'formal', weather:null},
 {id:'s20', occasion:'casual', weather:null}
];
const scById = Object.fromEntries(scenarios.map(s=>[s.id,s]));

// ---------- color helpers ----------
function hsl(hex){
  const r=parseInt(hex.slice(1,3),16)/255,g=parseInt(hex.slice(3,5),16)/255,b=parseInt(hex.slice(5,7),16)/255;
  const mx=Math.max(r,g,b),mn=Math.min(r,g,b),l=(mx+mn)/2; let h=0,s=0;
  if(mx!==mn){const d=mx-mn; s=l>0.5?d/(2-mx-mn):d/(mx+mn);
    if(mx===r)h=((g-b)/d+(g<b?6:0)); else if(mx===g)h=(b-r)/d+2; else h=(r-g)/d+4; h*=60;}
  return {h,s,l};
}
const hdiff=(a,b)=>{const d=Math.abs(a-b)%360;return d>180?360-d:d;};

const OCC_RANGE = {athletic:[1,2],casual:[2,5],smart_casual:[4,7],date:[4,8],party:[4,8],business:[6,9],formal:[8,10]};
const BOLD = new Set(['striped','plaid','graphic','floral','other']);
const HEAVY_MAT = new Set(['down','fleece']);

// ---------- grader: implements LABELING_RULES.md ----------
function grade(parts, sc){
  // parts: {top,bottom,outerwear?,footwear} (item objects)
  const its = [parts.top, parts.bottom, parts.footwear].concat(parts.outerwear?[parts.outerwear]:[]);
  let cap = 3, zero = false; const rules = new Set(); const notes = [];
  const capTo = (n, rule, note) => { if(n<cap) cap=n; rules.add(rule); notes.push(note); };
  const hard = (rule, note) => { zero=true; rules.add(rule); notes.push(note); };

  // formality
  const fs = its.map(i=>i._t.f); const mean = fs.reduce((a,b)=>a+b,0)/fs.length;
  const spread = Math.max(...fs)-Math.min(...fs);
  const [lo,hi] = OCC_RANGE[sc.occasion];
  const d = mean<lo? lo-mean : mean>hi? mean-hi : 0;
  if(d===0){ rules.add('R6');
    if(sc.occasion!=='athletic' && (mean<lo+0.5 || mean>hi-0.5)) capTo(2,'R6',`formality ${mean.toFixed(1)} sits at the edge of ${sc.occasion} range ${lo}-${hi}`);
    else notes.push(`formality ${mean.toFixed(1)} fits ${sc.occasion}`); }
  else if(d>1.5) hard('R6', `formality ${mean.toFixed(1)} far from ${sc.occasion} range ${lo}-${hi}`);
  else if(d>0.75) capTo(1,'R6',`formality ${mean.toFixed(1)} off for ${sc.occasion} (${lo}-${hi})`);
  else capTo(2,'R6',`formality ${mean.toFixed(1)} slightly off for ${sc.occasion} (${lo}-${hi})`);
  if(spread>=5) hard('R5',`formality spread ${spread} between pieces`);
  else if(spread===4) capTo(1,'R5',`formality spread ${spread} between pieces`);
  else if(spread===3) capTo(2,'R5',`formality spread ${spread} between pieces`);

  // color
  const nonN = its.filter(i=>!i._t.neutral);
  let harmonious=false, clash=false;
  for(let a=0;a<its.length;a++) for(let b=a+1;b<its.length;b++){
    const A=its[a],B=its[b];
    if(A._t.neutral||B._t.neutral) continue;
    const ha=hsl(A.color_primary), hb=hsl(B.color_primary); const dh=hdiff(ha.h,hb.h);
    if(dh<=40||dh>=150){ harmonious=true; continue; }
    const sat=(h)=>h.s>=0.45 && h.l<=0.8;
    if((A._t.neon||B._t.neon) || (sat(ha)&&sat(hb))) clash=true;
  }
  if(clash) capTo(1,'R3','competing saturated colors clash');
  if(nonN.length===0) { rules.add('R1'); notes.push('neutral palette'); }
  else if(!clash && nonN.length>=1){
    if(nonN.length===1) { rules.add('R1'); notes.push('single color accent on neutrals'); }
    else if(harmonious){ rules.add('R2'); notes.push('harmonious color pairing'); }
  }
  const neonIt = its.find(i=>i._t.neon);
  if(neonIt && !clash && !['athletic','party'].includes(sc.occasion)) capTo(2,'R3',`neon ${neonIt.name} is hard to wear outside athletic/party`);
  // monochrome
  { const A=parts.top,B=parts.bottom; const ha=hsl(A.color_primary),hb=hsl(B.color_primary);
    const ld=Math.abs(ha.l-hb.l);
    const same=A._t.ck===B._t.ck;
    const bothN=!A._t.neutral&&!B._t.neutral&&hdiff(ha.h,hb.h)<=15;
    const ach=ACHROMATIC.has(A._t.ck)&&ACHROMATIC.has(B._t.ck);
    if(ld<0.08 && (same||bothN||ach)) capTo(2,'R4','top and bottom nearly the same shade, no lightness contrast');
  }

  // weather
  const wth = sc.weather;
  if(wth){
    const t = wth.feels_like_f ?? wth.temperature_f;
    const outer = parts.outerwear;
    const sub = x=>x.subcategory;
    if(t<60){
      for(const i of its){ if(['shorts','sandals','tank_tops'].includes(sub(i))) hard('R8',`${i.name} too light for ${t}F`); }
      if(parts.top.subcategory==='tank_tops') {}
    }
    const heavy = i => i._t.w>=4 || HEAVY_MAT.has(i.material) || (i._t.w>=3 && ['wool','cashmere'].includes(i.material));
    if(t>=80){
      for(const i of its) if(heavy(i)) hard('R7',`${i.name} too heavy for ${t}F`);
      if(outer) capTo(1,'R7',`outer layer unnecessary at ${t}F`);
    } else if(t>=72){
      for(const i of its) if(i._t.w>=4) capTo(2,'R7',`${i.name} very warm for ${t}F`);
    }
    const isCoatJacket = outer && ['coats','jackets'].includes(outer.subcategory);
    if(t<50){
      if(!isCoatJacket){
        if(t<35) hard('R9',`no coat/jacket at ${t}F`); else capTo(1,'R9',`no coat/jacket at ${t}F`);
      } else rules.add('R9');
      if(t<40 && isCoatJacket && outer._t.w<4) capTo(2,'R9',`${outer.name} not warm enough for ${t}F`);
    }
    if(wth.precipitation!=='none'){
      const wet = wth.precipitation;
      const bad = its.filter(i=>['suede','canvas'].includes(i.material));
      for(const i of bad) capTo(1,'R10',`${i.material} ${i.name} in ${wet}`);
      if(t<70){
        if(!outer) capTo(2,'R10',`no outer layer in ${wet}`);
        else if(!(outer._t.pr.includes('waterproof')||outer._t.pr.includes('water_resistant'))) capTo(2,'R10',`${outer.name} is not water-resistant`);
        else { rules.add('R10'); notes.push(`${outer.name} suits ${wet}`); }
      }
      if(wet==='snow'){
        if(parts.footwear.subcategory!=='boots') capTo(1,'R10',`${parts.footwear.name} is not boots for snow`);
        else notes.push('boots for snow');
        if(outer && !outer._t.pr.includes('waterproof') && !outer._t.pr.includes('water_resistant')) {}
      }
    }
  }

  // patterns
  const bold = its.filter(i=>BOLD.has(i._t.pattern));
  if(bold.length>=2){
    const kinds=new Set(bold.map(i=>i._t.pattern));
    if(kinds.size>=2) capTo(1,'R11',`two different bold patterns (${[...kinds].join(' + ')})`);
    else capTo(2,'R11',`two ${[...kinds][0]} pieces together`);
  }

  // occasion hard rules
  if(['business','formal'].includes(sc.occasion)){
    for(const i of its){
      const ath = (i.occasion.includes('athletic') && !i.occasion.includes('casual') && !i.occasion.includes('business')) || ['tank_tops','leggings'].includes(i.subcategory);
      if(ath) hard('R12',`athletic piece ${i.name} for ${sc.occasion}`);
      else if(i.subcategory==='shorts') hard('R12',`shorts for ${sc.occasion}`);
    }
  }

  // freshness
  let g = zero?0:cap;
  const fresh = its.filter(i=>i.last_worn_days_ago!==null && i.last_worn_days_ago<=1);
  let freshApplied=false;
  if(fresh.length && g>=2){ g = g===3?2:g===2?1:g; freshApplied=true; rules.add('R13'); notes.push(`${fresh[0].name} worn ${fresh[0].last_worn_days_ago}d ago`); }
  return {grade:g, rules:[...rules].sort((a,b)=>parseInt(a.slice(1))-parseInt(b.slice(1))), notes, harmonious:harmonious&&!clash&&nonN.length>=2, allNeutral:nonN.length===0, freshApplied, hasOuter:!!parts.outerwear};
}

// ---------- RNG ----------
function rng(seed){return ()=>{seed|=0;seed=seed+0x6D2B79F5|0;let t=Math.imul(seed^seed>>>15,1|seed);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;};}

// ---------- pool selection ----------
const POOLS = {
 w1:['s01','s06','s09','s13','s16','s19'],
 w2:['s02','s07','s10','s11','s15','s20'],
 w3:['s03','s06','s09','s14','s17','s18'],
 w4:['s01','s04','s08','s12','s13','s16'],
 w5:['s02','s06','s11','s14','s17','s20']
};

function buildPool(wid, sid){
  const wd = wardrobes[wid]; const sc = scById[sid];
  const items = wd.items;
  const tops = items.filter(i=>i.category==='tops' || (i.category==='outerwear'&&MID.has(i.subcategory)));
  const bottoms = items.filter(i=>i.category==='bottoms');
  const foot = items.filter(i=>i.category==='footwear');
  const outers = items.filter(i=>i.category==='outerwear'&&OUTER.has(i.subcategory));
  const all=[];
  for(const t of tops) for(const b of bottoms) for(const f of foot) for(const o of [null,...outers]){
    const parts={top:t,bottom:b,footwear:f}; if(o) parts.outerwear=o;
    const r=grade(parts,sc); all.push({parts,...r});
  }
  const key=c=>[c.parts.top.id,c.parts.bottom.id,c.parts.outerwear?.id||'-',c.parts.footwear.id].join('|');
  const R = rng(wid.charCodeAt(1)*1000+parseInt(sid.slice(1)));
  const picked=[]; const keys=new Set(); const usage={};
  const use=c=>{for(const i of Object.values(c.parts)) usage[i.id]=(usage[i.id]||0)+1;};
  const cost=c=>Object.values(c.parts).reduce((a,i)=>a+(usage[i.id]||0),0)+R()*1.5;
  const add=c=>{ if(!c||keys.has(key(c)))return false; keys.add(key(c)); picked.push(c); use(c); return true; };
  const pickFrom=(arr)=>{ const pool=arr.filter(c=>!keys.has(key(c))); if(!pool.length)return null; pool.sort((a,b)=>cost(a)-cost(b)); return pool[0]; };
  const byG=g=>all.filter(c=>c.grade===g);
  const tag=new Map(); // key -> kind for stats

  // 1 fresh-demoted
  add(pickFrom(all.filter(c=>c.freshApplied && c.grade>=1)));
  // 2 harmonious colorful good, all-neutral good
  add(pickFrom(all.filter(c=>c.harmonious && c.grade>=2)));
  add(pickFrom(all.filter(c=>c.allNeutral && c.grade>=2)));
  // 3 anchors + near-miss neighbors
  const top3 = byG(3).length?byG(3):byG(2);
  for(let k=0;k<2;k++){
    const a = pickFrom(top3); if(!a) break; add(a);
    // neighbors: single-slot swaps
    const nb = all.filter(c=>{
      let diff=0; for(const s of ['top','bottom','outerwear','footwear']){ if((c.parts[s]?.id||null)!==(a.parts[s]?.id||null)) diff++; }
      return diff===1 && c.grade<=a.grade-2;
    });
    for(let j=0;j<2;j++) add(pickFrom(nb));
  }
  // 4 outer/no-outer balance for weather-sensitive pools
  const wsens = sc.weather && (sc.weather.feels_like_f<55 || sc.weather.precipitation!=='none');
  if(wsens){
    for(let n=0;n<2;n++) add(pickFrom(all.filter(c=>c.hasOuter && c.grade>=2)));
    for(let n=0;n<2;n++) add(pickFrom(all.filter(c=>!c.hasOuter && c.grade<=1)));
    add(pickFrom(all.filter(c=>!c.hasOuter && c.grade>=1)));
  }
  // 5 quotas
  const quota={3:3,2:3,1:3,0:3};
  const have=g=>picked.filter(c=>c.grade===g).length;
  for(const g of [0,2,3,1]) while(have(g)<quota[g] && picked.length<12){ if(!add(pickFrom(byG(g)))) break; }
  for(const g of [2,1,0,3]) while(picked.length<12){ if(!add(pickFrom(byG(g)))) break; }
  // order: shuffle deterministic
  picked.sort((a,b)=>R()-0.5);
  return {sc, picked, wd, total:all.length, avail:[0,1,2,3].map(g=>byG(g).length)};
}

function itemsObj(p){ const o={top:p.top.id,bottom:p.bottom.id}; if(p.outerwear)o.outerwear=p.outerwear.id; o.footwear=p.footwear.id; return o; }
function noteFor(c){
  const p=c.parts; const nm=[p.top.name,p.bottom.name,p.outerwear?.name,p.footwear.name].filter(Boolean).join(' / ');
  const seen=[...new Set(c.notes)];
  return `${nm}: ${seen.join('; ')}`.replace(/\.$/,'');
}

const pools=[]; const stats={};
for(const [wid,sids] of Object.entries(POOLS)){
  const sorted=[...sids].sort();
  sorted.forEach((sid,idx)=>{
    const bp=buildPool(wid,sid);
    const split=(idx===1||idx===4)?'tune':'holdout';
    const dist=[0,1,2,3].map(g=>bp.picked.filter(c=>c.grade===g).length);
    stats[`${wid}-${sid}`]={n:bp.picked.length,dist,avail:bp.avail,outer:bp.picked.filter(c=>c.hasOuter).length};
    pools.push({pool_id:`${wid}-${sid}`,wardrobe:wid,scenario:sid,split,candidates:bp.picked.map(c=>({items:itemsObj(c.parts),grade:c.grade,rules:c.rules,note:noteFor(c)}))});
  });
}

// ---------- write ----------
fs.mkdirSync(path.join(OUT,'wardrobes'),{recursive:true});
for(const [wid,wd] of Object.entries(wardrobes)){
  const clean={id:wd.id,description:wd.description,items:wd.items.map(({_t,...rest})=>rest)};
  fs.writeFileSync(path.join(OUT,'wardrobes',wid+'.json'),JSON.stringify(clean,null,2)+'\n');
}
fs.writeFileSync(path.join(OUT,'scenarios.json'),JSON.stringify(scenarios,null,2)+'\n');
fs.writeFileSync(path.join(OUT,'golden.json'),JSON.stringify({pools},null,2)+'\n');
console.log(JSON.stringify(stats));
for(const [wid,wd] of Object.entries(wardrobes)){const u=wd.items.filter(i=>!i.ai_analyzed).length;console.log(wid,wd.items.length,'unanalyzed',u,(u/wd.items.length*100).toFixed(0)+'%');}
