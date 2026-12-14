import crypto from 'crypto';

/**
 * Where the SQLCipher key of a database without an app password is kept.
 *
 * It is sealed with the OS keychain through Electron's `safeStorage` wherever one is available, and
 * only stored as is in `config.json` where there is none, which was the only behaviour before. With
 * an app password the password itself is the key, so nothing is kept at all.
 */

/** The parts of Electron's `safeStorage` this needs, so the tests can stand in for the keychain. */
export interface KeySealer {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
  getSelectedStorageBackend(): string;
}

/** The parts of `userConfig` this needs. */
export interface KeyConfig {
  get(keyPath: string): unknown;
  set(keyPath: string, value: string): void;
  unset(keyPath: string): void;
}

export type DatabaseKeyDeps = {
  config: KeyConfig;
  sealer: KeySealer;
  platform: NodeJS.Platform;
};

/** The key as it was always stored: 64 hex characters, in clear. */
const PLAIN_KEY = 'key';
/** The key sealed by `safeStorage`, base64. */
const SEALED_KEY = 'encryptedKey';
/**
 * The Linux backend that sealed it. A different backend may still open it (KDE Plasma 6 reports the
 * same wallet as kwallet6 that Plasma 5 reported as kwallet5), so it is tried. Remembering it lets
 * a failure there say the keychain changed, which Retry may fix, rather than that the key is lost.
 */
const SEALED_BACKEND = 'encryptedKeyBackend';

const KEY_BYTES = 32;
const VALID_KEY = /^[0-9a-f]{64}$/i;

/**
 * The keychain holds the key but can't give it back right now: locked, refused, or a different
 * backend. Trying again may work, so the user is offered Retry.
 */
export class DatabaseKeyUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatabaseKeyUnavailableError';
  }
}

/** A database exists but no usable key for it does. Trying again can't help. */
export class DatabaseKeyMissingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatabaseKeyMissingError';
  }
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Whether the key can be sealed here. On Linux without a secret service Electron falls back to
 * `basic_text`, a key built into Chromium which protects nothing, so that counts as no keychain.
 */
function canSeal({ sealer, platform }: DatabaseKeyDeps) {
  if (platform === 'linux') {
    const backend = sealer.getSelectedStorageBackend();
    if (backend === 'basic_text' || backend === 'unknown') {
      return false;
    }
  }
  return sealer.isEncryptionAvailable();
}

/**
 * Seals `key` and reads it back before it replaces the clear copy, so a keychain that answers but
 * can't return what it was given never costs the key. Returns whether the key is now sealed.
 */
function sealKey(deps: DatabaseKeyDeps, key: string): boolean {
  const { config, sealer, platform } = deps;
  if (!canSeal(deps)) {
    return false;
  }
  try {
    const sealed = sealer.encryptString(key);
    if (sealer.decryptString(sealed) !== key) {
      console.warn('database key: the keychain did not return the key it sealed, keeping it as is');
      return false;
    }
    config.set(SEALED_KEY, sealed.toString('base64'));
    if (platform === 'linux') {
      config.set(SEALED_BACKEND, sealer.getSelectedStorageBackend());
    }
    config.unset(PLAIN_KEY);
    return true;
  } catch (e) {
    console.warn(`database key: could not seal the key, keeping it as is: ${errorText(e)}`);
    return false;
  }
}

