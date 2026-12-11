import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  statfs,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';

/**
 * A backup is a plain folder, not an archive: the database is encrypted (with the app password)
 * and so are the attachments, so compressing would save next to nothing, and a folder can be
 * copied, checked and resumed with ordinary tools.
 *
 *   Session Backup <date>/
 *     manifest.json            written last: a folder without it is an unfinished backup
 *     sql/db.sqlite            the database, encrypted with the app password
 *     attachments.noindex/     the attachments, encrypted with a key kept in the database
 */
export const BACKUP_MANIFEST = 'manifest.json';
export const BACKUP_FORMAT = 1;
const DATABASE_FILE = path.join('sql', 'db.sqlite');
const ATTACHMENTS_FOLDER = 'attachments.noindex';

export type BackupFile = { path: string; size: number; sha256: string };

export type BackupManifest = {
  format: typeof BACKUP_FORMAT;
  createdAt: string;
  appVersion: string;
  /** The database's migration version: a backup from a newer app can't be opened by an older one. */
  schemaVersion: number;
  files: Array<BackupFile>;
};

export type BackupErrorReason = 'not-a-backup' | 'incomplete' | 'newer-version' | 'damaged';

export class BackupError extends Error {
  public readonly reason: BackupErrorReason;

  constructor(reason: BackupErrorReason, message: string) {
    super(message);
    this.name = 'BackupError';
    this.reason = reason;
  }
}

/** Paths in the manifest always use `/`, so a backup made on Windows reads on macOS and back. */
function toManifestPath(relative: string) {
  return relative.split(path.sep).join('/');
}

function fromManifestPath(manifestPath: string) {
  const relative = path.normalize(manifestPath.split('/').join(path.sep));
  // A manifest is read from wherever the user points us: never follow it out of the folder.
  if (path.isAbsolute(relative) || relative.split(path.sep).includes('..')) {
    throw new BackupError('damaged', `Unexpected path in the backup: ${manifestPath}`);
  }
  // Only the database and files inside the attachments folder are ever restored: never
  // config.json, anything else, or a file in place of the attachments folder itself.
  const parts = relative.split(path.sep);
  if (relative !== DATABASE_FILE && (parts[0] !== ATTACHMENTS_FOLDER || parts.length < 2)) {
    throw new BackupError('damaged', `Unexpected file in the backup: ${manifestPath}`);
  }
  return relative;
}

/**
 * Throws unless `file`, with every folder on its way, stays inside `root`: `lstat` only sees a link
 * at the last step, and a linked folder in a backup could point anywhere.
 */
async function checkInside(root: string, file: string, entry: BackupFile) {
  const [realRoot, realFile] = await Promise.all([realpath(root), realpath(file)]);
  if (!realFile.startsWith(realRoot + path.sep)) {
    throw new BackupError('damaged', `Outside the backup: ${entry.path}`);
  }
}

/** Throws unless `file` is a regular file (not a link) matching its manifest entry. */
async function checkFile(file: string, entry: BackupFile) {
  const info = await lstat(file);
  if (!info.isFile()) {
    throw new BackupError('damaged', `Not a plain file: ${entry.path}`);
  }
  if (info.size !== entry.size || (await sha256Of(file)) !== entry.sha256) {
    throw new BackupError('damaged', `Changed since the backup was made: ${entry.path}`);
  }
}

async function sha256Of(file: string) {
  const hash = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    createReadStream(file)
      .on('data', chunk => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve());
  });
  return hash.digest('hex');
}

async function listFiles(root: string, relative = ''): Promise<Array<string>> {
  const entries = await readdir(path.join(root, relative), { withFileTypes: true });
  const files: Array<string> = [];
  for (const entry of entries) {
    const child = path.join(relative, entry.name);
    if (entry.isDirectory()) {
      // eslint-disable-next-line no-await-in-loop
      files.push(...(await listFiles(root, child)));
    } else if (entry.isFile()) {
      files.push(child);
    }
  }
  return files;
}

function backupFolderName(now: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  return `Session Backup ${date} ${time}`;
}

