// RMan catalog sync.
//
// The till used to refetch the whole menu on every table selection. This keeps
// the catalog on the device and asks the server only for what changed since the
// last successful sync:
//   * the cursor is the server's own clock (`next_since`), so a slow device
//     clock cannot make the till skip a price change;
//   * rows are upserted by id, because the server's `since` is inclusive — a row
//     exactly on the boundary is sent twice rather than lost;
//   * a soft-deleted row arrives with `is_active: false`, so it is dropped here
//     instead of staying on the screen after the kitchen removed it;
//   * a failed sync never clears the cache: the till keeps selling from the
//     last known menu, and the next attempt fills the gap.

const CURSOR_KEY_BASE = "rman-catalog-since";
const CACHE_KEY_BASE = "rman-catalog-cache";

// The cache and its cursor belong to one restaurant. A device that is signed
// in to a different restaurant (or was, before a logout) must never reuse
// another restaurant's menu, so every key carries the restaurant id.
function currentRestaurantId(source) {
  const fromObject = (obj) => (obj && obj.restaurant_id) ? String(obj.restaurant_id) : null;
  if (source && typeof source === "string") {
    try {
      const parsed = JSON.parse(source);
      const rid = fromObject(parsed);
      if (rid) return rid;
    } catch (e) {
      /* not JSON: treat as a raw id */
    }
    return source;
  }
  if (source && typeof source === "object") {
    if (source.restaurant_id) return String(source.restaurant_id);
    if (source.restaurantId) return String(source.restaurantId);
  }
  try {
    const user = JSON.parse(localStorage.getItem("user") || "null");
    const rid = fromObject(user);
    if (rid) return rid;
  } catch (e) {
    /* ignore */
  }
  const decode = (token) => {
    if (!token) return null;
    try {
      const base64 = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=");
      const payload = JSON.parse(atob(padded));
      return fromObject(payload);
    } catch (e) {
      return null;
    }
  };
  try {
    const auth = source && (source.Authorization || source.authorization);
    if (auth && String(auth).toLowerCase().startsWith("bearer ")) {
      const rid = decode(String(auth).slice(7));
      if (rid) return rid;
    }
  } catch (e) {
    /* ignore */
  }
  try {
    const rid = decode(localStorage.getItem("access_token"));
    if (rid) return rid;
  } catch (e) {
    /* ignore */
  }
  return null;
}

function cacheKey(rid) {
  return rid ? `${CACHE_KEY_BASE}:${rid}` : CACHE_KEY_BASE;
}
function cursorKey(rid) {
  return rid ? `${CURSOR_KEY_BASE}:${rid}` : CURSOR_KEY_BASE;
}

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch (e) {
    return fallback;
  }
}

function loadCache(restaurantId) {
  const rid = restaurantId ? String(restaurantId) : currentRestaurantId();
  const cache = readJson(cacheKey(rid), null);
  if (!cache || typeof cache !== "object") {
    return { categories: [], items: [] };
  }
  return {
    categories: Array.isArray(cache.categories) ? cache.categories : [],
    items: Array.isArray(cache.items) ? cache.items : [],
  };
}

function upsert(list, row) {
  const index = list.findIndex((r) => r.id === row.id);
  if (index >= 0) list[index] = row;
  else list.push(row);
}

function mergeIntoCache(cache, data) {
  for (const category of data.categories || []) upsert(cache.categories, category);
  for (const item of data.items || []) upsert(cache.items, item);
  return cache;
}

/** Group the cached rows the way the POS renders them. */
function toCategories(cache) {
  return cache.categories
    .filter((c) => c.is_active !== false)
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0) || String(a.name).localeCompare(String(b.name)))
    .map((c) => ({
      id: c.id,
      name: c.name,
      name_en: c.name_en,
      station: c.station,
      sort_order: c.sort_order,
      items: cache.items
        .filter((i) => i.category_id === c.id && i.is_active !== false)
        .sort(
          (a, b) =>
            (a.course_sort || 0) - (b.course_sort || 0) ||
            (a.sort_order || 0) - (b.sort_order || 0) ||
            String(a.name).localeCompare(String(b.name))
        ),
    }))
    .filter((c) => c.items.length > 0);
}

