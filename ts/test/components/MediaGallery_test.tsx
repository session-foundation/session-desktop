/* eslint-disable import/no-extraneous-dependencies */
import { act, fireEvent } from '@testing-library/react';
import { expect } from 'chai';
import { useCallback, useState } from 'react';
import Sinon from 'sinon';

import { MediaGallery } from '../../components/conversation/media-gallery/MediaGallery';
import { TestUtils } from '../test-utils';
import { findAllByRole, renderComponent, within } from './renderComponent';

type ObserverCallback = (entries: Array<Partial<IntersectionObserverEntry>>, observer: any) => void;

/**
 * jsdom has no IntersectionObserver. This one records what is observed and lets a test decide
 * when the observed elements become visible.
 */
class FakeIntersectionObserver {
  public static instances: Array<FakeIntersectionObserver> = [];
  public readonly root = null;
  public readonly rootMargin = '0px';
  public readonly thresholds = [0];
  private readonly elements = new Set<Element>();

  constructor(private readonly callback: ObserverCallback) {
    FakeIntersectionObserver.instances.push(this);
  }

  public observe(element: Element) {
    this.elements.add(element);
  }

  public unobserve(element: Element) {
    this.elements.delete(element);
  }

  public disconnect() {
    this.elements.clear();
  }

  public takeRecords() {
    return [];
  }

  public setVisible(isIntersecting: boolean) {
    const entries = [...this.elements].map(target => ({
      target,
      isIntersecting,
      intersectionRatio: isIntersecting ? 1 : 0,
    }));
    if (entries.length) {
      this.callback(entries, this);
    }
  }

  public static observedCount() {
    return FakeIntersectionObserver.instances.reduce(
      (count, observer) => count + observer.elements.size,
      0
    );
  }
}

/** Makes every observed element visible or hidden, like a scroll would. */
function setEndOfListVisible(isVisible: boolean) {
  act(() => {
    FakeIntersectionObserver.instances.forEach(observer => observer.setVisible(isVisible));
  });
}

const sentinelTestId = 'media-gallery-load-more';

