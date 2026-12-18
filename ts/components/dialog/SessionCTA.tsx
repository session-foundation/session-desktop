import { isNil } from 'lodash';
import { Dispatch, useMemo, type ReactNode } from 'react';
import styled from 'styled-components';
import type { CSSProperties } from 'styled-components';
import { getAppDispatch } from '../../state/dispatch';
import {
  type SessionCTAState,
  updateSessionCTA,
  userSettingsModal,
  UserSettingsModalState,
} from '../../state/ducks/modalDialog';
import {
  SessionWrapperModal,
  WrapperModalWidth,
  ModalActionsContainer,
} from '../SessionWrapperModal';
import {
  SessionButton,
  SessionButtonColor,
  type SessionButtonProps,
  SessionButtonShape,
  SessionButtonType,
} from '../basic/SessionButton';
import { SpacerSM, SpacerXL } from '../basic/Text';
import type { MergedLocalizerTokens } from '../../localization/localeTools';
import { SessionButtonShiny } from '../basic/SessionButtonShiny';
import { getIsProAvailableMemo } from '../../hooks/useIsProAvailable';
import { useCurrentUserHasPro } from '../../hooks/useHasPro';
import { assertUnreachable } from '../../types/sqlSharedTypes';
import { Storage } from '../../util/storage';
import { SettingsKey } from '../../data/settings-key';
import { ProCTADescription } from './ProCTADescription';
import { ProCTATitle } from './ProCTATitle';
import {
  CTAVariant,
  type CTAVariantExcludingProCTAs,
  isProCTAVariant,
  type ProCTAVariant,
  isProCTAFeatureVariant,
} from './cta/types';
import { getFeatureFlag } from '../../state/ducks/types/releasedFeaturesReduxTypes';
import { openUrlNoDialog, showLinkVisitWarningDialog } from './OpenUrlModal';
import { APP_URL, DURATION } from '../../session/constants';
import { Data } from '../../data/data';
import { getUrlInteractionsForUrl, URLInteraction } from '../../util/urlHistory';
import { Localizer } from '../basic/Localizer';
import {
  CTAInteraction,
  getCtaInteractionsForCta,
  registerCtaInteraction,
} from '../../util/ctaHistory';
import { showInterfoldAnnouncementIfDue } from './cta/interfoldAnnouncement';

let donateCTAShown = false;

function useIsProCTAVariant(v: CTAVariant): v is ProCTAVariant {
  return useMemo(() => isProCTAVariant(v), [v]);
}

const StyledContentContainer = styled.div`
  display: flex;
  flex-direction: column;
  gap: var(--margins-xl);
`;

export const StyledScrollDescriptionContainer = styled.div`
  text-align: center;
  font-size: var(--font-size-lg);
  line-height: var(--font-size-xl);
  color: var(--text-secondary-color);
`;

const StyledCTAImage = styled.img<{ $withSmallGradient?: boolean }>`
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: right center;
  background-color: var(--primary-color);

  ${props =>
    props.$withSmallGradient
      ? 'mask-image: linear-gradient(to bottom, black 90%, transparent 97%);'
      : 'mask-image: linear-gradient(to bottom, black 66%, transparent 97%);'}

  mask-size: 100% 100%;
`;

const StyledAnimationImage = styled.img`
  position: absolute;
`;

const StyledAnimatedCTAImageContainer = styled.div<{ $noColor?: boolean }>`
  position: relative;
  ${props => (props.$noColor ? 'filter: grayscale(100%) brightness(0.8);' : '')}
`;

function AnimatedCTAImage({
  ctaLayerSrc,
  animatedLayerSrc,
  animationStyle,
  noColor,
}: {
  ctaLayerSrc: string;
  animatedLayerSrc: string;
  animationStyle: CSSProperties;
  noColor?: boolean;
}) {
  return (
    <StyledAnimatedCTAImageContainer $noColor={noColor}>
      <StyledCTAImage src={ctaLayerSrc} />
      <StyledAnimationImage src={animatedLayerSrc} style={animationStyle} />
    </StyledAnimatedCTAImageContainer>
  );
}