/**
 * Fetch the catalog (or its delta) and return it grouped for the POS.
 * @param {Object} headers - auth headers from the page.
 * @param {{force?: boolean, fetchImpl?: Function}} options
 */
async function fetchCatalog(headers, options = {}) {
  const doFetch = options.fetchImpl || (typeof fetch === "function" ? fetch : null);
  if (!doFetch) throw new Error("fetch is not available");

  const rid = (options && options.restaurantId) ? String(options.restaurantId) : currentRestaurantId(headers);
  const cursor = options.force ? null : localStorage.getItem(cursorKey(rid));
  const url = cursor ? `/api/sync/catalog?since=${encodeURIComponent(cursor)}` : "/api/sync/catalog";

  const response = await doFetch(url, { headers });
  if (!response.ok) {
    const err = new Error(`catalog sync failed: ${response.status}`);
    err.status = response.status;
    throw err;
  }

  const data = await response.json();
  const cache = loadCache(rid);
  // A full fetch is a fresh picture of the menu: replace, so rows that were
  // hard-deleted (or belong to a different tenant) cannot linger in the cache.
  if (data && data.full) {
    cache.categories = Array.isArray(data.categories) ? data.categories : [];
    cache.items = Array.isArray(data.items) ? data.items : [];
  } else {
    mergeIntoCache(cache, data);
  }
  // Tombstones for hard-deleted rows, if the server sends them.
  if (data && Array.isArray(data.deleted_items)) {
    const gone = new Set(data.deleted_items);
    cache.items = cache.items.filter((i) => !gone.has(i.id));
    cache.categories = cache.categories.filter((c) => !gone.has(c.id));
  }
  try {
    localStorage.setItem(cacheKey(rid), JSON.stringify(cache));
    if (data.next_since) localStorage.setItem(cursorKey(rid), data.next_since);
  } catch (e) {
    // Storage full or blocked: the in-memory result is still usable this session.
    console.warn("catalog cache not saved:", e);
  }

  return toCategories(cache);
}

/**
 * Apply a live availability push to the cached row.
 *
 * The item stays in the cache: a sold-out item is shown struck out, not
 * removed, and the next delta carries the same `is_available` value anyway.
 */
function setAvailability(itemId, isAvailable) {
  const rid = currentRestaurantId();
  const cache = loadCache(rid);
  const item = cache.items.find((i) => i.id === itemId);
  if (!item) return cache;
  item.is_available = Boolean(isAvailable);
  try {
    localStorage.setItem(cacheKey(rid), JSON.stringify(cache));
  } catch (e) {
    // The in-memory cache still updates the current screen.
  }
  return cache;
}

/**
 * Apply a live availability push to a menu already on screen.
 *
 * The POS may have loaded its menu from /api/menu rather than from this cache,
 * in which case the item is not in the cache and `setAvailability` updates
 * nothing. This helper still flips the item in that displayed list so the
 * broadcast updates the screen instead of wiping it.
 */
function setAvailabilityInCategories(categories, itemId, isAvailable) {
  if (!Array.isArray(categories)) return categories;
  for (const category of categories) {
    if (!category || !Array.isArray(category.items)) continue;
    for (const item of category.items) {
      if (item && item.id === itemId) item.is_available = Boolean(isAvailable);
    }
  }
  return categories;
}

/** Forget the cursor so the next call fetches the whole catalog again. */
function resetSync(arg) {
  const rid = (typeof arg === "string") ? arg : currentRestaurantId(arg);
  // With no restaurant known, clear every catalog key we can find.
  if (!rid) {
    const toRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k === CACHE_KEY_BASE || k === CURSOR_KEY_BASE || k.startsWith(`${CACHE_KEY_BASE}:`) || k.startsWith(`${CURSOR_KEY_BASE}:`))) {
        toRemove.push(k);
      }
    }
    toRemove.forEach((k) => localStorage.removeItem(k));
    return;
  }
  localStorage.removeItem(cacheKey(rid));
  localStorage.removeItem(cursorKey(rid));
}

const RManSync = { fetchCatalog, resetSync, loadCache, toCategories, setAvailability, setAvailabilityInCategories };

if (typeof module !== "undefined" && module.exports) {
  module.exports = RManSync;
} else {
  window.RManSync = RManSync;
}