/**
 * Writes a backup into a new folder inside `destination`, and returns that folder. Nothing is left
 * behind if it fails part way.
 */
export async function writeBackup({
  destination,
  userDataPath,
  appVersion,
  schemaVersion,
  exportDatabase,
  now = new Date(),
}: {
  destination: string;
  userDataPath: string;
  appVersion: string;
  schemaVersion: number;
  /** Writes an encrypted copy of the open database to this path. */
  exportDatabase: (file: string) => void | Promise<void>;
  now?: Date;
}): Promise<string> {
  const folder = path.join(destination, backupFolderName(now));
  if (existsSync(folder)) {
    throw new Error(`A backup already exists at ${folder}`);
  }
  // Build it under a temporary name, so an interrupted backup never looks like a finished one.
  const building = `${folder}.partial`;
  await rm(building, { recursive: true, force: true });
  try {
    await mkdir(path.join(building, 'sql'), { recursive: true });
    await exportDatabase(path.join(building, DATABASE_FILE));

    // After the database, on purpose: an attachment is written once, under a new name, and only
    // then recorded in the database. So a file still being written while it is copied is one this
    // database copy doesn't refer to, and a cut-short copy of it costs nothing.
    const attachments = path.join(userDataPath, ATTACHMENTS_FOLDER);
    if (existsSync(attachments)) {
      for (const relative of await listFiles(attachments)) {
        const target = path.join(building, ATTACHMENTS_FOLDER, relative);
        // eslint-disable-next-line no-await-in-loop
        await mkdir(path.dirname(target), { recursive: true });
        try {
          // eslint-disable-next-line no-await-in-loop
          await copyFile(path.join(attachments, relative), target);
        } catch (e) {
          // Deleted since it was listed (a message that disappeared, or was deleted): if this
          // database copy refers to it, that message had its attachment removed anyway.
          if (e?.code !== 'ENOENT') {
            throw e;
          }
        }
      }
    }

    const files: Array<BackupFile> = [];
    for (const relative of await listFiles(building)) {
      const file = path.join(building, relative);
      // eslint-disable-next-line no-await-in-loop
      const [{ size }, sha256] = await Promise.all([stat(file), sha256Of(file)]);
      files.push({ path: toManifestPath(relative), size, sha256 });
    }
    const manifest: BackupManifest = {
      format: BACKUP_FORMAT,
      createdAt: now.toISOString(),
      appVersion,
      schemaVersion,
      files,
    };
    await writeFile(path.join(building, BACKUP_MANIFEST), JSON.stringify(manifest, null, 2));
    await rename(building, folder);
    return folder;
  } catch (e) {
    await rm(building, { recursive: true, force: true });
    throw e;
  }
}

/**
 * Whether a failed backup failed for lack of space where it was being saved. File writes say so
 * (ENOSPC, EDQUOT), but SQLCipher's export throws a plain error, so the free space is also compared
 * with the size of the database being exported.
 */
export async function backupFailedForSpace({
  error,
  destination,
  userDataPath,
}: {
  error: unknown;
  destination: string;
  userDataPath: string;
}) {
  const code = (error as { code?: unknown } | undefined)?.code;
  if (code === 'ENOSPC' || code === 'EDQUOT') {
    return true;
  }
  try {
    const database = path.join(userDataPath, DATABASE_FILE);
    let needed = 0;
    for (const suffix of ['', '-wal']) {
      try {
        // eslint-disable-next-line no-await-in-loop
        needed += (await stat(`${database}${suffix}`)).size;
      } catch (e) {
        // No WAL file: nothing to add.
      }
    }
    const { bavail, bsize } = await statfs(destination);
    return bavail * bsize < needed;
  } catch (e) {
    return false;
  }
}