export const StyledCTATitle = styled.span<{ $reverseDirection?: boolean }>`
  font-size: var(--font-size-h4);
  font-weight: bold;
  line-height: normal;
  display: inline-flex;
  flex-direction: ${props => (props.$reverseDirection ? 'row-reverse' : 'row')};
  align-items: center;
  gap: var(--margins-xs);
  padding: 3px;
`;

function isVariantWithActionButton(variant: CTAVariant): boolean {
  return ![
    CTAVariant.PRO_GROUP_NON_ADMIN,
    CTAVariant.PRO_GROUP_ACTIVATED,
    CTAVariant.PRO_ANIMATED_DISPLAY_PICTURE_ACTIVATED,
  ].includes(variant);
}

function isVariantWithCloseButton(variant: CTAVariant): boolean {
  return variant !== CTAVariant.DONATE_APPEAL;
}

function isVariantWhichClosesOnOutsideClick(variant: CTAVariant): boolean {
  return variant !== CTAVariant.DONATE_APPEAL;
}

function getImage(variant: CTAVariant): ReactNode {
  switch (variant) {
    case CTAVariant.PRO_PINNED_CONVERSATION_LIMIT:
    case CTAVariant.PRO_PINNED_CONVERSATION_LIMIT_GRANDFATHERED:
      return <StyledCTAImage src="images/cta/pro-pinned.webp" />;

    case CTAVariant.PRO_ANIMATED_DISPLAY_PICTURE:
    case CTAVariant.PRO_ANIMATED_DISPLAY_PICTURE_ACTIVATED:
      return (
        <AnimatedCTAImage
          ctaLayerSrc="images/cta/pro-animated-profile.webp"
          animatedLayerSrc="images/cta/pro-animated-profile-animation.webp"
          animationStyle={{ width: '13%', top: '28.5%', left: '45%' }}
        />
      );

    case CTAVariant.PRO_MESSAGE_CHARACTER_LIMIT:
      return <StyledCTAImage src="images/cta/pro-higher-character-limit.webp" />;

    // TODO: Group CTA images dont exist yet and need to be implemented later
    case CTAVariant.PRO_GROUP_ADMIN:
    case CTAVariant.PRO_GROUP_NON_ADMIN:
    case CTAVariant.PRO_GROUP_ACTIVATED:
      return <StyledCTAImage src="images/cta_hero_group_activated_admin.webp" />;

    case CTAVariant.PRO_GENERIC:
    case CTAVariant.PRO_EXPIRING_SOON:
    case CTAVariant.PRO_EXPIRED:
      return (
        <AnimatedCTAImage
          ctaLayerSrc="images/cta/pro-generic.webp"
          animatedLayerSrc="images/cta/pro-animated-profile-animation.webp"
          animationStyle={{ width: '8%', top: '59.2%', left: '85.5%' }}
          noColor={variant === CTAVariant.PRO_EXPIRED}
        />
      );

    case CTAVariant.DONATE_GENERIC:
      return <StyledCTAImage src="images/cta/donate.webp" />;

    case CTAVariant.DONATE_APPEAL:
      return <StyledCTAImage src="images/cta/donate-appeal.webp" $withSmallGradient={true} />;

    case CTAVariant.INTERFOLD_ANNOUNCEMENT:
      return (
        <StyledCTAImage src="images/cta/interfold-announcement.webp" $withSmallGradient={true} />
      );

    default:
      assertUnreachable(variant, 'getImage');
      throw new Error('unreachable');
  }
}

const StyledDonateAppealTitleContainer = styled(Localizer)`
  text-align: center;
  margin-inline: var(--margins-xs);
`;

function DonateAppealTitle() {
  return <StyledDonateAppealTitleContainer token="ongoingAppeal" />;
}

const StyledInterfoldAnnouncementTitle = styled.span`
  text-align: center;
  margin-inline: var(--margins-xs);
`;

