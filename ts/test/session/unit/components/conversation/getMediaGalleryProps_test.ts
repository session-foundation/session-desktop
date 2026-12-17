import chai from 'chai';
import Sinon from 'sinon';

import { getMediaGalleryProps } from '../../../../../components/conversation/media-gallery/getMediaGalleryProps';
import * as MessageAttachment from '../../../../../types/MessageAttachment';
import { TestUtils } from '../../../../test-utils';

const { expect } = chai;

const conversationId = '05123456789abcdef';

/** A message with one image per given name, newest messages have the highest index. */
function mediaMessage(index: number, images: Array<string> = ['image']) {
  return {
    id: `media-${index}`,
    source: 'sender',
    timestamp: 1000 + index,
    attachments: images.map(name => ({
      path: `${name}-${index}`,
      contentType: 'image/jpeg',
      thumbnail: { path: `thumbnail-${name}-${index}` },
    })),
  };
}

function documentMessage(index: number) {
  return {
    id: `document-${index}`,
    source: 'sender',
    timestamp: 2000 + index,
    attachments: [{ path: `file-${index}`, contentType: 'application/pdf', fileName: 'a.pdf' }],
  };
}

/** `count` messages ordered like the database returns them, newest first. */
function newestFirst<T>(count: number, make: (index: number) => T): Array<T> {
  return Array.from({ length: count }, (_, position) => make(count - position));
}

