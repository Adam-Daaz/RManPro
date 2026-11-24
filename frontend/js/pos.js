Api.requireLogin(['cashier', 'waiter', 'manager', 'admin']);
const { el, money, toast, LABELS } = UI;
const me = Api.user();
const canCash = ['cashier', 'manager', 'admin'].includes(me.role);
UI.mountNav(document.getElementById('nav'));

const $ = (id) => document.getElementById(id);
const state = { tables: [], menu: [], table: null, cart: [], shift: null };
const METHODS = { cash: 'نقدًا', card: 'شبكة', transfer: 'تحويل', wallet: 'محفظة' };

// كل إجراء يمر من هنا: الخطأ يظهر كرسالة بدل أن يضيع في الـ console
const guard = (fn) => async (...args) => {
  try { return await fn(...args); } catch (e) { toast(e.message, 'error'); }
};
const btn = (text, cls, fn) => el('button', { class: cls || '', text, on: { click: guard(fn) } });

/* ── الوردية ── */
async function loadShift() {
  if (!canCash) { state.shift = null; return renderShift(); }
  state.shift = (await Api.get('/api/shifts/current')).shift;
  renderShift();
}
function renderShift() {
  const box = $('shiftBar');
  if (!canCash) return box.replaceChildren(el('span', { class: 'muted', text: 'هذا الدور لا يحتاج وردية نقدية' }));
  if (!state.shift) {
    return box.replaceChildren(el('span', { text: 'لا توجد وردية مفتوحة — الدفع النقدي غير متاح' }), btn('فتح وردية', 'btn-primary', openShift));
  }
  box.replaceChildren(el('span', { text: `وردية مفتوحة — النقد المتوقع في الدرج: ${money(state.shift.live.expected_cash)}` }), btn('إغلاق الوردية', '', closeShift));
}
async function openShift() {
  const v = prompt('النقد الافتتاحي في الدرج:', '0');
  if (v === null) return;
  await Api.post('/api/shifts/open', { opening_cash: Number(v) });
  toast('تم فتح الوردية', 'ok');
  await loadShift();
}
async function closeShift() {
  const expected = state.shift.live.expected_cash;
  const v = prompt(`اعدّ النقد الفعلي في الدرج (المتوقع ${money(expected)}):`);
  if (v === null) return;
  const path = `/api/shifts/${state.shift.id}/close`;
  try {
    await Api.post(path, { counted_cash: Number(v) });
  } catch (e) {
    if (!e.message.includes('notes are required')) throw e;
    const notes = prompt('الفرق كبير، اكتب سبب الفرق:');
    if (!notes) return;
    await Api.post(path, { counted_cash: Number(v), notes });
  }
  toast('تم إغلاق الوردية — بانتظار اعتماد المدير', 'ok');
  await loadShift();
}

/* ── الطاولات ── */
async function loadTables() {
  state.tables = (await Api.get('/api/tables')).tables;
  renderTables();
}
function renderTables() {
  $('tableList').replaceChildren(...state.tables.map((t) =>
    el('button', { class: `tbl ${t.status}${state.table?.id === t.id ? ' sel' : ''}`, on: { click: guard(() => selectTable(t)) } },
      el('div', { text: `طاولة ${t.table_number}` }),
      el('div', { class: 'muted', text: `${t.capacity} مقاعد` }))));
}
async function selectTable(t) {
  state.table = t;
  state.cart = [];
  $('workArea').hidden = false;
  $('tableTitle').textContent = `طلبات طاولة ${t.table_number}`;
  renderTables();
  renderCart();
  if (!state.menu.length) await loadMenu();
  await loadTableOrders();
}

