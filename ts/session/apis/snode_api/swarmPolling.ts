/* eslint-disable no-await-in-loop */
/* eslint-disable more/no-then */
/* eslint-disable @typescript-eslint/no-misused-promises */
import {
  GroupPubkeyType,
  type WithDecodedEnvelope,
  type WithMessageHash,
} from 'libsession_util_nodejs';

import { compact, concat, flatten, isArray, isEmpty, last, sampleSize, uniqBy } from 'lodash';
import { Data } from '../../../data/data';
import * as Receiver from '../../../receiver/receiver';
import { PubKey } from '../../types';

import { ConversationModel } from '../../../models/conversation';
import { LibsessionMessageHandler } from '../../../receiver/libsession/handleLibSessionMessage';
import { SwarmDecodedEnvelope, type SwarmOrigin } from '../../../receiver/types';
import { assertUnreachable } from '../../../types/sqlSharedTypes';
import {
  UserGenericWrapperActions,
  MetaGroupWrapperActions,
  UserGroupsWrapperActions,
  MultiEncryptWrapperActions,
} from '../../../webworker/workers/browser/libsession_worker_interface';
import { DURATION, SWARM_POLLING_TIMEOUT } from '../../constants';
import { ConvoHub } from '../../conversations';
import { getSodiumRenderer } from '../../crypto';
import { StringUtils, UserUtils } from '../../utils';
import { sleepFor } from '../../utils/Promise';
import { ed25519Str, fromBase64ToArray, fromHexToArray } from '../../utils/String';
import { NotFoundError } from '../../utils/errors';
import { LibSessionUtil } from '../../utils/libsession/libsession_utils';
import { MultiEncryptUtils } from '../../utils/libsession/libsession_utils_multi_encrypt';
import { SnodeNamespace, SnodeNamespaces, SnodeNamespacesUserConfig } from './namespaces';
import { PollForGroup, PollForLegacy, PollForUs } from './pollingTypes';
import { retrieveItemWithNamespace, SnodeAPIRetrieve } from './retrieveRequest';
import { ConfigRecovery } from './configRecovery';
import { ConfigRecoveryForceRekey } from './configRecoveryForceRekey';
import { ConfigTtlExtensionThrottle } from './configTtlExtensionThrottle';
import { SnodePool } from './snodePool';
import { SwarmPollingGroupConfig } from './swarm_polling_config/SwarmPollingGroupConfig';
import { SwarmPollingUserConfig } from './swarm_polling_config/SwarmPollingUserConfig';
import {
  RetrieveMessageItem,
  RetrieveMessageItemWithNamespace,
  RetrieveMessagesResultsBatched,
  type RetrieveMessagesResultsMergedBatched,
} from './types';
import { ConversationTypeEnum } from '../../../models/types';
import { Snode } from '../../../data/types';
import ProBackendAPI from '../pro_backend_api/ProBackendAPI';
import { NetworkTime } from '../../../util/NetworkTime';
import { getFeatureFlag } from '../../../state/ducks/types/releasedFeaturesReduxTypes';
import { setIsOnlineIfDifferent } from '../../utils/InsecureNodeFetch';
import {
  getCachedUserConfig,
  UserConfigWrapperActions,
} from '../../../webworker/workers/browser/libsession/libsession_worker_userconfig_interface';
import { isTestIntegration } from '../../../shared/env_vars';
import { uuidV4 } from '../../../util/uuid';
import { isNewerFormatData } from '../../unsupported_messages/detection';
import { UnsupportedMessages } from '../../unsupported_messages/UnsupportedMessages';

const minMsgCountShouldRetry = 95;
/**
 * We retrieve from multiple snodes at the same time, and merge their reported messages because it's easy
 * for a snode to be out of sync.
 * Sometimes, being out of sync means that we won't be able to retrieve a message at all (revoked_subaccount).
 * We need a proper fix server side, but in the meantime, that's all we can do.
 */
const RETRIEVE_SNODES_COUNT = 2;

let instance: SwarmPolling | undefined;
const timeouts: Array<NodeJS.Timeout> = [];

export const getSwarmPollingInstance = () => {
  if (!instance) {
    instance = new SwarmPolling();
  }
  return instance;
};

type GroupPollingEntry = {
  pubkey: PubKey;
  lastPolledTimestamp: number;
  callbackFirstPoll?: () => Promise<void>;
};

function entryToKey(entry: GroupPollingEntry) {
  return entry.pubkey.key;
}

function mergeMultipleRetrieveResults(
  results: RetrieveMessagesResultsBatched
): RetrieveMessagesResultsMergedBatched {
  const mapped: Map<SnodeNamespaces, Map<string, RetrieveMessageItem>> = new Map();
  for (let resultIndex = 0; resultIndex < results.length; resultIndex++) {
    const result = results[resultIndex];
    if (!mapped.has(result.namespace)) {
      mapped.set(result.namespace, new Map());
    }
    if (result.messages.messages) {
      for (let msgIndex = 0; msgIndex < result.messages.messages.length; msgIndex++) {
        const msg = result.messages.messages[msgIndex];
        if (!mapped.get(result.namespace)!.has(msg.hash)) {
          mapped.get(result.namespace)!.set(msg.hash, msg);
        }
      }
    }
  }

  // Convert the merged map back to an array
  return Array.from(mapped.entries()).map(([namespace, messagesMap]) => {
    // A namespace ANSWERED if any snode we polled returned 200 for it: the messages above are the
    // union across snodes, so one snode failing does not cost us that namespace's content.
    //
    // The verdict has to come from ALL codes for the namespace, and a missing code must never
    // default to a pass. Taking the first entry (`find`) makes it depend on which snode happens to
    // come back first — arbitrary in BOTH directions, so not conservative either — and a `|| 200`
    // fallback turns a missing or zero code into an answer, defaulting the one direction that
    // must not default.
    //
    // The only consumer is allConfigNamespacesAnswered, which decides whether we are level with the
    // swarm — so an unanswered namespace reading as answered is the failure that matters.
    const codes = results.filter(m => m.namespace === namespace).map(m => m.code);

    return {
      code: codes.includes(200) ? 200 : (codes[0] ?? 0),
      namespace,
      messages: { messages: Array.from(messagesMap.values()) },
    };
  });
}

/**
 * Whether every config namespace we polled actually answered.
 *
 * Being "level with the swarm" is about knowing the swarm state for the configs we are about to act
 * on. A poll fetches several namespaces at once and they can fail independently, so one namespace
 * erroring while the others answer leaves us ignorant about exactly its configs — a partial answer,
 * not a full one.
 *
 * We gate the WHOLE SWARM rather than the individual namespace, and the reason is local: gating per
 * namespace means mapping each hash we are about to act on back to the namespace it came from, and
 * keeping that mapping correct as either side changes. Get it wrong and we act on a config we are
 * ignorant about, silently. Gating the whole swarm is coarser — we skip a repair we could safely
 * have made — but its failure mode is doing nothing, which the next poll fixes.
 */
function isConfigNamespaceFor(type: ConversationTypeEnum) {
  return type === ConversationTypeEnum.GROUPV2
    ? SnodeNamespace.isGroupConfigNamespace
    : SnodeNamespace.isUserConfigNamespace;
}

function allConfigNamespacesAnswered(
  results: RetrieveMessagesResultsMergedBatched,
  type: ConversationTypeEnum
) {
  const isConfigNamespace = isConfigNamespaceFor(type);

  const configResults = results.filter(m => isConfigNamespace(m.namespace));

  // no config namespace polled at all means there is nothing we could soundly act on either
  return configResults.length > 0 && configResults.every(m => m.code === 200);
}

function swarmLog(msg: string) {
  if (getFeatureFlag('debugSwarmPolling')) {
    window.log.info(msg);
  }
}