describe('getMediaGalleryProps', () => {
  let getMedia: Sinon.SinonStub;
  let getDocuments: Sinon.SinonStub;

  beforeEach(() => {
    getMedia = TestUtils.stubData('getMessagesWithVisualMediaAttachments').resolves([]);
    getDocuments = TestUtils.stubData('getMessagesWithFileAttachments').resolves([]);
    Sinon.stub(MessageAttachment, 'getAbsoluteAttachmentPath').callsFake(
      (relativePath?: string) => `/attachments/${relativePath}`
    );
  });

  afterEach(() => {
    Sinon.restore();
  });

  it('asks the database for one message more than each limit', async () => {
    await getMediaGalleryProps(conversationId, { mediaLimit: 50, documentsLimit: 100 });

    expect(getMedia.calledOnceWithExactly(conversationId, 51)).to.equal(true);
    expect(getDocuments.calledOnceWithExactly(conversationId, 101)).to.equal(true);
  });

  it('asks for the limits it is given once they have grown', async () => {
    await getMediaGalleryProps(conversationId, { mediaLimit: 150, documentsLimit: 300 });

    expect(getMedia.calledOnceWithExactly(conversationId, 151)).to.equal(true);
    expect(getDocuments.calledOnceWithExactly(conversationId, 301)).to.equal(true);
  });

  it('returns nothing and no older messages for an empty conversation', async () => {
    const props = await getMediaGalleryProps(conversationId, {
      mediaLimit: 50,
      documentsLimit: 100,
    });

    expect(props).to.deep.equal({
      media: [],
      documents: [],
      hasMoreMedia: false,
      hasMoreDocuments: false,
    });
  });

  it('reports no older media when the conversation fits in the limit', async () => {
    getMedia.resolves(newestFirst(50, index => mediaMessage(index)));

    const props = await getMediaGalleryProps(conversationId, {
      mediaLimit: 50,
      documentsLimit: 100,
    });

    expect(props.media).to.have.length(50);
    expect(props.hasMoreMedia).to.equal(false);
  });

  it('reports older media and leaves the extra message out when the conversation has more', async () => {
    getMedia.resolves(newestFirst(51, index => mediaMessage(index)));

    const props = await getMediaGalleryProps(conversationId, {
      mediaLimit: 50,
      documentsLimit: 100,
    });

    expect(props.hasMoreMedia).to.equal(true);
    expect(props.media).to.have.length(50);
    expect(props.media[0].messageId, 'starts with the newest message').to.equal('media-51');
    expect(props.media[49].messageId).to.equal('media-2');
    expect(
      props.media.some(item => item.messageId === 'media-1'),
      'the oldest message was only fetched to know that it exists'
    ).to.equal(false);
  });

  it('tracks older media and older documents separately', async () => {
    getMedia.resolves(newestFirst(3, index => mediaMessage(index)));
    getDocuments.resolves(newestFirst(101, index => documentMessage(index)));

    const props = await getMediaGalleryProps(conversationId, {
      mediaLimit: 50,
      documentsLimit: 100,
    });

    expect(props.hasMoreMedia).to.equal(false);
    expect(props.hasMoreDocuments).to.equal(true);
    expect(props.media).to.have.length(3);
    expect(props.documents).to.have.length(100);
    expect(props.documents[0].messageId).to.equal('document-101');
    expect(props.documents[99].messageId).to.equal('document-2');
  });

  it('counts the limit in messages, not in attachments', async () => {
    // 3 messages of 4 images each, with a limit of 2 messages
    getMedia.resolves(newestFirst(3, index => mediaMessage(index, ['a', 'b', 'c', 'd'])));

    const props = await getMediaGalleryProps(conversationId, {
      mediaLimit: 2,
      documentsLimit: 100,
    });

    expect(props.hasMoreMedia).to.equal(true);
    expect(props.media, 'every image of the 2 newest messages').to.have.length(8);
    expect(props.media.map(item => item.messageId)).to.deep.equal([
      ...Array(4).fill('media-3'),
      ...Array(4).fill('media-2'),
    ]);
    expect(props.media.slice(0, 4).map(item => item.index)).to.deep.equal([0, 1, 2, 3]);
  });

  it('still reports older media when no message of the page has a usable attachment', async () => {
    const pendingMessage = (index: number) => ({
      id: `media-${index}`,
      source: 'sender',
      timestamp: 1000 + index,
      attachments: [{ contentType: 'image/jpeg', pending: true }],
    });
    getMedia.resolves(newestFirst(51, pendingMessage));

    const props = await getMediaGalleryProps(conversationId, {
      mediaLimit: 50,
      documentsLimit: 100,
    });

    expect(props.media).to.deep.equal([]);
    expect(props.hasMoreMedia).to.equal(true);
  });

  it('maps a media message to the paths of its attachment and thumbnail', async () => {
    getMedia.resolves([mediaMessage(7)]);

    const props = await getMediaGalleryProps(conversationId, {
      mediaLimit: 50,
      documentsLimit: 100,
    });

    expect(props.media).to.have.length(1);
    const [item] = props.media;
    expect(item.objectURL).to.equal('/attachments/image-7');
    expect(item.thumbnailObjectUrl).to.equal('/attachments/thumbnail-image-7');
    expect(item.contentType).to.equal('image/jpeg');
    expect(item.index).to.equal(0);
    expect(item.messageId).to.equal('media-7');
    expect(item.messageSender).to.equal('sender');
    expect(item.messageTimestamp).to.equal(1007);
  });

  it('skips media attachments that are pending, failed, or without a thumbnail', async () => {
    getMedia.resolves([
      {
        id: 'media-1',
        source: 'sender',
        timestamp: 1001,
        attachments: [
          { path: 'pending', contentType: 'image/jpeg', thumbnail: { path: 't' }, pending: true },
          { path: 'failed', contentType: 'image/jpeg', thumbnail: { path: 't' }, error: true },
          { path: 'no-thumbnail', contentType: 'image/jpeg' },
          { path: 'usable', contentType: 'image/jpeg', thumbnail: { path: 't' } },
        ],
      },
    ]);

    const props = await getMediaGalleryProps(conversationId, {
      mediaLimit: 50,
      documentsLimit: 100,
    });

    expect(props.media.map(item => item.objectURL)).to.deep.equal(['/attachments/usable']);
  });

  it('falls back to the server and received timestamps of a message', async () => {
    getMedia.resolves([
      { ...mediaMessage(3), timestamp: undefined, serverTimestamp: 30, received_at: 300 },
      { ...mediaMessage(2), timestamp: undefined, serverTimestamp: undefined, received_at: 200 },
      {
        ...mediaMessage(1),
        timestamp: undefined,
        serverTimestamp: undefined,
        received_at: undefined,
      },
    ]);

    const props = await getMediaGalleryProps(conversationId, {
      mediaLimit: 50,
      documentsLimit: 100,
    });

    expect(props.media.map(item => item.messageTimestamp)).to.deep.equal([30, 200, 0]);
  });

  it('skips document messages without attachment and keeps the first attachment of the others', async () => {
    getDocuments.resolves([
      documentMessage(3),
      { id: 'document-2', source: 'sender', timestamp: 2002, attachments: [] },
      { id: 'document-1', source: 'sender', timestamp: 2001 },
    ]);

    const props = await getMediaGalleryProps(conversationId, {
      mediaLimit: 50,
      documentsLimit: 100,
    });

    expect(props.documents).to.have.length(1);
    expect(props.documents[0].messageId).to.equal('document-3');
    expect(props.documents[0].index).to.equal(0);
    expect(props.documents[0].contentType).to.equal('application/pdf');
    expect(props.documents[0].messageTimestamp).to.equal(2003);
    expect(props.documents[0].attachment.fileName).to.equal('a.pdf');
  });
});
