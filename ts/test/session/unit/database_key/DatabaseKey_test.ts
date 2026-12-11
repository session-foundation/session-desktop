import { expect } from 'chai';

import {
  createDatabaseKey,
  DatabaseKeyMissingError,
  DatabaseKeyUnavailableError,
  forgetDatabaseKey,
  getDatabaseKey,
  peekDatabaseKey,
  type DatabaseKeyDeps,
  type KeySealer,
} from '../../../../node/database_key';

const KEY = 'ab'.repeat(32);

/** A keychain that "seals" by prefixing, so a test can see what was sealed and break it at will. */
class FakeSealer implements KeySealer {
  public available = true;
  public backend = 'gnome_libsecret';
  public failDecrypt = false;
  public returnWrongKey = false;

  isEncryptionAvailable() {
    return this.available;
  }

  encryptString(plainText: string) {
    return Buffer.from(`sealed:${plainText}`);
  }

  decryptString(encrypted: Buffer) {
    if (this.failDecrypt) {
      throw new Error('keychain locked');
    }
    const text = encrypted.toString();
    if (!text.startsWith('sealed:')) {
      throw new Error('not sealed by this keychain');
    }
    return this.returnWrongKey ? 'cd'.repeat(32) : text.slice('sealed:'.length);
  }

  getSelectedStorageBackend() {
    return this.backend;
  }
}

class FakeConfig {
  public values: Record<string, string> = {};

  get(keyPath: string) {
    return this.values[keyPath];
  }

  set(keyPath: string, value: string) {
    this.values[keyPath] = value;
  }

  unset(keyPath: string) {
    delete this.values[keyPath];
  }
}

const sealedOf = (key: string) => Buffer.from(`sealed:${key}`).toString('base64');

