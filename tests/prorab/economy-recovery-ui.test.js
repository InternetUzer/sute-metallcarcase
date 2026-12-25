// Real app.js dialogs + real crypto/persistence, only DOM and Yandex Disk are fake.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const { fixture, deferred, PASSWORD, PATH } = require('./helpers/economy-fixture.cjs');
class Node {
  constructor(tag) { this.tag = tag; this.nodeType = 1; this.children = []; this.events = {}; this.dataset = {}; this.style = {}; this.value = ''; this.checked = false; this.disabled = false; this.classList = { add() {}, remove() {} }; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  addEventListener(type, fn) { this.events[type] = fn; }
  setAttribute(k, v) { this[k] = v; }
  focus() {}
  remove() { this.removed = true; }
  get textContent() { return this.children.map((c) => c.nodeType ? c.textContent : c).join(''); }
  set textContent(text) { this.children = [text]; }
  querySelector() { return null; }
}
const all = (n) => [n, ...n.children.filter((c) => c.nodeType).flatMap(all)];
const modals = (body) => body.children.filter((x) => !x.removed && x.className === 'pp-modal');
const modal = (body) => modals(body).at(-1);
const submit = (body) => all(modal(body)).find((n) => n.tag === 'form').events.submit({ preventDefault() {} });
const find = (body, tag, text) => all(modal(body)).find((n) => n.tag === tag && (!text || n.textContent === text));

async function setup(options = {}) {
  const f = await fixture(), app = new Node('main'), body = new Node('body');
  if (options.owner) app.dataset = { rootSave: '/admin/prorab/root', csrf: 'test-csrf' };
  const values = new Map(), copied = [], statuses = [];
  const localStorage = { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v), removeItem: (k) => values.delete(k), key: (i) => [...values.keys()][i], get length() { return values.size; } };
  const window = { addEventListener() {}, open() {}, innerWidth: 390, innerHeight: 844, statuses };
  for (const [name, file] of Object.entries({ ProrabSync: 'sync', ProrabModel: 'model', ProrabPersistence: 'persistence', ProrabOffice: 'office', ProrabTemplates: 'templates', ProrabVault: 'vault', ProrabEconomy: 'economy', ProrabEconomyStore: 'economy-store', ProrabFixation: 'fixation', ProrabFixationStore: 'fixation-store', ProrabId: 'id', ProrabDocumentStore: 'document-store', ProrabGrid: 'grid', ProrabShapes: 'shapes', ProrabDxf: 'dxf', ProrabComposition: 'composition' })) window[name] = require('../../static/prorab/' + file + '.js');
  window.PRORAB_WORK_TEMPLATES = require('../../static/prorab/work-templates.js');
  const navigator = { clipboard: { async writeText(text) { copied.push(text); } } };
  const ctx = { window, TextEncoder, TextDecoder, crypto, AbortController, fetch: options.fetch,
    document: { body, createElement: (t) => new Node(t), getElementById: () => app, querySelector: (sel) => sel === '.pp-modal' ? modal(body) : null, querySelectorAll: (sel) => sel === '.pp-modal[data-econ]' ? modals(body).filter((m) => m.dataset.econ) : [], addEventListener() {} },
    navigator, location: {}, history: {}, localStorage, setTimeout: () => 1, setInterval: () => 1, clearTimeout() {}, clearInterval() {}, queueMicrotask, URLSearchParams, Blob, URL, console,
    prompt: () => null, confirm: () => true, alert() {} };
  for (const name of ['schema', 'disk']) vm.runInNewContext(fs.readFileSync('static/prorab/' + name + '.js', 'utf8'), ctx);
  let source = fs.readFileSync('static/prorab/app.js', 'utf8');
  source = source.replace(/  start\(\);\s*\}\)\(\);\s*$/, `
    render = () => {}; setStatus = (text) => window.statuses.push(text);
    accountId = 'test-yandex-uid';
    window.review = { newEconRecovery, unlockEcon, newEconCode, economyView, lockEcon, econ, setupEcon, restoreEconWithAdmin, enableEconAdminRecovery,
      attach(s) { econ.session = s; disk = s.disk; store = s.storage; },
      detach() { econ.session = null; } };
  })();`);
  vm.runInNewContext(source, ctx);
  window.review.attach(f.session);
  return { ...f, api: window.review, body, navigator, copied, statuses };
}

