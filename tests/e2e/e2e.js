const { JSDOM, VirtualConsole } = require('jsdom');
const nodeCrypto = require('node:crypto');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:3000';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, what, timeout = 6000) {
  const t0 = Date.now();
  for (;;) {
    try { const v = fn(); if (v) return v; } catch { /* retry */ }
    if (Date.now() - t0 > timeout) throw new Error(`timeout waiting for: ${what}`);
    await sleep(50);
  }
}
async function login(phone, password) {
  const r = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone, password }) });
  return r.json();
}
async function open(path, session, { prompts = [] } = {}) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => { if (!String(e.message).includes('Not implemented: navigation')) errors.push(e.message); });
  vc.on('error', (...a) => errors.push(a.join(' ')));
  const dom = await JSDOM.fromURL(BASE + path, {
    runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.fetch = (u, o) => fetch(new URL(u, BASE), o);
      w.crypto.randomUUID = () => nodeCrypto.randomUUID();
      const queue = [...prompts];
      w.prompt = () => (queue.length ? queue.shift() : null);
      w.confirm = () => true;
      if (session) {
        w.localStorage.setItem('access_token', session.access_token);
        w.localStorage.setItem('refresh_token', session.refresh_token);
        w.localStorage.setItem('user', JSON.stringify(session.user));
      }
    },
  });
  await waitFor(() => dom.window.document.readyState === 'complete', 'page load');
  dom.errors = errors;
  return dom;
}
const q = (dom, sel) => dom.window.document.querySelector(sel);
const qa = (dom, sel) => [...dom.window.document.querySelectorAll(sel)];
const byText = (dom, sel, text) => qa(dom, sel).find((n) => n.textContent.includes(text));
const ok = (msg) => console.log('  ✔', msg);

