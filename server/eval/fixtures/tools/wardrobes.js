// Wardrobe definitions + builder. Compact tuples: [name, sub, colorKey, material, opts]
const P = {
  white:'#FFFFFF', cream:'#F5F0E1', oatmeal:'#D8C9AE', stone:'#C9C0B0', lgrey:'#C8CBCD', grey:'#8A8D8F',
  charcoal:'#36454F', black:'#111111', navy:'#1F2A44', indigo:'#28385E', denim:'#3B5F8A', lightdenim:'#7A9CC6',
  khaki:'#C3B091', camel:'#C19A6B', tan:'#D2B48C', brown:'#5C4033', olive:'#556B2F', burgundy:'#800020',
  forest:'#2E5A3C', red:'#C62828', scarlet:'#E10600', blue:'#1E6FD9', sky:'#87CEEB', teal:'#1F8A8A',
  mustard:'#E1AD01', orange:'#F26B21', pink:'#F2A0B5', hotpink:'#FF1493', neongreen:'#39FF14',
  neonyellow:'#DFFF00', neonorange:'#FF5F1F', purple:'#6A3FA0', lavender:'#B7A6D9', coral:'#FF6F61',
  mint:'#98D8B8', rust:'#B7410E', blush:'#F4C2C2', gold:'#C9A227', silver:'#C0C0C0', sage:'#9CAF88',
  emerald:'#0B8A5A', cobalt:'#0047AB', plum:'#5E2750', yellow:'#F4D03F', turquoise:'#30C5C0', paleblue:'#A9C6E8'
};
const NEUTRAL = new Set(['white','cream','oatmeal','stone','lgrey','grey','charcoal','black','navy','indigo','denim','lightdenim','khaki','camel','tan','brown','olive','silver','gold']);
const NEON = new Set(['neongreen','neonyellow','neonorange']);
const ACHROMATIC = new Set(['white','cream','lgrey','grey','charcoal','black']);

const CAT = {};
for (const s of ['coats','jackets','blazers','hoodies','sweaters','cardigans']) CAT[s]='outerwear';
for (const s of ['tee_shirts','button_ups','polo_shirts','tank_tops','sweatshirts','blouses']) CAT[s]='tops';
for (const s of ['jeans','pants','shorts','skirts','leggings','dress_pants']) CAT[s]='bottoms';
for (const s of ['sneakers','dress_shoes','boots','sandals','heels','flats']) CAT[s]='footwear';
for (const s of ['belts','hats','bags','jewelry','scarves','watches']) CAT[s]='accessories';
const MID = new Set(['hoodies','sweaters','cardigans']);
const OUTER = new Set(['coats','jackets','blazers']);

const F = {tee_shirts:3,button_ups:6,polo_shirts:5,tank_tops:2,sweatshirts:3,blouses:6,jeans:4,pants:5,shorts:3,skirts:5,leggings:2,dress_pants:8,
 sneakers:3,dress_shoes:8,boots:5,sandals:2,heels:8,flats:6,coats:7,jackets:4,blazers:8,hoodies:3,sweaters:4,cardigans:5,
 belts:6,hats:3,bags:5,jewelry:6,scarves:5,watches:6};
const W = {tee_shirts:2,button_ups:2,polo_shirts:2,tank_tops:1,sweatshirts:3,blouses:2,jeans:3,pants:2,shorts:1,skirts:2,leggings:2,dress_pants:2,
 sneakers:2,dress_shoes:2,boots:3,sandals:1,heels:2,flats:2,coats:4,jackets:3,blazers:2,hoodies:3,sweaters:3,cardigans:3,
 belts:1,hats:1,bags:1,jewelry:1,scarves:3,watches:1};
const ALLSEASON = new Set(['jeans','dress_pants','dress_shoes','belts','watches','bags','jewelry']);
const MATPROPS = {cotton:['breathable'],denim:['durable'],wool:['warm','durable'],polyester:['lightweight'],silk:['lightweight'],leather:['durable'],
 suede:[],nylon:['lightweight','water_resistant'],spandex:['stretchy'],linen:['breathable','lightweight'],cashmere:['warm'],knit:['warm'],fleece:['warm'],
 canvas:['durable','breathable'],'gore-tex':['waterproof','windproof'],down:['warm','insulated'],metal:['durable'],blend:['breathable']};

