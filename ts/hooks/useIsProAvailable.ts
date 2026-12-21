import { getFeatureFlagMemo } from '../state/ducks/types/releasedFeaturesReduxTypes';

export function getIsProAvailableMemo() {
  return !!getFeatureFlagMemo('proAvailable');
}