/* ── القائمة والسلة ── */
async function loadMenu() {
  state.menu = (await Api.get('/api/menu')).categories;
  $('menuList').replaceChildren(...state.menu.map((c) =>
    el('div', {}, el('h4', { text: c.name }),
      el('div', { class: 'grid' }, c.menu_items.map((mi) =>
        el('button', { class: 'item', disabled: !mi.is_available, on: { click: guard(() => addToCart(mi)) } },
          el('span', { text: mi.name }), el('span', { class: 'muted', text: money(mi.price) })))))));
}
async function addToCart(mi) {
  const { groups } = await Api.get(`/api/menu/items/${mi.id}/modifiers`);
  let mods = [];
  if (groups.length) {
    mods = await chooseModifiers(mi, groups);
    if (!mods) return;
  }
  const key = `${mi.id}|${mods.map((m) => m.id).sort().join(',')}`;
  const line = state.cart.find((l) => l.key === key);
  if (line) line.qty += 1; else state.cart.push({ key, item: mi, mods, qty: 1 });
  renderCart();
}
function chooseModifiers(mi, groups) {
  return new Promise((resolve) => {
    const close = (v) => { overlay.remove(); resolve(v); };
    const fields = groups.map((g) => {
      const multi = g.selection_type === 'multi';
      const inputs = g.modifiers.map((m) => {
        const input = el('input', { type: multi ? 'checkbox' : 'radio', name: g.id });
        input.modifier = m;
        return el('label', { class: 'row' }, el('span', {}, input, ` ${m.name}`), el('span', { class: 'muted', text: Number(m.price_delta) ? `+${money(m.price_delta)}` : '' }));
      });
      return { g, inputs, node: el('fieldset', {}, el('legend', { text: `${g.name}${g.required ? ' *' : ''}` }), inputs) };
    });
    const ok = btn('إضافة', 'btn-primary', async () => {
      const picked = [];
      for (const f of fields) {
        const sel = f.inputs.map((l) => l.querySelector('input')).filter((i) => i.checked).map((i) => i.modifier);
        if (sel.length < f.g.min_select) return toast(`اختر ${f.g.min_select} على الأقل من "${f.g.name}"`, 'error');
        if (f.g.max_select !== null && sel.length > f.g.max_select) return toast(`اختر ${f.g.max_select} كحد أقصى من "${f.g.name}"`, 'error');
        picked.push(...sel);
      }
      close(picked);
    });
    const overlay = el('div', { class: 'overlay' }, el('div', { class: 'modal' },
      el('h3', { text: mi.name }), fields.map((f) => f.node),
      el('div', { class: 'row' }, ok, el('button', { text: 'إلغاء', on: { click: () => close(null) } }))));
    document.body.append(overlay);
  });
}
const lineUnit = (l) => Number(l.item.price) + l.mods.reduce((s, m) => s + Number(m.price_delta), 0);
function renderCart() {
  $('cartList').replaceChildren(...state.cart.map((l) =>
    el('div', { class: 'row' },
      el('span', { text: `${l.item.name}${l.mods.length ? ` (${l.mods.map((m) => m.name).join('، ')})` : ''} — ${money(lineUnit(l) * l.qty)}` }),
      el('span', {},
        el('button', { text: '−', on: { click: () => { l.qty -= 1; if (l.qty <= 0) state.cart = state.cart.filter((x) => x !== l); renderCart(); } } }),
        ` ${l.qty} `,
        el('button', { text: '+', on: { click: () => { l.qty += 1; renderCart(); } } })))));
  $('cartTotal').textContent = money(state.cart.reduce((t, l) => t + lineUnit(l) * l.qty, 0));
  $('sendBtn').disabled = !state.cart.length || !state.table;
}
$('sendBtn').addEventListener('click', guard(async () => {
  $('sendBtn').disabled = true;
  const body = { table_id: state.table.id, items: state.cart.map((l) => ({ menu_item_id: l.item.id, quantity: l.qty, modifiers: l.mods.map((m) => m.id) })) };
  try {
    const { order } = await Api.post('/api/orders', body);
    state.cart = [];
    renderCart();
    try {
      await Api.patch(`/api/orders/${order.id}/status`, { status: 'confirmed' });
      toast(`أُرسل الطلب #${order.order_number} للمطبخ`, 'ok');
    } catch (e) {
      toast(`أُنشئ الطلب #${order.order_number} لكن تعذّر تأكيده: ${e.message}`, 'error');
    }
    await Promise.all([loadTables(), loadTableOrders()]);
  } finally { renderCart(); }
}));

