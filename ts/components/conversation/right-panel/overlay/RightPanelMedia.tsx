import { isEqual } from 'lodash';
import { useCallback, useEffect, useState } from 'react';
import useInterval from 'react-use/lib/useInterval';
import { getAppDispatch } from '../../../../state/dispatch';

import { useIsRightPanelShowing } from '../../../../hooks/useUI';
import { Constants } from '../../../../session';
import { useSelectedConversationKey } from '../../../../state/selectors/selectedConversation';
import { Flex } from '../../../basic/Flex';
import { SpacerLG, SpacerXL } from '../../../basic/Text';
import { PanelButtonGroup } from '../../../buttons';
import { MediaItemType } from '../../../lightbox/LightboxGallery';
import { MediaGallery } from '../../media-gallery/MediaGallery';
import { getMediaGalleryProps } from '../../media-gallery/getMediaGalleryProps';
import { nextLimit } from '../../media-gallery/mediaGalleryPagination';
import { Header, HeaderTitle, StyledScrollContainer } from './components';
import { closeRightPanel } from '../../../../state/ducks/conversations';
import { useConversationUsernameWithFallback } from '../../../../hooks/useParamSelector';
import { PubKey } from '../../../../session/types';
import { useKeyboardShortcut } from '../../../../hooks/useKeyboardShortcut';
import { KbdShortcut } from '../../../../util/keyboardShortcuts';

const MEDIA_PAGE_SIZE = Constants.CONVERSATION.DEFAULT_MEDIA_FETCH_COUNT;
const DOCUMENTS_PAGE_SIZE = Constants.CONVERSATION.DEFAULT_DOCUMENTS_FETCH_COUNT;

/** How many messages of each kind the gallery asks for. They grow by a page when the end of a list is reached. */
type Limits = { media: number; documents: number };

/** The limits used by the last fetch that completed, and whether it found older messages. */
type Loaded = Limits & { hasMoreMedia: boolean; hasMoreDocuments: boolean };

const firstPage: Limits = { media: MEDIA_PAGE_SIZE, documents: DOCUMENTS_PAGE_SIZE };
const nothingLoaded: Loaded = {
  media: 0,
  documents: 0,
  hasMoreMedia: false,
  hasMoreDocuments: false,
};

export const RightPanelMedia = () => {
  const [documents, setDocuments] = useState<Array<MediaItemType>>([]);
  const [media, setMedia] = useState<Array<MediaItemType>>([]);
  const [limits, setLimits] = useState<Limits>(firstPage);
  const [loaded, setLoaded] = useState<Loaded>(nothingLoaded);
  const dispatch = getAppDispatch();

  const selectedConvoKey = useSelectedConversationKey();
  const isShowing = useIsRightPanelShowing();
  const displayName = useConversationUsernameWithFallback(false, selectedConvoKey);

  const closePanelCb = () => {
    dispatch(closeRightPanel());
  };

  useKeyboardShortcut({
    shortcut: KbdShortcut.closeRightPanel,
    handler: closePanelCb,
  });

  // another conversation, or the panel opened again, starts from the first page
  useEffect(() => {
    setLimits(firstPage);
    setLoaded(nothingLoaded);
  }, [isShowing, selectedConvoKey]);

  useEffect(() => {
    let isCancelled = false;

    const loadDocumentsOrMedia = async () => {
      try {
        if (isShowing && selectedConvoKey) {
          const results = await getMediaGalleryProps(selectedConvoKey, {
            mediaLimit: limits.media,
            documentsLimit: limits.documents,
          });

          if (!isCancelled) {
            if (!isEqual(documents, results.documents)) {
              setDocuments(results.documents);
            }

            if (!isEqual(media, results.media)) {
              setMedia(results.media);
            }

            const nowLoaded: Loaded = {
              ...limits,
              hasMoreMedia: results.hasMoreMedia,
              hasMoreDocuments: results.hasMoreDocuments,
            };
            setLoaded(previous => (isEqual(previous, nowLoaded) ? previous : nowLoaded));
          }
        }
      } catch (error) {
        if (!isCancelled) {
          window.log.debug(`RightPanelMedia loadDocumentsOrMedia: ${error}`);
        }
      }
    };

    void loadDocumentsOrMedia();

    return () => {
      isCancelled = true;
    };
  }, [documents, isShowing, limits, media, selectedConvoKey]);

  useInterval(async () => {
    if (isShowing && selectedConvoKey) {
      const results = await getMediaGalleryProps(selectedConvoKey, {
        mediaLimit: limits.media,
        documentsLimit: limits.documents,
      });
      if (results.documents.length !== documents.length || results.media.length !== media.length) {
        setDocuments(results.documents);
        setMedia(results.media);
      }
    }
  }, 10000);

  // Both callbacks get a new identity each time a fetch completes. The gallery relies on it to ask
  // again when the end of the list is still visible after a page was added.
  const loadMoreMedia = useCallback(() => {
    setLimits(current => {
      const next = nextLimit({
        requested: current.media,
        loaded: loaded.media,
        hasMore: loaded.hasMoreMedia,
        pageSize: MEDIA_PAGE_SIZE,
      });
      return next === current.media ? current : { ...current, media: next };
    });
  }, [loaded.hasMoreMedia, loaded.media]);

  const loadMoreDocuments = useCallback(() => {
    setLimits(current => {
      const next = nextLimit({
        requested: current.documents,
        loaded: loaded.documents,
        hasMore: loaded.hasMoreDocuments,
        pageSize: DOCUMENTS_PAGE_SIZE,
      });
      return next === current.documents ? current : { ...current, documents: next };
    });
  }, [loaded.documents, loaded.hasMoreDocuments]);

  if (!selectedConvoKey) {
    return null;
  }

  return (
    <StyledScrollContainer>
      <Flex $container={true} $flexDirection={'column'} $alignItems={'center'}>
        <Header
          hideCloseButton={false}
          closeButtonOnClick={closePanelCb}
          paddingTop="var(--margins-2xl)"
        >
          <HeaderTitle>{displayName || PubKey.shorten(selectedConvoKey)}</HeaderTitle>
        </Header>
        <PanelButtonGroup style={{ margin: '0 var(--margins-lg)' }} isSidePanel={true}>
          <MediaGallery
            documents={documents}
            media={media}
            hasMoreMedia={loaded.hasMoreMedia}
            hasMoreDocuments={loaded.hasMoreDocuments}
            onLoadMoreMedia={loadMoreMedia}
            onLoadMoreDocuments={loadMoreDocuments}
          />
        </PanelButtonGroup>
        <SpacerLG />
        <SpacerXL />
      </Flex>
    </StyledScrollContainer>
  );
};
