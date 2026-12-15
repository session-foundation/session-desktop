import { to_hex } from 'libsodium-wrappers-sumo';
import { PubkeyType } from 'libsession_util_nodejs';
import _, { isEmpty, isString } from 'lodash';
import { UserUtils } from '.';
import { Data } from '../../data/data';
import { SessionKeyPair } from '../../receiver/keypairs';
import { getOurPubKeyStrFromStorage } from '../../util/storage';
import { PubKey } from '../types';
import { toHex } from './String';
import { ProWrapperActions } from '../../webworker/workers/browser/libsession_worker_interface';
import { OutgoingUserProfile } from '../../types/message';
import { SettingsKey } from '../../data/settings-key';
import { OutgoingProMessageDetails } from '../../types/message/OutgoingProMessageDetails';
import { getFeatureFlag } from '../../state/ducks/types/releasedFeaturesReduxTypes';
import {
  getCachedUserConfig,
  UserConfigWrapperActions,
} from '../../webworker/workers/browser/libsession/libsession_worker_userconfig_interface';
import { NetworkTime } from '../../util/NetworkTime';
import { currentUserProofIsValid } from './ProAccess';
import { SignalService } from '../../protobuf';
import { DURATION } from '../constants';
import { longOrNumberToNumber } from '../../types/long/longOrNumberToNumber';

export type HexKeyPair = {
  pubKey: string;
  privKey: string;
};

export type ByteKeyPair = {
  pubKeyBytes: Uint8Array;
  privKeyBytes: Uint8Array;
};

/**
 * Check if this pubkey is us, using the cache.
 * This does not check for us blinded. To check for us or us blinded, use isUsAnySogsFromCache()
 * Throws an error if our pubkey is not set
 */
export function isUsFromCache(pubKey: string | PubKey | undefined): boolean {
  if (!pubKey) {
    throw new Error('pubKey is not set');
  }
  const ourNumber = UserUtils.getOurPubKeyStrFromCache();
  const pubKeyStr = pubKey instanceof PubKey ? pubKey.key : pubKey;
  return pubKeyStr === ourNumber;
}

/**
 * Returns the public key of this current device as a STRING, or throws an error
 */
export function getOurPubKeyStrFromCache(): PubkeyType {
  const ourNumber = getOurPubKeyStrFromStorage();
  if (!ourNumber) {
    throw new Error('ourNumber is not set');
  }

  return ourNumber as PubkeyType;
}

/**
 * Returns the public key of this current device as a PubKey, or throws an error
 */
export function getOurPubKeyFromCache(): PubKey {
  const ourNumber = UserUtils.getOurPubKeyStrFromCache();
  if (!ourNumber) {
    throw new Error('ourNumber is not set');
  }
  return PubKey.cast(ourNumber);
}

let cachedIdentityKeyPair: SessionKeyPair | undefined;

/**
 * This return the stored x25519 identity keypair for the current logged in user
 */
export async function getIdentityKeyPair(): Promise<SessionKeyPair | undefined> {
  if (cachedIdentityKeyPair) {
    return cachedIdentityKeyPair;
  }
  const item = await Data.getItemById(SettingsKey.identityKey);

  cachedIdentityKeyPair = item?.value;
  return cachedIdentityKeyPair;
}

export async function getUserED25519KeyPair(): Promise<HexKeyPair> {
  const ed25519KeyPairBytes = await getUserED25519KeyPairBytes();
  if (!ed25519KeyPairBytes) {
    throw new Error('getUserED25519KeyPair: user has no keypair');
  }
  const { pubKeyBytes, privKeyBytes } = ed25519KeyPairBytes;
  return {
    pubKey: toHex(pubKeyBytes),
    privKey: toHex(privKeyBytes),
  };
}

