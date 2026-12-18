// Sentry event → issues.event contract: whitelisted fields only (vars, registers, debugmeta, _meta, packages,
// sdkUpdates are not copied), limits on heavy parts and a size budget for the whole response. Pure function (ADR 0008).

export const MAX_EVENT_BYTES = 900 * 1024;
export const CONTEXT_RADIUS = 2; // ≤ 5 context lines: lineNo ± 2
export const MAX_BREADCRUMBS = 100;
export const MAX_CRUMB_DATA = 1024;
export const MAX_REQUEST_DATA = 4096;
// A minified JS source line can be huge; without its own limit five lines would eat the budget.
const MAX_LINE = 300;
const MAX_TEXT = 1024;
const MAX_MESSAGE = 8192;
const MAX_TAGS = 200;
const MAX_HEADERS = 100;
const MAX_VALUES = 50;
const MAX_THREADS = 100;
// Budget step: a long stack is shrunk to this many frames of head and tail.
const FRAMES_KEEP = 50;
const REMOVED = ['debugmeta', '_meta', 'packages', 'sdkUpdates'];

const bytes = (v) => Buffer.byteLength(typeof v === 'string' ? v : JSON.stringify(v));
const num = (v) =>
  typeof v === 'number' && Number.isFinite(v)
    ? v
    : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))
      ? Number(v)
      : null;

/** UTF-8 byte truncation (with "…", no more than max) without half a character at the end. */
function cutBytes(s, max) {
  if (Buffer.byteLength(s) <= max) {
    return s;
  }
  return `${Buffer.from(s)
    .subarray(0, max - 3)
    .toString()
    .replace(/\uFFFD+$/, '')}…`;
}

/** { version, shortVersion } | null: Sentry returns a release as an object, older responses as a string. */
export function toRelease(r) {
  if (typeof r === 'string' && r) {
    return { version: r.slice(0, MAX_TEXT), shortVersion: r.slice(0, MAX_TEXT) };
  }
  if (!r || typeof r !== 'object' || !r.version) {
    return null;
  }
  const version = String(r.version).slice(0, MAX_TEXT);
  return { version, shortVersion: r.shortVersion ? String(r.shortVersion).slice(0, MAX_TEXT) : version };
}

