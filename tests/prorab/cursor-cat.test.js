const test=require('node:test'),assert=require('node:assert/strict');
const {CLIPS,sample,blend,Renderer,skeleton}=require('../../static/prorab/cursor-cat.js');
function numbers(v){return v==null?[]:typeof v==='number'?[v]:Object.values(v).flatMap(numbers);}
test('every clip has changing, finite poses throughout the cycle in all headings',()=>{
  assert.equal(Object.keys(CLIPS).length,16);
  for(const [name,v]of Object.entries(CLIPS)){
    const poses=[];
    for(let i=0;i<=24;i++){
      const p=sample(name,i*v[1]/24);assert.ok(numbers(p).every(Number.isFinite),name);
      assert.ok(numbers(skeleton(p,i*Math.PI/12).shapes).every(Number.isFinite),name);
      poses.push(JSON.stringify(p));
    }
    assert.ok(new Set(poses).size>4,name+' must be animated');
  }
});
test('software rendering covers every clip and coat with transparent edges and bounded geometry',()=>{
  const r=new Renderer(120),buffer=r.rgba;
  for(const[name,v]of Object.entries(CLIPS))for(const coat of ['black','ginger'])for(const [phase,heading]of [[.24,0],[.5,-1.2],[.76,Math.PI]]){
    const pixels=r.render(sample(name,v[1]*phase),heading,coat,v[1]*phase);assert.equal(pixels,buffer);
    let opaque=0,border=0;
    for(let y=0;y<120;y++)for(let x=0;x<120;x++){
      const alpha=pixels[(y*120+x)*4+3];if(alpha>200){opaque++;if(x===0||y===0||x===119||y===119)border++;}
    }
    assert.ok(opaque>300,name+' must draw a cat');assert.equal(border,0,name+' clipped at canvas boundary');
  }
});
test('eyes are occluded when facing away, and black/ginger styles are visibly distinct',()=>{
  const r=new Renderer(160),p=sample('idle',0);
  const gold=data=>{let n=0;for(let i=0;i<data.length;i+=4)if(data[i]>150&&data[i+1]>100&&data[i+2]<100&&data[i+3]>200)n++;return n;};
  const front=gold(r.render(p,0)),back=gold(r.render(p,Math.PI));assert.ok(front>30);assert.ok(back<front*.15,'back of head must hide eyes');
  const black=Buffer.from(r.render(p,-.5,'black')),ginger=Buffer.from(r.render(p,-.5,'ginger'));assert.notDeepEqual(black,ginger);
});
test('ending a full turn blends by the shortest angle rather than spinning backwards',()=>{
  const a=sample('purr',2.59),b=sample('idle',0),mid=blend(a,b,.5);
  assert.ok(Math.abs(mid.yaw-a.yaw)<.1);
  a.roll=2*Math.PI-.03;b.roll=0;assert.ok(Math.abs(blend(a,b,.5).roll-a.roll)<.02);
});