export const getUserED25519KeyPairBytes = async (): Promise<ByteKeyPair> => {
  // 'identityKey' keeps the ed25519KeyPair under a ed25519KeyPair field.
  // it is only set if the user migrated to the ed25519 way of generating a key
  const item = await UserUtils.getIdentityKeyPair();
  const ed25519KeyPair = (item as any)?.ed25519KeyPair;
  if (ed25519KeyPair?.publicKey && ed25519KeyPair?.privateKey) {
    const pubKeyBytes = new Uint8Array(_.map(ed25519KeyPair.publicKey, a => a));
    const privKeyBytes = new Uint8Array(_.map(ed25519KeyPair.privateKey, a => a));
    return {
      pubKeyBytes,
      privKeyBytes,
    };
  }
  throw new Error('getUserED25519KeyPairBytes: user has no keypair');
};

/**
 * Return the ed25519 seed of the current user. (32 bytes)
 * This is used to generate deterministic encryption keys for attachments/profile pictures.
 *
 * This is cached so will only be slow on the first fetch.
 */
export async function getUserEd25519Seed() {
  return (await getUserEd25519PrivKey()).slice(0, 32);
}

async function getUserEd25519PrivKey() {
  const ed25519KeyPairBytes = await getUserED25519KeyPairBytes();
  return ed25519KeyPairBytes.privKeyBytes;
}

export async function getOurProfile() {
  const [displayName, updatedAtSeconds, profilePic] = await Promise.all([
    UserConfigWrapperActions.getName(),
    UserConfigWrapperActions.getProfileUpdatedSeconds(),
    UserConfigWrapperActions.getProfilePic(),
  ]);

  return new OutgoingUserProfile({
    displayName: displayName || 'Anonymous',
    updatedAtSeconds,
    profilePic: profilePic ?? null,
  });
}

export async function getOutgoingProMessageDetails({
  utf16,
}: {
  utf16: string | null | undefined;
}) {
  if (!getFeatureFlag('proAvailable')) {
    return null;
  }
  const [proConfig, proProfileBitset] = await Promise.all([
    UserConfigWrapperActions.getProConfig(),
    UserConfigWrapperActions.getProProfileBitset(),
  ]);

  // Note: if we do not have a usable proof we don't want to send a proMessage.
  // Note: if we don't have a user pro feature enabled, we might still need to add one for the message itself, see below
  //
  // ACCESS decides this, not proof presence: a proof that has expired or been revoked is still sitting
  // in config until something clears it, and attaching one asserts an entitlement the recipient will
  // reject anyway. `currentUserProofIsValid` is the same function the feature surfaces ask, so what we
  // attach and what we let the user do cannot drift apart.
  if (!currentUserProofIsValid() || !proConfig || isEmpty(proConfig?.proProof)) {
    return null;
  }

  const { proMessageBitset, status } = await ProWrapperActions.proFeaturesForMessage({
    codepointCount: [...(utf16 ?? '')].length,
  });

  if (status !== 'SUCCESS') {
    return null;
  }
  return new OutgoingProMessageDetails({
    proConfig,
    proMessageBitset,
    proProfileBitset,
  });
}

/**
 * Return the pro master key hex from the Item table, or generate and saves it before returning it.
 */
export async function getProMasterKeyHex() {
  const item = await Data.getItemById(SettingsKey.proMasterKeyHex);
  if (isString(item?.value) && item.value.length) {
    return item.value;
  }
  const seedHex = to_hex(await UserUtils.getUserEd25519Seed());
  const { proMasterKeyHex } = await UserConfigWrapperActions.generateProMasterKey({
    ed25519SeedHex: seedHex,
  });
  if (!proMasterKeyHex) {
    throw new Error('Failed to generate pro master key');
  }
  await Data.createOrUpdateItem({
    id: SettingsKey.proMasterKeyHex,
    value: proMasterKeyHex,
  });
  return proMasterKeyHex;
}

/**
 * The deterministic rotating key for `now`, derived from the Pro master key (libsession owns the
 * rotation schedule). Used to REQUEST a proof: every device deriving from the same master key +
 * time converges on the same key so concurrent (re)generations don't race, and libsession persists
 * the seed alongside the returned proof (that seed is then what signs Pro messages).
 */
export async function deriveCurrentProRotatingKey() {
  const proMasterKeyHex = await getProMasterKeyHex();
  return UserConfigWrapperActions.deriveProRotatingKey({
    proMasterKeyHex,
    nowMs: NetworkTime.now(),
  });
}

