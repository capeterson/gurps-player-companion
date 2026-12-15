interface ListQueryState {
  data: unknown;
  isPending: boolean;
  isError: boolean;
  isRefetchError: boolean;
  fetchStatus: 'fetching' | 'paused' | 'idle';
  refetch: () => unknown;
}

/**
 * Loading, offline, error and stale states for a security list. Renders nothing
 * once the list is loaded and current; `noun` is e.g. "API keys".
 */
export function SecurityListStatus({ query, noun }: { query: ListQueryState; noun: string }) {
  const offline = query.fetchStatus === 'paused';
  const retry = (
    <button type="button" className="btn btn-xs" onClick={() => void query.refetch()}>
      Retry
    </button>
  );

  if (query.data === undefined) {
    if (query.isError) {
      return (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-error">
          <span>{`Couldn't load ${noun}.`}</span>
          {retry}
        </div>
      );
    }
    if (offline) {
      return (
        <output className="block text-xs text-base-content/70">
          {`You're offline. ${noun[0]?.toUpperCase()}${noun.slice(1)} will load when you reconnect.`}
        </output>
      );
    }
    if (query.isPending) {
      return <output className="block text-xs text-base-content/70">{`Loading ${noun}…`}</output>;
    }
    return null;
  }

  if (query.isRefetchError) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-warning">
        <span>{`Couldn't refresh ${noun}. This list may be out of date.`}</span>
        {retry}
      </div>
    );
  }
  if (offline) {
    return (
      <output className="block text-xs text-base-content/70">
        {`You're offline. This list of ${noun} may be out of date.`}
      </output>
    );
  }
  return null;
}
