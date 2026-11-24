/* واجهة الاتصال المشتركة: توكن Bearer + تجديد تلقائي عند 401 + مساعدات DOM آمنة (بدون innerHTML). */
(function () {
  const K = { access: 'access_token', refresh: 'refresh_token', user: 'user' };
  const ROLE_HOME = { admin: '/dashboard.html', manager: '/dashboard.html', chef: '/kds.html', cashier: '/pos.html', waiter: '/pos.html', driver: '/pos.html' };

  const user = () => { try { return JSON.parse(localStorage.getItem(K.user)); } catch { return null; } };
  const clear = () => Object.values(K).forEach((k) => localStorage.removeItem(k));
  const toLogin = () => { clear(); location.href = '/login.html'; };

  let refreshing = null;
  function refreshTokens() {
    refreshing ??= (async () => {
      const rt = localStorage.getItem(K.refresh);
      if (!rt) return false;
      const res = await fetch('/api/auth/refresh', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: rt }),
      });
      if (!res.ok) return false;
      const d = await res.json();
      localStorage.setItem(K.access, d.access_token);
      localStorage.setItem(K.refresh, d.refresh_token);
      return true;
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  async function request(method, path, body, headers = {}, retried = false) {
    const res = await fetch(path, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        Authorization: `Bearer ${localStorage.getItem(K.access) || ''}`,
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401 && !retried) {
      if (await refreshTokens()) return request(method, path, body, headers, true);
      toLogin();
      throw new Error('انتهت الجلسة');
    }
    const data = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) {
      throw Object.assign(new Error(data?.error?.message || `HTTP ${res.status}`), { status: res.status, code: data?.error?.code });
    }
    return data;
  }

  async function logout() {
    const rt = localStorage.getItem(K.refresh);
    if (rt) await fetch('/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: rt }) }).catch(() => {});
    toLogin();
  }

  /** يحمي الصفحة: بلا جلسة → تسجيل الدخول؛ دور غير مسموح → الصفحة الرئيسية لدوره. */
  function requireLogin(roles) {
    const u = user();
    if (!localStorage.getItem(K.access) || !u) return toLogin();
    if (roles && !roles.includes(u.role)) location.href = ROLE_HOME[u.role] || '/login.html';
  }

  window.Api = {
    get: (p, h) => request('GET', p, undefined, h),
    post: (p, b, h) => request('POST', p, b ?? {}, h),
    patch: (p, b, h) => request('PATCH', p, b ?? {}, h),
    put: (p, b, h) => request('PUT', p, b ?? {}, h),
    del: (p) => request('DELETE', p),
    user, logout, requireLogin, homeFor: (role) => ROLE_HOME[role] || '/pos.html',
  };

  /* ── UI ── */
  function el(tag, props = {}, ...children) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'on') Object.entries(v).forEach(([ev, fn]) => n.addEventListener(ev, fn));
      else if (k === 'text') n.textContent = v;
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
    return n;
  }
  const money = (v) => Number(v || 0).toFixed(2);
  function toast(message, kind = '') {
    const t = el('div', { class: `toast ${kind}`, text: message });
    document.body.append(t);
    setTimeout(() => t.remove(), 3500);
  }
  const LINKS = [
    ['/pos.html', 'نقاط البيع', ['cashier', 'waiter', 'manager', 'admin']],
    ['/kds.html', 'المطبخ', ['chef', 'waiter', 'cashier', 'manager', 'admin']],
    ['/dashboard.html', 'لوحة التحكم', ['manager', 'admin']],
    ['/admin.html', 'الإعداد', ['manager', 'admin']],
    ['/api/docs/', 'API', ['manager', 'admin']],
  ];
  function mountNav(target) {
    const u = user() || {};
    target.className = 'nav';
    target.replaceChildren(
      el('strong', { text: 'RMan' }),
      ...LINKS.filter((l) => l[2].includes(u.role)).map(([href, label]) => el('a', { href, text: label, class: location.pathname === href ? 'active' : '' })),
      el('span', { class: 'sp' }),
      el('span', { class: 'who', text: `${u.name || ''} (${u.role || ''})` }),
      el('button', { text: 'خروج', on: { click: logout } })
    );
  }
  const LABELS = {
    status: { pending: 'بانتظار التأكيد', confirmed: 'مؤكد', preparing: 'قيد التحضير', ready: 'جاهز', served: 'تم التقديم', paid: 'مدفوع', cancelled: 'ملغي' },
    payment: { unpaid: 'غير مدفوع', partial: 'مدفوع جزئيًا', paid: 'مدفوع', partially_refunded: 'مرتجع جزئيًا', refunded: 'مرتجع' },
  };
  /** نافذة منبثقة بسيطة: actions = [{text, class, run(close)}]؛ أخطاء run تظهر كرسالة والنافذة تبقى مفتوحة. */
  function modal(title, content, actions = []) {
    const overlay = el('div', { class: 'overlay' });
    const close = () => overlay.remove();
    const buttons = actions.map((a) => el('button', {
      class: a.class || '', text: a.text,
      on: { click: async () => { try { await a.run(close); } catch (e) { toast(e.message, 'error'); } } },
    }));
    overlay.append(el('div', { class: 'modal' }, el('h3', { text: title }), content, el('div', { class: 'row' }, buttons, el('button', { text: 'إغلاق', on: { click: close } }))));
    document.body.append(overlay);
    return { close };
  }
  window.UI = { el, money, toast, mountNav, modal, LABELS };
})();
