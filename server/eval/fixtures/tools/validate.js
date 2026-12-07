const fs=require('fs');const D=require('path').join(__dirname,'..')+'/';
const W={};for(const w of ['w1','w2','w3','w4','w5'])W[w]=JSON.parse(fs.readFileSync(D+`wardrobes/${w}.json`));
const sc=JSON.parse(fs.readFileSync(D+'scenarios.json'));const g=JSON.parse(fs.readFileSync(D+'golden.json'));
const err=[];const e=m=>err.push(m);
if(sc.length!==20)e('scenarios !=20');
const MID=['hoodies','sweaters','cardigans','sweatshirts'],OUT=['coats','jackets','blazers'];
const enums={outerwear:['coats','jackets','blazers','hoodies','sweaters','cardigans'],tops:['tee_shirts','button_ups','polo_shirts','tank_tops','sweatshirts','blouses'],bottoms:['jeans','pants','shorts','skirts','leggings','dress_pants'],footwear:['sneakers','dress_shoes','boots','sandals','heels','flats'],accessories:['belts','hats','bags','jewelry','scarves','watches']};
for(const [id,w] of Object.entries(W)){const ids=new Set();let un=0;const cats={};
 for(const i of w.items){if(ids.has(i.id))e('dup '+i.id);ids.add(i.id);if(!i.id.startsWith(id+'-'))e('prefix '+i.id);
  if(!enums[i.category]?.includes(i.subcategory))e('enum '+i.id);cats[i.category]=(cats[i.category]||0)+1;
  if(!/^#[0-9A-F]{6}$/.test(i.color_primary))e('hex '+i.id);
  if(!i.ai_analyzed){un++;if(i.ai_formality_score!==null||i.ai_color_palette.length||i.warmth!==null||i.pattern!==null||i.layering_role!==null)e('unan '+i.id);}
  else if(i.ai_color_palette[0]!==i.color_primary)e('pal '+i.id);
  if(i.wear_count>0&&i.last_worn_days_ago===null)e('ld '+i.id); if(i.last_worn_days_ago!==null&&i.last_worn_days_ago<0)e('neg '+i.id);}
 const sh=w.items.some(i=>i.subcategory==='shorts');const mid=w.items.some(i=>MID.includes(i.subcategory)&&i.category==='outerwear');const outr=w.items.some(i=>OUT.includes(i.subcategory));
 const fresh=w.items.filter(i=>i.last_worn_days_ago!==null&&i.last_worn_days_ago<=2).length,hi=w.items.filter(i=>i.wear_count>=40).length;
 console.log(id,w.items.length,JSON.stringify(cats),'unan',un,(un/w.items.length*100).toFixed(0)+'%','shorts',sh,'mid',mid,'outer',outr,'fresh',fresh,'wc40+',hi);
 if(!sh)e('no shorts '+id);}
const dist=[0,0,0,0];let nc=0;const split={tune:0,holdout:0};const occ=new Set(),wb=new Set();
const bucket=s=>{const w=sc.find(x=>x.id===s).weather;if(!w)return'null';if(w.precipitation==='snow')return'snow';if(w.precipitation==='rain')return'rain';const t=w.temperature_f;return t>=85?'hot':t>=60?'mild':'cold';};
const perW={};
for(const p of g.pools){const w=W[p.wardrobe];const by=Object.fromEntries(w.items.map(i=>[i.id,i]));split[p.split]++;(perW[p.wardrobe]??=[]).push(p);
 occ.add(sc.find(x=>x.id===p.scenario).occasion);wb.add(bucket(p.scenario));
 let good=0,bad=0;const seen=new Set();
 if(p.candidates.length<10||p.candidates.length>14)e('size '+p.pool_id);
 for(const c of p.candidates){nc++;dist[c.grade]++;if(c.grade>=2)good++;if(c.grade===0)bad++;
  const k=JSON.stringify(c.items);if(seen.has(k))e('dupcand '+p.pool_id);seen.add(k);
  const it=c.items;for(const [s,id] of Object.entries(it)){const x=by[id];if(!x){e('missing '+id);continue;}
   if(s==='top'&&!(x.category==='tops'||(x.category==='outerwear'&&['hoodies','sweaters','cardigans'].includes(x.subcategory))))e('top slot '+id);
   if(s==='bottom'&&x.category!=='bottoms')e('bottom slot '+id);
   if(s==='outerwear'&&!(x.category==='outerwear'&&OUT.includes(x.subcategory)))e('outer slot '+id);
   if(s==='footwear'&&x.category!=='footwear')e('foot slot '+id);}
  if(!it.top||!it.bottom)e('no top/bottom');}
 if(good<2)e('good<2 '+p.pool_id);if(bad<2)e('bad<2 '+p.pool_id);
 const s=sc.find(x=>x.id===p.scenario);const w2=s.weather;
 if(w2&&(w2.feels_like_f<55||w2.precipitation!=='none')){const wo=p.candidates.filter(c=>c.items.outerwear).length;if(wo<2||p.candidates.length-wo<2)e('outer balance '+p.pool_id+' '+wo);}
}
for(const [w,ps] of Object.entries(perW)){if(ps.length!==6)e('pools '+w);const t=ps.filter(p=>p.split==='tune').length;if(t!==2)e('tune '+w);
 const sorted=ps.map(p=>p.scenario).slice().sort();if(JSON.stringify(sorted)!==JSON.stringify(ps.map(p=>p.scenario)))e('unsorted '+w);}
console.log('pools',g.pools.length,'cands',nc,'dist',dist,'split',split,'occ',[...occ],'weather',[...wb]);
console.log(err.length?err.join('\n'):'OK');
