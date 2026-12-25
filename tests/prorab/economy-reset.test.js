const test = require('node:test'), assert = require('node:assert/strict');
const { fixture, deferred, PASSWORD, PATH, Session, V, E } = require('./helpers/economy-fixture.cjs');
const BACKUP = PATH + '.recovery-backup-12345678-1234-4234-8234-123456789abc.json';

async function setup() {
  const f = await fixture(), trash = new Map();
  f.files.set(BACKUP, f.files.get(PATH));
  const others = new Map([
    ['/Диск Прораб+/Объект/data.json', 'project'],
    ['/Диск Прораб+ Экономика/contract.pdf', 'document'],
    ['/Другая Экономика/economy.prorab.json', 'another economy'],
    [PATH + '.recovery-backup-manual.json', 'unrelated filename'],
  ]);
  for (const [k, v] of others) f.files.set(k, v);
  f.disk.list = async directory => [...f.files.keys()].filter(p => p.slice(0, p.lastIndexOf('/')) === directory)
    .map(p => ({ name: p.slice(p.lastIndexOf('/') + 1), type: 'file', path: 'disk:' + p }));
  f.disk.remove = async p => {
    f.calls.push(['remove', p]);
    if (f.disk.beforeRemove) await f.disk.beforeRemove(p);
    assert.ok(f.files.has(p));
    trash.set(p, f.files.get(p)); f.files.delete(p);
  };
  await f.session.close();
  const s = new Session(f.disk, f.store, PATH);
  f.store.set(s.draftKey, 'old encrypted draft');
  f.store.set(s.recoveryKey, 'old encrypted recovery journal');
  f.store.set('economy-pending:"/Другая Экономика/economy.prorab.json"', 'keep unrelated draft');
  f.calls.length = 0;
  return { ...f, s, trash, others };
}

test('explicit reset trashes exact old economy files, clears scoped drafts and creates fresh recoverable economy', async () => {
  const f = await setup(), old = f.files.get(PATH);
  const newCode = 'fresh-test-economy-password';
  const access = { id: crypto.randomUUID(), secret: require('node:crypto').randomBytes(32).toString('base64url') };
  const { vault, recovery } = await V.create(newCode, { iterations: 1000 });
  await V.addAdmin(vault, access.id, access.secret);
  const result = await f.s.discardForNew();
  assert.equal(result.removed, 2);
  assert.equal(f.trash.get(PATH), old);
  assert.deepEqual(f.calls.filter(([op]) => op === 'remove').map(([, p]) => p), [BACKUP, PATH]);
  assert.equal(f.store.get(f.s.draftKey), null); assert.equal(f.store.get(f.s.recoveryKey), null);
  assert.equal(f.store.get('economy-pending:"/Другая Экономика/economy.prorab.json"'), 'keep unrelated draft');
  for (const [p, text] of f.others) assert.equal(f.files.get(p), text);
  await f.s.initialize(vault); await f.s.sync();
  assert.deepEqual(f.s.data, E.empty());
  for (const [code, mode] of [[newCode, false], [recovery, true], [access.secret, 'admin']]) {
    const s = await f.login(code, mode);
    assert.deepEqual(s.data, E.empty()); await s.close();
  }
  await assert.rejects(f.login(PASSWORD)); await assert.rejects(f.login(f.recovery, true));
});

test('failed or unconfirmed backup deletion leaves active vault and old drafts in place', async () => {
  for (const fail of ['network', 'unconfirmed']) {
    const f = await setup(), before = f.files.get(PATH);
    f.disk.remove = async () => { if (fail === 'network') throw Error('offline'); };
    await assert.rejects(f.s.discardForNew(), /offline|не подтвердил/);
    assert.equal(f.files.get(PATH), before);
    assert.equal(f.store.get(f.s.draftKey), 'old encrypted draft');
    assert.equal(f.s.changingCode, false);
  }
});

test('failure clearing local state stops before active cloud deletion; partial cleanup can be retried', async () => {
  const f = await setup(), before = f.files.get(PATH), realSet = f.store.set;
  f.store.set = (key, value) => key === f.s.recoveryKey && value === null ? false : realSet.call(f.store, key, value);
  await assert.rejects(f.s.discardForNew(), /Браузер не подтвердил/);
  assert.equal(f.files.get(PATH), before); assert.ok(f.trash.has(BACKUP));
  f.store.set = realSet;
  await f.s.discardForNew();
  assert.equal(f.files.has(PATH), false); assert.equal(f.s.pending(), null);
});

test('a concurrent cloud edit during cleanup aborts before active file deletion', async () => {
  const f = await setup();
  f.disk.beforeRemove = async p => { if (p === BACKUP) f.files.set(PATH, 'newer cloud version'); };
  await assert.rejects(f.s.discardForNew(), /изменились/);
  assert.equal(f.files.get(PATH), 'newer cloud version');
  assert.equal(f.store.get(f.s.draftKey), 'old encrypted draft');
});

test('folder entries, arbitrary listing paths and malformed vault paths cannot broaden deletion', async () => {
  const f = await setup(), list = f.disk.list;
  f.disk.list = async () => [{ name: 'economy.prorab.json', type: 'dir', path: 'disk:/Диск Прораб+' }];
  await assert.rejects(f.s.discardForNew(), /найдена папка/);
  assert.equal(f.trash.size, 0);
  f.disk.list = async dir => (await list(dir)).map(e => ({ ...e, path: 'disk:/Диск Прораб+/Объект/data.json' }));
  await f.s.discardForNew();
  assert.equal(f.files.get('/Диск Прораб+/Объект/data.json'), 'project');
  for (const path of ['/', '/economy.prorab.json', '/x/../economy.prorab.json', '/x/document.pdf']) {
    await assert.rejects(new Session(f.disk, f.store, path).discardForNew());
  }
});

test('duplicate reset and active editor are rejected; close waits for the accepted deletion', async () => {
  const f = await setup(), entered = deferred(), release = deferred();
  const opened = await f.login(PASSWORD, false, { get: () => null, set: () => true });
  await assert.rejects(opened.discardForNew(), /закройте/); await opened.close();
  f.disk.beforeRemove = async p => { if (p === BACKUP) { entered.resolve(); await release.promise; } };
  const resetting = f.s.discardForNew(); await entered.promise;
  await assert.rejects(f.s.discardForNew(), /закройте/);
  let closed = false;
  const closing = f.s.close().then(() => { closed = true; });
  assert.equal(closed, false);
  release.resolve(); await resetting; await closing;
  assert.equal(closed, true);
});

test('failed new upload after reset keeps only the new encrypted draft for admin recovery', async () => {
  const f = await setup();
  const access = { id: crypto.randomUUID(), secret: require('node:crypto').randomBytes(32).toString('base64url') };
  const { vault } = await V.create('fresh-password-after-reset', { iterations: 1000 });
  await V.addAdmin(vault, access.id, access.secret);
  await f.s.discardForNew(); await f.s.initialize(vault);
  f.disk.beforeWrite = async () => { throw Error('offline'); };
  await assert.rejects(f.s.sync(), /offline/); await f.s.close();
  const retry = new Session(f.disk, f.store, PATH);
  assert.equal(await retry.adminRecoveryId(), access.id);
  await retry.unlock(access.secret, 'admin');
  assert.deepEqual(retry.data, E.empty());
  f.disk.beforeWrite = null; await retry.sync();
  assert.deepEqual((await f.login('fresh-password-after-reset')).data, E.empty());
  await assert.rejects(f.login(PASSWORD));
});
