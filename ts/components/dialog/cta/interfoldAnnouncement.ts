import { Data } from '../../../data/data';
import { SettingsKey } from '../../../data/settings-key';
import { DURATION } from '../../../session/constants';
import { Storage } from '../../../util/storage';

/**
 * When the Interfold announcement may show. Every rule about its timing reads from here.
 */
export const interfoldAnnouncementSchedule = {
  /** The app must have been installed for longer than this before the announcement shows. */
  minInstallAgeMs: 7 * DURATION.DAYS,

  /** The announcement never shows at or after this time, 2027-01-16 00:00:00 UTC. */
  endsAtMs: Date.UTC(2027, 0, 16),
};

/**
 * Returns whether the Interfold announcement is due. `installedAtMs` is null when the install date is
 * unknown, and the announcement then waits rather than guessing.
 */
export function isInterfoldAnnouncementDue({
  nowMs,
  installedAtMs,
  shown,
}: {
  nowMs: number;
  installedAtMs: number | null;
  shown: boolean;
}): boolean {
  if (shown || !installedAtMs || nowMs >= interfoldAnnouncementSchedule.endsAtMs) {
    return false;
  }
  return nowMs - installedAtMs > interfoldAnnouncementSchedule.minInstallAgeMs;
}

/**
 * Shows the Interfold announcement through `show` if it is due and `reserve` allows it to open, and
 * returns whether it did.
 *
 * The install date is the creation time of the database file, the same source the donate CTA uses.
 * `reserve` is asked once the announcement is known to be due, and the announcement is recorded as shown
 * only if `reserve` returns true, so an announcement that gives way to another prompt is offered again on
 * a later start. The record is written before `show` runs, so it counts as shown however it is
 * dismissed, and a failure to record it means it is not shown rather than shown again on the next start.
 */
export async function showInterfoldAnnouncementIfDue({
  reserve,
  show,
}: {
  reserve: () => boolean;
  show: () => void;
}): Promise<boolean> {
  if (Storage.get(SettingsKey.interfoldAnnouncementShown)) {
    return false;
  }

  const due = isInterfoldAnnouncementDue({
    nowMs: Date.now(),
    installedAtMs: await Data.getDBCreationTimestampMs(),
    shown: false,
  });
  if (!due || !reserve()) {
    return false;
  }

  await Storage.put(SettingsKey.interfoldAnnouncementShown, true);
  show();
  return true;
}

/**
 * Forgets that the Interfold announcement was shown, so the next app start evaluates it again. This is
 * for testing only.
 */
export async function resetInterfoldAnnouncement() {
  await Storage.remove(SettingsKey.interfoldAnnouncementShown);
}