export class SwarmPolling {
  private groupPolling: Array<GroupPollingEntry>;

  /**
   * lastHashes[snode_edkey][pubkey_polled][namespace_polled] = last_hash
   */
  private readonly lastHashes: Record<string, Record<string, Record<number, string>>>;
  /**
   * conversationId -> how many times its cursor has been reset.
   *
   * A poll compares this before and after its fetch rather than the cursor values themselves,
   * because a value comparison cannot see a reset of a cursor that was already empty, and a poll
   * that misses the reset writes its newest hash back and undoes it.
   */
  private readonly cursorResets: Map<string, number>;
  private hasStarted = false;

  constructor() {
    this.groupPolling = [];
    this.lastHashes = {};
    this.cursorResets = new Map();
  }

  public async start(waitForFirstPoll = false): Promise<void> {
    // when restoring from seed we have to start polling before we get on the mainPage, hence this check here to make sure we do not start twice
    if (this.hasStarted) {
      return;
    }
    this.hasStarted = true;
    this.loadGroupIds();
    if (waitForFirstPoll) {
      await this.pollForAllKeys();
    } else {
      timeouts.push(
        setTimeout(() => {
          void this.pollForAllKeys();
        }, SWARM_POLLING_TIMEOUT.ACTIVE)
      );
    }
  }

  /**
   * Used for testing only
   */
  public resetSwarmPolling() {
    this.groupPolling = [];
    this.hasStarted = false;
  }

  public stop(e?: Error) {
    window.log.warn('SwarmPolling: stopped swarm polling', e?.message || e || '');

    for (let i = 0; i < timeouts.length; i++) {
      clearTimeout(timeouts[i]);
    }
    this.resetSwarmPolling();
  }

  public forcePolledTimestamp(pubkey: string, lastPoll: number) {
    const foundAt = this.groupPolling.findIndex(group => {
      return PubKey.isEqual(pubkey, group.pubkey);
    });

    if (foundAt > -1) {
      this.groupPolling[foundAt].lastPolledTimestamp = lastPoll;
    }
  }

  public addGroupId(pubkey: PubKey | string, callbackFirstPoll?: () => Promise<void>) {
    const pk = PubKey.cast(pubkey);
    if (PubKey.is05Pubkey(pk.key)) {
      window.log.info('not polling for legacy group');
      return;
    }
    if (this.groupPolling.findIndex(m => m.pubkey.key === pk.key) === -1) {
      window?.log?.info(
        `SwarmPolling: Swarm addGroupId: adding pubkey ${ed25519Str(pk.key)} to polling`
      );
      this.groupPolling.push({ pubkey: pk, lastPolledTimestamp: 0, callbackFirstPoll });
    } else if (callbackFirstPoll) {
      // group is already polled. Hopefully we already have keys for it to decrypt messages?
      void sleepFor(2000).then(() => {
        void callbackFirstPoll();
      });
    }
  }

  public removePubkey(pk: PubKey | string, reason: string) {
    const pubkey = PubKey.cast(pk);
    if (this.groupPolling.some(group => pubkey.key === group.pubkey.key)) {
      window?.log?.info(`SwarmPolling: removing ${ed25519Str(pubkey.key)} for reason: "${reason}"`);
      this.groupPolling = this.groupPolling.filter(group => !pubkey.isEqual(group.pubkey));
    }
  }

  /**
   * Only public for testing purpose.
   *
   * Currently, a group with an
   *  -> an activeAt less than 2 days old is considered active and polled often (every 5 sec)
   *  -> an activeAt less than 1 week old is considered medium_active and polled a bit less (every minute)
   *  -> an activeAt more than a week old is considered inactive, and not polled much (every 2 minutes)
   */
  public getPollingTimeout(convoId: PubKey) {
    const convo = ConvoHub.use().get(convoId.key);
    if (!convo) {
      return SWARM_POLLING_TIMEOUT.INACTIVE;
    }
    const activeAt = convo.getActiveAt();
    if (!activeAt) {
      return SWARM_POLLING_TIMEOUT.INACTIVE;
    }

    const currentTimestamp = Date.now();
    const diff = currentTimestamp - activeAt;

    // consider that this is an active group if activeAt is less than two days old
    if (diff <= DURATION.DAYS * 2) {
      return SWARM_POLLING_TIMEOUT.ACTIVE;
    }

    if (diff <= DURATION.DAYS * 7) {
      return SWARM_POLLING_TIMEOUT.MEDIUM_ACTIVE;
    }
    return SWARM_POLLING_TIMEOUT.INACTIVE;
  }

  public shouldPollByTimeout(entry: GroupPollingEntry) {
    const convoPollingTimeout = this.getPollingTimeout(entry.pubkey);
    const diff = Date.now() - entry.lastPolledTimestamp;
    return diff >= convoPollingTimeout;
  }

  public async getPollingDetails(pollingEntries: Array<GroupPollingEntry>) {
    // Note: all of those checks are explicitly made only based on the libsession wrappers data, and NOT the DB.
    // Eventually, we want to get rid of the duplication between the DB and libsession wrappers.
    // If you need to add a check based on the DB, this is code smell.
    let toPollDetails: Array<PollForUs | PollForLegacy | PollForGroup> = [];
    const ourPubkey = UserUtils.getOurPubKeyStrFromCache();

    if (pollingEntries.some(m => m.pubkey.key === ourPubkey)) {
      throw new Error(
        'pollingEntries should only contain group swarm (legacy or not), but not ourself'
      );
    }

    // First, make sure we do poll for our own swarm. Note: we always poll as often as possible for our swarm
    toPollDetails.push([ourPubkey, ConversationTypeEnum.PRIVATE]);

    const allGroupsLegacyInWrapper = await UserGroupsWrapperActions.getAllLegacyGroups();
    const allGroupsInWrapper = await UserGroupsWrapperActions.getAllGroups();
    if (!isArray(allGroupsLegacyInWrapper) || !isArray(allGroupsInWrapper)) {
      throw new Error('getAllLegacyGroups or getAllGroups returned unknown result');
    }

    // only groups NOT starting with 03
    const legacyGroups = pollingEntries.filter(m => !PubKey.is03Pubkey(m.pubkey.key));

    // only groups starting with 03
    const groups = pollingEntries.filter(m => PubKey.is03Pubkey(m.pubkey.key));

    // let's grab the groups and legacy groups which should be left as they are not in their corresponding wrapper
    const legacyGroupsToLeave = legacyGroups
      .filter(m => !allGroupsLegacyInWrapper.some(w => w.pubkeyHex === m.pubkey.key))
      .map(entryToKey);
    const groupsToLeave = groups
      .filter(m => !allGroupsInWrapper.some(w => w.pubkeyHex === m.pubkey.key))
      .map(entryToKey);

    const allGroupsTracked = groups
      .filter(m => this.shouldPollByTimeout(m)) // should we poll from it depending on this group activity?
      .filter(m => {
        // We don't poll from groups which are not in the user group wrapper, and for those which are not marked as accepted
        // We don't want to leave them, we just don't want to poll from them.
        const found = allGroupsInWrapper.find(w => w.pubkeyHex === m.pubkey.key);
        return found && !found.invitePending;
      })
      .map(m => m.pubkey.key as GroupPubkeyType) // extract the pubkey
      .map(m => [m, ConversationTypeEnum.GROUPV2] as PollForGroup);

    toPollDetails = concat(toPollDetails, allGroupsTracked);

    return { toPollDetails, legacyGroupsToLeave, groupsToLeave };
  }

