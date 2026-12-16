import { useEffect, useState } from 'react';
import { GroupAdminProProof } from '../session/group/groupAdminProProof';

/**
 * The number of groups we are upgrading now, counted when the calling screen opens. 0 until then.
 */
export function useGroupsUpgradedByUs(): number {
  const [count, setCount] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const countThem = async () => {
      try {
        const counted = await GroupAdminProProof.countGroupsUpgradedByUs();
        if (!cancelled) {
          setCount(counted);
        }
      } catch (e) {
        window.log.warn(`useGroupsUpgradedByUs failed with: ${e.message}`);
      }
    };
    void countThem();
    return () => {
      cancelled = true;
    };
  }, []);

  return count;
}
