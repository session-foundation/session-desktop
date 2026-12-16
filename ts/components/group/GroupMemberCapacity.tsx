import styled from 'styled-components';
import { GroupMemberLimit, type CapacityLevel } from '../../session/utils/GroupMemberLimit';
import { formatNumber } from '../../util/i18n/formatting/generics';

const levelColor: Record<CapacityLevel, string> = {
  normal: 'var(--primary-color)',
  nearlyFull: 'var(--warning-color)',
  full: 'var(--danger-color)',
};

/**
 * The bar's level as a value that doesn't depend on the language or the theme, so that UI tests can
 * read it.
 */
const levelTestValue: Record<CapacityLevel, string> = {
  normal: 'normal',
  nearlyFull: 'near-limit',
  full: 'at-limit',
};

const StyledCapacity = styled.div`
  display: flex;
  flex-direction: row;
  justify-content: center;
  align-items: center;
  gap: var(--margins-sm);
  width: 100%;
  padding: 0 var(--margins-lg);
  margin-bottom: var(--margins-sm);
`;

const StyledCount = styled.span<{ $full: boolean }>`
  font-size: var(--font-size-sm);
  color: ${props => (props.$full ? 'var(--danger-color)' : 'var(--text-secondary-color)')};
`;

const StyledTrack = styled.div`
  width: 80px;
  flex-shrink: 0;
  height: 4px;
  border-radius: 2px;
  background: var(--borders-color);
  overflow: hidden;
`;

const StyledFill = styled.div<{ $color: string; $percent: number }>`
  height: 100%;
  width: ${props => props.$percent}%;
  background: ${props => props.$color};
`;

/**
 * A compact "{total}/{limit}" followed by a short progress bar, centred on one row directly above
 * the screen's search field. On the invite and create screens `total` includes the contacts
 * selected so far. The count is only red at or over the limit; the bar turns orange first, in the
 * last 20%.
 */
export function GroupMemberCapacity({ total, limit }: { total: number; limit: number }) {
  const level = GroupMemberLimit.capacityLevel(total, limit);
  const percent = limit > 0 ? Math.min(total / limit, 1) * 100 : 100;

  return (
    <StyledCapacity>
      <StyledCount $full={level === 'full'} data-testid="group-member-count">
        {`${formatNumber(total)}/${formatNumber(limit)}`}
      </StyledCount>
      <StyledTrack data-testid="group-member-count-bar" data-state={levelTestValue[level]}>
        <StyledFill $color={levelColor[level]} $percent={percent} />
      </StyledTrack>
    </StyledCapacity>
  );
}
