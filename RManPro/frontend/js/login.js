    const form = document.getElementById('loginForm');
    const msg = document.getElementById('msg');
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const formData = new FormData(form);
      const obj = Object.fromEntries(formData.entries());
      msg.textContent = ''; msg.className = '';
      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(obj)
        });
        const data = await res.json();
        if (res.ok) {
          // store tokens
          localStorage.setItem('access_token', data.access_token);
          localStorage.setItem('refresh_token', data.refresh_token);
          // redirect to protected page (dashboard or pos)
          window.location.href = '/pos.html';
        } else {
          msg.className = 'error';
          msg.textContent = data.error?.message || 'فشل الدخول';
        }
      } catch (err) {
        msg.className = 'error';
        msg.textContent = 'حدث خطأ في الاتصال';
        console.error(err);
      }
    });
  
