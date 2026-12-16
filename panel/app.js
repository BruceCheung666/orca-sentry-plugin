// Панель Orca Sentry: plain JS без зависимостей, общий для сайдбара и (позже) таба.
// С воркером (worker/main.mjs) говорит через orca.plugin.request; имена хендлеров инлайнит build.

// Подставляется tools/build.mjs из worker/protocol.mjs — не редактировать руками.
const REQ = /*@protocol*/ {}; /*@end*/

/* ---------- DOM-примитивы: текст только через text node (guardrail 5) ---------- */
const $ = (sel, root = document) => root.querySelector(sel);

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) {
        continue;
      }
      if (k === 'class') {
        el.className = v;
      } else if (k === 'style' && typeof v === 'object') {
        Object.assign(el.style, v);
      } else if (k.startsWith('on')) {
        el.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (k in el && typeof v !== 'string') {
        el[k] = v;
      } else {
        el.setAttribute(k, v === true ? '' : v);
      }
    }
  }
  return append(el, children);
}
function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) {
      continue;
    }
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
const clear = (el) => {
  el.replaceChildren();
  return el;
};

// Статические SVG (stroke 24×24) — единственное место с innerHTML.
const ICONS = {
  bug: '<path d="M8 2l1.9 1.9M16 2l-1.9 1.9M9 7.1V6a3 3 0 0 1 6 0v1.1"/><path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6zM12 20v-9M6.5 9C4.6 8.8 3 7.1 3 5M6 13H2M3 21c0-2.1 1.7-3.9 3.8-4M20.97 5c0 2.1-1.6 3.8-3.5 4M22 13h-4M17.2 17c2.1.1 3.8 1.9 3.8 4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 15.5-6.2L21 8M21 3v5h-5M21 12a9 9 0 0 1-15.5 6.2L3 16M3 21v-5h5"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  alert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/>',
};
function icon(name, size = 14) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [k, v] of Object.entries({
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 2,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  })) {
    s.setAttribute(k, v);
  }
  s.innerHTML = ICONS[name] || '';
  return s;
}

/* ---------- транспорт к воркеру ---------- */
const hasOrca = typeof window.orca !== 'undefined';
// Открыто полноэкранным табом (custom editor), а не панелью сайдбара; ветвления — с табом (ORC-6).
const _IN_TAB = hasOrca && !!window.orca.document;

async function request(name, input, timeoutMs = 30000) {
  if (!hasOrca) {
    throw new Error('Откройте панель внутри Orca');
  }
  input = JSON.parse(JSON.stringify(input ?? {})); // Orca отклоняет undefined во входе как invalid input
  const send = async (name, input) => {
    if (window.orca.plugin?.request) {
      return await window.orca.plugin.request(name, input, { timeoutMs });
    }
    const r = await window.orca.host.call('plugin.request', { name, input, timeoutMs });
    return r.output;
  };
  try {
    const out = await send(name, input);
    // Ответ больше лимита Orca (1 MiB) приходит частями — дочитать и склеить.
    if (!out || typeof out !== 'object' || !out.__parts) {
      return out;
    }
    const { id, count } = out.__parts;
    let text = out.part;
    for (let index = 1; index < count; index++) {
      text += (await send(REQ.answerPart, { id, index })).part;
    }
    return JSON.parse(text);
  } catch (e) {
    if (/changed or is no longer approved/i.test(e?.message || '')) {
      pluginUpdated();
    }
    throw e;
  }
}

/** Плагин обновлён (или ждёт повторного одобрения): эта страница — старая, предложить перезагрузку. */
let updateShown = false;
function pluginUpdated() {
  if (updateShown) {
    return;
  }
  updateShown = true;
  $('#banner').append(
    h(
      'div',
      { class: 'update-bar' },
      icon('refresh', 13),
      h(
        'span',
        { class: 'grow' },
        'Плагин Sentry обновлён. Перезагрузите панель (если Orca попросит — сначала одобрите).',
      ),
      h('button', { class: 'btn sm primary', onClick: () => location.reload() }, 'Перезагрузить'),
    ),
  );
}

/* ---------- обратная связь: тосты, диалоги, меню ---------- */
function toast(msg, kind = 'ok', ms, action) {
  const el = h(
    'div',
    { class: `toast ${kind}` },
    icon(kind === 'error' ? 'alert' : 'check'),
    h('div', { class: 'grow' }, msg),
    action &&
      h(
        'button',
        {
          class: 'toast-act',
          onClick: (e) => {
            e.stopPropagation();
            el.remove();
            action.run();
          },
        },
        action.label,
      ),
  );
  el.addEventListener('click', () => el.remove());
  $('#toasts').append(el);
  setTimeout(() => el.remove(), ms ?? (kind === 'error' ? 9000 : 2600));
}