function getTitle(variant: CTAVariantExcludingProCTAs) {
  switch (variant) {
    case CTAVariant.DONATE_GENERIC:
      return <Localizer token="donateSessionHelp" />;

    case CTAVariant.DONATE_APPEAL:
      return <DonateAppealTitle />;

    case CTAVariant.INTERFOLD_ANNOUNCEMENT:
      return (
        <StyledInterfoldAnnouncementTitle>
          <Localizer token="announcementInterfoldTitle" />
        </StyledInterfoldAnnouncementTitle>
      );

    default:
      assertUnreachable(variant, 'CtaTitle');
      throw new Error('unreachable');
  }
}

function CtaTitle({ variant }: { variant: CTAVariant }) {
  const isProCTA = useIsProCTAVariant(variant);
  if (isProCTA) {
    return <ProCTATitle variant={variant} />;
  }

  return <StyledCTATitle data-testid="cta-heading">{getTitle(variant)}</StyledCTATitle>;
}

function getDescription(variant: CTAVariantExcludingProCTAs) {
  switch (variant) {
    case CTAVariant.DONATE_GENERIC:
      return <Localizer token="donateSessionDescription" />;

    case CTAVariant.DONATE_APPEAL:
      return <Localizer token="ongoingAppealDescription" />;

    case CTAVariant.INTERFOLD_ANNOUNCEMENT:
      return <Localizer token="announcementInterfoldDescription" />;

    default:
      assertUnreachable(variant, 'CtaTitle');
      throw new Error('unreachable');
  }
}

function CTADescription({ variant }: { variant: CTAVariant }) {
  const isProCTA = useIsProCTAVariant(variant);
  if (isProCTA) {
    return <ProCTADescription variant={variant} />;
  }

  return (
    <StyledScrollDescriptionContainer data-testid="cta-body">
      {getDescription(variant)}
    </StyledScrollDescriptionContainer>
  );
}

// TODO: we might want to make this a specific button preset. As its used for all pro/sesh stuff
export const proButtonProps = {
  buttonShape: SessionButtonShape.Square,
  buttonType: SessionButtonType.Solid,
  fontWeight: 400,
  style: {
    height: '46px',
    width: '100%',
  },
} satisfies SessionButtonProps;