/* ── طلبات الطاولة والدفع ── */
async function loadTableOrders() {
  if (!state.table) return;
  const { orders } = await Api.get(`/api/orders?table_id=${state.table.id}&status=pending,confirmed,preparing,ready,served`);
  const full = await Promise.all(orders.map((o) => Api.get(`/api/orders/${o.id}`).then((r) => r.order)));
  $('noOrders').hidden = full.length > 0;
  $('orderList').replaceChildren(...full.map(orderCard));
}
async function refreshAll() { await Promise.all([loadShift(), loadTables(), loadTableOrders()]); }
const setStatus = (o, status) => async () => { await Api.patch(`/api/orders/${o.id}/status`, { status }); await refreshAll(); };

const field = (label, node) => el('div', { class: 'form-group' }, el('label', { text: label }), node);
const canManage = ['cashier', 'manager', 'admin'].includes(me.role); // خصم/تقسيم/دمج

/* ── الخصم ── */
function discountDialog(o) {
  const code = el('input', { placeholder: 'رمز الخصم (اختياري)' });
  const type = el('select', {}, el('option', { value: 'percent', text: 'نسبة %' }), el('option', { value: 'fixed', text: 'مبلغ' }));
  const value = el('input', { type: 'number', step: '0.01', min: '0', placeholder: 'القيمة' });
  const reason = el('input', { placeholder: 'السبب (للخصم اليدوي)' });
  const phone = el('input', { placeholder: 'جوال المدير', autocomplete: 'off' });
  const secret = el('input', { type: 'password', placeholder: 'كلمة سر المدير أو PIN', autocomplete: 'off' });
  const approver = el('div', { hidden: true }, el('p', { class: 'muted', text: 'هذا الخصم يحتاج اعتماد مدير:' }), phone, secret);

  const send = async (body, close) => {
    if (!approver.hidden) Object.assign(body, { approver_phone: phone.value.trim(), approver_secret: secret.value });
    try {
      await Api.post(`/api/orders/${o.id}/discounts`, body);
      toast('تم تطبيق الخصم', 'ok');
      close();
      await refreshAll();
    } catch (e) {
      if (e.code === 'discount_limit') { approver.hidden = false; throw new Error('الخصم فوق سقفك: أدخل جوال المدير وكلمة سره ثم أعد المحاولة'); }
      throw e;
    }
  };
  UI.modal(`خصم على الطلب #${o.order_number}`, el('div', {},
    field('رمز خصم', code), el('p', { class: 'muted', text: '— أو خصم يدوي —' }),
    field('النوع', type), field('القيمة', value), field('السبب', reason), approver), [
    { text: 'تطبيق الرمز', class: 'btn-primary', run: (close) => { if (!code.value.trim()) throw new Error('اكتب رمز الخصم'); return send({ code: code.value.trim() }, close); } },
    { text: 'تطبيق الخصم اليدوي', run: (close) => send({ type: type.value, value: Number(value.value), reason: reason.value.trim() }, close) },
  ]);
}
const removeDiscount = (o, d) => async () => { await Api.del(`/api/orders/${o.id}/discounts/${d.id}`); toast('أُزيل الخصم', 'ok'); await refreshAll(); };

