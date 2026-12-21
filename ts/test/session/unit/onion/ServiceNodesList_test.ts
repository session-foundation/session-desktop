import chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { describe } from 'mocha';
import Sinon from 'sinon';

import { BatchRequests } from '../../../../session/apis/snode_api/batchRequest';
import { ServiceNodesList } from '../../../../session/apis/snode_api/getServiceNodesList';
import { SnodePool } from '../../../../session/apis/snode_api/snodePool';
import { TestUtils } from '../../../test-utils';
import { generateFakeSnodes } from '../../../test-utils/utils';

chai.use(chaiAsPromised as any);

const { expect } = chai;

/** Every snode of a network with `count` snodes returns the full list */
function stubNetworkOfSize(count: number) {
  const snodes = generateFakeSnodes(count).map((snode, index) => ({
    ...snode,
    ip: `10.52.0.${index + 10}`,
  }));
  Sinon.stub(SnodePool, 'getSnodePoolFromDBOrFetchFromSeed').resolves(snodes);
  Sinon.stub(BatchRequests, 'doUnsignedSnodeBatchRequestNoRetries').resolves([
    {
      code: 200,
      body: {
        result: {
          service_node_states: snodes.map(m => ({
            public_ip: m.ip,
            storage_port: m.port,
            pubkey_x25519: m.pubkey_x25519,
            pubkey_ed25519: m.pubkey_ed25519,
          })),
        },
      },
    },
  ] as any);
}

describe('ServiceNodesList', () => {
  describe('getSnodePoolFromSnodes', () => {
    beforeEach(() => {
      TestUtils.stubWindowLog();
    });

    afterEach(() => {
      Sinon.restore();
      TestUtils.stubWindow('sessionDataFeatureFlags', {} as any);
    });

    it('requires 24 common snodes by default', async () => {
      stubNetworkOfSize(23);
      await expect(ServiceNodesList.getSnodePoolFromSnodes()).to.be.rejectedWith('at least 24');
    });

    it('accepts 24 common snodes by default', async () => {
      stubNetworkOfSize(24);
      expect(await ServiceNodesList.getSnodePoolFromSnodes()).to.have.length(24);
    });

    it('accepts 12 common snodes on a local devnet', async () => {
      TestUtils.stubWindow('sessionDataFeatureFlags', { useLocalDevNet: 'http://x/' } as any);
      stubNetworkOfSize(12);
      expect(await ServiceNodesList.getSnodePoolFromSnodes()).to.have.length(12);
    });

    it('rejects 11 common snodes on a local devnet', async () => {
      TestUtils.stubWindow('sessionDataFeatureFlags', { useLocalDevNet: 'http://x/' } as any);
      stubNetworkOfSize(11);
      await expect(ServiceNodesList.getSnodePoolFromSnodes()).to.be.rejectedWith('at least 12');
    });
  });
});
