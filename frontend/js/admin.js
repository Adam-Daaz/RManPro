Api.requireLogin(['manager', 'admin']);
const { el, money, toast, modal } = UI;
const me = Api.user();
const isAdmin = me.role === 'admin';
UI.mountNav(document.getElementById('nav'));
const panel = document.getElementById('panel');

/* ── مساعدات عامة ── */
const STATIONS = { kitchen: 'المطبخ', bar: 'المشروبات', cashier: 'الكاشير' };
const TABLE_STATUS = { free: 'فارغة', occupied: 'مشغولة', reserved: 'محجوزة', cleaning: 'تنظيف' };
const ROLES = { admin: 'أدمن', manager: 'مدير', cashier: 'كاشير', waiter: 'ويتر', chef: 'شيف', driver: 'سائق' };
const opts = (obj) => Object.entries(obj).map(([value, label]) => ({ value, label }));

/** نموذج منبثق: fields = [{name,label,type,options,value,placeholder,hint}] → onSubmit(body) */
function form(title, fields, submitText, onSubmit) {
  const inputs = fields.map((f) => {
    let input;
    if (f.type === 'select') {
      input = el('select', {}, (f.options || []).map((o) => el('option', { value: o.value, text: o.label })));
      if (f.value !== undefined && f.value !== null) input.value = f.value;
    } else if (f.type === 'checkbox') {
      input = el('input', { type: 'checkbox' });
      input.checked = !!f.value;
    } else {
      input = el('input', { type: f.type || 'text', step: f.type === 'number' ? 'any' : undefined, placeholder: f.placeholder || '', autocomplete: 'off' });
      input.value = f.value ?? '';
    }
    return { f, input };
  });
  const collect = () => {
    const body = {};
    for (const { f, input } of inputs) {
      if (f.type === 'checkbox') body[f.name] = input.checked;
      else if (input.value !== '') body[f.name] = f.type === 'number' ? Number(input.value) : input.value.trim();
    }
    return body;
  };
  const content = el('div', {}, inputs.map(({ f, input }) => el('div', {}, el('label', { text: f.label }), input, f.hint ? el('div', { class: 'muted', text: f.hint }) : null)));
  return modal(title, content, [{ text: submitText, class: 'btn-primary', run: async (close) => { await onSubmit(collect()); close(); } }]);
}

function dataTable(headers, rows) {
  return el('div', { class: 'scroll' }, el('table', { class: 'dt' },
    el('thead', {}, el('tr', {}, headers.map((h) => el('th', { text: h })))),
    el('tbody', {}, rows.length ? rows : [el('tr', {}, el('td', { colspan: headers.length, class: 'muted', text: 'لا توجد بيانات' }))])));
}
const row = (cells, off) => el('tr', { class: off ? 'off' : '' }, cells.map((c) => el('td', {}, c)));
const acts = (...buttons) => el('div', { class: 'acts' }, buttons);
const button = (text, fn, cls = '') => el('button', { class: cls, text, on: { click: async () => { try { await fn(); } catch (e) { toast(e.message, 'error'); } } } });
const reload = () => show(current);
const done = async (message) => { toast(message, 'ok'); await reload(); };

/* ══ الأصناف والوصفات ══ */
let categoriesCache = [];
async function loadCategories() { categoriesCache = (await Api.get('/api/menu/categories')).categories; return categoriesCache; }
const categoryOptions = () => categoriesCache.filter((c) => c.is_active).map((c) => ({ value: c.id, label: c.name }));

function itemFields(item = {}) {
  return [
    { name: 'name', label: 'الاسم', value: item.name },
    { name: 'category_id', label: 'الفئة', type: 'select', options: categoryOptions(), value: item.category_id },
    { name: 'price', label: 'السعر (شامل الضريبة)', type: 'number', value: item.price },
    { name: 'cost', label: 'التكلفة (اختياري)', type: 'number', value: item.cost },
    { name: 'code', label: 'الكود (اختياري)', value: item.code },
    { name: 'description', label: 'الوصف (اختياري)', value: item.description },
    { name: 'sort_order', label: 'الترتيب', type: 'number', value: item.sort_order ?? 0 },
  ];
}

