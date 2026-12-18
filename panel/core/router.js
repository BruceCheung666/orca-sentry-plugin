// Panel screen router (ADR 0011): a route is { name, params }; the current route and the "Back" stack live in the router
// itself, not in location.hash/history, which are unverified in the Orca frame. No DOM and no imports: tests take it as is.

// Known screens: params that go into the path (in order) and into the query. A new screen is a line here + a view in views/ + an entry in shell.js.
const ROUTES = {
  issues: { path: [], query: [] },
  issue: { path: ['id'], query: ['event'] },
  connections: { path: [], query: [] },
};
export const DEFAULT_ROUTE = 'issues';
const MAX_STACK = 50;

/** Route with normalized params: only the screen's known keys, empty ones dropped. Unknown screen -> issues. */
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

/** Inverse of routeToString; unknown screen, missing required path segment or a malformed string -> issues. */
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
 * Router: `go` pushes the current route onto the stack and renders the new one, `back` pops from the stack (empty -> fallback),
 * `replace` is a redirect without history and rendering (the view returns the node itself), `update` edits the params of
 * the current route without rendering (event change in the card). Rendering is done by the function registered with `mount`.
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
