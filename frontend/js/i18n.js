"use strict";

/* RMan bilingual (Arabic/English) UI switching.
 *
 * Pages keep their Arabic source text; elements that should be translated
 * carry a `data-i18n="key"` attribute and are rewritten by applyLanguage().
 * Attributes can be translated with `data-i18n-attr="placeholder:key,title:key2"`.
 * The chosen language is persisted in localStorage under "rman-lang" and a
 * `rman:langchange` event is dispatched so pages can re-render dynamic lists.
 */
const LANG_KEY = "rman-lang";

const DICT = {
  ar: {
    brand: "RMan",
    nav_dashboard: "لوحة التحكم",
    nav_pos: "نقاط البيع",
    nav_kds: "المطبخ",
    nav_driver: "السائق",
    nav_menu: "إدارة المنيو",
    nav_smtp: "إعدادات SMTP",
    smtp_title: "إعدادات SMTP — RMan",
    smtp_heading: "إعدادات SMTP (البريد المجدول)",
    smtp_enabled: "مفعّل",
    smtp_host: "المضيف (Host)",
    smtp_port: "المنفذ (Port)",
    smtp_secure: "اتصال آمن (TLS)",
    smtp_secure_starttls: "STARTTLS / غير آمن",
    smtp_user: "اسم المستخدم",
    smtp_password_hint: "اتركه فارغاً للإبقاء على القيمة المخزنة.",
    smtp_password_stored: "كلمة مرور مخزنة. اترك الحقل فارغاً للإبقاء عليها.",
    smtp_from: "عنوان المرسل (From)",
    smtp_test: "اختبار اتصال",
    smtp_footer:
      "الإرسال المجدول (scheduled email) مُفعّل الآن عبر /api/settings/email-schedules. هذه الصفحة تضبط بيانات الاعتماد.",
    smtp_load_fail: "تعذر تحميل الإعدادات",
    smtp_save_fail: "فشل الحفظ",
    smtp_saved: "تم حفظ الإعدادات",
    smtp_test_unavailable: "اختبار الاتصال غير مُفعّل بعد (M13).",
    nav_logout: "تسجيل الخروج",
    lang_toggle: "English",
    skip: "تخطي إلى المحتوى",
    main_nav_aria: "التنقل الرئيسي",
    greeting: "مرحباً، {name}",
    role_admin: "مدير النظام",
    role_manager: "مدير",
    role_cashier: "كاشير",
    role_waiter: "نادل",
    role_chef: "شيف",
    role_driver: "سائق",
    loading: "جارٍ التحميل...",
    no_data: "لا توجد بيانات",
    refresh: "تحديث",
    save: "حفظ",
    delete: "حذف",
    activate: "تفعيل",
    deactivate: "تعطيل",
    active: "نشط",
    inactive: "معطّل",
    currency: "ريال",
    table_none: "بدون طاولة",
    conn_error: "تعذر الاتصال بالخادم",
    self_order_title: "طلب ذاتي — Self Order",
    loading_menu: "جارٍ تحميل القائمة...",
    table_label: "طاولة: {id}",
    menu_load_fail: "تعذر تحميل القائمة.",
    sending_order: "جارٍ إرسال الطلب...",
    order_received: "تم استلام طلبك",
    order_number: "رقم الطلب: {id}",
    preparing_soon: "سيتم تحضيره قريباً.",
    submit_order: "إرسال الطلب",
    cart_line: "{name} × {qty} = {total}",
    order_send_fail: "فشل إرسال الطلب: {error}",

    status_pending: "في انتظار التأكيد",
    status_confirmed: "مؤكد",
    status_preparing: "قيد التحضير",
    status_ready: "جاهز",
    status_served: "تم التقديم",
    status_paid: "مدفوع",
    status_out_for_delivery: "في الطريق",
    status_delivered: "تم التسليم",
    status_failed: "فشل التوصيل",
    status_cancelled: "ملغي",
    status_unpaid: "غير مدفوع",
    status_partial: "مدفوع جزئياً",
    status_partially_refunded: "مرتجع جزئياً",
    status_refunded: "مرتجع",

    pay_cash: "نقد",
    pay_card: "شبكة",
    pay_credit_card: "بطاقة",
    pay_transfer: "تحويل",
    pay_mada: "مدى",
    pay_wallet: "محفظة",

    login_title: "تسجيل الدخول — RMan",
    login_heading: "تسجيل الدخول",
    phone_label: "رقم الجوال",
    phone_placeholder: "050... Required",
    password_label: "كلمة المرور",
    password_placeholder: "Admin@1234 Required",
    login_btn: "دخول",
    demo_heading: "بيانات تجريبية (تطوير محلي فقط — عندما RUN_SEED=true):",
    demo_phone: "الجوال: 0501111111 / 0502222222",
    demo_password: "كلمة المرور: Admin@1234",
    demo_note: "في الإنتاج استخدم الحساب المُنشأ عبر scripts/create-admin.js",
    login_failed: "فشل الدخول",

    pos_title: "نظام نقاط البيع — RMan",
    tables_heading: "اختر طاولة",
    tables_empty: "لا توجد طاولات",
    menu_heading: "القائمة",
    current_order: "الطلب الحالي",
    subtotal: "المجموع الفرعي",
    discount: "الخصم",
    tax: "الضريبة",
    grand_total: "الإجمالي",
    pay_btn: "إكمال الدفع",
    branch_select: "اختر فرعاً",
    branch_none: "لا توجد فروع متاحة — تواصل مع المدير",
    table_option: "طاولة {number} — {capacity} مقاعد",
    sold_out_line: "{name} — نفدت",
    price_line: "{name} — {price} ريال",
    line_total: "{name} × {qty} = {total} ريال",
    remove: "حذف",
    pos_load_tables_fail: "فشل تحميل الطاولات: {error}",
    pos_load_menu_fail: "فشل تحميل القائمة: {error}",
    pos_sold_out_add: "{name} نفد — لا يمكن إضافته.",
    queue_full: "قائمة الطلبات غير المتصلة ممتلئة — أعد الاتصال وزامن قبل بيع جديد.",
    pos_select_first: "اختر طاولة وأضف أصنافاً قبل الدفع.",
    branch_required: "اختر الفرع قبل إكمال الدفع.",
    branch_switch_warn: "تغيير الفرع سيلغي الطلب الحالي. متابعة؟",
    offline_saved: "أنت غير متصل — تم حفظ الطلب للمزامنة لاحقاً.",
    create_order_fail: "فشل إنشاء الطلب: {error}",
    unexpected_response: "استجابة غير متوقعة من الخادم (لا يوجد معرّف طلب).",
    conn_saved: "فشل الاتصال — تم حفظ الطلب للمزامنة لاحقاً.",
    pay_fail: "فشل تسجيل الدفع: {error}",
    table_update_fail: "تم الدفع، لكن فشل تحديث حالة الطاولة: {error}",
    paid_ok: "تم الدفع بنجاح.",
    print_a4_btn: "طباعة إيصال A4",
    print_window_blocked: "تعذر فتح نافذة الطباعة — اسمح بالنوافذ المنبثقة.",
    print_invoice_missing: "لا توجد فاتورة للطباعة.",
    print_invoice_fail: "فشل جلب الفاتورة: {error}",
    sold_out_now: "{name} نفد الآن — أزله من الطلب قبل الدفع.",
    stranded_sales:
      "تحذير: {count} عملية بيع غير متصلة رُفضت من الخادم ولم تُسجّل — راجعها قبل إغلاق الوردية.",

    dash_title: "لوحة التحكم — RMan",
    last_update: "آخر تحديث:",
    metric_total_orders: "إجمالي الطلبات",
    metric_revenue: "الإيرادات الإجمالية",
    metric_open_shifts: "الوردات المفتوحة",
    metric_low_stock: "تنبيهات نقص المخزون",
    reports_heading: "التقارير",
    period_label: "الفترة",
    period_today: "اليوم",
    period_week: "آخر 7 أيام",
    period_month: "هذا الشهر",
    report_revenue: "إيراد الفترة",
    report_orders: "عدد الطلبات",
    report_avg: "متوسط الطلب",
    report_new_customers: "عملاء جدد",
    report_profit: "هامش الربح الإجمالي",
    top_items: "أفضل الأصناف مبيعاً",
    payment_breakdown: "توزيع طرق الدفع",
    daily_sales: "المبيعات اليومية",
    report_range: "من {from} إلى {to}",
    no_sales: "لا توجد مبيعات",
    no_payments: "لا توجد مدفوعات",
    low_stock_heading: "تنبيهات نقص المخزون",
    no_alerts: "لا توجد تنبيهات",
    low_stock_line: "{name}: {stock} {unit} (الحد الأدنى: {min})",
    active_shifts_heading: "الوردات النشطة",
    no_shifts: "لا توجد وردات",
    shift_line: "وردية {id} - {name} {role}",
    shift_cash_line: "الافتتاحية: {opening} | المحصلة: {counted} | الفرق: {difference}",
    recent_orders_heading: "أخر الطلبات",
    no_orders: "لا توجد طلبات",
    order_line: "طلب #{id} - طاولة {table} - الحالة: {status} - الدفع: {payment}",
    order_total: "الإجمالي: {total}",

    staff_heading: "الموظفون",
    staff_name: "الاسم",
    staff_phone: "الجوال",
    staff_role: "الدور",
    staff_password: "كلمة المرور",
    staff_pin: "رمز PIN (6 أرقام)",
    staff_salary: "الراتب الشهري",
    staff_branch: "الفرع",
    branch_unassigned: "بدون فرع",
    all_branches: "كل الفروع",
    staff_branch_updated: "تم تحديث فرع الموظف",
    staff_branch_fail: "فشل تحديث فرع الموظف",
    staff_add: "إضافة موظف",
    staff_empty: "لا يوجد موظفون",
    schedule_heading: "جدول الورديات",
    schedule_staff: "الموظف",
    schedule_date: "التاريخ",
    schedule_from: "من",
    schedule_to: "إلى",
    schedule_add: "إضافة وردية",
    schedule_empty: "لا توجد ورديات مجدولة",
    payroll_heading: "الرواتب",
    payroll_month: "الشهر",
    payroll_show: "عرض الرواتب",
    payroll_empty: "لا توجد بيانات رواتب",
    payroll_line: "{days} يوم — {hours} ساعة",
    enter_password_or_pin: "أدخل كلمة مرور أو رمز PIN",
    add_staff_fail: "فشل إضافة الموظف",
    staff_added: "تمت إضافة الموظف",
    add_schedule_fail: "فشل إضافة الوردية",
    schedule_added: "تمت إضافة الوردية",
    confirm_deactivate: "تعطيل هذا الموظف؟",
    deactivate_fail: "فشل تعطيل الموظف",
    staff_deactivated: "تم تعطيل الموظف",
    confirm_delete_schedule: "حذف هذه الوردية؟",
    delete_schedule_fail: "فشل حذف الوردية",
    schedule_deleted: "تم حذف الوردية",

    branches_heading: "الفروع",
    branch_name: "اسم الفرع",
    branch_create: "فرع جديد",
    by_branch_report: "تقرير حسب الفرع",
    branch_empty: "لا توجد فروع",
    branch_add_fail: "فشل إضافة الفرع",
    branch_update_fail: "فشل تحديث الفرع",
    by_branch_line: "{orders} طلب — {revenue}",
    print_alert: "تنبيه طباعة: {failed} مهمة فاشلة و{queued} في الانتظار",

    kds_title: "شاشة المطبخ — RMan",
    kds_heading: "شاشة المطبخ",
    no_orders_now: "لا توجد طلبات حالياً",
    order_no: "طلب #{id}",
    items_none: "لا توجد أصناف",
    item_fallback: "صنف",
    item_unit: "{qty} وحدة",
    print_alert_kds: "تعذر طباعة {failed} مهمة — راجع الطابعة قبل أن تفوتك تذكرة",

    driver_title: "واجهة السائق — RMan",
    driver_heading: "طلبات التوصيل المعيّنة لي",
    no_deliveries: "لا توجد طلبات توصيل معيّنة لك حالياً",
    customer_fallback: "عميل",
    no_address: "لا يوجد عنوان",
    total_label: "الإجمالي:",
    delivery_fee_label: "رسوم التوصيل:",
    start_delivery: "بدء التوصيل",
    mark_delivered: "تم التسليم",
    fail_delivery: "فشل التوصيل",
    status_update_fail: "فشل تحديث حالة التوصيل",
    status_updated: "تم تحديث حالة التوصيل",

    menu_admin_title: "إدارة المنيو — RMan",
    add_category: "إضافة فئة",
    name: "الاسم",
    name_en: "الاسم بالإنجليزية",
    station: "القسم",
    add_item: "إضافة صنف",
    category: "الفئة",
    price: "السعر",
    categories_items: "الفئات والأصناف",
    not_available: "(غير متاح)",
    no_categories: "لا توجد فئات بعد — أضف فئة أولاً",
    no_items_in_category: "لا توجد أصناف في هذه الفئة",
    stop: "إيقاف",
    delete_category_btn: "حذف الفئة",
    category_updated: "تم تحديث الفئة",
    category_deleted: "تم حذف الفئة",
    item_deleted: "تم حذف الصنف",
    item_activated: "تم تفعيل الصنف",
    item_deactivated: "تم إيقاف الصنف",
    item_updated: "تم تحديث الصنف",
    category_added: "تمت إضافة الفئة",
    item_added: "تمت إضافة الصنف",
    enter_category_name: "أدخل اسم الفئة",
    enter_item_name: "أدخل اسم الصنف",
    enter_valid_price: "أدخل سعراً صحيحاً",
    delete_category_confirm: "حذف الفئة سيوقف كل أصنافها. متابعة؟",
    delete_item_confirm: "حذف هذا الصنف؟",
    add_category_first: "أضف فئة أولاً",
    operation_failed: "فشل تنفيذ العملية",
    station_kitchen: "المطبخ",
    station_bar: "البار",
    station_cashier: "الكاشير",
    aria_item_name: "اسم الصنف",
    aria_item_category: "الفئة",
    aria_item_price: "السعر",
    aria_category_name: "اسم الفئة",
    aria_name_en: "الاسم بالإنجليزية",
    aria_station: "القسم",

    print_a4_title: "طباعة فاتورة A4 — RMan",
    print_a4_heading: "طباعة فاتورة (A4)",
    print_a4_desc: "بديل للمتصفح عندما لا يوجد وكيل طباعة حراري (ESC/POS). ليست تذكرة حرارية.",
    print_a4_order_label: "رقم الطلب",
    print_a4_print: "طباعة",
    print_a4_popup_blocked: "تعذر فتح نافذة الطباعة",
    print_a4_fetch_failed: "تعذر جلب الفاتورة",
    all_stations: "كل الأقسام",
    recall: "استرجاع",
    api_docs_title: "توثيق API — RMan",
    api_docs_heading: "توثيق واجهة برمجة التطبيقات",
    api_docs_home: "الصفحة الرئيسية",
    api_docs_desc: "خدمة Swagger UI متاحة على",
  },
  en: {
    brand: "RMan",
    nav_dashboard: "Dashboard",
    nav_pos: "POS",
    nav_kds: "Kitchen",
    nav_driver: "Driver",
    nav_menu: "Menu admin",
    nav_smtp: "SMTP settings",
    smtp_title: "SMTP settings — RMan",
    smtp_heading: "SMTP settings (scheduled email)",
    smtp_enabled: "Enabled",
    smtp_host: "Host",
    smtp_port: "Port",
    smtp_secure: "Secure connection (TLS)",
    smtp_secure_starttls: "STARTTLS / unencrypted",
    smtp_user: "Username",
    smtp_password_hint: "Leave blank to keep the stored value.",
    smtp_password_stored: "A password is stored. Leave the field blank to keep it.",
    smtp_from: "Sender address (From)",
    smtp_test: "Test connection",
    smtp_footer:
      "Scheduled email is sent through /api/settings/email-schedules. This page configures the credentials.",
    smtp_load_fail: "Could not load the settings",
    smtp_save_fail: "Could not save the settings",
    smtp_saved: "Settings saved",
    smtp_test_unavailable: "The connection test is not enabled yet (M13).",
    nav_logout: "Logout",
    lang_toggle: "العربية",
    skip: "Skip to content",
    main_nav_aria: "Main navigation",
    greeting: "Hello, {name}",
    role_admin: "Administrator",
    role_manager: "Manager",
    role_cashier: "Cashier",
    role_waiter: "Waiter",
    role_chef: "Chef",
    role_driver: "Driver",
    loading: "Loading...",
    no_data: "No data",
    refresh: "Refresh",
    save: "Save",
    delete: "Delete",
    activate: "Activate",
    deactivate: "Deactivate",
    active: "Active",
    inactive: "Inactive",
    currency: "SAR",
    table_none: "No table",
    conn_error: "Could not reach the server",
    self_order_title: "Self order — RMan",
    loading_menu: "Loading the menu...",
    table_label: "Table: {id}",
    menu_load_fail: "Could not load the menu.",
    sending_order: "Sending your order...",
    order_received: "Your order was received",
    order_number: "Order number: {id}",
    preparing_soon: "It will be prepared shortly.",
    submit_order: "Send order",
    cart_line: "{name} × {qty} = {total}",
    order_send_fail: "Could not send the order: {error}",

    status_pending: "Awaiting confirmation",
    status_confirmed: "Confirmed",
    status_preparing: "Preparing",
    status_ready: "Ready",
    status_served: "Served",
    status_paid: "Paid",
    status_out_for_delivery: "Out for delivery",
    status_delivered: "Delivered",
    status_failed: "Delivery failed",
    status_cancelled: "Cancelled",
    status_unpaid: "Unpaid",
    status_partial: "Partially paid",
    status_partially_refunded: "Partially refunded",
    status_refunded: "Refunded",

    pay_cash: "Cash",
    pay_card: "Card",
    pay_credit_card: "Credit card",
    pay_transfer: "Transfer",
    pay_mada: "Mada",
    pay_wallet: "Wallet",

    login_title: "Sign in — RMan",
    login_heading: "Sign in",
    phone_label: "Mobile number",
    phone_placeholder: "050... Required",
    password_label: "Password",
    password_placeholder: "Admin@1234 Required",
    login_btn: "Sign in",
    demo_heading: "Demo credentials (local development only — when RUN_SEED=true):",
    demo_phone: "Mobile: 0501111111 / 0502222222",
    demo_password: "Password: Admin@1234",
    demo_note: "In production use the account created by scripts/create-admin.js",
    login_failed: "Sign-in failed",

    pos_title: "POS — RMan",
    tables_heading: "Choose a table",
    tables_empty: "No tables",
    menu_heading: "Menu",
    current_order: "Current order",
    subtotal: "Subtotal",
    discount: "Discount",
    tax: "Tax",
    grand_total: "Total",
    pay_btn: "Complete payment",
    branch_select: "Select a branch",
    branch_none: "No branches available — contact your manager",
    table_option: "Table {number} — {capacity} seats",
    sold_out_line: "{name} — sold out",
    price_line: "{name} — {price} SAR",
    line_total: "{name} × {qty} = {total} SAR",
    remove: "Remove",
    pos_load_tables_fail: "Could not load tables: {error}",
    pos_load_menu_fail: "Could not load the menu: {error}",
    pos_sold_out_add: "{name} is sold out — it cannot be added.",
    queue_full: "The offline queue is full — reconnect and sync before the next sale.",
    pos_select_first: "Choose a table and add items before taking payment.",
    branch_required: "Select the branch before taking payment.",
    branch_switch_warn: "Changing the branch will clear the current order. Continue?",
    offline_saved: "You are offline — the order was saved to sync later.",
    create_order_fail: "Could not create the order: {error}",
    unexpected_response: "Unexpected server response (no order id).",
    conn_saved: "Connection failed — the order was saved to sync later.",
    pay_fail: "Could not record the payment: {error}",
    table_update_fail: "Payment succeeded, but the table status could not be updated: {error}",
    paid_ok: "Payment completed successfully.",
    print_a4_btn: "Print A4 receipt",
    print_window_blocked: "Could not open the print window — allow popups for this site.",
    print_invoice_missing: "No invoice available to print.",
    print_invoice_fail: "Could not fetch the invoice: {error}",
    sold_out_now: "{name} just sold out — remove it from the order before payment.",
    stranded_sales:
      "Warning: {count} offline sale(s) were rejected by the server and not recorded — review them before closing the shift.",

    dash_title: "Dashboard — RMan",
    last_update: "Last update:",
    metric_total_orders: "Total orders",
    metric_revenue: "Total revenue",
    metric_open_shifts: "Open shifts",
    metric_low_stock: "Low-stock alerts",
    reports_heading: "Reports",
    period_label: "Period",
    period_today: "Today",
    period_week: "Last 7 days",
    period_month: "This month",
    report_revenue: "Period revenue",
    report_orders: "Order count",
    report_avg: "Average order",
    report_new_customers: "New customers",
    report_profit: "Gross profit margin",
    top_items: "Best-selling items",
    payment_breakdown: "Payment method mix",
    daily_sales: "Daily sales",
    report_range: "From {from} to {to}",
    no_sales: "No sales",
    no_payments: "No payments",
    low_stock_heading: "Low-stock alerts",
    no_alerts: "No alerts",
    low_stock_line: "{name}: {stock} {unit} (minimum: {min})",
    active_shifts_heading: "Active shifts",
    no_shifts: "No shifts",
    shift_line: "Shift {id} - {name} {role}",
    shift_cash_line: "Opening: {opening} | Counted: {counted} | Difference: {difference}",
    recent_orders_heading: "Recent orders",
    no_orders: "No orders",
    order_line: "Order #{id} - table {table} - status: {status} - payment: {payment}",
    order_total: "Total: {total}",

    staff_heading: "Staff",
    staff_name: "Name",
    staff_phone: "Mobile",
    staff_role: "Role",
    staff_password: "Password",
    staff_pin: "PIN code (6 digits)",
    staff_salary: "Monthly salary",
    staff_branch: "Branch",
    branch_unassigned: "No branch",
    all_branches: "All branches",
    staff_branch_updated: "Staff branch updated",
    staff_branch_fail: "Could not update the staff branch",
    staff_add: "Add staff",
    staff_empty: "No staff",
    schedule_heading: "Shift schedule",
    schedule_staff: "Staff member",
    schedule_date: "Date",
    schedule_from: "From",
    schedule_to: "To",
    schedule_add: "Add shift",
    schedule_empty: "No scheduled shifts",
    payroll_heading: "Payroll",
    payroll_month: "Month",
    payroll_show: "Show payroll",
    payroll_empty: "No payroll data",
    payroll_line: "{days} day(s) — {hours} hours",
    enter_password_or_pin: "Enter a password or PIN",
    add_staff_fail: "Could not add the staff member",
    staff_added: "Staff member added",
    add_schedule_fail: "Could not add the shift",
    schedule_added: "Shift added",
    confirm_deactivate: "Deactivate this staff member?",
    deactivate_fail: "Could not deactivate the staff member",
    staff_deactivated: "Staff member deactivated",
    confirm_delete_schedule: "Delete this shift?",
    delete_schedule_fail: "Could not delete the shift",
    schedule_deleted: "Shift deleted",

    branches_heading: "Branches",
    branch_name: "Branch name",
    branch_create: "New branch",
    by_branch_report: "By-branch report",
    branch_empty: "No branches",
    branch_add_fail: "Could not add the branch",
    branch_update_fail: "Could not update the branch",
    by_branch_line: "{orders} order(s) — {revenue}",
    print_alert: "Print alert: {failed} failed job(s) and {queued} queued",

    kds_title: "Kitchen display — RMan",
    kds_heading: "Kitchen display",
    no_orders_now: "No orders right now",
    order_no: "Order #{id}",
    items_none: "No items",
    item_fallback: "Item",
    item_unit: "{qty} unit(s)",
    print_alert_kds: "Could not print {failed} job(s) — check the printer before a ticket is lost",

    driver_title: "Driver — RMan",
    driver_heading: "Delivery orders assigned to me",
    no_deliveries: "No delivery orders assigned to you right now",
    customer_fallback: "Customer",
    no_address: "No address",
    total_label: "Total:",
    delivery_fee_label: "Delivery fee:",
    start_delivery: "Start delivery",
    mark_delivered: "Delivered",
    fail_delivery: "Delivery failed",
    status_update_fail: "Could not update the delivery status",
    status_updated: "Delivery status updated",

    menu_admin_title: "Menu admin — RMan",
    add_category: "Add category",
    name: "Name",
    name_en: "English name",
    station: "Station",
    add_item: "Add item",
    category: "Category",
    price: "Price",
    categories_items: "Categories and items",
    not_available: "(unavailable)",
    no_categories: "No categories yet — add a category first",
    no_items_in_category: "No items in this category",
    stop: "Stop",
    delete_category_btn: "Delete category",
    category_updated: "Category updated",
    category_deleted: "Category deleted",
    item_deleted: "Item deleted",
    item_activated: "Item activated",
    item_deactivated: "Item stopped",
    item_updated: "Item updated",
    category_added: "Category added",
    item_added: "Item added",
    enter_category_name: "Enter a category name",
    enter_item_name: "Enter an item name",
    enter_valid_price: "Enter a valid price",
    delete_category_confirm: "Deleting the category will stop all of its items. Continue?",
    delete_item_confirm: "Delete this item?",
    add_category_first: "Add a category first",
    operation_failed: "The operation failed",
    station_kitchen: "Kitchen",
    station_bar: "Bar",
    station_cashier: "Cashier",
    aria_item_name: "Item name",
    aria_item_category: "Category",
    aria_item_price: "Price",
    aria_category_name: "Category name",
    aria_name_en: "English name",
    aria_station: "Station",

    print_a4_title: "A4 invoice print — RMan",
    print_a4_heading: "Print an invoice (A4)",
    print_a4_desc: "A browser fallback when no thermal (ESC/POS) print agent is available. Not a thermal ticket.",
    print_a4_order_label: "Order number",
    print_a4_print: "Print",
    print_a4_popup_blocked: "Could not open the print window",
    print_a4_fetch_failed: "Could not fetch the invoice",
    all_stations: "All stations",
    recall: "Recall",
    api_docs_title: "API docs — RMan",
    api_docs_heading: "API documentation",
    api_docs_home: "Home",
    api_docs_desc: "Swagger UI is available at",
  },
};

