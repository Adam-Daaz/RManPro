      let currentTable = null;
      let orderItems = [];
      let customerPhone = '';

      //Load tables
      async function loadTables() {
        const res = await fetch('/api/tables');
        const tables = await res.json();
        const container = document.getElementById('tableList');
        container.innerHTML = '';
        tables.forEach(t => {
          const btn = document.createElement('button');
          btn.className = `table-btn ${t.status}`;

          btn.textContent = `طاولة ${t.id} ${t.capacity} مقاعد`;
          btn.onclick = () => selectTable(t);
          container.appendChild(btn);
        });
      }

      // Select table
      function selectTable(table) {
        currentTable = table.id;
        // update visual
        document.querySelectorAll('.table-btn').forEach(b => b.classList.remove('occupied','free'));
        const btn = event.currentTarget;
        btn.classList.add(table.status === 'free' ? 'free' : 'occupied');
        document.getElementById('menuSection').style.display = 'block';
        loadMenu();
      }

      // Load menu items
      async function loadMenu() {
        const res = await fetch('/api/menu');
        const items = await res.json();
        const container = document.getElementById('menuList');
        container.innerHTML = '';
        items.forEach(cat => {
          const catDiv = document.createElement('div');
          catDiv.innerHTML = `<div><strong>${cat.name}</strong></div>`;
          cat.menu_items.forEach(mi => {
            const el = document.createElement('div');
            el.className = 'menu-item';
            el.textContent = `${mi.name} — ${mi.price} ريال`;
            el.onclick = () => addItemToOrder(mi);
            container.appendChild(el);
          });
        });
        document.getElementById('menuSection').style.display = 'block';
      }

      // Add item to order
      async function addItemToOrder(item) {
        const exists = orderItems.find(i => i.menu_item_id === item.id);
        if (exists) {
          exists.quantity += 1;
        } else {
          orderItems.push({ ...item, quantity: 1 });
        }
        renderOrder();
      }

      // Remove item
      function removeItem(id) {
        orderItems = orderItems.filter(i => i.menu_item_id !== id);
        renderOrder();
      }

      // Render order UI
      function renderOrder() {
        const container = document.getElementById('orderList');
        const summary = document.getElementById('orderSummary');
        const payBtn = document.getElementById('payBtn');

        let subtotal = 0, discount = 0, tax = 0;

        container.innerHTML = '';
        orderItems.forEach((it, idx) => {
          const lineTotal = Number(it.quantity) * Number(it.unit_price || 0);
          subtotal += lineTotal;

          const div = document.createElement('div');
          div.className = 'menu-item';
          div.innerHTML = `
            ${it.name} × ${it.quantity} = ${lineTotal} ريال
            <button class="btn-small" data-remove-id="${it.id}">حذف</button>
          `;
          container.appendChild(div);
        });

        // calculate discount/tax (simple: 0 for now, can be enhanced)
        discount = 0; tax = subtotal * 0.15; // 15% tax estimate

        document.getElementById('subtotal').textContent = subtotal.toFixed(2);
        document.getElementById('discount').textContent = discount.toFixed(2);
        document.getElementById('tax').textContent = tax.toFixed(2);
        document.getElementById('grandTotal').textContent = (subtotal - discount + tax).toFixed(2);

        payBtn.disabled = orderItems.length === 0;
      }

      // Pay order
      async function payOrder() {
        const res = await fetch('/api/orders/:id/pay', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: Number(document.getElementById('grandTotal').textContent),
            payment_method: 'cash'
          })
        });
        const data = await res.json();
        if (res.ok) {
          alert('تم الدفع successfully');
          // reset order
          orderItems = [];
          renderOrder();
          // reload tables
          loadTables();
        } else {
          alert(data.error?.message || 'فشل الدفع');
        }
      }

      // Init
      loadTables();
    

// CSP: لا معالجات inline — حذف الصنف عبر event delegation.
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-remove-id]');
  if (btn) removeItem(btn.dataset.removeId);
});

