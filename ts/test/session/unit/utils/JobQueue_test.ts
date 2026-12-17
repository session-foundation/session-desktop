import chai, { expect } from 'chai';
import { v4 as uuid } from 'uuid';
import chaiAsPromised from 'chai-as-promised';

import { JobQueue } from '../../../../session/utils/JobQueue';
import { TestUtils } from '../../../test-utils';

chai.use(chaiAsPromised as any);

const { assert } = chai;

describe('JobQueue', () => {
  describe('has', () => {
    it('should return the correct value', async () => {
      const queue = new JobQueue();
      const id = 'jobId';

      expect(queue.has(id)).to.be.eq(false);
      const promise = queue.addWithId(id, async () => TestUtils.timeout(30));
      expect(queue.has(id)).to.be.eq(true);
      await promise;
      expect(queue.has(id)).to.be.eq(false);
    });
  });

  describe('addWithId', () => {
    it('should run the jobs concurrently', async () => {
      const input = [
        [10, 10],
        [20, 8],
        [30, 2],
      ];
      const queue = new JobQueue();
      const events: Array<string> = [];
      const mapper = async ([value, ms]: Array<number>): Promise<number> =>
        queue.addWithId(uuid(), async () => {
          events.push(`start ${value}`);
          await TestUtils.timeout(ms);
          events.push(`end ${value}`);

          return value;
        });

      await assert.eventually.deepEqual(Promise.all(input.map(mapper)), [10, 20, 30]);
      // A job only starts once the previous one is done. The shortest job is added last, so it
      // would end first if the jobs overlapped. Measuring the total duration instead is unreliable:
      // a timer can fire a millisecond early.
      assert.deepEqual(events, ['start 10', 'end 10', 'start 20', 'end 20', 'start 30', 'end 30']);
    });

    it('should return the result of the job', async () => {
      const queue = new JobQueue();
      const success = queue.addWithId(uuid(), async () => {
        await TestUtils.timeout(10);

        return 'success';
      });
      const failure = queue.addWithId(uuid(), async () => {
        await TestUtils.timeout(10);
        throw new Error('failed');
      });

      await assert.eventually.equal(success, 'success');
      await assert.isRejected(failure, /failed/);
    });

    it('should handle sync and async tasks', async () => {
      const queue = new JobQueue();
      const first = queue.addWithId(uuid(), () => 'first');
      const second = queue.addWithId(uuid(), async () => {
        await TestUtils.timeout(10);

        return 'second';
      });
      const third = queue.addWithId(uuid(), () => 'third');

      await assert.eventually.deepEqual(Promise.all([first, second, third]), [
        'first',
        'second',
        'third',
      ]);
    });

    it('should return the previous job if same id was passed', async () => {
      const queue = new JobQueue();
      const id = uuid();
      const job = async () => {
        await TestUtils.timeout(10);

        return 'job1';
      };

      const promise = queue.addWithId(id, job);
      const otherPromise = queue.addWithId(id, () => 'job2');
      await assert.eventually.equal(promise, 'job1');
      await assert.eventually.equal(otherPromise, 'job1');
    });

    it('should remove completed jobs', async () => {
      const queue = new JobQueue();
      const id = uuid();

      const successfullJob = queue.addWithId(id, async () => TestUtils.timeout(10));
      expect(queue.has(id)).to.be.eq(true);
      await successfullJob;
      expect(queue.has(id)).to.be.eq(false);

      const failJob = queue.addWithId(id, async () => {
        await TestUtils.timeout(10);
        throw new Error('failed');
      });
      expect(queue.has(id)).to.be.eq(true);
      await assert.isRejected(failJob, /failed/);
      expect(queue.has(id)).to.be.eq(false);
    });
  });
});
