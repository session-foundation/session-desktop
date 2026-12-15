/* eslint-disable no-await-in-loop */
import { isNumber, toNumber } from 'lodash';
import { runners } from '../JobRunner';
import {
  AddJobCheckReturn,
  PersistedJob,
  RunJobResult,
  type UpdateProRevocationListPersistedData,
} from '../PersistedJob';
import ProBackendAPI from '../../../apis/pro_backend_api/ProBackendAPI';
import { DURATION } from '../../../constants';
import { getFeatureFlag } from '../../../../state/ducks/types/releasedFeaturesReduxTypes';
import { ProRevocationCache } from '../../../revocation_list/pro_revocation_list';
import { stringify } from '../../../../types/sqlSharedTypes';
import {
  persistProConfigWrite,
  proBackendDataActions,
} from '../../../../state/ducks/proBackendData';
import { refreshProAccess } from '../../../../state/ducks/proAccess';
import {
  getCachedUserConfig,
  UserConfigWrapperActions,
} from '../../../../webworker/workers/browser/libsession/libsession_worker_userconfig_interface';
import { ConvoHub } from '../../../conversations';
import { uuidV4 } from '../../../../util/uuid';
import { SettingsKey } from '../../../../data/settings-key';
import { Storage } from '../../../../util/storage';

/**
 * Start with null, that means we need to check the nextRunAtMs from the DB
 */
let nextRunAtMs: number | null = null;

async function updateNextRunAtMs(newNextRunAtMs: number) {
  if (newNextRunAtMs !== nextRunAtMs) {
    await Storage.put(SettingsKey.proRevocationListNextRunAtMs, newNextRunAtMs);
    nextRunAtMs = newNextRunAtMs;
  }
}

/**
 * Refresh the value from the DB if needed, otherwise returns the already cached value
 */
async function refreshNextRunAtMsIfNeeded() {
  const now = Date.now();
  // if nextRunAtMs isn't cached yet, fetch it from the DB or init it
  if (nextRunAtMs === null) {
    const nextRunAtMsFromDb = Storage.get(SettingsKey.proRevocationListNextRunAtMs);
    if (!nextRunAtMsFromDb || !isNumber(nextRunAtMsFromDb)) {
      // if the nextRunAtMs is unset, we want the job to run so consider that now is the time to run the job
      await Storage.put(SettingsKey.proRevocationListNextRunAtMs, now);
      nextRunAtMs = now;
    } else {
      nextRunAtMs = toNumber(nextRunAtMsFromDb);
    }
  }

  return nextRunAtMs;
}

class UpdateProRevocationListJob extends PersistedJob<UpdateProRevocationListPersistedData> {
  constructor({
    identifier,
    nextAttemptTimestamp,
    maxAttempts,
    currentRetry,
  }: Partial<
    Pick<
      UpdateProRevocationListPersistedData,
      'identifier' | 'nextAttemptTimestamp' | 'currentRetry' | 'maxAttempts'
    >
  >) {
    super({
      jobType: 'UpdateProRevocationListJobType',
      identifier: identifier ?? uuidV4(),
      delayBetweenRetries: 15 * DURATION.SECONDS,
      maxAttempts: isNumber(maxAttempts) ? maxAttempts : 2,
      currentRetry: isNumber(currentRetry) ? currentRetry : 0,
      nextAttemptTimestamp: nextAttemptTimestamp || Date.now(),
    });
  }