  /**
   * Only public for testing
   */
  public async pollForAllKeys() {
    if (!window.isOnline) {
      window?.log?.error('SwarmPolling: pollForAllKeys: offline');
      // Very important to set up a new polling call so we do retry at some point
      setIsOnlineIfDifferent(false);
      timeouts.push(setTimeout(this.pollForAllKeys.bind(this), SWARM_POLLING_TIMEOUT.ACTIVE));
      return;
    }

    const { toPollDetails, groupsToLeave, legacyGroupsToLeave } = await this.getPollingDetails(
      this.groupPolling
    );
    // first, leave anything which shouldn't be there anymore
    await Promise.all(
      concat(groupsToLeave, legacyGroupsToLeave).map(m =>
        this.notPollingForGroupAsNotInWrapper(m, 'not in wrapper before poll')
      )
    );

    try {
      await Promise.all(toPollDetails.map(toPoll => this.pollOnceForKey(toPoll)));
    } catch (e) {
      window?.log?.warn('SwarmPolling: pollForAllKeys exception: ', e);
      throw e;
    } finally {
      timeouts.push(setTimeout(this.pollForAllKeys.bind(this), SWARM_POLLING_TIMEOUT.ACTIVE));
    }
  }

  public async updateLastPollTimestampForPubkey({
    countMessages,
    pubkey,
    type,
  }: {
    type: ConversationTypeEnum;
    countMessages: number;
    pubkey: string;
  }) {
    // if all snodes returned an error (null), no need to update the lastPolledTimestamp
    if (type === ConversationTypeEnum.GROUP || type === ConversationTypeEnum.GROUPV2) {
      window?.log?.debug(
        `SwarmPolling: Polled for group${ed25519Str(pubkey)} got ${countMessages} messages back.`
      );
      let lastPolledTimestamp = Date.now();
      if (countMessages >= minMsgCountShouldRetry) {
        // if we get `minMsgCountShouldRetry` messages or more back, it means there are probably more than this
        // so make sure to retry the polling in the next 5sec by marking the last polled timestamp way before that it is really
        // this is a kind of hack
        lastPolledTimestamp = Date.now() - SWARM_POLLING_TIMEOUT.INACTIVE - 5 * 1000;
      } // update the last fetched timestamp

      this.forcePolledTimestamp(pubkey, lastPolledTimestamp);
    }
  }

  public async handleUserOrGroupConfMessages({
    confMessages,
    pubkey,
    type,
  }: {
    type: ConversationTypeEnum;
    pubkey: string;
    confMessages: Array<RetrieveMessageItemWithNamespace> | null;
  }): Promise<boolean> {
    if (!confMessages) {
      // nothing was fetched, so nothing failed to be taken in
      return true;
    }

    // first make sure to handle the shared user config message first
    if (type === ConversationTypeEnum.PRIVATE && UserUtils.isUsFromCache(pubkey)) {
      // Note: this does not throw, no matter what happens — a merge failure is swallowed and only
      // logged, so its outcome has to come back as a value or the caller cannot see it at all.
      return SwarmPollingUserConfig.handleUserSharedConfigMessages(confMessages);
    }
    if (type === ConversationTypeEnum.GROUPV2 && PubKey.is03Pubkey(pubkey)) {
      await sleepFor(100);
      return SwarmPollingGroupConfig.handleGroupSharedConfigMessages(confMessages, pubkey);
    }
    return true;
  }

  public async handleRevokedMessages({
    revokedMessages,
    groupPk,
    type,
  }: {
    type: ConversationTypeEnum;
    groupPk: string;
    revokedMessages: Array<RetrieveMessageItemWithNamespace> | null;
  }) {
    if (!revokedMessages || isEmpty(revokedMessages)) {
      return;
    }
    const sodium = await getSodiumRenderer();
    const userEd25519SecretKey = (await UserUtils.getUserED25519KeyPairBytes()).privKeyBytes;
    const ourPk = UserUtils.getOurPubKeyStrFromCache();
    const senderEd25519Pubkey = fromHexToArray(groupPk.slice(2));

    if (type === ConversationTypeEnum.GROUPV2 && PubKey.is03Pubkey(groupPk)) {
      for (let index = 0; index < revokedMessages.length; index++) {
        const revokedMessage = revokedMessages[index];
        const successWith = await MultiEncryptUtils.multiDecryptAnyEncryptionDomain({
          encoded: fromBase64ToArray(revokedMessage.data),
          userEd25519SecretKey,
          senderEd25519Pubkey,
        });
        if (successWith && successWith.decrypted && !isEmpty(successWith.decrypted)) {
          try {
            await LibsessionMessageHandler.handleLibSessionMessage({
              decrypted: successWith.decrypted,
              domain: successWith.domain,
              groupPk,
              ourPk,
              sodium,
              storedAtMs: revokedMessage.storedAt,
            });
          } catch (e) {
            window.log.warn('SwarmPolling: handleLibSessionMessage failed with:', e.message);
          }
        }
      }
    }
  }

