    let lastOrderId = null;

    async function loadOrders() {
      const res = await fetch('/api/orders', {method: 'GET'});
      const data = await res.json();
      const orders = data.orders || [];
      const container = document.getElementById('ordersList');
      
      if (orders.length === 0) {
        container.innerHTML = '<div class="no-orders">لا توجد طلبات حالياً</div>';
        return;
      }

      // Group by status for better visualization
      const statusOrder = {
        pending: [],
        confirmed: [],
        preparing: [],
        ready: [],
        served: [],
        paid: []
      };

      orders.forEach(o => {
        if (statusOrder[o.status]) statusOrder[o.status].push(o);
      });

      let html = '';
      const statusLabels = {
        pending: 'في انتظار التأكيد',
        confirmed: 'مؤكد',
        preparing: 'ينتهي التحضير',
        ready: 'جاهز',
        served: 'تمServing',
        paid: '已完成支付'
      };
      const statusColors = {
        pending: '#6b7280',
        confirmed: '#9ca3af',
        preparing: '#f59e0b',
        ready: '#10b981',
        served: '#8b5cf6',
        paid: '#6366f1'
      };

      Object.keys(statusOrder).forEach(status => {
        const orders = statusOrder[status];
        if (orders.length === 0) return;
        html += `<div class="order-card ${status}" style="border-color: ${statusColors[status]}">
                    <div class="order-header">
                      <span class="order-id">طلب #${orders[0].id}</span>
                      <span class="order-status">${statusLabels[status] || status}</span>
                    </div>
                    <div class="order-items">`;

        orders.forEach(order => {
          const items = order.items || [];
          html += `<div class="order-item"><span>${order.item_name || 'صنف'}</span><span class="order-item-qty">${order.quantity || 1} وحدة</span></div>`;
        });

        html += `</div></div>`;
      });

      container.innerHTML = html;
    }

    // Auto-refresh every 3 seconds
    setInterval(() => {
      loadOrders();
    }, 3000);

    // Initial load
    loadOrders();
  