  public async run(): Promise<RunJobResult> {
    const start = Date.now();

    try {
      window.log.debug(`UpdateProRevocationListJob run() started`);

      const ticketFromDb = ProRevocationCache.getTicket();
      const response = await ProBackendAPI.getRevocationList({
        ticket: ticketFromDb,
      });

      if (getFeatureFlag('debugServerRequests')) {
        window.log.info(
          `[updateProRevocationList] response from server: ${JSON.stringify(response)}`
        );
      }

      if (!response || response.status !== 'ok') {
        window.log.debug(`UpdateProRevocationListJob run() failed: ${JSON.stringify(response)}`);
        window.log.warn(`UpdateProRevocationListJob run() failed. Will retry soon if possible`);
        return RunJobResult.RetryJobIfPossible;
      }

      // libsession already resolved the backend's retry-after into an absolute unix instant (ms),
      // clamped to now; we just persist it as the next run time — no arithmetic here.
      const { retryAtMs } = response;

      window.log.debug(
        `UpdateProRevocationListJob: next revocation refresh at retryAtMs: ${retryAtMs}`
      );
      await updateNextRunAtMs(retryAtMs);

      if (response.ticket <= ticketFromDb) {
        window.log.debug(
          `UpdateProRevocationListJob: no new revocations from our existing ticket #${ticketFromDb}`
        );

        return RunJobResult.Success;
      }
      const newTicket = response.ticket;
      const newItems = response.items;

      window.log.debug(
        `UpdateProRevocationListJob: new revocations from ticket #${ticketFromDb}: to #${newTicket}. items: ${stringify(response.items)}`
      );

      // Note: we only want to update the lastRunAt once we have successfully fetched the new revocations
      await ProRevocationCache.setTicket(newTicket);
      await ProRevocationCache.setListItems(newItems);

      // A revocation can invalidate our own proof without anything else moving, so the rendered ACCESS
      // value has to be recomputed here. The enforcement paths read the list directly and are already
      // correct at this point; this is only the mirror catching up.
      refreshProAccess();

      window.log.info(
        `UpdateProRevocationListJob: new revocations from ticket #${ticketFromDb}: to #${newTicket}. itemsCount: ${response.items.length}`
      );

      const ourProConfig = getCachedUserConfig().proConfig;

      if (
        // With Pro off this device leaves our own Pro config to the devices that have it on
        getFeatureFlag('proAvailable') &&
        ourProConfig &&
        ourProConfig.proProof.revocationTagB64 &&
        // `ProRevocationCache.setListItems` above updated the cache, so we can use it here
        ProRevocationCache.isB64HashEffectivelyRevoked(ourProConfig.proProof.revocationTagB64)
      ) {
        // Our own proof is revoked: clear it directly. The renewal loop won't do this for us —
        // renewal_target treats a still-unexpired proof as "not due", so a revoked-but-unexpired
        // proof would otherwise linger in config (and stay attachable, §6.1) until natural expiry.
        //
        // The status fetch is immediate: what the account is now cannot be known locally — the access
        // expiry is still the old, future one — and a fetch from before this revocation cannot have
        // observed it, which is the assumption the routine floor rests on. It also ends the acquire
        // loop, which libsession runs while the access expiry is still ahead of now.
        window.log.info(
          `UpdateProRevocationListJob: our current revocation tag is revoked. Clearing our pro proof.`
        );
        await UserConfigWrapperActions.removeProConfig();
        await persistProConfigWrite();
        window.inboxStore?.dispatch(
          proBackendDataActions.refreshGetProStatusFromProBackend({ immediate: true }) as any
        );
      }
      // find all the conversations that have a revoked revocation tag and trigger a UI refresh on them
      const convos = ConvoHub.use().getConversations();
      convos.forEach(m => {
        const proDetails = m.dbContactProDetails();
        if (!proDetails?.proRevocationTagB64) {
          return;
        }
        const revoked = ProRevocationCache.isB64HashEffectivelyRevoked(
          proDetails.proRevocationTagB64
        );

        if (revoked) {
          window.log.debug(
            `UpdateProRevocationListJob: found an effectively revoked revocation tag for convo ${m.idForLogging()}. Triggering UI refresh.`
          );
          m.triggerUIRefresh();
        }
      });

      return RunJobResult.Success;
    } catch (e) {
      window.log.warn('UpdateProRevocationListJob run() failed with', e.message);
      return RunJobResult.RetryJobIfPossible;
    } finally {
      window.log.debug(`UpdateProRevocationListPersistedData run() took ${Date.now() - start}ms`);
    }
  }