async function recipeDialog(item) {
  const [{ ingredients }, { items: stock }] = await Promise.all([Api.get(`/api/menu/items/${item.id}/recipe`), Api.get('/api/inventory')]);
  if (!stock.length) return toast('أضف أصنافًا للمخزون أولًا (تبويب المخزون)', 'error');
  const list = el('div', {});
  const lines = [];
  const addLine = (sel, qty) => {
    const select = el('select', {}, stock.map((s) => el('option', { value: s.id, text: `${s.name} (${s.unit})` })));
    if (sel) select.value = sel;
    const q = el('input', { type: 'number', step: 'any', min: '0', placeholder: 'الكمية لكل وحدة', value: qty ?? '' });
    const line = { select, q };
    const wrap = el('div', { class: 'row' }, select, q, el('button', { text: '×', class: 'btn-bad', on: { click: () => { lines.splice(lines.indexOf(line), 1); wrap.remove(); } } }));
    lines.push(line);
    list.append(wrap);
  };
  ingredients.forEach((i) => addLine(i.inventory_item_id, i.qty_per_unit));
  modal(`وصفة: ${item.name}`, el('div', {}, el('p', { class: 'muted', text: 'مكوّنات الوحدة الواحدة من الصنف؛ تُخصم من المخزون عند تأكيد الطلب.' }), list,
    el('button', { text: '+ مكوّن', on: { click: () => addLine() } })), [{
    text: 'حفظ الوصفة', class: 'btn-primary', run: async (close) => {
      await Api.put(`/api/menu/items/${item.id}/recipe`, { ingredients: lines.map((l) => ({ inventory_item_id: l.select.value, qty_per_unit: Number(l.q.value) })) });
      close();
      await done('حُفظت الوصفة');
    },
  }]);
}

let itemFilter = { q: '', category_id: '' };
async function itemsTab() {
  await loadCategories();
  const qs = new URLSearchParams({ limit: '100', ...Object.fromEntries(Object.entries(itemFilter).filter(([, v]) => v)) });
  const { items } = await Api.get(`/api/menu/items?${qs}`);
  const search = el('input', { placeholder: 'بحث بالاسم أو الكود', value: itemFilter.q });
  const cat = el('select', {}, el('option', { value: '', text: 'كل الفئات' }), categoryOptions().map((o) => el('option', { value: o.value, text: o.label })));
  cat.value = itemFilter.category_id;
  const apply = () => { itemFilter = { q: search.value.trim(), category_id: cat.value }; reload(); };
  search.addEventListener('keydown', (e) => { if (e.key === 'Enter') apply(); });
  cat.addEventListener('change', apply);

  return el('div', {},
    el('div', { class: 'bar' }, search, cat, button('بحث', apply), el('span', { class: 'sp' }),
      button('+ صنف جديد', () => form('صنف جديد', itemFields(), 'إضافة', async (b) => {
        await Api.post('/api/menu/items', b);
        await done('أُضيف الصنف');
      }), 'btn-primary')),
    dataTable(['الصنف', 'الفئة', 'السعر', 'متاح', 'مكوّنات', ''], items.map((i) => row([
      `${i.name}${i.is_active ? '' : ' (معطّل)'}`, i.category_name, money(i.price),
      i.is_active ? button(i.is_available ? 'متاح' : 'نفد', async () => { await Api.patch(`/api/menu/items/${i.id}/toggle`, { is_available: !i.is_available }); await reload(); }, i.is_available ? 'btn-ok' : 'btn-bad') : '—',
      i.ingredients_count,
      acts(
        button('تعديل', () => form(`تعديل: ${i.name}`, itemFields(i), 'حفظ', async (b) => { await Api.patch(`/api/menu/items/${i.id}`, b); await done('حُفظ الصنف'); })),
        button('الوصفة', () => recipeDialog(i)),
        i.is_active
          ? button('حذف', async () => {
            if (!confirm(`حذف "${i.name}"؟ (إن كان له طلبات سابقة يُعطَّل فقط)`)) return;
            const r = await Api.del(`/api/menu/items/${i.id}`);
            await done(r.deleted ? 'حُذف الصنف' : 'عُطِّل الصنف (له طلبات سابقة)');
          }, 'btn-bad')
          : button('تفعيل', async () => { await Api.patch(`/api/menu/items/${i.id}`, { is_active: true }); await done('فُعِّل الصنف'); })),
    ], !i.is_active))));
}