  /**
   * Only exposed as public for testing
   */
  public async pollOnceForKey([pubkey, type]: PollForUs | PollForLegacy | PollForGroup) {
    // A poll for this swarm starts here, which invalidates any earlier level mark for anything
    // asking the poll-scoped question. Minted at the START deliberately: a token taken at the end
    // would be the poll that just finished, and the rekey would compare a mark against its own poll
    // and always agree.
    ConfigRecovery.beginPollForSwarm(pubkey);
    // Read before any snode is asked: the first extend to succeed starts the cooldown, and the
    // question here is whether THIS poll extends, not whether the next one may.
    const pollExtendsConfigTtls = ConfigTtlExtensionThrottle.isDue(pubkey);
    // Read at the start for the same reason: whether this poll fetches the config namespaces from
    // the start is what decides whether it can end a withdrawal after a failed merge.
    const refetchConfigFromStart = ConfigRecovery.configRefetchIsDue(pubkey);
    if (refetchConfigFromStart) {
      window.log.info(
        `SwarmPolling: re-fetching every config message of ${ed25519Str(pubkey)} from the start after an incomplete merge`
      );
    }
    const namespaces = this.getNamespacesToPollFrom(type);
    const swarmSnodes = await SnodePool.getSwarmFor(pubkey);
    let resultsFromAllNamespaces: RetrieveMessagesResultsMergedBatched | null;

    // An empty result set is ambiguous: it can mean "the swarm has nothing for us" or "every snode
    // we asked failed". Only the first tells us anything, so track whether a snode actually
    // answered rather than inferring it from the emptiness.
    let atLeastOneSnodeAnswered = false;
    let configFetchCutShort = false;

    let toPollFrom: Array<Snode> = [];

    try {
      toPollFrom = sampleSize(swarmSnodes, RETRIEVE_SNODES_COUNT);

      if (toPollFrom.length !== RETRIEVE_SNODES_COUNT) {
        throw new Error(
          `SwarmPolling: pollOnceForKey: not snodes in swarm for ${ed25519Str(pubkey)}. Expected to have at least ${RETRIEVE_SNODES_COUNT}.`
        );
      }

      const resultsFromAllSnodesSettled = await Promise.allSettled(
        toPollFrom.map(async snode => {
          swarmLog(
            `SwarmPolling: about to pollNodeForKey of ${ed25519Str(pubkey)} from snode: ${ed25519Str(snode.pubkey_ed25519)} namespaces: ${namespaces} `
          );

          const thisSnodeResults = await this.pollNodeForKey(
            snode,
            pubkey,
            namespaces,
            type,
            refetchConfigFromStart
          );

          swarmLog(
            `SwarmPolling: pollNodeForKey of ${ed25519Str(pubkey)} from snode: ${ed25519Str(snode.pubkey_ed25519)} namespaces: ${namespaces} returned: ${thisSnodeResults?.length}`
          );

          return thisSnodeResults;
        })
      );

      swarmLog(
        `SwarmPolling: pollNodeForKey of ${ed25519Str(pubkey)} namespaces: ${namespaces} returned ${resultsFromAllSnodesSettled.filter(m => m.status === 'fulfilled').length}/${RETRIEVE_SNODES_COUNT} fulfilled promises`
      );

      // pollNodeForKey resolves to null when that snode's poll failed, so a fulfilled promise
      // carrying a non-null value is the only thing that counts as an answer.
      atLeastOneSnodeAnswered = resultsFromAllSnodesSettled.some(
        m => m.status === 'fulfilled' && m.value !== null
      );
      // A snode says `more` when it held back messages after the ones it sent, so a fetch from the
      // start that says it for a config namespace did not fetch everything.
      configFetchCutShort = resultsFromAllSnodesSettled.some(
        m =>
          m.status === 'fulfilled' &&
          (m.value ?? []).some(
            result => isConfigNamespaceFor(type)(result.namespace) && result.messages?.more
          )
      );

      resultsFromAllNamespaces = mergeMultipleRetrieveResults(
        compact(
          resultsFromAllSnodesSettled.filter(m => m.status === 'fulfilled').flatMap(m => m.value)
        )
      );
    } catch (e) {
      window.log.warn(
        `SwarmPolling: pollNodeForKey of ${pubkey} namespaces: ${namespaces} failed with: ${e.message}`
      );
      resultsFromAllNamespaces = null;
    }

    if (!resultsFromAllNamespaces?.length) {
      // Not a single message from any of the polled namespace was retrieved.
      // We must still mark the current pubkey as "was just polled"
      await this.updateLastPollTimestampForPubkey({
        countMessages: 0,
        pubkey,
        type,
      });

      // Never level from here. A swarm with nothing for us still answers once per namespace, so it
      // arrives below with empty message lists; an empty result set means every snode failed, or
      // pollNodeForKey discarded what it fetched. Neither says the swarm holds nothing we have not
      // merged.
      if (refetchConfigFromStart) {
        ConfigRecovery.recordConfigRefetch(pubkey, false);
      }
      return;
    }
    const { confMessages, otherMessages, revokedMessages } = filterMessagesPerTypeOfConvo(
      type,
      resultsFromAllNamespaces
    );
    window.log.debug(
      `SwarmPolling: received for ${ed25519Str(pubkey)} confMessages:${confMessages?.length || 0}, revokedMessages:${revokedMessages?.length || 0}, , otherMessages:${otherMessages?.length || 0}, `
    );
    // We always handle the config messages first (for groups 03 or our own messages)
    const mergedEverythingFetched = await this.handleUserOrGroupConfMessages({
      confMessages,
      pubkey,
      type,
    });

    // The level-with-swarm decision, evaluated in one place rather than inside the merge handler,
    // because it depends
    // on how the *poll* went and not on what the merge did.
    // Three ways to fail to be level, and they fail differently, which is why all three are
    // checked here rather than inferred from one another:
    // - no snode answered at all;
    // - a config namespace errored while others answered — a partial answer is not a full one;
    // - the fetch succeeded but the merge failed. That one is neither a value nor an exception,
    //   only a log line, so it has to be reported back deliberately.
    if (!mergedEverythingFetched) {
      // Withdraw this swarm rather than just skipping this poll. The lastHash cursor already
      // advanced past the message we failed to merge, so it will never be offered again — the next
      // poll would come back empty, look clean, and re-authorise recovery over state we know we
      // never took in. Only a later poll that fetches the config namespaces from the start ends it.
      window.log.warn(
        `SwarmPolling: incomplete config merge for ${ed25519Str(pubkey)}, its config will be re-fetched from the start`
      );
      ConfigRecovery.markMergeIncompleteForSwarm(pubkey);
    }

    const levelWithSwarmThisPoll =
      atLeastOneSnodeAnswered &&
      allConfigNamespacesAnswered(resultsFromAllNamespaces, type) &&
      mergedEverythingFetched &&
      !(refetchConfigFromStart && configFetchCutShort);

    if (refetchConfigFromStart) {
      ConfigRecovery.recordConfigRefetch(pubkey, levelWithSwarmThisPoll);
    }

    if (levelWithSwarmThisPoll) {
      ConfigRecovery.markLocalStateLevelWithSwarm(pubkey);
      // NOT awaited. A recovery round is up to 20 sub-requests per batch and possibly several
      // batches, and this poll loop is shared by every other pubkey — holding it here delays their
      // polls for a repair that is by design best-effort and can just as well finish after we
      // return.
      // The usual objection to `void` does not apply: recoverIfNeeded wraps its whole body in
      // try/catch and logs, so it cannot produce an unhandled rejection. It also guards against
      // overlapping rounds internally, which voiding it here is what makes necessary.
      void ConfigRecovery.recoverIfNeeded(pubkey);

      // A rekey libSession asks for is made only at this point, because only now is it known that
      // the merge took in this poll's members messages along with its keys messages. It waits for
      // the recovery round started above, so the poll is held only when a rekey is about to be
      // made while a round runs. It does not throw.
      if (PubKey.is03Pubkey(pubkey)) {
        await ConfigRecoveryForceRekey.rekeyIfLibSessionAsks(pubkey);
      }

      // The keys backfill runs PROACTIVELY, beside recovery rather than inside it. Recovery acts on
      // a hash the swarm has LOST; the backfill acts on a hash the swarm still HAS but whose bytes
      // we never retained. Hanging it off the detection path would be nearly useless — by the time
      // detection fires, the message it needed to fetch is gone.
      //
      // Only on a poll that sends a TTL extend, so the backfill and the detection the rekey reads
      // come from the same polls. A poll that sends one and fails still counts: a failed extend
      // starts no cooldown, so the next poll sends it again.
      if (PubKey.is03Pubkey(pubkey) && pollExtendsConfigTtls) {
        void ConfigRecoveryForceRekey.backfillKeysThenRekeyIfNeeded(pubkey);
      }
    }

    await this.handleRevokedMessages({ revokedMessages, groupPk: pubkey, type });

    // Merge results into one list of unique messages
    const uniqOtherMsgs = uniqBy(otherMessages, x => x.hash);
    if (uniqOtherMsgs.length) {
      window.log.debug(
        `SwarmPolling: received uniqOtherMsgs: ${uniqOtherMsgs.length} for type: ${type}`
      );
    }
    await this.updateLastPollTimestampForPubkey({
      countMessages: uniqOtherMsgs.length,
      pubkey,
      type,
    });

    const shouldDiscardMessages = await this.shouldLeaveNotPolledGroup({ type, pubkey });
    if (shouldDiscardMessages) {
      swarmLog(
        `SwarmPolling: polled a pk which should not be polled anymore: ${ed25519Str(
          pubkey
        )}. Discarding polling result`
      );
      return;
    }

    const newMessages = await this.handleSeenMessages(uniqOtherMsgs);
    swarmLog(
      `SwarmPolling: handleSeenMessages: ${newMessages.length} out of ${uniqOtherMsgs.length} are not seen yet about pk:${ed25519Str(pubkey)} snode: ${JSON.stringify(toPollFrom.map(m => ed25519Str(m.pubkey_ed25519)))}`
    );

    if (type === ConversationTypeEnum.GROUPV2) {
      if (!PubKey.is03Pubkey(pubkey)) {
        throw new Error('groupv2 expects a 03 key');
      }
      const groupEncKeys = await MetaGroupWrapperActions.keyGetAll(pubkey);
      if (!groupEncKeys.length) {
        swarmLog(`No groupEncKeys for group: ${ed25519Str(pubkey)} yet. Skipping`);
      } else {
        const decryptedMessages = await MultiEncryptWrapperActions.decryptForGroup(
          newMessages.map(m => ({
            envelopePayload: fromBase64ToArray(m.data),
            messageHash: m.hash,
          })),
          {
            proBackendPubkeyHex: ProBackendAPI.getServer().server.edPkHex,
            ed25519GroupPubkeyHex: pubkey,
            groupEncKeys,
          }
        );

        await handleDecryptedMessagesForSwarm(newMessages, decryptedMessages, pubkey);
      }
      // if a callback was registered for the first poll of that group pk, call it
      const groupEntry = this.groupPolling.find(m => m.pubkey.key === pubkey);
      if (groupEntry && groupEntry.callbackFirstPoll) {
        void groupEntry.callbackFirstPoll();
        groupEntry.callbackFirstPoll = undefined;
      }

      return;
    }
    if (type !== ConversationTypeEnum.PRIVATE) {
      // - groups v2 messages are handled above,
      // - legacy groups are disabled
      // - and communities messages are handled somewhere else
      // So here, we should only have 1o1 messages
      throw new Error('handleSeenMessages: only private convos are supported here');
    }
    const ed25519PrivateKeyHex = (await UserUtils.getUserED25519KeyPair()).privKey.slice(0, 64);

    // Only a positively identified newer format is retained and surfaced. A message which merely fails
    // to decrypt below still gets nothing: it can't be attributed to anyone, so it could be spam,
    // corruption or an attacker, and showing anything for it would claim someone really sent us something.
    const newerFormatMessages = newMessages.filter(
      m => m.namespace === SnodeNamespaces.Default && isNewerFormatData(fromBase64ToArray(m.data))
    );
    const v1Messages = newMessages.filter(m => !newerFormatMessages.includes(m));
    await handleNewerFormatMessages(newerFormatMessages, pubkey);

    const decryptedMessages = await MultiEncryptWrapperActions.decryptFor1o1(
      v1Messages.map(m => ({
        envelopePayload: fromBase64ToArray(m.data),
        messageHash: m.hash,
      })),
      {
        proBackendPubkeyHex: ProBackendAPI.getServer().server.edPkHex,
        ed25519PrivateKeyHex,
      }
    );

    await handleDecryptedMessagesForSwarm(v1Messages, decryptedMessages, null);
  }