(async () => {
  // 1) صفحة الدخول
  const lp = await open('/login.html', null);
  q(lp, '#phone').value = '0503333333';
  q(lp, '#password').value = '123456';
  q(lp, '#loginForm').dispatchEvent(new lp.window.Event('submit', { cancelable: true }));
  await waitFor(() => lp.window.localStorage.getItem('access_token'), 'login stores token');
  const u = JSON.parse(lp.window.localStorage.getItem('user'));
  if (u.role !== 'cashier') throw new Error('user not stored');
  ok('login page stores tokens + user (cashier)');

  // 2) POS كاشير: فتح وردية → طاولة → صنف → إرسال → دفع
  const cashier = await login('0503333333', '123456');
  const pos = await open('/pos.html', cashier, { prompts: ['100'] });
  await waitFor(() => qa(pos, '#tableList button').length > 0, 'tables rendered');
  ok('POS lists tables');
  const shiftBtn = await waitFor(() => byText(pos, '#shiftBar button', 'فتح وردية') || byText(pos, '#shiftBar button', 'إغلاق'), 'shift bar');
  if (shiftBtn.textContent.includes('فتح')) {
    shiftBtn.click();
    await waitFor(() => byText(pos, '#shiftBar', 'وردية مفتوحة'), 'shift opened');
  }
  ok('POS shift is open');

  qa(pos, '#tableList button').find((b) => b.className.includes('free')).click();
  await waitFor(() => qa(pos, '#menuList button.item').length > 0, 'menu rendered');
  ok('POS selects table and renders menu');
  const item = qa(pos, '#menuList button.item').find((b) => !b.disabled);
  item.click();
  item.click();
  await waitFor(() => qa(pos, '#cartList .row').length === 1 && q(pos, '#cartList').textContent.includes('2'), 'cart has item x2');
  const est = Number(q(pos, '#cartTotal').textContent);
  ok(`POS cart works (estimated total ${est})`);

  q(pos, '#sendBtn').click();
  await waitFor(() => qa(pos, '#orderList .card').length === 1, 'order card after send');
  const card = q(pos, '#orderList .card');
  if (!card.textContent.includes('مؤكد')) throw new Error('order not confirmed: ' + card.textContent);
  ok('POS creates + confirms the order');

  // خصم يدوي 10% (ضمن سقف الكاشير)
  byText(pos, '#orderList button', 'خصم').click();
  const dlg = await waitFor(() => q(pos, '.overlay'), 'discount dialog');
  dlg.querySelector('input[placeholder="القيمة"]').value = '10';
  dlg.querySelector('input[placeholder^="السبب"]').value = 'ضيف دائم';
  byText(pos, '.overlay button', 'تطبيق الخصم اليدوي').click();
  await waitFor(() => /خصم.*-\d/.test(q(pos, '#orderList .card')?.textContent || ''), 'discount shown');
  // الإجمالي بعد الخصم ≈ 90% من الأصل (الضريبة تُحسب على المخصوم) — مستقل عن أسعار البيانات الحالية
  const near = (text, target) => (text.match(/\d+\.\d\d/g) || []).some((n) => Math.abs(Number(n) - target) < 0.06);
  await waitFor(() => near(q(pos, '#orderList .card').textContent, est * 0.9), `discounted total ~${(est * 0.9).toFixed(2)}`);
  ok(`POS applies a manual 10% discount (total ~${(est * 0.9).toFixed(2)}, tax after discount)`);

  // تقسيم على شخصين ودفع كل جزء
  byText(pos, '#orderList button', 'تقسيم').click();
  await waitFor(() => q(pos, '.overlay'), 'split dialog');
  byText(pos, '.overlay button', 'تقسيم').click();
  await waitFor(() => q(pos, '#orderList .card')?.textContent.includes('الأجزاء'), 'split panel');
  const payPart = async (n) => {
    const b = await waitFor(() => qa(pos, '#orderList button').find((x) => x.textContent === 'دفع'), `split pay button ${n}`);
    b.click();
  };
  await payPart(1);
  await waitFor(() => q(pos, '#orderList .card').textContent.includes('مدفوع جزئيًا'), 'first split paid → partial');
  await payPart(2);
  await waitFor(() => q(pos, '#orderList .card')?.textContent.includes('مدفوع — المدفوع'), 'second split paid → fully paid');
  ok('POS splits the bill in two and pays each part');

  // 3) KDS شيف: الطلب في عمود "جديد" → بدء التحضير → جاهز
  const chef = await login('0506666666', '123456');
  const kds = await open('/kds.html', chef);
  await waitFor(() => byText(kds, '.kcard button', 'بدء التحضير'), 'KDS new order');
  ok('KDS shows the confirmed order');
  byText(kds, '.kcard button', 'بدء التحضير').click();
  await waitFor(() => byText(kds, '.kcard button', 'جاهز'), 'order moved to preparing');
  byText(kds, '.kcard button', 'جاهز').click();
  await waitFor(() => byText(kds, '.kcard button', 'تم التقديم'), 'order moved to ready');
  ok('KDS advances confirmed → preparing → ready');

  // 4) الكاشير يقدّم الطلب فيُغلق تلقائيًا (مدفوع مسبقًا)
  await waitFor(() => { const c = q(pos, '#orderList .card'); return c; }, 'order still visible');
  await pos.window.eval('refreshAll()');
  await waitFor(() => byText(pos, '#orderList button', 'تم التقديم'), 'serve button');
  byText(pos, '#orderList button', 'تم التقديم').click();
  await waitFor(() => qa(pos, '#orderList .card').length === 0 && !q(pos, '#noOrders').hidden, 'order closed after serve');
  ok('serving a fully-paid order closes it and frees the table');

  // 5) لوحة التحكم (مدير)
  const manager = await login('0502222222', 'Admin@1234');
  const dash = await open('/dashboard.html', manager);
  await waitFor(() => qa(dash, '#metrics .metric').length === 9, 'metrics rendered');
  const first = q(dash, '#metrics .metric .v').textContent;
  if (!(Number(first) >= 1)) throw new Error('orders_today should be >= 1, got ' + first);
  ok(`dashboard renders 9 metrics (orders today: ${first})`);

  // 6) حماية الأدوار: الكاشير لا يفتح لوحة التحكم
  const blocked = await open('/dashboard.html', cashier);
  await sleep(500);
  if (qa(blocked, '#metrics .metric').length > 0) throw new Error('cashier saw dashboard metrics');
  ok('cashier is not shown dashboard data');

  // 7) دمج + إعادة طباعة + نقل طاولة من الواجهة
  const H = { 'content-type': 'application/json', authorization: 'Bearer ' + cashier.access_token };
  const api = async (path, method = 'GET', body) => (await fetch(BASE + path, { method, headers: H, body: body && JSON.stringify(body) })).json();
  const { tables } = await api('/api/tables');
  const { categories } = await api('/api/menu');
  const items = categories.flatMap((c) => c.menu_items).filter((m) => m.is_available);
  const table = tables[4];
  const mk = async (menuItem) => {
    const { order } = await api('/api/orders', 'POST', { table_id: table.id, items: [{ menu_item_id: menuItem.id, quantity: 1 }] });
    await api(`/api/orders/${order.id}/status`, 'PATCH', { status: 'confirmed' });
    return order;
  };
  const o1 = await mk(items[0]);
  const o2 = await mk(items[1]);

  const pos2 = await open('/pos.html', cashier, { prompts: ['العميل طلب نسخة'] });
  const tableBtn = await waitFor(() => qa(pos2, '#tableList button').find((b) => b.textContent.includes(`طاولة ${table.table_number}`)), 'table button');
  tableBtn.click();
  await waitFor(() => qa(pos2, '#orderList .card').length === 2, 'two orders on the table');

  byText(pos2, '#orderList button', 'إعادة طباعة المطبخ').click();
  await waitFor(async () => (await api(`/api/print/jobs?order_id=${o1.id}`)).jobs.length + (await api(`/api/print/jobs?order_id=${o2.id}`)).jobs.length >= 3, 'reprint job created').catch(() => null);
  await sleep(600);
  const j1 = (await api(`/api/print/jobs?order_id=${o1.id}`)).jobs.concat((await api(`/api/print/jobs?order_id=${o2.id}`)).jobs);
  if (!j1.some((j) => j.reprint_count === 1)) throw new Error('reprint job was not created with reprint_count 1');
  ok('POS reprints a kitchen ticket with a reason');

  byText(pos2, '#orderList button', 'دمج').click();
  await waitFor(() => q(pos2, '.overlay button.item'), 'merge dialog');
  q(pos2, '.overlay button.item').click();
  await waitFor(() => qa(pos2, '#orderList .card').length === 1, 'orders merged into one card');
  if (!(q(pos2, '#orderList .card').textContent.split('×').length >= 3)) throw new Error('merged card should list both items');
  ok('POS merges two orders from the dialog');

  byText(pos2, '#orderList button', 'نقل طاولة').click();
  await waitFor(() => qa(pos2, '.overlay button').length > 1, 'transfer dialog');
  const dest = qa(pos2, '.overlay .grid button')[0];
  dest.click();
  await waitFor(() => !q(pos2, '.overlay'), 'transfer dialog closed');
  const merged = (await api(`/api/orders?table_id=${table.id}&status=confirmed`)).orders;
  if (merged.length !== 0) throw new Error('order should have left the table');
  ok('POS moves the order to another table');
  // 8) شاشة الإعداد: صنف + وصفة، فئة، طاولة، موظف
  const adm = await open('/admin.html', manager);
  const tag = String(Date.now()).slice(-6);
  const field = (label) => qa(adm, '.overlay label').find((l) => l.textContent.includes(label))?.nextElementSibling;
  const submit = (text) => byText(adm, '.overlay button', text).click();
  const tab = (name) => byText(adm, '#tabs button', name).click();

  await waitFor(() => qa(adm, '#tabs button').length === 6, 'admin tabs');
  await waitFor(() => byText(adm, '#panel button', 'صنف جديد'), 'items tab loaded');

  byText(adm, '#panel button', 'صنف جديد').click();
  await waitFor(() => field('الاسم'), 'item dialog');
  field('الاسم').value = `صنف اختبار ${tag}`;
  field('السعر').value = '23';
  submit('إضافة');
  await waitFor(() => byText(adm, '#panel tr', `صنف اختبار ${tag}`), 'new item row');
  ok('admin: adds a menu item from the UI');

  byText(adm, '#panel tr', `صنف اختبار ${tag}`).querySelectorAll('button').forEach((b) => { if (b.textContent === 'الوصفة') b.click(); });
  await waitFor(() => byText(adm, '.overlay button', '+ مكوّن'), 'recipe dialog');
  byText(adm, '.overlay button', '+ مكوّن').click();
  await waitFor(() => q(adm, '.overlay input[type=number]'), 'ingredient line');
  q(adm, '.overlay input[type=number]').value = '0.25';
  submit('حفظ الوصفة');
  await sleep(500);
  const mgr = async (path) => (await fetch(BASE + path, { headers: { authorization: 'Bearer ' + manager.access_token } })).json();
  const created = (await mgr(`/api/menu/items?q=${encodeURIComponent('صنف اختبار ' + tag)}`)).items;
  const recipe = await mgr(`/api/menu/items/${created[0].id}/recipe`);
  if (recipe.ingredients.length !== 1 || Number(recipe.ingredients[0].qty_per_unit) !== 0.25) throw new Error('recipe not saved: ' + JSON.stringify(recipe));
  ok('admin: saves a recipe linking the item to stock');

  tab('الفئات');
  await waitFor(() => byText(adm, '#panel button', 'فئة جديدة'), 'categories tab');
  byText(adm, '#panel button', 'فئة جديدة').click();
  await waitFor(() => field('الاسم'), 'category dialog');
  field('الاسم').value = `فئة ${tag}`;
  submit('إضافة');
  await waitFor(() => byText(adm, '#panel tr', `فئة ${tag}`), 'new category row');
  ok('admin: adds a category');

  tab('الطاولات');
  await waitFor(() => byText(adm, '#panel button', 'طاولة جديدة'), 'tables tab');
  byText(adm, '#panel button', 'طاولة جديدة').click();
  await waitFor(() => field('رقم الطاولة'), 'table dialog');
  const num = 2000 + Math.floor(Math.random() * 7000);
  field('رقم الطاولة').value = String(num);
  submit('إضافة');
  await waitFor(() => byText(adm, '#panel tr', String(num)), 'new table row');
  ok('admin: adds a table');

  tab('الموظفون');
  await waitFor(() => byText(adm, '#panel button', 'موظف جديد'), 'staff tab');
  byText(adm, '#panel button', 'موظف جديد').click();
  await waitFor(() => field('الاسم'), 'staff dialog');
  const phone = '05' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
  field('الاسم').value = `كاشير ${tag}`;
  field('الجوال').value = phone;
  field('PIN').value = '246810';
  submit('إضافة');
  await waitFor(() => byText(adm, '#panel tr', phone), 'new staff row');
  const newLogin = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone, password: '246810' }) });
  if (newLogin.status !== 200) throw new Error('new employee cannot log in');
  ok('admin: adds an employee who can log in with the PIN');

  tab('المخزون');
  await waitFor(() => byText(adm, '#panel button', 'صنف مخزون'), 'inventory tab');
  tab('الخصومات');
  await waitFor(() => byText(adm, '#panel button', 'خصم جديد'), 'discounts tab');
  ok('admin: inventory and discounts tabs load');

  const all = [...pos.errors, ...pos2.errors, ...adm.errors, ...kds.errors, ...dash.errors, ...lp.errors];
  if (all.length) { console.log('JS errors:', all); process.exitCode = 1; } else ok('no JavaScript errors in any page');
  process.exit();
})().catch((e) => { console.error('E2E FAILED:', e.message); process.exit(1); });
