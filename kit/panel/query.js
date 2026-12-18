// A wrapper over @tanstack/query-core on top of the plugin transport (ADR 0014 item 5). The only kit module that imports
// the vendor: query key = [handler name, input] — exactly what goes into request; views do not know query-core internals.
import {
  InfiniteQueryObserver,
  MutationObserver,
  QueryClient,
  QueryObserver,
  focusManager,
  keepPreviousData,
  matchQuery,
  notifyManager,
} from '../../panel/vendor/query-core/index.js';
import { report } from './report.js';

// Owner of the focusManager listener (shared per page): destroy resets it only if the listener is still ours.
let focusOwner = null;

/** Retry only for the listed codes and at most max times: (failureCount, error) => boolean. */
export function retryByCode({ codeOf, codes, max }) {
  // failureCount is the number of failures already happened: the first failure arrives with 0.
  return (failureCount, error) => failureCount < max && codes.includes(codeOf(error));
}

// undefined in options would override the client defaults, so empty fields are dropped.
const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

const queryOptions = (o) =>
  compact({
    queryKey: o.key,
    enabled: o.enabled,
    staleTime: o.staleTime,
    gcTime: o.gcTime,
    refetchOnWindowFocus: !!o.refetchOnFocus,
    placeholderData: o.keepPrevious ? keepPreviousData : undefined,
  });

/** A narrow result slice: views do not depend on the shape of QueryObserverResult. The object is cached per query-core result. */
function resultReader() {
  let src;
  let out;
  return (r) => {
    if (r !== src) {
      src = r;
      out = { status: r.status, fetching: r.isFetching, data: r.data, error: r.error, updatedAt: r.dataUpdatedAt };
    }
    return out;
  };
}

/**
 * @param {object} o
 * @param {(name: string, input: object, timeoutMs?: number) => Promise<unknown>} o.request plugin transport
 * @param {(name: string, fn: (payload: unknown) => void) => (() => void) | void} [o.on] worker events
 * @param {(failureCount: number, error: unknown) => boolean} [o.retry] retry policy; none by default
 * @param {(name: string) => number | undefined} [o.timeoutOf] request timeout by handler name
 * @param {{ staleTime?: number, gcTime?: number }} [o.defaults]
 * @param {{ window: Window, document: Document } | false} [o.focus] source of show events; false — none
 * @param {{ debug: Function }} [o.log]
 */
