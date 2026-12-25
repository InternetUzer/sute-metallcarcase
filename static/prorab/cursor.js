/* Prorab cursor controller: passive mouse observation, bounded local animation.
 * Native pointer / selection / drawing / context menus are never intercepted. */
(function (root) {
  'use strict';
  const Cat = typeof module !== 'undefined' && module.exports ? require('./cursor-cat.js') : root.ProrabCat;
  function mount(win, doc, art=Cat) {
    const app=doc.getElementById('prorab'), panel=doc.getElementById('pp-cursor-options');
    const layer=doc.getElementById('pp-cursor-layer'), pet=doc.getElementById('pp-cursor-pet');
    const point=doc.getElementById('pp-cursor-point'), catBox=doc.getElementById('pp-cursor-cat');
    const markBox=doc.getElementById('pp-cursor-highlight'), status=doc.getElementById('pp-cursor-status');
    const coatBox=doc.getElementById('pp-cursor-coat'), clipBox=doc.getElementById('pp-cursor-clip'), play=doc.getElementById('pp-cursor-play');
    if(!app||!panel||!layer||!pet||!point||!catBox||!markBox||!coatBox||!clipBox||!play)return null;
    const key='prorab.'+(app.dataset.store?app.dataset.store+'.':'')+'cursor.v1';
    const fine=win.matchMedia('(any-pointer: fine)'), reduced=win.matchMedia('(prefers-reduced-motion: reduce)');
    const now=()=>win.performance.now(), defaults=()=>({cat:true,highlight:true,coat:'black'});
    let prefs=defaults(), storage, ctx, renderer, pixels;
    try { storage=win.localStorage; } catch (_) { /* session-only preferences */ }
    try {
      if(art){ctx=pet.getContext('2d',{alpha:true});renderer=new art.Renderer(160);pet.width=pet.height=renderer.size;pixels=ctx.createImageData(renderer.size,renderer.size);}
    }catch(_){ctx=null;}
    function read(){
      try {
        const v=JSON.parse(storage.getItem(key));
        return {cat:typeof v.cat==='boolean'?v.cat:true,highlight:typeof v.highlight==='boolean'?v.highlight:true,coat:v.coat==='ginger'?'ginger':'black'};
      }catch(_){return defaults();}
    }
    prefs=read();
    let raf=0,timer=0,busyTimer=0,down=null,last=null,position=null,destroyed=false;
    let clip='idle',start=now(),until=0,lastActivity=start,lastFrame=start,heading=-.5,direction=1;
    let previousPose=null,transition=null,busy=false,observer=null,history=[],lastShake=-Infinity,lastPaint=-Infinity;
    const listeners=[],rings=[],passive={capture:true,passive:true},size=96;
    const on=(target,type,fn,options)=>{target.addEventListener(type,fn,options);listeners.push(()=>target.removeEventListener(type,fn,options));};
    const place=(el,x,y)=>{el.style.transform='translate3d('+x.toFixed(2)+'px,'+y.toFixed(2)+'px,0)';};
    const canCat=()=>!destroyed&&!doc.hidden&&prefs.cat&&ctx&&fine.matches&&last&&last.type==='mouse';
    const normalAngle=a=>Math.atan2(Math.sin(a),Math.cos(a));
    function cancel(){win.cancelAnimationFrame(raf);raf=0;win.clearTimeout(timer);timer=0;}
    function stopCat(){cancel();pet.hidden=true;position=null;previousPose=null;transition=null;until=0;clip='idle';pet.dataset.state=clip;}
    function clearRings(){for(const r of rings){win.clearTimeout(r.timer);r.el.hidden=true;r.el.classList.remove('pp-ring-active');}}
    function hide(){stopCat();point.hidden=true;clearRings();last=null;down=null;history=[];}
    function kick(){win.clearTimeout(timer);timer=0;if(canCat()&&!raf)raf=win.requestAnimationFrame(frame);}
    function changeClip(name,t,locked=0){
      if(name!==clip){transition=previousPose?{pose:previousPose,at:t}:null;clip=name;start=t;pet.dataset.state=name;}
      until=locked; return start;
    }
    function action(name,duration){
      if(!canCat()||reduced.matches)return;
      const t=now();transition=previousPose?{pose:previousPose,at:t}:null;clip=name;start=t;
      until=t+(duration||art.CLIPS[name][1]*1000);pet.dataset.state=name;lastActivity=t;kick();
    }
    function target(){return {
      x:Math.max(0,last.x+size+14<win.innerWidth?last.x+14:last.x-size-14),
      y:Math.max(0,last.y+size+10<win.innerHeight?last.y+10:last.y-size-10)
    };}
    function frame(){
      raf=0;if(!canCat()){stopCat();return;}
      if(!reduced.matches&&now()-lastPaint<1000/30){timer=win.setTimeout(()=>{timer=0;kick();},1000/30-(now()-lastPaint));return;}
      const t=now(),dt=Math.max(.001,Math.min(.08,(t-lastFrame)/1000));lastFrame=t;
      const to=target();if(!position||reduced.matches)position={...to};
      const dx=to.x-position.x,dy=to.y-position.y,distance=Math.hypot(dx,dy),moving=distance>.7;
      if(moving){const gain=1-Math.exp(-dt*14);position.x+=dx*gain;position.y+=dy*gain;}
      else position=to;
      if(moving&&!reduced.matches){const aim=Math.atan2(dx,dy/.3746066);heading+=normalAngle(aim-heading)*Math.min(1,dt*12);}
      else if(t-lastActivity>1600)heading+=normalAngle(-.35-heading)*Math.min(1,dt*2);
      if(reduced.matches){clip='idle';until=0;transition=null;}
      else if(down&&down.drag)changeClip('drag',t);
      else if(!until||t>=until){
        const rest=t-lastActivity;
        if(moving)changeClip(distance>55?'run':'walk',t);
        else if(busy)changeClip('loading',t);
        else if(rest<2000)changeClip('idle',t);
        else if(rest<5000)changeClip('sit',t);
        else if(rest<7100){changeClip('lie',t);start=lastActivity+5000;}
        else changeClip('sleep',t);
      }
      const seconds=reduced.matches?0:(t-start)/1000;
      let pose=art.sample(clip,clip==='roll'?seconds%.64:seconds,{direction});
      if(transition){const u=Math.min(1,(t-transition.at)/120);pose=art.blend(transition.pose,pose,u*u*(3-2*u));if(u>=1)transition=null;}
      previousPose=pose;
      pixels.data.set(renderer.render(pose,reduced.matches?-.5:heading,prefs.coat,reduced.matches?0:t/1000));
      ctx.putImageData(pixels,0,0);place(pet,position.x,position.y);pet.hidden=false;pet.dataset.state=clip;
      lastPaint=t;
      if(!reduced.matches){
        // 30 fps while active; quiet breathing 8 fps, sleeping 4 fps. Never re-render
        // the application, poll the Disk, or run animation in hidden tabs.
        const interval=moving||until||transition||['walk','run','drag','lie','loading'].includes(clip)?1000/30:clip==='sleep'?250:125;
        timer=win.setTimeout(()=>{timer=0;kick();},Math.max(16,interval-(now()-t)));
      }
    }
    function drawPoint(){point.hidden=!prefs.highlight||!last||last.type==='touch'||doc.hidden;if(!point.hidden)place(point,last.x,last.y);}
    function shake(t,x,y){
      history.push({t,x,y});history=history.filter(p=>t-p.t<650).slice(-24);
      if(history.length<6||t-lastShake<4000||down||reduced.matches)return;
      let reversals=0,travel=0,prev=null,minX=x,maxX=x,minY=y,maxY=y;
      for(let i=1;i<history.length;i++){
        const a=history[i-1],b=history[i],v={x:b.x-a.x,y:b.y-a.y},d=Math.hypot(v.x,v.y);
        minX=Math.min(minX,b.x);maxX=Math.max(maxX,b.x);minY=Math.min(minY,b.y);maxY=Math.max(maxY,b.y);
        if(d<6)continue;
        travel+=d;if(prev&&prev.x*v.x+prev.y*v.y<-.4*Math.hypot(prev.x,prev.y)*d)reversals++;prev=v;
      }
      if(reversals>=4&&travel>100){lastShake=t;history=[];action(Math.max(maxX-minX,maxY-minY)>115||travel>650?'dizzy':'purr');}
    }
    function move(e){
      if(doc.hidden||destroyed||!Number.isFinite(e.clientX)||!Number.isFinite(e.clientY))return;
      const old=last,t=now();last={x:e.clientX,y:e.clientY,type:e.pointerType||'mouse'};
      if(down&&e.buttons===0)down=null;
      if(down&&Math.hypot(last.x-down.x,last.y-down.y)>8)down.drag=true;
      drawPoint();if(!canCat()){stopCat();return;}
      if(!old||Math.hypot(last.x-old.x,last.y-old.y)>.2){
        if(clip==='sleep')action('wake');
        if(clip==='wake'&&old&&Math.hypot(last.x-old.x,last.y-old.y)>180)until=0;
        lastActivity=t;shake(t,last.x,last.y);
      }
      kick();
    }
    function ring(x,y){
      if(!prefs.highlight||doc.hidden)return;
      let r=rings.find(r=>r.el.hidden);
      if(!r&&rings.length<4){const el=doc.createElement('div');el.className='pp-click-ring';layer.append(el);r={el,timer:0};rings.push(r);}
      if(!r){r=rings.shift();rings.push(r);}win.clearTimeout(r.timer);r.el.classList.remove('pp-ring-active');
      place(r.el,x,y);r.el.hidden=false;void r.el.offsetWidth;r.el.classList.add('pp-ring-active');
      r.timer=win.setTimeout(()=>{r.el.hidden=true;r.el.classList.remove('pp-ring-active');},500);
    }
    function apply(){
      catBox.checked=prefs.cat;markBox.checked=prefs.highlight;coatBox.value=prefs.coat;
      catBox.disabled=!ctx;coatBox.disabled=!ctx;play.disabled=!ctx;
      if(!canCat())stopCat();else kick();drawPoint();if(!prefs.highlight)clearRings();
    }
    function change(){
      prefs={cat:catBox.checked,highlight:markBox.checked,coat:coatBox.value==='ginger'?'ginger':'black'};apply();
      try {const value=JSON.stringify(prefs);storage.setItem(key,value);if(storage.getItem(key)!==value)throw Error('not saved');status.textContent='Настройки сохранены в этом браузере.';}
      catch(_){status.textContent='Настройки действуют до закрытия страницы: браузер не разрешил их сохранить.';}
    }
    function detectBusy(){
      busyTimer=0;
      const nodes=app.querySelectorAll('[aria-busy="true"], button:disabled, .pp-status, .pp-muted, :scope > .pp-card');
      const next=Array.from(nodes).some(el=>el.getAttribute('aria-busy')==='true'||/^(Загружа|Загружает|Обновляю|Сохраня|Создаю|Шифрую|Проверяю|Формирую|Синхронизирую)/.test((el.textContent||'').trim()));
      if(next!==busy){busy=next;kick();}
    }
    if(win.MutationObserver){
      observer=new win.MutationObserver(()=>{if(!busyTimer&&!doc.hidden&&prefs.cat)busyTimer=win.setTimeout(detectBusy,250);});
      observer.observe(app,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['disabled','aria-busy']});detectBusy();
    }
    on(doc,'pointermove',move,passive);
    on(doc,'pointerdown',e=>{
      if(panel.open&&!panel.contains(e.target))panel.open=false;
      move(e);if(!last||doc.hidden)return;
      lastActivity=now();history=[];
      if(e.button===0)down={x:e.clientX,y:e.clientY,drag:false};
      ring(e.clientX,e.clientY);
      if(e.button===0||e.button===1||e.button===2)action(e.button===1?'both':e.button===2?'right':'left');
    },passive);
    on(doc,'pointerup',e=>{down=null;if(e.pointerType==='touch')point.hidden=true;lastActivity=now();kick();},passive);
    on(doc,'pointercancel',hide,passive);on(doc,'pointerout',e=>{if(!e.relatedTarget)hide();},passive);
    on(doc,'wheel',e=>{
      if(e.ctrlKey||!canCat()||reduced.matches)return;
      const d=Math.abs(e.deltaX||0)>Math.abs(e.deltaY||0)?e.deltaX:e.deltaY;
      const next=d<0?-1:1,t=now();
      if(clip!=='roll'||direction!==next||t>=until){direction=next;action('roll');}
      else until=start+Math.ceil((t-start+350)/640)*640;
      lastActivity=t;kick();
    },passive);
    on(doc,'keydown',e=>{
      if(e.key==='Escape'){panel.open=false;until=0;kick();}
      if(e.key==='Tab')hide();
      if(e.key==='AudioVolumeUp'||e.key==='AudioVolumeDown')action('meow');
    });
    on(doc,'visibilitychange',()=>{if(doc.hidden){hide();win.clearTimeout(busyTimer);busyTimer=0;}else if(observer)detectBusy();});
    on(win,'blur',hide);on(win,'pagehide',hide);on(win,'resize',hide);
    on(win,'storage',e=>{if(e.key===key||e.key===null){prefs=read();apply();}});
    on(fine,'change',apply);on(reduced,'change',()=>{cancel();apply();});
    on(catBox,'change',change);on(markBox,'change',change);on(coatBox,'change',change);
    for(const [name,v] of Object.entries(art?art.CLIPS:{})){const option=doc.createElement('option');option.value=name;option.textContent=v[0];clipBox.append(option);}
    on(play,'click',()=>{
      if(!fine.matches){status.textContent='Кот появляется при работе с мышью. Подсветка нажатий работает и на телефоне.';return;}
      if(!prefs.cat){status.textContent='Для просмотра включите галочку «Кот-курсор».';return;}
      if(reduced.matches){status.textContent='Анимации отключены настройкой «Уменьшение движения» вашего устройства.';return;}
      if(!last)last={x:Math.min(win.innerWidth-120,win.innerWidth/2),y:80,type:'mouse'};
      const name=Object.hasOwn(art.CLIPS,clipBox.value)?clipBox.value:'idle';action(name);panel.open=false;
    });
    apply();panel.hidden=false;if(!ctx)status.textContent='Браузер не поддержал отрисовку кота. Подсветка клика работает.';
    return {destroy(){destroyed=true;hide();win.clearTimeout(busyTimer);observer?.disconnect();listeners.splice(0).forEach(off=>off());rings.forEach(r=>r.el.remove());panel.hidden=true;}};
  }
  if(typeof module!=='undefined'&&module.exports)module.exports={mount};else mount(root,root.document);
})(typeof window!=='undefined'?window:globalThis);
