const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, deferred, PASSWORD, PATH, V, E, Session } = require('./helpers/economy-fixture.cjs');

test('newRecovery: current password, verified backup, unchanged data and encryption, new key only', async () => {
  const f = await fixture(), { session: s, files, calls } = f;
  const original = JSON.parse(files.get(PATH)), raw = [...s.vault.raw];
  await s.edit((data) => E.setFields(data, 'project-1', { note: 'unsent private edit' }));
  const expected = structuredClone(s.data);
  const { recovery, backupPath } = await s.newRecovery(PASSWORD);
  assert.notEqual(recovery, f.recovery);
  assert.ok(backupPath.startsWith(PATH + '.recovery-backup-'));
  const live = JSON.parse(files.get(PATH)), backup = JSON.parse(files.get(backupPath));
  assert.deepEqual(live.kdf, original.kdf);
  assert.deepEqual(live.slots.code, original.slots.code);
  assert.deepEqual([...s.vault.raw], raw);
  assert.deepEqual(await V.open(await V.unlock(backup, PASSWORD), backup), expected);
  assert.deepEqual(await V.open(await V.unlock(backup, f.recovery, true), backup), expected);
  const writes = calls.filter(([action]) => action === 'write');
  assert.deepEqual(writes.map(([, path]) => path), [backupPath, PATH]);
  assert.ok(calls.findIndex(([a, p]) => a === 'read' && p === backupPath) < calls.findIndex(([a, p]) => a === 'write' && p === PATH));
  assert.deepEqual((await f.login(PASSWORD)).data, expected);
  assert.deepEqual((await f.login(recovery, true)).data, expected);
  await assert.rejects(f.login(f.recovery, true), /не подходит/);
  assert.equal(s.pending(), null);
  assert.equal(s.recoveryChange(), null);
  for (const text of [...files.values(), ...f.values.values()]) {
    for (const secret of [PASSWORD, f.recovery, recovery, 'unsent private edit', '12345678']) assert.ok(!text.includes(secret));
  }
  // A second rotation creates a different backup and revokes the first new key.
  const second = await s.newRecovery(PASSWORD);
  assert.notEqual(second.backupPath, backupPath);
  await assert.rejects(f.login(recovery, true), /не подходит/);
  assert.deepEqual((await f.login(second.recovery, true)).data, expected);
});

test('wrong password or recovery code used as password cannot mutate storage', async () => {
  const f = await fixture();
  const before = [...f.files];
  for (const password of ['wrong-password', f.recovery, '']) await assert.rejects(f.session.newRecovery(password), /Неверный код/);
  assert.deepEqual([...f.files], before);
  assert.equal(f.calls.filter(([a]) => a === 'write').length, 0);
  assert.equal(f.values.size, 0);
  const recovered = await f.login(f.recovery, true);
  await assert.rejects(recovered.newRecovery(f.recovery), /Неверный код/);
  const result = await recovered.newRecovery(PASSWORD);
  assert.deepEqual((await f.login(result.recovery, true)).data, recovered.data);
});

test('password change and recovery replacement remain compatible in both directions', async () => {
  const f = await fixture(), password = 'another-test-economy-password';
  await f.session.changeCode(password);
  await assert.rejects(f.session.newRecovery(PASSWORD), /Неверный код/);
  const result = await f.session.newRecovery(password);
  await f.session.changeCode(PASSWORD);
  assert.deepEqual((await f.login(result.recovery, true)).data, f.session.data);
  assert.deepEqual((await f.login(PASSWORD)).data, f.session.data);
  await assert.rejects(f.login(password), /Неверный код/);
});

test('backup failure or unreadable backup never replaces the live file', async () => {
  for (const mode of ['upload', 'read']) {
    const f = await fixture(), original = f.files.get(PATH);
    if (mode === 'upload') f.disk.beforeWrite = async () => { throw Error('backup upload failed'); };
    else f.disk.beforeRead = async (path) => { if (path !== PATH) throw Error('backup read failed'); };
    await assert.rejects(f.session.newRecovery(PASSWORD), /копию|backup read/);
    assert.equal(f.files.get(PATH), original);
    assert.equal(f.calls.filter(([a, p]) => a === 'write' && p === PATH).length, 0);
    assert.deepEqual((await f.login(f.recovery, true)).data, f.session.data);
  }
});

