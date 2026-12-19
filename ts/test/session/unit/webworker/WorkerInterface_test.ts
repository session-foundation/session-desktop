import { assert } from 'chai';
import Sinon from 'sinon';

import { WorkerInterface } from '../../../../webworker/worker_interface';

// captured before Sinon fakes the timers, so we can let pending promise callbacks run
const realSetImmediate = setImmediate;

type Settled =
  | { status: 'fulfilled'; value: unknown }
  | { status: 'rejected'; reason: any }
  | { status: 'pending' };

/**
 * Returns how `p` has settled once the pending promise callbacks have run, without advancing the
 * (fake) clock. A job still waiting for its timeout is reported as 'pending'.
 */
async function settledState(p: Promise<unknown>): Promise<Settled> {
  return Promise.race([
    p.then(
      value => ({ status: 'fulfilled' as const, value }),
      reason => ({ status: 'rejected' as const, reason })
    ),
    new Promise<Settled>(resolve => {
      realSetImmediate(() => resolve({ status: 'pending' }));
    }),
  ]);
}

async function assertRejectedWith(p: Promise<unknown>, expected: RegExp) {
  const state = await settledState(p);
  assert.equal(
    state.status,
    'rejected',
    'the job should be rejected without waiting for a timeout'
  );
  assert.match((state as { reason: Error }).reason.message, expected);
}

class FakeWorker {
  public static last: FakeWorker;
  public posted: Array<Array<any>> = [];
  public terminated = false;
  public onmessage: ((e: any) => void) | undefined;
  public onerror: ((e: any) => void) | undefined;
  public onmessageerror: ((e: any) => void) | undefined;

  constructor(_path: string) {
    FakeWorker.last = this;
  }

  public postMessage(msg: Array<any>) {
    this.posted.push(msg);
  }

  public terminate() {
    this.terminated = true;
  }

  // like a real Worker, an event without a handler is simply dropped
  public emitError(event: any) {
    this.onerror?.(event);
  }

  public emitMessageError(event: any) {
    this.onmessageerror?.(event);
  }

  public reply(data: Array<any>) {
    this.onmessage?.({ data });
  }
}

describe('WorkerInterface', () => {
  const LONG_TIMEOUT = 60 * 1000;
  let clock: Sinon.SinonFakeTimers;
  let errorLog: Sinon.SinonStub;
  let originalWorker: any;
  let originalDlopen: any;
  let originalLog: any;

  beforeEach(() => {
    clock = Sinon.useFakeTimers();
    originalWorker = (globalThis as any).Worker;
    originalDlopen = (process as any).dlopen;
    originalLog = (globalThis as any).window?.log;
    (globalThis as any).Worker = FakeWorker;
    if (!(globalThis as any).window) {
      (globalThis as any).window = globalThis;
    }
    errorLog = Sinon.stub();
    (globalThis as any).window.log = { error: errorLog, debug: Sinon.stub(), info: Sinon.stub() };
  });

  afterEach(() => {
    clock.restore();
    (globalThis as any).Worker = originalWorker;
    (process as any).dlopen = originalDlopen;
    (globalThis as any).window.log = originalLog;
  });

  it('resolves a job when the worker replies', async () => {
    const wi = new WorkerInterface('/some/worker.js', LONG_TIMEOUT);
    const p = wi.callWorker('fn', 'arg');
    const [jobId, fnName, arg] = FakeWorker.last.posted[0];
    assert.equal(fnName, 'fn');
    assert.equal(arg, 'arg');
    FakeWorker.last.reply([jobId, null, 'result']);
    assert.deepEqual(await settledState(p), { status: 'fulfilled', value: 'result' });
  });

  it('rejects a pending job right away on worker error', async () => {
    const wi = new WorkerInterface('/some/worker.js', LONG_TIMEOUT);
    const p = wi.callWorker('fn');
    FakeWorker.last.emitError({ message: 'blocked by policy' });
    await assertRejectedWith(p, /\/some\/worker\.js failed: blocked by policy/);
    assert.isTrue(FakeWorker.last.terminated, 'the failed worker should be terminated');
  });

  it('rejects a pending job on an error event without a message', async () => {
    const wi = new WorkerInterface('/some/worker.js', LONG_TIMEOUT);
    const p = wi.callWorker('fn');
    FakeWorker.last.emitError({});
    await assertRejectedWith(p, /failed: unknown error/);
  });

  it('still rejects a pending job if terminating the worker throws', async () => {
    const wi = new WorkerInterface('/some/worker.js', LONG_TIMEOUT);
    const p = wi.callWorker('fn');
    FakeWorker.last.terminate = () => {
      throw new Error('terminate failed');
    };
    FakeWorker.last.emitError({ message: 'boom' });
    await assertRejectedWith(p, /failed: boom/);
  });

  it('rejects all pending jobs on a single worker error', async () => {
    const wi = new WorkerInterface('/some/worker.js', LONG_TIMEOUT);
    const ps = [wi.callWorker('a'), wi.callWorker('b'), wi.callWorker('c')];
    FakeWorker.last.emitError({ message: 'boom' });
    const states = await Promise.all(ps.map(settledState));
    assert.deepEqual(
      states.map(s => s.status),
      ['rejected', 'rejected', 'rejected']
    );
  });

  it('rejects new calls at once after a worker error, without posting', async () => {
    const wi = new WorkerInterface('/some/worker.js', LONG_TIMEOUT);
    FakeWorker.last.emitError({ message: 'boom' });
    await assertRejectedWith(wi.callWorker('fn'), /failed: boom/);
    assert.lengthOf(FakeWorker.last.posted, 0);
  });

  it('logs the worker identity and cause on error', async () => {
    const wi = new WorkerInterface('/some/worker.js', LONG_TIMEOUT);
    const p = settledState(wi.callWorker('fn'));
    FakeWorker.last.emitError({ message: 'boom' });
    await p;
    assert.isTrue(
      errorLog.calledWithMatch(/\/some\/worker\.js failed: boom/),
      'the worker failure should be logged'
    );
  });

  it('still rejects pending jobs if logging throws', async () => {
    const wi = new WorkerInterface('/some/worker.js', LONG_TIMEOUT);
    const p = wi.callWorker('fn');
    errorLog.throws(new Error('log broken'));
    FakeWorker.last.emitError({ message: 'boom' });
    await assertRejectedWith(p, /failed: boom/);
  });

  it('rejects pending jobs on messageerror but keeps the worker usable', async () => {
    const wi = new WorkerInterface('/some/worker.js', LONG_TIMEOUT);
    const p = wi.callWorker('fn');
    FakeWorker.last.emitMessageError({});
    await assertRejectedWith(p, /could not be deserialized/);
    assert.isTrue(
      errorLog.calledWithMatch(/\/some\/worker\.js sent a message/),
      'the messageerror should be logged'
    );

    const p2 = wi.callWorker('fn2');
    assert.lengthOf(FakeWorker.last.posted, 2);
    const [jobId] = FakeWorker.last.posted[1];
    FakeWorker.last.reply([jobId, null, 'ok']);
    assert.deepEqual(await settledState(p2), { status: 'fulfilled', value: 'ok' });
  });

  it('still times out a worker that never answers', async () => {
    const wi = new WorkerInterface('/some/worker.js', 1000);
    const p = wi.callWorker('fn');
    clock.tick(1001);
    await assertRejectedWith(p, /timed out/);
  });
});
