Api.requireLogin(['chef', 'waiter', 'cashier', 'manager', 'admin']);
const { el, toast } = UI;
UI.mountNav(document.getElementById('nav'));

// الانتقال التالي لكل عمود (تسلسل الحالات في الخادم)
const COLUMNS = [
  { status: 'confirmed', title: 'جديد', next: 'preparing', label: 'بدء التحضير' },
  { status: 'preparing', title: 'قيد التحضير', next: 'ready', label: 'جاهز' },
  { status: 'ready', title: 'جاهز للتقديم', next: 'served', label: 'تم التقديم' },
];

const ageMin = (iso) => Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));

async function advance(order, next) {
  try {
    await Api.patch(`/api/orders/${order.id}/status`, { status: next });
    await load();
  } catch (e) { toast(e.message, 'error'); }
}

function card(order, col) {
  return el('div', { class: 'card kcard' },
    el('div', { class: 'row' },
      el('strong', { text: `#${order.order_number}${order.table_number ? ` — طاولة ${order.table_number}` : ''}` }),
      el('span', { class: 'muted', text: `${ageMin(order.created_at)} د` })),
    order.items.map((i) => el('div', {},
      el('strong', { text: `${i.quantity} × ` }), i.name,
      i.modifiers.length ? el('div', { class: 'muted', text: i.modifiers.join('، ') }) : null,
      i.notes ? el('div', { class: 'muted', text: `ملاحظة: ${i.notes}` }) : null)),
    el('button', { class: 'btn-primary', text: col.label, on: { click: () => advance(order, col.next) } }));
}

async function load() {
  try {
    const { orders } = await Api.get('/api/orders?status=confirmed,preparing,ready&limit=100');
    const board = document.getElementById('board');
    board.replaceChildren(...COLUMNS.map((col) => {
      const mine = orders.filter((o) => o.status === col.status).sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
      return el('div', { class: 'kcol' }, el('h3', {}, col.title, el('span', { class: 'badge', text: mine.length })), mine.map((o) => card(o, col)));
    }));
    document.getElementById('status').textContent = `آخر تحديث ${new Date().toLocaleTimeString('ar')} — يتجدد تلقائيًا كل 4 ثوانٍ`;
  } catch (e) {
    document.getElementById('status').textContent = `تعذّر التحديث: ${e.message}`;
  }
}
load();
setInterval(load, 4000);
