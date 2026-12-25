const test=require('node:test'),assert=require('node:assert/strict');
const {mount}=require('../../static/prorab/cursor.js'),Cat=require('../../static/prorab/cursor-cat.js');
class Target{
  constructor(){this.events=new Map();this.children=[];this.dataset={};this.style={};this.hidden=true;this.classes=new Set();this.classList={add:c=>this.classes.add(c),remove:c=>this.classes.delete(c)};}
  addEventListener(name,fn,options){if(!this.events.has(name))this.events.set(name,[]);this.events.get(name).push({fn,options});}
  removeEventListener(name,fn){this.events.set(name,(this.events.get(name)||[]).filter(e=>e.fn!==fn));}
  fire(name,e={}){for(const h of this.events.get(name)||[])h.fn({target:this,...e});}
  append(el){this.children.push(el);el.parent=this;}
  contains(el){return el===this||this.children.includes(el);}
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(c=>c!==this);}
  getAttribute(k){return this[k]??null;}
}
function fixture(options={}){
  const win=new Target(),doc=new Target(),nodes={};
  for(const id of ['prorab','pp-cursor-options','pp-cursor-layer','pp-cursor-pet','pp-cursor-point','pp-cursor-cat','pp-cursor-highlight','pp-cursor-status','pp-cursor-coat','pp-cursor-clip','pp-cursor-play'])nodes[id]=new Target();
  nodes.prorab.dataset.store=options.scope||'';let busyNodes=[],observed=null;
  nodes.prorab.querySelectorAll=()=>busyNodes;
  win.MutationObserver=class{constructor(fn){this.fn=fn;observed=this;}observe(){}disconnect(){this.stopped=true;}};
  doc.hidden=false;doc.getElementById=id=>nodes[id];doc.createElement=()=>new Target();
  const values=options.values||new Map();win.localStorage={getItem:k=>values.get(k)||null,setItem:(k,v)=>{if(options.blocked)throw Error('blocked');values.set(k,v);}};
  win.innerWidth=1280;win.innerHeight=800;
  const fine=new Target(),reduced=new Target();fine.matches=options.fine!==false;reduced.matches=!!options.reduced;
  win.matchMedia=q=>q.includes('reduced')?reduced:fine;
  let next=0,now=0,renders=0,lastPose=null;const frames=new Map(),timers=new Map();
  win.performance={now:()=>now};win.requestAnimationFrame=fn=>{frames.set(++next,fn);return next;};win.cancelAnimationFrame=id=>frames.delete(id);
  win.setTimeout=(fn,delay)=>{timers.set(++next,{fn,at:now+delay});return next;};win.clearTimeout=id=>timers.delete(id);
  function advance(ms=16){const end=now+ms;while(now<end){now=Math.min(end,now+8);for(const[id,t]of [...timers])if(t.at<=now&&timers.has(id)){timers.delete(id);t.fn();}const batch=[...frames.values()];frames.clear();batch.forEach(fn=>fn(now));}}
  nodes['pp-cursor-pet'].getContext=()=>options.noCanvas?null:{createImageData:(w,h)=>({data:new Uint8ClampedArray(w*h*4)}),putImageData:()=>renders++};
  class Renderer{constructor(size){this.size=size;this.bytes=new Uint8ClampedArray(size*size*4);}render(p,h,coat){lastPose={p,h,coat};return this.bytes;}}
  const api=mount(win,doc,{...Cat,Renderer});
  const move=(x,y,type='mouse',buttons)=>doc.fire('pointermove',{clientX:x,clientY:y,pointerType:type,buttons});
  const set=(id,value)=>{nodes[id][id==='pp-cursor-coat'?'value':'checked']=value;nodes[id].fire('change');};
  return {win,doc,nodes,values,fine,reduced,frames,timers,advance,api,move,set,get renders(){return renders;},get pose(){return lastPose;},get observed(){return observed;},busy(text){const n=new Target();n.textContent=text;busyNodes=text?[n]:[];observed.fn();}};
}
const state=f=>f.nodes['pp-cursor-pet'].dataset.state;
const click=(f,button=0)=>f.doc.fire('pointerdown',{clientX:120,clientY:210,pointerType:'mouse',button});
test('follow, directional running, sit, lie, sleep and wake use the actual controller clock',()=>{
  const f=fixture(),pet=f.nodes['pp-cursor-pet'];f.move(100,120);f.advance();assert.equal(pet.style.transform,'translate3d(114.00px,130.00px,0)');
  f.move(500,300);f.advance(45);assert.equal(state(f),'run');f.advance(1200);assert.equal(state(f),'idle');
  f.advance(1000);assert.equal(state(f),'sit');f.advance(3100);assert.equal(state(f),'lie');f.advance(2200);assert.equal(state(f),'sleep');
  f.move(510,310);assert.equal(state(f),'wake');f.advance(200);assert.equal(state(f),'wake');
  f.move(1279,799);f.advance(1600);assert.equal(pet.style.transform,'translate3d(1169.00px,693.00px,0)');f.api.destroy();
});
test('left, right, middle, drag and wheel do not intercept application input',()=>{
  const f=fixture(),blocked=()=>assert.fail('native interaction intercepted');
  for(const [button,expected]of [[0,'left'],[2,'right'],[1,'both']]){
    f.doc.fire('pointerdown',{clientX:120,clientY:210,pointerType:'mouse',button,preventDefault:blocked,stopPropagation:blocked,setPointerCapture:blocked});assert.equal(state(f),expected);f.doc.fire('pointerup');
  }
  assert.equal(f.nodes['pp-cursor-layer'].children[0].style.transform,'translate3d(120.00px,210.00px,0)');
  click(f);f.move(180,260,'mouse',1);f.advance(50);assert.equal(state(f),'drag');f.doc.fire('pointerup');
  f.doc.fire('wheel',{deltaY:12,preventDefault:blocked});assert.equal(state(f),'roll');
  f.advance(1000);const before=state(f);f.doc.fire('wheel',{deltaY:12,ctrlKey:true});assert.equal(state(f),before);
  for(const type of ['pointermove','pointerdown','pointerup','wheel'])assert.ok(f.doc.events.get(type).every(e=>e.options.passive));assert.equal(f.doc.events.has('contextmenu'),false);f.api.destroy();
});
test('all 16 animations are available in preview, including otherwise rare meow and stretch',()=>{
  const f=fixture();assert.equal(f.nodes['pp-cursor-clip'].children.length,16);f.move(400,200);
  for(const name of Object.keys(Cat.CLIPS)){f.nodes['pp-cursor-clip'].value=name;f.nodes['pp-cursor-play'].fire('click');assert.equal(state(f),name);f.advance(40);}
  f.api.destroy();
});
test('small shaking purrs; large shaking spins/falls; dragging cannot trigger shaking',()=>{
  for(const [width,expected]of [[25,'purr'],[160,'dizzy']]){const f=fixture();for(let i=0;i<8;i++){f.move(400+(i%2)*width,300);f.advance(40);}assert.equal(state(f),expected);f.api.destroy();}
  const f=fixture();click(f);for(let i=0;i<8;i++){f.move(200+i%2*180,300,'mouse',1);f.advance(40);}assert.equal(state(f),'drag');f.api.destroy();
});
test('settings and coat persist independently; disabling cat keeps precision marker',()=>{
  const f=fixture();f.move(200,200);f.advance();f.set('pp-cursor-coat','ginger');f.advance(50);assert.equal(f.pose.coat,'ginger');
  f.set('pp-cursor-cat',false);assert.equal(f.nodes['pp-cursor-pet'].hidden,true);assert.equal(f.frames.size,0);assert.equal(f.timers.size,0);assert.equal(f.nodes['pp-cursor-point'].hidden,false);
  f.set('pp-cursor-highlight',false);assert.equal(f.nodes['pp-cursor-point'].hidden,true);click(f);assert.equal(f.nodes['pp-cursor-layer'].children.length,0);
  const g=fixture({values:f.values});assert.equal(g.nodes['pp-cursor-cat'].checked,false);assert.equal(g.nodes['pp-cursor-highlight'].checked,false);assert.equal(g.nodes['pp-cursor-coat'].value,'ginger');f.api.destroy();g.api.destroy();
});
test('touch only marks exact taps; rapid taps never create unbounded DOM/timers',()=>{
  const f=fixture({fine:false});for(let i=0;i<30;i++)f.doc.fire('pointerdown',{clientX:i,clientY:100,pointerType:'touch',button:0});
  assert.equal(f.nodes['pp-cursor-pet'].hidden,true);assert.equal(f.nodes['pp-cursor-point'].hidden,true);assert.equal(f.nodes['pp-cursor-layer'].children.length,4);assert.equal(f.frames.size,0);
  f.advance(501);assert.ok(f.nodes['pp-cursor-layer'].children.every(el=>el.hidden));assert.equal(f.timers.size,0);f.api.destroy();
});
test('reduced motion is static; blur, hidden tabs and teardown cancel animation work',()=>{
  const f=fixture({reduced:true});f.move(20,20);f.advance(1000);assert.equal(f.renders,1);assert.equal(f.timers.size,0);
  f.move(900,600);f.advance(20);assert.equal(f.renders,2);click(f);f.advance();assert.equal(state(f),'idle');
  f.doc.hidden=true;f.doc.fire('visibilitychange');assert.equal(f.frames.size,0);assert.equal(f.timers.size,0);assert.equal(f.nodes['pp-cursor-pet'].hidden,true);
  f.doc.hidden=false;f.move(40,40);f.advance();f.win.fire('blur');assert.equal(f.frames.size,0);assert.equal(f.timers.size,0);
  f.api.destroy();assert.ok(f.observed.stopped);f.move(80,80);assert.equal(f.frames.size,0);
});
test('animation render rate stays bounded even with 125 Hz pointer events; sleeping slows down',()=>{
  const f=fixture();for(let i=0;i<125;i++){f.move(100+i*3,200+i);f.advance(8);}assert.ok(f.renders<=31,'30 fps cap must include pointer-triggered frames');
  f.advance(9000);const n=f.renders;f.advance(1000);assert.ok(f.renders-n<=5);f.api.destroy();
});
test('real busy DOM activates loading and stops after completion; observer is throttled',()=>{
  const f=fixture();f.move(300,200);f.advance();f.busy('Сохраняю документ…');for(let i=0;i<10;i++)f.observed.fn();assert.ok(f.timers.size<=2);
  f.advance(350);assert.equal(state(f),'loading');f.busy('');f.advance(350);assert.equal(state(f),'idle');f.api.destroy();
});
test('blocked/corrupt storage and missing canvas retain usable native pointer and marker',()=>{
  const f=fixture({blocked:true,values:new Map([['prorab.cursor.v1','{invalid']])});f.set('pp-cursor-cat',false);assert.match(f.nodes['pp-cursor-status'].textContent,/не разрешил/);f.api.destroy();
  const g=fixture({noCanvas:true});assert.equal(g.nodes['pp-cursor-cat'].disabled,true);click(g);assert.equal(g.nodes['pp-cursor-layer'].children.length,1);g.api.destroy();
});
test('cross-tab preferences and demo namespace are isolated from real workspace',()=>{
  const f=fixture();f.move(100,200);f.advance();f.values.set('prorab.cursor.v1',JSON.stringify({cat:false,highlight:false,coat:'ginger'}));f.win.fire('storage',{key:'prorab.cursor.v1'});assert.equal(f.nodes['pp-cursor-pet'].hidden,true);
  const demo=fixture({scope:'demo',values:f.values});assert.equal(demo.nodes['pp-cursor-cat'].checked,true);f.api.destroy();demo.api.destroy();
});
test('Escape/outside click close menu; keyboard navigation hides the decoration',()=>{
  const f=fixture(),panel=f.nodes['pp-cursor-options'];panel.open=true;f.doc.fire('keydown',{key:'Escape'});assert.equal(panel.open,false);panel.open=true;click(f);assert.equal(panel.open,false);
  f.advance();f.doc.fire('keydown',{key:'Tab'});assert.equal(f.nodes['pp-cursor-pet'].hidden,true);f.api.destroy();
});
