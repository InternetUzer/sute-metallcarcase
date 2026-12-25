const assert = require('node:assert/strict');
const V = require('../../../static/prorab/vault.js');
const E = require('../../../static/prorab/economy.js');
const { Session } = require('../../../static/prorab/economy-store.js');
const PASSWORD = 'test-only-economy-password';
const PATH = '/Диск Прораб+ Экономика/economy.prorab.json';

async function fixture() {
  const files = new Map(), values = new Map(), calls = [];
  const store = { get: (k) => values.get(k) ?? null, set(k, v) { v === null ? values.delete(k) : values.set(k, v); return true; } };
  const disk = {
    async getText(path) {
      calls.push(['read', path]);
      if (this.beforeRead) await this.beforeRead(path);
      return files.get(path) ?? null;
    },
    async putText(path, text) {
      calls.push(['write', path]);
      if (this.beforeWrite) await this.beforeWrite(path, text);
      files.set(path, text);
      if (this.afterWrite) await this.afterWrite(path, text);
    },
    async putBlob(path, blob, overwrite) {
      assert.equal(overwrite, false);
      assert.equal(files.has(path), false, 'backups must never overwrite each other');
      return this.putText(path, await blob.text());
    },
  };
  const session = new Session(disk, store, PATH);
  const { vault, recovery } = await V.create(PASSWORD, { iterations: 1000 });
  await session.initialize(vault);
  await session.edit((data) => {
    E.setFields(data, 'project-1', { contractCents: 12345678, contractNo: 'Test contract 17', contractDate: 20000,
      name: 'Test building', budget: { materials: 7000000, labour: 2000000 }, note: 'Private project test note' });
    E.setFields(data, 'project-2', { contractCents: 87654321 });
    E.saveItem(data, 'project-1', 'payments', { id: 'payment-1', date: 20001, amountCents: 3000000, title: 'Private payment' });
    E.saveItem(data, 'project-1', 'stages', { id: 'stage-1', date: 20002, amountCents: 4000000, title: 'Construction stage' });
    E.saveItem(data, 'project-2', 'payments', { id: 'deleted-payment', date: 20003, amountCents: 10000 });
    E.deleteItem(data, 'project-2', 'payments', 'deleted-payment');
  });
  await session.sync();
  calls.length = 0;
  const login = async (secret, byRecovery = false, storage = store) => {
    const result = new Session(disk, storage, PATH);
    assert.equal(await result.unlock(secret, byRecovery), true);
    return result;
  };
  return { disk, store, session, recovery, files, values, calls, login };
}
function deferred() { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; }
module.exports = { fixture, deferred, PASSWORD, PATH, V, E, Session };
