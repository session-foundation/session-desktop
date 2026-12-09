/**
 * The media gallery loads its items one page at a time. A fetch asks for one message more than
 * the page it shows, which tells us if there is an older page without a separate count query.
 */
export function limitToFetch(limit: number): number {
  return limit + 1;
}

/**
 * Splits the result of a fetch made with `limitToFetch(limit)` into the messages to show and
 * whether older messages exist.
 */
export function takePage<T>(rows: Array<T>, limit: number): { rows: Array<T>; hasMore: boolean } {
  return { rows: rows.slice(0, limit), hasMore: rows.length > limit };
}

/**
 * Returns the limit to request once the end of the list is reached.
 * The limit only grows when the last fetch was made with the current limit and reported older
 * messages, so reaching the end several times while a fetch is running asks for a single page.
 */
export function nextLimit({
  requested,
  loaded,
  hasMore,
  pageSize,
}: {
  /** the limit the gallery currently asks for */
  requested: number;
  /** the limit used by the last fetch that completed */
  loaded: number;
  /** whether that fetch reported older messages */
  hasMore: boolean;
  pageSize: number;
}): number {
  if (!hasMore || loaded !== requested) {
    return requested;
  }
  return requested + pageSize;
}