function hash(s){let h=2166136261;for(const c of s){h^=c.charCodeAt(0);h=Math.imul(h,16777619);}return (h>>>0);}

function build(id, description, defs){
  const items = defs.map((d,i)=>{
    const [name, sub, ck, material, o={}] = d;
    const iid = `${id}-${String(i+1).padStart(2,'0')}`;
    const cat = CAT[sub]; if(!cat) throw new Error('bad sub '+sub+' '+name);
    if(!P[ck]) throw new Error('bad color '+ck+' '+name);
    if(o.c2 && !P[o.c2]) throw new Error('bad c2 '+o.c2);
    const f = o.f ?? F[sub]; const w = o.w ?? W[sub];
    let season = o.s;
    if(!season){
      if(ALLSEASON.has(sub)) season=['all_seasons'];
      else season = ({1:['summer'],2:['spring','summer','fall'],3:['spring','fall','winter'],4:['fall','winter'],5:['winter']})[w];
    }
    let occ = o.o;
    if(!occ){
      occ = f<=2?['athletic','loungewear']: f<=4?['casual','travel']: f===5?['casual','date','party']: f===6?['casual','business','date']: f<=7?['business','date']: f===8?['business','formal','party']:['formal','party'];
    }
    const pr = o.pr ?? [...(MATPROPS[material]||[])];
    const pattern = o.p ?? 'solid';
    const role = cat==='outerwear' ? (MID.has(sub)?'mid':'outer') : 'base';
    const EXTRA={w1:['Cream cotton cardigan'],w2:['Pale pink dress shirt','Brown leather loafers'],w3:['Black running sneakers'],w4:['Mustard cotton tee','Red wool coat','Black heels'],w5:['Brown leather loafers','Navy wool blazer']};
    const un = !!o.u || (EXTRA[id]||[]).includes(name);
    const h = hash(iid);
    let wc = o.wc ?? (h%24);
    let ld = o.ld !== undefined ? o.ld : (wc===0?null: 3 + (h>>>5)%55);
    if(wc===0) ld=null;
    const cp = [P[ck]]; if(o.c2) cp.push(P[o.c2]);
    return {
      id:iid, name, category:cat, subcategory:sub,
      color_primary:P[ck], color_secondary:o.c2?P[o.c2]:null, material, season, occasion:occ,
      ai_analyzed:!un, ai_formality_score: un?null:f, ai_color_palette: un?[]:cp, ai_material_properties: un?[]:pr,
      warmth: un?null:w, pattern: un?null:pattern, layering_role: un?null:role,
      wear_count:wc, last_worn_days_ago: ld,
      // internal truth (stripped before writing)
      _t:{f,w,pattern,role,pr,ck,c2:o.c2||null,neutral:NEUTRAL.has(ck),neon:NEON.has(ck)}
    };
  });
  return {id, description, items};
}

const W1 = build('w1','Minimalist neutral capsule wardrobe (whites, blacks, greys, navy, camel) with a few deliberately poor items.',[
 ['White oxford shirt','button_ups','white','cotton',{wc:41}],
 ['White crew-neck tee','tee_shirts','white','cotton',{wc:48,ld:6}],
 ['Black fitted tee','tee_shirts','black','cotton',{ld:1}],
 ['Navy Breton striped tee','tee_shirts','navy','cotton',{c2:'white',p:'striped',u:1}],
 ['Cream linen shirt','button_ups','cream','linen',{f:5,s:['spring','summer']}],
 ['Black gym tank','tank_tops','black','polyester',{f:1,o:['athletic'],pr:['lightweight','breathable']}],
 ['Dark indigo jeans','jeans','indigo','denim',{wc:44}],
 ['Charcoal wool trousers','dress_pants','charcoal','wool',{w:3,pr:['warm','durable']}],
 ['Khaki chinos','pants','khaki','cotton',{f:5}],
 ['Khaki chino shorts','shorts','khaki','cotton',{f:3,u:1}],
 ['Neon green running shorts','shorts','neongreen','polyester',{f:1,o:['athletic'],pr:['lightweight','breathable'],wc:2}],
 ['Navy wool overcoat','coats','navy','wool',{f:8,w:4}],
 ['Camel wool coat','coats','camel','wool',{f:7,w:4,u:1}],
 ['Olive field jacket','jackets','olive','cotton',{f:4,w:3,pr:['durable','water_resistant']}],
 ['Charcoal wool blazer','blazers','charcoal','wool',{f:8,w:3}],
 ['Black waterproof shell jacket','jackets','black','gore-tex',{f:3,w:3}],
 ['Grey merino crewneck sweater','sweaters','grey','wool',{f:4,w:3}],
 ['Cream cotton cardigan','cardigans','cream','cotton',{f:5,w:3,pr:['warm']}],
 ['White leather sneakers','sneakers','white','leather',{f:4,wc:47,ld:0}],
 ['Black leather dress shoes','dress_shoes','black','leather',{f:8}],
 ['Brown leather chelsea boots','boots','brown','leather',{f:6,w:3}],
 ['Black leather belt','belts','black','leather'],
 ['Silver minimalist watch','watches','silver','metal']
]);