  public serializeJob(): UpdateProRevocationListPersistedData {
    const fromParent = super.serializeBase();
    return fromParent;
  }

  public addJobCheck(jobs: Array<UpdateProRevocationListPersistedData>): AddJobCheckReturn {
    return this.addJobCheckSameTypePresent(jobs);
  }

  public nonRunningJobsToRemove(_jobs: Array<UpdateProRevocationListPersistedData>) {
    return [];
  }

  public getJobTimeoutMs(): number {
    return 20 * DURATION.SECONDS;
  }
}

async function queueNewJobIfNeeded() {
  const now = Date.now();
  const refreshedNextRunAtMs = await refreshNextRunAtMsIfNeeded();

  window.log.debug(
    `UpdateProRevocationListJob: now: ${now}, refreshedNextRunAtMs: ${refreshedNextRunAtMs}, `
  );

  const shouldJobRun = refreshedNextRunAtMs <= now;
  if (!shouldJobRun) {
    window.log.debug(
      `NOT Scheduling UpdateProRevocationListJob: as refreshedNextRunAtMs: ${refreshedNextRunAtMs} and now: ${now}`
    );
    return;
  }
  const postponedSeconds = 20;
  window.log.debug(
    `Scheduling UpdateProRevocationListJob in ${postponedSeconds}s. refreshedNextRunAtMs: ${refreshedNextRunAtMs} and now: ${now}`
  );
  await runners.updateProRevocationListRunner.addJob(
    new UpdateProRevocationListJob({
      nextAttemptTimestamp: Date.now() + postponedSeconds * DURATION.SECONDS,
    })
  );
}

/**
 * Backdate the next-run instant so the startup gate below decides, on its own terms, to poll now.
 *
 * The gate is left exactly as it is: this changes what it reads, not what it does, so a spec that relies
 * on a poll is still exercising the path that ships. Bypassing the gate with a direct fetch would let the
 * spec pass while the real polling path was broken.
 *
 * One-shot. The poll it releases stores a fresh `retry_in` from the backend — 24h against the QA
 * backend — so the next launch is gated again unless the variable is still set.
 */
async function backdateNextRunIfForced() {
  if (!getFeatureFlag('forceProRevocationRefresh')) {
    return;
  }
  window.log.info(
    'UpdateProRevocationListJob: SESSION_FORCE_PRO_REVOCATION_REFRESH is set; backdating the next-run instant so the startup gate polls now.'
  );
  await updateNextRunAtMs(Date.now() - 1);
}

/**
 * Runs the UpdateProRevocationListJob once at startup, outside the job runner, and resolves when it ends.
 * Note: this is only run if the nextRunAtMs is unset or is already passed.
 */
async function runOnStartup() {
  try {
    await backdateNextRunIfForced();
    const now = Date.now();
    const refreshedNextRunAtMs = await refreshNextRunAtMsIfNeeded();

    window.log.debug(
      `UpdateProRevocationListJob.runOnStartup(): now: ${now}, refreshedNextRunAtMs: ${refreshedNextRunAtMs}, `
    );
    const shouldJobRun = refreshedNextRunAtMs <= now;
    if (!shouldJobRun) {
      window.log.info(
        'UpdateProRevocationListJob.runOnStartup(): not running job as it is not due yet'
      );
      return;
    }

    const job = new UpdateProRevocationListJob({ nextAttemptTimestamp: Date.now() });
    await job.run();
  } catch (e) {
    window.log.warn('UpdateProRevocationListJob runOnStartup failed with', e.message);
  }
}

export const UpdateProRevocationList = {
  UpdateProRevocationListJob,
  queueNewJobIfNeeded,
  runOnStartup,
};
