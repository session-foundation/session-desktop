import 'react';
import type { ReleaseChannels } from './updater/types';
import { ThemeStateType } from './themes/constants/colors';

/**
 * WARNING: if you change something here, you will most likely break some integration tests.
 * So be sure to check with QA first.
 */

declare module 'react' {
  // disappear options
  type DisappearOptionDataTestId =
    | 'disappear-after-send-option'
    | 'disappear-after-read-option'
    | 'disappear-legacy-option'
    | 'disappear-off-option';
  type DisappearTimeOptionDataTestId =
    | 'time-option-0-seconds'
    | 'time-option-5-seconds'
    | 'time-option-10-seconds'
    | 'time-option-30-seconds'
    | 'time-option-60-seconds'
    | 'time-option-5-minutes'
    | 'time-option-30-minutes'
    | 'time-option-1-hours'
    | 'time-option-6-hours'
    | 'time-option-12-hours'
    | 'time-option-1-days'
    | 'time-option-7-days'
    | 'time-option-14-days';

  type MenuOption =
    | 'attachments'
    | 'group-members'
    | 'manage-members'
    | 'upgrade-group'
    | 'request-group-upgrade'
    | 'remove-group-pro'
    | 'notifications'
    | 'invite-contacts'
    | 'clear-all-messages'
    | 'copy-account-id'
    | 'delete-conversation'
    | 'delete-contact'
    | 'block-user'
    | 'hide-nts'
    | 'show-nts'
    | 'copy-community-url'
    | 'leave-community'
    | 'add-admins'
    | 'remove-admins'
    | 'pin-conversation'
    | 'unban-user'
    | 'ban-user'
    | 'disappearing-messages' // one of those two might be incorrect. FIXME
    | 'disappearing-messages-timer';

  type Avatars = 'edit-profile-dialog' | 'user-profile-dialog' | 'edit-profile-picture-dialog';

  type MenuOptionDetails = `${MenuOption}-details`;
  type NotificationsOptions = 'mute' | 'all-messages' | 'mentions-only';
  type NotificationButtons = `notifications-${NotificationsOptions}-button`;
  type NotificationRadioButtons = `notifications-${NotificationsOptions}-radio-button`;

  type SetButton = 'notifications' | 'disappear';

  type ConfirmButtons =
    | 'set-nickname'
    | 'open-url'
    | 'add-admins'
    | 'update-group-info'
    | 'ban-user'
    | 'unban-user'
    | 'ban-user-delete-all'
    | 'cta';

  type CancelButtons = 'update-group-info' | 'add-admins' | 'unban-user' | 'cta';

  type ClearButtons =
    | `${'group' | 'community' | 'profile'}-info-description`
    | `${'group' | 'community' | 'profile'}-info-name`
    | 'nickname'
    | 'add-admins';

  // left pane section types
  type Sections = 'theme' | 'settings' | 'message' | 'privacy' | 'debug-menu';

  export type SettingsToggles =
    | 'enable-calls'
    | 'enable-microphone'
    | 'enable-communities-message-requests'
    | 'enable-read-receipts'
    | 'enable-typing-indicators'
    | 'enable-link-previews'
    | 'notifications'
    | 'audio-notifications'
    | 'audio-message-autoplay'
    | 'spell-check'
    | 'conversation-trimming'
    | 'auto-update'
    | 'auto-dark-mode'
    | 'hide-menu-bar'
    | 'pro-badge-visible'
    | 'enable-giphy-integration';

  type SettingsRadio =
    | `set-notifications-${'message' | 'name' | 'count'}`
    | `send-with-${'enterForSend' | 'enterForNewLine'}`;
  type SettingsChevron = 'blocked-contacts' | 'update-access';

  type SettingsInlineButtons =
    | 'set-password'
    | 'change-password'
    | 'remove-password'
    | 'export-logs'
    | 'hide-recovery-password';
  type SettingsExternalLinkButtons =
    | 'faq'
    | 'translate'
    | 'support'
    | 'feedback'
    | 'pro-faq'
    | 'pro-support';

  type SettingsMenuItems =
    | 'message-requests'
    | 'recovery-password'
    | 'privacy'
    | 'notifications'
    | 'conversations'
    | 'appearance'
    | 'help'
    | 'permissions'
    | 'clear-data'
    | 'session-network'
    | 'session-pro'
    | 'preferences'
    | 'donate';

