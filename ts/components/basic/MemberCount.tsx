import type { SessionDataTestId } from 'react';
import styled from 'styled-components';

import { tr } from '../../localization/localeTools';

const StyledMemberCount = styled.span`
  flex-shrink: 0;
  font-weight: 400;
  color: var(--text-secondary-color);
`;

/**
 * The number of members of a group, to be shown next to a title. Shows nothing when there are none.
 */
export const MemberCount = ({
  count,
  dataTestId,
}: {
  count: number;
  dataTestId: SessionDataTestId;
}) => {
  if (!count) {
    return null;
  }

  const label = tr('members', { count });

  return (
    <StyledMemberCount title={label} aria-label={label} data-testid={dataTestId}>
      ({count})
    </StyledMemberCount>
  );
};