const W2 = build('w2','Business professional wardrobe: dress shirts, tailored trousers, blazers, coats, dress shoes, plus a few casual and poor-fit items.',[
 ['White dress shirt','button_ups','white','cotton',{f:7,wc:52}],
 ['Light blue dress shirt','button_ups','paleblue','cotton',{f:7}],
 ['Pale pink dress shirt','button_ups','blush','cotton',{f:7,ld:1}],
 ['Blue and white striped shirt','button_ups','paleblue','cotton',{f:6,c2:'white',p:'striped'}],
 ['Cream silk blouse','blouses','cream','silk',{f:7}],
 ['Burgundy silk blouse','blouses','burgundy','silk',{f:7,u:1}],
 ['Navy knit polo','polo_shirts','navy','knit',{f:5,w:2}],
 ['White cotton tee','tee_shirts','white','cotton',{f:3}],
 ['Grey gym tank','tank_tops','grey','polyester',{f:1,o:['athletic'],pr:['lightweight','breathable']}],
 ['Charcoal dress pants','dress_pants','charcoal','wool',{w:3,pr:['warm','durable'],wc:46}],
 ['Navy dress pants','dress_pants','navy','wool',{w:3,pr:['warm','durable']}],
 ['Black dress pants','dress_pants','black','polyester',{f:8}],
 ['Charcoal glen plaid trousers','dress_pants','charcoal','wool',{f:7,p:'plaid',c2:'lgrey',w:3,pr:['warm','durable']}],
 ['Khaki chinos','pants','khaki','cotton',{f:5}],
 ['Dark indigo jeans','jeans','indigo','denim',{u:1}],
 ['Navy pencil skirt','skirts','navy','wool',{f:7,w:2}],
 ['Khaki shorts','shorts','khaki','cotton',{f:3}],
 ['Black athletic shorts','shorts','black','polyester',{f:1,o:['athletic'],pr:['lightweight','breathable'],ld:0}],
 ['Navy wool blazer','blazers','navy','wool',{f:8,w:3,wc:43}],
 ['Charcoal wool blazer','blazers','charcoal','wool',{f:8,w:3}],
 ['Camel wool overcoat','coats','camel','wool',{f:8,w:4}],
 ['Black wool overcoat','coats','black','wool',{f:9,w:4,u:1}],
 ['Tan trench coat','coats','tan','cotton',{f:7,w:3,pr:['water_resistant','windproof']}],
 ['Navy quilted puffer jacket','jackets','navy','down',{f:4,w:5,pr:['warm','insulated','water_resistant']}],
 ['Navy merino cardigan','cardigans','navy','wool',{f:6,w:3}],
 ['Grey merino sweater','sweaters','grey','wool',{f:6,w:3}],
 ['Burgundy cashmere sweater','sweaters','burgundy','cashmere',{f:6,w:3,u:1}],
 ['Black leather oxfords','dress_shoes','black','leather',{f:9}],
 ['Brown leather loafers','dress_shoes','brown','leather',{f:7}],
 ['Brown suede loafers','dress_shoes','brown','suede',{f:7}],
 ['Black pointed heels','heels','black','leather',{f:8}],
 ['Nude leather flats','flats','tan','leather',{f:6}],
 ['White leather sneakers','sneakers','white','leather',{f:4}],
 ['Brown leather belt','belts','brown','leather'],
 ['Navy silk scarf','scarves','navy','silk',{f:6,w:1}],
 ['Steel dress watch','watches','silver','metal']
]);