  type ProSettingsSections = 'stats' | 'manage' | 'features';
  /**
   * The refund route the non-originating page offered. Its hero copy is the same string in all
   * three, so the info block is the only thing that says which route the app chose.
   */
  type ProRefundRoutes = 'store-policies' | 'platform-account' | 'session-support';

  type ProFeatureItems =
    | 'longer-messages'
    | 'more-pins'
    | 'animated-display-picture'
    | 'badges'
    | 'loads-more';

  /**
   * The subset of `ProFeatureItems` a single message can carry, as listed on its message-info panel.
   *
   * Derived rather than restated so the two surfaces cannot drift into naming the same feature
   * differently, and so a feature that stops being per-message fails to compile here.
   *
   * These exact strings are a cross-platform contract: Android defines them in its
   * `content-descriptions` module and iOS in `SessionProUI.AccessibilityIdentifier`, so one Appium
   * locator serves all three clients.
   */
  type ProMessageFeatureItems = Extract<
    ProFeatureItems,
    'longer-messages' | 'badges' | 'animated-display-picture'
  >;

  type MenuItems = 'block' | 'delete' | 'accept';

  type Inputs =
    | 'password'
    | 'nickname'
    | 'profile-name'
    | 'message'
    | `update-${'group' | 'community' | 'profile'}-info-name`
    | `update-${'group' | 'community' | 'profile'}-info-description`
    | 'recovery-phrase'
    | 'display-name'
    | 'add-admins'
    | 'ban-user'
    | 'unban-user';

  type ProBadges =
    | 'edit-profile-picture'
    | 'conversation-title'
    | 'conversation-header'
    | 'profile-name'
    | 'contact-name'
    | 'message-info'
    | 'send-more';

  type Dialog = 'invite-contacts' | 'user-settings';

  type Buttons =
    | 'chooser-new-conversation'
    | 'new-conversation'
    | 'add-user'
    | 'send-message'
    | 'scroll-to-bottom'
    | `modal-${'close' | 'pencil'}`
    | 'microphone'
    | 'call'
    | 'attachments'
    | 'set-nickname-remove'
    | 'emoji'
    | 'gif'
    | 'remove-password-settings'
    | 'change-password-settings'
    | 'leave-group'
    | 'delete-group'
    | 'set-password'
    | 'remove-password'
    | 'change-password'
    | 'refresh'
    | 'join-community'
    | 'copy-url'
    | 'continue-session'
    | 'next-new-conversation'
    | 'existing-account'
    | 'create-account'
    | 'resend-invite'
    | 'view-qr-code'
    | 'session-confirm-cancel'
    | 'session-confirm-ok'
    | 'hide-recovery-password'
    | 'privacy-policy'
    | 'terms-of-service'
    | 'resend-promote'
    | 'continue'
    | 'back'
    | 'modal-back'
    | 'create-group'
    | 'cancel-pro'
    | 'renew-pro'
    | 'recover-pro'
    | 'request-refund'
    | 'pro-open-platform-website'
    | 'pro-backend-error-retry'
    | 'pro-backend-error-support'
    | 'pro-refund-return'
    | `${ConfirmButtons}-confirm`
    | `${CancelButtons}-cancel`
    | `clear-${ClearButtons}`
    | `${SetButton}-set`
    | `reaction-emoji-panel`;

  type InputLabels =
    | 'device_and_network'
    | 'device_only'
    | 'deleteMessageEveryone'
    | 'deleteMessageDevicesAll'
    | 'deleteMessageDeviceOnly'
    | 'enterForSend'
    | 'enterForNewLine'
    | 'message'
    | 'name'
    | 'count';

  type ConversationItemFlagsIds =
    | 'conversation-item-muted'
    | 'conversation-item-pinned'
    | 'conversation-item-mentions-only'
    | 'conversation-item-forced-unread'
    | 'conversation-item-unread-count'
    | 'conversation-item-mentioned-us';

