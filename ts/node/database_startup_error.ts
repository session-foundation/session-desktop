import { app, clipboard, dialog } from 'electron';
import os from 'node:os';

import { tr } from '../localization/localeTools';
import type { TokenSimpleNoArgs } from '../localization/generated/locales';
import { redactAll } from '../util/privacy';

/** Native dialogs take plain text: line breaks for `<br/>`, every other tag dropped. */
function trPlain(token: TokenSimpleNoArgs) {
  return tr(token)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '');
}

export type DatabaseStartupChoice = 'retry' | 'clear' | 'quit';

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

/**
 * Tells the user the database can't be opened, and asks what to do, as the mobile clients do:
 * Retry where trying again can help, Clear Device behind a confirmation that says what is lost, or
 * copy the error for a bug report and quit. Cancelling the confirmation comes back here.
 */
export async function askAfterDatabaseStartupError({
  error,
  canRetry,
}: {
  error: Error;
  canRetry: boolean;
}): Promise<DatabaseStartupChoice> {
  // The reason on screen, the stack only in what is copied for a bug report.
  const reason = redactAll(error.message);
  const report = redactAll(error.stack || error.message);
  const choices: Array<{ choice: DatabaseStartupChoice | 'copy'; label: string }> = [
    ...(canRetry ? [{ choice: 'retry' as const, label: trPlain('retry') }] : []),
    { choice: 'copy', label: trPlain('errorCopyAndQuit') },
    { choice: 'clear', label: trPlain('clearDevice') },
  ];

  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const { response } = await dialog.showMessageBox({
      type: 'error',
      message: trPlain('errorDatabase'),
      detail: `${trPlain('shareExtensionDatabaseError')}\n\n${reason}`,
      buttons: choices.map(c => c.label),
      defaultId: 0,
      cancelId: choices.findIndex(c => c.choice === 'copy'),
      noLink: true,
    });
    const { choice } = choices[response] ?? { choice: 'copy' };

    if (choice === 'copy') {
      clipboard.writeText(
        `Database startup error:\n\n${report}\n\n` +
          `App Version: ${app.getVersion()}\n` +
          `OS: ${os.platform()}`
      );
      return 'quit';
    }
    // eslint-disable-next-line no-await-in-loop
    if (choice === 'clear' && !(await confirmClearDevice())) {
      continue;
    }
    return choice;
  }
}