test('economy toolbar and confirmation dialog: required current password, no write on failure', async () => {
  const f = await setup(), view = f.api.economyView();
  const action = all(view).find((n) => n.tag === 'button' && n.textContent === 'Новый код восстановления');
  assert.ok(action);
  action.events.click();
  assert.match(modal(f.body).textContent, /Пароль от Яндекса здесь не нужен/);
  await submit(f.body);
  assert.match(modal(f.body).textContent, /Введите действующий код/);
  const input = find(f.body, 'input');
  assert.equal(input.type, 'password'); assert.equal(input.autocomplete, 'current-password');
  input.value = 'wrong-password';
  await submit(f.body);
  assert.match(modal(f.body).textContent, /Неверный код/);
  assert.equal(input.value, '');
  assert.equal(f.calls.filter(([a]) => a === 'write').length, 0);
  assert.equal(all(modal(f.body)).some((n) => n.className === 'pp-recovery'), false);
});

function recoveryServer() {
  const records = new Map(), calls = [];
  const fetch = async (url, opts) => {
    assert.equal(opts.credentials, 'same-origin'); assert.equal(opts.cache, 'no-store');
    assert.equal(opts.body.get('csrf_token'), 'test-csrf');
    assert.equal(opts.body.get('account'), 'test-yandex-uid');
    assert.deepEqual([...opts.body.keys()].sort(), ['account', 'csrf_token', 'id', 'password']);
    calls.push(url);
    if (opts.body.get('password') !== 'synthetic-admin-password') return { ok: false, status: 403, json: async () => ({ error: 'Неверный пароль администратора.' }) };
    const id = opts.body.get('id');
    if (url.endsWith('/enroll')) records.set(id, require('node:crypto').randomBytes(32).toString('base64url'));
    assert.ok(records.has(id));
    return { ok: true, status: 200, json: async () => ({ ok: true, id, secret: records.get(id) }) };
  };
  return { records, calls, fetch };
}

function resetDisk(f) {
  f.disk.mkdir = async () => {};
  f.disk.list = async directory => [...f.files.keys()].filter(p => p.slice(0, p.lastIndexOf('/')) === directory)
    .map(p => ({ name: p.slice(p.lastIndexOf('/') + 1), type: 'file' }));
  f.disk.remove = async p => { f.calls.push(['remove', p]); f.files.delete(p); };
}
function fillReset(body, password = 'synthetic-admin-password') {
  const inputs = all(modal(body)).filter(n => n.tag === 'input');
  inputs[0].value = inputs[1].value = 'fresh-test-economy-password';
  inputs[2].value = password;
  inputs[3].checked = true;
}

test('explicit reset requires owner confirmation and admin password before any old file is removed', async () => {
  const server = recoveryServer(), f = await setup({ owner: true, fetch: server.fetch });
  const before = f.files.get(PATH);
  resetDisk(f); await f.api.lockEcon(); f.api.unlockEcon(() => {});
  find(f.body, 'button', 'Удалить старую экономику и создать новую').events.click();
  await submit(f.body);
  assert.match(modal(f.body).textContent, /Подтвердите удаление/);
  assert.equal(server.calls.length, 0);
  fillReset(f.body, 'incorrect-password'); await submit(f.body);
  assert.match(modal(f.body).textContent, /Неверный пароль/);
  assert.equal(f.files.get(PATH), before);
  assert.equal(f.calls.filter(([op]) => op === 'remove').length, 0);
  fillReset(f.body); await submit(f.body);
  assert.match(modal(f.body).textContent, /Код восстановления/);
  assert.equal(f.calls.filter(([op]) => op === 'remove').length, 1);
  assert.notEqual(f.files.get(PATH), before);
  assert.ok(!JSON.stringify(f.api.econ.session.data).includes('project-1'));
  assert.match(f.statuses.at(-1), /Восстановление через пароль администратора включено/);
  assert.ok(await f.login('fresh-test-economy-password'));
  assert.ok(await f.login([...server.records.values()][0], 'admin'));
  await assert.rejects(f.login(PASSWORD));
  const shared = await setup(); shared.api.unlockEcon(() => {});
  assert.ok(!modal(shared.body).textContent.includes('Удалить старую экономику'));
});