  type SessionDataTestId =
    | 'group-member-status-text'
    | 'group-member-count'
    | 'group-member-count-bar'
    | 'group-limit-pro-badge'
    | 'create-group-pro-badge'
    | 'create-pro-group-description'
    | 'create-pro-group-hint'
    | 'upgrade-group-confirm-button'
    | 'remove-group-pro-confirm-button'
    | 'group-settings-pro-badge'
    | 'loading-spinner'
    | 'session-toast'
    | 'loading-animation'
    | 'your-session-id'
    | 'chooser-new-community'
    | 'chooser-new-group'
    | 'message-request-banner'
    | 'leftpane-section-container'
    | 'show-conversation-list'
    | 'open-url'
    | 'recovery-password-seed-modal'
    | 'password-input-reconfirm'
    | 'conversation-header-subtitle'
    | 'image-upload-click'
    | 'your-profile-name'
    | 'community-name'
    | 'community-invitation-details'
    | 'group-name'
    | 'group-description'
    | 'preferred-display-name'
    | 'fallback-display-name'
    | 'image-upload-section'
    | 'profile-picture'
    | 'display-name'
    | 'control-message'
    | 'header-conversation-name'
    | 'disappear-messages-type-and-time'
    | 'message-input-text-area'
    | 'messages-container'
    | 'decline-and-block-message-request'
    | 'session-dropdown'
    | 'staged-attachments-container'
    | 'path-light-container'
    | 'end-call'
    | 'end-voice-message'
    | 'edit-profile-icon'
    | 'edit-community-details'
    | 'invite-warning'
    | 'some-of-your-devices-outdated-conversation'
    | 'some-of-your-devices-outdated-inbox'
    | 'unsupported-message'
    | 'unsupported-message-banner'
    | 'unsupported-message-banner-dismiss'
    | 'legacy-group-banner'
    | 'account-id'
    | 'modal-actions-container'
    | 'reveal-blocked-user-settings'
    | `${Sections}-section`
    | `${SettingsToggles | SettingsInlineButtons | SettingsRadio | SettingsChevron | SettingsExternalLinkButtons | 'zoom-factor'}-settings-${'text' | 'sub-text' | 'toggle' | 'radio' | 'button' | 'chevron' | 'row'}`

    // quote components
    | `quote-${'icon-container' | 'container' | 'icon' | 'image' | 'text' | 'author'}`

    // Buttons
    | `${Buttons}-button`

    // Conversation Item Flags
    | ConversationItemFlagsIds

    // settings menu item types
    | `${MenuItems}-menu-item`
    | `${SettingsMenuItems}-settings-menu-item`
    | `${Inputs}-input`
    | `${ThemeStateType}-themes-settings-menu-item`

    // Pro settings
    | `${ProFeatureItems}-pro-settings-menu-item`
    | `pro-settings-${ProSettingsSections}-header`
    | `pro-screen-refund-${ProRefundRoutes}`
    // Both the "checking" and the "backend unavailable" messages render into this one slot.
    | 'pro-settings-status-banner'
    // The hero copy, which differs per status. Shared with the non-originating page, whose hero
    // renders the same slot; a locator reads the text through the id to tell the states apart.
    | 'pro-settings-description'

    // The four "Your Pro Stats" cells. Named the same as Android and iOS
    // (`content-descriptions` / `SessionProUI.AccessibilityIdentifier`) so one harness
    // locator serves every client. Desktop puts the id on the label holding the count
    // itself rather than on a container, because that is where the text is.
    | 'pro-stats-longer-messages'
    | 'pro-stats-pinned-conversations'
    | 'pin-conversation-menu-item'
    | 'pro-stats-badges-sent'
    | 'pro-stats-groups-upgraded'

    // timer options
    | DisappearTimeOptionDataTestId
    | DisappearOptionDataTestId
    | `input-${DisappearTimeOptionDataTestId}`
    | `input-${DisappearOptionDataTestId}`

    // dialog roots
    | `${Dialog}-dialog`

    // generic readably message (not control message)
    | 'message-content'
    | 'message-container'
    | 'message-bubble'
    | 'read-more-button'

    // control message types
    | 'message-request-response-message'
    | 'interaction-notification'
    | 'data-extraction-notification'
    | 'group-update-message'
    | 'disappear-control-message'

    // subtle control message types
    | 'group-request-explanation'
    | 'conversation-request-explanation'
    | 'group-invite-control-message'
    | 'empty-conversation-control-message'

    // call notification types
    | 'call-notification-missed-call'
    | 'call-notification-started-call'
    | 'call-notification-answered-a-call'

    // settings toggle and buttons
    | 'enable-follow-system-theme'
    | 'unblock-button-settings-screen'
    | 'save-attachment-from-details'
    | 'resend-msg-from-details'
    | 'reply-to-msg-from-details'
    | 'disappearing-messages'
    | 'group-members'
    | 'edit-group-name'

    // SessionRadioGroup & SessionRadio
    | 'password-input-confirm'
    | 'msg-status'
    | `input-${InputLabels}`
    | `label-${InputLabels}`
    | 'clear-everyone-radio-option'
    | 'clear-device-radio-option'
    | 'clear-everyone-radio-option-label'
    | 'clear-device-radio-option-label'