const W3 = build('w3','Streetwear and athleisure wardrobe: graphic tees, hoodies, joggers, technical outerwear, sneakers, with bold and neon pieces.',[
 ['Black oversized graphic tee','tee_shirts','black','cotton',{p:'graphic',c2:'white',wc:50}],
 ['White skate-logo graphic tee','tee_shirts','white','cotton',{p:'graphic',c2:'red'}],
 ['Plain white oversized tee','tee_shirts','white','cotton',{f:3}],
 ['Grey heather tee','tee_shirts','grey','cotton',{f:3,u:1}],
 ['Red graphic band tee','tee_shirts','scarlet','cotton',{p:'graphic',c2:'black',ld:2}],
 ['Black performance tee','tee_shirts','black','polyester',{f:2,o:['athletic'],pr:['lightweight','breathable']}],
 ['Navy performance tee','tee_shirts','navy','polyester',{f:2,o:['athletic'],pr:['lightweight','breathable'],ld:12}],
 ['Neon yellow gym tank','tank_tops','neonyellow','polyester',{f:1,o:['athletic'],pr:['lightweight','breathable'],u:1}],
 ['Black gym tank','tank_tops','black','polyester',{f:1,o:['athletic'],pr:['lightweight','breathable']}],
 ['Grey crewneck sweatshirt','sweatshirts','grey','cotton',{f:3,w:3}],
 ['Cream crewneck sweatshirt','sweatshirts','cream','cotton',{f:3,w:3,wc:42}],
 ['Black polo shirt','polo_shirts','black','cotton',{f:5}],
 ['Black joggers','pants','black','polyester',{f:2,o:['athletic','loungewear','casual'],pr:['stretchy'],wc:45}],
 ['Grey joggers','pants','grey','cotton',{f:2,o:['athletic','loungewear','casual'],w:2,u:1}],
 ['Light wash baggy jeans','jeans','lightdenim','denim',{f:4}],
 ['Black straight jeans','jeans','black','denim',{f:4}],
 ['Olive cargo pants','pants','olive','cotton',{f:3,o:['casual','travel']}],
 ['Black athletic shorts','shorts','black','polyester',{f:1,o:['athletic'],pr:['lightweight','breathable'],ld:5}],
 ['Red mesh basketball shorts','shorts','scarlet','polyester',{f:1,o:['athletic'],pr:['lightweight','breathable']}],
 ['Olive cargo shorts','shorts','olive','cotton',{f:3}],
 ['Black compression leggings','leggings','black','spandex',{f:2,o:['athletic'],pr:['stretchy']}],
 ['Black pullover hoodie','hoodies','black','cotton',{f:3,w:3,pr:['warm'],wc:55}],
 ['Grey zip hoodie','hoodies','grey','cotton',{f:3,w:3,pr:['warm']}],
 ['Navy chunky knit sweater','sweaters','navy','knit',{f:4,w:3}],
 ['Cream cardigan','cardigans','cream','knit',{f:4,w:3,u:1}],
 ['Black puffer coat','coats','black','down',{f:4,w:5,pr:['warm','insulated','water_resistant']}],
 ['Olive bomber jacket','jackets','olive','nylon',{f:3,w:3,pr:['lightweight','windproof']}],
 ['Navy and white track jacket','jackets','navy','polyester',{f:2,w:2,c2:'white',p:'striped',o:['athletic','casual'],pr:['lightweight']}],
 ['Neon yellow windbreaker','jackets','neonyellow','nylon',{f:2,w:2,o:['athletic'],pr:['lightweight','windproof','water_resistant']}],
 ['Light wash denim jacket','jackets','lightdenim','denim',{f:3,w:3}],
 ['Black waterproof rain shell','jackets','black','gore-tex',{f:3,w:3}],
 ['White leather sneakers','sneakers','white','leather',{f:3,wc:47,ld:0}],
 ['Black running sneakers','sneakers','black','nylon',{f:2,pr:['lightweight','breathable']}],
 ['Neon orange running sneakers','sneakers','neonorange','nylon',{f:2,pr:['lightweight','breathable'],u:1}],
 ['Red canvas high-top sneakers','sneakers','scarlet','canvas',{f:3}],
 ['Black pool slides','sandals','black','polyester',{f:1,o:['casual','loungewear'],pr:['lightweight','water_resistant']}],
 ['Black combat boots','boots','black','leather',{f:4,w:3}],
 ['Tan waterproof work boots','boots','tan','leather',{f:4,w:4,pr:['waterproof','durable','insulated']}],
 ['Black beanie','hats','black','knit',{f:3,w:2,pr:['warm']}],
 ['Black crossbody bag','bags','black','nylon',{f:3}]
]);

