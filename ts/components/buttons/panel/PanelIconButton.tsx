import styled from 'styled-components';

import type { ReactNode, SessionDataTestId } from 'react';
import {
  PanelButton,
  PanelButtonProps,
  PanelButtonText,
  PanelButtonTextWithSubText,
  StyledContent,
  type PanelButtonSubtextProps,
} from './PanelButton';
import { LucideIcon } from '../../icon/LucideIcon';
import { IconSizeToPxStr, SessionIcon } from '../../icon/SessionIcon';
import type { SessionIconType } from '../../icon';
import type { WithLucideUnicode } from '../../icon/lucide';
import { StyledPanelButtonSeparator } from './StyledPanelButtonGroupSeparator';
import type { TrArgs } from '../../../localization/localeTools';
import { ProIconButton } from '../ProButton';

type PanelIconButtonProps = Omit<PanelButtonProps, 'children' | 'subText' | 'subTextDataTestId'> & {
  iconElement: ReactNode;
  color?: string;
  /**
   * `rawText` is for copy that has no token yet: it is English only, so it must get a token before
   * release.
   */
  text: TrArgs | { rawText: string };
  rowReverse?: boolean;
};

const IconContainer = styled.div<{ $rowReverse?: boolean }>`
  flex-shrink: 0;
  margin: ${props =>
    props.$rowReverse
      ? '0 var(--margins-sm) 0 var(--margins-lg)'
      : '0 var(--margins-lg) 0 var(--margins-sm)'};
  padding: 0;
`;

export const PanelIconButton = (
  props: PanelIconButtonProps | (PanelIconButtonProps & PanelButtonSubtextProps)
) => {
  const { text, color, disabled = false, onClick, rowReverse, dataTestId } = props;

  const subTextProps =
    'subText' in props
      ? {
          subText: props.subText,
          subTextDataTestId: props.subTextDataTestId,
          subTextColorOverride: props.subTextColorOverride,
        }
      : undefined;

  const textProps = 'rawText' in text ? { label: text.rawText } : { text };

  return (
    <>
      <PanelButton
        disabled={disabled}
        onClick={onClick}
        dataTestId={dataTestId}
        color={color}
        style={{ minHeight: '55px' }}
      >
        <StyledContent disabled={disabled} $rowReverse={rowReverse}>
          <IconContainer $rowReverse={rowReverse}>{props.iconElement}</IconContainer>
          {subTextProps ? (
            <PanelButtonTextWithSubText
              {...textProps}
              textDataTestId={props.dataTestId}
              subText={subTextProps.subText}
              subTextDataTestId={subTextProps.subTextDataTestId}
              color={color}
              subTextColorOverride={subTextProps.subTextColorOverride}
            />
          ) : (
            <PanelButtonText {...textProps} textDataTestId={props.dataTestId} />
          )}
        </StyledContent>
      </PanelButton>
      <StyledPanelButtonSeparator />
    </>
  );
};

export const PanelIconLucideIcon = ({ unicode }: WithLucideUnicode) => {
  // we shouldn't need to provide a color here, as the Icon should match what the PanelButton color is.
  return <LucideIcon unicode={unicode} iconSize={'large'} />;
};

/**
 * The PRO badge as a row icon. It has the small size of the badge on the "Session Pro" row of the
 * main settings, and is centred in a box as wide as the other row icons, so that the row's text
 * lines up with theirs. The badge is wider than that box and overflows it evenly on both sides.
 */
export const PanelIconProBadge = ({ dataTestId }: { dataTestId: SessionDataTestId }) => {
  return (
    <div style={{ width: IconSizeToPxStr.large, display: 'flex', justifyContent: 'center' }}>
      <ProIconButton iconSize="small" onClick={undefined} dataTestId={dataTestId} />
    </div>
  );
};

export const PanelIconSessionLegacyIcon = ({
  iconType,
  iconColor,
}: {
  iconType: SessionIconType;
  iconColor: string;
}) => {
  return <SessionIcon iconType={iconType} iconSize="large" iconColor={iconColor} />;
};