// У каждого оверлея и меню есть dispose (снимает слушатели, резолвит промис) — закрытие не оставляет висящих ожиданий.
function closeOverlays(sel = '.menu, .overlay') {
  document.querySelectorAll(sel).forEach((e) => {
    const d = e.dispose;
    e.dispose = null;
    if (d) {
      d();
    }
    e.remove();
  });
}
/** Клавиши обрабатывает только верхний оверлей и только если над ним нет меню. */
const isTopOverlay = (o) => {
  if (document.querySelector('.menu')) {
    return false;
  }
  const all = document.querySelectorAll('.overlay');
  return all[all.length - 1] === o;
};

/** fields: [{ key, label, value, placeholder, hint, type: 'text'|'textarea'|'select'|'check', options: [[value, label]] }] → значения или null. */
function dialog({ title, message, fields = [], ok = 'OK', danger = false, cancel = 'Отмена', stack = false }) {
  closeOverlays(stack ? '.menu' : undefined);
  return new Promise((resolve) => {
    const inputs = {};
    let closed = false;
    const done = (confirmed) => {
      if (closed) {
        return;
      }
      closed = true;
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      if (!confirmed) {
        return resolve(null);
      }
      const out = {};
      for (const [k, el] of Object.entries(inputs)) {
        out[k] = el.type === 'checkbox' ? el.checked : el.value;
      }
      resolve(out);
    };
    const onKey = (e) => {
      if (e.key === 'Escape' && isTopOverlay(overlay)) {
        e.preventDefault();
        done(false);
      }
    };
    const form = h(
      'form',
      {
        class: 'dialog',
        onSubmit: (e) => {
          e.preventDefault();
          done(true);
        },
      },
      h('h3', null, title),
      message && h('p', null, message),
    );
    for (const f of fields) {
      let el;
      if (f.type === 'check') {
        el = h('input', { type: 'checkbox', checked: !!f.value });
        form.append(h('label', { class: 'check' }, el, f.label));
      } else {
        if (f.type === 'select') {
          el = h(
            'select',
            null,
            f.options.map(([v, l]) => h('option', { value: v, selected: v === f.value }, l)),
          );
        } else if (f.type === 'textarea') {
          el = h('textarea', { placeholder: f.placeholder || '' }, f.value || '');
        } else {
          el = h('input', {
            type: 'text',
            value: f.value || '',
            placeholder: f.placeholder || '',
            spellcheck: 'false',
            autocomplete: 'off',
          });
        }
        form.append(
          h('div', { class: 'field' }, h('label', null, f.label), el, f.hint && h('div', { class: 'hint' }, f.hint)),
        );
      }
      inputs[f.key] = el;
    }
    form.append(
      h(
        'div',
        { class: 'buttons' },
        cancel && h('button', { type: 'button', class: 'btn', onClick: () => done(false) }, cancel),
        h('button', { type: 'submit', class: `btn ${danger ? 'danger solid' : 'primary'}` }, ok),
      ),
    );
    const overlay = h(
      'div',
      { class: `overlay${stack ? ' stacked' : ''}`, onMousedown: (e) => e.target === overlay && done(false) },
      form,
    );
    overlay.dispose = () => done(false);
    document.body.append(overlay);
    document.addEventListener('keydown', onKey);
    const first =
      form.querySelector('input:not([type=checkbox]), textarea, select') || form.querySelector('button[type=submit]');
    first?.focus();
    first?.select?.();
  });
}

/** Подтверждение поверх открытого диалога ставится стопкой: «Отмена» возвращает в диалог нетронутым. */
const _confirmBox = (title, message, ok = 'Подтвердить', danger = false) =>
  dialog({ title, message, ok, danger, stack: !!document.querySelector('.overlay') }).then((r) => r !== null);