test('failed cleanup cannot show a new recovery code or open an empty economy', async () => {
  const server = recoveryServer(), f = await setup({ owner: true, fetch: server.fetch }), before = f.files.get(PATH);
  resetDisk(f); await f.api.lockEcon();
  f.disk.remove = async () => { throw Error('Диск заблокировал удаление (423)'); };
  f.api.setupEcon(() => assert.fail('must stay closed'), true); fillReset(f.body);
  await submit(f.body);
  assert.match(modal(f.body).textContent, /423/);
  assert.equal(f.files.get(PATH), before); assert.equal(f.api.econ.session, null);
  assert.ok(!all(modal(f.body)).some(n => n.className === 'pp-recovery'));
});

test('after reset, an interrupted initial upload can be completed using admin recovery', async () => {
  const server = recoveryServer(), f = await setup({ owner: true, fetch: server.fetch });
  resetDisk(f); await f.api.lockEcon();
  f.disk.beforeWrite = async () => { throw Error('offline'); };
  f.api.setupEcon(() => assert.fail('save was not confirmed'), true); fillReset(f.body); await submit(f.body);
  assert.match(modal(f.body).textContent, /черновик сохранён/);
  assert.equal(f.files.has(PATH), false); assert.equal(f.api.econ.session, null);
  find(f.body, 'button', 'Отмена').events.click();
  f.disk.beforeWrite = null;
  let opened = 0;
  f.api.restoreEconWithAdmin(() => opened++);
  const inputs = all(modal(f.body)).filter(n => n.tag === 'input');
  inputs[0].value = 'synthetic-admin-password'; inputs[1].value = inputs[2].value = 'confirmed-new-economy-password';
  await submit(f.body);
  assert.equal(opened, 1);
  assert.ok(await f.login('confirmed-new-economy-password'));
  assert.ok(!JSON.stringify(f.api.econ.session.data).includes('project-1'));
});

test('reset is reachable from failed legacy recovery; cancel does not remove any file', async () => {
  const server = recoveryServer(), f = await setup({ owner: true, fetch: server.fetch }), before = f.files.get(PATH);
  resetDisk(f); await f.api.lockEcon(); f.api.restoreEconWithAdmin(() => {});
  find(f.body, 'button', 'Удалить старую экономику и создать новую').events.click();
  assert.match(modal(f.body).textContent, /Начать новую экономику/);
  find(f.body, 'button', 'Отмена').events.click();
  assert.equal(f.files.get(PATH), before); assert.equal(server.calls.length, 0);
  assert.equal(modals(f.body).length, 0);
});

test('locking while admin confirmation is pending cancels reset before deletion', async () => {
  const server = recoveryServer(), entered = deferred(), release = deferred();
  const f = await setup({ owner: true, fetch: async (...args) => { entered.resolve(); await release.promise; return server.fetch(...args); } });
  resetDisk(f); await f.api.lockEcon(); const before = f.files.get(PATH);
  f.api.setupEcon(() => assert.fail('must stay locked'), true); fillReset(f.body);
  const submitting = submit(f.body); await entered.promise;
  const locking = f.api.lockEcon(); release.resolve(); await submitting; await locking;
  assert.equal(f.files.get(PATH), before);
  assert.equal(f.calls.filter(([op]) => op === 'remove').length, 0);
  assert.equal(f.api.econ.session, null);
});

test('owner enables admin recovery and restores with new password; shared page hides both actions', async () => {
  const server = recoveryServer(), f = await setup({ owner: true, fetch: server.fetch });
  const action = all(f.api.economyView()).find(n => n.tag === 'button' && n.textContent === 'Включить восстановление через пароль администратора');
  assert.ok(action); action.events.click();
  find(f.body, 'input').value = 'synthetic-admin-password'; await submit(f.body);
  assert.match(f.statuses.at(-1), /включено/);
  assert.equal(server.records.size, 1);
  await f.api.lockEcon();
  let opened = 0;
  f.api.unlockEcon(() => opened++);
  find(f.body, 'button', 'Восстановить через пароль администратора').events.click();
  let inputs = all(modal(f.body)).filter(n => n.tag === 'input');
  inputs[0].value = 'incorrect-password'; inputs[1].value = inputs[2].value = 'new-economy-password';
  await submit(f.body);
  assert.match(modal(f.body).textContent, /Неверный пароль/);
  assert.equal(opened, 0); assert.equal(f.api.econ.session, null);
  assert.ok(inputs.every(n => n.value === ''));
  inputs[0].value = 'synthetic-admin-password'; inputs[1].value = inputs[2].value = 'new-economy-password';
  await submit(f.body);
  assert.equal(opened, 1); assert.equal(modals(f.body).length, 0);
  assert.match(f.statuses.at(-1), /сохранён на Яндекс Диске/);
  assert.ok(await f.login('new-economy-password')); await assert.rejects(f.login(PASSWORD));
  for (const secret of server.records.values()) assert.ok(!f.statuses.join(' ').includes(secret));
  const shared = await setup();
  assert.ok(!all(shared.api.economyView()).some(n => n.textContent === 'Включить восстановление через пароль администратора'));
  shared.api.detach(); shared.api.unlockEcon(() => {});
  assert.ok(!modal(shared.body).textContent.includes('Восстановить через пароль администратора'));
});