test('failed live upload keeps old recovery and a recoverable encrypted draft', async () => {
  const f = await fixture(), original = f.files.get(PATH);
  await f.session.edit((data) => E.setFields(data, 'project-2', { note: 'keep pending edit' }));
  f.disk.beforeWrite = async (path) => { if (path === PATH) throw Error('upload failed'); };
  await assert.rejects(f.session.newRecovery(PASSWORD), /не подтвердил/);
  assert.equal(f.files.get(PATH), original);
  assert.equal(f.session.recoveryChange(), null);
  const restored = await f.login(f.recovery, true);
  assert.equal(restored.data.projects['project-2'].note, 'keep pending edit');
  f.disk.beforeWrite = null;
  await restored.sync();
  assert.equal(restored.pending(), null);
});

test('lost upload response is accepted only when both backup and live file are read back exactly', async () => {
  const f = await fixture();
  f.disk.afterWrite = async () => { throw Error('response lost after server accepted the bytes'); };
  const result = await f.session.newRecovery(PASSWORD);
  assert.deepEqual((await f.login(result.recovery, true)).data, f.session.data);
  await assert.rejects(f.login(f.recovery, true), /не подходит/);
});

test('failed confirmation after successful upload rolls back before reporting failure', async () => {
  const f = await fixture();
  let uploaded = false, failed = false;
  f.disk.afterWrite = async (p) => { if (p === PATH) uploaded = true; };
  f.disk.beforeRead = async (p) => {
    if (p === PATH && uploaded && !failed) { failed = true; throw Error('confirmation unavailable'); }
  };
  await assert.rejects(f.session.newRecovery(PASSWORD), /confirmation unavailable/);
  assert.equal(f.session.recoveryChange(), null);
  assert.deepEqual((await f.login(f.recovery, true)).data, f.session.data);
  assert.deepEqual((await f.login(PASSWORD)).data, f.session.data);
});

test('offline after upload: no secret returned, writes blocked, restart restores old recovery', async () => {
  const f = await fixture(), expected = structuredClone(f.session.data);
  let offline = false;
  f.disk.afterWrite = async (p) => { if (p === PATH) offline = true; };
  f.disk.beforeRead = async () => { if (offline) throw Error('offline'); };
  await assert.rejects(f.session.newRecovery(PASSWORD), /новый код не выдан/);
  assert.ok(f.session.recoveryChange());
  await assert.rejects(f.session.sync(), /не завершена/);
  await assert.rejects(f.session.edit(() => {}), /не завершена/);
  await assert.rejects(f.session.changeCode('another-password'), /не завершена/);
  await assert.rejects(f.session.newRecovery(PASSWORD), /не завершена/);
  await f.session.close();
  await assert.rejects(f.login(PASSWORD), /откат/);
  offline = false; f.disk.afterWrite = null;
  const restored = await f.login(f.recovery, true);
  assert.deepEqual(restored.data, expected);
  await restored.sync();
  assert.equal(restored.recoveryChange(), null);
  assert.deepEqual((await f.login(PASSWORD)).data, expected);
  assert.deepEqual((await f.login(f.recovery, true)).data, expected);
});

test('storage quota failure before backup leaves live vault and old recovery untouched', async () => {
  const f = await fixture(), original = f.files.get(PATH);
  f.store.set = () => false;
  await assert.rejects(f.session.newRecovery(PASSWORD), /Браузер/);
  assert.equal(f.files.get(PATH), original);
  assert.equal(f.calls.filter(([a]) => a === 'write').length, 0);
  assert.deepEqual((await f.login(f.recovery, true)).data, f.session.data);
});

