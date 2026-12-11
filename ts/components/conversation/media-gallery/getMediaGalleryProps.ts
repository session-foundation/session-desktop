import { compact, flatten } from 'lodash';

import { Data } from '../../../data/data';
import { AttachmentTypeWithPath } from '../../../types/Attachment';
import { getAbsoluteAttachmentPath } from '../../../types/MessageAttachment';
import { MediaItemType } from '../../lightbox/LightboxGallery';
import { limitToFetch, takePage } from './mediaGalleryPagination';

export type MediaGalleryProps = {
  documents: Array<MediaItemType>;
  media: Array<MediaItemType>;
  /** true when the conversation has media messages older than the ones returned */
  hasMoreMedia: boolean;
  /** true when the conversation has document messages older than the ones returned */
  hasMoreDocuments: boolean;
};

/**
 * Loads the most recent media and documents of a conversation.
 * The limits are a number of messages: a message with several images counts once.
 */
export async function getMediaGalleryProps(
  conversationId: string,
  { mediaLimit, documentsLimit }: { mediaLimit: number; documentsLimit: number }
): Promise<MediaGalleryProps> {
  const fetchedMedia = await Data.getMessagesWithVisualMediaAttachments(
    conversationId,
    limitToFetch(mediaLimit)
  );
  const fetchedDocuments = await Data.getMessagesWithFileAttachments(
    conversationId,
    limitToFetch(documentsLimit)
  );

  const { rows: rawMedia, hasMore: hasMoreMedia } = takePage(fetchedMedia, mediaLimit);
  const { rows: rawDocuments, hasMore: hasMoreDocuments } = takePage(
    fetchedDocuments,
    documentsLimit
  );

  const media = flatten(
    rawMedia.map(attributes => {
      const { attachments, source, id, timestamp, serverTimestamp, received_at } = attributes;

      return (attachments || [])
        .filter(
          (attachment: AttachmentTypeWithPath) =>
            attachment.thumbnail && !attachment.pending && !attachment.error
        )
        .map((attachment: AttachmentTypeWithPath, index: number) => {
          const { thumbnail } = attachment;

          const mediaItem: MediaItemType = {
            objectURL: getAbsoluteAttachmentPath(attachment.path),
            thumbnailObjectUrl: thumbnail ? getAbsoluteAttachmentPath(thumbnail.path) : undefined,
            contentType: attachment.contentType || '',
            index,
            messageTimestamp: timestamp || serverTimestamp || received_at || 0,
            messageSender: source,
            messageId: id,
            attachment,
          };

          return mediaItem;
        });
    })
  );

  // Unlike visual media, only one non-image attachment is supported
  const documents = rawDocuments.map(attributes => {
    // this is to not fail if the attachment is invalid (could be a Long Attachment type which is not supported)
    if (!attributes.attachments?.length) {
      // window?.log?.info(
      //   'Got a message with an empty list of attachment. Skipping...'
      // );
      return null;
    }
    const attachment = attributes.attachments[0];
    const { source, id, timestamp, serverTimestamp, received_at } = attributes;

    return {
      contentType: attachment.contentType,
      index: 0,
      attachment,
      messageTimestamp: timestamp || serverTimestamp || received_at || 0,
      messageSender: source,
      messageId: id,
    };
  });

  return {
    media,
    documents: compact(documents), // remove null
    hasMoreMedia,
    hasMoreDocuments,
  };
}
