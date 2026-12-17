// Обёртка над @tanstack/query-core поверх транспорта плагина (ADR 0014 п. 5). Единственный модуль kit, импортирующий
// вендор: ключ запроса = [имя хендлера, вход] — ровно то, что уйдёт в request; вьюхи не знают внутренностей query-core.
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

// Владелец focusManager-слушателя (он общий на страницу): destroy сбрасывает его, только если слушатель ещё наш.
let focusOwner = null;

/** Повтор только для перечисленных кодов и не больше max раз: (failureCount, error) => boolean. */
export function retryByCode({ codeOf, codes, max }) {
  // failureCount — число уже случившихся сбоев: первый сбой приходит с 0.
  return (failureCount, error) => failureCount < max && codes.includes(codeOf(error));
}

// undefined в опциях перекрыл бы умолчания клиента, поэтому пустые поля выбрасываются.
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

/** Узкий срез результата: вьюхи не зависят от формы QueryObserverResult. Объект кешируется по результату query-core. */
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
 * @param {(name: string, input: object, timeoutMs?: number) => Promise<unknown>} o.request транспорт плагина
 * @param {(name: string, fn: (payload: unknown) => void) => (() => void) | void} [o.on] события воркера
 * @param {(failureCount: number, error: unknown) => boolean} [o.retry] политика повторов; по умолчанию — без
 * @param {(name: string) => number | undefined} [o.timeoutOf] таймаут запроса по имени хендлера
 * @param {{ staleTime?: number, gcTime?: number }} [o.defaults]
 * @param {{ window: Window, document: Document } | false} [o.focus] источник событий показа; false — без них
 * @param {{ debug: Function }} [o.log]
 */
export function createQueryKit({ request, on, retry, timeoutOf, defaults = {}, focus, log } = {}) {
  const queryFn =
    (cursorField = 'cursor') =>
    ({ queryKey: [name, input], pageParam }) =>
      request(name, pageParam === undefined ? input : { ...input, [cursorField]: pageParam }, timeoutOf?.(name));

  // networkMode 'always': запрос идёт к воркеру по IPC, navigator.onLine фрейма к нему отношения не имеет.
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

  // focus окна и показ документа будят запросы; blur фокус НЕ снимает: клик в терминал Orca при видимой панели не
  // должен ставить повторы на паузу. Свой слушатель ставится до mount(): иначе focusManager возьмёт умолчание.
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

  // Секрет во входе мутации (токен): запись с variables выбрасывается из MutationCache на success/error. В памяти
  // наблюдателя (handle) variables живут до reset, следующего mutate или destroy компонента; в storage/логи не уходят.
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
      // Уведомления query-core приходят синхронно (в том числе из subscribe) — слушателю нужен асинхронный вызов.
      notifyManager.batchCalls(() => {
        const current = observer.getCurrentResult();
        if (alive && current !== last) {
          last = current;
          try {
            listener(read(current));
          } catch (e) {
            // Иначе исключение оборвало бы flush notifyManager и остальные уведомления пачки пропали бы.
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

    // secret: true — токен во входе: meta.secret (по ней запись выбрасывается из MutationCache на success/error).
    mutation(opts) {
      const call = (fn) => fn && ((...args) => fn(...args.slice(0, -1), kit));
      const observer = new MutationObserver(
        client,
        compact({
          mutationKey: [opts.name],
          mutationFn: (vars) => request(opts.name, vars, timeoutOf?.(opts.name)),
          retry: 0,
          meta: { ...opts.meta, ...(opts.secret ? { secret: true } : {}) },
          // Колбэки query-core получают последним аргументом контекст клиента — kit подставляет себя.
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
        // Отвязка наблюдателя; уже идущая мутация не отменяется, её колбэки (кеш) сработают.
        destroy: () => observer.reset(),
      };
    },

    fetch: (key, opts) =>
      client.fetchQuery(compact({ queryKey: key, staleTime: opts?.staleTime, gcTime: opts?.gcTime })),
    get: (key) => client.getQueryData(key),
    // Запросы без данных пропускаются: updater всегда получает данные, а не undefined.
    set: (prefix, updater) =>
      client.setQueriesData({ queryKey: prefix }, (old) => (old === undefined ? undefined : updater(old))),
    invalidate: (...prefixes) =>
      Promise.all(prefixes.map((queryKey) => client.invalidateQueries({ queryKey }))).then(() => {}),
    // Только активные: обновляется то, что на экране, а не всё закешированное по префиксу.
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
      // match получает meta чужих мутаций того же имени — его сбой не должен ронять подсчёт и flush уведомлений.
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
        // Синхронный сбой ловит listen(); асинхронный — здесь.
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
