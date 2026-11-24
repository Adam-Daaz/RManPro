const form = document.getElementById('loginForm');
const msg = document.getElementById('msg');

// جلسة قائمة؟ اذهب مباشرة لصفحة الدور
try {
  const u = JSON.parse(localStorage.getItem('user'));
  if (u && localStorage.getItem('access_token')) location.replace(Api.homeFor(u.role));
} catch { /* لا جلسة */ }

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  msg.textContent = '';
  msg.className = '';
  const body = Object.fromEntries(new FormData(form).entries());
  try {
    const res = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) {
      msg.className = 'error';
      msg.textContent = data.error?.message === 'invalid credentials' ? 'رقم الجوال أو كلمة السر/الـ PIN غير صحيحة' : data.error?.message || 'فشل الدخول';
      return;
    }
    localStorage.setItem('access_token', data.access_token);
    localStorage.setItem('refresh_token', data.refresh_token);
    localStorage.setItem('user', JSON.stringify(data.user));
    location.href = Api.homeFor(data.user.role);
  } catch {
    msg.className = 'error';
    msg.textContent = 'تعذّر الاتصال بالخادم';
  }
});