// One HTML escaper for every page. Values that come from the database (item
// names, customer names, notes) are staff/customer input and must never be
// interpolated raw.
function escapeHtml(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => {
    const map = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
    return map[ch];
  });
}

function getLang() {
  let v = null;
  try {
    v = localStorage.getItem(LANG_KEY);
  } catch (e) {
    v = null;
  }
  return v === "en" ? "en" : "ar";
}

function has(key) {
  return (
    (DICT.ar && Object.prototype.hasOwnProperty.call(DICT.ar, key)) ||
    (DICT.en && Object.prototype.hasOwnProperty.call(DICT.en, key))
  );
}

function t(key, params) {
  const lang = getLang();
  let value;
  if (DICT[lang] && Object.prototype.hasOwnProperty.call(DICT[lang], key)) {
    value = DICT[lang][key];
  } else if (DICT.ar && Object.prototype.hasOwnProperty.call(DICT.ar, key)) {
    value = DICT.ar[key];
  } else {
    value = key;
  }
  if (params && typeof value === "string") {
    value = value.replace(/\{(\w+)\}/g, (match, name) =>
      params[name] !== undefined && params[name] !== null ? params[name] : match
    );
  }
  return value;
}

function roleLabel(role) {
  const key = "role_" + role;
  return has(key) ? t(key) : role || "";
}

