import { isTestIntegration } from '../shared/env_vars';

const seconds = 1000;
const minutes = seconds * 60;
const hours = minutes * 60;
const days = hours * 24;

/** in milliseconds */
export const DURATION = {
  /** 1000ms */
  SECONDS: seconds,
  /** 60 * 1000 = 60,000 ms */
  MINUTES: minutes,
  /** 60 * 60 * 1000 = 3,600,000 ms */
  HOURS: hours,
  /** 24 * 60 * 60 * 1000 = 86,400,000 ms */
  DAYS: days,
  /** 7 * 24 * 60 * 60 * 1000 = 604,800,000 ms */
  WEEKS: days * 7,
};

export const DURATION_SECONDS = {
  /** 1s */
  SECONDS: Math.floor(DURATION.SECONDS / 1000),
  /** 60s */
  MINUTES: Math.floor(DURATION.MINUTES / 1000),
  /** 60 * 60 = 3,600s */
  HOURS: Math.floor(DURATION.HOURS / 1000),
  /** 24 * 60 * 60 = 86,400s */
  DAYS: Math.floor(DURATION.DAYS / 1000),
  /** 7 * 24 * 60 * 60  = 604,800s */
  WEEKS: Math.floor(DURATION.WEEKS / 1000),
};

export const FILESIZE = {
  /** 1KB */
  KB: 1024,
  /** 1MB */
  MB: 1024 * 1024,
  /** 1GB */
  GB: 1024 * 1024 * 1024,
};

export const TTL_DEFAULT = {
  /** 20 seconds */
  TYPING_MESSAGE: 20 * DURATION.SECONDS,
  /** 5 minutes */
  CALL_MESSAGE: 5 * 60 * DURATION.SECONDS,
  /** 14 days */
  CONTENT_MESSAGE: 14 * DURATION.DAYS,
  /** 30 days */
  CONFIG_MESSAGE: 30 * DURATION.DAYS,
};

export const SWARM_POLLING_TIMEOUT = {
  /** 5 seconds */
  ACTIVE: isTestIntegration() ? DURATION.SECONDS * 1 : DURATION.SECONDS * 5,
  /** 1 minute */
  MEDIUM_ACTIVE: isTestIntegration() ? DURATION.SECONDS * 1 : DURATION.SECONDS * 60,
  /** 2 minutes */
  INACTIVE: isTestIntegration() ? DURATION.SECONDS * 1 : DURATION.SECONDS * 120,
};

export const PROTOCOLS = {
  HTTP: 'http:',
  HTTPS: 'https:',
};

export const ZOOM_FACTOR = {
  STEP: 10,
  MIN: 50,
  MAX: 200,
  DEFAULT: 100,
};

// User Interface
export const CONVERSATION = {
  // Number of messages the media gallery loads per page, for each of its tabs
  DEFAULT_MEDIA_FETCH_COUNT: 50,
  DEFAULT_DOCUMENTS_FETCH_COUNT: 100,
  DEFAULT_MESSAGE_FETCH_COUNT: 30,
  MAX_MESSAGE_FETCH_COUNT: 1000,
  // Maximum voice message duration of 5 minutes
  // which equates to 1.97 MB
  MAX_VOICE_MESSAGE_DURATION: 300,
  MAX_CONVO_UNREAD_COUNT: 999,
  MAX_GLOBAL_UNREAD_COUNT: 99, // the global one does not look good with 4 digits (999+) so we have a smaller one for it
  /** NOTE some existing groups might not have joinedAtSeconds and we need a fallback value that is not falsy in order to poll and show up in the conversations list */
  LAST_JOINED_FALLBACK_TIMESTAMP: 1,
  MAX_MESSAGE_MAX_LINES_BEFORE_READ_MORE: 25,
  MAX_PINNED_CONVERSATIONS_STANDARD: 5,

  /**
   * When we need to shorten a display name, we do it to this length and add an ellipsis.
   * This is to avoid having a very long name in the UI, when the full name isn't needed.
   * 10 characters
   */
  MAX_SHORTENED_NAME_LENGTH: 10,
} as const;

/**
 * The file server and onion request max upload size is 10MB precisely.
 * 10MB is still ok, but one byte more is not.
 */
export const MAX_ATTACHMENT_FILESIZE_BYTES = 10 * 1000 * 1000;

export const VALIDATION = {
  CLOSED_GROUP_SIZE_LIMIT: 100,
};

export const DEFAULT_RECENT_REACTS = ['😂', '🥰', '😢', '😡', '😮', '😈'];
export const REACT_LIMIT = 6;

export const UPDATER_INTERVAL_MS = 10 * DURATION.MINUTES;

export const ONBOARDING_TIMES = {
  /** 15 seconds */
  RECOVERY_TIMEOUT: 15 * DURATION.SECONDS,
  /** 0.3 seconds */
  RECOVERY_FINISHING: 0.3 * DURATION.SECONDS,
  /** 0.2 seconds */
  RECOVERY_FINISHED: 0.2 * DURATION.SECONDS,
};

export const PASSWORD_LENGTH = {
  /**
   * 6 chars
   */
  MIN_PASSWORD_LEN: 6,
  /**
   * 256 chars
   */
  MAX_PASSWORD_LEN: 256,
};

export enum APP_URL {
  DONATE = 'https://getsession.org/donate',
  /** The page the Interfold announcement's Read More button opens. */
  INTERFOLD_ANNOUNCEMENT = 'https://getsession.org/blog/session-is-joining-the-interfold-ecosystem',
}
