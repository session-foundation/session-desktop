import { app, dialog } from 'electron';
import os from 'node:os';

import { tr } from '../localization/localeTools';
import type { TokenSimpleNoArgs } from '../localization/generated/locales';
import { exportLogsToFile } from '../util/logger/main_process_logging';
import { LogLevel } from '../util/logger/shared';
import { redactAll } from '../util/privacy';

/**
 * Native dialogs take plain text: line breaks for `<br/>`, every other tag dropped. Not `tStripped`,
 * which drops `<br/>` too and runs the paragraphs of the database error together.
 */
function trPlain(token: TokenSimpleNoArgs) {
  return tr(token)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '');
}

export type DatabaseStartupChoice = 'retry' | 'password' | 'clear' | 'quit';

async function confirmClearDevice() {
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    message: trPlain('clearDevice'),
    detail: trPlain('databaseErrorClearDeviceWarning'),
    buttons: [trPlain('cancel'), trPlain('clear')],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  return response === 1;
}

/** What the renderer adds to an export, which there is none of yet: enough to read the report. */
function startupLogInfo() {
  const time = new Date().toISOString();
  return [
    `App Version: ${app.getVersion()}`,
    `OS: ${os.platform()} ${os.release()} ${os.arch()}`,
  ].map(msg => ({ level: LogLevel.Info, time, msg }));
}

/**
 * Tells the user the database can't be opened, and asks what to do, as the mobile clients do:
 * Retry where trying again can help, Export Logs for a bug report, Clear Device behind a
 * confirmation that says what is lost, or Quit. Exporting, or cancelling the confirmation, comes
 * back here.
 */
export async function askAfterDatabaseStartupError({
  error,
  canRetry,
  canEnterPassword,
}: {
  error: Error;
  canRetry: boolean;
  /** The database may be keyed by an app password the config has no record of. */
  canEnterPassword: boolean;
}): Promise<DatabaseStartupChoice> {
  // The full error goes to the logs (redacted as it is written), the reason on screen.
  console.error('Database startup error:', error.stack || error.message);
  const reason = redactAll(error.message);
  const choices: Array<{ choice: DatabaseStartupChoice | 'export'; label: string }> = [
    ...(canRetry ? [{ choice: 'retry' as const, label: trPlain('retry') }] : []),
    ...(canEnterPassword ? [{ choice: 'password' as const, label: trPlain('passwordEnter') }] : []),
    { choice: 'export', label: trPlain('helpReportABugExportLogs') },
    { choice: 'quit', label: trPlain('quit') },
    { choice: 'clear', label: trPlain('clearDevice') },
  ];

  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const { response } = await dialog.showMessageBox({
      type: 'error',
      message: trPlain('errorDatabase'),
      detail: `${trPlain('databaseErrorGeneric')}\n\n${reason}`,
      buttons: choices.map(c => c.label),
      defaultId: 0,
      cancelId: choices.findIndex(c => c.choice === 'quit'),
      noLink: true,
    });
    const { choice } = choices[response] ?? { choice: 'quit' };

    if (choice === 'export') {
      // eslint-disable-next-line no-await-in-loop
      await exportLogsToFile(startupLogInfo());
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    if (choice === 'clear' && !(await confirmClearDevice())) {
      continue;
    }
    return choice;
  }
}
