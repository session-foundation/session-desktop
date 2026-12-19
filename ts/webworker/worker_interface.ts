const WORKER_TIMEOUT = 60 * 1000; // one minute

class TimedOutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = this.constructor.name;
    if (typeof Error.captureStackTrace === 'function') {
      Error.captureStackTrace(this, this.constructor);
    } else {
      this.stack = new Error(message).stack;
    }
  }
}

export class WorkerInterface {
  private readonly timeout: number;
  private readonly _DEBUG: boolean;
  private _jobCounter: number;
  private readonly _jobs: Record<number, any>;
  private readonly _worker: Worker;
  private _workerError: Error | undefined;

  constructor(path: string, timeout = WORKER_TIMEOUT) {
    (process as any).dlopen = () => {
      throw new Error('Load native module is not safe');
    };

    this._worker = new Worker(path);
    this.timeout = timeout;
    this._jobs = Object.create(null);
    this._DEBUG = false;
    this._jobCounter = 0;

    this._worker.onmessage = e => {
      const [jobId, errorForDisplay, result] = e.data;

      const job = this._getJob(jobId);
      if (!job) {
        throw new Error(
          `Received worker reply to job ${jobId}, but did not have it in our registry!`
        );
      }

      const { resolve, reject, fnName } = job;

      if (errorForDisplay) {
        window?.log?.error(`Error received from worker job ${jobId} (${fnName}):`, errorForDisplay);
        // Note: don't wrap this with a prefix as we want to be able to show what was the error as is to the user in a toast.
        // If you want to add something, add it at the end.
        return reject(new Error(errorForDisplay));
      }

      return resolve(result);
    };

    this._worker.onerror = event => {
      // an error event is treated as fatal (e.g. the worker's native module could not be loaded).
      // Our workers catch their own errors in onmessage, so this should only fire when the worker
      // script itself fails. Remember it so that later calls fail right away, and reject the
      // pending jobs instead of letting each of them wait for the timeout.
      const cause = event?.message || 'unknown error';
      const error = new Error(`Worker ${path} failed: ${cause}`);
      this._workerError = error;
      try {
        this._worker.terminate?.();
      } catch {
        // nothing to do, the worker is already considered dead
      }
      this._logWorkerError(error);
      this._rejectAllJobs(error);
    };

    this._worker.onmessageerror = () => {
      // a message we cannot deserialize cannot be linked to a job, so fail all the pending ones.
      // The worker itself might still be alive, so we do not mark it as dead.
      const error = new Error(`Worker ${path} sent a message that could not be deserialized`);
      this._logWorkerError(error);
      this._rejectAllJobs(error);
    };
  }

  private _logWorkerError(error: Error) {
    try {
      window?.log?.error(error.message);
    } catch {
      // logging must never prevent the pending jobs from being rejected
    }
  }

  private _rejectAllJobs(error: Error) {
    for (const job of Object.values(this._jobs)) {
      // a job registered but not yet updated has no reject function
      job.reject?.(error);
    }
  }

  public async callWorker(fnName: string, ...args: any) {
    if (this._workerError) {
      throw this._workerError;
    }

    const jobId = this._makeJob(fnName);

    return new Promise((resolve, reject) => {
      this._worker.postMessage([jobId, fnName, ...args]);

      this._updateJob(jobId, {
        resolve,
        reject,
        args: this._DEBUG ? args : null,
      });

      setTimeout(() => {
        reject(new TimedOutError(`Worker job ${jobId} (${fnName}) timed out`));
      }, this.timeout);
    });
  }

  private _makeJob(fnName: string): number {
    this._jobCounter += 1;
    const id = this._jobCounter;

    if (this._DEBUG) {
      window.log.info(`Worker job ${id} (${fnName}) started`);
    }
    this._jobs[id] = {
      fnName,
      start: Date.now(),
    };

    return id;
  }

  private _updateJob(id: number, data: any) {
    const { resolve, reject } = data;
    const { fnName, start } = this._jobs[id];

    this._jobs[id] = {
      ...this._jobs[id],
      ...data,
      resolve: (value: any) => {
        this._removeJob(id);
        const end = Date.now();
        if (this._DEBUG) {
          window.log.info(`Worker job ${id} (${fnName}) succeeded in ${end - start}ms`);
        }
        return resolve(value);
      },
      reject: (error: any) => {
        this._removeJob(id);
        const end = Date.now();
        window.log.debug(
          `Worker job ${id} (${fnName}) failed in ${end - start}ms with ${error.message}`
        );
        return reject(error);
      },
    };
  }

  private _removeJob(id: number) {
    if (this._DEBUG) {
      this._jobs[id].complete = true;
      return this._jobs[id];
    }
    const job = this._jobs[id];
    delete this._jobs[id];
    return job;
  }

  private _getJob(id: number) {
    return this._jobs[id];
  }
}