  private async shouldLeaveNotPolledGroup({
    pubkey,
    type,
  }: {
    type: ConversationTypeEnum;
    pubkey: string;
  }) {
    const correctlyTypedPk = PubKey.is03Pubkey(pubkey) || PubKey.is05Pubkey(pubkey) ? pubkey : null;
    if (!correctlyTypedPk) {
      return false;
    }
    const allLegacyGroupsInWrapper = await UserGroupsWrapperActions.getAllLegacyGroups();
    const allGroupsInWrapper = await UserGroupsWrapperActions.getAllGroups();

    // don't handle incoming messages from group when the group is not tracked.
    // this can happen when a group is removed from the wrapper while we were polling

    const newGroupButNotInWrapper =
      PubKey.is03Pubkey(correctlyTypedPk) &&
      !allGroupsInWrapper.some(m => m.pubkeyHex === correctlyTypedPk);
    const legacyGroupButNoInWrapper =
      type === ConversationTypeEnum.GROUP &&
      PubKey.is05Pubkey(correctlyTypedPk) &&
      !allLegacyGroupsInWrapper.some(m => m.pubkeyHex === pubkey);

    if (newGroupButNotInWrapper || legacyGroupButNoInWrapper) {
      // not tracked anymore in the wrapper. Discard messages and stop polling
      await this.notPollingForGroupAsNotInWrapper(correctlyTypedPk, 'not in wrapper after poll');
      return true;
    }
    return false;
  }

  private async getHashesToBump(
    type: ConversationTypeEnum,
    pubkey: string
  ): Promise<Array<string>> {
    if (type === ConversationTypeEnum.PRIVATE) {
      const configHashesToBump: Array<string> = [];
      for (let index = 0; index < LibSessionUtil.requiredUserVariants.length; index++) {
        const variant = LibSessionUtil.requiredUserVariants[index];
        try {
          const toBump = await UserGenericWrapperActions.activeHashes(variant);

          if (toBump?.length) {
            configHashesToBump.push(...toBump);
          }
        } catch (e) {
          window.log.warn(`SwarmPolling: failed to get activeHashes for user variant ${variant}`);
        }
      }
      window.log.debug(
        `SwarmPolling: configHashesToBump private count: ${configHashesToBump.length}`
      );
      return configHashesToBump;
    }
    if (type === ConversationTypeEnum.GROUPV2 && PubKey.is03Pubkey(pubkey)) {
      const toBump = await MetaGroupWrapperActions.activeHashes(pubkey);
      window.log.debug(
        `SwarmPolling: configHashesToBump ${ed25519Str(pubkey)} count: ${toBump.length}`
      );
      return toBump;
    }
    return [];
  }