export function createQueryKit({ request, on, retry, timeoutOf, defaults = {}, focus, log } = {}) {
  const queryFn =
    (cursorField = 'cursor') =>
    ({ queryKey: [name, input], pageParam }) =>
      request(name, pageParam === undefined ? input : { ...input, [cursorField]: pageParam }, timeoutOf?.(name));

  // networkMode 'always': the request goes to the worker over IPC; the frame's navigator.onLine is irrelevant to it.
  const client = new QueryClient({
    defaultOptions: {
      queries: compact({
        queryFn: queryFn(),
        networkMode: 'always',
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        staleTime: defaults.staleTime ?? 0,
        gcTime: defaults.gcTime,
        structuralSharing: true,
        retry: retry ?? false,
      }),
      mutations: { networkMode: 'always', retry: 0 },
    },
  });
  const queryCache = client.getQueryCache();
  const mutationCache = client.getMutationCache();
  const cleanups = new Set();
  let destroyed = false;

  // Window focus and document show wake queries; blur does NOT clear focus: a click into the Orca terminal while the
  // panel is visible must not pause retries. Our listener is set before mount(): otherwise focusManager takes the default.
  const env = focus === undefined ? { window: globalThis.window, document: globalThis.document } : focus;
  if (env?.window && env.document) {
    focusManager.setEventListener((handleFocus) => {
      const wake = () => handleFocus();
      const shown = () => env.document.visibilityState !== 'hidden' && handleFocus();
      env.window.addEventListener('focus', wake);
      env.document.addEventListener('visibilitychange', shown);
      return () => {
        env.window.removeEventListener('focus', wake);
        env.document.removeEventListener('visibilitychange', shown);
      };
    });
    const mine = Symbol('kit focus');
    focusOwner = mine;
    cleanups.add(() => {
      if (focusOwner === mine) {
        focusOwner = null;
        focusManager.setEventListener(() => {});
      }
    });
  }
  client.mount();

  // A secret in the mutation input (token): the entry with variables is dropped from MutationCache on success/error. In the
  // observer's memory (handle) variables live until reset, the next mutate or component destroy; they never reach storage/logs.
  cleanups.add(
    mutationCache.subscribe((e) => {
      if (e.type === 'updated' && e.mutation.meta?.secret && ['success', 'error'].includes(e.action.type)) {
        mutationCache.remove(e.mutation);
      }
    }),
  );

  const subscribeObserver = (observer, listener) => {
    let alive = true;
    let last;
    const read = resultReader();
    const off = observer.subscribe(
      // query-core notifications arrive synchronously (including from subscribe) — the listener needs an async call.
      notifyManager.batchCalls(() => {
        const current = observer.getCurrentResult();
        if (alive && current !== last) {
          last = current;
          try {
            listener(read(current));
          } catch (e) {
            // Otherwise the exception would abort the notifyManager flush and the rest of the batch would be lost.
            report(log, 'query listener failed', e);
          }
        }
      }),
    );
    return {
      read,
      destroy() {
        if (alive) {
          alive = false;
          off();
        }
      },
    };
  };

  const queryHandle = (observer, listener, rebuild, state) => {
    const { read, destroy } = subscribeObserver(observer, listener);
    return {
      get result() {
        return read(observer.getCurrentResult());
      },
      setKey(key) {
        state.options = { ...state.options, key };
        observer.setOptions(rebuild(state.options));
      },
      refetch: () => observer.refetch({ cancelRefetch: false }).then(read),
      destroy,
    };
  };

  const watchCount = (cache, count, listener) => {
    let alive = true;
    let last;
    const emit = notifyManager.batchCalls(() => {
      const n = count();
      if (alive && n !== last) {
        last = n;
        try {
          listener(n);
        } catch (e) {
          report(log, 'count listener failed', e);
        }
      }
    });
    const off = cache.subscribe(emit);
    emit();
    return () => {
      alive = false;
      off();
    };
  };

  const listen = (event, handle) => {
    if (!on) {
      return () => {};
    }
    let active = true;
    const off = on(event, (payload) => {
      if (!active) {
        return;
      }
      try {
        handle(payload);
      } catch (e) {
        report(log, `event ${event} handler failed`, e);
      }
    });
    const stop = () => {
      active = false;
      off?.();
      cleanups.delete(stop);
    };
    cleanups.add(stop);
    return stop;
  };

  const kit = {
    client,

    observe(opts, listener) {
      const state = { options: opts };
      const observer = new QueryObserver(client, queryOptions(opts));
      return queryHandle(observer, listener, queryOptions, state);
    },

    observeInfinite(opts, listener) {
      const build = (o) => ({
        ...queryOptions(o),
        queryFn: queryFn(o.cursorField),
        initialPageParam: undefined,
        getNextPageParam: (lastPage) => o.next(lastPage),
      });
      const state = { options: opts };
      const observer = new InfiniteQueryObserver(client, build(opts));
      return Object.defineProperties(queryHandle(observer, listener, build, state), {
        hasNext: { get: () => !!observer.getCurrentResult().hasNextPage, enumerable: true },
        fetchNext: { value: () => observer.fetchNextPage({ cancelRefetch: false }).then(() => {}), enumerable: true },
      });
    },

    // secret: true — a token in the input: meta.secret (by it the entry is dropped from MutationCache on success/error).
    mutation(opts) {
      const call = (fn) => fn && ((...args) => fn(...args.slice(0, -1), kit));
      const observer = new MutationObserver(
        client,
        compact({
          mutationKey: [opts.name],
          mutationFn: (vars) => request(opts.name, vars, timeoutOf?.(opts.name)),
          retry: 0,
          meta: { ...opts.meta, ...(opts.secret ? { secret: true } : {}) },
          // query-core callbacks get the client context as the last argument — kit substitutes itself.
          onMutate: opts.onMutate && ((vars) => opts.onMutate(vars, kit)),
          onSuccess: call(opts.onSuccess),
          onError: call(opts.onError),
          onSettled: call(opts.onSettled),
        }),
      );
      return {
        get result() {
          const { status, error } = observer.getCurrentResult();
          return { status, error };
        },
        mutate: (vars) => observer.mutate(vars),
        reset: () => observer.reset(),
        // Detaches the observer; a mutation already in flight is not cancelled, its callbacks (cache) will fire.
        destroy: () => observer.reset(),
      };
    },

    fetch: (key, opts) =>
      client.fetchQuery(compact({ queryKey: key, staleTime: opts?.staleTime, gcTime: opts?.gcTime })),
    get: (key) => client.getQueryData(key),
    // Queries without data are skipped: the updater always receives data, never undefined.
    set: (prefix, updater) =>
      client.setQueriesData({ queryKey: prefix }, (old) => (old === undefined ? undefined : updater(old))),
    invalidate: (...prefixes) =>
      Promise.all(prefixes.map((queryKey) => client.invalidateQueries({ queryKey }))).then(() => {}),
    // Active only: what is on screen gets refreshed, not everything cached under the prefix.
    refetch: (...prefixes) =>
      Promise.all(
        prefixes.map((queryKey) => client.refetchQueries({ queryKey, type: 'active' }, { cancelRefetch: false })),
      ).then(() => {}),
    cancel: (...prefixes) => Promise.all(prefixes.map((queryKey) => client.cancelQueries({ queryKey }))).then(() => {}),

    fetching: (prefixes, listener) =>
      watchCount(
        queryCache,
        () => client.isFetching({ predicate: (q) => prefixes.some((queryKey) => matchQuery({ queryKey }, q)) }),
        listener,
      ),
    mutating: ({ name, match }, listener) => {
      // match receives the meta of other mutations with the same name — its failure must not break the count and the notification flush.
      const matches = (m) => {
        try {
          return !match || !!match(m.meta ?? {});
        } catch (e) {
          report(log, 'mutating match failed', e);
          return false;
        }
      };
      return watchCount(
        mutationCache,
        () =>
          client.isMutating({
            predicate: (m) => (name === undefined || m.options.mutationKey?.[0] === name) && matches(m),
          }),
        listener,
      );
    },

    invalidateOn: (event, map) =>
      listen(event, (payload) => {
        const prefixes = map(payload);
        if (prefixes?.length) {
          kit.invalidate(...prefixes);
        }
      }),
    onEvent: (event, handler) =>
      listen(event, (payload) => {
        // A synchronous failure is caught by listen(); an asynchronous one — here.
        Promise.resolve(handler(payload, kit)).catch((e) => report(log, `event ${event} handler failed`, e));
      }),

    destroy() {
      if (destroyed) {
        return;
      }
      destroyed = true;
      for (const stop of [...cleanups]) {
        stop();
      }
      client.unmount();
      client.clear();
    },
  };
  return kit;
}
