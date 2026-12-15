import type { DecodedPro } from 'libsession_util_nodejs';
import { isNil } from 'lodash';
import { ProRevocationCache } from '../session/revocation_list/pro_revocation_list';

type DecodedProConstructorArgs = {
  id: string;
  source: string;
  senderIdentity: string;
  contentDecrypted: Uint8Array;
  receivedAtMs: number;
  sentAtMs: number;
  decodedPro: DecodedPro | null;
  messageHash: string;
  messageExpirationFromRetrieve: number | null;
};

export abstract class BaseDecodedEnvelope {
  /**
   * A generated id for this envelope (usually a v4 uuid)
   */
  public readonly id: string;

  /**
   * The server id of the message. Only valid for sogs messages
   */
  public readonly serverId: number | null = null;

  /**
   * The source of the message. For 1o1 messages, this is the sender's pubkey. For groups, this is the group's pubkey.
   */
  public readonly source: string;

  /**
   * Sender's pubkey after it's been decrypted (for groups only)
   */
  public readonly senderIdentity: string;

  /**
   * Timestamp of when this message was received (milliseconds since epoch)
   */
  public readonly receivedAtMs: number;

  /**
   * Timestamp of when this message was sent (milliseconds since epoch)
   */
  public readonly sentAtMs: number;

  public readonly contentDecrypted: Uint8Array;

  public readonly validPro: DecodedPro | null;

  /**
   * Sogs messages have no messageHash, but we still need to set it to '' for the receiving pipeline to play nice
   */
  public readonly messageHash: string;

  /**
   * The message expiration from the retrieve request itself (milliseconds since epoch)
   */
  public readonly messageExpirationFromRetrieve: number | null;

  constructor(args: DecodedProConstructorArgs) {
    this.id = args.id;
    this.source = args.source;
    this.senderIdentity = args.senderIdentity;
    this.contentDecrypted = args.contentDecrypted;
    this.receivedAtMs = args.receivedAtMs;
    this.sentAtMs = args.sentAtMs;
    this.messageHash = args.messageHash;
    this.messageExpirationFromRetrieve = args.messageExpirationFromRetrieve;

    // we only want to set this if the pro proof has been confirmed valid
    // Note: this does not validate the expiry of the proof (or revoked), it only validates that the signature is valid.
    // Use this isProProof... methods for that
    this.validPro = args.decodedPro?.proStatus === 'ValidOrExpired' ? args.decodedPro : null;
  }

  public getAuthor() {
    return this.senderIdentity || this.source;
  }

  /**
   * Return true if the pro proof is set and is valid or expired at the given timestamp.
   * Warning: this does not check for a revoked proof as we do not always want to ignore a revoked change.
   */
  public isProProofValidOrExpired() {
    if (!this.validPro) {
      return false;
    }

    return this.validPro.proStatus === 'ValidOrExpired';
  }

  /**
   * Return true if the pro proof is set and is valid or expired at the given timestamp.
   * Note: you should use the NetworkTime as timestampMs here (unless you check against a message timestamp)
   * Warning: this does not check for a revoked proof as we do not always want to ignore a revoked change.
   */
  public isProProofExpiredAtMs(timestampMs: number) {
    if (!this.validPro) {
      return false;
    }
    return this.validPro.proProof.expiryMs < timestampMs;
  }

  /**
   * Whether the proof this message arrived with entitles the message to Pro features.
   *
   * The three checks are separate because `validPro` is only the decode verdict — a signature the backend
   * issued — and says nothing about whether that proof had expired or has been revoked. Reading it alone
   * would hand Pro features to both.
   *
   * Expiry and revocation are both judged at `sentAtMs`, which is the sender's timestamp for 1:1 and group
   * messages and the server's posted time for community messages. A proof that was valid when the message
   * was sent entitles that message for good, so a device that was offline, or one loading a community's
   * history, stores the same body as a device that received the message at once. processProDetailsForMsg
   * judges the per-message feature bitset at the same instant.
   *
   * The sender chooses the timestamp of a 1:1 or group message, so a client that keeps a revoked proof can
   * date its messages before the revocation's effective time. That is the same exposure an expired proof
   * already has, and it only gains the per-message features.
   */
  public proProofEntitlesFeaturesAtSentTime() {
    if (!this.validPro) {
      return false;
    }
    if (this.isProProofRevokedAtMs(this.sentAtMs)) {
      return false;
    }
    return !this.isProProofExpiredAtMs(this.sentAtMs);
  }

  /**
   * Returns true if there is a pro proof whose revocation had taken effect at the given timestamp.
   * Note: this does not check for pro proof validity/expiry. Use `isProProofExpiredAtMs` for that.
   */
  public isProProofRevokedAtMs(timestampMs: number) {
    if (!this.validPro) {
      return false;
    }
    return ProRevocationCache.isB64HashRevokedAtMs(
      this.validPro.proProof.revocationTagB64,
      timestampMs
    );
  }
}

/**
 * Where a 1o1 or group swarm message came from, exactly as retrieved, so one this client can't handle
 * can be retained and replayed later through the same path.
 */
export type SwarmOrigin = {
  swarmPublicKey: string;
  namespace: number;
  rawData: Uint8Array;
  storedAtMs: number;
};

export class SwarmDecodedEnvelope extends BaseDecodedEnvelope {
  public readonly swarmOrigin?: SwarmOrigin;

  /**
   * Set on every replay of a retained message. A replayed message is old, so it never notifies.
   * `wasRead` carries over the read state of the placeholder it replaces, false if there was none.
   */
  public readonly replayedPlaceholder?: { wasRead: boolean };

  constructor(
    args: DecodedProConstructorArgs & {
      swarmOrigin?: SwarmOrigin;
      replayedPlaceholder?: { wasRead: boolean };
    }
  ) {
    super(args);
    this.swarmOrigin = args.swarmOrigin;
    this.replayedPlaceholder = args.replayedPlaceholder;
  }
}

export class SogsDecodedEnvelope extends BaseDecodedEnvelope {
  /**
   * The server id of the message. Only valid for sogs messages
   */
  public readonly serverId: number;

  constructor(
    args: DecodedProConstructorArgs & {
      serverId: number;
    }
  ) {
    super(args);

    if (isNil(args.serverId)) {
      throw new Error('serverId cannot be null for sogs messages');
    }
    this.serverId = args.serverId;
  }
}
