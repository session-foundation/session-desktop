import chai from 'chai';

import {
  limitToFetch,
  nextLimit,
  takePage,
} from '../../../../../components/conversation/media-gallery/mediaGalleryPagination';

const { expect } = chai;

describe('mediaGalleryPagination', () => {
  describe('limitToFetch', () => {
    it('asks for one message more than the page', () => {
      expect(limitToFetch(50)).to.equal(51);
      expect(limitToFetch(150)).to.equal(151);
    });
  });

  describe('takePage', () => {
    const rows = (count: number) => Array.from({ length: count }, (_, index) => index);

    it('reports no older messages when the fetch returned less than the page', () => {
      expect(takePage(rows(12), 50)).to.deep.equal({ rows: rows(12), hasMore: false });
    });

    it('reports no older messages when the fetch returned exactly the page', () => {
      expect(takePage(rows(50), 50)).to.deep.equal({ rows: rows(50), hasMore: false });
    });

    it('drops the extra message and reports older messages when the fetch returned more than the page', () => {
      const page = takePage(rows(51), 50);

      expect(page.hasMore).to.equal(true);
      expect(page.rows).to.have.length(50);
      expect(page.rows[0], 'keeps the newest message').to.equal(0);
      expect(page.rows[49], 'the extra message is the oldest one').to.equal(49);
    });

    it('handles a conversation without any message', () => {
      expect(takePage([], 50)).to.deep.equal({ rows: [], hasMore: false });
    });

    it('does not modify the fetched rows', () => {
      const fetched = rows(51);

      takePage(fetched, 50);

      expect(fetched).to.have.length(51);
    });
  });

  describe('nextLimit', () => {
    it('adds a page when the last fetch used the current limit and found older messages', () => {
      expect(nextLimit({ requested: 50, loaded: 50, hasMore: true, pageSize: 50 })).to.equal(100);
      expect(nextLimit({ requested: 300, loaded: 300, hasMore: true, pageSize: 100 })).to.equal(
        400
      );
    });

    it('does not grow when there is no older message', () => {
      expect(nextLimit({ requested: 50, loaded: 50, hasMore: false, pageSize: 50 })).to.equal(50);
    });

    it('does not grow before the first fetch completed', () => {
      expect(nextLimit({ requested: 50, loaded: 0, hasMore: false, pageSize: 50 })).to.equal(50);
    });

    it('does not grow while the fetch of the current limit is running', () => {
      // the previous page reported older messages, and the next one was requested but is not loaded yet
      expect(nextLimit({ requested: 100, loaded: 50, hasMore: true, pageSize: 50 })).to.equal(100);
    });

    it('asks for a single page when the end is reached several times in a row', () => {
      const loaded = 50;
      let requested = 50;

      for (let i = 0; i < 5; i++) {
        requested = nextLimit({ requested, loaded, hasMore: true, pageSize: 50 });
      }

      expect(requested).to.equal(100);
    });

    it('goes through every page of a long conversation, one fetch at a time', () => {
      const pageSize = 50;
      const messagesInConversation = 230;
      const requestedLimits: Array<number> = [];
      let requested = pageSize;
      let loaded = 0;
      let hasMore = false;

      // each round is a fetch that completes, followed by the end of the list being reached
      for (let round = 0; round < 10; round++) {
        requestedLimits.push(requested);
        const page = takePage(
          Array.from({ length: Math.min(limitToFetch(requested), messagesInConversation) }),
          requested
        );
        loaded = requested;
        hasMore = page.hasMore;

        const next = nextLimit({ requested, loaded, hasMore, pageSize });
        if (next === requested) {
          break;
        }
        requested = next;
      }

      expect(requestedLimits).to.deep.equal([50, 100, 150, 200, 250]);
      expect(hasMore, 'the last fetch covers the whole conversation').to.equal(false);
    });
  });
});