test('local acknowledgement failure rolls back instead of displaying a key that reload could undo', async () => {
  const f = await fixture(), set = f.store.set;
  f.store.set = (key, value) => (key === f.session.draftKey && value === null ? false : set(key, value));
  await assert.rejects(f.session.newRecovery(PASSWORD), /Браузер/);
  assert.deepEqual((await f.login(f.recovery, true)).data, f.session.data);
  assert.equal(f.session.recoveryChange(), null);
});

test('concurrent cloud edit during backup aborts without overwriting it', async () => {
  const f = await fixture();
  const theirs = structuredClone(f.session.data);
  E.setFields(theirs, 'project-2', { note: 'other computer' });
  const concurrent = JSON.stringify(await V.seal(f.session.vault, theirs, 200));
  f.disk.afterWrite = async (path) => { if (path !== PATH) f.files.set(PATH, concurrent); };
  await assert.rejects(f.session.newRecovery(PASSWORD), /изменилась/);
  assert.equal(f.files.get(PATH), concurrent);
  assert.equal(f.calls.filter(([a, p]) => a === 'write' && p === PATH).length, 0);
});

test('unexpected cloud file during failed confirmation is never overwritten by rollback', async () => {
  const f = await fixture();
  const unexpected = JSON.stringify(await V.seal(f.session.vault, f.session.data, 999));
  f.disk.afterWrite = async (p) => { if (p === PATH) f.files.set(PATH, unexpected); };
  await assert.rejects(f.session.newRecovery(PASSWORD), /откат/);
  assert.equal(f.files.get(PATH), unexpected);
  assert.ok(f.session.recoveryChange());
});

test('accepted queued edit is kept; duplicate rotation, new edits, saves and password changes wait', async () => {
  const f = await fixture(), entered = deferred(), release = deferred();
  f.disk.beforeWrite = async (path) => { if (path !== PATH) { entered.resolve(); await release.promise; } };
  const edit = f.session.edit((data) => E.setFields(data, 'project-1', { note: 'accepted just before rotation' }));
  const rotating = f.session.newRecovery(PASSWORD);
  await entered.promise; await edit;
  await assert.rejects(f.session.newRecovery(PASSWORD), /смены кода/);
  await assert.rejects(f.session.edit(() => {}), /смены кода/);
  await assert.rejects(f.session.sync(), /смены кода/);
  await assert.rejects(f.session.changeCode('other-password'), /смены кода/);
  release.resolve();
  const result = await rotating;
  assert.equal((await f.login(result.recovery, true)).data.projects['project-1'].note, 'accepted just before rotation');
});

test('close waits for the transaction; no raw key or plaintext remains in closed session', async () => {
  const f = await fixture(), entered = deferred(), release = deferred();
  f.disk.beforeWrite = async (path) => { if (path === PATH) { entered.resolve(); await release.promise; } };
  const rotating = f.session.newRecovery(PASSWORD);
  await entered.promise;
  const closing = f.session.close();
  release.resolve();
  const result = await rotating; await closing;
  assert.equal(f.session.vault, null); assert.equal(f.session.data, null);
  assert.equal((await f.login(result.recovery, true)).data.projects['project-1'].contractCents, 12345678);
});

test('an older open session and older local draft cannot resurrect the replaced recovery slot', async () => {
  const f = await fixture();
  const values = new Map();
  const otherStore = { get: (k) => values.get(k) ?? null, set(k, v) { v === null ? values.delete(k) : values.set(k, v); return true; } };
  const other = await f.login(PASSWORD, false, otherStore);
  await other.edit((data) => E.setFields(data, 'project-2', { note: 'older tab edit' }));
  const result = await f.session.newRecovery(PASSWORD);
  await assert.rejects(f.login(f.recovery, true, otherStore), /не подходит/);
  assert.equal((await f.login(result.recovery, true, otherStore)).data.projects['project-2'].note, 'older tab edit');
  await other.sync();
  await assert.rejects(f.login(f.recovery, true), /не подходит/);
  assert.equal((await f.login(result.recovery, true)).data.projects['project-2'].note, 'older tab edit');
  await other.refresh();
  const third = await other.newRecovery(PASSWORD);
  await assert.rejects(f.login(result.recovery, true), /не подходит/);
  assert.ok(await f.login(third.recovery, true));
});