function Buttons({
  variant,
  onClose,
  afterActionButtonCallback,
  actionButtonNextModalAfterCloseCallback,
}: {
  variant: CTAVariant;
  onClose: () => void;
  afterActionButtonCallback?: () => void;
  actionButtonNextModalAfterCloseCallback?: () => void;
}) {
  const dispatch = getAppDispatch();

  const hasActionButton = isVariantWithActionButton(variant);
  const hasCloseButton = isVariantWithCloseButton(variant);

  const hasTwoButtons = hasActionButton && hasCloseButton;
  const width = hasTwoButtons ? proButtonProps.style.width : '50%';
  const baseStyle = useMemo(() => ({ ...proButtonProps.style, width }), [width]);

  const actionButton = useMemo(() => {
    if (!hasActionButton) {
      return null;
    }

    if (variant === CTAVariant.DONATE_GENERIC) {
      return (
        <SessionButtonShiny
          {...proButtonProps}
          shinyContainerStyle={{
            width: baseStyle.width,
          }}
          onClick={() => {
            void registerCtaInteraction(variant, CTAInteraction.ACTION);
            showLinkVisitWarningDialog(APP_URL.DONATE, dispatch);
            onClose();
          }}
          dataTestId="cta-confirm-button"
        >
          <Localizer token="donate" />
        </SessionButtonShiny>
      );
    }

    if (variant === CTAVariant.DONATE_APPEAL) {
      return (
        <SessionButtonShiny
          {...proButtonProps}
          shinyContainerStyle={{
            width: baseStyle.width,
          }}
          onClick={() => {
            void registerCtaInteraction(variant, CTAInteraction.ACTION);
            openUrlNoDialog(APP_URL.DONATE);
            onClose();
          }}
          dataTestId="cta-confirm-button"
        >
          <Localizer token="readMoreCapital" />
        </SessionButtonShiny>
      );
    }

    if (variant === CTAVariant.INTERFOLD_ANNOUNCEMENT) {
      return (
        <SessionButtonShiny
          {...proButtonProps}
          shinyContainerStyle={{
            width: baseStyle.width,
          }}
          onClick={() => {
            void registerCtaInteraction(variant, CTAInteraction.ACTION);
            showLinkVisitWarningDialog(APP_URL.INTERFOLD_ANNOUNCEMENT, dispatch);
            onClose();
          }}
          dataTestId="cta-confirm-button"
        >
          <Localizer token="readMoreCapital" />
        </SessionButtonShiny>
      );
    }

    let settingsModalProps: UserSettingsModalState = {
      userSettingsPage: 'pro',
      hideBackButton: true,
      fromCTA: true,
      centerAlign: true,
      afterCloseAction: actionButtonNextModalAfterCloseCallback,
    };

    let buttonTextKey: MergedLocalizerTokens = 'theContinue';

    if (variant === CTAVariant.PRO_EXPIRED || variant === CTAVariant.PRO_EXPIRING_SOON) {
      settingsModalProps = {
        userSettingsPage: 'proNonOriginating',
        nonOriginatingVariant: variant === CTAVariant.PRO_EXPIRED ? 'renew' : 'update',
        hideBackButton: true,
        centerAlign: true,
        afterCloseAction: actionButtonNextModalAfterCloseCallback,
      };

      buttonTextKey = variant === CTAVariant.PRO_EXPIRED ? 'renew' : 'update';
    }

    return (
      <SessionButtonShiny
        {...proButtonProps}
        style={baseStyle}
        shinyContainerStyle={{
          width: '100%',
        }}
        onClick={() => {
          void registerCtaInteraction(variant, CTAInteraction.ACTION);
          onClose();
          dispatch(userSettingsModal(settingsModalProps));
          afterActionButtonCallback?.();
        }}
        dataTestId="cta-confirm-button"
      >
        <Localizer token={buttonTextKey} />
      </SessionButtonShiny>
    );
  }, [
    variant,
    hasActionButton,
    baseStyle,
    dispatch,
    onClose,
    actionButtonNextModalAfterCloseCallback,
    afterActionButtonCallback,
  ]);

  const closeButtonToken: MergedLocalizerTokens | null = useMemo(() => {
    if (!hasCloseButton) {
      return null;
    }
    if (variant === CTAVariant.DONATE_GENERIC) {
      return 'maybeLater';
    }
    if (variant === CTAVariant.INTERFOLD_ANNOUNCEMENT) {
      return 'close';
    }
    return actionButton && variant !== CTAVariant.PRO_EXPIRING_SOON ? 'cancel' : 'close';
  }, [variant, hasCloseButton, actionButton]);

  return (
    <ModalActionsContainer
      buttonType={SessionButtonType.Simple}
      maxWidth="unset"
      style={{
        display: 'grid',
        alignItems: 'center',
        justifyItems: 'center',
        gridTemplateColumns: hasTwoButtons ? '1fr 1fr' : '1fr',
        columnGap: 'var(--margins-sm)',
        paddingInline: 'var(--margins-md)',
        marginBottom: 'var(--margins-md)',
        height: 'unset',
      }}
    >
      {actionButton}
      {closeButtonToken ? (
        <SessionButton
          {...proButtonProps}
          style={baseStyle}
          buttonColor={SessionButtonColor.Tertiary}
          onClick={onClose}
          dataTestId="cta-cancel-button"
        >
          <Localizer token={closeButtonToken} />
        </SessionButton>
      ) : null}
    </ModalActionsContainer>
  );
}