/* ══ الفئات ══ */
async function categoriesTab() {
  const cats = await loadCategories();
  const fields = (c = {}) => [
    { name: 'name', label: 'الاسم', value: c.name },
    { name: 'station', label: 'قسم التحضير (تذاكر الطباعة)', type: 'select', options: opts(STATIONS), value: c.station || 'kitchen' },
  ];
  const move = async (i, d) => {
    const ids = cats.map((c) => c.id);
    [ids[i], ids[i + d]] = [ids[i + d], ids[i]];
    await Api.patch('/api/menu/categories/reorder', { ids });
    await reload();
  };
  return el('div', {},
    el('div', { class: 'bar' }, el('span', { class: 'sp' }), button('+ فئة جديدة', () => form('فئة جديدة', fields(), 'إضافة', async (b) => { await Api.post('/api/menu/categories', { ...b, sort_order: cats.length }); await done('أُضيفت الفئة'); }), 'btn-primary')),
    dataTable(['الفئة', 'القسم', 'الأصناف', ''], cats.map((c, i) => row([
      `${c.name}${c.is_active ? '' : ' (معطّلة)'}`, STATIONS[c.station], c.items,
      acts(
        button('↑', () => (i > 0 ? move(i, -1) : null)),
        button('↓', () => (i < cats.length - 1 ? move(i, 1) : null)),
        button('تعديل', () => form(`تعديل: ${c.name}`, fields(c), 'حفظ', async (b) => { await Api.patch(`/api/menu/categories/${c.id}`, b); await done('حُفظت الفئة'); })),
        c.is_active
          ? button('حذف', async () => {
            if (!confirm(`حذف الفئة "${c.name}"؟ (إن كان فيها أصناف تُعطَّل فقط)`)) return;
            const r = await Api.del(`/api/menu/categories/${c.id}`);
            await done(r.deleted ? 'حُذفت الفئة' : 'عُطِّلت الفئة');
          }, 'btn-bad')
          : button('تفعيل', async () => { await Api.patch(`/api/menu/categories/${c.id}`, { is_active: true }); await done('فُعِّلت الفئة'); })),
    ], !c.is_active))));
}

/* ══ الطاولات ══ */
async function tablesTab() {
  const { tables } = await Api.get('/api/tables?all=true');
  const fields = (t = {}) => [
    { name: 'table_number', label: 'رقم الطاولة', type: 'number', value: t.table_number },
    { name: 'capacity', label: 'عدد المقاعد', type: 'number', value: t.capacity ?? 4 },
    { name: 'area', label: 'المنطقة (اختياري)', value: t.area },
  ];
  return el('div', {},
    el('div', { class: 'bar' }, el('span', { class: 'sp' }), button('+ طاولة جديدة', () => form('طاولة جديدة', fields(), 'إضافة', async (b) => { await Api.post('/api/tables', b); await done('أُضيفت الطاولة'); }), 'btn-primary')),
    dataTable(['الطاولة', 'المقاعد', 'المنطقة', 'الحالة', ''], tables.map((t) => {
      const sel = el('select', {}, opts(TABLE_STATUS).map((o) => el('option', { value: o.value, text: o.label })));
      sel.value = t.status;
      sel.addEventListener('change', async () => { try { await Api.patch(`/api/tables/${t.id}/status`, { status: sel.value }); toast('تم', 'ok'); } catch (e) { toast(e.message, 'error'); await reload(); } });
      return row([`${t.table_number}${t.is_active ? '' : ' (معطّلة)'}`, t.capacity, t.area || '—', t.is_active ? sel : '—',
        acts(button('تعديل', () => form(`طاولة ${t.table_number}`, fields(t), 'حفظ', async (b) => { await Api.patch(`/api/tables/${t.id}`, b); await done('حُفظت الطاولة'); })),
          t.is_active
            ? button('حذف', async () => {
              if (!confirm(`حذف طاولة ${t.table_number}؟ (إن كانت لها طلبات سابقة تُعطَّل فقط)`)) return;
              const r = await Api.del(`/api/tables/${t.id}`);
              await done(r.deleted ? 'حُذفت الطاولة' : 'عُطِّلت الطاولة');
            }, 'btn-bad')
            : button('تفعيل', async () => { await Api.patch(`/api/tables/${t.id}`, { is_active: true }); await done('فُعِّلت الطاولة'); }))], !t.is_active);
    })));
}