/* ── التقسيم ── */
function splitDialog(o) {
  const mode = el('select', {}, el('option', { value: 'parts', text: 'بالتساوي' }), el('option', { value: 'items', text: 'بالبنود (لكل شخص أصنافه)' }));
  const parts = el('input', { type: 'number', min: '2', max: '20', value: '2' });
  const assign = el('div', { hidden: true });
  const selects = o.items.map((i) => {
    const sel = el('select', {}, [1, 2, 3, 4, 5, 6].map((n) => el('option', { value: n, text: `شخص ${n}` })));
    assign.append(el('div', { class: 'row' }, el('span', { text: `${i.quantity} × ${i.name}` }), sel));
    return { id: i.id, sel };
  });
  mode.addEventListener('change', () => { assign.hidden = mode.value !== 'items'; parts.parentElement.hidden = mode.value === 'items'; });
  const partsField = field('عدد الأشخاص', parts);
  UI.modal(`تقسيم الطلب #${o.order_number}`, el('div', {}, field('طريقة التقسيم', mode), partsField, assign), [{
    text: 'تقسيم', class: 'btn-primary', run: async (close) => {
      let body;
      if (mode.value === 'parts') body = { parts: Number(parts.value) };
      else {
        const byPerson = new Map();
        for (const { id, sel } of selects) byPerson.set(sel.value, [...(byPerson.get(sel.value) || []), id]);
        if (byPerson.size < 2) throw new Error('وزّع الأصناف على شخصين على الأقل');
        body = { groups: [...byPerson].map(([p, ids]) => ({ label: `شخص ${p}`, item_ids: ids })) };
      }
      await Api.post(`/api/orders/${o.id}/splits`, body);
      toast('تم تقسيم الطلب', 'ok');
      close();
      await refreshAll();
    },
  }]);
}
function splitsPanel(o) {
  const anyPaid = o.splits.some((s) => s.status === 'paid');
  return el('div', { class: 'card' },
    el('strong', { text: 'الأجزاء' }),
    o.splits.map((s) => {
      const method = el('select', {}, Object.entries(METHODS).map(([v, t]) => el('option', { value: v, text: t })));
      let key = crypto.randomUUID();
      return el('div', { class: 'row' },
        el('span', { text: `${s.label}: ${money(s.amount_due)} — ${s.status === 'paid' ? 'مدفوع' : 'مفتوح'}` }),
        s.status === 'open' && canCash
          ? el('span', {}, method, btn('دفع', 'btn-primary', async () => {
            await Api.post(`/api/orders/${o.id}/splits/${s.id}/pay`, { payment_method: method.value }, { 'Idempotency-Key': key });
            key = crypto.randomUUID();
            toast(`دُفع ${s.label}`, 'ok');
            await refreshAll();
          }))
          : null);
    }),
    anyPaid ? null : btn('إلغاء التقسيم', 'btn-bad', async () => {
      await Api.del(`/api/orders/${o.id}/splits/${o.splits[0].id}`);
      await refreshAll();
    }));
}

/* ── دمج / نقل / إعادة طباعة ── */
async function mergeDialog(o) {
  const { orders } = await Api.get(`/api/orders?status=${o.status}&limit=50`);
  const others = orders.filter((x) => x.id !== o.id && x.payment_status === 'unpaid');
  if (!others.length) return toast('لا يوجد طلب آخر بنفس الحالة يمكن دمجه', 'error');
  const m = UI.modal(`دمج في الطلب #${o.order_number}`, el('div', {}, el('p', { class: 'muted', text: 'اختر الطلب الذي تنقل أصنافه إلى هذا الطلب (يُلغى بعد الدمج):' }),
    others.map((x) => btn(`#${x.order_number}${x.table_number ? ` — طاولة ${x.table_number}` : ''} — ${money(x.grand_total)}`, 'item', async () => {
      await Api.post(`/api/orders/${o.id}/merge`, { source_order_id: x.id });
      toast('تم الدمج', 'ok');
      m.close();
      await refreshAll();
    }))), []);
}
function transferDialog(o) {
  const free = state.tables.filter((t) => t.id !== o.table_id && !['reserved', 'cleaning'].includes(t.status));
  const m = UI.modal(`نقل الطلب #${o.order_number}`, el('div', { class: 'grid' }, free.map((t) =>
    btn(`طاولة ${t.table_number}${t.status === 'occupied' ? ' (مشغولة)' : ''}`, `tbl ${t.status}`, async () => {
      await Api.post(`/api/orders/${o.id}/transfer`, { table_id: t.id });
      toast(`نُقل الطلب إلى طاولة ${t.table_number}`, 'ok');
      m.close();
      state.table = t;
      $('tableTitle').textContent = `طلبات طاولة ${t.table_number}`;
      await refreshAll();
    }))), []);
}
async function reprintKitchen(o) {
  const send = (reason) => Api.post('/api/print/jobs', { order_id: o.id, type: 'kitchen_ticket', ...(reason ? { reason } : {}) });
  try { await send(); } catch (e) {
    if (e.code !== 'reprint_reason_required') throw e;
    const reason = prompt('سبب إعادة الطباعة:');
    if (!reason) return;
    await send(reason);
  }
  toast('أُرسلت تذكرة المطبخ للطباعة', 'ok');
}