describe('database key', () => {
  let config: FakeConfig;
  let sealer: FakeSealer;
  let deps: DatabaseKeyDeps;

  beforeEach(() => {
    config = new FakeConfig();
    sealer = new FakeSealer();
    deps = { config, sealer, platform: 'darwin' };
  });

  describe('a key still kept in clear', () => {
    it('is used, then sealed and removed from the config', () => {
      config.set('key', KEY);

      expect(getDatabaseKey(deps, { databaseExists: true })).to.eq(KEY);
      expect(config.values).to.deep.eq({ encryptedKey: sealedOf(KEY) });
      expect(getDatabaseKey(deps, { databaseExists: true })).to.eq(KEY);
    });

    it('stays in clear when there is no keychain', () => {
      sealer.available = false;
      config.set('key', KEY);

      expect(getDatabaseKey(deps, { databaseExists: true })).to.eq(KEY);
      expect(config.values).to.deep.eq({ key: KEY });
    });

    it("stays in clear when the keychain doesn't give back what it sealed", () => {
      sealer.returnWrongKey = true;
      config.set('key', KEY);

      expect(getDatabaseKey(deps, { databaseExists: true })).to.eq(KEY);
      expect(config.values).to.deep.eq({ key: KEY });
    });

    it('stays in clear on Linux without a secret service, and records nothing', () => {
      deps.platform = 'linux';
      sealer.backend = 'basic_text';
      config.set('key', KEY);

      expect(getDatabaseKey(deps, { databaseExists: true })).to.eq(KEY);
      expect(config.values).to.deep.eq({ key: KEY });
    });

    it('records the Linux backend it was sealed with', () => {
      deps.platform = 'linux';
      config.set('key', KEY);

      getDatabaseKey(deps, { databaseExists: true });
      expect(config.values).to.deep.eq({
        encryptedKey: sealedOf(KEY),
        encryptedKeyBackend: 'gnome_libsecret',
      });
    });
  });

  describe('a sealed key', () => {
    beforeEach(() => {
      config.set('encryptedKey', sealedOf(KEY));
    });

    it('is unsealed', () => {
      expect(getDatabaseKey(deps, { databaseExists: true })).to.eq(KEY);
    });

    it('can be retried, and no new key is made, when the keychain refuses', () => {
      sealer.failDecrypt = true;

      expect(() => getDatabaseKey(deps, { databaseExists: true })).to.throw(
        DatabaseKeyUnavailableError
      );
      expect(config.values).to.deep.eq({ encryptedKey: sealedOf(KEY) });

      sealer.failDecrypt = false;
      expect(getDatabaseKey(deps, { databaseExists: true })).to.eq(KEY);
    });

    it('can be retried when the keychain is not available', () => {
      sealer.available = false;

      expect(() => getDatabaseKey(deps, { databaseExists: true })).to.throw(
        DatabaseKeyUnavailableError
      );
      expect(config.values).to.deep.eq({ encryptedKey: sealedOf(KEY) });
    });

    it('is opened by a renamed Linux backend that can still unseal it, which is then recorded', () => {
      deps.platform = 'linux';
      sealer.backend = 'kwallet6';
      config.set('encryptedKeyBackend', 'kwallet5');

      expect(getDatabaseKey(deps, { databaseExists: true })).to.eq(KEY);
      expect(config.values.encryptedKeyBackend).to.eq('kwallet6');
    });

    it('can be retried, naming both backends, when a different Linux backend cannot unseal it', () => {
      deps.platform = 'linux';
      config.set('encryptedKeyBackend', 'kwallet5');
      sealer.failDecrypt = true;

      expect(() => getDatabaseKey(deps, { databaseExists: true })).to.throw(
        DatabaseKeyUnavailableError,
        /kwallet5.*gnome_libsecret/
      );
      expect(config.values.encryptedKeyBackend).to.eq('kwallet5');
    });

    it('is not reported missing when a different Linux backend returns something else', () => {
      deps.platform = 'linux';
      config.set('encryptedKeyBackend', 'kwallet5');
      config.set('encryptedKey', Buffer.from('sealed:not a key').toString('base64'));

      expect(() => getDatabaseKey(deps, { databaseExists: true })).to.throw(
        DatabaseKeyUnavailableError,
        /kwallet5.*gnome_libsecret/
      );
    });

    it('is reported missing when the keychain gives back something that is not a key', () => {
      config.set('encryptedKey', Buffer.from('sealed:not a key').toString('base64'));

      expect(() => getDatabaseKey(deps, { databaseExists: true })).to.throw(
        DatabaseKeyMissingError
      );
    });
  });

  describe('no stored key', () => {
    it('makes and seals a new key when there is no database', () => {
      const key = getDatabaseKey(deps, { databaseExists: false });

      expect(key).to.match(/^[0-9a-f]{64}$/);
      expect(config.values).to.deep.eq({ encryptedKey: sealedOf(key) });
    });

    it('makes a key kept in clear when there is no keychain', () => {
      sealer.available = false;
      const key = getDatabaseKey(deps, { databaseExists: false });

      expect(config.values).to.deep.eq({ key });
    });

    it('makes no key when there is a database it could not open', () => {
      expect(() => getDatabaseKey(deps, { databaseExists: true })).to.throw(
        DatabaseKeyMissingError
      );
      expect(config.values).to.deep.eq({});
    });
  });

  describe('app password', () => {
    it('forgets every stored form of the key once a password is set', () => {
      config.values = {
        key: KEY,
        encryptedKey: sealedOf(KEY),
        encryptedKeyBackend: 'kwallet6',
        dbHasPassword: 'true',
      };

      forgetDatabaseKey(deps);
      expect(config.values).to.deep.eq({ dbHasPassword: 'true' });
    });

    it('makes a new sealed key, not the old one, when the password is removed', () => {
      config.set('key', KEY);

      const key = createDatabaseKey(deps);
      expect(key).to.not.eq(KEY);
      expect(config.values).to.deep.eq({ encryptedKey: sealedOf(key) });
    });
  });

  describe('a key left over with an app password', () => {
    it('is read, sealed or in clear, without changing the config', () => {
      config.values = { encryptedKey: sealedOf(KEY), dbHasPassword: 'true' };
      expect(peekDatabaseKey(deps)).to.eq(KEY);
      expect(config.values).to.deep.eq({ encryptedKey: sealedOf(KEY), dbHasPassword: 'true' });

      config.values = { key: KEY };
      expect(peekDatabaseKey(deps)).to.eq(KEY);
      expect(config.values).to.deep.eq({ key: KEY });
    });

    it('is undefined, without throwing, when there is none or the keychain cannot give it', () => {
      expect(peekDatabaseKey(deps)).to.eq(undefined);

      config.set('encryptedKey', sealedOf(KEY));
      sealer.failDecrypt = true;
      expect(peekDatabaseKey(deps)).to.eq(undefined);

      sealer.failDecrypt = false;
      sealer.available = false;
      expect(peekDatabaseKey(deps)).to.eq(undefined);
      expect(config.values).to.deep.eq({ encryptedKey: sealedOf(KEY) });
    });
  });
});