export function SessionCTA(props: SessionCTAState) {
  const dispatch = getAppDispatch();
  const hasPro = useCurrentUserHasPro();

  function onClose() {
    if (props?.variant) {
      void registerCtaInteraction(props.variant, CTAInteraction.CLOSE);
    }
    dispatch(updateSessionCTA(null));
  }

  const variant = props?.variant;

  // NOTE: Feature CTAs shouldnt show for users with pro
  if (isNil(variant) || (hasPro && isProCTAFeatureVariant(variant))) {
    return null;
  }

  const clickOutsideDeactivates = isVariantWhichClosesOnOutsideClick(variant);

  return (
    <SessionWrapperModal
      modalId="sessionProInfoModal"
      onClose={onClose}
      clickOutsideDeactivates={clickOutsideDeactivates}
      showFloatingCloseButton={!clickOutsideDeactivates}
      shouldOverflow={true}
      $contentMinWidth={WrapperModalWidth.normal}
      $contentMaxWidth={WrapperModalWidth.normal}
      style={{ backgroundColor: 'var(--background-primary-color)' }}
      moveHeaderIntoScrollableBody={true}
      removeScrollbarGutter={true}
      headerChildren={getImage(variant)}
      buttonChildren={
        <Buttons
          variant={variant}
          onClose={onClose}
          afterActionButtonCallback={props?.afterActionButtonCallback}
          actionButtonNextModalAfterCloseCallback={props?.actionButtonNextModalAfterCloseCallback}
        />
      }
    >
      <SpacerSM />
      <CtaTitle variant={variant} />
      <SpacerXL />
      <StyledContentContainer>
        <CTADescription variant={variant} />
      </StyledContentContainer>
      <SpacerXL />
    </SessionWrapperModal>
  );
}

export const showSessionCTA = (variant: CTAVariant, dispatch: Dispatch<any>) => {
  dispatch(
    updateSessionCTA({
      variant,
    })
  );
};

export const useShowSessionCTACb = (variant: CTAVariant) => {
  const dispatch = getAppDispatch();
  const isProAvailable = getIsProAvailableMemo();
  const isProCTA = useIsProCTAVariant(variant);
  if (isProCTA && !isProAvailable) {
    return () => null;
  }

  return () => showSessionCTA(variant, dispatch);
};

export const useShowSessionCTACbWithVariant = () => {
  const dispatch = getAppDispatch();
  const isProAvailable = getIsProAvailableMemo();

  return (variant: CTAVariant) => {
    if (isProCTAVariant(variant) && !isProAvailable) {
      return;
    }
    showSessionCTA(variant, dispatch);
  };
};

/**
 * Whether a Pro status has been confirmed in this run — a completed fetch, or the mocked equivalent.
 *
 * Per-run rather than persisted: a stored status says what the backend last reported, not what it
 * reports now, and the expiry CTAs are irreversible once shown. A launch whose status fetch is skipped
 * or fails has confirmed nothing, however recently a previous launch did.
 *
 * Lives here rather than in the Pro duck because the duck already depends on this module, and the
 * dependency has to run one way.
 */
let proStatusConfirmedThisRun = false;

/**
 * Record that a Pro status has been confirmed. Must be called before anything that can display a CTA
 * derived from it, since the guard below reads this at the moment of display.
 */
export function markProStatusConfirmedThisRun() {
  proStatusConfirmedThisRun = true;
}

/** Returns whether a Pro status has been confirmed in this run. */
export function isProStatusConfirmedThisRun(): boolean {
  return proStatusConfirmedThisRun;
}

/**
 * Whether any modal is open, including a CTA, a dialog or a Settings screen.
 *
 * The Pro expiry CTAs are raised by data events, such as the first confirmed status of the run, so
 * unlike a CTA raised from a view they can arrive wherever the user happens to be. An expiry CTA
 * therefore never opens while a modal is open: it would be stacked over a dialog the user is answering,
 * or over a Pro settings screen that already states the plan and offers the same action.
 */
function aModalIsOpen(): boolean {
  return (window.inboxStore?.getState().modals.modalStack.length ?? 0) > 0;
}

let stopWaitingForModalsToClose: (() => void) | null = null;

/**
 * Checks for a due Pro expiry CTA again once no modal is open.
 *
 * An expiry CTA held by an open modal keeps its mark. Without this re-check it would wait for the user
 * to open a conversation, close Settings or restart the app, which may never happen while the app
 * stays open on one screen. The store is watched only while such a CTA is held.
 *
 * The check runs after the event that closed the last modal has been handled, because an action button
 * can close its CTA and then open another modal in the same event, and the check has to see that modal.
 */
