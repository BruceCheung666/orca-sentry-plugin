// Роутер экранов панели (ADR 0011): маршрут — { name, params }, текущий и стек «Назад» живут в самом роутере, а не в
// location.hash/history — во фрейме Orca они не проверены. Модуль без DOM и импортов: тесты берут его как есть.

// Известные экраны: params, идущие в путь (по порядку), и в query. Новый экран — строка здесь + вьюха в views/ + запись в shell.js.
const ROUTES = {
  issues: { path: [], query: [] },
  issue: { path: ['id'], query: ['event'] },
  connections: { path: [], query: [] },
};
export const DEFAULT_ROUTE = 'issues';
const MAX_STACK = 50;

/** Маршрут с нормализованными params: только известные ключи экрана, пустые отброшены. Неизвестный экран → issues. */
export function route(name, params = {}) {
  const spec = ROUTES[name];
  if (!spec) {
    return { name: DEFAULT_ROUTE, params: {} };
  }
  const known = {};
  for (const key of [...spec.path, ...spec.query]) {
    if (params?.[key] != null && params[key] !== '') {
      known[key] = String(params[key]);
    }
  }
  return { name, params: known };
}

/** { name: 'issue', params: { id: '42', event: 'latest' } } → 'issue/42?event=latest'. */
export function routeToString({ name, params = {} }) {
  const spec = ROUTES[name] ?? ROUTES[DEFAULT_ROUTE];
  const path = [name, ...spec.path.map((key) => encodeURIComponent(params[key] ?? ''))];
  const query = spec.query.filter((key) => params[key] != null && params[key] !== '');
  const search = query.map((key) => `${key}=${encodeURIComponent(params[key])}`).join('&');
  return search ? `${path.join('/')}?${search}` : path.join('/');
}

/** Обратное к routeToString; неизвестный экран, нет обязательного сегмента пути или битая строка → issues. */
export function parseRoute(text) {
  try {
    const [pathPart, search = ''] = String(text ?? '')
      .replace(/^[#/]+/, '')
      .split('?');
    const [name, ...segments] = pathPart.split('/');
    const spec = ROUTES[name];
    if (!spec || segments.length !== spec.path.length || segments.some((s) => s === '')) {
      return route(DEFAULT_ROUTE);
    }
    const params = Object.fromEntries(spec.path.map((key, i) => [key, decodeURIComponent(segments[i])]));
    for (const pair of search.split('&')) {
      const [key, value = ''] = pair.split('=');
      if (spec.query.includes(key)) {
        params[key] = decodeURIComponent(value);
      }
    }
    return route(name, params);
  } catch {
    return route(DEFAULT_ROUTE);
  }
}

const toRoute = (next) => (typeof next === 'string' ? parseRoute(next) : route(next?.name, next?.params));

/**
 * Роутер: `go` кладёт текущий маршрут в стек и рисует новый, `back` достаёт из стека (пустой → fallback),
 * `replace` — перенаправление без истории и отрисовки (вьюха сама вернёт узел), `update` — правка params
 * текущего маршрута без отрисовки (смена события в карточке). Рисует функция, зарегистрированная `mount`.
 */
export function createRouter(initial = DEFAULT_ROUTE) {
  let renderer = null;
  const router = {
    current: toRoute(initial),
    stack: [],
    mount(fn) {
      renderer = fn;
    },
    render() {
      return renderer?.();
    },
    go(next) {
      const target = toRoute(next);
      if (routeToString(target) !== routeToString(router.current)) {
        router.stack.push(router.current);
        router.stack.splice(0, router.stack.length - MAX_STACK);
      }
      router.current = target;
      return router.render();
    },
    back(fallback = DEFAULT_ROUTE) {
      router.current = router.stack.pop() ?? toRoute(fallback);
      return router.render();
    },
    replace(next) {
      router.current = toRoute(next);
    },
    update(params) {
      router.current = route(router.current.name, { ...router.current.params, ...params });
    },
  };
  return router;
}

export const router = createRouter();
