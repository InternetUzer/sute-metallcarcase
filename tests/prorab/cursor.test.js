const test = require('node:test'), assert = require('node:assert/strict');
const { mount } = require('../../static/prorab/cursor.js');

class Target {
  constructor() { this.events = new Map(); this.children = []; this.dataset = {}; this.style = {}; this.hidden = true; this.classes = new Set(); this.classList = { add: c => this.classes.add(c), remove: c => this.classes.delete(c) }; }
  addEventListener(name, fn, options) { if (!this.events.has(name)) this.events.set(name, []); this.events.get(name).push({ fn, options }); }
  removeEventListener(name, fn) { this.events.set(name, (this.events.get(name) || []).filter(e => e.fn !== fn)); }
  fire(name, e = {}) { for (const h of this.events.get(name) || []) h.fn({ target: this, ...e }); }
  append(el) { this.children.push(el); el.parent = this; }
  contains(el) { return el === this || this.children.includes(el); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); }
}
function fixture(options = {}) {
  const win = new Target(), doc = new Target(), nodes = {};
  for (const id of ['prorab', 'pp-cursor-options', 'pp-cursor-layer', 'pp-cursor-pet', 'pp-cursor-point', 'pp-cursor-cat', 'pp-cursor-highlight', 'pp-cursor-status']) nodes[id] = new Target();
  nodes.prorab.dataset.store = options.scope || '';
  doc.hidden = false; doc.getElementById = id => nodes[id]; doc.createElement = () => new Target();
  const values = options.values || new Map();
  win.localStorage = { getItem: k => values.get(k) || null, setItem: (k, v) => { if (options.blocked) throw Error('storage blocked'); values.set(k, v); } };
  win.innerWidth = 1280; win.innerHeight = 800;
  const fine = new Target(), reduced = new Target(); fine.matches = options.fine !== false; reduced.matches = !!options.reduced;
  win.matchMedia = q => q.includes('reduced') ? reduced : fine;
  let next = 0, now = 0; const frames = new Map(), timers = new Map();
  win.requestAnimationFrame = fn => { frames.set(++next, fn); return next; }; win.cancelAnimationFrame = id => frames.delete(id);
  win.setTimeout = (fn, delay) => { timers.set(++next, { fn, at: now + delay }); return next; }; win.clearTimeout = id => timers.delete(id);
  function flush() { let n = 0; while (frames.size) { assert.ok(++n < 100, 'animation must settle instead of polling forever'); const batch = [...frames.values()]; frames.clear(); batch.forEach(fn => fn()); } return n; }
  function tick(ms) { now += ms; for (const [id, t] of [...timers]) if (t.at <= now && timers.has(id)) { timers.delete(id); t.fn(); } }
  const api = mount(win, doc);
  const move = (x, y, type = 'mouse') => doc.fire('pointermove', { clientX: x, clientY: y, pointerType: type });
  const set = (id, value) => { nodes[id].checked = value; nodes[id].fire('change'); };
  return { win, doc, nodes, values, fine, reduced, frames, timers, flush, tick, api, move, set };
}

test('cat follows mouse, settles without a permanent frame loop, and rests after inactivity', () => {
  const f = fixture(), pet = f.nodes['pp-cursor-pet'];
  assert.equal(f.nodes['pp-cursor-options'].hidden, false); assert.equal(pet.hidden, true);
  f.move(100, 120); f.flush(); assert.equal(pet.hidden, false);
  assert.equal(pet.style.transform, 'translate3d(114.00px,132.00px,0)');
  f.move(500, 300); assert.ok(f.flush() > 1); assert.equal(f.frames.size, 0);
  f.tick(6000); assert.equal(pet.dataset.state, 'sleep');
  f.move(1279, 799); f.flush(); assert.equal(pet.style.transform, 'translate3d(1211.00px,733.00px,0)');
});

test('click marks exact coordinates; drag, right click and wheel never cancel original events', () => {
  const f = fixture(), blocked = () => assert.fail('must not capture or cancel input');
  const event = { clientX: 120, clientY: 210, pointerType: 'mouse', button: 0, preventDefault: blocked, stopPropagation: blocked, setPointerCapture: blocked };
  f.doc.fire('pointerdown', event); f.flush();
  const ring = f.nodes['pp-cursor-layer'].children[0];
  assert.equal(ring.style.transform, 'translate3d(120.00px,210.00px,0)');
  assert.equal(f.nodes['pp-cursor-pet'].dataset.state, 'tap');
  f.move(180, 260); f.tick(270); f.flush(); assert.equal(f.nodes['pp-cursor-pet'].dataset.state, 'drag');
  f.doc.fire('pointerup', event); f.doc.fire('pointerdown', { ...event, button: 2 });
  assert.equal(f.nodes['pp-cursor-pet'].dataset.state, 'right-tap');
  f.doc.fire('wheel', event); assert.equal(f.nodes['pp-cursor-pet'].dataset.state, 'scroll');
  for (const type of ['pointermove', 'pointerdown', 'pointerup', 'wheel']) assert.ok(f.doc.events.get(type).every(e => e.options.passive));
  assert.equal(f.doc.events.has('contextmenu'), false);
});

