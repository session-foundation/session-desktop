import Sinon from 'sinon';
import { expect } from 'chai';

import { TestUtils } from '../../../test-utils';
import { ProRevocationCache } from '../../../../session/revocation_list/pro_revocation_list';
import type { Storage } from '../../../../util/storage';
import { DURATION } from '../../../../session/constants';

const validItemEffective = {
  effectiveMs: Date.now() - 2 * DURATION.DAYS, // this one is effective already
  revocationTagB64: 'QJGEFg4+FQkDzqeoWW5ghObbGB0IR/TTs4ve1MHzL9I=',
};
const validItemDelayed = {
  effectiveMs: Date.now() + 2 * DURATION.DAYS, // this one is delayed (not effective yet)
  revocationTagB64: 'b2ArHxhrhbSrV6/aVqOF5RYG55l74doHcB935pZyFxo=',
};
const validItemExpired = {
  effectiveMs: Date.now() - 6 * DURATION.DAYS, // this one is effective
  revocationTagB64: 'dfL3b6/G//0jNGOZDwOGVY4CWUOjoNkoR5tDTGeJtI4=',
};

// loadFromDbIfNeeded makes a few setup calls to get/put/remove, so we need to reset them
function resetHistories(...stubs: Array<Sinon.SinonStub<any>>) {
  stubs.forEach(stub => {
    stub.resetHistory();
  });
}

