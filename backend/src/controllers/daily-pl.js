"use strict";

/**
 * Profit and loss for a day or a period (Atlas phase 2).
 *
 *   revenue  = order totals of the range, cancelled orders excluded
 *   COGS     = sold quantity × recipe material quantity × material unit cost
 *              The recipe gives the quantity per portion; inventory_lots gives
 *              the purchase price of that material at this branch. A material
 *              with no lot price falls back to inventory_items.unit_cost.
 *   expenses = rows of daily_expenses for the same days
 *   net      = revenue - COGS - expenses
 *
 * A period also carries a day-by-day trend row and a comparison with the
 * `budgets` rows. Budgets are monthly, so a range that touches part of a month
 * uses the matching share of that month's amount.
 *
 * Nothing is stored: the report is recomputed from the source rows.
 */

const { pool } = require("../db/pool");
const { handleError } = require("../lib/http-error");
const config = require("../config");
const { loadRecipeUsageByMenuItem } = require("./recipes");

const REPORT_TIME_ZONE = config.reportTimeZone;
const MAX_DAYS = 366;
const EXPENSE_CATEGORIES = [
  "electricity",
  "salaries",
  "rent",
  "utilities",
  "supplies",
  "maintenance",
  "other",
];

function todayInZone() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: REPORT_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function isIsoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function addDays(isoDate, days) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function daysBetween(from, to) {
  const a = new Date(`${from}T00:00:00Z`).getTime();
  const b = new Date(`${to}T00:00:00Z`).getTime();
  return Math.round((b - a) / 86400000) + 1;
}

