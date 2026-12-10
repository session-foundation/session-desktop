import chai from 'chai';
import { afterEach, beforeEach, describe } from 'mocha';
import Sinon from 'sinon';
import {
  GroupPubkeyType,
  MetaGroupWrapperNode,
  PubkeyType,
  UserGroupsWrapperNode,
} from 'libsession_util_nodejs';

import { TestUtils } from '../../../test-utils';
import { UserUtils } from '../../../../session/utils';
import * as libsessionWorker from '../../../../webworker/workers/browser/libsession_worker_interface';
import { LibSessionUtil } from '../../../../session/utils/libsession/libsession_utils';
import { ConvoHub } from '../../../../session/conversations';
import { GroupSync } from '../../../../session/utils/job_runners/jobs/GroupSyncJob';
import { SwarmPollingGroupConfig } from '../../../../session/apis/snode_api/swarm_polling_config/SwarmPollingGroupConfig';
import { SnodeNamespaces } from '../../../../session/apis/snode_api/namespaces';
import { HexString } from '../../../../node/hexStrings';
import { toFixedUint8ArrayOfLength } from '../../../../types/sqlSharedTypes';
import { fromArrayBufferToBase64 } from '../../../../session/utils/String';

const { expect } = chai;

/**
 * libSession asks an admin to rekey once the supplementals against the newest generation outweigh
 * that generation's full rekey. These tests run the group poll's merge against the real wrapper,
 * which rekeys inside the merge when libSession asks, and check that the app then pushes the new
 * keys message.
 */
