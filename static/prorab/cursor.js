/* Original vector cat companion inspired by cat-cursor-xi.vercel.app.
 * No third-party code, assets, audio, telemetry or network requests.
 * Passive input observation; native pointer/text/crosshair cursors remain intact.
 */
(function (root) {
  'use strict';
  function mount(win, doc) {
    const app = doc.getElementById('prorab'), panel = doc.getElementById('pp-cursor-options');
    const layer = doc.getElementById('pp-cursor-layer'), pet = doc.getElementById('pp-cursor-pet');
    const point = doc.getElementById('pp-cursor-point'), catBox = doc.getElementById('pp-cursor-cat');
    const markBox = doc.getElementById('pp-cursor-highlight'), status = doc.getElementById('pp-cursor-status');
    if (!app || !panel || !layer || !pet || !point || !catBox || !markBox) return null;
    const key = 'prorab.' + (app.dataset.store ? app.dataset.store + '.' : '') + 'cursor.v1';
    const fine = win.matchMedia('(any-pointer: fine)'), reduced = win.matchMedia('(prefers-reduced-motion: reduce)');
    const defaults = () => ({ cat: true, highlight: true });
    let prefs = defaults(), storage;
    try { storage = win.localStorage; } catch (_) { /* session-only preferences */ }
    function read() {
      try {
        const value = JSON.parse(storage.getItem(key));
        return { cat: typeof value.cat === 'boolean' ? value.cat : true, highlight: typeof value.highlight === 'boolean' ? value.highlight : true };
      } catch (_) { return defaults(); }
    }
    prefs = read();
    let raf = 0, sleepTimer = 0, actionTimer = 0, down = null, last = null, position = null, destroyed = false;
    const listeners = [], rings = [];
    const on = (target, type, fn, options) => { target.addEventListener(type, fn, options); listeners.push(() => target.removeEventListener(type, fn, options)); };
    const passive = { capture: true, passive: true };
    const state = value => { pet.dataset.state = value; };
    const place = (el, x, y) => { el.style.transform = 'translate3d(' + x.toFixed(2) + 'px,' + y.toFixed(2) + 'px,0)'; };
    const canCat = () => !destroyed && !doc.hidden && prefs.cat && fine.matches && last && last.type === 'mouse';
    function stopCat() {
      win.cancelAnimationFrame(raf); raf = 0;
      win.clearTimeout(sleepTimer); sleepTimer = 0;
      win.clearTimeout(actionTimer); actionTimer = 0;
      pet.hidden = true; position = null; state('idle');
    }
    function clearRings() { for (const r of rings) { win.clearTimeout(r.timer); r.el.hidden = true; r.el.classList.remove('pp-ring-active'); } }
    function hide() { stopCat(); point.hidden = true; clearRings(); last = null; down = null; }
    function idleSoon() {
      win.clearTimeout(sleepTimer);
      if (!canCat()) { sleepTimer = 0; return; }
      sleepTimer = win.setTimeout(() => { if (canCat() && !down) state('sleep'); }, 6000);
    }
    function target() {
      // The exact pointer remains visible. Keep the companion away from its hotspot,
      // switching sides at viewport edges instead of enlarging the page.
      return { x: Math.max(0, last.x + 68 < win.innerWidth ? last.x + 14 : last.x - 68),
        y: Math.max(0, last.y + 68 < win.innerHeight ? last.y + 12 : last.y - 66) };
    }
    function frame() {
      raf = 0;
      if (!canCat()) { stopCat(); return; }
      const t = target();
      if (!position || reduced.matches) position = t;
      const dx = t.x - position.x, dy = t.y - position.y;
      const moving = Math.abs(dx) + Math.abs(dy) > .6;
      if (moving) { position.x += dx * .32; position.y += dy * .32; }
      else position = t;
      place(pet, position.x, position.y); pet.hidden = false;
      if (!actionTimer) state(down && down.drag ? 'drag' : (moving && !reduced.matches ? 'walk' : 'idle'));
      if (moving) raf = win.requestAnimationFrame(frame);
    }
    function drawPoint() {
      point.hidden = !prefs.highlight || !last || last.type === 'touch' || doc.hidden;
      if (!point.hidden) place(point, last.x, last.y);
    }
    function move(e) {
      if (doc.hidden || destroyed || !Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
      const previous = last;
      last = { x: e.clientX, y: e.clientY, type: e.pointerType || 'mouse' };
      if (down && Math.hypot(last.x - down.x, last.y - down.y) > 5) down.drag = true;
      drawPoint();
      if (!canCat()) { stopCat(); return; }
      if (previous && Math.abs(last.x - previous.x) > 1) pet.dataset.facing = last.x > previous.x ? 'right' : 'left';
      idleSoon();
      if (!raf) raf = win.requestAnimationFrame(frame);
    }
    function action(name) {
      if (!canCat()) return;
      win.clearTimeout(actionTimer); state(name);
      actionTimer = win.setTimeout(() => { actionTimer = 0; if (canCat()) state(down && down.drag ? 'drag' : 'idle'); }, 260);
      idleSoon();
    }
    function ring(x, y) {
      if (!prefs.highlight || doc.hidden) return;
      let r = rings.find(r => r.el.hidden);
      if (!r && rings.length < 4) {
        const el = doc.createElement('div'); el.className = 'pp-click-ring'; layer.append(el);
        r = { el, timer: 0 }; rings.push(r);
      }
      if (!r) { r = rings.shift(); rings.push(r); }
      win.clearTimeout(r.timer); r.el.classList.remove('pp-ring-active');
      place(r.el, x, y); r.el.hidden = false;
      void r.el.offsetWidth; // restart this bounded, click-only animation
      r.el.classList.add('pp-ring-active');
      r.timer = win.setTimeout(() => { r.el.hidden = true; r.el.classList.remove('pp-ring-active'); }, 500);
    }
    function apply() {
      catBox.checked = prefs.cat; markBox.checked = prefs.highlight;
      if (!canCat()) stopCat(); else if (!raf) { idleSoon(); raf = win.requestAnimationFrame(frame); }
      drawPoint(); if (!prefs.highlight) clearRings();
    }
    function change() {
      prefs = { cat: catBox.checked, highlight: markBox.checked }; apply();
      try {
        storage.setItem(key, JSON.stringify(prefs));
        if (storage.getItem(key) !== JSON.stringify(prefs)) throw Error('not saved');
        status.textContent = 'Настройки сохранены в этом браузере.';
      } catch (_) { status.textContent = 'Настройки действуют до закрытия страницы: браузер не разрешил их сохранить.'; }
    }
    on(doc, 'pointermove', move, passive);
    on(doc, 'pointerdown', e => {
      if (panel.open && !panel.contains(e.target)) panel.open = false;
      move(e);
      if (!last || doc.hidden) return;
      down = { x: e.clientX, y: e.clientY, drag: false };
      ring(e.clientX, e.clientY); action(e.button === 2 ? 'right-tap' : 'tap');
    }, passive);
    on(doc, 'pointerup', e => { down = null; if (e.pointerType === 'touch') point.hidden = true; if (!actionTimer) state('idle'); idleSoon(); }, passive);
    on(doc, 'pointercancel', hide, passive);
    on(doc, 'pointerout', e => { if (!e.relatedTarget) hide(); }, passive);
    on(doc, 'wheel', () => action('scroll'), passive);
    on(doc, 'keydown', e => { if (e.key === 'Escape') panel.open = false; if (e.key === 'Tab') hide(); });
    on(doc, 'visibilitychange', () => { if (doc.hidden) hide(); });
    on(win, 'blur', hide); on(win, 'pagehide', hide); on(win, 'resize', hide);
    on(win, 'storage', e => { if (e.key === key || e.key === null) { prefs = read(); apply(); } });
    on(fine, 'change', apply); on(reduced, 'change', apply);
    on(catBox, 'change', change); on(markBox, 'change', change);
    apply(); panel.hidden = false;
    return { destroy() { destroyed = true; hide(); listeners.splice(0).forEach(off => off()); rings.forEach(r => r.el.remove()); panel.hidden = true; } };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { mount };
  else mount(root, root.document);
})(typeof window !== 'undefined' ? window : globalThis);