  // Fetches messages for `pubkey` from `node` potentially updating
  // the lash hash record
  private async pollNodeForKey(
    node: Snode,
    pubkey: string,
    namespaces: Array<SnodeNamespaces>,
    type: ConversationTypeEnum,
    /** fetch the config namespaces from the start rather than from the cursor */
    refetchConfigFromStart: boolean
  ): Promise<RetrieveMessagesResultsBatched | null> {
    const namespaceLength = namespaces.length;
    if (namespaceLength <= 0) {
      throw new Error(
        `SwarmPolling: invalid number of retrieve namespace provided: ${namespaceLength}`
      );
    }
    const snodeEdkey = node.pubkey_ed25519;

    try {
      // taken before anything is read, so a reset at any point from here on is seen
      const resetsAtStart = this.cursorResetCount(pubkey);
      const configHashesToBump = await this.getHashesToBump(type, pubkey);
      const namespacesAndLastHashes = await Promise.all(
        namespaces.map(async namespace => {
          const lastHash = await this.getLastHash(snodeEdkey, pubkey, namespace);
          return { namespace, lastHash };
        })
      );
      window.log.debug(
        `namespacesAndLastHashes for ${ed25519Str(pubkey)}:`,
        JSON.stringify(namespacesAndLastHashes)
      );

      // The stored cursors are left as they are: the newest hash fetched is written back below, as
      // on any poll. Message namespaces always go from the cursor, so no message is handled twice.
      const isConfigNamespace = isConfigNamespaceFor(type);
      const namespacesAndLastHashesToAsk = namespacesAndLastHashes.map(m =>
        refetchConfigFromStart && isConfigNamespace(m.namespace) ? { ...m, lastHash: '' } : m
      );

      const allow401s = type === ConversationTypeEnum.GROUPV2;
      const results = await SnodeAPIRetrieve.retrieveNextMessagesNoRetries(
        node,
        pubkey,
        namespacesAndLastHashesToAsk,
        UserUtils.getOurPubKeyStrFromCache(),
        configHashesToBump,
        allow401s
      );

      // The cursor was reset while this fetch was in flight, so it was made against a cursor that
      // no longer exists. Writing its newest hash back would undo the reset and the history it
      // asked for would never be fetched. Its messages are dropped with it: the next poll fetches
      // them again from the start, and seen-message dedupe absorbs the overlap.
      if (this.cursorResetCount(pubkey) !== resetsAtStart) {
        swarmLog(
          `SwarmPolling: hashes for ${ed25519Str(pubkey)} have been reset while we were fetching new messages. discarding them....`
        );
        return [];
      }

      const noConfigBeforeFetch = namespacesAndLastHashes
        .filter(m => SnodeNamespace.isGroupConfigNamespace(m.namespace))
        .every(m => !m.lastHash);

      const noConfigAfterFetch = results
        .filter(m => SnodeNamespace.isGroupConfigNamespace(m.namespace))
        .every(m => !m.messages.messages?.length);
      const convo = ConvoHub.use().get(pubkey);

      if (PubKey.is03Pubkey(pubkey) && convo) {
        const swarmEmptyBothSides = noConfigBeforeFetch && noConfigAfterFetch;
        let anotherSnodeHadKeys = false;
        let canRepairKeys = false;
        let recoveryHoldsExpired = false;

        if (swarmEmptyBothSides) {
          // Well, here we are again putting bandaids to deal with our flaky backend.
          // Sometimes (often I'd say), a snode is out of sync with its swarm but still replies with what he thinks is the swarm's content.
          // So, here we've fetched from a snode that has no lastHash, and after the fetch we still have no lastHash.
          // A normally constituted human would understand this as "there is nothing on that swarm for that pubkey".
          // Well, sometimes we just hit one of those out-of-sync snode and it is telling us the swarm is empty, when for every other snode of the swarm, it is not.
          // This isn't usually too bad, because usually not having a fetch result just means we will fetch the another snode next time.
          // But sometimes we have destructive actions or here, show a banner.
          // Ideally, we'd fix this on the backend, but until then I am writing one more bandaid here.
          // The bandaid is checking if we've already fetched from any other snode a last hash for the keys namespace.
          // If yes, we know that the snode we just polled from reports incorrectly that the swarm to be empty.
          const swarmSnodes = await SnodePool.getSwarmFor(pubkey);
          let swarmIndex = 0;
          do {
            const lastHash = await this.getLastHash(
              swarmSnodes[swarmIndex].pubkey_ed25519,
              pubkey,
              SnodeNamespaces.ClosedGroupKeys
            );
            if (lastHash) {
              anotherSnodeHadKeys = true;
              break; // breaking so the swarmIndex is correct here
            }
            swarmIndex++;
          } while (swarmIndex < swarmSnodes.length);

          if (anotherSnodeHadKeys) {
            window.log.info(
              `no configs before and after fetch of group: ${ed25519Str(pubkey)} from snode ${ed25519Str(snodeEdkey)}, but another snode has config hash fetched already (${ed25519Str(swarmSnodes?.[swarmIndex]?.pubkey_ed25519)}). Group is not expired.`
            );
          } else {
            canRepairKeys = await ConfigRecovery.canRepairGroupKeys(pubkey);
            if (canRepairKeys) {
              window.log.info(
                `no configs before and after fetch of group: ${ed25519Str(pubkey)}, but we retain its keys messages. Not flagging expired — recovery can repair it.`
              );
            }
          }
        } else if (convo.getIsExpired03Group()) {
          // Holding config hashes, or having just fetched some, says nothing about the KEYS. The
          // expire response does, and it is what recovery raised this flag from.
          recoveryHoldsExpired = await ConfigRecovery.recoveryHoldsGroupExpired(pubkey);
        }

        const verdict = ConfigRecovery.expiredFlagAfterGroupPoll({
          swarmEmptyBothSides,
          anotherSnodeHadKeys,
          canRepairKeys,
          recoveryHoldsExpired,
        });

        if (verdict === 'raise' && !convo.getIsExpired03Group()) {
          window.log.warn(
            `no configs before and after fetch of group: ${ed25519Str(pubkey)} from snode ${ed25519Str(snodeEdkey)}, and no other snode have one either. Group is expired.`
          );
          convo.setIsExpired03Group(true);
          await convo.commit();
        } else if (verdict === 'clear' && convo.getIsExpired03Group()) {
          // Maybe an admin came back online, or a peer re-stored the keys.
          window.log.info(
            `configs received for group marked as expired: ${ed25519Str(pubkey)}... Marking it unexpired`
          );
          convo.setIsExpired03Group(false);
          await convo.commit();
        } else if (recoveryHoldsExpired) {
          window.log.info(
            `config hashes held for group marked as expired: ${ed25519Str(pubkey)}, but every keys hash is still missing from the swarm and not held here. Leaving it expired.`
          );
        }
      }
      if (!results.length) {
        return [];
      }
      const lastMessages = results.map(r => {
        return last(r.messages.messages);
      });
      const namespacesWithNewLastHashes = namespacesAndLastHashes.map((n, i) => {
        const newHash = lastMessages[i]?.hash || '<none>';
        const role = SnodeNamespace.toRole(n.namespace);
        return `${role}:${newHash}`;
      });

      swarmLog(
        `SwarmPolling: updating last hashes for ${ed25519Str(pubkey)}: ${ed25519Str(snodeEdkey)}  ${namespacesWithNewLastHashes.join(', ')}`
      );
      await Promise.all(
        lastMessages.map(async (lastMessage, index) => {
          if (!lastMessage) {
            return;
          }
          await this.updateLastHash({
            edkey: snodeEdkey,
            pubkey,
            namespace: namespaces[index],
            hash: lastMessage.hash,
            expiration: lastMessage.expiration,
            resetsAtStart,
          });
        })
      );

      return results;
    } catch (e) {
      window?.log?.warn('SwarmPolling: pollNodeForKey failed with:', e.message);
      return null;
    }
  }

  private async notPollingForGroupAsNotInWrapper(pubkey: string, reason: string) {
    if (!PubKey.is03Pubkey(pubkey) && !PubKey.is05Pubkey(pubkey)) {
      return;
    }
    window.log.debug(
      `SwarmPolling: notPollingForGroupAsNotInWrapper ${ed25519Str(pubkey)} with reason:"${reason}"`
    );
    if (PubKey.is05Pubkey(pubkey)) {
      await ConvoHub.use().deleteLegacyGroup(pubkey, {
        fromSyncMessage: true,
        sendLeaveMessage: false,
      });
    } else if (PubKey.is03Pubkey(pubkey)) {
      await ConvoHub.use().deleteGroup(pubkey, {
        fromSyncMessage: true,
        sendLeaveMessage: false,
        deletionType: 'doNotKeep',
        deleteAllMessagesOnSwarm: false,
        forceDestroyForAllMembers: false,
        clearFetchedHashes: true,
      });
    }
  }

  private loadGroupIds() {
    const convos = ConvoHub.use().getConversations();

    const closedGroupsOnly = convos.filter(
      (c: ConversationModel) =>
        (c.isClosedGroupV2() && !c.isBlocked() && !c.isKickedFromGroup() && c.isApproved()) ||
        (c.isClosedGroup() && !c.isBlocked() && !c.isKickedFromGroup())
    );

    closedGroupsOnly.forEach(c => {
      this.addGroupId(new PubKey(c.id));
    });
  }

  private async handleSeenMessages(
    messages: Array<RetrieveMessageItemWithNamespace>
  ): Promise<Array<RetrieveMessageItemWithNamespace>> {
    if (!messages.length) {
      return [];
    }

    const incomingHashes = messages.map((m: RetrieveMessageItemWithNamespace) => m.hash);
    const dupHashes = await Data.getSeenMessagesByHashList(incomingHashes);
    const newMessages = messages.filter(
      (m: RetrieveMessageItemWithNamespace) => !dupHashes.includes(m.hash)
    );

    return newMessages;
  }