function orderCard(o) {
  const paid = o.payments.reduce((t, p) => t + Number(p.amount), 0);
  const remaining = Math.max(0, Number(o.grand_total) - paid);
  const hasSplits = o.splits.length > 0;
  const unpaid = o.payment_status === 'unpaid';
  const actions = [];
  if (o.status === 'pending') actions.push(btn('تأكيد وإرسال للمطبخ', 'btn-primary', setStatus(o, 'confirmed')));
  if (o.status === 'ready') actions.push(btn('تم التقديم', 'btn-ok', setStatus(o, 'served')));
  if (canManage && unpaid && !hasSplits) {
    actions.push(btn('خصم', '', () => discountDialog(o)), btn('تقسيم', '', () => splitDialog(o)), btn('دمج', '', () => mergeDialog(o)));
  }
  if (['waiter', 'cashier', 'manager', 'admin'].includes(me.role)) actions.push(btn('نقل طاولة', '', () => transferDialog(o)));
  if (o.status !== 'pending') actions.push(btn('إعادة طباعة المطبخ', '', () => reprintKitchen(o)));
  if (unpaid) {
    actions.push(btn('إلغاء الطلب', 'btn-bad', async () => {
      if (confirm(`إلغاء الطلب #${o.order_number}؟`)) await setStatus(o, 'cancelled')();
    }));
  }

  let payForm = null;
  if (!hasSplits && canCash && ['confirmed', 'preparing', 'ready', 'served'].includes(o.status) && remaining > 0.004) {
    const method = el('select', {}, Object.entries(METHODS).map(([v, t]) => el('option', { value: v, text: t })));
    const amount = el('input', { type: 'number', step: '0.01', min: '0.01', value: remaining.toFixed(2), style: 'width:7rem' });
    let key = crypto.randomUUID(); // نفس المفتاح عند إعادة المحاولة بعد انقطاع الشبكة = لا دفعة مكررة
    payForm = el('div', { class: 'row' }, method, amount, btn('تسجيل الدفع', 'btn-primary', async () => {
      await Api.post(`/api/orders/${o.id}/payments`, { amount: Number(amount.value), payment_method: method.value }, { 'Idempotency-Key': key });
      key = crypto.randomUUID();
      toast('تم تسجيل الدفع', 'ok');
      await refreshAll();
    }));
  }

  return el('div', { class: 'card' },
    el('div', { class: 'row' }, el('strong', { text: `طلب #${o.order_number}` }), el('span', { class: `badge ${o.status}`, text: LABELS.status[o.status] || o.status })),
    o.items.map((i) => el('div', { class: 'muted', text: `${i.quantity} × ${i.name}${i.modifiers.length ? ` (${i.modifiers.map((m) => m.name).join('، ')})` : ''}` })),
    o.discounts.map((d) => el('div', { class: 'row' },
      el('span', { text: `خصم${d.code ? ` ${d.code}` : ''}${d.reason && !d.code ? ` (${d.reason})` : ''}: -${money(d.amount)}` }),
      canManage && unpaid && !hasSplits ? btn('×', 'btn-bad', removeDiscount(o, d)) : null)),
    el('div', { class: 'row' }, el('span', { text: 'الإجمالي' }), el('strong', { text: money(o.grand_total) })),
    el('div', { class: 'row' }, el('span', { text: `${LABELS.payment[o.payment_status] || o.payment_status} — المدفوع ${money(paid)}` }), el('span', { text: `المتبقي ${money(remaining)}` })),
    hasSplits ? splitsPanel(o) : null, payForm, el('div', { class: 'row' }, actions));
}

/* ── التشغيل ── */
const tick = guard(async () => { await Promise.all([loadShift(), loadTables(), loadTableOrders()]); });
guard(async () => { await Promise.all([loadShift(), loadTables()]); })();
setInterval(tick, 15000);