test('legacy admin recovery dialog refuses to reset or replace the old file', async () => {
  const server = recoveryServer(), f = await setup({ owner: true, fetch: server.fetch }), before = f.files.get(PATH);
  f.api.detach(); f.api.restoreEconWithAdmin(() => assert.fail('must stay locked'));
  const inputs = all(modal(f.body)).filter(n => n.tag === 'input');
  inputs[0].value = 'synthetic-admin-password'; inputs[1].value = inputs[2].value = 'new-economy-password';
  await submit(f.body);
  assert.match(modal(f.body).textContent, /заранее не настроено/);
  assert.equal(server.calls.length, 0); assert.equal(f.files.get(PATH), before);
  assert.equal(f.api.econ.session, null);
});

test('admin restore with failed cloud confirmation keeps dialog locked and previous code usable', async () => {
  const server = recoveryServer(), f = await setup({ owner: true, fetch: server.fetch });
  f.api.enableEconAdminRecovery(); find(f.body, 'input').value = 'synthetic-admin-password'; await submit(f.body);
  await f.api.lockEcon(); f.api.restoreEconWithAdmin(() => assert.fail('unconfirmed recovery must not open economy'));
  f.disk.beforeWrite = async p => { if (p === PATH) throw Error('offline'); };
  const inputs = all(modal(f.body)).filter(n => n.tag === 'input');
  inputs[0].value = 'synthetic-admin-password'; inputs[1].value = inputs[2].value = 'new-economy-password';
  await submit(f.body);
  assert.match(modal(f.body).textContent, /не подтвердил/);
  assert.equal(f.api.econ.session, null); assert.equal(f.api.econ.operation, null);
  assert.ok(await f.login(PASSWORD)); await assert.rejects(f.login('new-economy-password'));
});

test('new economy enrolls admin access before publishing its manual recovery code', async () => {
  const server = recoveryServer(), f = await setup({ owner: true, fetch: server.fetch });
  await f.api.lockEcon(); f.files.clear(); f.values.clear(); f.disk.mkdir = async () => {};
  f.api.setupEcon(() => {});
  const inputs = all(modal(f.body)).filter(n => n.tag === 'input');
  inputs[0].value = inputs[1].value = 'new-created-economy-password'; inputs[2].value = 'synthetic-admin-password';
  await submit(f.body);
  assert.match(modal(f.body).textContent, /Код восстановления/);
  assert.equal(server.records.size, 1); assert.ok(f.files.get(PATH));
  assert.ok(await f.login('new-created-economy-password'));
  assert.ok(await f.login([...server.records.values()][0], 'admin'));
});

test('failed initial cloud write keeps encrypted draft, clears raw session and shows no secret', async () => {
  const server = recoveryServer(), f = await setup({ owner: true, fetch: server.fetch });
  await f.api.lockEcon(); f.files.clear(); f.values.clear(); f.disk.mkdir = async () => {};
  f.disk.beforeWrite = async () => { throw Error('offline'); };
  f.api.setupEcon(() => assert.fail('must not open economy'));
  const inputs = all(modal(f.body)).filter(n => n.tag === 'input');
  inputs[0].value = inputs[1].value = 'new-created-economy-password'; inputs[2].value = 'synthetic-admin-password';
  await submit(f.body);
  assert.match(modal(f.body).textContent, /черновик сохранён/);
  assert.equal(f.api.econ.session, null);
  assert.ok(!all(modal(f.body)).some(n => n.className === 'pp-recovery'));
  assert.ok(await f.login('new-created-economy-password'));
});

