import { expect } from 'chai';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Sinon from 'sinon';

import {
  BACKUP_MANIFEST,
  BackupError,
  backupFailedForSpace,
  installBackup,
  readBackup,
  writeBackup,
  type BackupManifest,
} from '../../../../node/backup';
import { toPortableAttachmentPath } from '../../../../shared/attachments/shared_attachments';
import { createAbsolutePathGetter } from '../../../../util/attachment/attachments_files';

const NOW = new Date(2026, 11, 10, 9, 30, 0);

async function expectBackupError(promise: Promise<unknown>, reason: BackupError['reason']) {
  try {
    await promise;
  } catch (e) {
    expect(e).to.be.instanceOf(BackupError);
    expect((e as BackupError).reason).to.eq(reason);
    return;
  }
  expect.fail(`expected a ${reason} BackupError`);
}

describe('backup', () => {
  let root: string;
  let userData: string;
  let destination: string;

  function makeBackup(overrides: Partial<Parameters<typeof writeBackup>[0]> = {}) {
    return writeBackup({
      destination,
      userDataPath: userData,
      appVersion: '1.18.5',
      schemaVersion: 58,
      exportDatabase: file => writeFileSync(file, 'encrypted database'),
      now: NOW,
      ...overrides,
    });
  }

  function editManifest(folder: string, edit: (m: BackupManifest) => void) {
    const file = path.join(folder, BACKUP_MANIFEST);
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    edit(manifest);
    writeFileSync(file, JSON.stringify(manifest));
  }

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'session-backup-test-'));
    userData = path.join(root, 'userData');
    destination = path.join(root, 'backups');
    mkdirSync(path.join(userData, 'attachments.noindex', 'ab'), { recursive: true });
    writeFileSync(path.join(userData, 'attachments.noindex', 'ab', 'abcd'), 'encrypted attachment');
    mkdirSync(destination);
  });

  afterEach(() => {
    Sinon.restore();
    rmSync(root, { recursive: true, force: true });
  });

  it('writes a dated folder with the database, attachments and a manifest', async () => {
    const folder = await makeBackup();

    expect(path.basename(folder)).to.eq('Session Backup 2026-12-10 09-30-00');
    const manifest = await readBackup({ folder, schemaVersion: 58 });
    expect(manifest.appVersion).to.eq('1.18.5');
    expect(manifest.files.map(f => f.path).sort()).to.deep.eq([
      'attachments.noindex/ab/abcd',
      'sql/db.sqlite',
    ]);
  });

  it('restores the database and attachments over what was there', async () => {
    const folder = await makeBackup();
    const other = path.join(root, 'other');
    mkdirSync(path.join(other, 'sql'), { recursive: true });
    writeFileSync(path.join(other, 'sql', 'db.sqlite'), 'onboarding database');
    writeFileSync(path.join(other, 'sql', 'db.sqlite-wal'), 'onboarding wal');
    mkdirSync(path.join(other, 'attachments.noindex'));
    writeFileSync(path.join(other, 'attachments.noindex', 'stale'), 'stale');

    const manifest = await readBackup({ folder, schemaVersion: 58 });

    await installBackup({ folder, manifest, userDataPath: other });

    expect(readFileSync(path.join(other, 'sql', 'db.sqlite'), 'utf8')).to.eq('encrypted database');
    expect(existsSync(path.join(other, 'sql', 'db.sqlite-wal'))).to.eq(false);
    expect(readdirSync(path.join(other, 'attachments.noindex'))).to.deep.eq(['ab']);
  });

  it('restores only the files the manifest lists', async () => {
    const folder = await makeBackup();
    const manifest = await readBackup({ folder, schemaVersion: 58 });
    writeFileSync(path.join(folder, 'attachments.noindex', 'ab', 'added'), 'added later');
    writeFileSync(path.join(folder, 'config.json'), '{}');
    const other = path.join(root, 'other');

    await installBackup({ folder, manifest, userDataPath: other });

    expect(readdirSync(path.join(other, 'attachments.noindex', 'ab'))).to.deep.eq(['abcd']);
    expect(existsSync(path.join(other, 'config.json'))).to.eq(false);
  });

  it('refuses a file changed between choosing and restoring', async () => {
    const folder = await makeBackup();
    const manifest = await readBackup({ folder, schemaVersion: 58 });
    writeFileSync(path.join(folder, 'sql', 'db.sqlite'), 'swapped database');

    await expectBackupError(
      installBackup({ folder, manifest, userDataPath: path.join(root, 'other') }),
      'damaged'
    );
  });

  it('refuses a file replaced by a link', async () => {
    const folder = await makeBackup();
    const attachment = path.join(folder, 'attachments.noindex', 'ab', 'abcd');
    const elsewhere = path.join(root, 'elsewhere');
    writeFileSync(elsewhere, 'encrypted attachment');
    rmSync(attachment);
    symlinkSync(elsewhere, attachment);

    await expectBackupError(readBackup({ folder, schemaVersion: 58 }), 'damaged');
  });

  it('never restores a file outside the database and attachments', async () => {
    const folder = await makeBackup();
    writeFileSync(path.join(folder, 'config.json'), '{}');
    editManifest(folder, m => {
      m.files.push({ path: 'config.json', size: 2, sha256: '' });
    });
    await expectBackupError(readBackup({ folder, schemaVersion: 58 }), 'damaged');
  });

  it('leaves nothing behind when the export fails', async () => {
    try {
      await makeBackup({
        exportDatabase: () => {
          throw new Error('disk full');
        },
      });
      expect.fail('expected the export to fail');
    } catch (e) {
      expect((e as Error).message).to.eq('disk full');
    }
    expect(readdirSync(destination)).to.deep.eq([]);
  });

  it('rejects a folder that is not a backup', async () => {
    await expectBackupError(readBackup({ folder: userData, schemaVersion: 58 }), 'not-a-backup');
  });

  it('rejects an unfinished backup', async () => {
    const folder = await makeBackup();
    rmSync(path.join(folder, BACKUP_MANIFEST));
    await expectBackupError(readBackup({ folder, schemaVersion: 58 }), 'incomplete');
  });

  it('rejects a backup with a missing file', async () => {
    const folder = await makeBackup();
    rmSync(path.join(folder, 'attachments.noindex', 'ab', 'abcd'));
    await expectBackupError(readBackup({ folder, schemaVersion: 58 }), 'incomplete');
  });

  it('rejects a backup with a changed file', async () => {
    const folder = await makeBackup();
    writeFileSync(path.join(folder, 'sql', 'db.sqlite'), 'encrypted databasE');
    await expectBackupError(readBackup({ folder, schemaVersion: 58 }), 'damaged');
  });

  it('rejects a backup from a newer database version', async () => {
    const folder = await makeBackup({ schemaVersion: 59 });
    await expectBackupError(readBackup({ folder, schemaVersion: 58 }), 'newer-version');
  });

  it('never reads outside the backup folder', async () => {
    const folder = await makeBackup();
    editManifest(folder, m => {
      m.files.push({ path: '../../outside', size: 0, sha256: '' });
    });
    await expectBackupError(readBackup({ folder, schemaVersion: 58 }), 'damaged');
  });

  it('installs the database last, so a stop part way leaves none', async () => {
    const folder = await makeBackup();
    editManifest(folder, m => {
      m.files.sort((a, b) =>
        a.path === 'sql/db.sqlite' ? -1 : b.path === 'sql/db.sqlite' ? 1 : 0
      );
    });
    const manifest = await readBackup({ folder, schemaVersion: 58 });
    expect(manifest.files[0].path).to.eq('sql/db.sqlite');
    writeFileSync(path.join(folder, 'attachments.noindex', 'ab', 'abcd'), 'swapped attachment');
    const other = path.join(root, 'other');

    await expectBackupError(installBackup({ folder, manifest, userDataPath: other }), 'damaged');
    expect(existsSync(path.join(other, 'sql', 'db.sqlite'))).to.eq(false);
  });

  it('never installs a file in place of the attachments folder', async () => {
    const folder = await makeBackup();
    editManifest(folder, m => {
      m.files.push({ path: 'attachments.noindex', size: 0, sha256: '' });
    });
    await expectBackupError(readBackup({ folder, schemaVersion: 58 }), 'damaged');
  });

  it('refuses a linked folder inside the backup', async () => {
    const folder = await makeBackup();
    const elsewhere = path.join(root, 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(path.join(elsewhere, 'abcd'), 'encrypted attachment');
    rmSync(path.join(folder, 'attachments.noindex', 'ab'), { recursive: true });
    symlinkSync(elsewhere, path.join(folder, 'attachments.noindex', 'ab'));

    await expectBackupError(readBackup({ folder, schemaVersion: 58 }), 'damaged');
  });

  it('leaves out an attachment deleted while the backup is made', async () => {
    writeFileSync(path.join(userData, 'attachments.noindex', 'ab', 'abef'), 'disappearing');
    const copyFile = fsPromises.copyFile;
    Sinon.stub(fsPromises, 'copyFile').callsFake(async (from, to, mode) => {
      if (String(from).endsWith('abef')) {
        throw Object.assign(new Error('gone'), { code: 'ENOENT' });
      }
      return copyFile(from, to, mode);
    });

    const folder = await makeBackup();
    const manifest = await readBackup({ folder, schemaVersion: 58 });
    expect(manifest.files.map(f => f.path).sort()).to.deep.eq([
      'attachments.noindex/ab/abcd',
      'sql/db.sqlite',
    ]);
  });

  describe('a failed export', () => {
    function stubFreeBytes(free: number) {
      Sinon.stub(fsPromises, 'statfs').resolves({ bavail: free, bsize: 1 } as any);
    }

    beforeEach(() => {
      mkdirSync(path.join(userData, 'sql'));
      writeFileSync(path.join(userData, 'sql', 'db.sqlite'), 'x'.repeat(1000));
    });

    it('is out of space when a write says so', async () => {
      const error = Object.assign(new Error('full'), { code: 'ENOSPC' });
      expect(await backupFailedForSpace({ error, destination, userDataPath: userData })).to.eq(
        true
      );
    });

    it('is out of space when the database export fails with less room than the database', async () => {
      stubFreeBytes(999);
      const error = new Error('SQLITE_FULL');
      expect(await backupFailedForSpace({ error, destination, userDataPath: userData })).to.eq(
        true
      );
    });

    it('is not out of space when there is room for the database', async () => {
      stubFreeBytes(10_000);
      const error = new Error('something else');
      expect(await backupFailedForSpace({ error, destination, userDataPath: userData })).to.eq(
        false
      );
    });
  });

  describe('attachment paths', () => {
    it('reads a path stored on Windows on every platform', () => {
      expect(toPortableAttachmentPath('ab\\abcd')).to.eq('ab/abcd');
      expect(toPortableAttachmentPath('ab/abcd')).to.eq('ab/abcd');
      const getter = createAbsolutePathGetter(path.join(userData, 'attachments.noindex'));
      expect(getter('ab\\abcd')).to.eq(path.join(userData, 'attachments.noindex', 'ab', 'abcd'));
    });
  });
});