  // eslint-disable-next-line consistent-return
  public getNamespacesToPollFrom(type: ConversationTypeEnum) {
    if (type === ConversationTypeEnum.PRIVATE) {
      const toRet: Array<SnodeNamespacesUserConfig | SnodeNamespaces.Default> = [
        SnodeNamespaces.Default,
        SnodeNamespaces.UserProfile,
        SnodeNamespaces.UserContacts,
        SnodeNamespaces.UserGroups,
        SnodeNamespaces.ConvoInfoVolatile,
      ];
      return toRet;
    }
    if (type === ConversationTypeEnum.GROUPV2) {
      return [
        SnodeNamespaces.ClosedGroupRevokedRetrievableMessages, // if we are kicked from the group, this will still return a 200, other namespaces will be 401/403
        SnodeNamespaces.ClosedGroupMessages,
        SnodeNamespaces.ClosedGroupInfo,
        SnodeNamespaces.ClosedGroupMembers,
        SnodeNamespaces.ClosedGroupKeys, // keys are fetched last to avoid race conditions when someone deposits them
      ];
    }
    if (type === ConversationTypeEnum.GROUP) {
      throw new Error('legacy groups are readonly'); // legacy groups are readonly
    }
    assertUnreachable(
      type,
      `getNamespacesToPollFrom case should have been unreachable: type:${type}`
    );
  }

  private async updateLastHash({
    edkey,
    expiration,
    hash,
    namespace,
    pubkey,
    resetsAtStart,
  }: {
    edkey: string;
    pubkey: string;
    namespace: number;
    hash: string;
    expiration: number;
    /** the reset count when the poll writing this started; see cursorResets */
    resetsAtStart: number;
  }): Promise<void> {
    const cached = await this.getLastHash(edkey, pubkey, namespace);

    // Checked again before each write, not only once before the loop: a reset can land during the
    // awaits in here, and either write landing after it undoes it.
    if (this.cursorResetCount(pubkey) !== resetsAtStart) {
      return;
    }
    if (!cached || cached !== hash) {
      await Data.updateLastHash({
        convoId: pubkey,
        snode: edkey,
        hash,
        expiresAt: expiration,
        namespace,
      });
    }

    if (this.cursorResetCount(pubkey) !== resetsAtStart) {
      return;
    }
    if (!this.lastHashes[edkey]) {
      this.lastHashes[edkey] = {};
    }
    if (!this.lastHashes[edkey][pubkey]) {
      this.lastHashes[edkey][pubkey] = {};
    }
    this.lastHashes[edkey][pubkey][namespace] = hash;
  }

  private cursorResetCount(pubkey: string) {
    return this.cursorResets.get(pubkey) ?? 0;
  }

  private async getLastHash(nodeEdKey: string, pubkey: string, namespace: number): Promise<string> {
    if (!this.lastHashes[nodeEdKey]?.[pubkey]?.[namespace]) {
      const lastHash = await Data.getLastHashBySnode(pubkey, nodeEdKey, namespace);

      if (!this.lastHashes[nodeEdKey]) {
        this.lastHashes[nodeEdKey] = {};
      }

      if (!this.lastHashes[nodeEdKey][pubkey]) {
        this.lastHashes[nodeEdKey][pubkey] = {};
      }
      this.lastHashes[nodeEdKey][pubkey][namespace] = lastHash || '';
    }
    // return the cached value/the one set on the line above
    return this.lastHashes[nodeEdKey][pubkey][namespace];
  }

  public async resetLastHashesForConversation(conversationId: string) {
    // Counted before the first await, so a poll checking at any point after this call starts sees
    // it, including one whose cursor write would otherwise land between the clears below.
    this.cursorResets.set(conversationId, this.cursorResetCount(conversationId) + 1);
    await Data.clearLastHashesForConvoId(conversationId);
    const snodeKeys = Object.keys(this.lastHashes);
    for (let index = 0; index < snodeKeys.length; index++) {
      const snodeKey = snodeKeys[index];
      if (!isEmpty(this.lastHashes[snodeKey][conversationId])) {
        this.lastHashes[snodeKey][conversationId] = {};
      }
    }
  }

  public async pollOnceForOurDisplayName(abortSignal?: AbortSignal): Promise<string> {
    if (abortSignal?.aborted) {
      throw new NotFoundError('[pollOnceForOurDisplayName] aborted right away');
    }

    const pubkey = UserUtils.getOurPubKeyFromCache();

    const swarmSnodes = await SnodePool.getSwarmFor(pubkey.key);

    if (!swarmSnodes.length) {
      throw new Error(
        `[pollOnceForOurDisplayName] no snode in swarm for ${ed25519Str(pubkey.key)}`
      );
    }

    if (abortSignal?.aborted) {
      throw new NotFoundError(
        '[pollOnceForOurDisplayName] aborted after selecting nodes to poll from'
      );
    }

    const firstResultWithMessagesUserProfile = await Promise.any(
      swarmSnodes.map(async toPollFrom => {
        // Note: always print something so we know if the polling is hanging
        window.log.info(
          `[onboarding] about to pollOnceForOurDisplayName of ${ed25519Str(pubkey.key)} from snode: ${ed25519Str(toPollFrom.pubkey_ed25519)} namespaces: ${[SnodeNamespaces.UserProfile]} `
        );
        if (isTestIntegration()) {
          // During integration tests, often deviceA might not have pushed to the swarm the userConfig that deviceB is looking for.
          // To deal with, this, we wait a bit here before trying to fetch the userConfig.
          await sleepFor(2000);
        }
        const retrieved = await SnodeAPIRetrieve.retrieveNextMessagesNoRetries(
          toPollFrom,
          pubkey.key,
          [{ lastHash: '', namespace: SnodeNamespaces.UserProfile }],
          pubkey.key,
          null,
          false
        );

        // Note: always print something so we know if the polling is hanging
        window.log.info(
          `[onboarding] pollOnceForOurDisplayName of ${ed25519Str(pubkey.key)} from snode: ${ed25519Str(toPollFrom.pubkey_ed25519)} namespaces: ${[SnodeNamespaces.UserProfile]} returned: ${retrieved?.length}`
        );
        if (!retrieved?.length) {
          // Note: always print something so we know if the polling is hanging
          window.log.info(
            `[onboarding] pollOnceForOurDisplayName of ${ed25519Str(pubkey.key)} from snode: ${ed25519Str(toPollFrom.pubkey_ed25519)} namespaces: ${[SnodeNamespaces.UserProfile]} returned: ${retrieved?.length}`
          );

          /**
           * Sometimes, a snode is out of sync with its swarm but still replies with what he thinks is the swarm's content.
           * When that happens, we can get a "no display name" error, as indeed, that snode didn't have a config message on user profile.
           * To fix this, we've added a check over all of the snodes of our swarm, and we pick the first one that reports having a config message on user profile.
           * This won't take care of the case where a snode has a message with an empty display name, but it's not the root issue that this was added for.
           */
          throw new Error(
            `pollOnceForOurDisplayName of ${ed25519Str(pubkey.key)} from snode: ${ed25519Str(toPollFrom.pubkey_ed25519)}  no results from user profile`
          );
        }
        return retrieved;
      })
    );

    // check if we just fetched the details from the config namespaces.
    // If yes, merge them together and exclude them from the rest of the messages.
    if (!firstResultWithMessagesUserProfile?.length) {
      throw new NotFoundError('[pollOnceForOurDisplayName] resultsFromUserProfile is empty');
    }

    if (abortSignal?.aborted) {
      throw new NotFoundError(
        '[pollOnceForOurDisplayName] aborted after retrieving user profile config messages'
      );
    }

    const userConfigMessagesWithNamespace: Array<Array<RetrieveMessageItemWithNamespace>> =
      firstResultWithMessagesUserProfile.map(r => {
        return (r.messages.messages || []).map(m => {
          return { ...m, namespace: SnodeNamespaces.UserProfile };
        });
      });

    const userConfigMessagesMerged = flatten(compact(userConfigMessagesWithNamespace));
    if (!userConfigMessagesMerged.length) {
      throw new NotFoundError(
        '[pollOnceForOurDisplayName] after merging there are no user config messages'
      );
    }
    let displayNameFound: string | undefined;
    try {
      const keypair = await UserUtils.getUserED25519KeyPairBytes();
      if (!keypair || !keypair.privKeyBytes) {
        throw new Error('edkeypair not found for current user');
      }

      const privateKeyEd25519 = keypair.privKeyBytes;

      // we take the latest config message to create the wrapper in memory
      const incomingConfigMessages = userConfigMessagesMerged.map(m => ({
        data: StringUtils.fromBase64ToArray(m.data),
        hash: m.hash,
      }));

      await UserConfigWrapperActions.init(privateKeyEd25519, null);
      await UserConfigWrapperActions.merge(incomingConfigMessages);

      const foundName = getCachedUserConfig().name;
      if (!foundName) {
        throw new Error('UserInfo not found or name is empty');
      }
      displayNameFound = foundName;
    } catch (e) {
      window.log.warn('LibSessionUtil.initializeLibSessionUtilWrappers failed with', e.message);
    } finally {
      await UserConfigWrapperActions.free();
    }

    if (!displayNameFound || isEmpty(displayNameFound)) {
      throw new NotFoundError(
        '[pollOnceForOurDisplayName] Got a config message from network but without a displayName...'
      );
    }

    return displayNameFound;
  }
}

