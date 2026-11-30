import { describe } from 'mocha';
import Sinon from 'sinon';
import { expect } from 'chai';
import { TestUtils } from '../../../../test-utils';
import { shouldDropIncomingPrivateMessage } from '../../../../../receiver/contentMessage';
import { SettingsKey } from '../../../../../data/settings-key';
import { ConvoHub } from '../../../../../session/conversations';
import { UserUtils } from '../../../../../session/utils';
import { CONVERSATION_PRIORITIES } from '../../../../../models/types';
import { ContactsWrapperActions } from '../../../../../webworker/workers/browser/libsession_worker_interface';
import { DURATION } from '../../../../../session/constants';

describe('shouldDropIncomingPrivateMessage', () => {
  const us = TestUtils.generateFakePubKeyStr();
  const contact = TestUtils.generateFakePubKeyStr();
  const sentAtMs = Date.now() - DURATION.DAYS;
  const wrapperMoreRecent = sentAtMs + DURATION.HOURS;
  const wrapperOlder = sentAtMs - DURATION.HOURS;

  let contactsWrapperGet: Sinon.SinonStub;

  function stubWrapperTimestamps({
    userConfig,
    contactsConfig,
  }: {
    userConfig?: number;
    contactsConfig?: number;
  }) {
    TestUtils.stubStorage('get').callsFake((key: string) => {
      if (key === SettingsKey.latestUserProfileEnvelopeTimestamp) {
        return userConfig;
      }
      if (key === SettingsKey.latestUserContactsEnvelopeTimestamp) {
        return contactsConfig;
      }
      return undefined;
    });
  }

  function stubNtsPriority(priority: number) {
    Sinon.stub(ConvoHub.use(), 'get').returns({ getPriority: () => priority } as any);
  }

  function stubContactInWrapper(priority: number | null) {
    contactsWrapperGet = Sinon.stub(ContactsWrapperActions, 'get').resolves(
      priority === null ? null : ({ priority } as any)
    );
  }

  function syncedMessage(syncTarget?: string) {
    return {
      envelope: { source: us, sentAtMs } as any,
      content: { dataMessage: { syncTarget } } as any,
    };
  }

  function incomingMessage(from: string) {
    return {
      envelope: { source: from, sentAtMs } as any,
      content: { dataMessage: {} } as any,
    };
  }

  beforeEach(() => {
    TestUtils.stubWindowLog();
    Sinon.stub(UserUtils, 'getOurPubKeyStrFromCache').returns(us);
  });

  afterEach(() => {
    Sinon.restore();
  });

  describe('synced message sent to another conversation', () => {
    it('is not dropped when NTS is hidden and the user config is more recent', async () => {
      stubWrapperTimestamps({ userConfig: wrapperMoreRecent, contactsConfig: wrapperOlder });
      stubNtsPriority(CONVERSATION_PRIORITIES.hidden);
      stubContactInWrapper(CONVERSATION_PRIORITIES.default);

      const { envelope, content } = syncedMessage(contact);
      expect(await shouldDropIncomingPrivateMessage(envelope, content)).to.eq(false);
      expect(contactsWrapperGet.notCalled, 'contacts wrapper should not be checked').to.eq(true);
    });

    it('is not dropped when NTS is hidden and that conversation is visible in a more recent contacts config', async () => {
      stubWrapperTimestamps({ userConfig: wrapperMoreRecent, contactsConfig: wrapperMoreRecent });
      stubNtsPriority(CONVERSATION_PRIORITIES.hidden);
      stubContactInWrapper(CONVERSATION_PRIORITIES.default);

      const { envelope, content } = syncedMessage(contact);
      expect(await shouldDropIncomingPrivateMessage(envelope, content)).to.eq(false);
      expect(contactsWrapperGet.calledOnceWith(contact)).to.eq(true);
    });

    it('is dropped when that conversation is hidden in a more recent contacts config', async () => {
      stubWrapperTimestamps({ userConfig: wrapperOlder, contactsConfig: wrapperMoreRecent });
      stubNtsPriority(CONVERSATION_PRIORITIES.default);
      stubContactInWrapper(CONVERSATION_PRIORITIES.hidden);

      const { envelope, content } = syncedMessage(contact);
      expect(await shouldDropIncomingPrivateMessage(envelope, content)).to.eq(true);
    });

    it('is dropped when that conversation is not in a more recent contacts config', async () => {
      stubWrapperTimestamps({ userConfig: wrapperOlder, contactsConfig: wrapperMoreRecent });
      stubNtsPriority(CONVERSATION_PRIORITIES.default);
      stubContactInWrapper(null);

      const { envelope, content } = syncedMessage(contact);
      expect(await shouldDropIncomingPrivateMessage(envelope, content)).to.eq(true);
    });
  });

  describe('note to self message', () => {
    it('is dropped when NTS is hidden and the user config is more recent', async () => {
      stubWrapperTimestamps({ userConfig: wrapperMoreRecent, contactsConfig: wrapperOlder });
      stubNtsPriority(CONVERSATION_PRIORITIES.hidden);
      stubContactInWrapper(CONVERSATION_PRIORITIES.default);

      const { envelope, content } = syncedMessage(us);
      expect(await shouldDropIncomingPrivateMessage(envelope, content)).to.eq(true);
      expect(contactsWrapperGet.notCalled, 'contacts wrapper should not be checked').to.eq(true);
    });

    it('is dropped when NTS is hidden, the user config is more recent and there is no syncTarget', async () => {
      stubWrapperTimestamps({ userConfig: wrapperMoreRecent, contactsConfig: wrapperOlder });
      stubNtsPriority(CONVERSATION_PRIORITIES.hidden);
      stubContactInWrapper(CONVERSATION_PRIORITIES.default);

      const { envelope, content } = syncedMessage(undefined);
      expect(await shouldDropIncomingPrivateMessage(envelope, content)).to.eq(true);
    });

    it('is not dropped when NTS is visible', async () => {
      stubWrapperTimestamps({ userConfig: wrapperMoreRecent, contactsConfig: wrapperOlder });
      stubNtsPriority(CONVERSATION_PRIORITIES.default);
      stubContactInWrapper(CONVERSATION_PRIORITIES.default);

      const { envelope, content } = syncedMessage(us);
      expect(await shouldDropIncomingPrivateMessage(envelope, content)).to.eq(false);
    });

    it('is not dropped when NTS is hidden but the message is more recent than the user config', async () => {
      stubWrapperTimestamps({ userConfig: wrapperOlder, contactsConfig: wrapperMoreRecent });
      stubNtsPriority(CONVERSATION_PRIORITIES.hidden);
      stubContactInWrapper(CONVERSATION_PRIORITIES.default);

      const { envelope, content } = syncedMessage(us);
      expect(await shouldDropIncomingPrivateMessage(envelope, content)).to.eq(false);
    });
  });

  describe('incoming message from a contact', () => {
    it('is not dropped when that conversation is visible in a more recent contacts config', async () => {
      stubWrapperTimestamps({ userConfig: wrapperMoreRecent, contactsConfig: wrapperMoreRecent });
      stubNtsPriority(CONVERSATION_PRIORITIES.hidden);
      stubContactInWrapper(CONVERSATION_PRIORITIES.default);

      const { envelope, content } = incomingMessage(contact);
      expect(await shouldDropIncomingPrivateMessage(envelope, content)).to.eq(false);
    });

    it('is dropped when that conversation is hidden in a more recent contacts config', async () => {
      stubWrapperTimestamps({ userConfig: wrapperOlder, contactsConfig: wrapperMoreRecent });
      stubNtsPriority(CONVERSATION_PRIORITIES.default);
      stubContactInWrapper(CONVERSATION_PRIORITIES.hidden);

      const { envelope, content } = incomingMessage(contact);
      expect(await shouldDropIncomingPrivateMessage(envelope, content)).to.eq(true);
    });

    it('is not dropped when the message is more recent than the contacts config', async () => {
      stubWrapperTimestamps({ userConfig: wrapperMoreRecent, contactsConfig: wrapperOlder });
      stubNtsPriority(CONVERSATION_PRIORITIES.default);
      stubContactInWrapper(CONVERSATION_PRIORITIES.hidden);

      const { envelope, content } = incomingMessage(contact);
      expect(await shouldDropIncomingPrivateMessage(envelope, content)).to.eq(false);
      expect(contactsWrapperGet.notCalled, 'contacts wrapper should not be checked').to.eq(true);
    });
  });
});
