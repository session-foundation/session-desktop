import type { BackupErrorReason } from '../node/backup';

/** Answers from the main process to the backup IPC calls. */
export type BackupExportResult =
  | { result: 'saved'; folder: string }
  | { result: 'wrong-password' | 'cancelled' }
  | { result: 'failed'; message: string; noSpace: boolean };

export type BackupChooseResult =
  | { result: 'ok'; folder: string; createdAt: string; appVersion: string }
  | { result: 'cancelled' }
  | { result: 'invalid'; reason: BackupErrorReason | 'unreadable' };

export type BackupRestoreResult =
  | { result: 'restarting' }
  | { result: 'wrong-password' | 'incomplete' | 'newer-version' | 'not-chosen' | 'has-account' }
  | { result: 'failed'; message: string };
