const test = require('node:test'), assert = require('node:assert/strict');
const { fixture, PASSWORD, PATH, V, Session } = require('./helpers/economy-fixture.cjs');
const credential = () => ({ id: crypto.randomUUID(), secret: require('node:crypto').randomBytes(32).toString('base64url') });

test('enrollment preserves data, password and manual recovery; admin reset requires confirmed cloud save', async () => {
  const f = await fixture(), access = credential(), before = structuredClone(f.session.data);
  const original = JSON.parse(f.files.get(PATH));
  const result = await f.session.enableAdminRecovery(async () => access);
  const saved = JSON.parse(f.files.get(PATH));
  assert.equal(V.adminId(saved), access.id);
  assert.deepEqual(saved.slots.code, original.slots.code);
  assert.deepEqual(saved.slots.recovery, original.slots.recovery);
  assert.deepEqual(saved.kdf, original.kdf);
  assert.ok(f.files.has(result.backupPath));
  for (const [value, mode] of [[PASSWORD, false], [f.recovery, true], [access.secret, 'admin']]) {
    const s = await f.login(value, mode);
    assert.deepEqual(s.data, before); await s.close();
  }
  const restored = await f.login(access.secret, 'admin');
  await restored.resetCodeAfterAdmin('new-economy-password-123');
  assert.deepEqual((await f.login('new-economy-password-123')).data, before);
  await assert.rejects(f.login(PASSWORD), /Неверный код/);
  assert.deepEqual((await f.login(f.recovery, true)).data, before);
  assert.deepEqual((await f.login(access.secret, 'admin')).data, before);
  for (const text of [...f.files.values(), ...f.values.values()]) {
    assert.ok(!text.includes(access.secret));
    assert.ok(!text.includes('new-economy-password-123'));
    assert.ok(!text.includes('Private payment'));
  }
});

test('legacy vault without admin slot remains unchanged when both user codes are unavailable', async () => {
  const f = await fixture(), before = f.files.get(PATH);
  const closed = new Session(f.disk, f.store, PATH);
  await assert.rejects(closed.adminRecoveryId(), /заранее не настроено/);
  await assert.rejects(closed.unlock(credential().secret, 'admin'), /заранее не настроено/);
  await assert.rejects(closed.enableAdminRecovery(async () => credential()), /закрыта/);
  assert.equal(f.files.get(PATH), before);
  assert.equal(f.calls.filter(([op]) => op === 'write').length, 0);
});

test('incorrect server secret cannot open enrolled vault; malformed slot gives a clear error', async () => {
  const f = await fixture(), access = credential();
  await f.session.enableAdminRecovery(async () => access);
  await assert.rejects(f.login(credential().secret, 'admin'), /не подходит/);
  const file = JSON.parse(f.files.get(PATH));
  file.slots.admin.iv = 'invalid';
  await assert.rejects(V.unlockAdmin(file, access.secret), /Повреждён/);
  assert.ok(await f.login(PASSWORD));
});

test('password verification or encrypted backup failure leaves old access intact', async () => {
  for (const failure of ['authentication', 'backup']) {
    const f = await fixture(), before = f.files.get(PATH);
    if (failure === 'backup') f.disk.beforeWrite = async p => { if (p !== PATH) throw Error('disk full'); };
    await assert.rejects(f.session.enableAdminRecovery(async () => {
      if (failure === 'authentication') throw Error('Неверный пароль администратора');
      return credential();
    }), /пароль|копию/);
    assert.equal(f.files.get(PATH), before);
    assert.equal(V.adminId(JSON.parse(before)), null);
    assert.ok(await f.login(PASSWORD)); assert.ok(await f.login(f.recovery, true));
  }
});

test('failed read-back rolls back admin enrollment or password reset and keeps all data', async () => {
  for (const action of ['enroll', 'reset']) {
    const f = await fixture(), access = credential(), data = structuredClone(f.session.data);
    if (action === 'reset') await f.session.enableAdminRecovery(async () => access);
    let fail = false;
    f.disk.afterWrite = async p => { if (p === PATH) fail = true; };
    f.disk.beforeRead = async p => { if (p === PATH && fail) { fail = false; throw Error('read-back unavailable'); } };
    // Fail only the first confirmation, so rollback can be confirmed.
    let writes = 0;
    f.disk.afterWrite = async p => { if (p === PATH && ++writes === 1) fail = true; };
    await assert.rejects(action === 'enroll'
      ? f.session.enableAdminRecovery(async () => access)
      : f.session.resetCodeAfterAdmin('replacement-password-123'), /read-back/);
    assert.deepEqual((await f.login(PASSWORD)).data, data);
    assert.deepEqual((await f.login(f.recovery, true)).data, data);
    assert.equal(V.adminId(JSON.parse(f.files.get(PATH))), action === 'reset' ? access.id : null);
    assert.equal(f.session.recoveryChange(), null);
  }
});

test('manual recovery rotation and ordinary password change retain enrolled admin access', async () => {
  const f = await fixture(), access = credential();
  await f.session.enableAdminRecovery(async () => access);
  const rotated = await f.session.newRecovery(PASSWORD);
  await f.session.changeCode('another-economy-password');
  const admin = await f.login(access.secret, 'admin');
  assert.deepEqual(admin.data, f.session.data);
  assert.ok(await f.login(rotated.recovery, true));
  await assert.rejects(f.login(f.recovery, true));
});

test('admin slot remains usable from encrypted initial draft after first cloud save failed', async () => {
  const f = await fixture(), access = credential();
  await f.session.enableAdminRecovery(async () => access);
  await f.session.edit(() => {});
  f.files.delete(PATH);
  const s = new Session(f.disk, f.store, PATH);
  assert.equal(await s.adminRecoveryId(), access.id);
  assert.equal(await s.unlock(access.secret, 'admin'), true);
  await s.sync();
  await s.resetCodeAfterAdmin('new-code-after-retry');
  assert.deepEqual((await f.login('new-code-after-retry')).data, f.session.data);
});