/* ══ الموظفون ══ */
async function staffTab() {
  const { staff } = await Api.get('/api/staff');
  const roleOptions = opts(isAdmin ? ROLES : Object.fromEntries(Object.entries(ROLES).filter(([k]) => !['admin', 'manager'].includes(k))));
  const create = () => form('موظف جديد', [
    { name: 'name', label: 'الاسم' },
    { name: 'phone', label: 'الجوال (اسم الدخول)', placeholder: '05xxxxxxxx' },
    { name: 'role', label: 'الدور', type: 'select', options: roleOptions },
    { name: 'pin', label: 'PIN من 6 أرقام (للكاشير/الويتر/الشيف/السائق)', hint: 'أو كلمة سر أدناه' },
    { name: 'password', label: 'كلمة السر (10 أحرف فأكثر — إلزامية للمدير والأدمن)', type: 'password' },
    ...(isAdmin ? [{ name: 'monthly_salary', label: 'الراتب الشهري (اختياري)', type: 'number' }] : []),
  ], 'إضافة', async (b) => { await Api.post('/api/staff', b); await done('أُضيف الموظف'); });
  const edit = (s) => form(`تعديل: ${s.name}`, [
    { name: 'name', label: 'الاسم', value: s.name },
    { name: 'phone', label: 'الجوال', value: s.phone },
    ...(s.id === me.id ? [] : [{ name: 'role', label: 'الدور', type: 'select', options: opts(ROLES), value: s.role }]),
    { name: 'pin', label: 'PIN جديد (اتركه فارغًا لعدم التغيير)' },
    { name: 'password', label: 'كلمة سر جديدة (اتركها فارغة لعدم التغيير)', type: 'password' },
    ...(isAdmin ? [{ name: 'monthly_salary', label: 'الراتب الشهري', type: 'number', value: s.monthly_salary }] : []),
  ], 'حفظ', async (b) => { await Api.patch(`/api/staff/${s.id}`, b); await done('حُفظ الموظف'); });

  return el('div', {},
    el('div', { class: 'bar' }, el('span', { class: 'sp' }), button('+ موظف جديد', create, 'btn-primary')),
    dataTable(['الاسم', 'الجوال', 'الدور', 'آخر دخول', ...(isAdmin ? ['الراتب'] : []), ''], staff.map((s) => row([
      `${s.name}${s.is_active ? '' : ' (معطّل)'}`, s.phone, ROLES[s.role], s.last_login_at ? new Date(s.last_login_at).toLocaleString('ar') : '—',
      ...(isAdmin ? [s.monthly_salary === null ? '—' : money(s.monthly_salary)] : []),
      acts(button('تعديل', () => edit(s)),
        s.id === me.id ? null : s.is_active
          ? button('تعطيل', async () => { if (confirm(`تعطيل ${s.name}؟ سيُنهى دخوله فورًا.`)) { await Api.del(`/api/staff/${s.id}`); await done('عُطِّل الموظف'); } }, 'btn-bad')
          : button('تفعيل', async () => { await Api.patch(`/api/staff/${s.id}`, { is_active: true }); await done('فُعِّل الموظف'); })),
    ], !s.is_active))));
}