describe('MediaGallery', () => {
  // the library reads the global one, and jsdom-global only copies the window properties that exist at startup
  const originalWindowObserver = window.IntersectionObserver;
  const originalGlobalObserver = globalThis.IntersectionObserver;
  let onLoadMoreMedia: Sinon.SinonSpy;
  let onLoadMoreDocuments: Sinon.SinonSpy;

  beforeEach(() => {
    TestUtils.stubWindowLog();
    FakeIntersectionObserver.instances = [];
    window.IntersectionObserver = FakeIntersectionObserver as any;
    globalThis.IntersectionObserver = FakeIntersectionObserver as any;
    onLoadMoreMedia = Sinon.spy();
    onLoadMoreDocuments = Sinon.spy();
  });

  afterEach(() => {
    window.IntersectionObserver = originalWindowObserver;
    globalThis.IntersectionObserver = originalGlobalObserver;
    Sinon.restore();
  });

  const renderGallery = (hasMore: { hasMoreMedia: boolean; hasMoreDocuments: boolean }) =>
    renderComponent(
      <MediaGallery
        media={[]}
        documents={[]}
        onLoadMoreMedia={onLoadMoreMedia}
        onLoadMoreDocuments={onLoadMoreDocuments}
        {...hasMore}
      />
    );

  const selectTab = (result: ReturnType<typeof renderGallery>, tab: 'media' | 'documents') => {
    const [mediaTab, documentsTab] = findAllByRole(result, 'tab');
    fireEvent.click(tab === 'media' ? mediaTab : documentsTab);
  };

  const querySentinel = (result: ReturnType<typeof renderGallery>) =>
    within(result.container).queryByTestId(sentinelTestId);

  it('renders no sentinel and observes nothing when there is nothing older to load', () => {
    const result = renderGallery({ hasMoreMedia: false, hasMoreDocuments: false });

    expect(querySentinel(result)).to.equal(null);
    expect(FakeIntersectionObserver.observedCount()).to.equal(0);

    selectTab(result, 'documents');

    expect(querySentinel(result)).to.equal(null);
    expect(FakeIntersectionObserver.observedCount()).to.equal(0);

    result.unmount();
  });

  it('renders a sentinel at the end of the media tab when older media exist', () => {
    const result = renderGallery({ hasMoreMedia: true, hasMoreDocuments: false });

    expect(querySentinel(result)).to.not.equal(null);
    expect(FakeIntersectionObserver.observedCount()).to.equal(1);

    result.unmount();
  });

  it('does not ask for more until the end of the list is visible', () => {
    const result = renderGallery({ hasMoreMedia: true, hasMoreDocuments: true });

    expect(onLoadMoreMedia.callCount).to.equal(0);

    setEndOfListVisible(false);

    expect(onLoadMoreMedia.callCount).to.equal(0);
    expect(onLoadMoreDocuments.callCount).to.equal(0);

    result.unmount();
  });

  it('asks for more media once when the end of the media tab becomes visible', () => {
    const result = renderGallery({ hasMoreMedia: true, hasMoreDocuments: true });

    setEndOfListVisible(true);

    expect(onLoadMoreMedia.callCount).to.equal(1);
    expect(onLoadMoreDocuments.callCount, 'the documents tab is not shown').to.equal(0);

    // the observer reporting the same state again must not ask twice
    setEndOfListVisible(true);

    expect(onLoadMoreMedia.callCount).to.equal(1);

    result.unmount();
  });

  it('asks again each time the end of the list comes back into view', () => {
    const result = renderGallery({ hasMoreMedia: true, hasMoreDocuments: false });

    setEndOfListVisible(true);
    setEndOfListVisible(false);
    setEndOfListVisible(true);

    expect(onLoadMoreMedia.callCount).to.equal(2);

    result.unmount();
  });

  it('asks for more documents, and not media, from the documents tab', () => {
    const result = renderGallery({ hasMoreMedia: true, hasMoreDocuments: true });

    selectTab(result, 'documents');
    setEndOfListVisible(true);

    expect(onLoadMoreDocuments.callCount).to.equal(1);
    expect(onLoadMoreMedia.callCount).to.equal(0);

    result.unmount();
  });

  it('follows each tab own state: no sentinel on a tab that has nothing older', () => {
    const result = renderGallery({ hasMoreMedia: false, hasMoreDocuments: true });

    expect(querySentinel(result), 'media tab').to.equal(null);

    selectTab(result, 'documents');

    expect(querySentinel(result), 'documents tab').to.not.equal(null);

    selectTab(result, 'media');

    expect(querySentinel(result), 'back on the media tab').to.equal(null);
    expect(FakeIntersectionObserver.observedCount()).to.equal(0);

    result.unmount();
  });

  it('does not carry the visible state of a tab over to the other one', () => {
    const result = renderGallery({ hasMoreMedia: true, hasMoreDocuments: true });

    setEndOfListVisible(true);
    expect(onLoadMoreMedia.callCount).to.equal(1);

    // the documents list starts above the fold: its own sentinel has not been seen yet
    selectTab(result, 'documents');

    expect(onLoadMoreDocuments.callCount).to.equal(0);
    expect(FakeIntersectionObserver.observedCount(), 'only the documents sentinel').to.equal(1);

    result.unmount();
  });

  it('stops observing when it is unmounted', () => {
    const result = renderGallery({ hasMoreMedia: true, hasMoreDocuments: false });
    expect(FakeIntersectionObserver.observedCount()).to.equal(1);

    result.unmount();

    expect(FakeIntersectionObserver.observedCount()).to.equal(0);
  });

  describe('with a parent that loads a page per request', () => {
    /**
     * Stands in for the right panel: every request loads one page, which gives `onLoadMoreMedia`
     * a new identity like a completed fetch does there.
     */
    const PagedGallery = ({ pages, onPage }: { pages: number; onPage: (page: number) => void }) => {
      const [loadedPages, setLoadedPages] = useState(1);
      const loadMore = useCallback(() => {
        onPage(loadedPages + 1);
        setLoadedPages(loadedPages + 1);
      }, [loadedPages, onPage]);

      return (
        <MediaGallery
          media={[]}
          documents={[]}
          hasMoreMedia={loadedPages < pages}
          hasMoreDocuments={false}
          onLoadMoreMedia={loadMore}
          onLoadMoreDocuments={onLoadMoreDocuments}
        />
      );
    };

    it('keeps loading while the end of the list stays visible, then stops at the last page', () => {
      const onPage = Sinon.spy();
      const result = renderComponent(<PagedGallery pages={4} onPage={onPage} />);

      // the pages are too short to push the sentinel out of view: the observer fires only once
      setEndOfListVisible(true);

      expect(onPage.args.map(([page]) => page)).to.deep.equal([2, 3, 4]);
      expect(querySentinel(result), 'nothing older after the last page').to.equal(null);
      expect(FakeIntersectionObserver.observedCount()).to.equal(0);

      result.unmount();
    });

    it('loads a single page when that page pushes the end of the list out of view', () => {
      const onPage = Sinon.spy((_page: number) => {
        // the new items make the list longer than the panel
        FakeIntersectionObserver.instances.forEach(observer => observer.setVisible(false));
      });
      const result = renderComponent(<PagedGallery pages={4} onPage={onPage} />);

      setEndOfListVisible(true);

      expect(onPage.args.map(([page]) => page)).to.deep.equal([2]);
      expect(querySentinel(result), 'older pages are still there to load').to.not.equal(null);

      // scrolling to the new end of the list loads the following page
      setEndOfListVisible(true);

      expect(onPage.args.map(([page]) => page)).to.deep.equal([2, 3]);

      result.unmount();
    });
  });
});