export function trimEvent(raw, { maxBytes = MAX_EVENT_BYTES } = {}) {
  const ev = raw && typeof raw === 'object' ? raw : {};
  const truncated = {};
  const mark = (key, n = 1) => {
    truncated[key] = (truncated[key] || 0) + n;
  };

  const text = (v, max = MAX_TEXT) => {
    if (v == null) {
      return null;
    }
    const s = typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (s.length <= max) {
      return s;
    }
    mark('strings');
    return `${s.slice(0, max).replace(/[\uD800-\uDBFF]$/, '')}…`;
  };
  const pairs = (list, max) => {
    const arr = Array.isArray(list) ? list.filter((p) => Array.isArray(p)) : [];
    if (arr.length > max) {
      mark('pairs', arr.length - max);
    }
    return arr.slice(0, max).map(([k, v]) => [text(k), text(v)]);
  };
  const entry = (type) => (Array.isArray(ev.entries) ? ev.entries : []).find((e) => e?.type === type)?.data;
  // The Sentry UI shows the stack newest-first for all platforms except python (research/sentry-api-mvp §4).
  const newestFirst = ev.platform !== 'python';
  const order = (arr) => (newestFirst ? arr.slice().reverse() : arr);

  function frame(f) {
    if (f?.vars && typeof f.vars === 'object' && Object.keys(f.vars).length > 0) {
      mark('vars');
    }
    if (f?.registers) {
      mark('registers');
    }
    const lineNo = num(f?.lineNo);
    let context = (Array.isArray(f?.context) ? f.context : []).filter((c) => Array.isArray(c) && num(c[0]) !== null);
    const near = lineNo === null ? [] : context.filter(([n]) => Math.abs(num(n) - lineNo) <= CONTEXT_RADIUS);
    if (near.length < context.length) {
      mark('context');
    }
    context = near.slice(0, CONTEXT_RADIUS * 2 + 1).map(([n, s]) => {
      const line = s == null ? '' : String(s);
      if (line.length > MAX_LINE) {
        mark('lines');
      }
      return [num(n), line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}…` : line];
    });
    return {
      filename: text(f?.filename),
      function: text(f?.function),
      lineNo,
      colNo: num(f?.colNo),
      inApp: f?.inApp === true,
      context,
      module: text(f?.module),
      absPath: text(f?.absPath),
    };
  }
  const frames = (st) => {
    if (st?.registers) {
      mark('registers');
    }
    return order((Array.isArray(st?.frames) ? st.frames : []).map(frame));
  };
  const capList = (arr, max, key) => {
    const list = Array.isArray(arr) ? arr : [];
    if (list.length > max) {
      mark(key, list.length - max);
    }
    return list.slice(0, max);
  };

  // --- exception (or a message's lone stacktrace, as a value without a type) ---
  let values = capList(entry('exception')?.values, MAX_VALUES, 'exceptions').map((v) => ({
    type: text(v?.type),
    value: text(v?.value, MAX_MESSAGE),
    mechanism:
      v?.mechanism && typeof v.mechanism === 'object'
        ? {
            type: text(v.mechanism.type),
            handled: typeof v.mechanism.handled === 'boolean' ? v.mechanism.handled : null,
          }
        : null,
    frames: frames(v?.stacktrace),
  }));
  const bare = entry('stacktrace');
  if (values.length === 0 && bare) {
    values = [{ type: null, value: null, mechanism: null, frames: frames(bare) }];
  }

  const threadValues = capList(entry('threads')?.values, MAX_THREADS, 'threads').map((th) => ({
    id: th?.id == null ? null : text(th.id),
    name: text(th?.name),
    current: th?.current === true,
    crashed: th?.crashed === true,
    frames: frames(th?.stacktrace),
  }));

  // --- breadcrumbs: the last MAX_BREADCRUMBS, each one's data ≤ 1 KiB ---
  const crumbsAll = Array.isArray(entry('breadcrumbs')?.values) ? entry('breadcrumbs').values : [];
  if (crumbsAll.length > MAX_BREADCRUMBS) {
    truncated.breadcrumbs = { total: crumbsAll.length, kept: MAX_BREADCRUMBS };
  }
  const breadcrumbs = crumbsAll.slice(-MAX_BREADCRUMBS).map((b) => {
    let data = b?.data && typeof b.data === 'object' ? b.data : null;
    if (data && bytes(data) > MAX_CRUMB_DATA) {
      mark('breadcrumbData');
      data = { truncated: true };
    }
    return {
      type: text(b?.type),
      category: text(b?.category),
      level: text(b?.level),
      message: text(b?.message, MAX_TEXT * 2),
      timestamp: Number.isFinite(b?.timestamp) ? b.timestamp : text(b?.timestamp),
      data,
    };
  });

  // --- request: cookies and env are not returned; data ≤ 4 KiB ---
  const rq = entry('request');
  let request = null;
  if (rq && typeof rq === 'object') {
    let data = rq.data ?? null;
    if (data !== null) {
      const s = typeof data === 'string' ? data : JSON.stringify(data);
      if (bytes(s) > MAX_REQUEST_DATA) {
        mark('requestData');
        data = cutBytes(s, MAX_REQUEST_DATA);
      }
    }
    request = {
      method: text(rq.method),
      url: text(rq.url, MAX_TEXT * 2),
      query: Array.isArray(rq.query) ? pairs(rq.query, MAX_HEADERS) : text(rq.query, MAX_TEXT * 2),
      fragment: text(rq.fragment),
      data,
      headers: pairs(rq.headers, MAX_HEADERS),
      inferredContentType: text(rq.inferredContentType),
    };
  }

  const msgEntry = entry('message');
  const ctx = (c, device = false) =>
    c && typeof c === 'object'
      ? {
          name: text(device ? c.model || c.family || c.name : c.name),
          version: device ? text(c.arch) : text(c.version),
        }
      : null;
  const u = ev.user && typeof ev.user === 'object' ? ev.user : null;

  const out = {
    eventID: text(ev.eventID ?? ev.id),
    dateCreated: text(ev.dateCreated),
    title: text(ev.title),
    message: text(
      (typeof ev.message === 'string' && ev.message) || msgEntry?.formatted || msgEntry?.message || null,
      MAX_MESSAGE,
    ),
    platform: text(ev.platform),
    tags: capList(ev.tags, MAX_TAGS, 'tags').map((tg) => ({ key: text(tg?.key), value: text(tg?.value) })),
    user: u
      ? {
          id: text(u.id),
          email: text(u.email),
          username: text(u.username),
          ipAddress: text(u.ip_address ?? u.ipAddress),
          name: text(u.name),
        }
      : null,
    request,
    exception: { values: order(values) },
    breadcrumbs,
    contexts: {
      os: ctx(ev.contexts?.os),
      browser: ctx(ev.contexts?.browser),
      runtime: ctx(ev.contexts?.runtime),
      device: ctx(ev.contexts?.device, true),
    },
    release: toRelease(ev.release),
    previousEventID: text(ev.previousEventID),
    nextEventID: text(ev.nextEventID),
    truncated,
  };
  if (threadValues.length > 0) {
    out.threads = { values: threadValues };
  }
  const removed = REMOVED.filter((k) => (k === 'debugmeta' ? entry(k) : ev[k]) != null);
  if (removed.length > 0) {
    truncated.removed = removed;
  }

  return fitBudget(out, maxBytes, mark);
}

/**
 * Step-by-step shrinking to maxBytes: from the least valuable to the most. The last resort is an event without stacks,
 * breadcrumbs and request: such a response is guaranteed small (all strings are already bounded).
 */
function fitBudget(out, maxBytes, mark) {
  const stacks = () => [...out.exception.values, ...(out.threads?.values ?? [])];
  const steps = [
    () => {
      for (const th of out.threads?.values ?? []) {
        if (!th.crashed && !th.current && th.frames.length > 0) {
          mark('threadFrames', th.frames.length);
          th.frames = [];
        }
      }
    },
    () => {
      if (out.threads) {
        mark('threads', out.threads.values.length);
        delete out.threads;
      }
    },
    () => cutCrumbs(out, 30),
    () => dropContext(stacks(), (f) => !f.inApp, mark),
    () => {
      for (const s of stacks()) {
        if (s.frames.length > FRAMES_KEEP * 2) {
          mark('frames', s.frames.length - FRAMES_KEEP * 2);
          s.frames = [...s.frames.slice(0, FRAMES_KEEP), ...s.frames.slice(-FRAMES_KEEP)];
        }
      }
    },
    () => {
      if (out.request) {
        out.request.headers = [];
        out.request.data = null;
        mark('requestData');
      }
    },
    () => dropContext(stacks(), () => true, mark),
    () => cutCrumbs(out, 0),
  ];
  for (const step of steps) {
    if (bytes(out) <= maxBytes) {
      return out;
    }
    out.truncated.size = true;
    step();
  }
  if (bytes(out) <= maxBytes) {
    return out;
  }
  mark(
    'frames',
    stacks().reduce((n, s) => n + s.frames.length, 0),
  );
  out.exception.values = out.exception.values.slice(0, 3).map((v) => ({ ...v, frames: [] }));
  out.tags = out.tags.slice(0, 20);
  out.request = null;
  delete out.threads;
  return out;
}

function cutCrumbs(out, keep) {
  if (out.breadcrumbs.length > keep) {
    const total = out.truncated.breadcrumbs?.total ?? out.breadcrumbs.length;
    out.breadcrumbs = keep > 0 ? out.breadcrumbs.slice(-keep) : [];
    out.truncated.breadcrumbs = { total, kept: out.breadcrumbs.length };
  }
}

function dropContext(stacks, pick, mark) {
  for (const s of stacks) {
    for (const f of s.frames) {
      if (pick(f) && f.context.length > 0) {
        mark('context');
        f.context = [];
      }
    }
  }
}
