"use strict";

/* RMan minimal bilingual (Arabic/English) UI switching.
 *
 * Pages keep their Arabic source text; elements that should be translated
 * carry a `data-i18n="key"` attribute and are rewritten by applyLanguage().
 * The chosen language is persisted in localStorage under "rman-lang".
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
    nav_logout: "تسجيل الخروج",
    lang_toggle: "English",
    skip: "تخطي إلى المحتوى",
    branches: "الفروع",
    branch: "الفرع",
    branch_select: "اختر فرعاً",
    branch_create: "فرع جديد",
    branch_name: "اسم الفرع",
    branch_active: "نشط",
    branch_inactive: "معطّل",
    by_branch_report: "تقرير حسب الفرع",
    orders: "الطلبات",
    revenue: "الإيرادات",
    no_branches: "لا توجد فروع",
  },
  en: {
    brand: "RMan",
    nav_dashboard: "Dashboard",
    nav_pos: "POS",
    nav_kds: "Kitchen",
    nav_driver: "Driver",
    nav_menu: "Menu admin",
    nav_logout: "Logout",
    lang_toggle: "العربية",
    skip: "Skip to content",
    branches: "Branches",
    branch: "Branch",
    branch_select: "Select a branch",
    branch_create: "New branch",
    branch_name: "Branch name",
    branch_active: "Active",
    branch_inactive: "Inactive",
    by_branch_report: "By-branch report",
    orders: "Orders",
    revenue: "Revenue",
    no_branches: "No branches",
  },
};

function getLang() {
  const v = localStorage.getItem(LANG_KEY);
  return v === "en" ? "en" : "ar";
}

function t(key) {
  const lang = getLang();
  if (DICT[lang] && Object.prototype.hasOwnProperty.call(DICT[lang], key)) {
    return DICT[lang][key];
  }
  if (DICT.ar && Object.prototype.hasOwnProperty.call(DICT.ar, key)) {
    return DICT.ar[key];
  }
  return key;
}

function applyLanguage(lang) {
  lang = lang === "en" ? "en" : "ar";
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch (e) {
    /* ignore */
  }
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    const key = el.getAttribute("data-i18n");
    const value = t(key);
    if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
      el.placeholder = value;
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
}

function setLang(lang) {
  applyLanguage(lang);
}

function toggleLanguage() {
  applyLanguage(getLang() === "ar" ? "en" : "ar");
}

const RManI18n = { LANG_KEY, DICT, getLang, t, applyLanguage, setLang, toggleLanguage };

if (typeof window !== "undefined") window.RManI18n = RManI18n;
if (typeof module !== "undefined" && module.exports) module.exports = RManI18n;