test('checkbox preferences persist independently, disabling the cat and all click markers immediately', () => {
  const f = fixture(); f.move(200, 200); f.flush();
  f.set('pp-cursor-cat', false); assert.equal(f.nodes['pp-cursor-pet'].hidden, true); assert.equal(f.frames.size, 0);
  assert.equal(f.nodes['pp-cursor-point'].hidden, false);
  f.set('pp-cursor-highlight', false); assert.equal(f.nodes['pp-cursor-point'].hidden, true);
  f.doc.fire('pointerdown', { clientX: 200, clientY: 200 }); assert.equal(f.nodes['pp-cursor-layer'].children.length, 0);
  const next = fixture({ values: f.values });
  assert.equal(next.nodes['pp-cursor-cat'].checked, false); assert.equal(next.nodes['pp-cursor-highlight'].checked, false);
  assert.match(f.nodes['pp-cursor-status'].textContent, /сохранены/);
});

test('touch shows only a temporary ring; repeated clicks have a bounded number of elements', () => {
  const f = fixture({ fine: false });
  for (let i = 0; i < 20; i++) f.doc.fire('pointerdown', { clientX: i, clientY: 100, pointerType: 'touch' });
  assert.equal(f.nodes['pp-cursor-pet'].hidden, true); assert.equal(f.nodes['pp-cursor-point'].hidden, true);
  assert.equal(f.nodes['pp-cursor-layer'].children.length, 4); assert.equal(f.frames.size, 0);
  f.tick(501); assert.ok(f.nodes['pp-cursor-layer'].children.every(el => el.hidden)); assert.equal(f.timers.size, 0);
});

test('reduced motion moves directly; background, pointer exit and teardown stop pending work', () => {
  const f = fixture({ reduced: true }); f.move(20, 20); assert.equal(f.flush(), 1);
  f.move(900, 600); assert.equal(f.flush(), 1);
  f.doc.hidden = true; f.doc.fire('visibilitychange'); assert.equal(f.frames.size, 0); assert.equal(f.timers.size, 0);
  assert.equal(f.nodes['pp-cursor-pet'].hidden, true);
  f.doc.hidden = false; f.move(40, 40); f.flush(); f.doc.fire('pointerout', { relatedTarget: null });
  assert.equal(f.nodes['pp-cursor-point'].hidden, true);
  f.move(70, 70); f.api.destroy(); assert.equal(f.frames.size, 0); assert.equal(f.timers.size, 0);
  f.move(80, 80); assert.equal(f.frames.size, 0); assert.equal(f.nodes['pp-cursor-options'].hidden, true);
});

test('blocked storage does not prevent toggling, and corrupt preferences fall back safely', () => {
  const f = fixture({ blocked: true, values: new Map([['prorab.cursor.v1', '{invalid']]) });
  assert.equal(f.nodes['pp-cursor-cat'].checked, true);
  f.set('pp-cursor-cat', false); assert.equal(f.nodes['pp-cursor-cat'].checked, false);
  assert.match(f.nodes['pp-cursor-status'].textContent, /не разрешил/);
});

test('preferences synchronize between tabs and preview preferences do not change the live workspace', () => {
  const f = fixture(); f.move(100, 200); f.flush();
  f.values.set('prorab.cursor.v1', JSON.stringify({ cat: false, highlight: false }));
  f.win.fire('storage', { key: 'prorab.cursor.v1' }); assert.equal(f.nodes['pp-cursor-pet'].hidden, true);
  const demo = fixture({ scope: 'demo', values: f.values }); assert.equal(demo.nodes['pp-cursor-cat'].checked, true);
});

test('Escape and outside click close the settings without intercepting page input', () => {
  const f = fixture(), panel = f.nodes['pp-cursor-options']; panel.open = true;
  f.doc.fire('keydown', { key: 'Escape' }); assert.equal(panel.open, false);
  panel.open = true; f.doc.fire('pointerdown', { target: new Target(), clientX: 20, clientY: 20 }); assert.equal(panel.open, false);
  f.flush(); f.doc.fire('keydown', { key: 'Tab' }); assert.equal(f.nodes['pp-cursor-pet'].hidden, true);
});