    // links
    | 'session-website-link'
    | 'session-link-helpdesk'
    | 'session-faq-link'

    // link preview (staged)
    | `link-preview-${'loading' | 'image' | 'title' | 'close'}`

    // spacers
    | `spacer-${'xxs' | 'xs' | 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '3xl'}`

    // modules profile name
    | 'module-conversation__user__profile-name'
    | 'module-message-search-result__header__name__profile-name'
    | 'module-message__author__profile-name'
    | 'module-contact-name__profile-name'

    // network page
    | 'staking-reward-pool-amount'
    | 'market-cap-amount'
    | 'learn-about-staking-link'
    | 'swarm-image'
    | 'sent-price'
    | 'tooltip-info'
    | 'tooltip'
    | 'network-secured-amount'
    | 'learn-more-network-link'
    | 'your-swarm-amount'
    | 'nodes-securing-amount'

    // Session CTA
    | 'cta-body'
    | 'cta-heading'
    | 'cta-heading-pro-badge'
    | `cta-list-item-${number}`

    // to sort
    | 'restore-using-recovery'
    | 'link-device'
    | 'join-community-conversation'
    | 'audio-player'
    | 'select-contact'
    | 'contact' // this is way too generic
    | 'contact-status'
    | 'version-warning'
    | 'reveal-recovery-phrase'
    | 'secure-account-banner'
    | 'secure-account-next'
    | 'secure-account-previous'
    | 'secure-account-close'
    | 'secure-account-set-password'
    | 'secure-account-skip-set-password'
    | 'secure-account-skip-snooze'
    | 'secure-account-step-recovery-password'
    | 'secure-account-step-app-password'
    | 'password-forget-warning'
    | 'export-backup-settings-row'
    | 'export-backup-settings-button'
    | 'export-backup-settings-text'
    | 'export-backup-settings-sub-text'
    | 'export-backup-button'
    | 'export-backup-password-input'
    | 'export-backup-result'
    | 'restore-backup-button'
    | 'restore-backup-choose-button'
    | 'restore-backup-password-input'
    | 'restore-backup-status'
    | 'restore-backup-progress'
    | 'confirm-nickname'
    | 'context-menu-item'
    | 'your-qr-code'
    | 'session-recovery-password'
    | 'copy-button-account-id'
    | 'path-light-svg'
    | 'group-member-name'
    | 'chooser-invite-friend'
    | 'your-account-id'
    | 'hide-recovery-phrase-toggle'
    | 'reveal-recovery-phrase-toggle'
    | 'hide-password-input-toggle'
    | 'reveal-password-input-toggle'
    | 'empty-conversation'
    | 'session-error-message'
    | 'hide-input-text-toggle'
    | 'show-input-text-toggle'
    | 'save-button-profile-update'
    | 'copy-button-profile-update'
    | 'delete-message-request'
    | 'accept-message-request'
    | 'mentions-container'
    | 'mentions-container-row'
    | 'session-id-signup'
    | 'search-contacts-field'
    | 'search-input'
    | 'three-dot-loading-animation'
    | 'new-session-conversation'
    | 'new-closed-group-name'
    | 'leftpane-primary-avatar'
    | 'img-leftpane-primary-avatar'
    | 'conversation-options-avatar'
    | 'copy-sender-from-details'
    | 'copy-msg-from-details'
    | 'msg-link-preview-title'
    | 'modal-heading'
    | 'modal-description'
    | 'modal-warning'
    | 'error-message'
    | 'group-not-updated-30-days-banner'
    | 'delete-from-details'
    | 'avatar-placeholder'
    | `input-releases-${ReleaseChannels}`
    | `label-releases-${ReleaseChannels}`
    | 'tooltip-character-count'
    | `${MenuOption}-menu-option`
    | `${MenuOptionDetails}-menu-option`
    | `${NotificationButtons}`
    | `${NotificationRadioButtons}`
    | `avatar-${Avatars}`
    | `pro-badge-${ProBadges}`
    | `pro-message-feature-${ProMessageFeatureItems}`
    // empty msg view ids
    | 'empty-msg-view-account-created'
    | 'empty-msg-view-welcome'
    | 'last-updated-timestamp'
    | 'account-id-pill'
    // Once the whole app have datatestId when required, this `invalid-data-testid` will be removed
    | 'invalid-data-testid';

  interface HTMLAttributes {
    'data-testid'?: SessionDataTestId;
  }
}