/** items: { label, icon, onClick, danger, disabled, hint, badge } | '-' | { header }; anchor — элемент или { x, y }. */
function _menu(anchor, items) {
  closeOverlays('.menu'); // меню может открыться из диалога — диалоги не трогаем
  const el = h('div', { class: 'menu', role: 'menu' });
  for (const it of items) {
    if (!it) {
      continue;
    }
    if (it === '-') {
      el.append(h('hr'));
    } else if (it.header) {
      el.append(h('div', { class: 'label' }, it.header));
    } else {
      el.append(
        h(
          'button',
          {
            class: it.danger ? 'danger' : null,
            disabled: !!it.disabled,
            role: 'menuitem',
            onClick: () => {
              close();
              it.onClick();
            },
          },
          it.icon ? icon(it.icon) : h('span', { style: { width: '14px' } }),
          h('span', { class: 'grow ellipsis' }, it.label),
          it.badge != null && h('span', { class: 'menu-badge' }, it.badge),
          it.hint && h('span', { class: 'dim' }, it.hint),
        ),
      );
    }
  }
  document.body.append(el);
  const r =
    anchor instanceof Element
      ? anchor.getBoundingClientRect()
      : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y };
  const mw = el.offsetWidth;
  const mh = el.offsetHeight;
  let top = r.bottom + 4;
  if (top + mh > innerHeight - 8) {
    top = Math.max(8, r.top - mh - 4);
  }
  el.style.left = `${Math.max(8, Math.min(r.right - mw, innerWidth - mw - 8))}px`;
  el.style.top = `${top}px`;

  const off = (e) => !el.contains(e.target) && close();
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      close();
      if (anchor instanceof Element) {
        anchor.focus?.();
      }
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const btns = [...el.querySelectorAll(':scope > button:not(:disabled)')];
      if (!btns.length) {
        return;
      }
      e.preventDefault();
      const i = btns.indexOf(document.activeElement);
      btns[e.key === 'ArrowDown' ? (i + 1) % btns.length : i <= 0 ? btns.length - 1 : i - 1].focus();
    }
  };
  // Слушатель клика вне меню — со следующего тика, иначе его поймает открывший клик.
  const timer = setTimeout(() => document.addEventListener('mousedown', off, true));
  document.addEventListener('keydown', onKey, true);
  function close() {
    clearTimeout(timer);
    document.removeEventListener('mousedown', off, true);
    document.removeEventListener('keydown', onKey, true);
    el.dispose = null;
    el.remove();
  }
  el.dispose = close;
  return el;
}

/* ---------- тема: Orca отдаёт цвета переменными --orca-*, светлую определяем по яркости фона ---------- */
function syncTheme() {
  const probe = h('div', {
    style: { position: 'absolute', visibility: 'hidden', background: 'var(--orca-background, var(--bg))' },
  });
  document.body.append(probe);
  const m = getComputedStyle(probe).backgroundColor.match(/[\d.]+/g);
  probe.remove();
  if (!m || (m.length > 3 && +m[3] === 0)) {
    return;
  }
  const lin = (channel) => {
    const v = channel / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * lin(+m[0]) + 0.7152 * lin(+m[1]) + 0.0722 * lin(+m[2]);
  document.documentElement.classList.toggle('light', lum > 0.4);
}

/* ---------- состояние и вьюхи ---------- */
const state = { view: 'connections', version: null };

function viewConnections() {
  return h(
    'div',
    { class: 'view' },
    h(
      'div',
      { class: 'empty' },
      icon('bug', 28),
      h('div', { class: 'empty-title' }, 'Нет подключений'),
      h('p', null, 'Подключите self-hosted Sentry или sentry.io, чтобы видеть issues.'),
      h(
        'button',
        { class: 'btn primary', disabled: true, title: 'Подключения появятся в следующей версии' },
        icon('plus'),
        'Добавить',
      ),
    ),
  );
}
const views = { connections: viewConnections };

function renderHeader() {
  clear($('#header')).append(
    icon('bug', 16),
    h('span', { class: 'title grow' }, 'Sentry'),
    state.version && h('span', { class: 'version' }, `v${state.version}`),
  );
}

// Вьюхи станут async (запросы к воркеру): renderSeq не даёт устаревшему рендеру лечь поверх нового.
let renderSeq = 0;
async function render() {
  const seq = ++renderSeq;
  const node = await views[state.view]();
  if (seq === renderSeq) {
    clear($('#main')).append(node);
  }
}

/* ---------- старт ---------- */
syncTheme();
new MutationObserver(syncTheme).observe(document.documentElement, {
  attributes: true,
  attributeFilter: ['style', 'class', 'data-theme'],
});
new MutationObserver(syncTheme).observe(document.head, { childList: true, subtree: true, characterData: true });
window.matchMedia?.('(prefers-color-scheme: light)').addEventListener?.('change', syncTheme);
if (hasOrca) {
  window.orca.on?.('theme', syncTheme);
}

renderHeader();
render();
if (hasOrca) {
  request(REQ.ping)
    .then((r) => {
      state.version = r?.version || null;
      renderHeader();
    })
    .catch((e) => toast(`Воркер не отвечает: ${e?.message || e}`, 'error'));
}
