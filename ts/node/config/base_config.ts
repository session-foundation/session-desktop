import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { dirname } from 'path';

const ENCODING = 'utf8';

type ValueType = number | string | boolean | null | object;

const RENAME_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_ATTEMPTS = 10;
const RENAME_RETRY_MS = 50;

/**
 * On Windows a rename over a file something else has open (an antivirus or the search indexer)
 * fails with EPERM, EACCES or EBUSY for a moment, so it is tried again for up to half a second, as
 * write-file-atomic and graceful-fs do. Synchronous, like the rest of the config.
 */
function renameWithRetry(from: string, to: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (e) {
      if (attempt >= RENAME_ATTEMPTS || !RENAME_RETRY_CODES.has(e?.code)) {
        throw e;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RENAME_RETRY_MS);
    }
  }
}

/**
 * Flushes a rename to disk. Windows can't open a folder to flush it, and NTFS records the rename in
 * its journal anyway, so a failure here is not an error.
 */
function syncFolder(folder: string) {
  let fd: number | undefined;
  try {
    fd = openSync(folder, 'r');
    fsyncSync(fd);
  } catch {
    // Not supported here.
  } finally {
    if (fd !== undefined) {
      closeSync(fd);
    }
  }
}

export function start(
  name: string,
  targetPath: string,
  options: {
    allowMalformedOnStartup?: boolean;
  } = {}
) {
  const { allowMalformedOnStartup } = options;
  let cachedValue: Record<string, ValueType> = {};

  try {
    const text = readFileSync(targetPath, ENCODING);
    cachedValue = JSON.parse(text);
    console.log(`config/get: Successfully read ${name} config file`);

    if (!cachedValue) {
      console.log(`config/get: ${name} config value was falsy, cache is now empty object`);
      cachedValue = Object.create(null);
    }
  } catch (error) {
    if (!allowMalformedOnStartup && error.code !== 'ENOENT') {
      throw error;
    }

    console.log(`config/get: Did not find ${name} config file, cache is now empty object`);
    cachedValue = Object.create(null);
  }

  function get(keyPath: string) {
    return cachedValue[keyPath];
  }

  function save() {
    console.log(`config/set: Saving ${name} config to disk`);
    const text = JSON.stringify(cachedValue, null, '  ');
    // Written aside, flushed to disk, then renamed over, so neither a crash nor a power cut can
    // leave it half written or empty: it holds the database key.
    const tmpPath = `${targetPath}.tmp`;
    const fd = openSync(tmpPath, 'w');
    try {
      writeFileSync(fd, text, ENCODING);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameWithRetry(tmpPath, targetPath);
    syncFolder(dirname(targetPath));
    console.log(`config/set: Saved ${name} config to disk`);
  }

  function set(keyPath: string, value: ValueType) {
    cachedValue[keyPath] = value;
    save();
  }

  function unset(keyPath: string) {
    delete cachedValue[keyPath];
    save();
  }

  function remove() {
    console.log(`config/remove: Deleting ${name} config from disk`);
    unlinkSync(targetPath);
    cachedValue = Object.create(null);
  }

  return {
    set,
    get,
    unset,
    remove,
  };
}