function statusLabel(status) {
  if (!status) return "";
  const key = "status_" + status;
  return has(key) ? t(key) : String(status);
}

function paymentLabel(method) {
  if (!method) return "";
  const key = "pay_" + method;
  // Payment methods are stored in English; keep unknown values readable.
  return has(key) ? t(key) : String(method);
}

function applyLanguage(lang) {
  lang = lang === "en" ? "en" : "ar";
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch (e) {
    /* ignore */
  }
  if (typeof document === "undefined") return;
  if (document.documentElement) {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  }
  if (typeof document.querySelectorAll !== "function") return;
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    const key = el.getAttribute("data-i18n");
    const value = t(key);
    if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
      el.placeholder = value;
    } else if (el.getAttribute("data-i18n-html") === "true") {
      el.innerHTML = value;
    } else {
      el.textContent = value;
    }
  });
  document.querySelectorAll("[data-i18n-attr]").forEach((el) => {
    // format: "attr:key,attr2:key2"
    const spec = el.getAttribute("data-i18n-attr");
    spec.split(",").forEach((pair) => {
      const parts = pair.split(":");
      if (parts.length === 2) el.setAttribute(parts[0], t(parts[1]));
    });
  });
  if (
    typeof document !== "undefined" &&
    typeof document.dispatchEvent === "function" &&
    typeof CustomEvent === "function"
  ) {
    document.dispatchEvent(new CustomEvent("rman:langchange", { detail: { lang } }));
  }
}