function parseManifest(raw: string): BackupManifest {
  let manifest: unknown;
  try {
    manifest = JSON.parse(raw);
  } catch (e) {
    throw new BackupError('damaged', 'The backup manifest is not valid JSON');
  }
  const m = manifest as Partial<BackupManifest>;
  if (
    !m ||
    typeof m.format !== 'number' ||
    typeof m.schemaVersion !== 'number' ||
    typeof m.createdAt !== 'string' ||
    typeof m.appVersion !== 'string' ||
    !Array.isArray(m.files)
  ) {
    throw new BackupError('damaged', 'The backup manifest is missing fields');
  }
  if (m.format > BACKUP_FORMAT) {
    throw new BackupError('newer-version', `Backup format ${m.format} is newer than this app`);
  }
  return m as BackupManifest;
}

/**
 * Checks a folder is a complete, undamaged backup, and returns its manifest. Every file is checked
 * against its size and checksum. The manifest's schema version is only a first check: anyone can
 * edit it, so the caller checks the version the database itself records once it has the password.
 */
export async function readBackup({
  folder,
  schemaVersion,
}: {
  folder: string;
  /** This app's database migration version. */
  schemaVersion: number;
}): Promise<BackupManifest> {
  const manifestFile = path.join(folder, BACKUP_MANIFEST);
  if (!existsSync(manifestFile)) {
    throw new BackupError(
      existsSync(path.join(folder, DATABASE_FILE)) ? 'incomplete' : 'not-a-backup',
      `No ${BACKUP_MANIFEST} in ${folder}`
    );
  }
  const manifest = parseManifest(await readFile(manifestFile, 'utf8'));
  if (manifest.schemaVersion > schemaVersion) {
    throw new BackupError(
      'newer-version',
      `The backup is from a newer version of Session (${manifest.appVersion})`
    );
  }
  if (!manifest.files.some(f => f.path === toManifestPath(DATABASE_FILE))) {
    throw new BackupError('damaged', 'The backup has no database');
  }
  for (const entry of manifest.files) {
    const file = path.join(folder, fromManifestPath(entry.path));
    if (!existsSync(file)) {
      throw new BackupError('incomplete', `Missing from the backup: ${entry.path}`);
    }
    // eslint-disable-next-line no-await-in-loop
    await checkInside(folder, file, entry);
    // eslint-disable-next-line no-await-in-loop
    await checkFile(file, entry);
  }
  return manifest;
}

export function backupDatabasePath(folder: string) {
  return path.join(folder, DATABASE_FILE);
}

/**
 * Replaces this device's database and attachments with the backup's. The database must already be
 * closed. Config (whether a password is set, the stored key) is the caller's to update.
 *
 * Only the files in `manifest` (from `readBackup`) are copied, and each copy is checked against it
 * again, since the folder may have changed since it was chosen. On a failure the caller removes
 * what was installed.
 */
export async function installBackup({
  folder,
  manifest,
  userDataPath,
}: {
  folder: string;
  manifest: BackupManifest;
  userDataPath: string;
}) {
  const database = path.join(userDataPath, DATABASE_FILE);
  await Promise.all(
    ['', '-wal', '-shm'].map(suffix => rm(`${database}${suffix}`, { force: true }))
  );
  await rm(path.join(userDataPath, ATTACHMENTS_FOLDER), { recursive: true, force: true });

  // The database last. A stop before it leaves no database, so the next start is onboarding
  // again; a stop after it, before the caller records the password, makes the next start ask for
  // the password the backup was made with.
  const databaseEntry = toManifestPath(DATABASE_FILE);
  const files = [
    ...manifest.files.filter(f => f.path !== databaseEntry),
    ...manifest.files.filter(f => f.path === databaseEntry),
  ];
  for (const entry of files) {
    const relative = fromManifestPath(entry.path);
    const source = path.join(folder, relative);
    const target = path.join(userDataPath, relative);
    // eslint-disable-next-line no-await-in-loop
    const info = await lstat(source);
    if (!info.isFile()) {
      throw new BackupError('damaged', `Not a plain file: ${entry.path}`);
    }
    // eslint-disable-next-line no-await-in-loop
    await checkInside(folder, source, entry);
    // eslint-disable-next-line no-await-in-loop
    await mkdir(path.dirname(target), { recursive: true });
    // eslint-disable-next-line no-await-in-loop
    await copyFile(source, target);
    // eslint-disable-next-line no-await-in-loop
    await checkFile(target, entry);
  }
}