describe('A group poll whose keys messages make libSession ask for a rekey', () => {
  const storedAt = 1_700_000_000_000;
  let groupPk: GroupPubkeyType;
  let created: ReturnType<UserGroupsWrapperNode['createGroup']>;
  let adminKeys: Awaited<ReturnType<typeof TestUtils.generateUserKeyPairs>>;
  let rekey: Uint8Array;
  let supplementals: Array<Uint8Array>;
  let device: MetaGroupWrapperNode;
  let queueStub: Sinon.SinonStub;

  function wrapperFor(groupSecretKey: Uint8Array | null, userSecretKey: Uint8Array) {
    return new MetaGroupWrapperNode({
      groupEd25519Pubkey: toFixedUint8ArrayOfLength(HexString.fromHexString(groupPk.slice(2)), 32)
        .buffer,
      groupEd25519Secretkey: groupSecretKey,
      metaDumped: null,
      userEd25519Secretkey: toFixedUint8ArrayOfLength(userSecretKey, 64).buffer,
    });
  }

  const keys = (hash: string, data: Uint8Array) => ({
    hash,
    data: fromArrayBufferToBase64(data),
    storedAt,
    expiration: 2e12,
    namespace: SnodeNamespaces.ClosedGroupKeys,
  });
  const supplementalItems = (from: number, to: number) =>
    supplementals.slice(from, to).map((s, i) => keys(`supplementhash${from + i}`, s));

  /** This runs one group poll that fetched `fetched` on the device under test. */
  function poll(fetched: Array<ReturnType<typeof keys>>) {
    return SwarmPollingGroupConfig.handleGroupSharedConfigMessages(fetched, groupPk);
  }

  /** This is the keys message the app would push for the group now, if any. */
  async function keysMessageToPush() {
    const { messages } = await LibSessionUtil.pendingChangesForGroup(groupPk);
    return messages.find(m => m.namespace === SnodeNamespaces.ClosedGroupKeys)?.ciphertexts[0];
  }

  beforeEach(async () => {
    TestUtils.stubWindowLog();
    adminKeys = await TestUtils.generateUserKeyPairs();
    created = new UserGroupsWrapperNode(adminKeys.ed25519KeyPair.privateKey, null).createGroup();
    groupPk = created.pubkeyHex;

    // Another admin device made the group's first rekey and then invited members with history one
    // at a time, so each invite issued a supplemental against that rekey's generation.
    const author = wrapperFor(created.secretKey, adminKeys.ed25519KeyPair.privateKey);
    author.keyRekey();
    rekey = author.push().groupKeys!.data;
    author.loadKeyMessage('rekeyhash', rekey, storedAt);
    supplementals = Array.from({ length: 17 }, () =>
      (
        author as unknown as { generateSupplementKeys: (members: Array<PubkeyType>) => Uint8Array }
      ).generateSupplementKeys([TestUtils.generateFakePubKeyStr()])
    );

    const us = TestUtils.generateFakePubKeyStr();
    Sinon.stub(UserUtils, 'getOurPubKeyStrFromCache').returns(us);
    Sinon.stub(UserUtils, 'isUsFromCache').callsFake(pk => pk === us);
    Sinon.stub(ConvoHub, 'use').returns({ get: () => undefined } as any);
    Sinon.stub(LibSessionUtil, 'saveDumpsToDb').resolves();
    queueStub = Sinon.stub(GroupSync, 'queueNewJobIfNeeded').resolves();
  });

  afterEach(() => {
    Sinon.restore();
  });

  /** This routes every group wrapper call the app makes to `real`. */
  function routeWrapperCallsTo(real: MetaGroupWrapperNode, groupSecretKey: Uint8Array | null) {
    device = real;
    Sinon.stub(libsessionWorker, 'callLibSessionWorker').callsFake(
      async ([config, fn, ...args]: any) => {
        if (config === `MetaGroupConfig-${groupPk}`) {
          return (real as any)[fn](...args);
        }
        if (config === 'UserGroupsConfig' && fn === 'getGroup') {
          return { pubkeyHex: groupPk, secretKey: groupSecretKey, authData: null };
        }
        throw new Error(`no fake for ${config} ${fn}`);
      }
    );
  }

  it('an admin rekeys once and the app pushes the new keys message', async () => {
    routeWrapperCallsTo(
      wrapperFor(created.secretKey, adminKeys.ed25519KeyPair.privateKey),
      created.secretKey
    );

    expect(
      await poll([keys('rekeyhash', rekey), ...supplementalItems(0, 2)]),
      'PREMISE: the first poll took everything in'
    ).to.be.true;
    expect(
      await keysMessageToPush(),
      'a couple of supplementals do not outweigh the rekey, so nothing is rekeyed'
    ).to.be.undefined;

    queueStub.resetHistory();
    expect(await poll(supplementalItems(2, 16)), 'PREMISE: the second poll took them in').to.be
      .true;
    const newRekey = await keysMessageToPush();
    expect(newRekey, 'once they outweigh it, the merge rekeys').to.not.be.undefined;
    expect(queueStub.calledWith(groupPk), 'and the poll queues the push').to.be.true;
    expect(device.keysNeedsRekey(), 'libSession stops asking while the rekey is pending').to.be
      .false;

    const reader = wrapperFor(created.secretKey, adminKeys.ed25519KeyPair.privateKey);
    reader.loadKeyMessage('rekeyhash', rekey, storedAt);
    reader.loadKeyMessage('newrekeyhash', newRekey!, storedAt);
    expect(
      reader.keyGetCurrentGen(),
      'the pushed message is a rekey to the next generation'
    ).to.be.eq(1);

    expect(await poll(supplementalItems(16, 17)), 'PREMISE: a further poll took it in').to.be.true;
    expect(
      await keysMessageToPush(),
      'a merge before the new rekey comes back does not rekey again'
    ).to.be.deep.eq(newRekey);
  });

  it('a member merging the same keys messages does not rekey', async () => {
    const memberKeys = await TestUtils.generateUserKeyPairs();
    routeWrapperCallsTo(wrapperFor(null, memberKeys.ed25519KeyPair.privateKey), null);

    expect(
      await poll([keys('rekeyhash', rekey), ...supplementalItems(0, 16)]),
      'the merge took everything in'
    ).to.be.true;
    expect(device.keysNeedsRekey(), 'libSession does not ask a member to rekey').to.be.false;
    expect(await keysMessageToPush(), 'and there is no keys message to push').to.be.undefined;
  });
});