function unsealKey(deps: DatabaseKeyDeps, sealedBase64: string): string {
  const { config, sealer, platform } = deps;
  const sealedWith = platform === 'linux' ? config.get(SEALED_BACKEND) : undefined;
  const current = platform === 'linux' ? sealer.getSelectedStorageBackend() : undefined;
  const backendChanged = typeof sealedWith === 'string' && sealedWith !== current;
  const changedText = backendChanged
    ? `; it was sealed with ${sealedWith} and the keychain in use is ${current}`
    : '';

  if (!sealer.isEncryptionAvailable()) {
    throw new DatabaseKeyUnavailableError(
      `The keychain holding the database key is not available${changedText}`
    );
  }

  let key: string;
  try {
    key = sealer.decryptString(Buffer.from(sealedBase64, 'base64'));
  } catch (e) {
    throw new DatabaseKeyUnavailableError(
      `The keychain could not unseal the database key (${errorText(e)})${changedText}`
    );
  }
  if (!VALID_KEY.test(key)) {
    // From another keychain this is that keychain's failure, not a lost key.
    if (backendChanged) {
      throw new DatabaseKeyUnavailableError(
        `The keychain did not return a valid database key${changedText}`
      );
    }
    throw new DatabaseKeyMissingError('The keychain returned a database key that is not valid');
  }
  if (backendChanged && current) {
    console.info(`database key: unsealed by ${current}, sealed with ${sealedWith}`);
    config.set(SEALED_BACKEND, current);
  }
  return key;
}

function mintKey(deps: DatabaseKeyDeps): string {
  const key = crypto.randomBytes(KEY_BYTES).toString('hex');
  // Written in clear first, so the key exists on disk before anything else can fail.
  deps.config.set(PLAIN_KEY, key);
  sealKey(deps, key);
  return key;
}

/**
 * The key to open the database with when it has no app password.
 *
 * - A key still kept in clear is used, then sealed if a keychain is available (existing installs).
 * - A sealed key is unsealed; if that fails this throws, and **never** makes a new key while one is
 *   sealed: a new key can't open the database, and losing the old one loses every message.
 * - With no key at all, a new one is made only when there is no database for it to fail to open.
 */
export function getDatabaseKey(
  deps: DatabaseKeyDeps,
  { databaseExists }: { databaseExists: boolean }
) {
  const { config } = deps;
  const plain = config.get(PLAIN_KEY);
  if (typeof plain === 'string' && plain) {
    sealKey(deps, plain);
    return plain;
  }

  const sealed = config.get(SEALED_KEY);
  if (typeof sealed === 'string' && sealed) {
    return unsealKey(deps, sealed);
  }

  if (databaseExists) {
    throw new DatabaseKeyMissingError('The database exists but its key is missing');
  }
  return mintKey(deps);
}

/**
 * The stored key, if there is one and it can be had, without sealing, minting or recording
 * anything. With an app password there should be none: one is only left by a stop in the middle of
 * setting or removing the password, and it may be what opens the database.
 */
export function peekDatabaseKey(deps: DatabaseKeyDeps): string | undefined {
  const plain = deps.config.get(PLAIN_KEY);
  if (typeof plain === 'string' && VALID_KEY.test(plain)) {
    return plain;
  }
  const sealed = deps.config.get(SEALED_KEY);
  if (typeof sealed !== 'string' || !sealed || !deps.sealer.isEncryptionAvailable()) {
    return undefined;
  }
  try {
    const key = deps.sealer.decryptString(Buffer.from(sealed, 'base64'));
    return VALID_KEY.test(key) ? key : undefined;
  } catch (e) {
    return undefined;
  }
}

/**
 * Forgets the stored key, once the database is keyed by an app password. The old key no longer
 * opens it, but it would still open any copy of the database taken before the password was set.
 */
export function forgetDatabaseKey({ config }: Pick<DatabaseKeyDeps, 'config'>) {
  for (const keyPath of [PLAIN_KEY, SEALED_KEY, SEALED_BACKEND]) {
    if (config.get(keyPath) !== undefined) {
      config.unset(keyPath);
    }
  }
}

/**
 * A new key for a database whose app password is being removed. Stored, sealed where possible,
 * before the database is rekeyed to it: if the app stops in between, the database still opens with
 * the password, and logging in with it forgets this key again.
 */
export function createDatabaseKey(deps: DatabaseKeyDeps) {
  forgetDatabaseKey(deps);
  return mintKey(deps);
}

/** Whether the stored key is sealed by the OS keychain, rather than kept in clear. */
export function isDatabaseKeySealed({ config }: Pick<DatabaseKeyDeps, 'config'>) {
  const sealed = config.get(SEALED_KEY);
  return typeof sealed === 'string' && sealed.length > 0 && config.get(PLAIN_KEY) === undefined;
}
