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

const CURSOR_KEY = "rman-catalog-since";
const CACHE_KEY = "rman-catalog-cache";

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch (e) {
    return fallback;
  }
}

function loadCache() {
  const cache = readJson(CACHE_KEY, null);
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

  const cursor = options.force ? null : localStorage.getItem(CURSOR_KEY);
  const url = cursor ? `/api/sync/catalog?since=${encodeURIComponent(cursor)}` : "/api/sync/catalog";

  const response = await doFetch(url, { headers });
  if (!response.ok) {
    const err = new Error(`catalog sync failed: ${response.status}`);
    err.status = response.status;
    throw err;
  }

  const data = await response.json();
  const cache = mergeIntoCache(loadCache(), data);
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
    if (data.next_since) localStorage.setItem(CURSOR_KEY, data.next_since);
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
  const cache = loadCache();
  const item = cache.items.find((i) => i.id === itemId);
  if (!item) return cache;
  item.is_available = Boolean(isAvailable);
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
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
function resetSync() {
  localStorage.removeItem(CURSOR_KEY);
  localStorage.removeItem(CACHE_KEY);
}

const RManSync = { fetchCatalog, resetSync, loadCache, toCategories, setAvailability, setAvailabilityInCategories };

if (typeof module !== "undefined" && module.exports) {
  module.exports = RManSync;
} else {
  window.RManSync = RManSync;
}
