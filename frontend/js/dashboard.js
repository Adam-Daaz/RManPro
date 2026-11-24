Api.requireLogin(['manager', 'admin']);
const { el, money, toast, LABELS } = UI;
UI.mountNav(document.getElementById('nav'));
const $ = (id) => document.getElementById(id);

const METRICS = [
  ['orders_today', 'طلبات اليوم', (v) => v],
  ['gross_sales_today', 'المبيعات', money],
  ['refunds_today', 'المرتجعات', money],
  ['net_revenue_today', 'صافي الإيراد', money],
  ['open_orders', 'طلبات مفتوحة', (v) => v],
  ['open_shifts', 'ورديات مفتوحة', (v) => v],
  ['pending_refunds', 'مرتجعات معلّقة', (v) => v],
  ['low_stock_alerts', 'نواقص المخزون', (v) => v],
  ['failed_print_jobs', 'طباعة فاشلة', (v) => v],
];
const empty = (text) => el('div', { class: 'muted', text });

async function decide(refund, decision) {
  try {
    await Api.patch(`/api/refunds/${refund.id}/approve`, { decision });
    toast(decision === 'approved' ? 'تم اعتماد المرتجع' : 'تم رفض المرتجع', 'ok');
    await load();
  } catch (e) { toast(e.message, 'error'); }
}

async function load() {
  try {
    const [ov, recent, refunds] = await Promise.all([
      Api.get('/api/dashboard/overview'),
      Api.get('/api/dashboard/recent-orders'),
      Api.get('/api/refunds?status=pending'),
    ]);

    $('metrics').replaceChildren(...METRICS.map(([key, label, fmt]) =>
      el('div', { class: 'card metric' }, el('div', { class: 'v', text: fmt(ov.metrics[key]) }), el('div', { class: 'l', text: label }))));

    $('refunds').replaceChildren(...(refunds.refunds.length ? refunds.refunds.map((r) =>
      el('div', { class: 'row' },
        el('span', { text: `طلب #${r.order_number} — ${money(r.amount)} — ${r.reason_code} (${r.refund_method})` }),
        el('span', {}, el('button', { class: 'btn-ok', text: 'اعتماد', on: { click: () => decide(r, 'approved') } }),
          el('button', { class: 'btn-bad', text: 'رفض', on: { click: () => decide(r, 'rejected') } })))) : [empty('لا توجد مرتجعات معلّقة')]));

    $('shifts').replaceChildren(...(ov.shifts.length ? ov.shifts.map((s) =>
      el('div', { class: 'row' }, el('span', { text: `${s.staff_name} (${s.staff_role})` }),
        el('span', { class: 'muted', text: `افتتاحي ${money(s.opening_cash)} — منذ ${new Date(s.opened_at).toLocaleTimeString('ar')}` }))) : [empty('لا توجد ورديات مفتوحة')]));

    $('lowStock').replaceChildren(...(ov.low_stock_alerts.length ? ov.low_stock_alerts.map((a) =>
      el('div', { class: 'row' }, el('strong', { text: a.name }), el('span', { text: `${a.quantity} ${a.unit} (الحد الأدنى ${a.min_quantity})` }))) : [empty('لا توجد تنبيهات')]));

    $('recent').replaceChildren(...(recent.recent_orders.length ? recent.recent_orders.map((o) =>
      el('div', { class: 'row' },
        el('span', {}, `#${o.order_number} `, el('span', { class: `badge ${o.status}`, text: LABELS.status[o.status] || o.status })),
        el('span', { class: 'muted', text: `${LABELS.payment[o.payment_status] || o.payment_status} — ${money(o.grand_total)}` }))) : [empty('لا توجد طلبات اليوم')]));

    $('status').textContent = `آخر تحديث ${new Date().toLocaleTimeString('ar')} — يتجدد تلقائيًا كل 20 ثانية`;
  } catch (e) {
    $('status').textContent = `تعذّر التحديث: ${e.message}`;
  }
}
load();
setInterval(load, 20000);