/* ══ المخزون ══ */
const UNITS = { kg: 'كجم', g: 'جرام', l: 'لتر', ml: 'مل', pcs: 'قطعة' };
async function inventoryTab() {
  const { items } = await Api.get('/api/inventory');
  const adjust = (i) => form(`حركة على: ${i.name}`, [
    { name: 'type', label: 'النوع', type: 'select', options: [{ value: 'purchase', label: 'شراء (زيادة)' }, { value: 'waste', label: 'هدر (نقص)' }, { value: 'count', label: 'جرد (الكمية الفعلية الآن)' }, { value: 'adjustment', label: 'تسوية (+/−)' }] },
    { name: 'quantity', label: 'الكمية', type: 'number' },
    { name: 'unit_cost', label: 'سعر الوحدة (للشراء فقط)', type: 'number' },
    { name: 'note', label: 'ملاحظة (اختياري)' },
  ], 'تسجيل', async (b) => { await Api.post(`/api/inventory/${i.id}/adjust`, b); await done('سُجّلت الحركة'); });
  return el('div', {},
    el('div', { class: 'bar' }, el('span', { class: 'sp' }), button('+ صنف مخزون', () => form('صنف مخزون جديد', [
      { name: 'name', label: 'الاسم' }, { name: 'unit', label: 'الوحدة', type: 'select', options: opts(UNITS) },
      { name: 'quantity', label: 'الكمية الحالية', type: 'number', value: 0 }, { name: 'min_quantity', label: 'حد التنبيه', type: 'number', value: 0 },
      { name: 'unit_cost', label: 'سعر الوحدة', type: 'number', value: 0 }, { name: 'supplier', label: 'المورّد (اختياري)' },
    ], 'إضافة', async (b) => { await Api.post('/api/inventory', b); await done('أُضيف للمخزون'); }), 'btn-primary')),
    dataTable(['الصنف', 'الكمية', 'حد التنبيه', 'سعر الوحدة', ''], items.map((i) => row([
      i.is_low_stock ? el('span', {}, i.name, ' ', el('span', { class: 'badge cancelled', text: 'ناقص' })) : i.name,
      `${i.quantity} ${UNITS[i.unit] || i.unit}`, i.min_quantity, money(i.unit_cost), acts(button('حركة', () => adjust(i))),
    ]))));
}

/* ══ الخصومات ══ */
async function discountsTab() {
  const { discounts } = await Api.get('/api/discounts');
  const fields = [
    { name: 'code', label: 'الرمز (حروف/أرقام)' }, { name: 'name', label: 'الاسم' },
    { name: 'type', label: 'النوع', type: 'select', options: [{ value: 'percent', label: 'نسبة %' }, { value: 'fixed', label: 'مبلغ' }] },
    { name: 'value', label: 'القيمة', type: 'number' }, { name: 'min_order_total', label: 'حد أدنى للفاتورة', type: 'number', value: 0 },
    { name: 'usage_limit', label: 'حد الاستخدام (اختياري)', type: 'number' }, { name: 'requires_approval_over', label: 'يحتاج اعتماد مدير فوق مبلغ (اختياري)', type: 'number' },
  ];
  return el('div', {},
    el('div', { class: 'bar' }, el('span', { class: 'sp' }), button('+ خصم جديد', () => form('خصم جديد', fields, 'إضافة', async (b) => { await Api.post('/api/discounts', b); await done('أُضيف الخصم'); }), 'btn-primary')),
    dataTable(['الرمز', 'الاسم', 'القيمة', 'الاستخدام', ''], discounts.map((d) => row([
      `${d.code}${d.is_active ? '' : ' (معطّل)'}`, d.name, d.type === 'percent' ? `${d.value}%` : money(d.value), `${d.used_count}${d.usage_limit ? ` / ${d.usage_limit}` : ''}`,
      acts(d.is_active
        ? button('تعطيل', async () => { await Api.del(`/api/discounts/${d.id}`); await done('عُطِّل الخصم'); }, 'btn-bad')
        : button('تفعيل', async () => { await Api.patch(`/api/discounts/${d.id}`, { is_active: true }); await done('فُعِّل الخصم'); })),
    ], !d.is_active))));
}

/* ══ التبويبات ══ */
const TABS = [['items', 'الأصناف والوصفات', itemsTab], ['categories', 'الفئات', categoriesTab], ['tables', 'الطاولات', tablesTab],
  ['staff', 'الموظفون', staffTab], ['inventory', 'المخزون', inventoryTab], ['discounts', 'الخصومات', discountsTab]];
let current = 'items';
async function show(name) {
  current = name;
  document.getElementById('tabs').replaceChildren(...TABS.map(([key, label]) => el('button', { class: key === name ? 'on' : '', text: label, on: { click: () => show(key) } })));
  try {
    panel.replaceChildren(await TABS.find(([k]) => k === name)[2]());
  } catch (e) {
    panel.replaceChildren(el('div', { class: 'muted', text: `تعذّر التحميل: ${e.message}` }));
  }
}
show('items');
