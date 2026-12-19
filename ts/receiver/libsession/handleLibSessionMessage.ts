import { EncryptionDomain, GroupPubkeyType, PubkeyType } from 'libsession_util_nodejs';
import { isNumber, toNumber } from 'lodash';
import { ConvoHub } from '../../session/conversations';
import { LibSodiumWrappers, WithLibSodiumWrappers } from '../../session/crypto';
import { PubKey } from '../../session/types';
import { DecryptionFailed, InvalidMessage } from '../../session/utils/errors';
import { assertUnreachable } from '../../types/sqlSharedTypes';
import { ed25519Str } from '../../session/utils/String';
import {
  MetaGroupWrapperActions,
  UserGroupsWrapperActions,
} from '../../webworker/workers/browser/libsession_worker_interface';

/**
 * Logic for handling the `groupKicked` `LibSessionMessage`, this message should only be processed if it was
 * sent after the user joined the group (while unlikely, it's possible to receive this message when re-joining a group after
 * previously being kicked in which case we don't want to delete the data).
 */
async function handleLibSessionKickedMessage({
  decrypted,
  sodium,
  ourPk,
  groupPk,
  storedAtMs,
}: {
  decrypted: Uint8Array;
  /** The time the swarm stored the kick, in milliseconds. It is undefined if the swarm gave none. */
  storedAtMs: number | undefined;
  sodium: LibSodiumWrappers;
  ourPk: PubkeyType;
  groupPk: GroupPubkeyType;
}) {
  const pubkeyBytesCount = PubKey.PUBKEY_BYTE_COUNT_NO_PREFIX;
  if (decrypted.length <= pubkeyBytesCount) {
    throw new DecryptionFailed('DecryptionFailed for handleLibSessionKickedMessage');
  }
  // pubkey without prefix should be at the start, and current_gen as a string the rest of the content.
  const pubkeyEmbedded = decrypted.slice(0, pubkeyBytesCount);
  const currentGenStr = sodium.to_string(decrypted.slice(pubkeyBytesCount));
  const currentGenEmbedded = toNumber(currentGenStr);

  if (!isNumber(currentGenEmbedded)) {
    throw new InvalidMessage('currentGenEmbedded not a number');
  }
  const pubkeyEmbeddedHex = sodium.to_hex(pubkeyEmbedded);
  if (ourPk.slice(2) !== pubkeyEmbeddedHex) {
    throw new InvalidMessage('embedded pubkey does not match current user pubkey');
  }

  const currentGenFromWrapper = await MetaGroupWrapperActions.keyGetCurrentGen(groupPk);
  if (currentGenEmbedded < currentGenFromWrapper) {
    throw new InvalidMessage('currentgen in wrapper is higher than the one in the message ');
  }

  const groupInUserGroup = await UserGroupsWrapperActions.getGroup(groupPk);

  // A kick stored before we last joined is from an earlier membership. Handling a kick clears the
  // group's fetched hashes, so after a re-invite the old kick is fetched again, and its generation
  // cannot tell it apart: a re-invite made while a rekey is pending rekeys into the generation the
  // kick was stamped with. Only admins can store to the namespace kicks come from, so the swarm's
  // timestamp can be trusted. When either time is missing the kick applies, because leaving a
  // removed member in the group is worse than acting on an old kick.
  const joinedAtMs = (groupInUserGroup?.joinedAtSeconds ?? 0) * 1000;
  if (joinedAtMs > 0 && storedAtMs !== undefined && storedAtMs > 0 && storedAtMs < joinedAtMs) {
    window.log.info(
      `handleLibSessionKickedMessage: ignoring a kick from ${ed25519Str(groupPk)} stored before we joined`
    );
    return;
  }

  const inviteWasPending = groupInUserGroup?.invitePending || false;

  await ConvoHub.use().deleteGroup(groupPk, {
    sendLeaveMessage: false,
    fromSyncMessage: false,
    deletionType: inviteWasPending ? 'doNotKeep' : 'keepAsKicked',
    deleteAllMessagesOnSwarm: false,
    forceDestroyForAllMembers: false,
    clearFetchedHashes: true,
  });
}

async function handleLibSessionMessage(
  opts: {
    decrypted: Uint8Array;
    domain: EncryptionDomain;
    ourPk: PubkeyType;
    groupPk: GroupPubkeyType;
    /** The time the swarm stored the message, in milliseconds. It is undefined if the swarm gave none. */
    storedAtMs: number | undefined;
  } & WithLibSodiumWrappers
) {
  switch (opts.domain) {
    case 'SessionGroupKickedMessage':
      await handleLibSessionKickedMessage(opts);
      return;

    default:
      assertUnreachable(
        opts.domain,
        `handleLibSessionMessage unhandled case for domain: ${opts.domain}`
      );
      break;
  }
}

export const LibsessionMessageHandler = {
  handleLibSessionMessage,
};
