/* Encrypted recovery draft for the owner's single-computer economy workspace.
 * Only one tab may edit a vault. Neither passwords nor plaintext enter storage.
 */
(function (root) {
  'use strict';
  const common = typeof module !== 'undefined' && module.exports;
  const V = common ? require('./vault.js') : root.ProrabVault;
  const E = common ? require('./economy.js') : root.ProrabEconomy;
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const header = (file) => clone({ format: file.format, version: file.version, kdf: file.kdf, slots: file.slots });

  async function acquire(locks, name) {
    if (!locks || !locks.request) throw new Error('Для экономики нужен браузер с поддержкой Web Locks. Откройте кабинет в обновлённом Chrome, Edge, Firefox или Safari.');
    return new Promise((resolve, reject) => {
      locks.request('prorab-economy:' + name, { ifAvailable: true }, (lock) => {
        if (!lock) return reject(new Error('Экономика уже открыта в другой вкладке. Закройте её там и повторите.'));
        return new Promise((release) => resolve(release));
      }).catch(reject);
    });
  }

  function parse(text) {
    let file;
    try { file = JSON.parse(text); } catch (_) { throw new Error('Не удалось прочитать файл экономики. Не удаляйте его и данные браузера.'); }
    if (!V.validHeader(file) || !file.payload || !Number.isSafeInteger(file.rev) || file.rev < 1) throw new Error('Неизвестный или повреждённый формат экономики.');
    return file;
  }

  class Session {
    constructor(disk, storage, path) {
      this.disk = disk; this.storage = storage; this.path = path;
      this.draftKey = 'economy-pending:' + JSON.stringify(path);
      this.recoveryKey = 'economy-recovery-change:' + JSON.stringify(path);
      this.vault = null; this.data = null; this.rev = 0;
      this.queue = Promise.resolve(); this.saving = null; this.closed = false;
      this.changingCode = false; this.editing = 0;
      this.recovering = null;
    }
    pending() { return this.storage.get(this.draftKey); }
    write(text) {
      if (!this.storage.set(this.draftKey, text)) throw new Error('Не удалось сохранить зашифрованный черновик в браузере. Освободите место; оставьте форму открытой.');
    }
    acknowledge(text) { if (this.pending() === text) this.storage.set(this.draftKey, null); }
    active() { if (this.closed || !this.vault) throw new Error('Экономика закрыта. Войдите снова.'); }
    recoveryChange() {
      const text = this.storage.get(this.recoveryKey);
      if (text === null) return null;
      let change;
      try { change = JSON.parse(text); } catch (_) { throw new Error('Не удалось прочитать состояние смены кода восстановления. Не удаляйте данные браузера.'); }
      if (!change || change.version !== 1) throw new Error('Неизвестный формат смены кода восстановления.');
      for (const key of ['original', 'before', 'after']) parse(change[key]);
      return change;
    }
    checkedStore(key, value) {
      if (!this.storage.set(key, value) || this.storage.get(key) !== value) throw new Error('Браузер не подтвердил сохранение зашифрованной копии. Освободите место и повторите вход.');
    }
    noRecoveryChange() {
      if (this.recoveryChange()) throw new Error('Смена кода восстановления не завершена. Закройте экономику и войдите снова при доступном Диске: прежний доступ будет восстановлен.');
    }
    async restoreRecoveryChange(change) {
      // Only undo our own unconfirmed write, never overwrite someone else's edit.
      let current = await this.disk.getText(this.path);
      if (current === change.after) {
        try { await this.disk.putText(this.path, change.before); } catch (_) { /* verify even if the response was lost */ }
        current = await this.disk.getText(this.path);
      }
      if (current !== change.before && current !== change.original) throw new Error('Файл на Диске изменился. Автоматический откат остановлен; зашифрованная резервная копия сохранена.');
      this.checkedStore(this.draftKey, change.before);
      this.checkedStore(this.recoveryKey, null);
    }
    async unlock(secret, recovery) {
      const change = this.recoveryChange();
      const local = this.pending();
      let remote;
      try { remote = await this.disk.getText(this.path); }
      catch (e) { if (!local) throw e; remote = null; }
      if (local === null && remote === null) return false;
      const file = parse(change ? change.before : (local || remote));
      // Authenticate with the current cloud slots, so an old local draft cannot
      // re-enable a recovery code which was replaced in another session.
      const current = change ? file : (remote ? JSON.parse(remote) : file);
      const vault = recovery === 'admin' ? await V.unlockAdmin(current, secret) : await V.unlock(current, secret, recovery);
      const data = await V.open(vault, file);
      E.validate(data);
      if (change) {
        try { await this.restoreRecoveryChange(change); }
        catch (e) { vault.raw.fill(0); throw new Error('Не удалось завершить откат смены кода восстановления. Повторите вход при доступном Диске. ' + e.message); }
      }
      // A local encrypted draft is authoritative for unacknowledged edits and
      // password changes. Sync reads the cloud again before uploading it.
      this.vault = vault; this.data = data; this.rev = file.rev || 1;
      return true;
    }
    async initialize(vault) {
      this.vault = vault; this.data = E.empty(); this.rev = 0;
      await this.edit(() => {});
    }
    async discardForNew() {
      // Called only by the explicit owner reset form, after admin authentication
      // and preparation of a NEW vault with its own enrolled recovery slot.
      if (this.vault || this.closed || this.saving || this.editing || this.changingCode) throw new Error('Сначала закройте экономику.');
      this.changingCode = true;
      const work = this.discardClosedFiles();
      this.recovering = work;
      try { return await work; }
      finally { this.changingCode = false; this.recovering = null; }
    }
    async discardClosedFiles() {
      const base = 'economy.prorab.json';
      if (typeof this.path !== 'string' || !this.path.startsWith('/') || !this.path.endsWith('/' + base) || this.path.split('/').some(s => s === '.' || s === '..')) throw new Error('Недопустимый путь экономики.');
      const directory = this.path.slice(0, -base.length - 1);
      if (!directory) throw new Error('Для экономики нужна отдельная папка.');
      const backup = /^economy\.prorab\.json\.recovery-backup-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json$/;
      const owned = item => item && (item.name === base || backup.test(item.name));
      const items = (await this.disk.list(directory) || []).filter(owned);
      if (items.some(item => item.type !== 'file')) throw new Error('Вместо файла экономики найдена папка. Автоматический сброс остановлен.');
      const original = await this.disk.getText(this.path);
      const local = this.storage.get(this.draftKey), recovery = this.storage.get(this.recoveryKey);
      let removed = 0;
      // Trash only exact economy filenames, never the directory itself or paths
      // supplied by the listing. A failed cleanup leaves the active file until last.
      for (const item of items.filter(item => backup.test(item.name))) {
        const path = directory + '/' + item.name;
        await this.disk.remove(path);
        if (await this.disk.getText(path) !== null) throw new Error('Диск ещё не подтвердил удаление старой копии. Повторите сброс позже.');
        removed++;
      }
      const remaining = (await this.disk.list(directory) || []).filter(owned);
      if (remaining.some(item => item.name !== base || item.type !== 'file') || await this.disk.getText(this.path) !== original) throw new Error('Файлы экономики изменились во время сброса. Закройте другие вкладки и повторите.');
      if (this.storage.get(this.draftKey) !== local || this.storage.get(this.recoveryKey) !== recovery) throw new Error('Черновик экономики изменился во время сброса. Повторите после закрытия других вкладок.');
      // Clear only this account/path's old encrypted drafts before deleting the
      // active file, so an interrupted reset cannot upload the forgotten vault again.
      this.checkedStore(this.draftKey, null);
      this.checkedStore(this.recoveryKey, null);
      if (original !== null) {
        await this.disk.remove(this.path);
        if (await this.disk.getText(this.path) !== null) throw new Error('Диск ещё не подтвердил удаление старой экономики. Новая не создана; повторите позже.');
        removed++;
      }
      if ((await this.disk.list(directory) || []).some(owned)) throw new Error('В папке снова появились файлы экономики. Новая экономика не создана; повторите после закрытия других вкладок.');
      return { removed };
    }
    edit(change) {
      try {
        if (this.changingCode) throw new Error('Дождитесь завершения смены кода.');
        this.noRecoveryChange();
      } catch (e) { return Promise.reject(e); }
      this.editing++;
      const work = this.queue.then(async () => {
        this.active();
        const next = clone(this.data);
        change(next);
        E.validate(next);
        const file = await V.seal(this.vault, next, this.rev + 1);
        this.active();
        this.write(JSON.stringify(file));
        this.data = next; this.rev = file.rev;
      });
      this.queue = work.catch(() => {});
      work.finally(() => { this.editing--; }).catch(() => {});
      return work;
    }
    async upload(text, createOnly) {
      if (createOnly) await this.disk.putBlob(this.path, new Blob([text], { type: 'application/json' }), false);
      else await this.disk.putText(this.path, text);
      // A queued upload or a lost response must not be reported as saved.
      if (await this.disk.getText(this.path) !== text) throw new Error('Диск пока не подтвердил запись. Зашифрованный черновик сохранён в этом браузере.');
    }
    sync() {
      if (this.changingCode) return Promise.reject(new Error('Дождитесь завершения смены кода.'));
      try { this.noRecoveryChange(); } catch (e) { return Promise.reject(e); }
      if (this.saving) return this.saving;
      const work = this.syncNow();
      this.saving = work;
      work.finally(() => { if (this.saving === work) this.saving = null; }).catch(() => {});
      return work;
    }
    async syncNow() {
      for (;;) {
        await this.queue;
        this.active();
        const captured = this.pending();
        if (!captured) return;
        const local = parse(captured);
        const remoteText = await this.disk.getText(this.path);
        this.active();
        if (captured !== this.pending()) continue;
        let data = await V.open(this.vault, local), rev = local.rev || 1;
        if (remoteText !== null) {
          const remote = parse(remoteText);
          const theirs = await V.open(this.vault, remote);
          E.validate(theirs);
          this.vault.header = header(remote);
          data = E.merge(theirs, data); // always merge, even when rev numbers match
          rev = Math.max(rev, remote.rev || 1) + 1;
        }
        const text = JSON.stringify(await V.seal(this.vault, data, rev));
        this.active();
        if (captured !== this.pending()) continue;
        this.write(text); this.data = data; this.rev = rev;
        await this.upload(text, remoteText === null);
        this.acknowledge(text); // never erase a later edit made during the upload
        if (this.closed) return;
      }
    }
    async refresh() {
      this.noRecoveryChange();
      if (this.pending()) return this.sync();
      if (this.saving || this.changingCode) return;
      const text = await this.disk.getText(this.path);
      this.active();
      if (text === null || this.pending() || this.changingCode) return;
      const file = parse(text), data = await V.open(this.vault, file);
      E.validate(data);
      if (this.pending() || this.changingCode) return;
      this.vault.header = header(file);
      this.data = E.merge(data, this.data); this.rev = Math.max(this.rev, file.rev || 1);
    }
    async changeCode(code) {
      this.active();
      if (this.changingCode) throw new Error('Дождитесь завершения смены кода.');
      await this.sync();
      await this.queue;
      this.active();
      if (this.changingCode) throw new Error('Дождитесь завершения смены кода.');
      this.changingCode = true;
      try {
        // Keep a recoverable copy under the old code until the new header is
        // confirmed on Disk. A failed operation never announces a new code.
        const before = JSON.stringify(await V.seal(this.vault, this.data, this.rev + 1));
        this.write(before);
        const next = { ...this.vault, header: clone(this.vault.header) };
        await V.changeCode(next, code);
        const text = JSON.stringify(await V.seal(next, this.data, this.rev + 2));
        await this.upload(text, false);
        this.vault = next; this.rev += 2;
        this.acknowledge(before);
      } finally { this.changingCode = false; }
    }
    newRecovery(password) {
      return this.startAccessChange(() => this.replaceAccess(
        (file) => V.unlock(file, password, false),
        async (next) => ({ recovery: await V.newRecovery(next) })
      ));
    }
    enableAdminRecovery(enroll) {
      return this.startAccessChange(() => this.replaceAccess(
        (file) => this.copyOpenVault(file),
        async (next) => {
          const value = await enroll();
          await V.addAdmin(next, value.id, value.secret);
          return { adminId: value.id };
        }
      ));
    }
    resetCodeAfterAdmin(code) {
      return this.startAccessChange(() => this.replaceAccess(
        (file) => this.copyOpenVault(file),
        async (next) => { await V.changeCode(next, code); return {}; }
      ));
    }
    copyOpenVault(file) {
      this.active();
      return { header: header(file), raw: new Uint8Array(this.vault.raw), key: this.vault.key };
    }
    async adminRecoveryId() {
      const change = this.recoveryChange();
      const text = change ? change.before : ((await this.disk.getText(this.path)) || this.pending());
      const id = text && V.adminId(parse(text));
      if (!id) throw new Error('Восстановление через администратора для этого файла заранее не настроено. Нужен прежний код экономики или код восстановления. Старый файл сохранён.');
      return id;
    }
    startAccessChange(run) {
      try {
        this.active();
        if (this.changingCode) throw new Error('Дождитесь завершения смены кода.');
        this.noRecoveryChange();
      } catch (e) { return Promise.reject(e); }
      // Lock synchronously. Previously accepted edits and uploads may finish;
      // new edits/autosaves/password changes cannot race this transaction.
      this.changingCode = true;
      const work = run();
      this.recovering = work;
      work.finally(() => { this.changingCode = false; this.recovering = null; }).catch(() => {});
      return work;
    }
    async replaceAccess(authorize, mutate) {
      let verified, change, next;
      try {
        if (this.saving) await this.saving;
        await this.queue;
        this.active();
        const original = await this.disk.getText(this.path);
        if (original === null) throw new Error('Сначала сохраните экономику на Диске, затем повторите выпуск кода восстановления.');
        const file = parse(original);
        verified = await authorize(file);
        const cloud = await V.open(verified, file);
        E.validate(cloud);
        // Also check that the local data belongs to this vault before merging.
        const local = parse(this.pending() || JSON.stringify(await V.seal(this.vault, this.data, this.rev)));
        const data = E.merge(cloud, await V.open(verified, local));
        E.validate(data);
        const rev = Math.max(this.rev, file.rev) + 1;
        const before = JSON.stringify(await V.seal(verified, data, rev));
        next = { ...verified, header: clone(verified.header) };
        const result = await mutate(next);
        const after = JSON.stringify(await V.seal(next, data, rev + 1));
        this.checkedStore(this.draftKey, before);
        const backupPath = this.path + '.recovery-backup-' + globalThis.crypto.randomUUID() + '.json';
        // Unique encrypted backup, including unsent edits, in the same private
        // directory. Never replace the live file until the backup is read back.
        try { await this.disk.putBlob(backupPath, new Blob([before], { type: 'application/json' }), false); } catch (_) { /* read-back decides */ }
        if (await this.disk.getText(backupPath) !== before) throw new Error('Диск не подтвердил резервную копию. Код восстановления не изменён.');
        if (await this.disk.getText(this.path) !== original) throw new Error('Экономика на Диске изменилась во время проверки. Повторите выпуск кода; чужие изменения не перезаписаны.');
        change = { version: 1, original, before, after };
        this.checkedStore(this.recoveryKey, JSON.stringify(change));
        try { await this.disk.putText(this.path, after); } catch (_) { /* a lost response may still mean a successful upload */ }
        if (await this.disk.getText(this.path) !== after) throw new Error('Диск не подтвердил новый код восстановления.');
        // Do not display the new secret while a stale draft/rollback journal can
        // undo it on reload. These records contain ciphertext, never the secret.
        this.checkedStore(this.draftKey, null);
        this.checkedStore(this.recoveryKey, null);
        this.vault.raw.fill(0);
        this.vault = next; this.data = data; this.rev = rev + 1;
        verified = null; // its raw key now belongs to this.vault
        return { ...result, backupPath };
      } catch (e) {
        if (change) {
          try { await this.restoreRecoveryChange(change); }
          catch (restoreError) {
            throw new Error('Сохранение нового кода не подтверждено; новый код не выдан. Не удаляйте данные браузера. Закройте экономику и повторите вход при доступном Диске для завершения отката. ' + restoreError.message);
          }
        }
        throw e;
      } finally {
        if (verified) verified.raw.fill(0);
      }
    }
    async close() {
      // An accepted edit is encrypted locally before its form closes. Wait for
      // that short checkpoint; network errors cannot make the draft disappear.
      await this.queue;
      if (this.recovering) await this.recovering.catch(() => {});
      this.closed = true;
      this.data = null;
      if (this.vault) this.vault.raw.fill(0);
      this.vault = null;
      if (this.saving) await this.saving.catch(() => {});
    }
  }
  const api = { Session, acquire, parse };
  if (common) module.exports = api; else root.ProrabEconomyStore = api;
})(typeof window !== 'undefined' ? window : globalThis);
