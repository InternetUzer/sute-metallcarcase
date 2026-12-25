/* Articulated cat for Prorab+. Pose coordinates and rig approach adapted from
 * enorsona/cat-cursor (MIT, copyright 2026 aria); see cursor-cat.LICENSE.txt.
 * Browser controller/rasterizer are local. No original demo assets or audio.
 * Pure sampling/rendering: never reads the DOM, storage, network or project data.
 */
(function (root) {
  'use strict';
  const PI = Math.PI, TAU = 2 * PI, D = PI / 180;
  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
  const smooth = x => { x = clamp(x); return x * x * (3 - 2 * x); };
  const sin = t => Math.sin(TAU * t), cos = t => Math.cos(TAU * t);
  const pulse = (t, c, w) => Math.max(0, .5 + .5 * Math.cos(PI * clamp((t - c) / w, -1, 1)));
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
  const add = (a, b) => a.map((v, i) => v + b[i]);
  const mul = (a, n) => a.map(v => v * n);
  const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
  const length = a => Math.hypot(...a);
  const unit = a => mul(a, 1 / (length(a) || 1));
  const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
  function rotate(v, yaw = 0, pitch = 0, roll = 0) {
    let [x, y, z] = v, c = Math.cos(roll), s = Math.sin(roll);
    [x, y] = [x*c-y*s, x*s+y*c]; c = Math.cos(pitch); s = Math.sin(pitch);
    [y, z] = [y*c-z*s, y*s+z*c]; c = Math.cos(yaw); s = Math.sin(yaw);
    return [x*c+z*s, y, -x*s+z*c];
  }
  const CLIPS = Object.freeze({
    idle: ['Стоит', 4, true], walk: ['Идёт', .72, true], run: ['Бежит', .44, true],
    sit: ['Сидит', 4, true], loading: ['Ждёт загрузки', 3.2, true],
    lie: ['Ложится', 2.1, false], sleep: ['Спит', 3.6, true], wake: ['Просыпается', 2.8, false],
    left: ['Левая лапа', .42, false], right: ['Правая лапа', .42, false], both: ['Обе лапы', .52, false],
    dizzy: ['Кружится и падает', 3.6, false], purr: ['Мурлычет и поворачивается', 2.6, false],
    stretch: ['Потягивается', 2.8, false], meow: ['Мяукает', 1.1, false], roll: ['Перекатывается', .64, false]
  });
  function base() {
    return { hip: [0,25,-15], chest: [0,27,13], head: [0,50,22],
      feet: [[10,0,17],[-10,0,17],[10,0,-17],[-10,0,-17]],
      yaw: 0, pitch: 0, roll: 0, lift: 0, squash: 1, pivot: 20,
      headYaw: 0, headPitch: 0, headRoll: 0, ears: 0, eye: 1, happy: 0,
      tail: [50*D,55*D,0,0], mouth: 0, zzz: 0, hearts: 0, stars: 0, spinner: 0 };
  }
  function blend(a, b, t) {
    const p = {};
    for (const k of Object.keys(a)) p[k] = Array.isArray(a[k])
      ? (k === 'feet' ? a[k].map((v,i)=>mix(v,b[k][i],t)) : mix(a[k],b[k],t))
      : a[k]+(['yaw','pitch','roll','headYaw','headPitch','headRoll'].includes(k)
        ? Math.atan2(Math.sin(b[k]-a[k]),Math.cos(b[k]-a[k])) : b[k]-a[k])*t;
    return p;
  }
  function sequence(t, keys) {
    let i=1; while (i<keys.length-1 && t>keys[i][0]) i++;
    const [at,a]=keys[i-1], [bt,b]=keys[i]; return blend(a,b,smooth((t-at)/(bt-at)));
  }
  function idle(t) {
    const p=base(), breath=.5-.5*cos(2*t);
    p.hip=[.7*sin(t),28+.5*breath,-16.5]; p.chest=[.7*sin(t),29.5+.9*breath,14];
    p.head=[.9*sin(t),53+1.4*(.5-.5*cos(2*t-.08)),23];
    p.headYaw=6*D*pulse(t,.62,.2); p.headRoll=4*D*pulse(t,.62,.22);
    p.tail=[50*D,(55+8*sin(2*t-.2))*D,14*D*sin(t),30*D*sin(t-.14)];
    p.eye=1-pulse(t,.3,.035); p.ears=10*D*pulse(t,.55,.045); return p;
  }
  function seated(t=0) {
    const p=base(); p.hip=[0,12,-15]; p.chest=[0,28,2]; p.head=[0,51+sin(t)*.7,10];
    p.feet=[[8,0,16],[-8,0,16],[15,0,-10],[-15,0,-10]];
    p.tail=[-7*D,8*D,70*D,95*D+sin(t)*.15]; return p;
  }
  function asleep(t=0) {
    const p=base(), b=.5-.5*cos(t);
    p.hip=[6,12+b,-15]; p.chest=[-2,12+1.3*b,5]; p.head=[4,15+.7*b,22];
    p.headYaw=52*D; p.headPitch=10*D; p.headRoll=14*D;
    p.feet=[[13,0,9],[-4,0,16],[17,0,1],[-9,0,-10]];
    p.tail=[-10*D,0,84*D,(140+5*b)*D]; p.eye=0; p.zzz=1; return p;
  }
  function bow() {
    const p=base(); p.hip=[0,33.5,-19]; p.chest=[0,11.5,7]; p.head=[0,25,21];
    p.headPitch=-14*D; p.feet=[[11,0,40],[-11,0,40],[11,0,-18],[-11,0,-18]];
    p.tail=[96*D,40*D,0,0]; p.eye=.05; p.ears=12*D; return p;
  }
  function gait(t, run) {
    const p=base(), offsets=run?[.51,.43,0,.07]:[.25,.75,0,.5], duty=run?.27:.62;
    p.feet=p.feet.map((v,i)=>{
      const u=(t-offsets[i]+1)%1, swing=Math.max(0,(u-duty)/(1-duty));
      const lift=Math.pow(Math.max(0,Math.sin(PI*Math.pow(swing,.85))),1.25);
      return [v[0]*.86, (run?13:10)*lift, v[2]+(.5*duty-u+smooth(swing))*(run?90:40)];
    });
    if(run){
      const up=3+3*cos(2*t-.74), ext=cos(t-.36);
      p.hip=[0,26+up+4.5*cos(t-.86),-16-4.5*ext]; p.chest=[0,27+up+4*cos(t-.3),14+5*ext];
      p.head=[0,47+up+2.6*ext,27+5*ext]; p.headPitch=(7-6*cos(t-.42))*D;
      p.tail=[(20+13*cos(t-.16))*D,(12+28*cos(t-.42))*D,5*sin(t)*D,10*sin(t-.15)*D]; p.ears=22*D;
    }else{
      const bob=1.3*cos(2*t-.62); p.hip=[1.6*cos(t-.31),27.4+bob,-16.5];
      p.chest=[1.4*cos(t-.56),29-bob,14]; p.head=[sin(t),51-bob,24];
      p.tail=[55*D,(45+9*sin(t))*D,15*sin(t-.15)*D,18*sin(t-.3)*D];
    } return p;
  }
  function swat(t, which) {
    const rest=idle(0), wind=base(), hit=base(), recover=idle(0), both=which==='both', sign=which==='right'?-1:1;
    wind.hip=[0,21,-14]; wind.chest=[both?0:-4*sign,both?43:36,5];
    wind.head=[both?0:-9*sign,both?65:57,12]; wind.headRoll=both?0:-14*D*sign;
    hit.chest=[0,20,18]; hit.head=[0,38,26]; hit.headPitch=16*D; hit.ears=25*D;
    for(let i=0;i<2;i++) if(both || i===(which==='right'?1:0)) {
      wind.feet[i]=[(i===0?1:-1)*36,55,14]; hit.feet[i]=[(i===0?1:-1)*7,0,40];
      recover.feet[i]=[(i===0?1:-1)*10,6,25];
    }
    wind.tail[0]=25*D; hit.tail[0]=70*D;
    return sequence(t,[[0,rest],[.24,wind],[.4,hit],[.55,hit],[.76,recover],[1,rest]]);
  }
  function sample(name, seconds, options={}) {
    if(name==='drag') {
      const p=bow(), phase=seconds*2.7;
      p.head=[0,29,25]; p.eye=1; p.tail[3]=sin(phase)*.2;
      p.feet[2][2]+=sin(phase)*5; p.feet[3][2]-=sin(phase)*5; return p;
    }
    const clip=CLIPS[name]||CLIPS.idle, t=clip[2]?((seconds/clip[1])%1+1)%1:clamp(seconds/clip[1]);
    let p;
    if(name==='walk'||name==='run') p=gait(t,name==='run');
    else if(name==='sit'||name==='loading') {
      p=seated(t); p.eye=1-pulse(t,.4,.035); p.headRoll=sin(t)*.07;
      if(name==='loading'){p.spinner=1; p.headRoll=sin(2*t)*.17;}
    }else if(name==='sleep') p=asleep(t);
    else if(name==='lie') p=sequence(t,[[0,idle(0)],[.3,seated(0)],[.68,blend(seated(0),asleep(0),.7)],[1,asleep(0)]]);
    else if(name==='wake') {
      const peek=asleep(0); peek.head=[8,25,22]; peek.eye=.55; peek.zzz=0;
      p=sequence(t,[[0,asleep(0)],[.17,peek],[.34,blend(base(),bow(),.35)],[.53,bow()],[.68,bow()],[.88,idle(0)],[1,idle(0)]]);
      p.headRoll+=sin(18*t)*.18*pulse(t,.82,.1);
    }else if(name==='stretch') p=sequence(t,[[0,idle(0)],[.2,bow()],[.55,bow()],[.8,blend(base(),seated(),.35)],[1,idle(0)]]);
    else if(['left','right','both'].includes(name)) p=swat(t,name);
    else if(name==='purr') {
      p=seated(); p.happy=1; p.eye=.25; p.hearts=Math.sin(PI*t); p.yaw=TAU*smooth((t-.18)/.65);
      p.headRoll=sin(4*t)*.13; p.chest[1]+=sin(16*t)*.5; p.tail[3]+=sin(3*t)*.2;
    }else if(name==='dizzy') {
      const fall=base(); fall.roll=PI*.5; fall.lift=3; fall.pivot=18; fall.eye=1; fall.stars=1;
      fall.feet=fall.feet.map(v=>[v[0]*1.3,18,v[2]]);
      p=sequence(t,[[0,base()],[.3,base()],[.48,fall],[.74,fall],[.86,blend(fall,base(),.45)],[1,base()]]);
      p.yaw=TAU*2*smooth(t/.4); p.lift+=16*pulse(t,.34,.15); p.stars=Math.max(p.stars,pulse(t,.64,.34));
      p.headRoll+=sin(8*t)*.17*p.stars;
    }else if(name==='meow') {
      p=seated(); p.mouth=pulse(t,.46,.3); p.headPitch=-.23*p.mouth; p.eye=1-.45*p.mouth;
    }else if(name==='roll') {
      p=base(); p.roll=TAU*t*(options.direction===-1?-1:1); p.pivot=18;
      p.feet=p.feet.map(v=>[v[0],14*Math.sin(PI*t),v[2]]); p.head[1]-=5*Math.sin(PI*t);
      p.lift=7*Math.sin(PI*t); p.tail[0]=.2; p.tail[1]=0;
    }else p=idle(t);
    return p;
  }
  function skeleton(p, heading=0) {
    const world=v=>add(rotate([v[0],(v[1]-p.pivot)*p.squash,v[2]],p.yaw+heading,p.pitch,p.roll),[0,p.pivot+p.lift,0]);
    const headRotation=v=>rotate(v,p.headYaw,p.headPitch,p.headRoll);
    const face=v=>world(add(p.head,headRotation(v)));
    const hip=world(p.hip), chest=world(p.chest), head=world(p.head);
    const shapes=[];
    const ball=(at,r,part=0,along=0,axes=null)=>shapes.push({at,r,part,along,axes});
    function tube(a,b,r1,r2,part,steps=6,ctl=null) {
      for(let i=0;i<=steps;i++){
        const t=i/steps, at=ctl?mix(mix(a,ctl,t),mix(ctl,b,t),t):mix(a,b,t);
        ball(at,[r1+(r2-r1)*t,r1+(r2-r1)*t,r1+(r2-r1)*t],part,t);
      }
    }
    tube(hip,chest,15.5,14.5,0,8,world(mix(p.hip,p.chest,.5).map((v,i)=>v+(i===1?4:0))));
    tube(chest,head,13,12,0,6);
    const feet=[];
    p.feet.forEach((v,i)=>{
      const s=i%2===0?1:-1, front=i<2, source=front?p.chest:p.hip;
      const a=add(source,[s*8.6,-4,0]), b=add(v,[0,4.6,0]);
      // Bend elbow and hock on opposite sides; lengths remain bounded near the target.
      const delta=add(b,mul(a,-1)), dir=unit(delta), side=unit(cross(dir,[1,0,0]));
      const bend=Math.sqrt(Math.max(0,12*12-Math.min(24,length(delta))**2/4));
      const knee=add(mix(a,b,.5),mul(side,bend*(front?-1:1)));
      tube(world(a),world(b),front?7:8,5.1,i+2,9,world(add(mul(knee,2),mul(add(a,b),-.5))));
      const foot=world(add(b,[0,0,2])); feet.push(foot);
      ball(foot,[5.3,4.5,7],i+2,1,[world([1,p.pivot,0]).map((v,j)=>v-world([0,p.pivot,0])[j]),world([0,p.pivot+1,0]).map((v,j)=>v-world([0,p.pivot,0])[j]),world([0,p.pivot,1]).map((v,j)=>v-world([0,p.pivot,0])[j])]);
    });
    let tail=add(p.hip,[0,6,-9]);
    for(let i=0;i<15;i++) {
      const t=i/14, lift=p.tail[0]+p.tail[1]*t, side=p.tail[2]+p.tail[3]*t;
      tail=add(tail,[Math.sin(side)*Math.cos(lift)*3.1,Math.sin(lift)*3.1,-Math.cos(side)*Math.cos(lift)*3.1]);
      ball(world(tail),[3.8-t*1.6,3.8-t*1.6,3.8-t*1.6],6,t);
    }
    const axes=[[1,0,0],[0,1,0],[0,0,1]].map(v=>add(face(v),mul(head,-1)));
    ball(head,[21,18,18],1,0,axes);
    for(const s of [-1,1]) for(let i=0;i<=9;i++) {
      const t=i/9, local=[s*(13+2*t),10+23*t,0-4*t-8*p.ears*t];
      ball(face(local),[7*(1-t)+.3,7*(1-t)+.3,6*(1-t)+.3],7,t,axes);
    }
    return {shapes,face,world,head,feet};
  }
  // Orthographic ellipsoids with a depth buffer: turning hides the far eye,
  // paws can pass in front of the head, and the tail can curl around the body.
  // Reused typed arrays keep animation independent of desktop rendering/GC.
  class Renderer {
    constructor(size=192) {
      this.size=size; this.scale=size/150; this.origin=[size*.5,size*.64];
      const n=size*size; this.depth=new Float32Array(n); this.edge=new Float32Array(n);
      this.part=new Uint8Array(n); this.along=new Float32Array(n); this.rgba=new Uint8ClampedArray(n*4);
    }
    project(v){return [v[0],.3746066*v[2]-.9271839*v[1],.9271839*v[2]+.3746066*v[1]];}
    screen(v){const p=this.project(v); return [this.origin[0]+p[0]*this.scale,this.origin[1]+p[1]*this.scale,p[2]];}
    ellipsoid(shape) {
      const {at,r,part,along}=shape, a=shape.axes||[[1,0,0],[0,1,0],[0,0,1]];
      const m=a.map((v,i)=>this.project(mul(v,r[i]))), x=m.map(v=>v[0]), y=m.map(v=>v[1]), z=m.map(v=>v[2]);
      const xx=dot(x,x), yy=dot(y,y), xy=dot(x,y), det=xx*yy-xy*xy;
      if(det<1e-8)return;
      const ia=yy/det, ib=-xy/det, ic=xx/det, zx=dot(z,x), zy=dot(z,y);
      const sx=ia*zx+ib*zy, sy=ib*zx+ic*zy, chord=length(z.map((v,i)=>v-x[i]*sx-y[i]*sy));
      const c=this.screen(at), scale=this.scale, w=this.size, pad=3.1;
      const rx=(Math.sqrt(xx)+pad)*scale, ry=(Math.sqrt(yy)+pad)*scale;
      const x0=Math.max(0,Math.floor(c[0]-rx)), x1=Math.min(w-1,Math.ceil(c[0]+rx));
      const y0=Math.max(0,Math.floor(c[1]-ry)), y1=Math.min(w-1,Math.ceil(c[1]+ry));
      for(let j=y0;j<=y1;j++)for(let i=x0;i<=x1;i++){
        const dx=(i+.5-c[0])/scale, dy=(j+.5-c[1])/scale, gx=ia*dx+ib*dy, gy=ib*dx+ic*dy;
        const norm=Math.max(0,dx*gx+dy*gy), edge=norm<1e-7?Math.min(r[0],r[1]):(1-Math.sqrt(norm))*Math.sqrt(norm/(gx*gx+gy*gy));
        const n=j*w+i; if(edge>this.edge[n])this.edge[n]=edge;
        if(edge<-.6)continue;
        const depth=c[2]+sx*dx+sy*dy+chord*Math.sqrt(Math.max(0,1-norm));
        if(depth>this.depth[n]){this.depth[n]=depth;this.part[n]=part;this.along[n]=along;}
      }
    }
    ink(x,y,z,rgb,radius=1,opacity=1,occlude=false) {
      const w=this.size, R=Math.ceil(radius+1);
      for(let j=Math.max(0,Math.floor(y)-R);j<=Math.min(w-1,Math.ceil(y)+R);j++)for(let i=Math.max(0,Math.floor(x)-R);i<=Math.min(w-1,Math.ceil(x)+R);i++) {
        const n=j*w+i; if(occlude&&this.depth[n]>z+2)continue;
        const alpha=clamp(radius+.6-Math.hypot(i+.5-x,j+.5-y))*opacity;
        if(!alpha)continue;
        const k=n*4, old=this.rgba[k+3]/255, out=alpha+old*(1-alpha);
        for(let c=0;c<3;c++)this.rgba[k+c]=(rgb[c]*alpha+this.rgba[k+c]*old*(1-alpha))/out;
        this.rgba[k+3]=255*out;
      }
    }
    line(points,rgb,width=1,occlude=false,opacity=1) {
      for(let j=1;j<points.length;j++) {
        const a=points[j-1],b=points[j], steps=Math.max(1,Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])*1.2));
        for(let i=0;i<=steps;i++){const p=mix(a,b,i/steps);this.ink(p[0],p[1],p[2],rgb,width,opacity,occlude);}
      }
    }
    render(p,heading=0,coat='black',time=0) {
      this.depth.fill(-1e4);this.edge.fill(-1e4);this.rgba.fill(0);
      const rig=skeleton(p,heading), w=this.size, sc=this.scale, ginger=coat==='ginger';
      rig.shapes.forEach(s=>this.ellipsoid(s));
      const body=ginger?[234,145,51]:[6,7,6], outline=[249,248,238];
      for(let y=0;y<w;y++)for(let x=0;x<w;x++) {
        const n=y*w+x,k=n*4,e=this.edge[n], a=clamp((e+2.3)*sc+.5);
        if(a>0){
          const fill=clamp(e*sc+.5), striped=ginger&&((this.part[n]===6&&Math.floor(this.along[n]*7)%2===0)||(this.part[n]===0&&this.along[n]>.1&&Math.floor(this.along[n]*8)%3===1));
          const color=striped?[154,82,32]:body;
          for(let c=0;c<3;c++)this.rgba[k+c]=outline[c]*(1-fill)+color[c]*fill;
          this.rgba[k+3]=255*a;
        }else{
          const dx=(x-this.origin[0])/(27*sc), dy=(y-this.origin[1])/(8*sc);
          const shadow=Math.exp(-(dx*dx+dy*dy)*2)*.14*clamp(1-p.lift/35);
          this.rgba[k+3]=255*shadow;
        }
      }
      const head=v=>this.screen(rig.face(v)), eyeColor=ginger?[91,57,25]:[237,193,66];
      const facePoint=(x,y)=>[x,y,18*Math.sqrt(Math.max(0,1-(x/21)**2-(y/18)**2))+.7];
      for(const side of [-1,1]){
        const points=[];
        if(p.eye<.2||p.happy){for(let i=0;i<=16;i++){const t=i/16;points.push(head(facePoint(side*8+(t-.5)*8,-1+Math.sin(PI*t)*(p.happy?2:-2))));}}
        else for(let i=0;i<=40;i++){
          const a=TAU*i/40, radius=p.stars>.4?4*i/40:4.2;
          points.push(head(facePoint(side*8+Math.cos(a*(p.stars>.4?2:1))*radius,-1+Math.sin(a*(p.stars>.4?2:1))*radius*p.eye)));
        }
        this.line(points,eyeColor,sc*.75,true);
      }
      if(ginger){
        for(const x of [-7,0,7])this.line([head(facePoint(x,14)),head(facePoint(x*.7,6))],[153,80,31],sc*1.2,true);
        this.ink(...head(facePoint(0,-6)),[103,56,35],sc*1.1,1,true);
      }
      if(p.mouth>.03){
        const points=[];for(let i=0;i<=28;i++)points.push(head(facePoint(Math.cos(TAU*i/28)*2,-8+Math.sin(TAU*i/28)*4*p.mouth)));
        this.line(points,ginger?[106,50,33]:[242,154,151],sc*.8,true);
      }
      const h=this.screen(rig.head), gold=[237,193,66];
      if(p.spinner)for(let i=0;i<8;i++){
        const a=TAU*i/8+time*5; this.ink(h[0]+Math.cos(a)*10*sc,h[1]-34*sc+Math.sin(a)*5*sc,1e4,gold,sc*1.5,.3+.7*i/8);
      }
      if(p.zzz)for(let i=0;i<3;i++){
        const u=(time*.25+i*.3)%1,x=h[0]+17*sc+u*12*sc,y=h[1]-12*sc-u*22*sc,s=sc*(2+u*2);
        this.line([[x,y,1e4],[x+s,y,1e4],[x,y+s,1e4],[x+s,y+s,1e4]],gold,sc*.65,false,Math.sin(PI*u)*p.zzz);
      }
      if(p.hearts)for(let i=0;i<3;i++){
        const u=(time*.5+i/3)%1, x=h[0]+(i-1)*23*sc,y=h[1]-(20+u*20)*sc, points=[];
        for(let j=0;j<=30;j++){
          const a=TAU*j/30;points.push([x+Math.sin(a)**3*4*sc,y-(13*Math.cos(a)-5*Math.cos(2*a)-2*Math.cos(3*a)-Math.cos(4*a))*.3*sc,1e4]);
        } this.line(points,gold,sc*.7,false,p.hearts*(1-u));
      }
      if(p.stars)for(let i=0;i<4;i++){
        const a=time*3+i*PI/2,x=h[0]+Math.cos(a)*27*sc,y=h[1]-23*sc+Math.sin(a)*7*sc,pts=[];
        for(let j=0;j<=10;j++){const b=j*PI/5,r=(j%2?1.8:4)*sc;pts.push([x+Math.cos(b)*r,y+Math.sin(b)*r,1e4]);}
        this.line(pts,gold,sc*.6,false,p.stars);
      }
      return this.rgba;
    }
  }
  const api={CLIPS, sample, blend, skeleton, Renderer};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.ProrabCat=api;
})(typeof window!=='undefined'?window:globalThis);