test('waits for confirmation, rejects double submit, shows/copies once, requires acknowledgement', async () => {
  const f = await setup(), entered = deferred(), release = deferred();
  f.disk.beforeWrite = async (path) => { if (path === PATH) { entered.resolve(); await release.promise; } };
  f.api.newEconRecovery(); find(f.body, 'input').value = PASSWORD;
  const sending = submit(f.body);
  await entered.promise;
  const oldDialog = modal(f.body);
  assert.equal(all(oldDialog).find((n) => n.type === 'submit').disabled, true);
  assert.equal(find(f.body, 'input').value, '');
  assert.equal(all(oldDialog).some((n) => n.className === 'pp-recovery'), false);
  await submit(f.body); // ignored while waiting
  release.resolve(); await sending;
  assert.equal(oldDialog.removed, true);
  const secretNode = all(modal(f.body)).find((n) => n.className === 'pp-recovery');
  const secret = secretNode.textContent;
  assert.match(secret, /^[A-Z0-9]{4}(?:-[A-Z0-9]{4}){5}$/);
  await find(f.body, 'button', 'Копировать').events.click();
  assert.deepEqual(f.copied, [secret]);
  assert.match(modal(f.body).textContent, /скопирован/);
  await submit(f.body);
  assert.match(modal(f.body).textContent, /Отметьте/);
  find(f.body, 'input').checked = true;
  await submit(f.body);
  assert.equal(modals(f.body).length, 0);
  assert.equal(secretNode.textContent, '');
  assert.ok(!f.statuses.join(' ').includes(secret));
  assert.ok(await f.login(secret, true));
  await assert.rejects(f.login(f.recovery, true), /не подходит/);
  f.api.newEconRecovery();
  assert.equal(all(modal(f.body)).some((n) => n.className === 'pp-recovery'), false);
  assert.equal(f.calls.filter(([a, p]) => a === 'write' && p === PATH).length, 1);
});

test('clipboard denial is visible and allows manual copying', async () => {
  const f = await setup();
  f.api.newEconRecovery(); find(f.body, 'input').value = PASSWORD; await submit(f.body);
  f.navigator.clipboard.writeText = async () => { throw Error('denied'); };
  await find(f.body, 'button', 'Копировать').events.click();
  assert.match(modal(f.body).textContent, /скопируйте вручную/);
});

test('failed save keeps dialog open and old recovery usable without revealing the new one', async () => {
  const f = await setup();
  f.disk.beforeWrite = async (path) => { if (path === PATH) throw Error('offline'); };
  f.api.newEconRecovery(); find(f.body, 'input').value = PASSWORD; await submit(f.body);
  assert.match(modal(f.body).textContent, /не подтвердил/);
  assert.equal(all(modal(f.body)).some((n) => n.className === 'pp-recovery'), false);
  assert.equal(f.api.econ.operation, null);
  assert.ok(await f.login(f.recovery, true));
});

test('locking during save does not reopen a secret dialog after the lock', async () => {
  const f = await setup(), entered = deferred(), release = deferred();
  f.disk.beforeWrite = async (path) => { if (path === PATH) { entered.resolve(); await release.promise; } };
  f.api.newEconRecovery(); find(f.body, 'input').value = PASSWORD;
  const submitting = submit(f.body); await entered.promise;
  const locking = f.api.lockEcon('Экономика закрыта');
  assert.equal(modals(f.body).length, 0);
  release.resolve(); await submitting; await locking;
  assert.equal(modals(f.body).length, 0);
  assert.equal(f.api.econ.session, null);
  assert.ok(await f.login(PASSWORD));
});

test('real login dialogs: password login, new recovery login, required password reset', async () => {
  const f = await setup();
  const { recovery } = await f.session.newRecovery(PASSWORD);
  f.api.detach(); let opened = 0;
  f.api.unlockEcon(() => { opened++; });
  find(f.body, 'input').value = PASSWORD; await submit(f.body);
  assert.equal(opened, 1);
  await f.api.lockEcon();
  f.api.unlockEcon(() => { opened++; });
  find(f.body, 'button', 'Забыли код? Ввести код восстановления').events.click();
  find(f.body, 'input').value = f.recovery; await submit(f.body);
  assert.match(modal(f.body).textContent, /не подходит/);
  find(f.body, 'input').value = recovery; await submit(f.body);
  assert.match(modal(f.body).textContent, /Вход по коду восстановления/);
  assert.equal(opened, 1);
  for (const input of all(modal(f.body)).filter((n) => n.tag === 'input')) input.value = 'changed-after-recovery';
  await submit(f.body);
  assert.equal(opened, 2);
  assert.ok(await f.login('changed-after-recovery'));
  assert.ok(await f.login(recovery, true));
});
