"use strict";

/*
 * Shared navigation and page guard for RMan pages.
 * - Redirects a user who opens a page their role may not use (page guard).
 *   The role is read from the access token payload, not from localStorage.
 * - Renders links allowed for the signed-in user's role.
 * - Shows the user's real name (from /api/auth/me or the login response).
 * - Handles logout.
 *
 * Usage: add `<div id="appNav"></div>` to the page, then include this script
 * before the page's own script. The guard works even without the #appNav node.
 */
(function () {
  // The server owns the version (backend/package.json -> /api/version), so a
  // release bump happens in one place.
  let APP_VERSION = "";

  const ROLE_LABELS = {
    admin: "مدير النظام",
    manager: "مدير",
    cashier: "كاشير",
    waiter: "نادل",
    chef: "شيف",
    driver: "سائق",
  };

  function roleLabel(role) {
    return window.RManI18n && window.RManI18n.roleLabel
      ? window.RManI18n.roleLabel(role)
      : ROLE_LABELS[role] || role;
  }

  // Single source of truth for role permissions. Order matters: the first
  // link a role may open is also that role's home page after login.
  const NAV_LINKS = [
    { href: "/dashboard.html", label: "لوحة التحكم", i18nKey: "nav_dashboard", roles: ["admin", "manager"] },
    { href: "/pos.html", label: "نقاط البيع", i18nKey: "nav_pos", roles: ["admin", "manager", "cashier", "waiter"] },
    {
      href: "/shifts.html",
      label: "الوردية والصندوق",
      i18nKey: "nav_shifts",
      roles: ["admin", "manager", "cashier"],
    },
    {
      href: "/reservations.html",
      label: "الحجوزات والخدمة",
      i18nKey: "nav_reservations",
      roles: ["admin", "manager", "cashier", "waiter"],
    },
    {
      href: "/tables-qr.html",
      label: "رموز الطاولات",
      i18nKey: "nav_tables_qr",
      roles: ["admin", "manager"],
    },
    { href: "/kds.html", label: "المطبخ", i18nKey: "nav_kds", roles: ["admin", "manager", "chef"] },
    { href: "/driver.html", label: "السائق", i18nKey: "nav_driver", roles: ["admin", "manager", "driver"] },
    { href: "/menu-admin.html", label: "إدارة المنيو", i18nKey: "nav_menu", roles: ["admin", "manager"] },
    {
      href: "/settings-operations.html",
      label: "إعدادات التشغيل",
      i18nKey: "nav_settings_operations",
      roles: ["admin", "manager"],
    },
    { href: "/promotions.html", label: "العروض", i18nKey: "nav_promotions", roles: ["admin", "manager"] },
    { href: "/materials.html", label: "الخامات", i18nKey: "nav_materials", roles: ["admin", "manager"] },
    { href: "/inventory.html", label: "المخزون", i18nKey: "nav_inventory", roles: ["admin", "manager"] },
    { href: "/recipes.html", label: "الوصفات", i18nKey: "nav_recipes", roles: ["admin", "manager"] },
    {
      href: "/customers.html",
      label: "العملاء",
      i18nKey: "nav_customers",
      roles: ["admin", "manager", "cashier"],
    },
    {
      href: "/orders.html",
      label: "الطلبات والاسترجاع",
      i18nKey: "nav_orders",
      roles: ["admin", "manager", "cashier"],
    },
    { href: "/audit.html", label: "سجل التدقيق", i18nKey: "nav_audit", roles: ["admin", "manager"] },
    { href: "/zatca.html", label: "ربط ZATCA", i18nKey: "nav_zatca", roles: ["admin", "manager"] },
    { href: "/smtp-setup.html", label: "إعدادات SMTP", i18nKey: "nav_smtp", roles: ["admin"] },
    { href: "/demo.html", label: "وضع الديمو", i18nKey: "nav_demo", roles: ["admin"] },
  ];

  const NAV_GROUPS = [
    { id: "ops", i18nKey: "nav_group_ops" },
    { id: "stock", i18nKey: "nav_group_stock" },
    { id: "reports", i18nKey: "nav_group_reports" },
    { id: "customers", i18nKey: "nav_group_customers" },
    { id: "settings", i18nKey: "nav_group_settings" },
  ];

  const NAV_LINK_GROUP = {
    "/pos.html": "ops",
    "/shifts.html": "ops",
    "/reservations.html": "ops",
    "/tables-qr.html": "ops",
    "/kds.html": "ops",
    "/driver.html": "ops",
    "/menu-admin.html": "stock",
    "/materials.html": "stock",
    "/inventory.html": "stock",
    "/recipes.html": "stock",
    "/dashboard.html": "reports",
    "/orders.html": "reports",
    "/customers.html": "customers",
    "/promotions.html": "customers",
    "/settings-operations.html": "settings",
    "/zatca.html": "settings",
    "/smtp-setup.html": "settings",
    "/audit.html": "settings",
    "/demo.html": "settings",
  };
  NAV_LINKS.forEach((link) => {
    link.group = NAV_LINK_GROUP[link.href] || "ops";
  });

  function roleHome(role) {
    const link = NAV_LINKS.find((item) => item.roles.includes(role));
    return link ? link.href : null;
  }

  // /dashboard, /dashboard.html and /dashboard/ are the same page
  // (express.static is configured with extensions: ["html"]).
  function pageKey(pathname) {
    const path = pathname.replace(/\/index\.html$/, "/").replace(/\.html$/, "");
    return path.length > 1 ? path.replace(/\/+$/, "") : "/";
  }

  function getToken() {
    return localStorage.getItem("access_token");
  }

  // Read { sub, role, exp } from the signed access token. The signature is
  // verified by the API; here it only keeps the UI guard from trusting a
  // role that was edited in localStorage.
  function decodeToken(token) {
    try {
      const base64 = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=");
      const payload = JSON.parse(atob(padded));
      if (!payload.role) return null;
      if (payload.exp && payload.exp * 1000 <= Date.now()) return null;
      return payload;
    } catch (err) {
      return null;
    }
  }

  function getStoredUser() {
    try {
      return JSON.parse(localStorage.getItem("user") || "null");
    } catch (err) {
      return null;
    }
  }

  function clearSession() {
    localStorage.removeItem("access_token");
    localStorage.removeItem("refresh_token");
    localStorage.removeItem("user");
  }

  function goToLogin() {
    clearSession();
    if (!location.pathname.endsWith("/login.html")) {
      location.href = "/login.html";
    }
  }

  /**
   * Redirect the user to their own page when the current page is not allowed
   * for their role. Returns true when the page may stay open.
   */
  function guardPage(role) {
    const current = NAV_LINKS.find((link) => pageKey(link.href) === pageKey(location.pathname));
    if (!current || current.roles.includes(role)) return true;

    const home = roleHome(role);
    // Only redirect to a different page; otherwise the guard could loop.
    if (home && pageKey(home) !== pageKey(location.pathname)) {
      location.replace(home);
    } else {
      clearSession();
      location.replace("/login.html");
    }
    return false;
  }

  async function fetchMe(token) {
    const res = await fetch("/api/auth/me", {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data.user || !data.user.role) throw new Error("invalid user payload");
    return data.user;
  }

  function injectStyles() {
    if (document.getElementById("rmanNavStyles")) return;
    const style = document.createElement("style");
    style.id = "rmanNavStyles";
    style.textContent = `
      /* Hard stop for sideways page scroll: the viewport itself never pans
         horizontally. Wide tables scroll inside their own box instead. */
      html,body{max-width:100%;overflow-x:hidden}
      @supports (overflow-x:clip){html,body{overflow-x:clip}}
      a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid var(--accent,#b45309);outline-offset:2px}
    `;
    document.head.appendChild(style);
  }

  // ---- shared UI helpers: dates, toasts, "what's new" --------------------
  // One date format and one toast for every page, so times never mix
  // 12-hour English output into an Arabic screen.
  const CHANGELOG = [
    {
      version: "0.987.26",
      ar: "تنظيف تجاوزات CSS لزر تسجيل الدخول بدون !important + إصلاح نموذج إعادة الإرسال المخفي.",
      en: "Clean login button CSS overrides without !important; fix hidden resend form.",
    },
    {
      version: "0.987.25",
      ar: "إصلاح محاذاة نص زر 'مطعم جديد؟ سجّل' (padding/flex).",
      en: "Fix alignment of 'new restaurant' button text (padding/flex).",
    },
    {
      version: "0.987.24",
      ar: "تحسين صفحات تسجيل الدخول/التسجيل: توسيط زر 'مطعم جديد؟' وإضافة لوجو/زر رجوع/تبديل ثيم في signup.",
      en: "Polish login/signup pages: center 'new restaurant' button; add logo, back link, theme toggle to signup.",
    },
    {
      version: "0.987.23",
      ar: "إصلاح CI: إصلاح تصدير الحضور (Express 5 req.query للقراءة فقط) + audit doc.",
      en: "CI fix: payroll export under Express 5 read-only req.query + audit doc.",
    },
    {
      version: "0.987.22",
      ar: "إصلاح CI: إضافة sample لـ payroll/export وتحديث audit doc.",
      en: "CI fix: add sample for payroll/export and update audit doc.",
    },
    {
      version: "0.987.21",
      ar: "تبسيط: دمج تصدير الحضور في getPayroll (format=csv) وإزالة التكرار.",
      en: "Simplified: merged attendance export into getPayroll (format=csv) and removed duplication.",
    },
    {
      version: "0.987.20",
      ar: "تصدير حضور الموظفين (أيام present، ساعات) كملف CSV لشهر محدد.",
      en: "Export staff attendance (days present, hours) as a CSV for a chosen month.",
    },
    {
      version: "0.987.19",
      ar: "تسجيل الاستعلامات البطيئة (أعلى حد من متغير البيئة) في سجل الخادم.",
      en: "Slow queries (above an env threshold) are now logged on the server.",
    },
    {
      version: "0.987.18",
      ar: "مزامنة المبيعات غير المتصلة بقى تُظهر نتيجة الإرسال (أُرسل N، فشل M) بدل الصمت.",
      en: "Offline sale sync now shows its result (sent N, failed M) instead of staying silent.",
    },
    {
      version: "0.987.17",
      ar: "ترجمة ترويسات جدول التنبؤ بالمخزون (صنف، رصيد، متوسط يومي، أيام متبقية).",
      en: "Translated inventory forecast table headers (item, stock, daily average, days left).",
    },
    {
      version: "0.987.16",
      ar: "تطبيق قواعد النماذج (التحقق، Enter/Esc، قفل الإرسال) على صفحات المخزون والمواد.",
      en: "Applied form rules (validation, Enter/Esc, submit lock) to inventory and materials pages.",
    },
    {
      version: "0.987.15",
      ar: "تحسينات للجوال: أزرار بارتفاع 44px على الأقل على الشاشات الصغيرة.",
      en: "Mobile polish: buttons are at least 44px tall on small screens.",
    },
    {
      version: "0.987.14",
      ar: "إغلاق النافذة المنبثقة بقى يتبع اللغة (إغلاق) بدل النص الإنجليزي الثابت.",
      en: "The modal close button label now follows the language (Close) instead of hard-coded English.",
    },
    {
      version: "0.987.13",
      ar: "تبسيط لوحة «الطلبات قيد العمل» في شاشة المطبخ: إضافة دالة isPaidAndDone وإزالة التكرار.",
      en: "Simplified the kitchen “Orders in progress” panel: added isPaidAndDone helper and removed duplicated logic.",
    },
    {
      version: "0.987.12",
      ar: "لوحة «الطلبات قيد العمل» في شاشة المطبخ لا تشمل الآن الطلبات المقدَّمة أو الجاهزة للتقديم.",
      en: "The kitchen “Orders in progress” panel no longer includes served or ready-to-serve orders.",
    },
    {
      version: "0.987.11",
      ar: "نص الترقيم في سجل المخزون (رقم الصفحة وعدد الأصناف) بقى يتبع اللغة بالعربي والإنجليزي والأردو.",
      en: "The inventory items pager text (page number and item count) now follows the language (Arabic, English, Urdu).",
    },
    {
      version: "0.987.10",
      ar: "نص الترقيم في سجل حركات المخزون (رقم الصفحة وعدد الحركات) بقى يتبع اللغة بالعربي والإنجليزي والأردو.",
      en: "The inventory transactions pager text (page number and transaction count) now follows the language (Arabic, English, Urdu).",
    },
    {
      version: "0.987.9",
      ar: "نص الترقيم في صفحة الطلبات (رقم الصفحة وعدد الطلبات) بقى يتبع اللغة بالعربي والإنجليزي والأردو.",
      en: "The orders page pager text (page number and order count) now follows the language (Arabic, English, Urdu).",
    },
    {
      version: "0.987.8",
      ar: "أزرار الترقيم Prev/Next في صفحة الطلبات بقت مترجمة بالعربي والإنجليزي والأردو بدل ما تكون ثابتة بالإنجليزي.",
      en: "The orders page pager Prev/Next buttons now follow the language (Arabic, English, Urdu) instead of hard-coded English.",
    },
    {
      version: "0.987.7",
      ar: "أزرار الترقيم Prev/Next في المخزون بقت مترجمة بالعربي والإنجليزي والأردو بدل ما تكون ثابتة بالإنجليزي.",
      en: "The inventory pager Prev/Next buttons now follow the language (Arabic, English, Urdu) instead of hard-coded English.",
    },
    {
      version: "0.987.6",
      ar: "إصلاح ملاحظات الصور: أيقونة تبديل الثيم بقت SVG واضحة في الفاتح والغامق، فورم مسح الديمو بقى مرتّب عمودياً على الموبايل، وزرار «إضافة خامة» في المخزون بقى جوه الكارت مش عائم فمش بيغطي النص.",
      en: "Screenshot review fixes: the theme switch icon is now a clear SVG in light and dark, the demo wipe form stacks cleanly on mobile, and the inventory add button sits inside the card instead of floating, so it no longer covers text.",
    },
    {
      version: "0.987.5",
      ar: "مراجعة صور الثيمين: فحص self-order وtables-qr وinventory وdemo بالفاتح والغامق على 1366 و390. ملاحظات متبقية: أيقونة تبديل الثيم باهتة في الفاتح (self-order)، زرار الإضافة العائم في المخزون يغطي نص أول كارت في لقطة الموبايل، وصف تأكيد مسح الديمو مزنوق على الموبايل.",
      en: "Theme screenshot review: checked self-order, tables-qr, inventory and demo in light and dark at 1366 and 390. Remaining findings: theme-toggle icon is faint in light (self-order), the inventory floating add button covers the first card hint in the mobile capture, and the demo wipe confirmation row is cramped on mobile.",
    },
    {
      version: "0.987.4",
      ar: "صور واجهة الفاتح والغامق: سكريبت اللقطات بيلتقط كل صفحة بالثيمين (light/dark) وبالعربي والإنجليزي وعلى 1366 و390.",
      en: "Light and dark UI screenshots: the screenshot script now captures every page in both themes (light/dark), in Arabic and English, at 1366 and 390.",
    },
    {
      version: "0.987.3",
      ar: "قواعد الفورمات لخطوات 14–16: الإضافة/التعديل في لوحة جانبية (شاشة كاملة على الموبايل)، Enter يحفظ وEsc يقفل مع تنبيه قبل فقد التغييرات، تركيز أول حقل، كيبورد أرقام للأسعار والكميات مع قبول الأرقام العربية، الخطأ تحت الحقل مع الاحتفاظ بالمكتوب، وزرار الحفظ يتقفل أثناء الإرسال. الملف المشترك: frontend/js/form-rules.js.",
      en: "Form rules for steps 14–16: add/edit in a side panel (full screen on phones), Enter saves and Esc closes with an unsaved-changes prompt, focus on the first field, numeric keyboards for prices and quantities with Arabic digits accepted, errors under the field with typed values kept, and the save button locked while sending. Shared file: frontend/js/form-rules.js.",
    },
    {
      version: "0.987.2",
      ar: "إصلاح اختبار تذكيرات الحجوزات: الاختبار كان يسأل عن حجوزات «اليوم» بينما الحجز بعد ساعتين قد يقع في يوم الرياض التالي بعد 10 مساءً، فكان يفشل ليلاً (مثل 30 ديسمبر 10:30 مساءً). صار يستخدم يوم الحجز نفسه وينظّف الحجوزات التي أنشأها.",
      en: "Reservation reminder test fix: it listed today's bookings while a booking two hours ahead can fall on the next Riyadh day after 10 pm, so it failed late at night (for example 30 December at 10:30 pm). It now lists the booking's own day and cleans up the reservations it creates.",
    },
    {
      version: "0.987.1",
      ar: "مراجعة الألوان الثابتة: تعريف --primary/--success/--warning/danger-on/--overlay، تحويل خلفيات ونصوص طلب العميل (self-order) ورموز الطاولات إلى tokens، نوافذ modal تستخدم --overlay. ألوان الـ mockup المعتمدة (شريط KDS البحري، السايدبار) بقيت كما هي.",
      en: "Hardcoded color audit: defined --primary/--success/--warning/--danger-on/--overlay, converted self-order and tables-qr backgrounds/text to tokens, modals use --overlay. Approved mockup colors (KDS navy header, sidebar) kept as-is.",
    },
    {
      version: "0.987.0",
      ar: "توحيد General Theme (فاتح/داكن): tokens لـ --card/--sidebar/--input-*، إزالة الألوان الثابتة من صفحات 13–16، المخزون بعرض desktop (1200px) مع mobile-first، الديمو محاذي (720px متوسط).",
      en: "Unified general theme (light/dark): added --card/--sidebar/--input-* tokens, removed hardcoded colors from pages 13-16, inventory desktop width 1200px (mobile-first), demo aligned (720px centered).",
    },
    {
      version: "0.986.31",
      ar: "باقي الصفحات (25 صفحة): خلفية #f8f9fc وبطاقات بحدود مستديرة لـ audit/demo/driver/promotions/recipes/settings/shifts/smtp/zatca، اكتمال الجزء ب.",
      en: "Remaining pages (25): background #f8f9fc and rounded cards for audit/demo/driver/promotions/recipes/settings/shifts/smtp/zatca, part B complete.",
    },
    {
      version: "0.986.30",
      ar: "القوائم والطلبات والعملاء والحجوزات: خلفية #f8f9fc وبطاقات بحدود مستديرة، تناسق مع التصميم.",
      en: "Menu-admin, orders, customers, reservations: background #f8f9fc and rounded cards, design consistency.",
    },
    {
      version: "0.986.29",
      ar: "لوحة التحكم ورموز الطاولات: خلفية #f8f9fc/#f0f2f5، بطاقات مقاييس وبطاقات بحدود مستديرة، تناسق مع التصميم.",
      en: "Dashboard + tables-qr: backgrounds #f8f9fc/#f0f2f5, rounded metric and QR cards, design consistency.",
    },
    {
      version: "0.986.28",
      ar: "المخزون والخامات: تصميم موبايل للمخزون (تبويبات pill، بحث، بطاقة «قَرّبت تخلص»، زر عائم «إضافة خامة») وتنسيق مواد (خلفية #f4f5f8، بطاقات).",
      en: "Inventory + materials: mobile inventory layout (pill tabs, search, “expiring soon” cards, floating “add item” button) and materials polish (background #f4f5f8, cards).",
    },
    {
      version: "0.986.27",
      ar: "الدخول والتسجيل وطلب العميل (QR): تصميم حسب الـ Mockup — عنوان «أهلاً بيك»، زر دخول بنفسجي ورابط «مطعم جديد؟ سجّل»، بطاقة registration بأسلوب موحّد، وطلب العميل: عنوان «طاولة N»، أزرار «نادي الويتر/هات الحساب»، كروت منيو بزر +، وزر عائم «شوف طلبك (N) - المجموع». قواعد Forgorms: Enter يحفظ، Esc يقفل، كيبورد أرقام، خطأ تحت الحقل، الإدخال لا يُمسح، زر الحفظ يتقفل أثناء الإرسال.",
      en: "Login, signup and self-order (QR): layout per the mockup — “Welcome back” title, purple sign-in button with a “New restaurant? Sign up” link, a unified signup card, and self-order: “Table N” title, “Call waiter / Get bill” buttons, menu cards with a + button, and a floating “View your order (N) - total” button. Form rules: Enter saves, Esc closes, numeric keyboards, error under the field, input preserved, save button disabled while submitting.",
    },
    {
      version: "0.986.26",
      ar: "مراجعة/تبسيط تغييرات الكاشير والمطبخ: حذف قواعد CSS مكررة (Phase 2/3) التي تكررها كتلة mockup، وتبسيط JS (متغير غير مستخدم، إزالة borderColor غير ضروري).",
      en: "Review/simplification of the POS and KDS changes: removed duplicate CSS rules (Phase 2/3) superseded by the mockup alignment block, and simplified JS (unused variable, unnecessary borderColor reset).",
    },
    {
      version: "0.986.25",
      ar: "المطبخ: تصميم حسب الـ Mockup — 3 أعمدة (جديد / يتحضر / جاهز للتقديم)، رأس كارت ملوّن برقم الطلب والوقت، زرار واحد داكن للخطوة الجاية في كل كارت، والطلب المتأخر رأسه أحمر ومكتوب «متأخر» مع الدقائق.",
      en: "KDS: layout per the mockup — 3 columns (New / Preparing / Ready to serve), a colored ticket header with the order number and age, one dark next-step button per card, and a late ticket gets a red header marked Late with the minutes.",
    },
    {
      version: "0.986.24",
      ar: "الكاشير: تصميم جديد حسب الـ Mockup — عنوان الطاولة كبير، بحث عريض، شريط فئات فوق الكروت، كروت منيو كبيرة 3 أعمدة بسعر بلون التمييز، ولوحة الطلب ثابتة فيها عدّاد كمية (+/−) والإجمالي وزرار «ادفع» بالمبلغ من غير تمرير.",
      en: "POS: new layout per the mockup — large table title, wide search, category bar above the cards, large 3-column menu cards with an accent price, and a sticky order panel with a quantity stepper (+/−), the total and a Pay button that shows the amount, without scrolling.",
    },
    {
      version: "0.986.23",
      ar: "مراجعة الجزء أ: نجاح الدخول يبدأ نافذة قفل جديدة (4 فشل + نجاح + فشل لا يقفل)، تحذير في سجل الخادم عند فشل فحص القفل، فهرس جديد لمحاولات الدخول (هجرة 118)، فحص الاستعادة يسمح بمطعم فارغ في جدولين فقط، والبيعة القديمة بدون وسم مطعم تنتقل لقائمة الفشل ليراها الكاشير.",
      en: "Part A review: a successful login starts a new lockout window (4 failures + success + 1 failure does not lock), the server logs a warning when the lockout check fails, a new login_attempts index (migration 118), the restore drill allows a NULL restaurant_id only in two named tables, and a legacy untagged offline sale moves to the failed list so the cashier sees it.",
    },
    {
      version: "0.986.22",
      ar: "إصلاح: فحص الاستعادة ما يعتبرش صف بمطعم NULL (محاولة دخول قبل معرفة المطعم) يتيمًا؛ اختبارات واستعادة محلية وسي آي أخضر.",
      en: "Fix: restore drill no longer treats a NULL restaurant_id row (a login before the tenant is known) as an orphan; tests, local restore and CI pass.",
    },
    {
      version: "0.986.21",
      ar: "البيع دون اتصال عبر تبديل المطاعم: بيعة مطعم أ تبقى في الطابور ولا تُرفع على ب، وتُرفع على أ مرة واحدة.",
      en: "Offline sale across a restaurant switch: restaurant A's sale stays queued, never uploads to B, and uploads once on A.",
    },
    {
      version: "0.986.20",
      ar: "اختبارات المال: دفع جزئي ومقسّم وتكرار دفعة، وضريبة 15% مع خصم 10 (شاملة ومضافة) دقيقة للهللة.",
      en: "Money tests: partial, split and replayed payments, and 15% VAT with a 10 discount (inclusive and exclusive), exact to the halala.",
    },
    {
      version: "0.986.19",
      ar: "اختبارات المخزون: إلغاء return ثم إعادة waste وreturn لا تضيف حركات ولا تغيّر الكمية.",
      en: "Inventory tests: a return cancel followed by waste and return retries adds no ledger rows and keeps stock unchanged.",
    },
    {
      version: "0.986.18",
      ar: "تحقق: اختبارات الدفعات والـ PDF وZATCA production عدّت على Node 24 بدون تعديل كود.",
      en: "Check: the batches, PDF and ZATCA production tests pass on Node 24 with no code change.",
    },
    {
      version: "0.986.17",
      ar: "قفل الدخول: اختبارات نطاق القفل — رقم بمطعم واحد يُقفل حسابه بعد 5 محاولات من IPs مختلفة، ورقم بمطعمين يُقفل (رقم + IP) فقط.",
      en: "Login lockout: scope tests — a one-restaurant phone locks its account after 5 attempts from different IPs; a two-restaurant phone locks only phone + IP.",
    },
    {
      version: "0.986.16",
      ar: "قفل الدخول: اختبار يثبت أن الـ IP المسجّل هو الحقيقي اللي يضيفه proxy واحد، لا أول قيمة يكتبها العميل في X-Forwarded-For.",
      en: "Login lockout: test proves the recorded IP is the real one a single proxy appends, not the client's fake first entry in X-Forwarded-For.",
    },
    {
      version: "0.986.15",
      ar: "فحص العزل: استعلام عدد محاولات الدخول قبل معرفة المطعم أُضيف لقائمة السماح بتبرير مكتوب؛ التقرير أُعيد توليده.",
      en: "Tenant audit: the login attempt count before the tenant is known is allowlisted with a written reason; the report is regenerated.",
    },
    {
      version: "0.986.14",
      ar: "بداية المهمة الطويلة: قاعدة فاضية جديدة، 117 هجرة، lint نظيف، خط أساس للاختبارات (1849 ناجح) وملف متابعة للخطوات.",
      en: "Long task baseline: fresh empty database, 117 migrations, clean lint, test baseline (1849 pass) and a step tracker.",
    },
    {
      version: "0.986.13",
      ar: "الإعدادات: محاذاة صفحة الإعدادات إلى Mockup (6 صفوف) مع الإبقاء على جميع معرفات عناصر التحكم.",
      en: "Settings: align settings-operations page to settings-hub mockup (6 rows) while keeping all control IDs.",
    },
    {
      version: "0.986.12",
      ar: "المطبخ: 3 أعمدة كحاويات مستقلة (لا فراغات/ثقوب في الشبكة) + تحقق من شرائط العنوان والأزرار.",
      en: "KDS: 3 columns as independent containers (no grid holes/gaps) + verified colored header bars and footer buttons.",
    },
    {
      version: "0.986.11",
      ar: "المطبخ: بطاقات طلبات بشرائط عنوان ملوّنة وأزرار تذييل بعرض كامل حسب Mockup.",
      en: "KDS: order cards with colored header bars and full-width footer buttons per mockup.",
    },
    {
      version: "0.986.10",
      ar: "المطبخ: renderBoard على 3 أعمدة (جديد/بيتحضر/جاهز للتقديم) حسب Mockup.",
      en: "KDS: renderBoard as 3 columns (new/preparing/ready to serve) per mockup.",
    },
    {
      version: "0.986.9",
      ar: "menu-admin/settings: محاذاة تخطيط الصفحة (رأس) مع Mockup.",
      en: "menu-admin/settings: aligned page layout (header) to mockup.",
    },
    {
      version: "0.986.8",
      ar: "الطلبات: محاذاة تخطيط الصفحة (رأس/فلاتر) مع Mockup.",
      en: "Orders: aligned page layout (header/filters) to mockup.",
    },
    {
      version: "0.986.7",
      ar: "لوحة التحكم: محاذاة شبكة بطاقات المقاييس مع Mockup.",
      en: "Dashboard: aligned metric cards grid to mockup.",
    },
    {
      version: "0.986.6",
      ar: "الدخول: محاذاة تخطيط الصفحة (توسيط البطاقة، ظل/زوايا) مع Mockup.",
      en: "Login: aligned page layout (centered card, shadow/radius) to mockup.",
    },
    {
      version: "0.986.5",
      ar: "أمان: القفل لا يعتمد على X-Forwarded-For من العميل (trust proxy)؛ اختبارات للقفل واختيار المطعم والمطبخ المدفوع.",
      en: "Security: login lockout no longer trusts client X-Forwarded-For (trust proxy); tests for lockout, restaurant selection and paid KDS.",
    },
    {
      version: "0.986.4",
      ar: "المطبخ: إصلاح ترتيب الطلبات (إعادة رسم اللوحة من التخزين المؤقت بدل نقل بطاقة واحدة).",
      en: "Kitchen: fixed order ordering (re-render board from cache instead of moving one card).",
    },
    {
      version: "0.986.3",
      ar: "المطبخ: رفع صوت التنبيه إلى Gain 1؛ لوحة \"الطلبات قيد العمل\" تعرض مجموع كل صنف (مثال: حمص x 2).",
      en: "Kitchen: alert sound gain set to 1; \"Orders in progress\" panel now shows total per dish (e.g. Hummus x 2).",
    },
    {
      version: "0.986.2",
      ar: "المطبخ: رفع صوت التنبيه 3 مرات؛ استبدال \"إجمالي اليوم\" بـ \"الطلبات قيد العمل\" (طلبات نشطة غير مُسلَّمة).",
      en: "Kitchen: alert sound 3x louder; replaced \"All day\" totals with \"Orders in progress\" (active, undelivered orders).",
    },
    {
      version: "0.986.1",
      ar: "إصلاح: كلمات قائمة التصفح غير مرئية في الوضع الفاتح (تباين الشريط الجانبي).",
      en: "Fix: navigation menu words invisible in light mode (sidebar contrast).",
    },
    {
      version: "0.986.0",
      ar: "إعادة تصميم واجهة: تطبيق لوحة الألوان من التصاميم (أرجواني/كحلي) على الوضع الفاتح والداكن، شريط جانبي كحلي دائمًا.",
      en: "UI redesign: apply the design palette (purple/navy) to light and dark themes, with a permanently dark navy sidebar.",
    },
    {
      version: "0.985.0",
      ar: "المرحلة 7: تحقق واجهات — اختبارات i18n/frontend ناجحة (112). لقطات الشاشة مؤجلة (Chromium).",
      en: "Phase 7: UI verified — i18n/frontend tests pass (112). Screenshots deferred (Chromium).",
    },
    {
      version: "0.984.0",
      ar: "المرحلة 6: تحقق تشغيل — تثبيت على قاعدة فاضية، migrate مرتين، backup/restore ناجح (محليًا).",
      en: "Phase 6: operations verified — empty-DB install, migrate twice, backup/restore pass (local).",
    },
    {
      version: "0.983.0",
      ar: "إصلاح نشر: نقل تعديل trigger في 116 إلى هجرة جديدة 117؛ migrate.sh يمر على قواعد بيانات الإنتاج.",
      en: "Deploy fix: moved the 116 trigger edit into new migration 117; migrate.sh passes on production DBs.",
    },
    {
      version: "0.982.0",
      ar: "المرحلة 7: واجهات — إصلاح مفتاح ترجمة restaurant_label؛ اختبارات i18n/frontend ناجحة.",
      en: "Phase 7: UI — fixed restaurant_label i18n key; i18n/frontend tests pass.",
    },
    {
      version: "0.981.0",
      ar: "المرحلة 6: تشغيل — migrate مرتين (idempotent) ناجح.",
      en: "Phase 6: operations — migrate twice (idempotent) passes.",
    },
    {
      version: "0.980.0",
      ar: "المرحلة 5: اختبارات المخزون والمال (inventory, recipes, orders) ناجحة.",
      en: "Phase 5: inventory and money tests (inventory, recipes, orders) pass.",
    },
    {
      version: "0.979.0",
      ar: "المرحلة 4: إثبات عزل المطاعم — audit RLS 80/80.",
      en: "Phase 4: tenant isolation proof — RLS audit 80/80.",
    },
    {
      version: "0.978.0",
      ar: "المرحلة 3: مراجعة أمان — فحص تسرب المستأجرين ومسارات المصادقة/الاشتراكات/التشغيل دون اتصال (tests pass).",
      en: "Phase 3: security review — tenant leak scan and auth/subscription/offline-replay tests pass.",
    },
    {
      version: "0.977.0",
      ar: "المرحلة 2: إخفاء طلبات المطبخ المدفوعة والمُقدَّمة (بما فيها الملغى)، وإبقاء المدفوع قيد التحضير ظاهرًا.",
      en: "Phase 2: hide paid-and-served KDS tickets (including cancelled lines), keep paid items still being prepared visible.",
    },
    {
      version: "0.976.0",
      ar: "المرحلة 1: قفل الدخول (رقم+IP) بعد 5 محاولات/15 دقيقة، قفل حساب واحد فقط، واختيار مطعم عند restaurant_required.",
      en: "Phase 1: login lockout (phone+IP) after 5 attempts/15 min, single-account lock only, restaurant picker on restaurant_required.",
    },
    {
      version: "0.975.0",
      ar: "مرحلة 0: خط الأساس — تشغيل الاختبارات والـ lint والـ audit وتسجيل الأرقام؛ إصلاح trigger هجرة 116 لتجنب tombstone عند حذف مطعم.",
      en: "Phase 0: baseline — ran tests, lint and audits and recorded counts; fixed migration 116 trigger to skip tombstones when a restaurant is purged.",
    },
    {
      version: "0.974.0",
      ar: "إصلاح أمان إضافي: الطابور القديم بدون وسم مطعم لا يُرسل تلقائيًا، وهجرة 116 تُسجّل حذف المنيو Hard-delete لتُ drop من كاش الجهاز.",
      en: "Extra safety fix: legacy queue entries with no restaurant tag are no longer sent automatically, and migration 116 records hard-deleted menu rows so device caches drop them.",
    },
    {
      version: "0.973.0",
      ar: "إصلاح كاش المنيو: ربط الكاش والمؤشر بالمطعم، وإعادة جلب كامل عند الحذف، وربط الطابور والفرع بالمطعم، ورسالة عربية باسم الصنف مع زر تحديث المنيو.",
      en: "Menu cache fix: the cache and cursor are now keyed by restaurant, a full refetch replaces the cache so deleted items disappear, the offline queue and branch are scoped to the restaurant, and an Arabic message shows the item name with a refresh-menu button.",
    },
    {
      version: "0.972.0",
      ar: "إصلاح التحقق من البريد: إرسال رسالة التحقق من صفحة الإعدادات لا يُلغي تأكيد بريد أدمن مؤكد، وفحص التكرار وتسلسل تغيير الرمز في التسجيل والتغيير صار آمنًا عند الطلبات المتزامنة.",
      en: "Verification fix: sending a verification mail from the settings page no longer clears the verified state of a verified admin, and the email duplicate check and token updates in signup and email change are now safe when requests arrive at the same time.",
    },
    {
      version: "0.971.0",
      ar: "اختبارات حقيقية: اختبار إرسال بريد عبر خادم SMTP محلي يتحقق من بنية الرسالة والترويسات والمهلة، واختبار صفحة التحقق في متصفح حقيقي (يعمل عند توفر المتصفح ومكتباته).",
      en: "Real checks: a delivery test against a local SMTP server that checks the message structure, headers and timeout, and a real-browser test for the verify page (runs when the browser and its libraries are present).",
    },
    {
      version: "0.970.0",
      ar: "تحسينات صغيرة: اسم مرسل RMan ورأس Reply-To اختياري، دليل SPF وDKIM، حفظ البريد بحروف صغيرة ومنع تكراره بين حسابات الأدمن، ورسالة أوضح عند رفض رقم الجوال.",
      en: "Small improvements: an RMan sender name and optional Reply-To header, an SPF and DKIM guide, email saved in lowercase and kept unique across admin accounts, and a clearer message when a phone is refused.",
    },
    {
      version: "0.969.0",
      ar: "إدارة بريد الحساب: تغيير بريد الأدمن مع تأكيد كلمة المرور وإعادة التحقق، زر إرسال رابط تحقق من صفحة الإعدادات، ورسالة تحقق لحسابات الأدمن التي ينشئها مشغّل المنصة مع عدم القفل عند فشل الإرسال.",
      en: "Account email management: an admin can change the email with the current password and re-verify it, a send-verification button in the settings page, and a verification mail for admins created by the platform operator, with no lockout when mail fails.",
    },
    {
      version: "0.968.0",
      ar: "مرونة إرسال بريد التحقق: مهلة أقصر للاتصال بخادم البريد، وإعادة محاولة واحدة عند الفشل المؤقت قبل فتح الحساب، مع بقاء قاعدة عدم القفل عند فشل الإرسال.",
      en: "Verification mail resilience: a shorter mail server timeout and one retry on a temporary failure before the account is unlocked, while the no-lockout rule stays.",
    },
    {
      version: "0.967.0",
      ar: "أمان تخزين رمز التحقق: قاعدة البيانات تحفظ بصمة SHA-256 للرمز فقط، والرابط في البريد يحمل الرمز الأصلي، مع ترحيل يحوّل الرموز القديمة إلى بصمات.",
      en: "Verification token storage: the database keeps only the SHA-256 hash of the token, the mail link carries the plain token, and a migration turns pending old tokens into hashes.",
    },
    {
      version: "0.966.0",
      ar: "وضوح حالة بريد التحقق: تحذير عند تشغيل الخادم إذا لم يكن SMTP مضبوطاً، حقل في /health يبين جاهزية البريد، وتنبيه لمشغّل المنصة عند فشل إرسال بريد التحقق.",
      en: "Verification mail visibility: a startup warning when SMTP is missing, a /health field that shows whether mail is ready, and an ops alert when a verification mail fails.",
    },
    {
      version: "0.965.0",
      ar: "تحسين تجربة التحقق: زر إعادة إرسال رسالة التحقق في صفحة الدخول، صفحة التسجيل والرسالة بالعربية مع اتجاه RTL وبقاء الإنجليزية، وإزالة رمز التحقق من الرابط بعد استخدامه.",
      en: "Verification experience: a resend button on the login page, the signup page and the email in Arabic with RTL and English kept, and the one-time token is removed from the link after use.",
    },
    {
      version: "0.964.0",
      ar: "حماية التسجيل وإعادة الإرسال: حد لعدد الطلبات لكل عنوان IP ولكل هاتف، وحد يومي لإعادة إرسال بريد التحقق، وتحديث شرطي واحد يمنع إرسال رسالتين في نفس اللحظة، وعمود جديد لوقت آخر إرسال.",
      en: "Signup and resend hardening: a per-IP and per-phone request limit, a daily cap on verification resends, one atomic update that stops two mails from being sent at the same moment, and a new column for the last send time.",
    },
    {
      version: "0.963.0",
      ar: "إصلاح التسجيل والتحقق: فحص نتيجة إرسال بريد التحقق وعدم قفل الحساب إذا لم يكن SMTP مضبوطاً أو فشل الإرسال، صفحة التحقق تقرأ التوكن من الرابط وتستدعي API، إعادة إرسال بريد التحقق مع حد زمني، ورسالة بريد محسّنة بنسخة HTML ورابط واضح واختبارات جديدة.",
      en: "Signup and verification fix: check the verification mail result and do not lock the account when SMTP is missing or the send fails, the verify page reads the token from the link and calls the API, resend verification email with a time limit, a better email with an HTML part and a clear link, and new tests.",
    },
    {
      version: "0.962.0",
      ar: "مراجعة المراحل 13–22: بريد التحقق يمنع دخول الأدمن غير المتحقق، نسبة الضريبة تُحفظ في حقل المطعم، تذكيرات الضيوف تعمل بدون بريد المالك، بث طلبات الخدمة مرة واحدة مع تحديث KDS، تقرير no-show بأسماء الفروع وتواريخ صحيحة، شارة الإلغاء، تتبع اشتراك يدوي مع قراءة فقط، فحص عزل كل جداول المستأجرين في restore drill، legend مترجم للطاولات المتأخرة، واختبارات سلوكية.",
      en: "Phases 13–22 review: verification email blocks unverified admins, signup stores the real restaurant tax rate, guest reminders work without an owner inbox, service requests broadcast once and refresh the KDS, the no-show report shows branch names and correct day strings, the cancelled badge, manual subscription tracking with a read-only view, restore drill isolation across every tenant table, a translated late-table legend, and new behavior tests.",
    },
    {
      version: "0.961.0",
      ar: "المرحلة 22: تقوية offline replay (idempotency/conflicts).",
      en: "Phase 22: offline replay hardening (idempotency/conflicts).",
    },
    {
      version: "0.960.0",
      ar: "المرحلة 21: legend للطاولات المتأخرة.",
      en: "Phase 21: late-table legend.",
    },
    {
      version: "0.959.0",
      ar: "المرحلة 20: تقوية restore drill (فحص عزل لجميع جداول المستأجرين).",
      en: "Phase 20: restore drill hardened (tenant isolation across all tenant tables).",
    },
    {
      version: "0.958.0",
      ar: "المرحلة 19: تتبع الاشتراك (يدوي) — أعمدة plan/status/expires.",
      en: "Phase 19: manual subscription tracking (plan/status/expires columns).",
    },
    {
      version: "0.957.0",
      ar: "المرحلة 18: badge الإلغاء في KDS.",
      en: "Phase 18: cancellation badge in KDS.",
    },
    {
      version: "0.956.0",
      ar: "المرحلة 17: تحليل no-show (by day/branch) في صفحة الحجوزات.",
      en: "Phase 17: no-show analytics (by day/branch) on reservations page.",
    },
    {
      version: "0.955.0",
      ar: "المرحلة 16: service requests real-time على KDS (WebSocket).",
      en: "Phase 16: real-time service requests on KDS (WebSocket).",
    },
    {
      version: "0.954.0",
      ar: "المرحلة 15: تذكيرات للضيوف (guest_email + إرسال).",
      en: "Phase 15: guest-facing reservation reminders (guest_email + send).",
    },
    {
      version: "0.953.0",
      ar: "المرحلة 14: onboarding defaults (branches/tables/settings/tax) في signup.",
      en: "Phase 14: onboarding defaults (branch/tables/settings/tax) in signup.",
    },
    {
      version: "0.952.0",
      ar: "المرحلة 13: تحقق بريد اختياري للـ SaaS signup + token + endpoint.",
      en: "Phase 13: optional email verification for SaaS signup (token + endpoint).",
    },
    {
      version: "0.951.1",
      ar: "تحسين واجهة: لوحة طلبات الخدمة في KDS + تقرير no-show في صفحة الحجوزات.",
      en: "UI polish: service-request panel in KDS and no-show report on reservations page.",
    },
    {
      version: "0.951.0",
      ar: "SaaS onboarding: صفحة تسجيل + إنشاء مطعم/admin + فرع افتراضي (بدون بوابة دفع).",
      en: "SaaS onboarding: signup page plus restaurant/admin creation with a default branch (no payment gateway).",
    },
    {
      version: "0.950.0",
      ar: "تعزيز restore drill: فحص عزل المستأجرين + إنشاء issue عند الفشل في CI.",
      en: "Restore drill hardened: tenant-isolation check and GitHub issue on failure.",
    },
    {
      version: "0.949.0",
      ar: "طلب ذاتي kiosk/pickup: وضع mode (table/pickup/kiosk) مع order_type takeaway، وتعطيل self-order per restaurant.",
      en: "Self-order kiosk/pickup: mode param (table/pickup/kiosk) with takeaway orders and per-restaurant self-order toggle.",
    },
    {
      version: "0.948.0",
      ar: "KOT فروق فقط: إرسال المضاف + إشعار منفصل للإلغاء/الخفض، بلا إعادة طباعة كاملة.",
      en: "KOT diffs only: added lines plus a separate cancellation/qty-reduction notice, no full reprint.",
    },
    {
      version: "0.947.0",
      ar: "تذكيرات الحجز: إرسال بريد قبل الموعد (مرة واحدة) + تقرير no-show (عدد/نسبة/حسب اليوم/الفرع).",
      en: "Reservation reminders: one-time email before the booking plus a no-show report (count, rate, by day and branch).",
    },
    {
      version: "0.946.0",
      ar: "طلبات الخدمة من الضيف: أزرار طلب نادل/حساب/ماء/مساعدة في self-order (وضع الطاولة) تُرسل إلى /api/service-requests/public (بدون تسجيل دخول)، مع dedup في الخادم.",
      en: "Guest service requests: waiter/bill/water/help buttons in self-order (table mode) post to /api/service-requests/public (no login), with server-side dedup.",
    },
    {
      version: "0.945.0",
      ar: "وقت التحضير لكل تذكرة: عرض وقت التحضير الفعلي (أقصى prep_seconds بين البنود) على بطاقة KDS، بجانب التقديرات. Backend يُرسل prep_seconds في عناصر الطلب.",
      en: "Per-ticket prep time: KDS card shows the actual preparation time (max prep_seconds across lines), alongside estimates. Backend now sends prep_seconds in order items.",
    },
    {
      version: "0.944.0",
      ar: "قناة Telegram للتنبيهات: خدمة sendMessage (mockable) تعيد {ok, reason}، إرسال عبر Telegram عندما يكون chat_id محددًا، تسجيل channel='telegram' في alert_log، cooldown مشترك مع البريد، وحقول telegram_chat_id / telegram_bot_token في إعدادات التنبيهات.",
      en: "Telegram channel for alerts: a mockable sendMessage returning {ok, reason}, Telegram delivery when a chat id is set, channel='telegram' rows in alert_log, cooldown shared with email, and telegram_chat_id / telegram_bot_token fields in alert settings.",
    },
    {
      version: "0.943.0",
      ar: "تلوين الطاولات المتأخرة: توحيد CSS class (late/is-late/table-late) عبر صفحات POS ورموز الطاولات، ألوان متدرجة (warning → danger) حسب وقت الانتظار، وشارة minutes. KDS وصفحة رموز الطاولات تعرضان مؤشر التأخر.",
      en: "Late-table coloring: unified CSS class (late/is-late/table-late) across POS and tables-QR pages, graduated colors (warning → danger) by wait time, with a minutes badge. KDS and the tables-QR page show the late indicator.",
    },
    {
      version: "0.941.0",
      ar: "التحقق من قوائم التحقق (checklist) في الخادم: بوابة opening checklist قبل تأكيد الطلب، عرض البنود الناقصة (missing_items) عند 409، وإضافة openingGate (مشابه لـ closingGate).",
      en: "Server-side checklist enforcement: opening checklist gate before order confirmation, missing_items shown on 409, and openingGate added (mirroring closingGate).",
    },
    {
      version: "0.938.0",
      ar: "تحميل تقارير ثقيل عند الطلب: صفحات المخزون والورديات والعملاء تُحمّل كل قسم (مخزون، حركات، جرد، أوامر شراء، رؤى، موردون، توقع، اقتراحات) فقط عند ظهوره، مع إعادة محاولة عند الفشل وإلغاء الطلبات القديمة.",
      en: "Lazy-load heavy reports: inventory, shifts and customers pages now load each section (stock, movements, counts, purchase orders, insights, suppliers, forecast, suggestions) only when it appears, with retry on failure and cancellation of stale requests.",
    },
    {
      version: "0.937.0",
      ar: "إخفاء طلبات KDS المدفوعة التي خُدمت بالكامل، تسجيل دخول متعدد المطاعم (التحقق من كلمة المرور أولاً ثم اختيار المطعم)، تبويبات ونوافذ منبثقة في صفحات المخزون ولوحة التحكم، وتبسيط كود تسجيل الدخول وتصدير الأسرار.",
      en: "Hide fully served paid orders from KDS, password-first multi-restaurant login (verify password then choose restaurant), inventory and dashboard tabs with modal forms, and simplify login and secret-stripping code.",
    },
    {
      version: "0.936.0",
      ar: "إغلاق التسجيل الذاتي افتراضياً، إزالة الأسرار من تصدير المستأجر، التحقق من خلو recipes.html من أخطاء JavaScript (لا أخطاء)، التحقق من خلو التصدير من أعمدة الأسرار، وإصلاح الاختبارات الفاشلة.",
      en: "Gate self-serve signup (closed by default), strip secrets from tenant export, verify recipes.html has no JS errors, verify export has no secret columns, fix failing tests.",
    },
    {
      version: "0.934.0",
      ar: "مراجعة أداء صفحات الإدارة على الهاتف: فحص تخطيط 390/360px (mobile-check) — تعذر تشغيل Chromium في بيئة البناء (مكتبات نظام)، والصفحات المراجعة (materials, recipes) لا تمرير أفقي في CSS. لا تغييرات إضافية.",
      en: "Mobile admin-page review: 390/360px layout check (mobile-check) — Chromium could not launch in the build environment (missing system libraries); reviewed materials and recipes CSS for horizontal scroll. No further changes.",
    },
    {
      version: "0.933.0",
      ar: "مؤشر حالة الحفظ في صفحات الإدارة: دالة موحدة في admin-common (جارٍ الحفظ/تم الحفظ/فشل الحفظ) مع aria-live، واستخدامها في نموذج الخامة والوصفات وإعدادات الوردية، وتعطيل زر الحفظ أثناء الطلب.",
      en: "Unified save-status indicator in admin pages: a shared admin-common helper (saving/saved/failed) with aria-live, used in material form, recipes and shift settings, with the save button disabled during the request.",
    },
    {
      version: "0.932.0",
      ar: "تنبيه المدير عند فرق غير معتاد: إعدادات حد المبلغ ونسبة من المتوقع، إرسال بريد عند تجاوز أحد الحدود، وتجنب التكرار لنفس الوردية. مفاتيح الإعداد في settings-operations.",
      en: "Manager alert on unusual difference: amount and percentage-of-expected thresholds, email when either is exceeded, duplicate prevention per shift. Settings keys in settings-operations.",
    },
    {
      version: "0.931.0",
      ar: "تقرير وردية يومي للمالك بالبريد: خدمة مجدولة ترسل ملخصًا يوميًا (عدد الورديات، المبيعات حسب الدفع، الفروقات، الورديات التي تحتاج مراجعة، أعلى فرق). إعداد تشغيل/إيقاف وساعة الإرسال. reuse ops-mail.",
      en: "Daily shift report to the owner by email: a scheduled service sends a daily summary (shift count, sales by payment method, differences, shifts needing review, top difference). Enable/disable and send hour settings. Reuses ops-mail.",
    },
    {
      version: "0.930.0",
      ar: "مراجعة تشغيل CI: إصلاح اختبار scheduling (متغيرات غير مستخدمة)، تنصيص ADMIN_PHONE في workflow، وإضافة قسم CI في README. توثيق الوظائف test و fresh-install و e2e-smoke.",
      en: "CI run review: fixed scheduling test (unused variables), quoted ADMIN_PHONE in workflow, added a CI section to README. Documented test, fresh-install and e2e-smoke jobs.",
    },
    {
      version: "0.929.0",
      ar: "اختبار متصفح جديد لمسار الوردية والعد الأعمى: يسجل دخول كاشير تجريبي، يفتح وردية، يتأكد من اختفاء المتوقع والمكوّنات من الشاشة واستجابة API، يسجل مصروفًا، يغلق بلا ملاحظة، ويتأكد من عدم ظهور الفرق للكاشير وظهوره للمدير مع شارة المراجعة. يعيد إعداد العد الأعمى ويوقف الكاشير التجريبي في النهاية.",
      en: "A new browser smoke for the blind-count shift flow: signs in a temporary cashier, opens a shift, checks that expected cash and the drawer components are absent from screen and API, records a paid-out, closes with no note, and checks the difference stays hidden from the cashier while the manager sees it with the review badge. It restores the blind setting and deactivates the temporary cashier at the end.",
    },
    {
      version: "0.928.0",
      ar: "رسائل أخطاء API الشائعة تظهر الآن بلغة الصفحة: أكواد مثل not_found وconflict وvalidation_error وinsufficient_drawer وpayout_requires_approval مترجمة بالعربية والإنجليزية والأردية. أي كود آخر يبقى برسالة الخادم.",
      en: "Common API error messages now show in the page language: codes such as not_found, conflict, validation_error, insufficient_drawer and payout_requires_approval are translated in Arabic, English and Urdu. Any other code keeps the server message.",
    },
    {
      version: "0.927.0",
      ar: "مراجعة المدير للفروقات: الوردية المغلقة بفرق وبلا ملاحظة تظهر عليها شارة «تحتاج مراجعة» في جدول الورديات. تدقيق الإغلاق يسجل العد الأعمى وغياب الملاحظة، والكاشير لا يرى الشارة.",
      en: "Manager review for differences: a closed shift with a difference and no note shows a Needs review badge in the shift list. The close audit records blind mode and a missing note; the cashier does not see the badge.",
    },
    {
      version: "0.926.0",
      ar: "إيصال إغلاق الوردية في طابعة الكاشير لم يعد يحمل المبلغ المتوقع ولا الفرق ولا النقد المعدود ولا مكوّنات الصندوق عند العد الأعمى. يطبع الافتتاحي والمصروفات وإشعار أن العد أعمى، والمدير يرى كل الأرقام على الشاشة.",
      en: "The shift close receipt at the cashier printer no longer carries expected cash, difference, counted cash or drawer components on a blind count. It prints opening cash, paid-outs and a blind-count note; the manager still sees all figures on screen.",
    },
    {
      version: "0.925.0",
      ar: "العد الأعمى صار حقيقيًا: الكاشير لا يرى المبيعات النقدية ولا المرتجعات النقدية ولا السحوبات ولا صف النقد في طرق الدفع ولا المتوقع. يرى فقط الافتتاحي والمصروفات التي سجلها بنفسه. المدير والمالك يرون كل شيء.",
      en: "Blind count is now real: the cashier sees no cash sales, cash refunds, cash drops, cash payment row or expected cash. Only opening cash and the paid-outs they entered stay. Managers and admins still see everything.",
    },
    {
      version: "0.924.0",
      ar: "مراجعة إصدارات 0.916–0.923: العد الأعمى لم يعد يكشف المبلغ المتوقع أو الفرق في قائمة الورديات ولا في تقرير الفروق ولا في رسالة نقص الصندوق، والكاشير يغلق ورديته بلا ملاحظة والفرق يبقى للمدير. طباعة ملخص الوردية صارت أنظف بلا تكرار ومع النقد المعدود والفرق. اختبارات التثبيت النظيف والمتصفح صارت أدق. اكتملت ترجمة صفحتي الخامات والوصفات وملفاتهما.",
      en: "Review of releases 0.916–0.923: blind count no longer leaks expected cash or difference in the shift list, the difference report or the drawer-shortage message. A cashier closes without a note and the manager still sees the difference. The printed shift summary is cleaner, with no duplicates and with counted cash and difference. Fresh-install and browser smoke checks are more accurate. Materials and recipes pages and their scripts are fully translated.",
    },
    {
      version: "0.923.0",
      ar: "وظيفة CI جديدة «تثبيت نظيف»: تنشئ قاعدة بيانات فارغة بلا بيانات تجريبية، تطبّق الهجرات مرة ثم مرة ثانية وتتأكد أن البصمات لم تتغير، تشغّل الخادم وتفحص أن الدخول مرفوض قبل إنشاء أول مدير، ثم تنشئ المدير وتتحقق من الدخول ومن أن القائمة والطاولات فارغتان.",
      en: "New CI job fresh install: creates an empty database without demo data, applies the migrations once and again and confirms the fingerprints did not change, starts the server and checks that sign-in is refused before the first admin, then creates the admin and verifies sign-in and an empty menu and tables.",
    },
    {
      version: "0.922.0",
      ar: "التقارير الثقيلة في لوحة التحكم تُحمّل عند ظهورها فقط: أقسام أفضل الأصناف وتوزيع الدفع والمبيعات وهندسة القائمة وSLA وأداء المطبخ والساعات وأنواع الطلبات والاسترجاع والإلغاءات والدفتر تنتظر حتى تقترب من الشاشة. تغيير الفترة أو الفرع يلغي الطلبات القديمة ويعيد تحميل الأقسام المحمّلة فقط، والقسم الذي يفشل تحميله يعرض زر إعادة المحاولة.",
      en: "Heavy dashboard reports load only when they come near the screen: top items, payment breakdown, sales, menu engineering, SLA, kitchen performance, hourly, order types, recalls, cancellations and the ledger wait until visible. Changing the period or branch cancels old requests and reloads only the sections already loaded; a section that fails shows a Retry button.",
    },
    {
      version: "0.921.0",
      ar: "ملخص الوردية للطباعة: زر «طباعة ملخص الوردية» في صفحة الورديات يطبع الافتتاحي والمبيعات النقدية والمرتجعات والمصاريف والسحب والمتوقع، مع إجمالي المبيعات حسب طريقة الدفع. وأُضيف خيار «العد الأعمى» في إعدادات التشغيل: عند تفعيله يخفي الخادم المبلغ المتوقع والفرق عن الكاشير قبل الإغلاق وبعده، بينما يراه المدير دائمًا.",
      en: "Printable shift summary: a Print shift summary button on the shifts page prints the opening cash, cash sales, refunds, paid outs, cash drops and expected cash, plus sales by payment method. A new Blind cash count switch on the operations settings page hides the expected cash and difference from the cashier before and after the close; the manager always sees them.",
    },
    {
      version: "0.920.0",
      ar: "فحص اكتمال الترجمة: اختبار يفشل عند وجود نص عربي مكتوب مباشرة في صفحة بلا ربط بقاموس الترجمة، أو عند اختلاف المتغيرات مثل {total} بين العربية والإنجليزية والأردية. أُصلحت نصوص صفحة الدخول والوضع الليلي والعملة وجدولَي الموردين ونفاد المخزون في صفحة المخزون. صفحتا الخامات والوصفات مسجلتان كدين ترجمة لاحق.",
      en: "Translation completeness check: a test fails when a page has Arabic text typed directly without a translation key, or when placeholders like {total} differ between Arabic, English and Urdu. Fixed texts on the login page, the theme switch, the currency card, and the supplier performance and stockout tables on the inventory page. Materials and recipes pages are recorded as known translation debt.",
    },
    {
      version: "0.919.0",
      ar: "اختبار متصفح شامل في CI: تسجيل الدخول من الصفحة، قائمة اللغة (الفتح لا يغيّر اللغة والاختيار يغيّرها)، شكل القائمة على الكمبيوتر والهاتف في نقاط البيع ورموز الطاولات والمطبخ، ثم مسار البيع كاملًا: طاولة ← صنف ← إرسال للمطبخ ← ظهوره في KDS ← دفع ← إيصال.",
      en: "Full browser smoke test in CI: signing in from the page, the language menu (opening it keeps the language and picking one changes it), the menu layout on desktop and phone for POS, table QR and KDS, then the whole cashier path: table -> item -> send to kitchen -> shows on KDS -> pay -> receipt.",
    },
    {
      version: "0.918.0",
      ar: "العملة تأتي من إعدادات المطعم في كل الصفحات والإيصالات: صفحة الورديات وفقاتير A4 تستخدم دالة تنسيق واحدة، وواجهة الفاتورة ترجع عملة المطعم. تغيير العملة في تبويب آخر يُحدّث الصفحات المفتوحة تلقائيًا.",
      en: "Currency comes from the restaurant settings on every page and receipt: the shifts page and A4 invoices use one shared format function, and the invoice API returns the restaurant currency. A currency change in another tab updates open pages.",
    },
    {
      version: "0.917.0",
      ar: "تطبيق نقاط البيع المثبت يحدّث نفسه: كاش الخدمة يحمل رقم الإصدار ويحذف الكاش القديم عند التحديث، والصفحات تُجلب من الشبكة أولًا مع بقاء العمل بدون اتصال. عند صدور إصدار جديد يظهر إشعار بزر «إعادة التحميل»، ولا تُحفظ ردود الـ API في الكاش.",
      en: "The installed POS app updates itself: the service worker cache carries the app version and deletes old caches on update, and pages load from the network first while offline selling still works. When a new version is ready a notice appears with a Reload button, and API answers are never cached.",
    },
    {
      version: "0.916.0",
      ar: "رقم إصدار الملفات الثابتة يُضاف تلقائيًا: الخادم يملأ رقم إصدار التطبيق في روابط CSS وJS عند إرسال الصفحة، وملفات CSS تُطلب من الخادم دون كاش. لم يعد رفع الإصدار يحتاج تعديل ملفات HTML.",
      en: "Asset version is filled in automatically: the server writes the app version into CSS and JS links when it sends a page, and CSS files are revalidated instead of kept in cache. A version bump no longer needs HTML edits.",
    },
    {
      version: "0.915.0",
      ar: "توحيد قائمة التنقل في كل الصفحات (نقاط البيع ورموز الطاولات والمطبخ والطباعة تستخدم نفس القائمة الجانبية والدرج)، ومحاذاة عناصر القائمة بعرض كامل بدون تمرير أفقي، واستبدال القائمة المنسدلة للغة بقائمة مخصصة لا تغيّر اللغة إلا بعد اختيار لغة.",
      en: "One navigation menu on every page (POS, table QR, KDS and print use the same sidebar and drawer), full-width aligned menu rows with no horizontal scroll, and a custom language menu that changes the language only after you pick one.",
    },
    {
      version: "0.914.0",
      ar: "إصلاح قائمة التنقل (عمود واحد + تمرير رأسي) في KDS ونقاط البيع ورموز الطاولات، وإضافة منتقي لغة واضح (عربي/إنجليزي/أردو) وإصلاح تبديل اللغة المزدوج.",
      en: "Fix the navigation menu (single column + vertical scroll) in KDS, POS and table QR pages, add a clear language picker (Arabic/English/Urdu), and fix double language toggling.",
    },
    {
      version: "0.913.0",
      ar: "إصلاح قائمة التنقل في صفحة المطبخ (أيقونة hamburger + وضوح).",
      en: "Fix KDS navigation menu (hamburger icon + clarity).",
    },
    {
      version: "0.912.0",
      ar: "P26: إكمال ترجمة Urdu (1310 مفتاح) + إمكانية الوصول على 24 صفحة + زر تغيير اللغة على mobile.",
      en: "P26: complete Urdu localization (1310 keys) + accessibility across 24 pages + language toggle on mobile.",
    },
    {
      version: "0.911.0",
      ar: "P26: ترجمة Urdu (بداية + fallback).",
      en: "P26: Urdu localization (starter + fallback).",
    },
    {
      version: "0.910.0",
      ar: "P25: نسخ احتياطي آلي + استعادة (DR).",
      en: "P25: automated backup + restore (DR).",
    },
    {
      version: "0.909.0",
      ar: "P24: إمكانية الوصول + أداء (skip link, focus, reduced motion).",
      en: "P24: accessibility + performance (skip link, focus, reduced motion).",
    },
    {
      version: "0.908.0",
      ar: "P23: تسجيل ذاتي SaaS + إعداد أولي (الفوترة مؤجلة).",
      en: "P23: SaaS self-serve signup + initial setup (billing deferred).",
    },
    {
      version: "0.907.0",
      ar: "P22: انتهاء صلاحية FEFO + لوحة هدر — تم التحقق.",
      en: "P22: FEFO expiry + waste dashboard — verified.",
    },
    {
      version: "0.906.0",
      ar: "P21: تحسين جدولة الموظفين + توقع تكلفة العمل.",
      en: "P21: staff scheduling optimization + labor forecasting.",
    },
    {
      version: "0.905.3",
      ar: "PWA: إضافة أيقونات 192x192 و 512x512 للتطبيق.",
      en: "PWA: add 192x192 and 512x512 app icons.",
    },
    {
      version: "0.905.2",
      ar: "إصلاحات مراجعة: إزالة أيقونات PWA غير موجودة، تبسيط تسعير P9، دمج ملفات خارطة الطريق.",
      en: "Review fixes: remove missing PWA icons, simplify P9 pricing, consolidate roadmap files.",
    },
    {
      version: "0.905.1",
      ar: "إصلاح: نقل تسجيل Service Worker إلى ملف JS (CSP).",
      en: "Fix: move Service Worker registration to JS (CSP).",
    },
    {
      version: "0.905.0",
      ar: "P20: تطبيق كاشير موبايل (PWA) — تم التحقق.",
      en: "P20: mobile cashier app (PWA) — verified.",
    },
    {
      version: "0.904.0",
      ar: "P19: تنبيهات الاحتيال وإساءة الاستخدام — تم التحقق.",
      en: "P19: fraud and abuse alerts — verified.",
    },
    {
      version: "0.903.0",
      ar: "P18: تحليل وقت التحضير في المطبخ وتنبيهات الاختناق — تم التحقق.",
      en: "P18: kitchen prep-time analytics and bottleneck alerts — verified.",
    },
    {
      version: "0.902.0",
      ar: "P17: برنامج الولاء وتقرير ROI للعروض — تم التحقق.",
      en: "P17: loyalty program and promotion ROI — verified.",
    },
    {
      version: "0.901.0",
      ar: "P16: تتبع طلب العميل وإيصال رقمي (QR) — تم التحقق.",
      en: "P16: customer order tracking and digital receipt (QR) — verified.",
    },
    {
      version: "0.900.0",
      ar: "P15: بوابة الموردين وإعادة طلب تلقائي — تم التحقق.",
      en: "P15: supplier portal and auto-reorder — verified.",
    },
    {
      version: "0.899.0",
      ar: "P14: جدولة الموظفين وتحليل تكلفة العمل — تم التحقق.",
      en: "P14: staff scheduling and labor cost analytics — verified.",
    },
    {
      version: "0.898.0",
      ar: "P13: حجز الطاولات وقائمة الانتظار — تم التحقق.",
      en: "P13: table reservations and waitlist — verified.",
    },
    {
      version: "0.897.0",
      ar: "P12: تنبيهات المخزون اللحظية في نقطة البيع (WebSocket) — تم التحقق.",
      en: "P12: real-time stock alerts at POS (WebSocket) — verified.",
    },
    {
      version: "0.896.1",
      ar: "تبسيط واجهة حل تعارض المزامنة (إبقاء المحلي / إبقاء الخادم).",
      en: "Simplified sync conflict modal (keep local / keep server).",
    },
    {
      version: "0.896.0",
      ar: "واجهة حل تعارض مزامنة نقاط البيع دون اتصال (إبقاء المحلي / إبقاء الخادم / دمج).",
      en: "Offline POS sync conflict resolution UI (keep local / keep server / merge).",
    },
    {
      version: "0.895.0",
      ar: "P11: تصدير/نسخ احتياطي per tenant — تم التحقق.",
      en: "P11: tenant export/backup — verified.",
    },
    {
      version: "0.894.0",
      ar: "P10: توقعات الطلب — تم التحقق.",
      en: "P10: demand forecast — verified.",
    },
    {
      version: "0.893.0",
      ar: "P9: تسعير per branch — تم التنفيذ والتحقق.",
      en: "P9: per-branch pricing — implemented and verified.",
    },
    {
      version: "0.892.0",
      ar: "P8: موافقات role-based — تم التحقق.",
      en: "P8: role-based approvals — verified.",
    },
    {
      version: "0.891.0",
      ar: "P7: دفع idempotent — تم التحقق.",
      en: "P7: idempotent payments — verified.",
    },
    {
      version: "0.890.0",
      ar: "P6: أتمتة إعادة الطلب — تم التحقق.",
      en: "P6: reorder automation — verified.",
    },
    {
      version: "0.889.0",
      ar: "P5: تحليلات (هدر/عملاء/موردين) — تم التحقق.",
      en: "P5: analytics (waste/customers/suppliers) — verified.",
    },
    {
      version: "0.888.0",
      ar: "P4: خصم المخزون عند الدفع (وصفات) — تم التحقق.",
      en: "P4: stock deduction on payment (recipes) — verified.",
    },
    {
      version: "0.887.0",
      ar: "P3: أوامر الشراء + الاستلام — تم التحقق.",
      en: "P3: purchase orders + receiving — verified.",
    },
    {
      version: "0.886.0",
      ar: "P2: KDS في الوقت الفعلي (WebSocket) — تم التحقق.",
      en: "P2: real-time KDS (WebSocket) — verified.",
    },
    {
      version: "0.885.0",
      ar: "P1: POS غير متصل + مزامنة + كشف تعارض (تم التحقق).",
      en: "P1: offline POS + sync + conflict detection (verified).",
    },
    {
      version: "0.884.0",
      ar: "P0: إغلاق عزل المستأجرين (RLS/leak scan/audits) — verified.",
      en: "P0: tenant isolation closed (RLS/leak scan/audits) — verified.",
    },
    {
      version: "0.883.0",
      ar: "خطة follow-ups كاملة: تحسين تباين النص، فحص visual في CI، وإصلاحات POS. تحديثات ما Nuevo تشمل 0.863.0 حتى 0.883.0.",
      en: "Completed follow-up plan: text contrast, visual check in CI, and POS fixes. This changelog covers releases 0.863.0 to 0.883.0.",
    },
    {
      version: "0.879.0",
      ar: "تحسينات الواجهة وإمكانية الوصول: كل الصفحات تستخدم tokens ومكونات مشتركة، focus rings، aria-live، تمرير أفقي للجداول، حالات فارغة/تحميل موحدة، وفحص accessibility.",
      en: "UI and accessibility: all pages use shared tokens and components, focus rings, aria-live, horizontal table scroll, shared empty/loading states, and accessibility checks.",
    },
    {
      version: "0.870.0",
      ar: "إصلاح rate limit في تحميل طاولات POS: حد افتراضي 5000، retry عند 429، وتحديث كل 60 ثانية.",
      en: "Fixed POS table-loading rate limit: default 5000, retry on 429, refresh every 60s.",
    },
    {
      version: "0.869.0",
      ar: "توحيد CSS الصفحات في قاعدة rman-page واحدة وإضافة فحص accessibility أساسي.",
      en: "Consolidated page CSS into one rman-page rule set and added a baseline accessibility test.",
    },
    {
      version: "0.863.0",
      ar: "Phase 2 POS: ترتيب 3 خطوات، بحث وفئات، سلة موبايل. Phase 3 KDS: توحيد المكونات. دمج منطق خطوات POS وإضافة اختبارات.",
      en: "Phase 2 POS: 3-step flow, search and categories, mobile cart. Phase 3 KDS: shared components. Merged POS step logic and added tests.",
    },
    {
      version: "0.862.2",
      ar: "تعديل بسيط في صفحة المعاينة ui-kit: شريط أزرار الطلب في تصور الكاشير بقى ثابت داخل الكارت بدل ما يغطي الأصناف أثناء التصوير. لا تغيير في POS.",
      en: "Small preview page fix: the order action bar in the cashier concept stays inside its card instead of covering items while capturing. No POS change.",
    },
    {
      version: "0.862.1",
      ar: "إصلاح اختبار إحصاءات المستأجرين اللي كان مربوط بوقت ثابت 12:00 فبيرسب بعد 12:15. الاختبار بقى يحسب الوقت من الساعة الحالية. لا تغيير في الواجهة.",
      en: "Fixed the durable tenant metrics test that was pinned to a fixed 12:00 time and failed after 12:15. The test now derives its time from the current clock. No UI change.",
    },
    {
      version: "0.862.0",
      ar: "المرحلة 1 من تحسين الواجهة: قائمة جانبية مجمعة على الديسكتوب (التشغيل، المنيو والمخزون، التقارير، العملاء والعروض، الإعدادات) بدل الشريط الطويل، وقائمة drawer على الموبايل. شاشتي الكاشير والمطبخ بقوا بشاشة كاملة مع زر قائمة عائم بدل شريط التنقل. أضفنا مكونات موحدة في app.css (تبويبات، شريط أدوات وبحث، جدول بتمرير أفقي، حالة خطأ، زر أيقونة) وصفحة معاينة ui-kit.html غير مربوطة في القائمة.",
      en: "UI refresh Phase 1: a grouped sidebar on desktop (Operations, Menu & Stock, Reports, Customers & Offers, Settings) replaces the long top bar, with a drawer menu on phones. POS and KDS are now full-screen with one floating menu button instead of a navigation bar. Added shared kit components in app.css (tabs, toolbar and search, horizontally scrolling table, error state, icon button) and an unlinked ui-kit.html preview page.",
    },
    {
      version: "0.861.0",
      ar: "خط الأساس لتحسين الواجهة (Phase 0): سكربت ui:baseline بيصور كل الشاشات على 1366×768 و390×844 بالعربي والإنجليزي ويعد ضغطات 3 رحلات (طلب 3 أصناف لطاولة، دفعه، وتحضيره في المطبخ). أضفنا workflow يدوي ui-screenshots لحفظ الصور والتقرير كـ artifact. لا تغيير في الشاشات.",
      en: "UI refresh baseline (Phase 0): the ui:baseline script captures every screen at 1366x768 and 390x844 in Arabic and English and counts the clicks in 3 journeys (order 3 items for a table, pay it, prepare it in the kitchen). Added a manual ui-screenshots workflow that saves the images and report as an artifact. No screen changes.",
    },
    {
      version: "0.860.1",
      ar: "إصلاح فحص الموبايل في شاشة المطبخ: صف الصنف في شاشة المطبخ بقى يلتف على 360px بدل ما أزرار الإلغاء تخرج برا الشاشة. لا تغيير في الشاشات غير ده.",
      en: "Fixed the phone layout check on the kitchen screen: the item row now wraps at 360px instead of letting the cancel buttons overflow past the screen. No other screen changes.",
    },
    {
      version: "0.860.0",
      ar: "إصلاحات مراجعة الأمان: الحذف النهائي للمستأجرين (purge) اتقفل في السكريبت (dry-run فقط، و--execute مرفوض) والـ workflow الشهري اتعطل لحد ما تتقرر سياسة الحذف. توكن مشغّل المنصة بقى يترفض لو MFA اتشالت من حسابه حتى لو التوكن قديم. impersonate وexport باقيين تحت platform operator مع MFA وaudit، والمطعم المؤرشف مغطى في login وrefresh والجلسات والمسارات العامة بـWebSocket. الوثائق والاختبارات اتحدثت. لا تغيير في الشاشات.",
      en: "Security review fixes: permanent tenant purge is disabled in the script (dry run only, --execute refused) and the monthly workflow is disabled until a deletion policy is decided. A platform operator token is now rejected if MFA was cleared on the operator row, even for an old token. Impersonation and export stay under the platform operator guard with MFA and audit, and archived restaurants remain blocked in login, refresh, active sessions, public routes and WebSocket. Docs and tests updated. No screen changes.",
    },
    {
      version: "0.859.0",
      ar: "إصلاحات مراجعة المرحلة 5: كل رسائل WebSocket الإنتاجية (الطلبات، الدفع، المنيو، التوصيل، المزامنة، تنبيه فشل الطباعة) بقت بتمر على fanout.publish عشان توصل بين النسخ لما WS_FANOUT=pg. سكريبت مشغل المنصة بقى يدعم --enable و--disable، وقفل الدخول بيرجع 429 زي الخطة. توثيق المشغل وإعدادات المقاييس اتحدث. لا تغيير في الشاشات.",
      en: "Phase 5 review fixes: every production WebSocket message (orders, payments, menu, delivery, sync, failed print alerts) now goes through fanout.publish so it reaches all instances with WS_FANOUT=pg. The platform operator script now supports --enable and --disable, and sign-in lockout returns 429 as planned. Operator docs and metrics settings were updated. No screen changes.",
    },
    {
      version: "0.858.1",
      ar: "إصلاحان بعد تشغيل CI والتمارين: فحص الموبايل كان بيفشل لأن الثابت MIN_TARGET مش موجود داخل المتصفح، وتمرين الحذف كان بيفشل لأن السكريبت بيعيد استخدام اتصال قاعدة بيانات متصل بالفعل. الاتنين اتصلحوا. لا تغيير في الشاشات.",
      en: "Two fixes found by CI and the drills: the phone layout check failed because MIN_TARGET was not defined in the browser context, and the purge drill failed because the script reused an already connected database client. Both are fixed. No screen changes.",
    },
    {
      version: "0.858.0",
      ar: "المرحلة 6 من متابعات عزل المستأجرين: تمرين النسخ بقى يتحقق إن نسخة المستأجر مفيهاش أي صف أو علامة من مستأجر تاني، ويستعيدها في قاعدة scratch نظيفة ويتأكد إن المستأجر الأول بس موجود. أي فشل في تمرين النسخ يفتح GitHub issue تلقائيًا (أو يضيف تعليق لو issue مفتوح). أضفنا تمرين حذف شهري للمستأجر المؤرشف مع تحقق من السجل والنسخة الاحتياطية والاستعادة. وفحص الموبايل بقى إلزامي في CI. لا تغيير في الشاشات.",
      en: "Phase 5 item 7: the backup drill now checks that the tenant backup holds no row or marker from another tenant, restores it into a clean scratch database, and proves only the first tenant is there. A drill failure opens a GitHub issue automatically (or comments on an open one). Added a monthly purge drill for archived tenants that checks the purge log, backup file and a scratch restore. The phone layout check is now a required CI gate. No screen changes.",
    },
    {
      version: "0.857.0",
      ar: "المرحلة 5 من متابعات عزل المستأجرين: بوابة حوكمة systemPool الجديدة (audit:system-pool) بتفشل لو أي ملف جديد استخدم systemPool أو فتح اتصال LISTEN مش مسجل، والحد 12 مسار معتمد موجود في allowlist مع أسباب. قراءة مقاييس المنصة اندمجت في مسار observability الموجود، واتصال استماع WebSocket مسجل كبنية تحتية مش مسار مستأجر. لا تغيير في الشاشات.",
      en: "Phase 5 item 6: new systemPool governance gate (audit:system-pool) fails when a new file uses systemPool or opens an unlisted LISTEN client. The limit stays 12 approved paths, listed with reasons in an allowlist. The platform metrics read now goes through the existing observability path, and the WebSocket listener is documented as infrastructure, not a tenant path. No screen changes.",
    },
    {
      version: "0.856.0",
      ar: "المرحلة 4 من متابعات عزل المستأجرين: توصيل رسائل WebSocket بين السيرفرات عبر PostgreSQL LISTEN/NOTIFY (WS_FANOUT=pg، والافتراضي local). حدث غرفة يوزع محليًا أولاً ثم ينتشر لباقي النسخ، وأمر إغلاق المستأجر المؤرشف يوصل لكل النسخ بكود 4403، مع تجاهل الرسائل غير الصالحة وعدم تكرار رسالة النسخة نفسها. لو الاستماع فشل، التوصيل المحلي يفضل شغال. لا تغيير في الشاشات.",
      en: "Phase 5 item 5: WebSocket fanout across server instances over PostgreSQL LISTEN/NOTIFY (WS_FANOUT=pg, default local). Room events are delivered locally first, then sent to other instances; tenant archive closes sockets on every instance with 4403. Malformed rooms are ignored and an instance skips its own notification, so no duplicate delivery. A failed listener never blocks local delivery. No screen changes.",
    },
    {
      version: "0.855.0",
      ar: "المرحلة 3 من متابعات عزل المستأجرين: المقاييس بقت دائمة في جدول tenant_metrics_windows (نافذة دقيقة لكل مستأجر مع histogram للمدة)، الـ flusher بيكتب عبر runWithTenant كل 10 ثواني، والـ endpoint بيقرأ من قاعدة البيانات ويرجع نفس الشكل بعد أي restart. التنبيهات بتتبعت لإيميل صاحب المطعم وplatform ops مع cooldown في alert_log، والاحتفاظ 30 يوم مدموج مع تنظيف error_log. لا تغيير في الشاشات.",
      en: "Phase 5 item 4: per-tenant metrics are now durable in tenant_metrics_windows (one minute window per tenant with a duration histogram). The flusher writes through runWithTenant every 10s, and /api/internal/metrics reads the window from the database so totals survive restarts and add up across instances. Metric alerts go to the owner email and platform ops with an alert_log cooldown; 30-day retention is merged into the existing error_log prune. No screen changes.",
    },
    {
      version: "0.854.0",
      ar: "المرحلة 2 من متابعات عزل المستأجرين: تصحيح مولّد مراجعة المسارات (نوع الحراسة لكل مسار، الـ handlers المكتوبة inline، وربط كل handler بملفه الصحيح) مع اختبار يضمن تطابق الوثيقة. تثبيت توقيت الرياض Asia/Riyadh للاختبارات وقاعدة البيانات في CI وإضافة helper ليوم الرياض واختبار بوابة يمنع تواريخ محلية جديدة. إصلاح إرجاع أعمدة التاريخ DATE في تاريخ تكلفة الوصفات وقوائم الـ lots حتى لا ترجع يومًا للخلف. لا تغيير في الشاشات.",
      en: "Phase 5 item 2-3: fixed the route audit generator (real guard type per route, inline handlers, and each handler mapped to the right file) with a test that keeps the document in sync. Pinned tests and the database session to Asia/Riyadh in CI, added a Riyadh-day helper and a gate test against new local-date constructors. Fixed DATE column serialization in recipe cost history and inventory lots so a date no longer moves back one day. No screen changes.",
    },
    {
      version: "0.853.0",
      ar: "المرحلة 1 من متابعات عزل المستأجرين: إزالة السر المشترك TENANT_PROVISION_SECRET نهائيًا. إنشاء/أرشفة/استرجاع المستأجر تحتاج توكن platform_operator فقط مع صف audit لكل عملية. دخول المنصة أصبح بـ MFA إلزامي (TOTP + رموز استرجاع) وقفل 15 دقيقة بعد 5 محاولات فاشلة. لا تغيير في الشاشات.",
      en: "Phase 5 item 1: removed the shared TENANT_PROVISION_SECRET. Tenant provision, archive and restore now require a platform operator token only, with an audit row for each action. Platform sign-in now requires MFA (TOTP plus recovery codes) and locks out for 15 minutes after 5 failed attempts. No screen changes.",
    },
    {
      version: "0.852.3",
      ar: "اعتماد قرارات خطة Phase 5 لمتابعات عزل المستأجرين (إلغاء السر المشترك فورًا مع MFA إلزامي، احتفاظ المقاييس 30 يوم والتنبيه لصاحب المطعم وplatform ops، PostgreSQL LISTEN/NOTIFY، حد systemPool 12 مع توثيق اتصال WebSocket، تنبيه فشل التمرين عبر GitHub issue، فحص الموبايل إلزامي) + تصحيح كلمة «الوردات» إلى «الورديات» في لوحة التحكم.",
      en: "Approved the decisions for the Phase 5 tenant follow-up plan (remove the shared secret now with mandatory MFA, 30-day metrics retention with alerts to the owner email and platform ops, PostgreSQL LISTEN/NOTIFY, systemPool limit 12 with the WebSocket connection documented, drill failure alerts via GitHub issue, blocking phone check) and fixed the dashboard Arabic word for shifts (الوردات → الورديات).",
    },
    {
      version: "0.852.2",
      ar: "مزامنة: تحديث ملف خطة Phase 4 (الإصدار 0.852.1) وتأكيد أن كل البنود الثمانية منفذة وCI أخضر. لا تغيير في الكود أو الشاشات.",
      en: "Sync: updated the Phase 4 plan file to version 0.852.1 and confirmed all 8 items are done with green CI. No code or screen changes.",
    },
    {
      version: "0.852.1",
      ar: "إصلاح ثبات اختبارين (recipes-ops و labor-cost) وقت تغيّر التاريخ: الاختبارات تحسب يوم الرياض بدل يوم الجهاز، والوردية تبدأ الساعة 10 صباحًا بتوقيت الرياض. لا تغيير في الكود أو الشاشات.",
      en: "Fixed two date-dependent test flakes (recipes-ops and labor-cost): the tests now use the Riyadh day instead of the machine day, and the shift starts at 10:00 Riyadh time. No app or screen changes.",
    },
    {
      version: "0.852.0",
      ar: "تنظيف: حذف فرع feature/tenant-isolation محليًا وعلى GitHub بعد التأكد إن كل commitsه موجودة في beam، وتحديث حالة خطة Phase 4. لا تغيير في الكود أو الشاشات.",
      en: "Cleanup: deleted the feature/tenant-isolation branch locally and on GitHub after confirming every commit is in beam, and updated the Phase 4 plan status. No code or screen changes.",
    },
    {
      version: "0.851.0",
      ar: "تمرين أسبوعي تلقائي لنسخ واستعادة مستأجر واحد عبر GitHub Actions مع runbook في deployment/RESTORE.md + مقاييس لكل مستأجر (طلبات، أخطاء 5xx، 429، p95 تقريبي) على endpoint محمي /api/internal/metrics مع تنبيهات حسب الحدود. لا تغيير في الشاشات.",
      en: "Weekly scheduled tenant backup/restore drill workflow with a runbook in deployment/RESTORE.md plus per-tenant in-memory metrics (requests, 5xx, 429, approximate p95) on the protected /api/internal/metrics endpoint with threshold alerts. No screen changes.",
    },
    {
      version: "0.850.0",
      ar: "حدود معدل طلبات دائمة لكل مستأجر مع حصص قابلة للتعديل من المنصة + دورة حياة مفاتيح API: صلاحيات محددة، تاريخ انتهاء، إلغاء وسبب إلغاء، تدوير المفتاح مع مهلة 24 ساعة للسر القديم. لا تغيير في الشاشات.",
      en: "Durable per-tenant rate limits with platform-managed quotas plus API key lifecycle: validated scopes, expiry, revoke with reason, and key rotation with a 24-hour grace window for the previous secret. No screen changes.",
    },
    {
      version: "0.849.0",
      ar: "سياسة احتفاظ 90 يوم للمطاعم المؤرشفة + purge محكوم: dry-run افتراضي، موافقة باسم المسؤول، نسخة احتياطية إلزامية، وسجل tenant_purge_log. لا تغيير في الشاشات.",
      en: "90-day retention policy for archived tenants plus a guarded purge: dry run by default, named approver, mandatory backup and a tenant_purge_log entry. No screen changes.",
    },
    {
      version: "0.848.0",
      ar: "بوّابة RLS تلقائية لأي جدول جديد + دور platform_operator: دخول منفصل، انتحال دعم 15 دقيقة، وتصدير بيانات مستأجر مع audit. لا تغيير في الشاشات.",
      en: "Automatic RLS gate for new tables plus the platform_operator role: separate login, 15-minute support impersonation and tenant export with audit. No screen changes.",
    },
    {
      version: "0.847.0",
      ar: "إضافة خطة Phase 4 لمتابعة عزل المستأجرين (8 بنود في 5 مراحل). لا تغيير في الكود.",
      en: "Add the Phase 4 follow-up plan for tenant isolation (8 items in 5 phases). No code changes.",
    },
    {
      version: "0.846.0",
      ar: "قبول أكواد البيانات التجريبية القديمة في التحقق من المدخلات (menu, staff, sync, orders, production units). إصلاح فشل 3 مجموعات اختبار على قاعدة بيانات جديدة.",
      en: "Accept the seeded legacy IDs in input validation (menu, staff, sync, orders, production units). Fix 3 test suites that failed on a fresh database.",
    },
    {
      version: "0.845.0",
      ar: "تحديث خطة عزل المستأجرين بالقرارات الأخيرة. لا تغيير في الكود.",
      en: "Update the tenant isolation plan with the latest decisions. No code changes.",
    },
    {
      version: "0.844.0",
      ar: "منع WebSocket للمطعم المؤرشف: إغلاق الاتصالات المفتوحة ورفض الجديدة. إضافة تستات 404 للمسارات المحذوفة.",
      en: "Block WebSocket for archived restaurants: close live sockets and refuse new ones. Add 404 tests for removed routes.",
    },
    {
      version: "0.843.0",
      ar: "منع المطعم المؤرشف في الدخول والتحديث والجلسات والمسارات العامة. إزالة impersonate و export مؤقتًا وتعطيل purge. لا تغيير في الشاشات.",
      en: "Block archived restaurants in login, refresh, active tokens and public routes. Remove impersonation/export for now and disable purge. No screen changes.",
    },
    {
      version: "0.842.0",
      ar: "تحديث audit allowlist و leak-scan samples للمسارات الجديدة. لا تغيير في الشاشات.",
      en: "Update audit allowlist and leak-scan samples for new routes. No screen changes.",
    },
    {
      version: "0.841.0",
      ar: "feature flags per tenant. لا تغيير في الشاشات.",
      en: "Per-tenant feature flags. No screen changes.",
    },
    {
      version: "0.840.0",
      ar: "تصدير بيانات مستأجر (JSON). لا تغيير في الشاشات.",
      en: "Tenant data export (JSON). No screen changes.",
    },
    {
      version: "0.839.0",
      ar: "load test script + test for RLS endpoints. لا تغيير في الشاشات.",
      en: "Load-test script and test for RLS endpoints. No screen changes.",
    },
    {
      version: "0.838.0",
      ar: "أرشفة/استعادة مستأجر + حذف بعد retention. لا تغيير في الشاشات.",
      en: "Tenant archive/restore plus retention-based purge. No screen changes.",
    },
    {
      version: "0.837.0",
      ar: "مفاتيح API وwebhook secrets م scope per tenant. لا تغيير في الشاشات.",
      en: "Tenant-scoped API keys and webhook secrets. No screen changes.",
    },
    {
      version: "0.836.0",
      ar: "tenant_id في logs عبر AsyncLocalStorage + mixin. لا تغيير في الشاشات.",
      en: "tenant_id in logs via AsyncLocalStorage + mixin. No screen changes.",
    },
    {
      version: "0.835.0",
      ar: "حد rate limit لكل مستأجر (in-memory) مع 429. لا تغيير في الشاشات.",
      en: "Per-tenant in-memory rate limit with 429. No screen changes.",
    },
    {
      version: "0.834.0",
      ar: "تمرين backup/restore لمستأجر واحد مع التحقق من تطابق الصفوف. لا تغيير في الشاشات.",
      en: "Backup/restore drill for one tenant with row equality verification. No screen changes.",
    },
    {
      version: "0.833.0",
      ar: "انتحال دعم (impersonation) مع audit_log وsecret. لا تغيير في الشاشات.",
      en: "Support impersonation with audit_log and provision secret. No screen changes.",
    },
    {
      version: "0.832.0",
      ar: "تدفق إنشاء مستأجر (onboarding) بـ secret + transaction (restaurant + admin). لا تغيير في الشاشات.",
      en: "Tenant onboarding flow with provision secret and transaction (restaurant + admin). No screen changes.",
    },
    {
      version: "0.831.0",
      ar: "مراجعة وتبسيط: إعادة استخدام removeLeakTenant في drill، إزالة اختبار alerts ضعيف، تبسيط static test. لا تغيير في الشاشات.",
      en: "Review and simplify: reuse removeLeakTenant in the drill, drop the weak alerts test, simplify the static test. No screen changes.",
    },
    {
      version: "0.830.0",
      ar: "تمرين حذف مستأجر: seed two tenants، حذف tenant A، التحقق من 0 صفوف لـ A وثبات counts لـ tenant B. لا تغيير في الشاشات.",
      en: "Tenant deletion drill: seed two tenants, delete tenant A, verify 0 rows for A and unchanged counts for B. No screen changes.",
    },
    {
      version: "0.829.0",
      ar: "مراجعة عزل الملفات/الثابتة: لا surface رفع ملفات؛ اختبار أن tenant-specific path غير مخدوم. لا تغيير في الشاشات.",
      en: "File/upload isolation review: no upload surface exists; added test that tenant-specific static paths are not served. No screen changes.",
    },
    {
      version: "0.828.0",
      ar: "إصلاح cache throttle للتنبيهات: المفتاح now includes tenant id (restaurantId:item.id). لا تغيير في الشاشات.",
      en: "Fixed alert throttle cache key to include tenant id (restaurantId:item.id). No screen changes.",
    },
    {
      version: "0.827.0",
      ar: "اختبارات العبث بـ JWT: payload متغير بدون إعادة توقيع مرفوض، secret خاطئ مرفوض، token منتهي مرفوض. لا تغيير في الشاشات.",
      en: "JWT tampering tests: altered payload without re-signing is rejected, wrong secret is rejected, expired token is rejected. No screen changes.",
    },
    {
      version: "0.826.0",
      ar: "اختبارات WebSocket lifecycle: لا إرسال بعد الإغلاق، وsocket جديد يستقبل أحداث مستأجره فقط. لا تغيير في الشاشات.",
      en: "WebSocket lifecycle tests: no delivery after close, and a fresh socket receives only its tenant events. No screen changes.",
    },
    {
      version: "0.825.0",
      ar: "تقليل allowlist: تحويل writes لصف tenant (restaurants) إلى SCOPED عند وجود scoped read، وإزالة 2 إدخالات. review 45. لا تغيير في الشاشات.",
      en: "Allowlist reduction: tenant-row (restaurants) writes become SCOPED when a scoped read precedes them; removed 2 entries. Review 45. No screen changes.",
    },
    {
      version: "0.824.0",
      ar: "تدقيق schedulers: اختبار smoke لـ runExpirySweep/runAlertSweep/markNoShows على مستأجرين seeded. لا تغيير في الشاشات.",
      en: "Scheduler tenant-context audit: smoke tests for runExpirySweep, runAlertSweep, and markNoShows on seeded tenants. No screen changes.",
    },
    {
      version: "0.823.0",
      ar: "بوابة diff في tenant-audit: statement جديد من نوع REVIEW/UNSCOPED يفشل --pass. لا تغيير في الشاشات.",
      en: "Tenant-audit diff gate: any new REVIEW or UNSCOPED statement now fails --pass. No screen changes.",
    },
    {
      version: "0.822.0",
      ar: "اختبارات RLS على مستوى DB بدور rman_app: tenant A لا يرى staff tenant B، والكتابة لـ tenant B مرفوضة، وسياق فارغ يعطي 0 صفوف. لا تغيير في الشاشات.",
      en: "Database-level RLS tests as rman_app: tenant A cannot see tenant B staff, writes for tenant B are denied, and empty context returns 0 rows. No screen changes.",
    },
    {
      version: "0.821.0",
      ar: "اختبارات end-to-end عبر مستأجرين (طلبات + عملاء) بـ JWT حقيقي: tenant B لا يرى بيانات tenant A. لا تغيير في الشاشات.",
      en: "End-to-end cross-tenant API tests (orders + customers) with real JWTs: tenant B cannot see tenant A data. No screen changes.",
    },
    {
      version: "0.820.0",
      ar: "تبسيط اختبارات tenant isolation (دمج حالتي WS، إزالة حالة فارغة) وإزالة URL غير مستخدم من harness POS. تحديث تقارير tenant-audit (53 allowlist). لا تغيير في الشاشات.",
      en: "Simplified tenant-isolation tests (merged two WS cases, dropped empty-room case) and removed unused URL from the POS VM harness. Updated tenant-audit reports (53 allowlist). No screen changes.",
    },
    {
      version: "0.819.0",
      ar: "أتمتة فحص idempotency الهجرات في CI: تشغيل migrate.sh مرة ثانية (يجب أن يكون no-op وexit 0). لا تغيير في الشاشات.",
      en: "Automated migration idempotency check in CI: run migrate.sh a second time (must be a no-op with exit 0). No screen changes.",
    },
    {
      version: "0.818.0",
      ar: "مزامنة package-lock.json مع package.json (كان 0.777.117، صار 0.818.0). تحسين hygiene. لا تغيير في الشاشات.",
      en: "Synced package-lock.json with package.json (was 0.777.117, now 0.818.0). Hygiene only. No screen changes.",
    },
    {
      version: "0.817.0",
      ar: "إغلاق بنود REVIEW: إضافة pushPending إلى allowlist (scheduler). 47 بندًا كانت موثّقة مسبقًا. فحص tenant: 769 statement، 714 مقيد، 48 للمراجعة (كلها allowlisted)، 7 غير مقيد، 0 غير مسموح. لا تغيير في الشاشات.",
      en: "Closed REVIEW entries: added pushPending to the allowlist (scheduler). 47 entries were already documented. Tenant audit: 769 statements, 714 scoped, 48 review (all allowlisted), 7 unscoped, 0 unallowed. No screen changes.",
    },
    {
      version: "0.816.0",
      ar: "اختبار عزل غرف WebSocket بين مستأجرين: اختبار جديد (3 حالات) يثبت أن بث مطعم A يُستقبل فقط من sockets A، وبث B فقط من B، وبدون تسرب. لا تغيير في الشاشات.",
      en: "WebSocket room isolation across tenants: new test (3 cases) proves a tenant A broadcast is received only by tenant A sockets, tenant B only by B, with no leak. No screen changes.",
    },
    {
      version: "0.815.0",
      ar: "إصلاح اختبار pos-availability: إضافة URLSearchParams وaddEventListener/visibilityState إلى harness VM. Suite بالكامل أخضر (1614/1614). لا تغيير في الشاشات.",
      en: "Fixed pos-availability test: added URLSearchParams and addEventListener/visibilityState to the VM harness. Full suite green (1614/1614). No screen changes.",
    },
    {
      version: "0.814.0",
      ar: "حماية بيانات كل مطعم — المرحلة G (الشحن): تحديث docs/PROJECT_GUIDE.md (نموذج العزل، الدوران rman_app/rman_system، قائمة systemPool، قائمة تحقق لإضافة جدول، تشغيل التدقيق، التراجع)، تقرير العزل (جدول النتائج، allowlist، تصميم الاتصال مع أرقام benchmark، قرارات، متابعات). إصلاح استنزاف الاتصالات في createOrder (release قبل استعلامات ما بعد commit). Benchmark (warmup 50): RLS on p95 127ms listOrders vs 185ms RLS off — لا تراجع >10%. لا تغيير في الشاشات.",
      en: "Tenant data protection — Stage G (ship): updated docs/PROJECT_GUIDE.md (tenancy model, rman_app/rman_system roles, systemPool allowlist, table-addition checklist, audit run, rollback), isolation report (findings table, allowlist, connection design with benchmark numbers, decisions, follow-ups). Fixed connection exhaustion in createOrder (release before post-commit queries). Benchmark (warmup 50): RLS-on p95 127ms listOrders vs 185ms RLS-off — no >10% regression. No screen changes.",
    },
    {
      version: "0.813.0",
      ar: "حماية بيانات كل مطعم — المرحلة F (الإثبات): benchmark (5 مسارات، 200 طلب، concurrency 10) قبل/بعد RLS، اختبار pool bleed (50 طلب متداخل، pool size 2)، إثبات fail-closed (لا سياق = صفر صفوف، كتابة مرفوضة)، والتحقق من دور rman_app (rolsuper=false, rolbypassrls=false). لا تغيير في الشاشات.",
      en: "Tenant data protection — Stage F (proof): benchmark (5 paths, 200 requests, concurrency 10) before and after RLS, pool bleed test (50 interleaved requests, pool size 2), fail-closed proof (no context returns zero rows, writes rejected), and role check (rman_app has rolsuper=false and rolbypassrls=false). No screen changes.",
    },
    {
      version: "0.812.0",
      ar: "حماية بيانات كل مطعم — المرحلة E4 (سياسات عزل الصفوف للدفعة 4): فُعّل أمان مستوى الصفوف وإلزامه على 22 جدولًا متبقيًا: الطلبات وبنودها وحالاتها، والمدفوعات والمرتجعات، وتسلسلات الفواتير وتقديمها، ووظائف الطباعة، والورديات، وال حركات نقدية، والطاولات والحجوزات وطلبات الخدمة، وقوائم التحقق، والموظفون والرموز ومفاتيح MFA، والفروع. إضافة إلى جدول restaurants (المطعم هو المستأجر: المعرّف يساوي المطعم الحالي). صارت تغطية RLS صارمة: كل جدول يحمل restaurant_id يجب أن يكون محميًا. لا تغيير في الشاشات.",
      en: "Tenant data protection — Stage E4 (row-level security policies batch 4): row-level security is enabled and forced on the remaining 22 tables: orders, order items and their status logs, payments, refunds, invoice sequences and submissions, print jobs, shifts, cash حركات, tables, reservations, service requests, checklists, staff, refresh tokens, MFA recovery codes and branches. Plus the restaurants table itself (the tenant: id equals the current tenant). RLS coverage is now strict: every table with restaurant_id must be protected. No screen changes.",
    },
    {
      version: "0.811.0",
      ar: "حماية بيانات كل مطعم — المرحلة E3 (سياسات عزل الصفوف للدفعة 3): فُعّل أمان مستوى الصفوف وإلزامه على 18 جدولًا: قنوات المجمّعات وربطها وطلباتها، والعملاء، والخصومات، وتنبيهات الهامش، ومفاتيح idempotency ومجموعات المزامنة، وسجلات الدخول والحضور والتسليمات والجداول وأجهزة الموظفين وبيانات ZATCA. لا تغيير في الشاشات.",
      en: "Tenant data protection — Stage E3 (row-level security policies batch 3): row-level security is enabled and forced on 18 tables: aggregator channels, menu map, orders and status pushes, customers, discounts, margin alerts, idempotency keys, sync batches, login attempts, attendance, receipt deliveries, schedules, staff devices and ZATCA credentials. No screen changes.",
    },
    {
      version: "0.810.0",
      ar: "حماية بيانات كل مطعم — المرحلة E2 (سياسات عزل الصفوف للجداول الإدارية والمخزون والوصفات): فُعّل أمان مستوى الصفوف وإلزامه على 34 جدولًا: جداول القائمة والإضافات والإعدادات الإدارية والسجلات والميزانيات، وجداول المخزون والوصفات والموردين. كل سياسة تسمح فقط لصفوف المطعم الحالي، وتُرجع صفرًا بدون سياق مطعم. العروض الأربعة صارت تعمل بصلاحيات المستدعي. لا تغيير في الشاشات.",
      en: "Tenant data protection — Stage E2 (row-level security policies for admin, stock and recipe tables): row-level security is enabled and forced on 34 tables: menu and modifier tables, admin settings and logs, budgets, stock tables, recipes and suppliers. Each policy allows only the current restaurant's rows and returns zero rows without a tenant context. The four reporting views now run with the caller's permissions. No screen changes.",
    },
    {
      version: "0.809.0",
      ar: "حماية بيانات كل مطعم — المرحلة E1 (عمود المطعم في الجداول الستة التابعة): أُضيف عمود restaurant_id إلى جداول بنود قوائم التحقق، وبنود جرد المخزون، وبنود التحويل، ورموز استرجاع MFA، وبنود أوامر الشراء. يُملأ العمود من صف الأب، ثم صار إلزاميًا مع فهرس لكل جدول. عند الإدخال يملأ المشغّل قيمة المطعم من الأب ويرفض أي قيمة مخالفة. عدد الصفوف الفارغة صفر. لا تغيير في الشاشات.",
      en: "Tenant data protection — Stage E1 (tenant column on six child tables): the restaurant_id column is added to checklist items, checklist run items, inventory count items, inventory transfer items, MFA recovery codes and purchase order items. It is backfilled from the parent row, then made NOT NULL with an index on each table. On insert, a trigger fills the restaurant from the parent and rejects a value that does not match. The NULL count is zero. No screen changes.",
    },
    {
      version: "0.808.0",
      ar: "حماية بيانات كل مطعم — المرحلة D3 (مسارات محدودة وصلاحيات الاختبار والإعداد): المسارات القليلة التي تحتاج قراءة عبر كل المطاعم (الدخول وتجديد الرمز، والمسارات العامة، والمهام المجدولة، وفحص الصحة) تستخدم الآن اتصال rman_system من قائمة قصيرة من 12 مسارًا، ثم تكمل عمل كل مطعم على الاتصال العادي داخل سياقه. اختبارات الخدمة تستخدم دور المالك للتحضير فقط، والتطبيق يبقى على rman_app. الإعداد صار بثلاثة روابط: DATABASE_URL للتطبيق وDATABASE_URL_SYSTEM للنظام وDATABASE_URL_MIGRATE للهجرات. ملف طباعة RESTAURANT_ID مطلوب عند وجود أكثر من مطعم. لا تغيير في الشاشات.",
      en: "Tenant data protection — Stage D3 (limited cross-tenant paths, test fixtures and configuration): the few paths that must read across restaurants (login and token refresh, public routes, scheduled jobs and the health check) now use the rman_system pool from a short list of 12 paths, then finish each restaurant's work on the normal pool inside its tenant context. Test fixtures now use the owner role; the app stays on rman_app. Configuration uses three URLs: DATABASE_URL for the app, DATABASE_URL_SYSTEM for the system pool and DATABASE_URL_MIGRATE for migrations. The print agent needs RESTAURANT_ID when more than one restaurant exists. No screen changes.",
    },
    {
      version: "0.807.0",
      ar: "حماية بيانات كل مطعم — المرحلة D2 (سياق المطعم في الاتصال): التطبيق يتصل الآن بدور rman_app المحدود، ويضع معرّف المطعم app.restaurant_id على كل اتصال قبل أول استعلام ثم يمسحه عند الإرجاع. المعرّف يأتي من رمز الدخول الموثّق فقط، وفي المسارات العامة بعد تحديد المطعم من الطاولة أو من مفتاح القناة. اختبار جديد يتحقق من الدور ومن عزل مطعمين متداخلين، والقياس يضيف 0.42 مللي ثانية للمتوسط (الهدف أقل من 1). الواجهات لا تتغير.",
      en: "Tenant data protection — Stage D2 (tenant context in the pool): the API now connects as the limited rman_app role, sets app.restaurant_id on every connection before its first statement, and clears it on release. The id comes only from the verified login token, or in public routes after the restaurant is resolved from the table or the channel key. A new test checks the role and keeps two interleaved tenants apart. The benchmark adds 0.42 ms to the median (target under 1 ms). No screen changes.",
    },
    {
      version: "0.806.0",
      ar: "حماية بيانات كل مطعم — المرحلة D1 (أدوار قاعدة البيانات): هجرة 93 تنشئ دورين. rman_app لتشغيل الواجهة البرمجية؛ ليس مشرفًا عامًا، ولا يتجاوز RLS، ولا يملك جداول. rman_system للمسارات القليلة التي تقرأ عبر المطاعم؛ يتجاوز RLS وليس مشرفًا عامًا. كلمتا السر تأتيان من متغيري البيئة RMAN_APP_PASSWORD وRMAN_SYSTEM_PASSWORD ولا تُكتبان في المستودع. لكل دور قراءة البيانات وكتابتها فقط بلا صلاحيات تعديل المخطط. الهجرة آمنة عند إعادة تشغيلها. لا تغيير في الشاشات.",
      en: "Tenant data protection — Stage D1 (database roles): migration 93 creates two roles. rman_app runs the API; it is not a superuser, cannot bypass RLS, and owns no tables. rman_system is for the few paths that read across tenants; it can bypass RLS and is not a superuser. Passwords come from the environment variables RMAN_APP_PASSWORD and RMAN_SYSTEM_PASSWORD and are never written in the repo. Both roles get data read and write only, with no schema rights. The migration is safe to run more than once. No screen changes.",
    },
    {
      version: "0.805.0",
      ar: "حماية بيانات كل مطعم — المرحلة C3 (فحص تغطية أمان الصفوف RLS - وضع التقرير): اختبار جديد يفحص كل جدول فيه restaurant_id ويتأكد من تفعيل RLS وفرضه. في هذه المرحلة يطبع قائمة الفجوات فقط: 68 جدولًا، 0 مغطى، 68 فجوة. يصبح الاختبار صارمًا في المرحلة 16. لا تغيير في الشاشات.",
      en: "Tenant data protection — Stage C3 (Row-Level Security coverage test, report mode): a new test checks every table that has restaurant_id and requires RLS to be enabled and forced. In this phase it only prints the gap list: 68 tables, 0 covered, 68 gaps. The test becomes strict in Phase 16. No screen changes.",
    },
    {
      version: "0.804.0",
      ar: "حماية بيانات كل مطعم — المرحلة C2 (ماسح تسرب عام): اختبار جديد ينشئ مطعمين A وB ببيانات كاملة، يدخل كمدير B، ويستدعي كل مسار GET بمعرّفات A ويتأكد ألا تظهر بيانات A في الرد. يستدعي كل مسار غير GET بمعرّفات A ويتأكد من الرفض وعدم تغيّر صفوف A. لكل مسار عينة في جدول، والمسار الجديد بلا عينة يفشل الاختبار. لا تغيير في الشاشات.",
      en: "Tenant data protection — Stage C2 (generic leak scanner): a new test seeds two tenants A and B with full data, signs in as B's admin, and calls every GET route with A's ids to check that no A data appears in the response. It calls every non-GET route with A's ids and checks for a refusal and no change to A's rows. Every route has a sample entry, and a new route without one fails the test. No screen changes.",
    },
    {
      version: "0.803.0",
      ar: "حماية بيانات كل مطعم — المرحلة C1 (بوابة تدقيق CI): أمر audit:tenant --pass يفشل عند وجود استعلام غير مقيَّد بدون تبرير، واختبار Jest يشغّل نفس الفحص ويكشف الاستعلام المخالف. الخطوة تعمل في CI قبل الاختبارات. لا تغيير في الشاشات.",
      en: "Tenant data protection — Stage C1 (CI audit gate): audit:tenant --pass fails on an unallowed unscoped statement, and the Jest test runs the same check and catches a probe statement. The CI step runs before the tests. No screen changes.",
    },
    {
      version: "0.802.0",
      ar: "حماية بيانات كل مطعم — التحقق من المرحلة B على قاعدة بيانات حقيقية: هجرة 91 غيّرت مفتاح مخزون الفروع، وهجرة 92 أعادت بناء خمس دوال مخزون بالمفتاح الجديد. أُصلحت ثلاث استعلامات كانت تقرأ عمود restaurant_id غير موجود في جداول الأبناء. هجرة 1–92 تعمل من الصفر، وفحص الاستعلامات 0 غير مقيَّد بدون تبرير، والفحص الآلي نظيف. لا تغيير في الشاشات.",
      en: "Tenant data protection — Stage B verified on a real database: migration 91 changed the branch stock key, and migration 92 rebuilt five stock functions with the new key. Three queries that read a missing restaurant_id column on child tables are fixed. Migrations 1–92 apply from scratch, the query audit has 0 unallowed unscoped statements, and lint is clean. No screen changes.",
    },
    {
      version: "0.801.0",
      ar: "حماية بيانات كل مطعم — المرحلة B3 (الأشخاص والجداول والعام والمزامنة): استعلامات الموظفين والجداول والورديات والتوصيل والوصفات والمخزون والطلبات وMFA صارت تتحقق من restaurant_id. طلبات الزبائن العامة تبقى كما هي. لا تغيير في الشاشات.",
      en: "Tenant data protection — Stage B3 (people, tables, public, sync): staff, tables, shifts, delivery, recipes, inventory, orders and MFA queries now filter on restaurant_id. Public customer self-order and guest status stay the same. No screen changes.",
    },
    {
      version: "0.800.0",
      ar: "حماية بيانات كل مطعم — مراجعة المرحلة B2 (الكتالوج والمخزون والتقارير): كل استعلامات المخزون المضافة تُقيَّد الآن بـ restaurant_id، وحذف الصنف يتحقق من بنود الوصفات داخل نفس المطعم. فحص الاستعلامات الثابت مرّ: 768 استعلامًا، 0 غير مقيَّد بدون تبرير. لا تغيير في الشاشات.",
      en: "Tenant data protection — Stage B2 review (catalog, stock, reports): every updated inventory query now filters on restaurant_id, and item deletion checks recipe lines inside the same restaurant. The static audit passes: 768 statements, 0 unscoped without a reason. No screen changes.",
    },
    {
      version: "0.799.0",
      ar: "حماية بيانات كل مطعم — المرحلة B3 (الأشخاص والجداول والعام والمزامنة): updateTheme وshiftOrders مقيّدان الآن بـ restaurant_id؛ production-units settings كانت مقيدة مسبقًا. بقية استعلامات REVIEW محفوظة بحراسة الموارد parent.",
      en: "Tenant data protection — Stage B3 (people, tables, public, sync): updateTheme and shiftOrders now check restaurant_id; production-unit settings were already scoped. Remaining REVIEW queries are guarded by scoped parent rows.",
    },
    {
      version: "0.798.0",
      ar: "حماية بيانات كل مطعم — المرحلة B2 (الكتالوج والمخزون والتقارير): استعلامات createLot وconsumeLotsFifo وrecordMovement تتحقق الآن من restaurant_id (أعمدة inventory_items/stock/lots). لوحة التحكم والتقارير ومتصدري aggregators كانت مقيدة مسبقًا.",
      en: "Tenant data protection — Stage B2 (catalog, stock, reports): createLot, consumeLotsFifo and recordMovement now filter on restaurant_id (inventory_items/stock/lots). Dashboard, reports, aggregators and suppliers were already scoped.",
    },
    {
      version: "0.797.0",
      ar: "حماية بيانات كل مطعم — المرحلة B1 (الهوية والطلبات): كل استعلام MFA وحالات الطلب وإلغاء البند وقفل الطلب ودفعات الطلب وفواتير ZATCA ووظائف الطباعة صار يتحقق من مطعم المستخدم (restaurant_id) before أي قراءة أو كتابة. لا تغيير في الشاشات.",
      en: "Tenant data protection — Stage B1 (identity and orders): every MFA, order status, line cancel, order lock, payment, ZATCA invoice and print-job query now checks the user's restaurant (restaurant_id) before any read or write. No screen changes.",
    },
    {
      version: "0.796.0",
      ar: "حماية بيانات كل مطعم — المرحلة A (الأدلة): فحص كامل لـ 79 كائنًا (75 جدولًا + 4 عروض) في docs/tenant-inventory.md؛ فحص ساكن لـ 769 استعلام SQL (583 مُقيَّد، 176 للمراجعة، 10 غير مقيَّد مع تبرير) في tenant-audit-report.md؛ فحص 284 مسارًا (7 عامة، 74 تقرأ معرّفًا من العميل) في docs/tenant-surfaces.md. الخط القاعدي: 1596 اختبارًا، 1589 تمر، 7 تفشل (pos-availability في بيئة الاختبار). لا تغيير في الشاشات.",
      en: "Tenant data protection — Stage A (evidence): full audit of 79 live objects (75 tables + 4 views) in docs/tenant-inventory.md; static audit of 769 SQL statements (583 scoped, 176 review, 10 unscoped with justification) in tenant-audit-report.md; audit of 284 routes (7 public, 74 reading a client id) in docs/tenant-surfaces.md. Baseline: 1596 tests, 1589 pass, 7 fail (pos-availability in the test harness). No screen changes.",
    },
    {
      version: "0.795.0",
      ar: "حماية بيانات كل مطعم: بدأنا فحصًا كاملًا لكل استعلام وكل مسار في الخادم، لنتأكد أن مطعمًا واحدًا لا يرى بيانات مطعم آخر. الخطة في plan-tenant-isolation.md. لا تغيير في الشاشات.",
      en: "Tenant data protection: we started a full audit of every server query and route, to make sure one restaurant never sees another's data. The plan is in plan-tenant-isolation.md. No screen changes.",
    },
    {
      version: "0.794.0",
      ar: "إعدادات طلبات التطبيقات: شاشة في إعدادات التشغيل ينشئ منها المدير قناة لكل تطبيق توصيل، ويرى مفتاحها مرة واحدة، ويوقفها أو يجدده، ويحدد رابط الحالة، ويربط رمز كل صنف عندهم بصنف من القائمة.",
      en: "Delivery app settings: a screen in operating settings where a manager creates one channel per delivery app, sees its key once, pauses or renews it, sets the status URL, and maps each partner item code to a menu item.",
    },
    {
      version: "0.793.0",
      ar: "طلبات التطبيقات: هنقرستيشن وجاهز وطلبات ترسل طلبها إلى نقطة واحدة بمفتاح للقناة. يُربط كل رمز صنف عندهم بصنف من قائمتك، والطلب يدخل كطلب توصيل عادي، ثم يذهب كل تغيير في حالته إلى رابطهم. الطلب المكرر بنفس الرقم لا يُنشئ فاتورة ثانية.",
      en: "Aggregator orders: HungerStation, Jahez and Talabat send orders to one endpoint with a channel key. Each partner item code maps to one of your menu items, the order enters as a normal delivery order, and every status change goes to their webhook. A repeated partner order id never makes a second bill.",
    },
    {
      version: "0.792.0",
      ar: "كل الفروع في شاشة واحدة: بطاقة جديدة في لوحة التحكم تعرض لكل فرع عدد الطلبات والإيراد وتكلفة المواد والربح الإجمالي والمصروفات والربح الصافي والهامش وعدد الطاولات المتأخرة، مع سطر إجمالي ومفتاح لاختيار فرع واحد.",
      en: "All branches on one screen: a new dashboard card shows each branch's orders, revenue, material cost, gross profit, expenses, net profit, margin and late tables, with a total line and a branch switch.",
    },
    {
      version: "0.791.0",
      ar: "الموردون وأسعارهم: صفحة المخزون فيها الآن دفتر موردين (اسم وهاتف)، ويُربط كل صنف بمورده. عند استلام أمر شراء يُسجل سعر ذلك المورد للصنف في جدول أسعار، فتظهر الزيادة مع التاريخ.",
      en: "Suppliers and prices: the inventory page now has a supplier book (name and phone), and each material is linked to its supplier. Receiving a purchase order records that supplier's price for the item in a price table, so a rise shows with its date.",
    },
    {
      version: "0.790.0",
      ar: "تنبيهات المدير: فحص دوري يجمع الطلبات المتأخرة في المطبخ وطلبات الخدمة المفتوحة وفرق الصندوق عند إغلاق الوردية ونقص المخزون والهوامش تحت المستهدف، ويرسل بريدًا واحدًا لكل نوع. في صفحة إعدادات البريد تختار كل نوع، ومدة الانتظار قبل تكرار التنبيه، وزر «فحص التنبيهات الآن».",
      en: "Manager alerts: a periodic sweep collects late kitchen tickets, open table calls, cash short at a shift close, low stock and margins under target, and sends one email per kind. The mail settings page has a switch per kind, the cooldown before a repeat, and a Check alerts now button.",
    },
    {
      version: "0.789.0",
      ar: "من الحجز إلى الطلب: زر «إجلاس وفتح الطلب» في صفحة الحجوزات يفتح طلبًا فارغًا على طاولة الحجز ويحوّل الطاولة إلى مشغولة، ثم يفتح الكاشير على نفس الطاولة. الحجز الذي لم يصل صاحبه بعد مهلة السماح (20 دقيقة افتراضيًا وتُضبط في إعدادات المطعم) يصبح «لم يحضر» تلقائيًا.",
      en: "Reservation to order: a Seat and open order button on the reservations page opens an empty order on the booked table, marks the table busy and takes the till to that table. A booking whose guest is late past the grace time (20 minutes by default, set in the restaurant settings) becomes no-show by itself.",
    },
    {
      version: "0.788.0",
      ar: "زمن التحضير المتوقع: يحسب النظام متوسط زمن تحضير كل صنف من آخر 30 يومًا، ويعرض «حوالي 12 دقيقة» في شاشة المطبخ وعلى سطر الطلب في الكاشير وفي صفحة الطلب بالـ QR. الصنف الذي لم يُحضّر بعد لا يعرض زمنًا.",
      en: "Prep-time estimate: the system averages each item's kitchen time over the last 30 days and shows \"about 12 minutes\" on the KDS ticket, on the POS order line and on the QR order page. An item with no cooked history shows no time.",
    },
    {
      version: "0.787.0",
      ar: "حماية هامش الربح: في صفحة القائمة تكتب لكل صنف الهامش الذي يجب أن يبقى. النظام يحسب الهامش الحقيقي من تكلفة الوصفة بسعر آخر شراء، ويعرض تنبيهًا إذا نزل تحت المستهدف مع سعر مقترح. الفحص يعمل بعد تغيير السعر أو استلام أمر شراء، أو بزر «فحص الهوامش»، ولكل تنبيه زر «تم».",
      en: "Margin guardrails: on the menu page you set the margin each item must keep. The system computes the real margin from the recipe cost at the last purchase price and shows an alert when it falls under the target, with a suggested price. The check runs after a price change or a purchase receipt, by the Check margins button, and each alert has a Done button.",
    },
    {
      version: "0.786.0",
      ar: "تكلفة العمل في تقرير الأرباح: ساعات الورديات المغلقة مضروبة في أجر الساعة، إما أجر ساعة مباشر للموظف أو راتبه الشهري مقسومًا على ساعات العمل في الشهر. تظهر التكلفة ونسبتها من الإيراد وعدد الساعات في بطاقة الأرباح، ومقارنتها بالميزانية.",
      en: "Labour cost in the profit report: the hours of the closed shifts times the hourly pay, either an hourly rate on the person or the monthly salary over the paid hours per month. The card shows the cost, its share of sales, the worked hours, and the budget comparison.",
    },
    {
      version: "0.785.0",
      ar: "تقرير الأرباح لفترة: بطاقة الأرباح في لوحة التحكم صار لها اختيار الفترة (يوم، 7 أيام، الشهر). تعرض جدول اليوم بيوم ومقارنة مع الميزانية الشهرية، والفرق بالسالب أو الموجب. وصار فيه زر تنزيل PDF بجانب CSV.",
      en: "Profit and loss over a period: the profit card on the dashboard now has a period choice (day, 7 days, this month). It shows a day-by-day table and a comparison with the monthly budget, with the difference up or down. A PDF download button sits next to the CSV one.",
    },
    {
      version: "0.784.0",
      ar: "فارق المخزون: بطاقة جديدة في صفحة المخزون. تختار فترة جرد (بداية ونهاية) وفرعًا، فتعرض لكل خامة الكمية المفترضة من الوصفات والكمية الفعلية من ورقتَي الجرد، والفرق وقيمته بالريال. الخامة التي لا جرد لها في أحد الطرفين تظهر «بلا جرد» ولا تُحسب صفرًا. الزر ينزّل CSV.",
      en: "Stock variance: a new card on the inventory page. Pick a counted period (start and end) and a branch, and it shows for each material the quantity the recipes expect, the quantity the two count sheets show, and the gap with its value. A material with no count at one end shows as not measured and is never counted as zero. A button downloads the CSV.",
    },
    {
      version: "0.783.0",
      ar: "حجز الطاولات وطلبات الخدمة: صفحة جديدة يفتحها الكاشير والنادل. تسجّل حجزًا باسم الضيف وجواله وعدد الأشخاص ووقت الحجز وطاولة اختيارية، ثم تؤكد الحجز أو تكمل الجلسة أو تسجله لم يحضر أو تلغيه. وفيها أيضًا طلبات الخدمة من الطاولة (نادل، فاتورة، ماء، مساعدة) مع زر «تم» لكل طلب، ولا يُسجَّل الطلب نفسه مرتين ما دام مفتوحًا. لا تذكيرات ولا إشعارات.",
      en: "Table reservations and service requests: a new page for the cashier and the waiter. You record a booking with the guest name, phone, party size, time and an optional table, then confirm it, complete the visit, mark a no show or cancel it. It also holds the service requests from a table (waiter, bill, water, help) with a Done button for each, and the same request is never saved twice while it is open. There are no reminders and no messages.",
    },
    {
      version: "0.782.9",
      ar: "تقرير الأرباح اليومي: لوحة التحكم فيها بطاقة جديدة تختار منها يومًا فتعرض إيراد اليوم، وتكلفة المواد من الوصفات مع سعر الشراء في دفعات المخزون، ومصروفات اليوم. لكل مصروف بند (كهرباء أو رواتب أو إيجار أو غيرها) ومبلغ وملاحظة وفرع اختياري، ويظهر الربح الإجمالي والصافي مباشرة. لا يُحفظ أي رقم محسوب؛ التقرير يُحسب من الطلبات والوصفات والدفعات والمصروفات عند كل عرض.",
      en: "Daily profit and loss: the dashboard has a new card where you pick a day and see the sales of that day, the material cost from the recipes at the purchase price in the stock lots, and the expenses of the day. Each expense has a category (electricity, salaries, rent and more), an amount, a note and an optional branch, and the gross and net profit show at once. No calculated figure is stored; the report is rebuilt from orders, recipes, lots and expenses each time it is shown.",
    },
    {
      version: "0.782.8",
      ar: "الكورس على الأصناف: كل صنف منيو صار له كورس (مثل مقبلات أو أطباق رئيسية) وترتيب للكورس، يضبطهما المدير من صفحة المنيو. شاشة الكاشير وشاشة المطبخ صار فيهما شريط كورسات يختار منه الموظف كورسًا واحدًا فيظهر ما يخصه فقط، ويبقى الترتيب داخل القائمة حسب ترتيب الكورس. الكورس تصنيف للعرض فقط؛ لا يطلق شيئًا تلقائيًا.",
      en: "A course on menu items: every menu item now has a course (such as starters or mains) and a course order, set by a manager on the menu page. The cashier screen and the kitchen screen have a course bar that shows one course at a time, and the menu inside stays ordered by the course order. A course is a display label only; it starts nothing by itself.",
    },
    {
      version: "0.782.7",
      ar: "حد التأخر صار إعدادًا لكل فرع: بطاقة الفروع في لوحة التحكم فيها نموذج يختار منه المدير الفرع ويكتب حد التأخر بالدقائق (5 إلى 180)، والخادم يرفض أي رقم خارج هذا المدى. وشاشة الكاشير تحدّث قائمة الطاولات كل 30 ثانية وعند الرجوع إلى التبويب، فتتحول الطاولة إلى الأحمر أثناء وقوف الكاشير أمامها.",
      en: "The late limit is now a per-branch setting: the branches card on the dashboard has a form where a manager picks the branch and types the late limit in minutes (5 to 180), and the server rejects any number outside that range. The cashier screen refreshes the table list every 30 seconds and when the tab comes back, so a table turns red while the cashier stands in front of it.",
    },
    {
      version: "0.782.6",
      ar: "زمن التحضير لكل بند وتلوين الطاولة المتأخرة: عند انتقال البند إلى «جاهز» يحفظ الخادم زمن تحضيره بالثواني من وقت بدء التحضير، ويمسحه إذا رجع البند للمطبخ. وقائمة الطاولات صارت تلوّن بالأحمر الطاولة التي انتظرت أقدم فاتورة مفتوحة عليها أكثر من الحد (إعداد الفرع، وإلا حد تنبيهات المطعم)، مع عدد الدقائق على الزر.",
      en: "Prep time per line and a late table colour: when a line turns ready the server stores its prep time in seconds from the moment prep started, and clears it if the line goes back to the kitchen. The table list now colours red any table whose oldest open bill waited longer than the limit (the branch setting, else the restaurant alert limit), with the minutes on the button.",
    },
    {
      version: "0.782.5",
      ar: "قوائم الافتتاح والإغلاق صارت مربوطة بالوردية: المدير يضيف بنودًا إلزامية أو اختيارية في صفحة إعدادات التشغيل، وكل وردية تأخذ نسخة منها عند الفتح، ويعلّمها الكاشير من شاشة الوردية. والخادم يرفض إغلاق الوردية إذا بقي بند إلزامي غير معلَّم، ويقرأ بنود التشغيل نفسها فلا يوقف الإغلاق بندٌ أُضيف للقالب بعد بدء الوردية. وأضفنا تنبيه تأخير مستقلًّا لكل وحدة إنتاج.",
      en: "Opening and closing checklists are tied to the shift: a manager adds mandatory or optional lines on the operations settings page, each shift takes a copy of them when it opens, and the cashier ticks them on the shift page. The server refuses to close a shift while a mandatory line is unticked, and it reads the run's own lines, so a line added to the template after the shift started does not stop the close. Each production unit also has its own delay warning now.",
    },
    {
      version: "0.782.4",
      ar: "خط واحد في كل الشاشات وأحجام موحدة في شاشة المطبخ: الموقع كان يطلب خط IBM Plex Sans Arabic وهو غير مستضاف على السيرفر، فكانت بعض الصفحات تظهر بخط Cairo وبعضها بخط Tahoma الافتراضي. حذفنا الاسم غير المستضاف من كل الصفحات ومن فاتورة A4، فصار Cairo هو الخط في كل مكان. وفي شاشة المطبخ صارت أزرار البنود وأزرار المحطات والشرائح والأسطر تستخدم أحجام الخط نفسها المستخدمة في بقية الصفحات، وأزرار البنود صارت أطول وأسهل في اللمس.",
      en: "One font on every screen and one set of text sizes on the kitchen screen: the app asked for IBM Plex Sans Arabic, which is not hosted here, so some pages showed Cairo and others fell back to the default Tahoma. The unhosted name is now gone from every page and from the A4 invoice, so Cairo is the font everywhere. On the kitchen screen the item buttons, station buttons, chips and lines now use the same text sizes as the rest of the app, and the item buttons are taller and easier to tap.",
    },
    {
      version: "0.782.3",
      ar: "اختبارات تصدير PDF صارت تمر كلها: اختبار تقرير الاسترجاع واختبار كرت الوصفة يحتاجان تشغيل Jest بعلَم وحدات ES في Node، وهو ما يوفره الأمر `npm test`. وإذا شُغّل Jest مباشرة بلا هذا العلَم يفشل تحميل مكتبة الخطوط. أضفنا ملاحظة في إعدادات Jest تمنع هذا الالتباس.",
      en: "All PDF export tests pass: the recall report test and the recipe card test need Jest to run with Node's ES module flag, which the `npm test` command sets. A direct Jest run without the flag fails to load the font library, so the Jest config now says to use `npm test`.",
    },
    {
      version: "0.782.2",
      ar: "إصلاح ثلاثة اختبارات قديمة كانت تفشل بصمت: اختبار دورات المخزون صار يحسب تواريخ الانتهاء من تاريخ اليوم بدل تاريخ ثابت، فلا ينكسر بعد مرور الأيام. واختبارا تحويل وحدة التكلفة والوصفات الفرعية صارا يختاران تصنيفًا من مطعم المدير نفسه، فلا يفشل الإنشاء بسبب تصنيف من مطعم آخر في قاعدة الاختبار.",
      en: "Three old failing tests are fixed: the inventory lots test now takes its expiry dates from today instead of a fixed date, so it cannot break as days pass, and the unit-cost and sub-recipe tests pick a category from the manager's own restaurant, so item creation no longer fails on a category that belongs to another restaurant in the test database.",
    },
    {
      version: "0.781.0",
      ar: "تحسينات المطبخ والتقارير دفعة واحدة: كرت المطبخ يعرض الإضافات وملاحظة البند، عدّاد على كل محطة وإجمالي اليوم لكل صنف، تنبيه صوتي عند وصول طلب جديد بزر لإسكاته، وتقرير جديد للاسترجاع حسب السبب والوحدة والطاهي مع نسبة إعادة التحضير مقابل الهدر. والتقارير صارت تقارن بالفترة السابقة، وتعرض الطلبات بالساعة وأنواع الطلبات وسرعة كل طاهٍ، وتُصدَّر PDF بخط عربي. الاسترجاع دون اتصال يحفظ نطاقه وسببه، وتقارير المطبخ تُجدول بالبريد.",
      en: "Kitchen and reports improvements in one release: the ticket shows modifiers and the line note, each station has an open-line counter and the board shows all-day totals per dish, a new-order beep with a mute button, and a recall report by reason, unit and chef with the remade-to-waste ratio. Reports now compare with the previous period, show orders by hour, order types and each chef's speed, and export Arabic PDF. An offline recall keeps its scope and reason, and kitchen reports can be scheduled by email.",
    },
    {
      version: "0.780.8",
      ar: "أسباب الإلغاء صار لها نوع: إلغاء أو استرجاع أو الاثنان. المدير يضيف من صفحة إدارة المنيو سبب استرجاع لا يظهر في نافذة الإلغاء، ويغيّر نوع أي سبب قديم. وسبب الاسترجاع صار إلزاميًا للطلب كله أيضًا وليس للبنود فقط، فلا يرجع طلب للمطبخ بلا سبب في السجل.",
      en: "Cancel reasons now have a type: cancel, recall or both. A manager adds a recall-only reason on the menu admin page and it stays out of the cancel dialog, and can change the type of an old reason. A recall now needs a reason for the whole ticket too, not only for chosen lines, so no ticket goes back to the kitchen without a reason in the log.",
    },
    {
      version: "0.780.7",
      ar: "استرجاع الطلب كاملًا أو بنودًا محددة: عند الضغط على «استرجاع» في شاشة المطبخ يختار الشيف الطلب كله أو بنودًا بمربعات اختيار، مع سبب من قائمة أسباب الاسترجاع (إلزامي للجزئي). البنود المختارة ترجع إلى قيد التحضير، والطلب يظهر للمطبخ مع شارة «استرجاع جزئي».",
      en: "Recall a whole ticket or chosen lines: on the kitchen screen, Recall now asks for the whole order or selected lines with checkboxes, plus a reason from the recall reasons list (required for a partial recall). The chosen lines go back to preparing, and the ticket shows a partial recall badge.",
    },
    {
      version: "0.780.6",
      ar: "اختبار آلي لتصدير تقرير الإلغاءات: يتحقق من أعمدة CSV (grouping,name,lines,qty,value) ومن صفوف السبب والوحدة والموظف، فلا ينكسر التصدير بصمت.",
      en: "An automated test for the cancellations CSV export: it checks the columns (grouping,name,lines,qty,value) and the reason, unit and staff rows, so the export cannot break silently.",
    },
    {
      version: "0.780.5",
      ar: "تنزيل تقرير الإلغاءات: زر CSV في قسم الإلغاءات يصدّر التجميع حسب السبب والوحدة والموظف من `/api/reports/export` بنفس فلتر الفترة والفرع.",
      en: "Download the cancellations report: a CSV button in the cancellations section exports the grouping by reason, unit and staff from `/api/reports/export`, with the same period and branch filters.",
    },
    {
      version: "0.780.4",
      ar: "تقرير الإلغاءات: قسم جديد في صفحة التقارير يجمع البنود الملغاة حسب السبب ووحدة الإنتاج والموظف الذي ألغاها، بالإجمالي والكمية والقيمة، ويلتزم بفلتر الفترة والفرع.",
      en: "A cancellations report: a new section on the reports page groups cancelled lines by reason, production unit and the staff member who cancelled them, with the count, quantity and value, and follows the period and branch filters.",
    },
    {
      version: "0.780.3",
      ar: "أسباب الإلغاء: قائمة واحدة لكل مطعم (العميل غيّر رأيه، نفدت الكمية، خطأ مطبخ...) يختار منها الشيف عند إلغاء بند بدل نص حر، فيصلح التقرير للمقارنة. سبب مثل «مشكلة جودة» يحتاج مديرًا والخادم يرفضه من غيره، والمدير يضيف الأسباب ويوقفها من شاشة إدارة المنيو.",
      en: "Cancel reasons: one list per restaurant (customer changed their mind, out of stock, kitchen mistake...) that the chef picks when cancelling a line instead of free text, so the report can compare. A reason such as a quality problem needs a manager and the server refuses it for other roles; the manager adds and disables reasons on the menu admin page.",
    },
    {
      version: "0.780.2",
      ar: "الطلب المحفوظ غير المدفوع صار يعرض الخصم التلقائي والإجمالي النهائي قبل الدفع: الكاشير يفتح طلبًا محفوظًا فيرى الخصم مباشرة، وتُسعَّر بنوده المحفوظة مع البنود التي يضيفها الآن.",
      en: "A saved unpaid order now shows the automatic discount and the final total before payment: the cashier opens a stored order and sees the discount at once, priced over its stored lines and any lines added now.",
    },
    {
      version: "0.780.1",
      ar: "الخصم التلقائي يظهر في ملخص الطلب قبل الدفع: الكاشير يرى الخصم والإجمالي النهائي بمجرد إضافة الأصناف، من نفس الحساب الذي يُطبَّق فعليًا عند الدفع.",
      en: "An automatic promotion now shows in the order summary before payment: the cashier sees the discount and the final total as soon as the items are added, from the same calculation that is charged at payment.",
    },
    {
      version: "0.780.0",
      ar: "شاشة العروض: صفحة واحدة ينشئ منها المدير ساعة سعيدة أو «اشترِ واحصل» أو كومبو أو خصمًا تلقائيًا، بالفترة الزمنية والحد الأدنى وسقف الخصم وحد الاستخدام. الكومبو خصم على الطلب كله عند وجود الصنف المحدد، والعرض التلقائي يُحسب في الكاشير عند الدفع. قائمة العروض صارت ترجع كل حقول العرض، والخادم يرفض عرضًا ناقصًا لا يمكن حسابه.",
      en: "A promotions screen: one page where a manager builds a happy hour, buy-one-get-one, combo or automatic discount, with its window, minimum order, discount cap and usage limit. A combo is a discount on the whole order when the chosen item is present, and an automatic promotion is priced by the POS at checkout. The promotions list now returns every promotion field, and the server rejects an incomplete promotion it could never price.",
    },
    {
      version: "0.779.1",
      ar: "إصلاح مسح بيانات الديمو وحذف الطلبات: سجل حالات البند كان يمنع الحذف المتسلسل من بنود الطلب، وتقسيم الفاتورة المدفوع كان يمنع حذف الدفعة. صار المسح يحذف التقسيمات قبل الدفعات، ويرفع حماية السجل داخل معاملته فقط (`rman.allow_log_purge`)؛ تبقى السجلات غير قابلة للتعديل أو الحذف من أي مسار آخر.",
      en: "Fixed the demo wipe and order delete: the line-status log blocked the cascade from order items, and a paid split blocked its payment delete. The wipe now drops splits before payments and lifts the log guard inside its own transaction only (`rman.allow_log_purge`); elsewhere the logs stay impossible to update or delete.",
    },
    {
      version: "0.779.0",
      ar: "جاهزية لكل بند على حدة ولكل وحدة إنتاج: لكل بند زر وشارة حالة، وعدّاد «جاهز ٢ من ٣» على كرت الطلب، وزر «تم الكل» للوحدة. إلغاء بند منفصل عن إلغاء الطلب: الطلب يبقى بحالته، والشيف يختار عند إلغاء بند بعد التأكيد بين إرجاع المواد للمخزون كاملة أو جزئية أو احتسابها هدرًا أو ترك المخزون كما هو. الإجمالي يستثني البنود الملغاة، وتقرير أداء المطبخ يقيس زمن كل بند وكل وحدة.",
      en: "Readiness per line and per production unit: each line has its own status, button and chip, the card shows a ready counter and an all-ready button for the unit. Cancelling a line is separate from cancelling the order: after the order is confirmed the chef chooses to return all or part of the materials, count them as waste, or leave stock unchanged. The bill excludes cancelled lines, and the kitchen performance report measures each line and unit.",
    },
    {
      version: "0.778.0",
      ar: "وحدات الإنتاج: لكل وحدة (مطبخ ساخن، بار، حلويات...) طابعتها وشاشتها، والتوجيه يتبع وحدة الصنف ثم وحدة تصنيفه ثم الوحدة الافتراضية للفرع، والوحدة تُثبَّت على بند الطلب وقت إنشائه. تذكرة طباعة لكل وحدة فيها بنودها فقط، والبنود المضافة تُطبع بعلامة ADDITION، والطباعة التلقائية مُعطَّلة افتراضيًا وتُشغَّل من شاشة الإدارة. شاشة المطبخ لها زر لكل وحدة وتُخفي وحدة الكاشير. وإصلاح معاملات MFA لتعمل على اتصال واحد.",
      en: "Production units: each unit (hot kitchen, bar, desserts...) has its own printer and screen. Routing follows the item's unit, then its category's unit, then the branch default, and the unit is frozen on the order line at creation. One kitchen ticket per unit with only its lines, added lines print marked ADDITION, and automatic printing stays off until enabled in the admin screen. The kitchen screen has one button per unit and hides the cashier unit. Also fixes MFA transactions to use one connection.",
    },
    {
      version: "0.777.129",
      ar: "الريسبي: ربط الوصفة بصنف البيع لخصم المخزون من الوصفة، هندسة القائمة من المبيعات الفعلية، خطة الشراء من الوصفات والمبيعات، سجل تكلفة يومي، تقرير الهدر الفعلي مقابل المتوقع، وتطبيق السعر المقترح على الوصفة والصنف مع سجل التغيير.",
      en: "Recipes: link a recipe to a POS menu item so sales deduct stock from the recipe, menu engineering from real sales, purchase plan from recipes and sales, daily cost history, actual vs expected waste report, and apply the suggested price to the recipe and menu item with a change log.",
    },
    {
      version: "0.777.128",
      ar: "نموذج الوصفة على الجوال: صفوف المكوّنات والتحضيرات والتغليف تظهر كبطاقات متراصة بدل الجدول القابل للتمرير الأفقي، مع تسمية لكل حقل وزر حذف ظاهر داخل البطاقة.",
      en: "Recipe form on mobile: ingredient, prep and packaging rows show as stacked cards instead of a horizontally scrolling table, with a label per field and a visible remove button inside each card.",
    },
    {
      version: "0.777.127",
      ar: "صفحة الريسبي: عرض رمز العملة في حقول النموذج حسب إعدادات المطعم بدل EGP الثابتة، وإظهار تسميات الأعمدة على الجوال، وتحسين توزيع بطاقات الملخص على سطح المكتب والجوال.",
      en: "Recipes page: show the currency code from restaurant settings in form labels instead of hardcoded EGP, add column labels to mobile rows, and improve the KPI card layout on desktop and mobile.",
    },
    {
      version: "0.777.126",
      ar: "المرحلة 28: إعادة بناء صفحة الريسبي وتكلفة الأطباق: جدول recipes منفصل وتصنيفات recipe_categories، نموذج سطري بحساب حي للسعر المثالي والمقترح، حصص بالعدد/الوزن/الحجم، تحضير أساسي بتكلفة 100 g/ml، هدر، تغليف وتكاليف إضافية، 7 أعمدة وصف قابل للتوسّع وبطاقات KPI وتنبيهات، 13 ترتيبًا وفلاتر، استيراد CSV/Excel بمعاينة، وإدارة التصنيفات، وحالة paused.",
      en: "Stage 28: rebuild the Recipes page: separate recipes table and recipe_categories, inline form with live ideal and suggested price, count/weight/volume portions, basic prep cost per 100 g/ml, waste, packaging and extras, 7-column table with expandable rows, KPI cards and alerts, 13 sorts and filters, CSV/Excel import with preview, category management, and paused status.",
    },
    {
      version: "0.777.125",
      ar: "إصلاح دعم العربية في تصدير PDF للوصفة بخط Amiri، مع اختبار عربي، وعدّ صفوف الاستيراد الفاشلة في نتيجة الحفظ، وربط فلاتر الوصفات والخامات بالتحميل.",
      en: "Arabic support in recipe PDF export with the Amiri font and an Arabic test, import commit counts validation-failed rows, and recipe and material filter controls now reload the list.",
    },
    {
      version: "0.777.124",
      ar: "المرحلة 27: إكمال فجوات الخامات والوصفات: تصدير PDF للوصفة، عرض البطاقات والصفوف القابلة للتوسّع مع رسم أعمدة، فلاتر التصنيف والمكوّن مع أعداد لكل خيار، نوافذ للنماذج، حركات الخامة وروابط الوصفات من جدول الخامات، ومسارات /api/inventory/materials مع استيراد من الخادم.",
      en: "Stage 27: close raw materials and recipes gaps: recipe PDF export, cards view and expandable rows with a bar chart, category and ingredient filters with per-option counts, modal forms, material حركات and recipe links from the materials table, /api/inventory/materials aliases and server-side import.",
    },
    {
      version: "0.777.123",
      ar: "المرحلة 26: زر المشتريات في صفحة الخامات يفتح قسم أوامر الشراء في صفحة المخزون، ومنع إيقاف (suspended) الخامة إذا كان لها رصيد أو مستخدمة في وصفة.",
      en: "Stage 26: the purchases button on the materials page opens the purchase orders section in inventory, and suspending an item is blocked when it has stock or is used in a recipe.",
    },
    {
      version: "0.777.122",
      ar: "المرحلة 25: تحسين صفحة الخامات للجوال ولوحة المفاتيح وقارئات الشاشة: بطاقات KPI وعناوين الترتيب تعمل بلوحة المفاتيح، وقوائم الخيارات تدعم Esc وaria، وإضافة صفحة الخامات إلى فحص الجوال.",
      en: "Stage 25: mobile, keyboard and screen reader polish for the materials page: KPI cards and sort headers work from the keyboard, action menus support Esc and aria, and the materials page is in the phone layout check.",
    },
    {
      version: "0.777.121",
      ar: "المرحلة 24: خطة الشراء في صفحة الخامات متصلة بنقطة الاقتراحات مع أيام التغطية والتكلفة التقديرية وإنشاء مسودة أوامر الشراء.",
      en: "Stage 24: purchase plan panel in the materials page wired to the suggestions endpoint, with cover days, estimated cost and draft purchase order creation.",
    },
    {
      version: "0.777.120",
      ar: "المرحلة 23: منع تغيير وحدة الاستخدام أو معامل التحويل (أو وحدة الشراء) عند وجود رصيد للخامة.",
      en: "Stage 23: block changing the usage unit, conversion factor or purchase unit when the item has stock.",
    },
    {
      version: "0.777.119",
      ar: "المرحلة 22: تنبيه فشل الطابعة في KDS يظهر من جديد عند تغير عدد الفشل أو تجاوز الانتظار دقيقتين.",
      en: "Stage 22: KDS printer failure warning returns when the failure count or the long-wait state changes.",
    },
    {
      version: "0.777.118",
      ar: "المرحلة 21: تنسيق العملة في الواجهة (رمز/كود العملة from الإعدادات) و Phase 6: حقل حجم العبوة (pack_size) مع تحقق can/carton.",
      en: "Stage 21: currency formatting in the UI (currency code from settings) and Phase 6: pack_size field with can/carton validation.",
    },
    {
      version: "0.777.117",
      ar: "المرحلة 20: استيراد CSV/Excel للخامات with قالب ومعاينة.",
      en: "Stage 20: materials CSV/Excel import with template and preview.",
    },
    {
      version: "0.777.116",
      ar: "المرحلة 19: كثافة زيت الخضار L→g (0.921) with علامة تقريبي.",
      en: "Stage 19: vegetable oil L-to-g density (0.921) with approximate flag.",
    },
    {
      version: "0.777.115",
      ar: "المرحلة 18: إعدادات العملة (endpoint + محدد) with افتراضي SAR.",
      en: "Stage 18: currency settings (endpoint + selector) with SAR default.",
    },
    {
      version: "0.777.114",
      ar: "المرحلة 17: PAR خيار A (الحد الأدنى للمخزون فقط)؛ العملة افتراضياً SAR with قراءة من قاعدة البيانات.",
      en: "Stage 17: PAR option A (minimum stock level only); currency defaults to SAR read from the database.",
    },
    {
      version: "0.777.112",
      ar: "المرحلة 16: اختبارات focused للتحققات and تقرير الهدر؛ تنظيف dead code and i18n.",
      en: "Stage 16: focused tests for validations and waste report; dead-code and i18n cleanup.",
    },
    {
      version: "0.777.111",
      ar: "المرحلة 15: Phase 6: تقرير الهدر (endpoint)، and polish (mobile scroll, accessibility).",
      en: "Stage 15: Phase 6: waste report endpoint and polish (mobile scroll, accessibility).",
    },
    {
      version: "0.777.110",
      ar: "المرحلة 14: تحققات Phase 5: أسماء/SKU مكررة، حظر أرشفة/إيقاف عند استخدام في وصفة نشطة، and yield 1–100.",
      en: "Stage 14: Phase 5 validations: duplicate names/SKUs, block archive/suspend when used in active recipe, yield 1–100.",
    },
    {
      version: "0.777.109",
      ar: "المرحلة 13: إعادة تصميم صفحة الوصفات (فلاتر، إضافة/تعديل/أرشفة، تفكيك تكلفة، أهداف، سعر مقترح).",
      en: "Stage 13: recipes page redesign (filters, add/edit/archive, cost breakdown, targets, suggested price).",
    },
    {
      version: "0.777.108",
      ar: "المرحلة 12: إصلاح UI.esc في materials.js، تحقق end-to-end لـ KPI/فلاتر/إضافة/تعديل/أرشفة، وإضافة مفاتيح i18n.",
      en: "Stage 12: fix UI.esc in materials.js, end-to-end check of KPI/filters/add/edit/archive, and i18n keys.",
    },
    {
      version: "0.777.107",
      ar: "المرحلة 11: إصلاح scoping التصنيفات وكود ميت في backend للوصفات؛ واجهة إدارة الخامات (KPI، فلاتر، إضافة/تعديل/أرشفة).",
      en: "Stage 11: recipe category scoping and dead-code cleanup; raw-materials management UI (KPI, filters, add/edit/archive).",
    },
    {
      version: "0.777.106",
      ar: "المرحلة 10: APIs تكلفة الوصفات: إنشاء/تعديل/أرشفة، تفكيك التكلفة (طعام/تغليف/هدر/إضافي)، Food Cost% و Total Cost%، سعر بيع مقترح وهامش، والأهداف.",
      en: "Stage 10: recipe costing APIs: create/edit/archive, cost breakdown (food/pack/waste/extra), Food Cost% and Total Cost%, suggested price and margin, and targets.",
    },
    {
      version: "0.777.105",
      ar: "المرحلة 9: إدارة الخامات (البيانات + APIs): categories، فلاتر/ترتيب، KPI، تحديث العناصر المؤرشفة، وتحسين تنبيه طباعة KDS (قابل للإغلاق + تفاصيل).",
      en: "Stage 9: raw-materials management (data model + APIs): categories, filters/sort, KPI, updating archived items, and improved KDS print warning (dismissible + details).",
    },
    {
      ar: "المرحلة 8: اقتراحات الشراء من الاستهلاك والرصيد وأوامر الشراء المفتوحة مع إنشاء مسودات أوامر الشراء، واسترداد الطباعة للمهام الفاشلة والمتوقفة وإعادة المحاولة مرة واحدة.",
      en: "Stage 8: purchase suggestions from usage, stock and open purchase orders with draft order creation, plus print recovery for failed and stuck jobs and one-click retry.",
    },
    {
      version: "0.777.95",
      ar: "المرحلة 7: تصفية سجل التدقيق بالبحث النصي والدور ونطاق التاريخ اليومي، وتقرير زمن الخدمة (SLA) لزمن التجهيز والتقديم ونسبة الالتزام بالهدف.",
      en: "Stage 7: audit log filters with text search, role and full-day date range, plus a service-time (SLA) report for preparation and serving time and target compliance.",
    },
    {
      version: "0.777.94",
      ar: "المرحلة 6: عرض حالة المزامنة في شاشة المطبخ مع الإجراءات المرفوضة، وإمكانية إعادة المحاولة أو الحذف لكل إجراء.",
      en: "Stage 6: show the sync state on the kitchen screen with rejected actions, and let each action be retried or deleted.",
    },
    {
      version: "0.777.93",
      ar: "المرحلة 5: إعادة تشغيل أحداث الطلبات بعد انقطاع الاتصال، ودعم العمل دون اتصال لعمليات نقاط البيع وشاشة المطبخ عبر طابور محلي مع إعادة المحاولة عند عودة الشبكة.",
      en: "Stage 5: replay order events after reconnection, and offline support for POS and KDS operations through a local queue that retries when the network returns.",
    },
    {
      version: "0.777.92",
      ar: "المرحلة 4: اختبار دخان من البداية إلى النهاية (طلب، قفل، دفع، تدقيق) وفحص اكتمال قائمة migrations.",
      en: "Stage 4: end-to-end smoke test (order, lock, payment, audit) and migration list completeness check.",
    },
    {
      version: "0.777.91",
      ar: "قفل تذاكر شاشة المطبخ: إمكانية قفل/إلغاء قفل التذكرة، عرض من قفلها، تعطيل الإجراءات للمستخدمين الآخرين، وفحص الصلاحية.",
      en: "KDS ticket locking: lock and unlock a ticket, show who locked it, disable actions for other users, and enforce ownership.",
    },
    {
      version: "0.777.90",
      ar: "المرحلة 2: تحديثات موجّهة لبطاقات شاشة المطبخ، استرجاع بعد انقطاع الاتصال، تغطية تدقيق أوسع، تنبيهات نقص المخزون عند التأكيد، وفحص إصدار الطلب لمنع تعارض الطهاة.",
      en: "Stage 2: targeted KDS ticket updates, reconnect recovery, broader audit coverage, low-stock alerts on confirmation, and order version checks for multi-chef safety.",
    },
    {
      version: "0.777.89",
      ar: "شاشة المطبخ: نافذة تأكيد قبل الاسترجاع مع سبب اختياري للطلبات المقدَّمة، رسالة نجاح وتمييز الطلب المسترجَع في قيد التحضير، منع الضغط المزدوج، رسائل خطأ محددة (مدفوع/مدفوع جزئياً/ملغى/تغيّر على جهاز آخر)، وإخفاء زر الاسترجاع للطلبات المدفوعة.",
      en: "Kitchen screen: a confirmation dialog before a recall with an optional reason for served orders, a success message and a Recalled mark on the ticket in preparing, double-click protection, specific error messages (paid, partly paid, cancelled, changed on another device), and no Recall button for paid orders.",
    },
    {
      version: "0.777.88",
      ar: "شاشة المطبخ تعرض رسالة عند فشل تغيير حالة الطلب، والترحيل 57 يسمح بمصدر kds_recall في سجل الحالات.",
      en: "The kitchen screen shows a message when a status change fails, and migration 57 allows the kds_recall source in the status log.",
    },
    {
      version: "0.777.87",
      ar: "إصلاح زر الاسترجاع في شاشة المطبخ: كان تحديث الحالة يفشل لأن قيمة المصدر غير مسموحة في سجل الحالات.",
      en: "Fix the Recall button on the kitchen screen: the status update failed because the log source value was not allowed.",
    },
    {
      version: "0.777.86",
      ar: "اختبار وظيفي يتأكد أن الطلب المؤكد (الذي خُصم مخزونه عند التأكيد) لا يُخصم مخزونه مرة ثانية عند الدفع.",
      en: "A functional test confirms that a confirmed order, whose stock was deducted on confirmation, is not deducted again when it is paid.",
    },
    {
      version: "0.777.85",
      ar: "اختبار وظيفي يتأكد أن إعادة إرسال الدفع نفسه أو دفع الطلب على دفعتين لا يخصم المخزون مرتين.",
      en: "A functional test confirms that resending the same payment or paying an order in two parts does not deduct stock twice.",
    },
    {
      version: "0.777.84",
      ar: "اختبار وظيفي يتأكد أن الدفع يخصم الكمية من رصيد فرع الطلب فقط، ولا يمس رصيد الفروع الأخرى.",
      en: "A functional test confirms that a payment deducts the quantity from the order branch stock only, and leaves other branches untouched.",
    },
    {
      version: "0.777.83",
      ar: "المخزون (المرحلة 3): واجهة جديدة للخامة المشتركة وأرصدة كل فرع مع تعديل الحد الأدنى لكل فرع، الفرع إلزامي في الحركة والهدر، التحويل من نموذج الحركة، وأوراق جرد تُرحّل فروقها فوراً.",
      en: "Inventory (phase 3): a new screen for shared items and per-branch stock with a minimum per branch, a required branch for حركات and waste, transfers from the movement form, and count sheets that post differences immediately.",
    },
    {
      version: "0.777.82",
      ar: "المخزون (المرحلة 2): الخادم يستخدم رصيد كل فرع، الفرع إلزامي في الحركة والهدر، ونوع الحركة يحدد اتجاهها، مع أوراق جرد وترحيل الفروق فوراً وتحويل بحركتين. وأُصلح ترحيل 56 الذي كان يوقف التشغيل بسبب حركات قديمة.",
      en: "Inventory (phase 2): the server uses per-branch stock, حركات and waste require a branch, the movement type sets the direction, plus count sheets that post differences immediately and two-movement transfers. Migration 56 no longer stops startup on old حركات.",
    },
    {
      version: "0.777.81",
      ar: "تنظيم المخزون (المرحلة 1): رصيد الخامة لكل فرع، حركات مربوطة بالفرع، رصيد افتتاحي مرة واحدة لكل فرع، وأوراق جرد.",
      en: "Inventory structure (phase 1): stock per branch for each item, branch-tagged حركات, one opening balance per branch, and count sheets.",
    },
    {
      version: "0.777.78",
      ar: "التيك أواي والتوصيل يبقيان على الشاشة بعد الإرسال، مع شريط «بانتظار الدفع» لفتح أي طلب ودفعه.",
      en: "Takeaway and delivery tickets stay on screen after sending, with a \"waiting for payment\" strip to reopen and pay any order.",
    },
    {
      version: "0.777.76",
      ar: "إصلاح إنشاء طلبات التيك أواي والتوصيل: كان الخادم يرفض الطلب بلا طاولة.",
      en: "Takeaway and delivery orders can be created again: the server no longer rejects an order with no table.",
    },
    {
      version: "0.777.75",
      ar: "أزرار نوع الطلب 44 بكسل، وخط النص الصغير أكبر قليلاً على شاشة اللمس.",
      en: "Order-type buttons are 44px tall, and small text is a little larger on touch screens.",
    },
    {
      version: "0.777.74",
      ar: "صيغة تاريخ واحدة وثابتة: يوم/شهر/سنة ووقت 24 ساعة، بلا انقلاب على الشاشة.",
      en: "One fixed date format: day/month/year and a 24-hour time, with no flipped order.",
    },
    {
      version: "0.777.73",
      ar: "تواريخ الأخطاء تظهر باتجاه ثابت: «قبل 12 دقيقة» ثم التاريخ والوقت.",
      en: "Error times read in a fixed direction: the relative time, then the exact date.",
    },
    {
      version: "0.777.72",
      ar: "وقت «آخر تحديث» في لوحة التحكم صار 24 ساعة وبنفس تنسيق بقية الشاشات.",
      en: "The dashboard \"last update\" time now uses 24 hours and the same format as every other screen.",
    },
    {
      version: "0.777.71",
      ar: "قائمة الأخطاء تبقى مفتوحة عند تحديث البطاقة كل 30 ثانية.",
      en: "The error list stays open when the card refreshes every 30 seconds.",
    },
    {
      version: "0.777.70",
      ar: "صحة تشغيل أوضح: الأخطاء المتكررة في سطر واحد بعدّاد، فلتر زمني، وأوقات عربية موحّدة.",
      en: "Clearer operations health: repeated errors in one row with a count, a time filter, and one date format.",
    },
    {
      version: "0.777.69",
      ar: "زر «عرض الأخطاء المعالجة» يعرض وقت المعالجة واسم من عالجها.",
      en: "A handled-errors button shows the close time and who closed it.",
    },
    {
      version: "0.777.68",
      ar: "تنظيف جدول الأخطاء: المعالج يُحذف بعد 14 يوماً، وسقف 500 خطأ لكل مطعم.",
      en: "Error table cleanup: a handled row leaves after 14 days; 500 rows per restaurant.",
    },
    {
      version: "0.777.67",
      ar: "حفظ الأخطاء وعرض تفاصيلها داخل بطاقة صحة التشغيل.",
      en: "Errors are stored, and their details open inside operations health.",
    },
    {
      version: "0.777.66",
      ar: "مبدّل نوع الطلب في الكاشير: محلي أو تيك أواي أو توصيل.",
      en: "Order type switch in the till: dine-in, takeaway or delivery.",
    },
  ];

  function uiLang() {
    try {
      if (window.RManI18n && window.RManI18n.getLang) return window.RManI18n.getLang();
    } catch (err) {
      /* fall through to the document language */
    }
    const lang = document.documentElement.lang;
    return lang === "en" || lang === "ur" ? lang : "ar";
  }

  // Clear language picker. Native names stay readable in every language.
  // Built by i18n.js so every page uses the same open-menu / pick-option flow.
  function langPicker(className) {
    const picker = document.createElement("div");
    picker.className = "lang-picker " + className;
    picker.setAttribute("data-lang-picker", "");
    if (window.RManI18n && window.RManI18n.buildLangPicker) {
      window.RManI18n.buildLangPicker(picker);
    }
    return picker;
  }

  // Built by hand: Intl adds right-to-left marks inside an Arabic sentence and
  // the day and month then swap on screen. One fixed order avoids that: day,
  // month, year, then a 24-hour time.
  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function dateParts(value) {
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function formatDateTime(value) {
    const date = dateParts(value);
    if (!date) return "";
    return (
      `${pad2(date.getDate())}/${pad2(date.getMonth() + 1)}/${date.getFullYear()}` +
      ` ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
    );
  }

  function formatTime(value) {
    const date = dateParts(value);
    if (!date) return "";
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  }

  function relativeTime(value) {
    if (!value) return "";
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    const seconds = Math.round((date.getTime() - Date.now()) / 1000);
    const steps = [
      ["year", 31536000],
      ["month", 2592000],
      ["day", 86400],
      ["hour", 3600],
      ["minute", 60],
      ["second", 1],
    ];
    const step = steps.find((entry) => Math.abs(seconds) >= entry[1]) || steps[steps.length - 1];
    const lang = uiLang();
    const locale = lang === "en" ? "en" : lang === "ur" ? "ur" : "ar-u-nu-latn";
    try {
      return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(
        Math.round(seconds / step[1]),
        step[0]
      );
    } catch (err) {
      return formatDateTime(date);
    }
  }

  function toast(message, type, action) {
    if (!message || !document.body) return null;
    let stack = document.getElementById("rmanToastStack");
    if (!stack) {
      stack = document.createElement("div");
      stack.id = "rmanToastStack";
      stack.className = "toast-stack";
      stack.setAttribute("role", "status");
      stack.setAttribute("aria-live", "polite");
      document.body.appendChild(stack);
    }
    const item = document.createElement("div");
    item.className = "toast toast-" + (type === "success" ? "success" : type === "info" ? "info" : "error");
    const text = document.createElement("span");
    text.className = "toast-text";
    text.textContent = String(message);
    item.appendChild(text);
    if (action && action.label) {
      const actionBtn = document.createElement("button");
      actionBtn.type = "button";
      actionBtn.className = "toast-action";
      actionBtn.textContent = action.label;
      actionBtn.addEventListener("click", () => {
        item.remove();
        if (typeof action.onClick === "function") action.onClick();
      });
      item.appendChild(actionBtn);
    }
    const close = document.createElement("button");
    close.type = "button";
    close.className = "toast-close";
    close.setAttribute("aria-label", t("toast_close"));
    close.textContent = "×";
    close.addEventListener("click", () => item.remove());
    item.appendChild(close);
    stack.appendChild(item);
    setTimeout(() => item.remove(), action ? 9000 : 4000);
    return item;
  }

  // Small dialog for the release notes. It reuses the shared modal styles.
  function openChangelog() {
    let backdrop = document.getElementById("rmanChangelogBackdrop");
    let dialog = document.getElementById("rmanChangelog");
    if (!backdrop || !dialog) {
      backdrop = document.createElement("div");
      backdrop.id = "rmanChangelogBackdrop";
      backdrop.className = "rman-modal-backdrop";
      dialog = document.createElement("div");
      dialog.id = "rmanChangelog";
      dialog.className = "rman-modal";
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");
      dialog.setAttribute("aria-labelledby", "rmanChangelogTitle");
      dialog.innerHTML =
        '<div class="rman-modal-head">' +
        '<h2 id="rmanChangelogTitle" class="rman-modal-title"></h2>' +
        '<button type="button" class="rman-modal-close" aria-label="Close">×</button>' +
        "</div>" +
        '<div class="rman-modal-body" id="rmanChangelogBody"></div>';
      const close = () => {
        backdrop.classList.remove("open");
        dialog.classList.remove("open");
        document.body.style.overflow = "";
      };
      backdrop.addEventListener("click", close);
      dialog.querySelector(".rman-modal-close").addEventListener("click", close);
      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") close();
      });
      document.body.append(backdrop, dialog);
    }
    const lang = uiLang();
    dialog.querySelector(".rman-modal-title").textContent = t("whats_new_title");
    const body = dialog.querySelector(".rman-modal-body");
    body.innerHTML = CHANGELOG.map((entry) => {
      const entryVersion = entry.version || APP_VERSION;
      const text = entry[lang] || entry.ar || entry.en || "";
      return `<div class="changelog-item">
          <span class="changelog-version">${entryVersion ? `v${escapeHtml(entryVersion)}` : ""}</span>
          <p>${escapeHtml(text)}</p>
        </div>`;
    }).join("");
    backdrop.classList.add("open");
    dialog.classList.add("open");
    document.body.style.overflow = "hidden";
    const closeBtn = dialog.querySelector(".rman-modal-close");
    if (closeBtn) closeBtn.focus();
  }

  window.RManUI = { formatDateTime, formatTime, relativeTime, toast, openChangelog, CHANGELOG };

  async function loadVersion() {
    try {
      const res = await fetch("/api/version");
      if (!res.ok) return;
      const data = await res.json();
      if (!data.version) return;
      APP_VERSION = String(data.version);
      document.querySelectorAll(".rman-version").forEach((el) => {
        el.textContent = `v${APP_VERSION}`;
        el.title = `RMan Beam v${APP_VERSION}`;
      });
    } catch (err) {
      /* the nav still works when the version call fails */
    }
  }

  async function logout() {
    const token = getToken();
    const refreshToken = localStorage.getItem("refresh_token");
    try {
      await fetch("/api/auth/logout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(refreshToken ? { refresh_token: refreshToken } : {}),
      });
    } catch (err) {
      // Logout is best-effort; always clear the local session.
    }
    clearSession();
    if (window.RManSync) {
      try { window.RManSync.resetSync(); } catch (e) { /* ignore */ }
    }
    location.href = "/login.html";
  }

  function render(root, user) {
    const role = user.role;
    const home = roleHome(role) || "/login.html";
    const links = NAV_LINKS.filter((link) => link.roles.includes(role));
    const currentKey = pageKey(location.pathname);

    // Accessibility: skip link + landmark role.
    if (!document.getElementById("rmanSkipLink")) {
      const skip = document.createElement("a");
      skip.id = "rmanSkipLink";
      skip.href = "#main-content";
      skip.textContent = t("skip");
      skip.setAttribute("data-i18n", "skip");
      // Kept 1px and clipped, not off-screen: a `left:-9999px` link made every
      // page ~10000px wide (in RTL the negative side is the scrollable one), so
      // phone users had to drag sideways to find the content.
      const hideSkip = () => {
        skip.style.width = "1px";
        skip.style.height = "1px";
        skip.style.clipPath = "inset(50%)";
        skip.style.overflow = "hidden";
      };
      skip.style.cssText = "position:absolute;inset-block-start:0;inset-inline-start:0;padding:8px;background:#111;color:#fff;z-index:10000;white-space:nowrap";
      hideSkip();
      skip.addEventListener("focus", () => {
        skip.style.width = "auto";
        skip.style.height = "auto";
        skip.style.clipPath = "none";
        skip.style.overflow = "visible";
      });
      skip.addEventListener("blur", hideSkip);
      skip.addEventListener("click", (e) => {
        const target = document.getElementById("main-content");
        if (target) {
          e.preventDefault();
          target.setAttribute("tabindex", "-1");
          target.focus();
        }
      });
      document.body.insertBefore(skip, document.body.firstChild);
    }
    root.setAttribute("role", "navigation");
    root.setAttribute("aria-label", t("main_nav_aria"));
    root.setAttribute("data-i18n-attr", "aria-label:main_nav_aria");

    // One navigation shell for every page: a sidebar on desktop and a drawer
    // on smaller screens. POS, KDS, table QR and print follow the same menu.
    document.documentElement.classList.remove("rman-fullscreen");
    document.documentElement.classList.add("rman-has-sidebar");

    let backdrop = document.getElementById("rmanNavBackdrop");
    if (!backdrop) {
      backdrop = document.createElement("div");
      backdrop.id = "rmanNavBackdrop";
      backdrop.className = "rman-nav-backdrop";
      document.body.appendChild(backdrop);
    }
    const setOpen = (open) => {
      root.classList.toggle("is-open", open);
      backdrop.classList.toggle("open", open);
      document.body.classList.toggle("rman-nav-open", open);
      const btn = root.querySelector(".rman-menu-toggle");
      if (btn) btn.setAttribute("aria-expanded", open ? "true" : "false");
    };
    backdrop.addEventListener("click", () => setOpen(false));
    if (!window.__rmanNavEscBound) {
      window.__rmanNavEscBound = true;
      document.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") return;
        const nav = document.querySelector(".rman-nav.is-open");
        if (!nav) return;
        nav.classList.remove("is-open");
        const b = document.getElementById("rmanNavBackdrop");
        if (b) b.classList.remove("open");
        document.body.classList.remove("rman-nav-open");
        const btn = nav.querySelector(".rman-menu-toggle");
        if (btn) btn.setAttribute("aria-expanded", "false");
      });
    }

    const keepOpen = root.classList.contains("is-open");
    root.innerHTML = "";
    root.className = keepOpen ? "rman-nav is-open" : "rman-nav";

    const head = document.createElement("div");
    head.className = "rman-nav-head";

    const brand = document.createElement("a");
    brand.href = home;
    brand.className = "rman-brand";
    brand.textContent = t("brand");
    brand.setAttribute("data-i18n", "brand");
    head.appendChild(brand);

    // Version stays a sibling, so changing the language does not erase it.
    const version = document.createElement("span");
    version.className = "rman-version";
    version.textContent = APP_VERSION ? `v${APP_VERSION}` : "";
    version.title = APP_VERSION ? `RMan Beam v${APP_VERSION}` : "RMan Beam";
    head.appendChild(version);

    const changelogBtn = document.createElement("button");
    changelogBtn.type = "button";
    changelogBtn.className = "rman-changelog";
    changelogBtn.textContent = t("whats_new");
    changelogBtn.setAttribute("data-i18n", "whats_new");
    changelogBtn.addEventListener("click", openChangelog);
    head.appendChild(changelogBtn);

    // Language picker that stays visible on small screens, where the full
    // nav (and its footer picker) is collapsed into the menu drawer.
    const langMobile = langPicker("rman-lang-toggle-mobile");
    head.appendChild(langMobile);

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "rman-menu-toggle";
    toggle.setAttribute("aria-expanded", root.classList.contains("is-open") ? "true" : "false");
    toggle.setAttribute("aria-label", t("main_nav_toggle"));
    toggle.setAttribute("data-i18n-attr", "aria-label:main_nav_toggle");
    const toggleIcon = document.createElement("span");
    toggleIcon.setAttribute("aria-hidden", "true");
    toggleIcon.innerHTML =
      '<svg width="18" height="12" viewBox="0 0 18 12" fill="currentColor" aria-hidden="true"><rect width="18" height="2" rx="1"/><rect y="5" width="18" height="2" rx="1"/><rect y="10" width="18" height="2" rx="1"/></svg>';
    const toggleText = document.createElement("span");
    toggleText.setAttribute("data-i18n", "main_nav_toggle");
    toggleText.textContent = t("main_nav_toggle");
    toggle.append(toggleIcon, toggleText);
    toggle.addEventListener("click", () => setOpen(!root.classList.contains("is-open")));
    head.appendChild(toggle);
    root.appendChild(head);

    const linksBox = document.createElement("div");
    linksBox.className = "rman-nav-links";
    NAV_GROUPS.forEach((group) => {
      const groupLinks = links.filter((link) => link.group === group.id);
      if (groupLinks.length === 0) return;
      const groupBox = document.createElement("div");
      groupBox.className = "rman-nav-group";
      groupBox.dataset.group = group.id;
      const label = document.createElement("span");
      label.className = "rman-nav-group-label";
      label.textContent = t(group.i18nKey);
      label.setAttribute("data-i18n", group.i18nKey);
      groupBox.appendChild(label);
      const list = document.createElement("div");
      list.className = "rman-nav-group-links";
      groupLinks.forEach((link) => {
        const a = document.createElement("a");
        a.href = link.href;
        a.textContent = t(link.i18nKey || link.label);
        if (link.i18nKey) a.setAttribute("data-i18n", link.i18nKey);
        if (pageKey(link.href) === currentKey) a.classList.add("active");
        list.appendChild(a);
      });
      groupBox.appendChild(list);
      linksBox.appendChild(groupBox);
    });
    root.appendChild(linksBox);

    const footer = document.createElement("div");
    footer.className = "rman-nav-footer";

    const userRow = document.createElement("div");
    userRow.className = "rman-nav-user-row";
    const userEl = document.createElement("span");
    userEl.className = "rman-user";
    userEl.append(
      document.createTextNode(t("greeting", { name: user.name || user.phone || "" }))
    );
    const chip = document.createElement("span");
    chip.className = "rman-role";
    chip.textContent = roleLabel(role);
    userEl.appendChild(chip);
    userRow.appendChild(userEl);
    footer.appendChild(userRow);

    const actions = document.createElement("div");
    actions.className = "rman-nav-actions";

    // Theme switch: dark is the default, this button turns the light theme on.
    const themeBtn = document.createElement("button");
    themeBtn.type = "button";
    themeBtn.className = "rman-logout rman-theme";
    themeBtn.setAttribute("data-theme-toggle", "");
    actions.appendChild(themeBtn);
    if (window.RManTheme) window.RManTheme.wire();

    const langFooter = langPicker("rman-lang-footer");
    actions.appendChild(langFooter);

    const logoutBtn = document.createElement("button");
    logoutBtn.type = "button";
    logoutBtn.className = "rman-logout";
    logoutBtn.textContent = t("nav_logout");
    logoutBtn.setAttribute("data-i18n", "nav_logout");
    logoutBtn.addEventListener("click", logout);
    actions.appendChild(logoutBtn);

    footer.appendChild(actions);
    root.appendChild(footer);
  }

  async function init() {
    const root = document.getElementById("appNav");
    const token = getToken();
    const tokenUser = token ? decodeToken(token) : null;
    if (!tokenUser) {
      goToLogin();
      return;
    }

    // Guard first, synchronously, so a forbidden page never renders.
    if (!guardPage(tokenUser.role)) return;

    // localStorage only supplies the display name; refresh it when missing or
    // when it belongs to a different role (stale session).
    let user = getStoredUser();
    if (!user || !user.role || user.role !== tokenUser.role) {
      try {
        user = await fetchMe(token);
        localStorage.setItem("user", JSON.stringify(user));
      } catch (err) {
        goToLogin();
        return;
      }
    }

    if (user && user.restaurant && user.restaurant.currency && window.RManI18n && window.RManI18n.setCurrency) {
      window.RManI18n.setCurrency(user.restaurant.currency);
    }

    // A saved per-user theme wins when this device has no local choice yet.
    if (user.theme && !localStorage.getItem("rman-theme")) {
      localStorage.setItem("rman-theme", user.theme === "light" ? "light" : "dark");
      document.documentElement.dataset.theme = user.theme === "light" ? "light" : "dark";
    }

    if (root) {
      injectStyles();
      render(root, user);
    }
    loadVersion();
    if (window.RManI18n && window.RManI18n.applyLanguage) {
      window.RManI18n.applyLanguage(
        window.RManI18n.getLang ? window.RManI18n.getLang() : undefined
      );
    }
    // Redraw the menu after a language change so the greeting and role chip
    // are translated too, and the drawer stays open.
    if (window.RManI18n && window.RManI18n.onChange) {
      window.RManI18n.onChange(() => {
        const navRoot = document.getElementById("appNav");
        if (navRoot) render(navRoot, user);
      });
    }
  }

  init();
})();