describe('ProRevocationCache', () => {
  let put: Sinon.SinonStub<Parameters<(typeof Storage)['put']>>;
  let get: Sinon.SinonStub<Parameters<(typeof Storage)['get']>>;

  beforeEach(() => {
    TestUtils.stubWindowLog();
    put = TestUtils.stubStorage('put');
    get = TestUtils.stubStorage('get');
  });

  afterEach(() => {
    Sinon.restore();
    ProRevocationCache.clear();
  });

  describe('getListItems', () => {
    it('can get from a fresh DB with 0 entries', async () => {
      put.resolves();
      get.returns([]);
      await ProRevocationCache.loadFromDbIfNeeded();
      resetHistories(put, get);

      const items = await ProRevocationCache.getListItems();
      expect(items).to.be.deep.equal([]);
      expect(put.callCount).to.eq(0);
      expect(get.callCount).to.eq(0);
    });

    it('can get from a fresh DB with null', async () => {
      put.resolves();
      get.returns(null);
      await ProRevocationCache.loadFromDbIfNeeded();
      resetHistories(put, get);

      const items = await ProRevocationCache.getListItems();
      expect(items).to.be.deep.equal([]);
      expect(put.callCount).to.eq(0);
      expect(get.callCount).to.eq(0);
    });

    it('can get from a fresh DB with existing entries', async () => {
      put.resolves();
      get.returns(JSON.stringify([validItemEffective, validItemDelayed]));
      await ProRevocationCache.loadFromDbIfNeeded();
      resetHistories(put, get);

      const items = await ProRevocationCache.getListItems();
      expect(items).to.be.deep.equal([validItemEffective, validItemDelayed]);
      expect(put.callCount).to.eq(0);
      expect(get.callCount).to.eq(0);
    });
  });

  describe('setListItems', () => {
    it('can get and retrieve entries', async () => {
      put.resolves();
      await ProRevocationCache.loadFromDbIfNeeded();
      resetHistories(put, get);

      await ProRevocationCache.setListItems([validItemEffective]);
      const itemsRetrieved = await ProRevocationCache.getListItems();
      expect(itemsRetrieved).to.be.deep.equal([validItemEffective]);
      expect(put.callCount).to.eq(1);
      expect(get.callCount).to.eq(0); // entry should been cached, so no get should be done

      // then empty the cache
      await ProRevocationCache.setListItems([]);
      const itemsRetrieved2 = await ProRevocationCache.getListItems();
      expect(put.callCount).to.eq(2);
      expect(itemsRetrieved2).to.be.deep.equal([]);
      expect(get.callCount).to.eq(0);

      // then add 2 entries
      await ProRevocationCache.setListItems([
        validItemEffective,
        validItemDelayed,
        validItemExpired,
      ]);
      const itemsRetrieved3 = await ProRevocationCache.getListItems(); // as there is no data in the DB, this will call get & put once more
      expect(itemsRetrieved3).to.be.deep.equal([
        validItemEffective,
        validItemDelayed,
        validItemExpired,
      ]);
      expect(put.callCount).to.eq(3);
      expect(get.callCount).to.eq(0);
    });
  });

  describe('isRevoked', () => {
    it('marked as revoked hash returns true', async () => {
      put.resolves();
      await ProRevocationCache.loadFromDbIfNeeded();

      await ProRevocationCache.setListItems([validItemEffective]);
      expect(
        ProRevocationCache.isB64HashEffectivelyRevoked(validItemEffective.revocationTagB64)
      ).to.eq(true);
    });
    it('non-present hash returns false', async () => {
      put.resolves();
      await ProRevocationCache.loadFromDbIfNeeded();

      await ProRevocationCache.setListItems([validItemEffective]);
      expect(
        ProRevocationCache.isB64HashEffectivelyRevoked(validItemDelayed.revocationTagB64)
      ).to.eq(false);
    });
    it('present but non effective hash returns false', async () => {
      put.resolves();
      await ProRevocationCache.loadFromDbIfNeeded();

      await ProRevocationCache.setListItems([validItemDelayed]);
      expect(
        ProRevocationCache.isB64HashEffectivelyRevoked(validItemDelayed.revocationTagB64)
      ).to.eq(false);
    });

    it('present but expired hash returns true when it is effective', async () => {
      put.resolves();
      await ProRevocationCache.loadFromDbIfNeeded();

      await ProRevocationCache.setListItems([validItemExpired]);
      expect(
        ProRevocationCache.isB64HashEffectivelyRevoked(validItemExpired.revocationTagB64)
      ).to.eq(true);
    });
  });

  describe('isB64HashRevokedAtMs', () => {
    it('is revoked at and after the effective time, and not before it', async () => {
      put.resolves();
      await ProRevocationCache.loadFromDbIfNeeded();

      await ProRevocationCache.setListItems([validItemEffective]);
      const { revocationTagB64, effectiveMs } = validItemEffective;
      expect(ProRevocationCache.isB64HashRevokedAtMs(revocationTagB64, effectiveMs - 1)).to.eq(
        false
      );
      expect(ProRevocationCache.isB64HashRevokedAtMs(revocationTagB64, effectiveMs)).to.eq(true);
      expect(
        ProRevocationCache.isB64HashRevokedAtMs(revocationTagB64, effectiveMs + DURATION.DAYS)
      ).to.eq(true);
    });

    it('is revoked after a future effective time even though it is not revoked now', async () => {
      put.resolves();
      await ProRevocationCache.loadFromDbIfNeeded();

      await ProRevocationCache.setListItems([validItemDelayed]);
      const { revocationTagB64, effectiveMs } = validItemDelayed;
      expect(ProRevocationCache.isB64HashEffectivelyRevoked(revocationTagB64)).to.eq(false);
      expect(ProRevocationCache.isB64HashRevokedAtMs(revocationTagB64, effectiveMs)).to.eq(true);
    });

    it('is not revoked at any time when the hash is not listed', async () => {
      put.resolves();
      await ProRevocationCache.loadFromDbIfNeeded();

      await ProRevocationCache.setListItems([validItemEffective]);
      expect(
        ProRevocationCache.isB64HashRevokedAtMs(
          validItemDelayed.revocationTagB64,
          Date.now() + 10 * DURATION.DAYS
        )
      ).to.eq(false);
    });
  });

  describe('isB64HashListed', () => {
    it('returns true for a listed hash whether or not it is effective yet', async () => {
      put.resolves();
      await ProRevocationCache.loadFromDbIfNeeded();

      await ProRevocationCache.setListItems([validItemEffective, validItemDelayed]);
      expect(ProRevocationCache.isB64HashListed(validItemEffective.revocationTagB64)).to.eq(true);
      expect(ProRevocationCache.isB64HashListed(validItemDelayed.revocationTagB64)).to.eq(true);
    });

    it('returns false for a hash that is not listed', async () => {
      put.resolves();
      await ProRevocationCache.loadFromDbIfNeeded();

      await ProRevocationCache.setListItems([validItemEffective]);
      expect(ProRevocationCache.isB64HashListed(validItemDelayed.revocationTagB64)).to.eq(false);
    });
  });
});
