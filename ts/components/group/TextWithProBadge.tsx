import type { SessionDataTestId } from 'react';
import styled from 'styled-components';
import { ProIconButton } from '../buttons/ProButton';

const StyledTextWithProBadge = styled.span`
  display: inline-flex;
  align-items: center;
  gap: var(--margins-xs);
`;

/**
 * Button text with the PRO badge inline, as in "Upgrade to [PRO]" or "Create [PRO] Group". The
 * badge is not clickable, so it can sit inside a button.
 */
export function TextWithProBadge({
  before,
  after,
  badgeDataTestId,
}: {
  before: string;
  after?: string;
  badgeDataTestId: SessionDataTestId;
}) {
  return (
    <StyledTextWithProBadge>
      {before}
      <ProIconButton iconSize="small" onClick={undefined} dataTestId={badgeDataTestId} />
      {after ?? null}
    </StyledTextWithProBadge>
  );
}