function showProExpiryCTAOnceModalsClose(dispatch: Dispatch<any>) {
  const store = window.inboxStore;
  if (stopWaitingForModalsToClose || !store) {
    return;
  }
  stopWaitingForModalsToClose = store.subscribe(() => {
    if (aModalIsOpen()) {
      return;
    }
    stopWaitingForModalsToClose?.();
    stopWaitingForModalsToClose = null;
    setTimeout(() => {
      void handleTriggeredCTAs(dispatch, false);
    }, 0);
  });
}

/**
 * Whether the donate appeal is shown automatically at app start. Setting `enabled` back to `true`
 * restores the previous behaviour.
 */
export const automaticDonationCTA = { enabled: false };

/**
 * Whether app start knows if a Pro expiry CTA is due in this run: a status fetch has finished,
 * successfully or not, or the startup gate has decided not to fetch.
 *
 * The prompts below the Pro expiry CTAs wait for this at app start, because the fetch is what arms an
 * expiry CTA. Showing one of them first would let the expiry CTA arrive on top of it moments later.
 */
let proStatusSettledThisRun = false;
let proStatusSettledWaiters: Array<() => void> = [];

/**
 * Records that this run's Pro status is settled, and releases app start if it is waiting for it. Every
 * path that ends the startup status decision must call this, or the prompts below the Pro expiry CTAs
 * wait for a later start.
 */
export function markProStatusSettledThisRun() {
  proStatusSettledThisRun = true;
  const waiters = proStatusSettledWaiters;
  proStatusSettledWaiters = [];
  waiters.forEach(resolve => resolve());
}

async function waitForProStatusSettledThisRun(): Promise<void> {
  if (proStatusSettledThisRun) {
    return;
  }
  await new Promise<void>(resolve => {
    proStatusSettledWaiters.push(resolve);
  });
}

/**
 * The app start occasion, during which at most one automatic prompt may open.
 *
 * It is open from the start of the process, so that a Pro expiry CTA shown before app start chooses its
 * prompt (by a status that arrived first, or by the mocks) counts against it, and it closes when app
 * start has chosen. A later app start in the same process opens a new occasion.
 */
let appStartOccasion = { open: true, promptShown: false };

function aSessionCTAIsOpen(): boolean {
  return !!window.inboxStore?.getState().modals.sessionProInfoModal;
}

/**
 * Reserves the CTA modal for an automatic prompt, and returns false if the prompt must wait for a later
 * occasion instead.
 *
 * The CTA modal has a single slot, so an automatic prompt never opens while any CTA is open, including
 * one the user opened, because it would replace it. While the app start occasion is open, only its first
 * automatic prompt is allowed.
 *
 * The reservation is made synchronously. A caller must decide everything about its prompt before calling
 * this, and must not test anything else afterwards, so that no other trigger can open a prompt between
 * the reservation and the dispatch.
 */
function reserveAutomaticPrompt(): boolean {
  if (aSessionCTAIsOpen()) {
    return false;
  }
  if (appStartOccasion.open) {
    if (appStartOccasion.promptShown) {
      return false;
    }
    appStartOccasion.promptShown = true;
  }
  return true;
}

/**
 * Shows the armed Pro expiry CTA if a status confirmed in this run allows it.
 *
 * Returns `held` when a CTA is armed and confirmed but has to wait for a later trigger. Its mark is left
 * set, so that trigger shows it. A CTA held by an open modal is checked again once no modal is open.
 */