const W4 = build('w4','Colorful, eclectic wardrobe with florals, plaids, stripes and bold colors that clash if paired badly.',[
 ['Pink and green floral blouse','blouses','pink','silk',{p:'floral',c2:'emerald',f:6}],
 ['Red plaid flannel shirt','button_ups','red','cotton',{p:'plaid',c2:'black',f:4,w:3}],
 ['Yellow and white striped tee','tee_shirts','yellow','cotton',{p:'striped',c2:'white',f:3}],
 ['Mustard cotton tee','tee_shirts','mustard','cotton',{f:3}],
 ['Teal knit polo','polo_shirts','teal','knit',{f:5}],
 ['Purple satin blouse','blouses','purple','silk',{f:6}],
 ['Cobalt blue button-up shirt','button_ups','cobalt','cotton',{f:6,u:1}],
 ['Mint green tee','tee_shirts','mint','cotton',{f:3}],
 ['Orange graphic sun tee','tee_shirts','orange','cotton',{p:'graphic',c2:'white',f:3}],
 ['White cotton tee','tee_shirts','white','cotton',{f:3,wc:49}],
 ['Lavender blouse','blouses','lavender','silk',{f:6}],
 ['Emerald silk blouse','blouses','emerald','silk',{f:7}],
 ['Hot pink tank top','tank_tops','hotpink','cotton',{f:2,o:['casual','party'],ld:1}],
 ['Black and white striped long-sleeve tee','tee_shirts','black','cotton',{p:'striped',c2:'white',f:3,w:2}],
 ['Leopard print blouse','blouses','tan','silk',{p:'other',c2:'brown',f:6,u:1}],
 ['Neon green graphic tee','tee_shirts','neongreen','cotton',{p:'graphic',c2:'black',f:3}],
 ['Pink and green floral midi skirt','skirts','pink','polyester',{p:'floral',c2:'forest',f:5,s:['spring','summer']}],
 ['Red and black plaid mini skirt','skirts','red','wool',{p:'plaid',c2:'black',f:4,w:2,s:['fall','winter']}],
 ['Burgundy pleated midi skirt','skirts','burgundy','polyester',{f:6,w:2}],
 ['Scarlet skinny jeans','jeans','scarlet','denim',{f:4}],
 ['Mustard straight pants','pants','mustard','cotton',{f:5}],
 ['Teal wide-leg pants','pants','teal','polyester',{f:6,u:1}],
 ['Light wash jeans','jeans','lightdenim','denim',{f:4,wc:44}],
 ['White jeans','jeans','white','denim',{f:4,s:['spring','summer']}],
 ['Black tailored pants','dress_pants','black','polyester',{f:7}],
 ['Navy dress pants','dress_pants','navy','wool',{f:8,w:3}],
 ['Blue and white striped linen pants','pants','paleblue','linen',{p:'striped',c2:'white',f:5,s:['spring','summer']}],
 ['Khaki chino shorts','shorts','khaki','cotton',{f:3}],
 ['Orange athletic shorts','shorts','orange','polyester',{f:1,o:['athletic'],pr:['lightweight','breathable']}],
 ['Red wool coat','coats','red','wool',{f:7,w:4}],
 ['Camel wool coat','coats','camel','wool',{f:7,w:4}],
 ['Yellow rain jacket','jackets','yellow','nylon',{f:3,w:2,pr:['waterproof','lightweight']}],
 ['Floral bomber jacket','jackets','forest','polyester',{p:'floral',c2:'pink',f:4,w:3,u:1}],
 ['Light wash denim jacket','jackets','lightdenim','denim',{f:3,w:3}],
 ['Hot pink blazer','blazers','hotpink','polyester',{f:7,w:2}],
 ['Navy blazer','blazers','navy','wool',{f:8,w:3}],
 ['Mustard cardigan','cardigans','mustard','knit',{f:5,w:3}],
 ['Lavender cardigan','cardigans','lavender','knit',{f:5,w:3}],
 ['Cobalt chunky sweater','sweaters','cobalt','knit',{f:4,w:3}],
 ['Red and cream striped sweater','sweaters','red','knit',{p:'striped',c2:'cream',f:4,w:3}],
 ['Purple pullover hoodie','hoodies','purple','cotton',{f:3,w:3,pr:['warm']}],
 ['Red leather flats','flats','scarlet','leather',{f:6}],
 ['White sneakers','sneakers','white','leather',{f:3}],
 ['Yellow canvas sneakers','sneakers','yellow','canvas',{f:3}],
 ['Brown leather ankle boots','boots','brown','leather',{f:5,w:3}],
 ['Black leather boots','boots','black','leather',{f:5,w:3}],
 ['Black heels','heels','black','leather',{f:8}],
 ['Tan leather sandals','sandals','tan','leather',{f:3}],
 ['Red plaid wool scarf','scarves','red','wool',{p:'plaid',c2:'black',f:5,w:3}],
 ['Straw sun hat','hats','tan','linen',{f:3}],
 ['Gold statement necklace','jewelry','gold','metal']
]);