/**
 * Returns the rotating private key (hex) that the current persisted proof authorizes, used to sign Pro
 * messages, or null when no proof is stored.
 *
 * Without a proof there is nothing for a recipient to check a signature against, so a message is sent
 * unsigned rather than signed with a key no proof vouches for.
 */
export async function getProRotatingPrivateKeyHex(): Promise<string | null> {
  return getCachedUserConfig().proConfig?.rotatingPrivKeyHex || null;
}

/**
 * The length of the period that libsession derives one rotating key for. Periods are counted from the
 * Unix epoch, so stepping back by this much always lands in the previous period.
 */
const PRO_ROTATING_KEY_PERIOD_MS = DURATION.WEEKS;

/**
 * The number of periods before a message's own period that are searched for the key its proof names.
 * Five periods (35 days) is longer than a proof lives, so the period the proof was requested in is
 * always among them.
 */
const PRO_ROTATING_KEY_EARLIER_PERIODS_SEARCHED = 5;

/**
 * Returns the rotating private key (hex) whose public key is `rotatingPubkeyHex`, derived again from
 * the Pro master key, or null when no period from the one holding `sigTimestampMs` back to
 * `PRO_ROTATING_KEY_EARLIER_PERIODS_SEARCHED` periods earlier yields it.
 */
async function deriveProRotatingPrivateKeyHexForPubkey({
  rotatingPubkeyHex,
  sigTimestampMs,
}: {
  rotatingPubkeyHex: string;
  sigTimestampMs: number;
}): Promise<string | null> {
  const proMasterKeyHex = await getProMasterKeyHex();
  for (let period = 0; period <= PRO_ROTATING_KEY_EARLIER_PERIODS_SEARCHED; period++) {
    // eslint-disable-next-line no-await-in-loop
    const { rotatingPrivKeyHex } = await UserConfigWrapperActions.deriveProRotatingKey({
      proMasterKeyHex,
      nowMs: sigTimestampMs - period * PRO_ROTATING_KEY_PERIOD_MS,
    });
    // libsodium's ed25519 secret key is the seed followed by the public key.
    if (rotatingPrivKeyHex.slice(64) === rotatingPubkeyHex) {
      return rotatingPrivKeyHex;
    }
  }
  return null;
}

/**
 * Returns the rotating private key (hex) to sign an outgoing message with, or null when the message
 * should go unsigned.
 *
 * `plaintext` must be the encoded `Content` that is about to be encrypted. A message is signed only when
 * it carries a Pro proof, because the signature means nothing to a recipient without the proof to check
 * it against. The decision is read from the bytes, rather than from the message object, because a 1:1
 * message that is retried from the pending cache only has its bytes.
 *
 * The key must be the one the proof in the bytes names, which is not always the stored proof's key. A
 * message is encoded once, with the proof stored at that time, and a resend from the pending cache can
 * happen after that proof was renewed in a later period, or was revoked or cleared. Recipients judge the
 * proof at the message's `sigTimestamp`, so a resend keeps the Pro features it was composed with as long
 * as it is signed with the matching key. That key is derived again from the master key.
 */
export async function getProRotatingPrivateKeyHexForContent(
  plaintext: Uint8Array
): Promise<string | null> {
  const content = SignalService.Content.decode(plaintext);
  const proof = content.proMessage?.proof;
  if (!proof) {
    return null;
  }
  const rotatingPubkeyHex = to_hex(proof.rotatingPublicKey ?? new Uint8Array());
  if (getCachedUserConfig().proConfig?.proProof?.rotatingPubkeyHex === rotatingPubkeyHex) {
    return getProRotatingPrivateKeyHex();
  }
  const sigTimestampMs = content.sigTimestamp ? longOrNumberToNumber(content.sigTimestamp) : 0;
  if (!rotatingPubkeyHex || !sigTimestampMs) {
    return null;
  }
  return deriveProRotatingPrivateKeyHexForPubkey({ rotatingPubkeyHex, sigTimestampMs });
}