async function showProExpiryCTAIfDue(dispatch: Dispatch<any>): Promise<'shown' | 'held' | 'none'> {
  let armed: { key: string; variant: CTAVariant } | null = null;
  if (Storage.get(SettingsKey.proExpiringSoonCTA)) {
    armed = { key: SettingsKey.proExpiringSoonCTA, variant: CTAVariant.PRO_EXPIRING_SOON };
  } else if (Storage.get(SettingsKey.proExpiredCTA)) {
    armed = { key: SettingsKey.proExpiredCTA, variant: CTAVariant.PRO_EXPIRED };
  }
  // An expiry CTA states something about the account, and showing it clears the mark, so it cannot be
  // taken back. It therefore waits for a status confirmed in this run rather than for a moment that is
  // merely past startup: the marks are persisted, so a launch that skips or fails the status fetch
  // knows nothing newer than a previous run's verdict, which an out-of-band renewal may have made false.
  if (!armed || !getFeatureFlag('proAvailable') || !proStatusConfirmedThisRun) {
    return 'none';
  }
  if (aModalIsOpen()) {
    showProExpiryCTAOnceModalsClose(dispatch);
    return 'held';
  }
  if (!reserveAutomaticPrompt()) {
    return 'held';
  }
  dispatch(updateSessionCTA({ variant: armed.variant }));
  await Storage.put(armed.key, false);
  return 'shown';
}

/**
 * Shows the automatic prompt that is due, if any.
 *
 * At app start (`fromAppStart`) at most one prompt opens, chosen in this order: a Pro expiry CTA, the
 * Interfold announcement, then the donate appeal. A prompt that loses waits for a later app start. Every
 * other trigger only considers the Pro expiry CTAs.
 */
export async function handleTriggeredCTAs(dispatch: Dispatch<any>, fromAppStart: boolean) {
  if (!fromAppStart) {
    await showProExpiryCTAIfDue(dispatch);
    return;
  }

  if (!appStartOccasion.open) {
    appStartOccasion = { open: true, promptShown: false };
  }
  try {
    await showAppStartPrompt(dispatch);
  } finally {
    appStartOccasion.open = false;
  }
}

async function showAppStartPrompt(dispatch: Dispatch<any>) {
  if (getFeatureFlag('proAvailable')) {
    // A Pro expiry CTA that could still be confirmed for this start keeps the lower prompts back until
    // the status is settled. One that is armed but stays unconfirmed cannot show in this run, so it does
    // not keep them back after that.
    await waitForProStatusSettledThisRun();
    if ((await showProExpiryCTAIfDue(dispatch)) !== 'none') {
      return;
    }
  }
  // A Pro expiry CTA that the status fetch raised on this occasion leaves nothing for app start to open.
  if (appStartOccasion.promptShown) {
    return;
  }

  const announcementShown = await showInterfoldAnnouncementIfDue({
    reserve: reserveAutomaticPrompt,
    show: () => dispatch(updateSessionCTA({ variant: CTAVariant.INTERFOLD_ANNOUNCEMENT })),
  });
  if (announcementShown || !automaticDonationCTA.enabled) {
    return;
  }
  const dbCreationTimestampMs = await Data.getDBCreationTimestampMs();
  if (dbCreationTimestampMs && dbCreationTimestampMs + 7 * DURATION.DAYS < Date.now()) {
    const donateUrlInteractions = getUrlInteractionsForUrl(APP_URL.DONATE);
    const interactedWithUrl =
      donateUrlInteractions.includes(URLInteraction.COPY) ||
      donateUrlInteractions.includes(URLInteraction.OPEN);

    const donateCtaInteractions = getCtaInteractionsForCta(CTAVariant.DONATE_APPEAL);
    // NOTE: if the appeal cta has never been shown we need to show it regardless of url interaction
    if ((!interactedWithUrl || !donateCtaInteractions?.open) && !donateCTAShown) {
      if (!donateCtaInteractions?.open || donateCtaInteractions.open < 4) {
        if (!reserveAutomaticPrompt()) {
          return;
        }
        dispatch(updateSessionCTA({ variant: CTAVariant.DONATE_APPEAL }));
        donateCTAShown = true;
      }
    }
  }
}

/**
 * Restores the per-run state of the automatic prompts to that of a new process. This is for tests only.
 */
export function resetAutomaticCTAsForTesting() {
  proStatusConfirmedThisRun = false;
  proStatusSettledThisRun = false;
  proStatusSettledWaiters = [];
  appStartOccasion = { open: true, promptShown: false };
  stopWaitingForModalsToClose?.();
  stopWaitingForModalsToClose = null;
}