function filterMessagesPerTypeOfConvo<T extends ConversationTypeEnum>(
  type: T,
  retrieveResults: RetrieveMessagesResultsMergedBatched
): {
  confMessages: Array<RetrieveMessageItemWithNamespace> | null;
  revokedMessages: Array<RetrieveMessageItemWithNamespace> | null;
  otherMessages: Array<RetrieveMessageItemWithNamespace>;
} {
  switch (type) {
    case ConversationTypeEnum.PRIVATE: {
      const userConfs = retrieveResults.filter(m =>
        SnodeNamespace.isUserConfigNamespace(m.namespace)
      );
      const userOthers = retrieveResults.filter(
        m => !SnodeNamespace.isUserConfigNamespace(m.namespace)
      );

      const confMessages = retrieveItemWithNamespace(userConfs);
      const otherMessages = retrieveItemWithNamespace(userOthers);

      return {
        confMessages,
        revokedMessages: null,
        otherMessages: uniqBy(otherMessages, x => x.hash),
      };
    }

    case ConversationTypeEnum.GROUP:
      return {
        confMessages: null,
        otherMessages: retrieveItemWithNamespace(retrieveResults),
        revokedMessages: null,
      };

    case ConversationTypeEnum.GROUPV2: {
      const groupConfs = retrieveResults.filter(m =>
        SnodeNamespace.isGroupConfigNamespace(m.namespace)
      );
      const groupRevoked = retrieveResults.filter(
        m => m.namespace === SnodeNamespaces.ClosedGroupRevokedRetrievableMessages
      );
      const groupOthers = retrieveResults.filter(
        m =>
          !SnodeNamespace.isGroupConfigNamespace(m.namespace) &&
          m.namespace !== SnodeNamespaces.ClosedGroupRevokedRetrievableMessages
      );

      const groupConfMessages = retrieveItemWithNamespace(groupConfs);
      const groupOtherMessages = retrieveItemWithNamespace(groupOthers);
      const revokedMessages = retrieveItemWithNamespace(groupRevoked);

      return {
        confMessages: groupConfMessages,
        otherMessages: uniqBy(groupOtherMessages, x => x.hash),
        revokedMessages,
      };
    }

    default:
      return { confMessages: null, otherMessages: [], revokedMessages: null };
  }
}

async function handleNewerFormatMessages(
  messages: Array<RetrieveMessageItemWithNamespace>,
  swarmPublicKey: string
) {
  for (let index = 0; index < messages.length; index++) {
    const msg = messages[index];
    try {
      await UnsupportedMessages.handleNewerFormatMessage({
        swarmPublicKey,
        namespace: msg.namespace,
        hash: msg.hash,
        rawData: fromBase64ToArray(msg.data),
        storedAtMs: msg.storedAt,
        expirationMs: msg.expiration,
      });
    } catch (e) {
      window.log.warn('SwarmPolling: failed to retain a newer format message: ', e.message);
    } finally {
      try {
        await Data.saveSeenMessageHashes([
          { hash: msg.hash, expiresAt: msg.expiration, conversationId: swarmPublicKey },
        ]);
      } catch (e) {
        window.log.warn('SwarmPolling: failed saveSeenMessageHashes: ', e.message);
      }
    }
  }
}

export function buildSwarmDecodedEnvelope({
  decrypted,
  groupPk,
  swarmOrigin,
  messageExpirationFromRetrieve,
  replayedPlaceholder,
}: {
  decrypted: WithDecodedEnvelope & WithMessageHash;
  // only set the groupPk if this is an incoming group message
  groupPk: GroupPubkeyType | null;
  swarmOrigin: SwarmOrigin;
  messageExpirationFromRetrieve: number | null;
  replayedPlaceholder?: { wasRead: boolean };
}) {
  return new SwarmDecodedEnvelope({
    id: uuidV4(),
    source: groupPk ?? decrypted.decodedEnvelope.sessionId,
    senderIdentity: groupPk ? decrypted.decodedEnvelope.sessionId : '', // none for 1o1 messages
    contentDecrypted: decrypted.decodedEnvelope.contentPlaintextUnpadded,
    receivedAtMs: NetworkTime.now(),
    messageHash: decrypted.messageHash,
    sentAtMs: decrypted.decodedEnvelope.envelope.timestampMs,
    messageExpirationFromRetrieve,
    decodedPro: decrypted.decodedEnvelope.decodedPro,
    swarmOrigin,
    replayedPlaceholder,
  });
}

async function handleDecryptedMessagesForSwarm(
  newMessages: Array<RetrieveMessageItemWithNamespace>,
  decryptedMessages: Array<WithDecodedEnvelope & WithMessageHash>,
  // only set the  groupPk if this is an incoming group message
  groupPk: GroupPubkeyType | null
) {
  const us = UserUtils.getOurPubKeyStrFromCache();
  for (let index = 0; index < newMessages.length; index++) {
    const msg = newMessages[index];

    const foundDecrypted = decryptedMessages.find(m => m.messageHash === msg.hash);

    try {
      if (!foundDecrypted || !foundDecrypted.decodedEnvelope?.contentPlaintextUnpadded?.length) {
        // we failed to decrypt that message, mark it as seen and move on
        continue;
      }

      const decodedEnvelope = buildSwarmDecodedEnvelope({
        decrypted: foundDecrypted,
        groupPk,
        swarmOrigin: {
          swarmPublicKey: groupPk ?? us,
          namespace: msg.namespace,
          rawData: fromBase64ToArray(msg.data),
          storedAtMs: msg.storedAt,
        },
        messageExpirationFromRetrieve: msg.expiration,
      });

      // this is the processing of the message itself, which can be long.
      // We allow 1 minute per message at most, which should be plenty
      await Receiver.handleSwarmContentDecryptedWithTimeout({
        decodedEnvelope,
      });
    } catch (e) {
      window.log.warn(
        `SwarmPolling: failed to handle ${ed25519Str(groupPk ?? us)} otherMessage because of: `,
        e.message
      );
    } finally {
      // that message was processed (even if we failed to process it) so we
      // can add it to the seen messages list so we don't reprocess it later.
      try {
        await Data.saveSeenMessageHashes([
          {
            hash: msg.hash,
            expiresAt: msg.expiration,
            // 1o1 messages received are always received from our swarm
            conversationId: groupPk ?? us,
          },
        ]);
      } catch (e) {
        window.log.warn('SwarmPolling: failed saveSeenMessageHashes: ', e.message);
      }
    }
  }
}