const W5 = build('w5','Large mixed wardrobe: everyday basics, formal wear, and rain/snow gear.',[
 ['White oxford shirt','button_ups','white','cotton',{f:6,wc:51}],
 ['Light blue dress shirt','button_ups','paleblue','cotton',{f:7}],
 ['White tuxedo dress shirt','button_ups','white','cotton',{f:10,u:1}],
 ['Navy and white striped shirt','button_ups','navy','cotton',{p:'striped',c2:'white',f:5}],
 ['Green plaid flannel shirt','button_ups','forest','cotton',{p:'plaid',c2:'black',f:4,w:3}],
 ['Black silk blouse','blouses','black','silk',{f:8}],
 ['Ivory satin blouse','blouses','cream','silk',{f:8}],
 ['White cotton tee','tee_shirts','white','cotton',{f:3,wc:46}],
 ['Black tee','tee_shirts','black','cotton',{f:3,ld:0}],
 ['Heather grey tee','tee_shirts','grey','cotton',{f:3}],
 ['Red graphic concert tee','tee_shirts','red','cotton',{p:'graphic',c2:'white',f:3}],
 ['Teal polo shirt','polo_shirts','teal','cotton',{f:5,u:1}],
 ['Navy polo shirt','polo_shirts','navy','cotton',{f:5}],
 ['Grey crewneck sweatshirt','sweatshirts','grey','cotton',{f:3,w:3}],
 ['Neon orange gym tank','tank_tops','neonorange','polyester',{f:1,o:['athletic'],pr:['lightweight','breathable']}],
 ['Black dry-fit athletic tee','tee_shirts','black','polyester',{f:2,o:['athletic'],pr:['lightweight','breathable']}],
 ['Burgundy cotton henley tee','tee_shirts','burgundy','cotton',{f:4,w:2,u:1}],
 ['Black tuxedo trousers','dress_pants','black','wool',{f:10,w:3,pr:['warm','durable']}],
 ['Charcoal wool dress pants','dress_pants','charcoal','wool',{f:8,w:3,pr:['warm','durable'],wc:40}],
 ['Navy dress pants','dress_pants','navy','wool',{f:8,w:3,pr:['warm','durable']}],
 ['Indigo straight jeans','jeans','indigo','denim',{f:4,wc:52}],
 ['Black skinny jeans','jeans','black','denim',{f:4}],
 ['Light wash jeans','jeans','lightdenim','denim',{f:4,u:1}],
 ['Khaki chinos','pants','khaki','cotton',{f:5}],
 ['Olive cargo pants','pants','olive','cotton',{f:3,o:['casual','travel']}],
 ['Black pleated midi skirt','skirts','black','polyester',{f:7}],
 ['Black yoga leggings','leggings','black','spandex',{f:2,o:['athletic','loungewear'],pr:['stretchy']}],
 ['Khaki chino shorts','shorts','khaki','cotton',{f:3}],
 ['Navy linen shorts','shorts','navy','linen',{f:4}],
 ['Grey athletic shorts','shorts','grey','polyester',{f:1,o:['athletic'],pr:['lightweight','breathable']}],
 ['Black wool formal overcoat','coats','black','wool',{f:9,w:4}],
 ['Camel wool coat','coats','camel','wool',{f:7,w:4}],
 ['Charcoal wool overcoat','coats','charcoal','wool',{f:8,w:4,u:1}],
 ['Navy down parka','coats','navy','down',{f:3,w:5,pr:['warm','insulated','waterproof','windproof']}],
 ['Tan trench coat','coats','tan','cotton',{f:7,w:3,pr:['water_resistant','windproof']}],
 ['Yellow waterproof rain jacket','jackets','yellow','nylon',{f:3,w:2,pr:['waterproof','lightweight','windproof']}],
 ['Black Gore-Tex shell jacket','jackets','black','gore-tex',{f:4,w:3}],
 ['Brown leather jacket','jackets','brown','leather',{f:5,w:3,pr:['durable','windproof']}],
 ['Light wash denim jacket','jackets','lightdenim','denim',{f:3,w:3}],
 ['Black tuxedo jacket','blazers','black','wool',{f:10,w:3}],
 ['Navy wool blazer','blazers','navy','wool',{f:8,w:3}],
 ['Grey tweed blazer','blazers','grey','wool',{f:7,w:3,p:'other',c2:'charcoal'}],
 ['Grey cable-knit sweater','sweaters','grey','wool',{f:4,w:4,pr:['warm','durable']}],
 ['Burgundy cashmere sweater','sweaters','burgundy','cashmere',{f:6,w:3}],
 ['Cream fisherman sweater','sweaters','cream','wool',{f:4,w:4,pr:['warm','durable'],u:1}],
 ['Navy cardigan','cardigans','navy','wool',{f:6,w:3}],
 ['Black pullover hoodie','hoodies','black','cotton',{f:3,w:3,pr:['warm'],ld:1}],
 ['Grey fleece zip-up','hoodies','grey','fleece',{f:3,w:4,pr:['warm','lightweight']}],
 ['Black patent dress shoes','dress_shoes','black','leather',{f:10}],
 ['Black leather oxfords','dress_shoes','black','leather',{f:9}],
 ['Brown leather loafers','dress_shoes','brown','leather',{f:7}],
 ['Brown suede loafers','dress_shoes','tan','suede',{f:7,u:1}],
 ['Black stiletto heels','heels','black','leather',{f:9}],
 ['White leather sneakers','sneakers','white','leather',{f:4}],
 ['Grey canvas sneakers','sneakers','grey','canvas',{f:3}],
 ['Black running sneakers','sneakers','black','nylon',{f:2,pr:['lightweight','breathable']}],
 ['Black waterproof snow boots','boots','black','leather',{f:4,w:5,pr:['waterproof','insulated','warm']}],
 ['Brown leather chelsea boots','boots','brown','leather',{f:6,w:3}],
 ['Tan suede desert boots','boots','tan','suede',{f:5,w:3}],
 ['Tan leather sandals','sandals','tan','leather',{f:3}],
 ['Black leather belt','belts','black','leather'],
 ['Grey wool scarf','scarves','grey','wool',{f:4,w:3}],
 ['Black leather tote bag','bags','black','leather'],
 ['Silver watch','watches','silver','metal']
]);

module.exports = {P, NEUTRAL, NEON, ACHROMATIC, CAT, MID, OUTER, wardrobes:{w1:W1,w2:W2,w3:W3,w4:W4,w5:W5}};