function money(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function pct(part, whole) {
  return Number(whole) > 0 ? Math.round((Number(part) / Number(whole)) * 1000) / 10 : null;
}

async function resolveBranch(req, res) {
  const branchId = req.query.branch_id || req.body?.branch_id || null;
  if (!branchId) return { valid: true, branchId: null };
  const check = await pool.query(
    "SELECT 1 FROM branches WHERE id = $1 AND restaurant_id = $2",
    [branchId, req.restaurant_id]
  );
  if (check.rows.length === 0) {
    res.status(400).json({
      error: { code: "validation_error", message: "invalid branch for this restaurant" },
    });
    return { valid: false };
  }
  return { valid: true, branchId };
}

// A request may ask for one day (`date`), a range (`from` + `to`) or a preset
// period that ends on `date`.
function plRange(query) {
  const end = query.to || query.date || todayInZone();
  let start = query.from;
  if (!start) {
    const period = String(query.period || "day").toLowerCase();
    if (period === "week") start = addDays(end, -6);
    else if (period === "month") start = `${end.slice(0, 7)}-01`;
    else start = end;
  }
  return { from: start, to: end };
}

// Weighted purchase price of each material at this branch.
async function lotCostsByMaterial(restaurantId, branchId) {
  const result = await pool.query(
    `SELECT inventory_item_id,
            SUM(received_qty * unit_cost) / NULLIF(SUM(received_qty), 0) AS unit_cost
       FROM inventory_lots
      WHERE restaurant_id = $1
        AND unit_cost IS NOT NULL
        AND ($2::uuid IS NULL OR branch_id = $2::uuid)
      GROUP BY inventory_item_id`,
    [restaurantId, branchId]
  );
  return new Map(result.rows.map((r) => [r.inventory_item_id, Number(r.unit_cost || 0)]));
}

// Fallback price when a material has no lot yet (opening stock, manual data).
async function materialFallbackCosts(restaurantId) {
  const result = await pool.query(
    `SELECT id,
            COALESCE(unit_cost, 0) / NULLIF(conversion_factor, 0)
              / NULLIF(COALESCE(yield_pct, 100) / 100.0, 0) AS unit_cost
       FROM inventory_items
      WHERE restaurant_id = $1`,
    [restaurantId]
  );
  return new Map(result.rows.map((r) => [r.id, Number(r.unit_cost || 0)]));
}

function monthKeys(from, to) {
  const keys = [];
  let cursor = `${from.slice(0, 7)}-01`;
  const last = to.slice(0, 7);
  while (cursor.slice(0, 7) <= last) {
    keys.push(cursor.slice(0, 7));
    const d = new Date(`${cursor}T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + 1);
    cursor = d.toISOString().slice(0, 10);
  }
  return keys;
}

function monthRange(monthKey) {
  const start = `${monthKey}-01`;
  const d = new Date(`${start}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return { start, end: d.toISOString().slice(0, 10) };
}

/**
 * Budget for the range: each touched month gives the share of its amount that
 * falls inside the range. A branch budget wins over an all-branch budget.
 */
async function budgetForRange(restaurantId, branchId, from, to) {
  const months = monthKeys(from, to);
  if (months.length === 0) return { has_budget: false, categories: {}, rows: [] };
  const result = await pool.query(
    `SELECT period, category, amount, branch_id
       FROM budgets
      WHERE restaurant_id = $1
        AND period = ANY($2::text[])
        AND ($3::uuid IS NULL OR branch_id = $3::uuid OR branch_id IS NULL)
      ORDER BY (branch_id IS NULL)`,
    [restaurantId, months, branchId]
  );
  const picked = new Map();
  for (const row of result.rows) {
    const key = `${row.period}|${row.category}`;
    // Specific branch rows come first, all-branch rows only fill a gap.
    if (!picked.has(key) || (picked.get(key).branch_id === null && row.branch_id !== null)) {
      picked.set(key, row);
    }
  }
  const totals = new Map();
  for (const [key, row] of picked) {
    const [period, category] = key.split("|");
    const month = monthRange(period);
    const start = from > month.start ? from : month.start;
    const end = to < month.end ? to : month.end;
    const days = daysBetween(start, end);
    const share = days / daysBetween(month.start, month.end);
    totals.set(category, (totals.get(category) || 0) + Number(row.amount) * share);
  }
  const categories = {};
  for (const [category, amount] of totals) categories[category] = money(amount);
  return { has_budget: totals.size > 0, categories };
}

/**
 * Labour cost for the range: each shift overlaps the range by some hours, and
 * those hours cost the worker's hourly rate. The rate is the optional
 * `staff.hourly_rate`, else the monthly salary over the paid hours per month
 * (restaurant setting `labor_hours_per_month`, default 240).
 */
async function laborForRange(restaurantId, from, to) {
  const settingsRes = await pool.query("SELECT settings FROM restaurants WHERE id = $1", [
    restaurantId,
  ]);
  const settings = (settingsRes.rows[0] && settingsRes.rows[0].settings) || {};
  const configured = Number(settings.labor_hours_per_month);
  const hoursPerMonth = Number.isFinite(configured) && configured >= 1 && configured <= 744 ? configured : 240;

  const result = await pool.query(
    `SELECT st.id AS staff_id, st.name, st.hourly_rate, st.monthly_salary,
            s.id AS shift_id,
            GREATEST(0, EXTRACT(EPOCH FROM (
              LEAST(COALESCE(s.closed_at, now()), ($3::date + 1)::timestamptz)
              - GREATEST(s.opened_at, $2::date::timestamptz)
            )) / 3600) AS hours
       FROM shifts s
       JOIN staff st ON st.id = s.staff_id
      WHERE s.restaurant_id = $1
        AND s.opened_at < ($3::date + 1)::timestamptz
        AND COALESCE(s.closed_at, now()) >= $2::date::timestamptz`,
    [restaurantId, from, to]
  );

  const byStaff = new Map();
  let hours = 0;
  let cost = 0;
  let withoutPay = 0;
  for (const row of result.rows) {
    const shiftHours = Number(row.hours || 0);
    const hourly = row.hourly_rate != null && Number(row.hourly_rate) >= 0
      ? Number(row.hourly_rate)
      : row.monthly_salary != null
        ? Number(row.monthly_salary) / hoursPerMonth
        : 0;
    if (hourly === 0) withoutPay += 1;
    const shiftCost = shiftHours * hourly;
    hours += shiftHours;
    cost += shiftCost;
    const entry = byStaff.get(row.staff_id) || { id: row.staff_id, name: row.name, hours: 0, cost: 0 };
    entry.hours += shiftHours;
    entry.cost += shiftCost;
    byStaff.set(row.staff_id, entry);
  }

  const staffRows = [...byStaff.values()]
    .map((r) => ({ ...r, hours: Math.round(r.hours * 10) / 10, cost: money(r.cost) }))
    .sort((a, b) => b.cost - a.cost);

  return {
    hours: Math.round(hours * 10) / 10,
    cost: money(cost),
    hours_per_month: hoursPerMonth,
    shifts: result.rows.length,
    staff_without_pay: withoutPay,
    by_staff: staffRows,
  };
}

function budgetLine(budgetAmount, actual) {
  if (budgetAmount === undefined) return null;
  const variance = money(Number(actual) - Number(budgetAmount));
  return {
    budget: money(budgetAmount),
    actual: money(actual),
    variance,
    variance_pct: pct(variance, budgetAmount),
  };
}

async function computePl(restaurantId, branchId, from, to) {
  const salesRes = await pool.query(
    `SELECT
       (SELECT COALESCE(SUM(grand_total), 0) FROM orders
         WHERE restaurant_id = $1 AND status <> 'cancelled'
           AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
           AND ($4::uuid IS NULL OR branch_id = $4::uuid)) AS invoiced,
       (SELECT COUNT(*) FROM orders
         WHERE restaurant_id = $1 AND status <> 'cancelled'
           AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
           AND ($4::uuid IS NULL OR branch_id = $4::uuid))::int AS orders_count,
       (SELECT COALESCE(SUM(amount), 0) FROM payments
         WHERE restaurant_id = $1
           AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
           AND ($4::uuid IS NULL OR EXISTS (
             SELECT 1 FROM orders o WHERE o.id = payments.order_id AND o.branch_id = $4::uuid))) AS collected,
       (SELECT COALESCE(SUM(amount), 0) FROM refunds
         WHERE restaurant_id = $1 AND status = 'approved'
           AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
           AND ($4::uuid IS NULL OR EXISTS (
             SELECT 1 FROM orders o WHERE o.id = refunds.order_id AND o.branch_id = $4::uuid))) AS refunded`,
    [restaurantId, from, to, branchId]
  );
  const sales = salesRes.rows[0];
  const revenue = Number(sales.invoiced);

  const soldRes = await pool.query(
    `SELECT oi.menu_item_id, mi.name,
            (o.created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date::text AS day,
            SUM(oi.qty)::numeric AS qty
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       JOIN menu_items mi ON mi.id = oi.menu_item_id
      WHERE o.restaurant_id = $1 AND o.status <> 'cancelled'
        AND oi.status <> 'cancelled'
        AND (o.created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
        AND ($4::uuid IS NULL OR o.branch_id = $4::uuid)
      GROUP BY oi.menu_item_id, mi.name, o.created_at AT TIME ZONE '${REPORT_TIME_ZONE}'`,
    [restaurantId, from, to, branchId]
  );

  const [usageByItem, lotCosts, fallbackCosts] = await Promise.all([
    loadRecipeUsageByMenuItem(restaurantId),
    lotCostsByMaterial(restaurantId, branchId),
    materialFallbackCosts(restaurantId),
  ]);

  const priceOf = (materialId) =>
    lotCosts.has(materialId) ? lotCosts.get(materialId) : fallbackCosts.get(materialId) || 0;

  let cogs = 0;
  let withRecipe = 0;
  const withoutRecipe = new Map();
  const materialTotals = new Map();
  const cogsByDay = new Map();
  for (const row of soldRes.rows) {
    const qty = Number(row.qty || 0);
    const usage = usageByItem.get(row.menu_item_id);
    if (!usage) {
      const found = withoutRecipe.get(row.menu_item_id);
      if (found) found.qty_sold += qty;
      else withoutRecipe.set(row.menu_item_id, { id: row.menu_item_id, name: row.name, qty_sold: qty });
      continue;
    }
    withRecipe += 1;
    let itemCost = 0;
    for (const [materialId, perPortion] of usage) {
      const qtyUsed = Number(perPortion) * qty;
      const cost = qtyUsed * priceOf(materialId);
      itemCost += cost;
      materialTotals.set(materialId, (materialTotals.get(materialId) || 0) + cost);
    }
    cogs += itemCost;
    cogsByDay.set(row.day, (cogsByDay.get(row.day) || 0) + itemCost);
  }

  const materialsRes = await pool.query(
    "SELECT id, name, unit FROM inventory_items WHERE restaurant_id = $1",
    [restaurantId]
  );
  const materialNames = new Map(materialsRes.rows.map((m) => [m.id, m]));
  const topMaterials = [...materialTotals.entries()]
    .map(([materialId, cost]) => ({
      id: materialId,
      name: materialNames.get(materialId)?.name || "—",
      unit: materialNames.get(materialId)?.unit || null,
      cost: money(cost),
    }))
    .sort((a, b) => b.cost - a.cost)
    .slice(0, 10);

  const expenseRes = await pool.query(
    `SELECT category, COALESCE(SUM(amount), 0) AS amount, COUNT(*)::int AS count
       FROM daily_expenses
      WHERE restaurant_id = $1 AND expense_date BETWEEN $2::date AND $3::date
        AND ($4::uuid IS NULL OR branch_id = $4::uuid)
      GROUP BY category`,
    [restaurantId, from, to, branchId]
  );
  const byCategory = EXPENSE_CATEGORIES.map((category) => {
    const found = expenseRes.rows.find((r) => r.category === category);
    return { category, amount: money(found ? found.amount : 0), count: found ? found.count : 0 };
  }).filter((r) => r.count > 0);
  const expensesTotal = money(byCategory.reduce((sum, r) => sum + r.amount, 0));
  const electricity = money(byCategory.find((r) => r.category === "electricity")?.amount || 0);

  // Day by day rows for the trend table.
  const [revenueByDay, expensesByDay] = await Promise.all([
    pool.query(
      `SELECT (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date::text AS day,
              COALESCE(SUM(grand_total), 0) AS revenue,
              COUNT(*)::int AS orders_count
         FROM orders
        WHERE restaurant_id = $1 AND status <> 'cancelled'
          AND (created_at AT TIME ZONE '${REPORT_TIME_ZONE}')::date BETWEEN $2::date AND $3::date
          AND ($4::uuid IS NULL OR branch_id = $4::uuid)
        GROUP BY 1`,
      [restaurantId, from, to, branchId]
    ),
    pool.query(
      `SELECT expense_date::text AS day, COALESCE(SUM(amount), 0) AS expenses
         FROM daily_expenses
        WHERE restaurant_id = $1 AND expense_date BETWEEN $2::date AND $3::date
          AND ($4::uuid IS NULL OR branch_id = $4::uuid)
        GROUP BY 1`,
      [restaurantId, from, to, branchId]
    ),
  ]);
  const expenseMap = new Map(expensesByDay.rows.map((r) => [r.day.slice(0, 10), Number(r.expenses)]));
  const trend = revenueByDay.rows
    .map((row) => {
      const dayRevenue = Number(row.revenue);
      const dayCogs = cogsByDay.get(row.day) || 0;
      const dayExpenses = expenseMap.get(row.day.slice(0, 10)) || 0;
      return {
        date: row.day.slice(0, 10),
        orders_count: row.orders_count,
        revenue: money(dayRevenue),
        cogs: money(dayCogs),
        gross_profit: money(dayRevenue - dayCogs),
        expenses: money(dayExpenses),
        net_profit: money(dayRevenue - dayCogs - dayExpenses),
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date));

  const grossProfit = money(revenue - cogs);
  const netProfit = money(grossProfit - expensesTotal);
  // Labour is restaurant-wide: shifts carry no branch, and a worker may move
  // between branches in one shift.
  const labor = await laborForRange(restaurantId, from, to);
  const budget = await budgetForRange(restaurantId, branchId, from, to);

  return {
    date: from === to ? from : from,
    from,
    to,
    days: daysBetween(from, to),
    branch_id: branchId,
    revenue: money(revenue),
    collected: money(sales.collected),
    refunded: money(sales.refunded),
    orders_count: sales.orders_count,
    cogs: money(cogs),
    gross_profit: grossProfit,
    gross_margin_pct: pct(grossProfit, revenue),
    expenses: {
      total: expensesTotal,
      electricity,
      by_category: byCategory,
    },
    net_profit: netProfit,
    net_margin_pct: pct(netProfit, revenue),
    // The old net_profit stays as it was: a salaries line in daily_expenses is
    // already inside expenses, and adding labour to net would count it twice.
    labor: {
      ...labor,
      // Shifts carry no branch, so this number is always restaurant-wide. The
      // scope makes that clear next to a branch-filtered P&L.
      scope: "restaurant",
      branch_id: null,
      pct_of_sales: pct(labor.cost, revenue),
      net_after_labor: money(netProfit - labor.cost),
    },
    items_with_recipe: withRecipe,
    items_without_recipe: [...withoutRecipe.values()],
    top_materials: topMaterials,
    trend,
    budget: {
      has_budget: budget.has_budget,
      revenue: budgetLine(budget.categories.revenue, revenue),
      food_cost: budgetLine(budget.categories.food_cost, cogs),
      overhead: budgetLine(budget.categories.overhead, expensesTotal),
      labor: budgetLine(budget.categories.labor, labor.cost),
    },
  };
}

/**
 * GET /api/reports/branches?from=&to=&branch_id=
 * Atlas phase 9: the same P&L for every branch, side by side, with the late
 * tables of each branch. Labour is not here: shifts carry no branch.
 */
async function branchesConsolidated(req, res) {
  const { from, to } = plRange(req.query);
  if (!isIsoDate(from) || !isIsoDate(to) || from > to) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid date" } });
  }
  if (daysBetween(from, to) > MAX_DAYS) {
    return res
      .status(400)
      .json({ error: { code: "validation_error", message: "range is longer than a year" } });
  }

  try {
    const asked = req.query.branch_id || null;
    if (asked) {
      const check = await pool.query(
        "SELECT 1 FROM branches WHERE id = $1 AND restaurant_id = $2",
        [asked, req.restaurant_id]
      );
      if (check.rows.length === 0) {
        return res
          .status(400)
          .json({ error: { code: "validation_error", message: "invalid branch for this restaurant" } });
      }
    }
    const branches = await pool.query(
      `SELECT id, name FROM branches
        WHERE restaurant_id = $1 AND is_active = TRUE
          AND ($2::uuid IS NULL OR id = $2::uuid)
        ORDER BY name`,
      [req.restaurant_id, asked]
    );
    const settingsRes = await pool.query("SELECT settings FROM restaurants WHERE id = $1", [
      req.restaurant_id,
    ]);
    const settings = settingsRes.rows[0] ? settingsRes.rows[0].settings || {} : {};
    const attention = Number((settings.alerts || {}).overdue_minutes) || 20;

    const rows = [];
    for (const branch of branches.rows) {
      const pl = await computePl(req.restaurant_id, branch.id, from, to);
      // A table whose oldest open bill passed the attention limit.
      const late = await pool.query(
        `SELECT COUNT(DISTINCT o.table_id)::int AS c
           FROM orders o
           JOIN tables t ON t.id = o.table_id
          WHERE o.restaurant_id = $1 AND o.branch_id = $2
            AND o.payment_status <> 'paid'
            AND o.status NOT IN ('cancelled', 'paid', 'refunded', 'voided')
            AND o.created_at < now() - make_interval(mins => $3::int)`,
        [req.restaurant_id, branch.id, attention]
      );
      rows.push({
        branch_id: branch.id,
        name: branch.name,
        orders_count: pl.orders_count,
        revenue: pl.revenue,
        cogs: pl.cogs,
        gross_profit: pl.gross_profit,
        gross_margin_pct: pl.gross_margin_pct,
        expenses: pl.expenses.total,
        net_profit: pl.net_profit,
        net_margin_pct: pl.net_margin_pct,
        late_tables: late.rows[0].c,
      });
    }

    const sum = (key) => money(rows.reduce((total, row) => total + Number(row[key] || 0), 0));
    const totals = {
      orders_count: rows.reduce((total, row) => total + Number(row.orders_count || 0), 0),
      revenue: sum("revenue"),
      cogs: sum("cogs"),
      gross_profit: sum("gross_profit"),
      expenses: sum("expenses"),
      net_profit: sum("net_profit"),
      late_tables: rows.reduce((total, row) => total + Number(row.late_tables || 0), 0),
    };
    totals.gross_margin_pct = pct(totals.gross_profit, totals.revenue);
    totals.net_margin_pct = pct(totals.net_profit, totals.revenue);

    res.json({ from, to, days: daysBetween(from, to), branch_id: asked, branches: rows, totals });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function dailyPl(req, res) {
  const { from, to } = plRange(req.query);
  if (!isIsoDate(from) || !isIsoDate(to) || from > to) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid date" } });
  }
  if (daysBetween(from, to) > MAX_DAYS) {
    return res
      .status(400)
      .json({ error: { code: "validation_error", message: "range is longer than a year" } });
  }
  const branch = await resolveBranch(req, res);
  if (!branch.valid) return;

  try {
    res.json(await computePl(req.restaurant_id, branch.branchId, from, to));
  } catch (err) {
    handleError(res, err, req);
  }
}

async function listDailyExpenses(req, res) {
  const date = req.query.date || todayInZone();
  if (!isIsoDate(date)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid date" } });
  }
  const branch = await resolveBranch(req, res);
  if (!branch.valid) return;
  try {
    const result = await pool.query(
      `SELECT e.id, e.expense_date, e.category, e.amount, e.note, e.branch_id, b.name AS branch_name,
              e.created_at
         FROM daily_expenses e
         LEFT JOIN branches b ON b.id = e.branch_id
        WHERE e.restaurant_id = $1 AND e.expense_date = $2::date
          AND ($3::uuid IS NULL OR e.branch_id = $3::uuid)
        ORDER BY e.created_at DESC`,
      [req.restaurant_id, date, branch.branchId]
    );
    res.json({
      date,
      expenses: result.rows.map((r) => ({ ...r, amount: money(r.amount) })),
      total: money(result.rows.reduce((sum, r) => sum + Number(r.amount), 0)),
    });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function createDailyExpense(req, res) {
  const body = req.body || {};
  const date = body.date || body.expense_date || todayInZone();
  const category = String(body.category || "").toLowerCase();
  const amount = Number(body.amount);
  const note = body.note == null ? null : String(body.note).trim().slice(0, 200);
  if (!isIsoDate(date)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid date" } });
  }
  if (!EXPENSE_CATEGORIES.includes(category)) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid category" } });
  }
  if (!Number.isFinite(amount) || amount <= 0 || amount > 10000000) {
    return res.status(400).json({ error: { code: "validation_error", message: "invalid amount" } });
  }
  const branch = await resolveBranch(req, res);
  if (!branch.valid) return;
  try {
    const result = await pool.query(
      `INSERT INTO daily_expenses (restaurant_id, branch_id, expense_date, category, amount, note, created_by)
       VALUES ($1, $2, $3::date, $4, $5, $6, $7)
       RETURNING id, expense_date, category, amount, note, branch_id`,
      [req.restaurant_id, branch.branchId, date, category, amount, note, req.user?.sub || null]
    );
    res.status(201).json({ expense: { ...result.rows[0], amount: money(result.rows[0].amount) } });
  } catch (err) {
    handleError(res, err, req);
  }
}

async function deleteDailyExpense(req, res) {
  try {
    const result = await pool.query(
      "DELETE FROM daily_expenses WHERE id = $1 AND restaurant_id = $2 RETURNING id",
      [req.params.id, req.restaurant_id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: "not_found", message: "expense not found" } });
    }
    res.json({ deleted: true });
  } catch (err) {
    handleError(res, err, req);
  }
}

module.exports = {
  dailyPl,
  listDailyExpenses,
  createDailyExpense,
  deleteDailyExpense,
  computePl,
  branchesConsolidated,
  lotCostsByMaterial,
  materialFallbackCosts,
  plRange,
  daysBetween,
  EXPENSE_CATEGORIES,
};