function setLang(lang) {
  applyLanguage(lang);
}

function toggleLanguage() {
  applyLanguage(getLang() === "ar" ? "en" : "ar");
}

function onChange(handler) {
  if (
    typeof document === "undefined" ||
    typeof document.addEventListener !== "function" ||
    !handler
  ) {
    return () => {};
  }
  const listener = (event) => handler(event.detail ? event.detail.lang : getLang());
  document.addEventListener("rman:langchange", listener);
  return () => document.removeEventListener("rman:langchange", listener);
}

// Any element with data-lang-toggle switches the language. Pages with the
// shared nav get the button there; standalone pages (login, API docs) put
// their own button in the markup.
if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
  document.addEventListener("click", (event) => {
    const trigger =
      event.target && typeof event.target.closest === "function"
        ? event.target.closest("[data-lang-toggle]")
        : null;
    if (trigger) toggleLanguage();
  });
}

const RManI18n = {
  LANG_KEY,
  DICT,
  getLang,
  has,
  t,
  escapeHtml,
  roleLabel,
  statusLabel,
  paymentLabel,
  applyLanguage,
  setLang,
  toggleLanguage,
  onChange,
};

if (typeof window !== "undefined") {
  window.RManI18n = RManI18n;
  // Bare aliases for page scripts, so the implementation lives in one place
  // instead of a copy per file. Every page loads this script first.
  window.t = t;
  window.escapeHtml = escapeHtml;
}
if (typeof module !== "undefined" && module.exports) module.exports = RManI18n;

// Set the saved language (and page direction) as soon as the DOM is parsed.
if (typeof document !== "undefined") {
  if (document.readyState === "loading" && typeof document.addEventListener === "function") {
    document.addEventListener("DOMContentLoaded", () => applyLanguage(getLang()));
  } else {
    applyLanguage(getLang());
  }
}
