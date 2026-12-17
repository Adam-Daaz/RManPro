"use strict";

const { computeAll, roundToNearest5, normalizeTargets } = require("../src/lib/recipe-cost");

function material(id, over = {}) {
  return { id, name: id, unit: "g", unit_cost: 0, conversion_factor: 1, yield_pct: 100, ...over };
}

function dish(over = {}) {
  return {
    id: "r1",
    name: "Dish",
    kind: "dish",
    price: 0,
    waste_rate_pct: 0,
    extra_labor: 0,
    extra_packaging: 0,
    extra_overhead: 0,
    portion_mode: "count",
    servings_per_batch: 1,
    ...over,
  };
}

function compute(recipes, lines, materials, targets) {
  return computeAll({
    recipes,
    lines,
    materials: new Map(materials.map((m) => [m.id, m])),
    targets: targets || {},
  });
}

describe("recipe cost engine", () => {
  test("AP 0.10/g, EP 200 g, yield 80% => AP qty 250, EP price 0.125, line cost 25", () => {
    const res = compute(
      [dish()],
      [{ recipe_id: "r1", material_id: "m1", qty: 200, group_type: "food" }],
      [material("m1", { unit_cost: 0.1, yield_pct: 80 })]
    );
    const line = res.items[0].lines[0];
    expect(line.ap_qty).toBeCloseTo(250, 6);
    expect(line.ep_price).toBeCloseTo(0.125, 6);
    expect(line.line_cost).toBeCloseTo(25, 6);
    expect(res.items[0].food_cost).toBeCloseTo(25, 6);
  });

  test("food 35 + pack 5 + waste 10% + labor 5 => waste 3.5, batch 48.5", () => {
    const res = compute(
      [dish({ waste_rate_pct: 10, extra_labor: 5 })],
      [
        { recipe_id: "r1", material_id: "food", qty: 1, group_type: "food" },
        { recipe_id: "r1", material_id: "pack", qty: 1, group_type: "pack" },
      ],
      [material("food", { unit_cost: 35 }), material("pack", { unit_cost: 5 })]
    );
    const item = res.items[0];
    expect(item.food_cost).toBeCloseTo(35, 6);
    expect(item.packaging_cost).toBeCloseTo(5, 6);
    expect(item.waste_cost).toBeCloseTo(3.5, 6);
    expect(item.batch_cost).toBeCloseTo(48.5, 6);
  });

  test("4 portions at price 40 => 12.125 / 21.875% / 30.3125% / 27.875 / ideal 29.1667", () => {
    const res = compute(
      [dish({ price: 40, waste_rate_pct: 10, extra_labor: 5, servings_per_batch: 4 })],
      [
        { recipe_id: "r1", material_id: "food", qty: 1, group_type: "food" },
        { recipe_id: "r1", material_id: "pack", qty: 1, group_type: "pack" },
      ],
      [material("food", { unit_cost: 35 }), material("pack", { unit_cost: 5 })],
      { fc_pct: 30, tc_pct: 35, pricing_constant: 0.4 }
    );
    const item = res.items[0];
    expect(item.portion_cost).toBeCloseTo(12.125, 4);
    expect(item.fc_pct).toBeCloseTo(21.875, 4);
    expect(item.tc_pct).toBeCloseTo(30.3125, 4);
    expect(item.margin).toBeCloseTo(27.875, 4);
    expect(item.ideal_price).toBeCloseTo(29.1667, 4);
    expect(item.suggested_price).toBe(40);
  });

  test("saved suggested price = round5(max(portion cost / 0.40, price))", () => {
    expect(roundToNearest5(12.5)).toBe(15);
    expect(roundToNearest5(12.4)).toBe(10);
    const res = compute(
      [dish({ price: 10, servings_per_batch: 4 })],
      [{ recipe_id: "r1", material_id: "food", qty: 1, group_type: "food" }],
      [material("food", { unit_cost: 35 })]
    );
    // portion cost 8.75; 8.75 / 0.40 = 21.875 -> nearest 5 = 20
    expect(res.items[0].suggested_price).toBe(20);
  });

  test("weight mode: output 1000 g, serving 250 g => 4 portions; serving 0 => no portions", () => {
    const ok = compute(
      [dish({ portion_mode: "weight", output_qty: 1000, portion_size: 250 })],
      [{ recipe_id: "r1", material_id: "food", qty: 1000, group_type: "food" }],
      [material("food", { unit_cost: 0.04 })]
    );
    expect(ok.items[0].portions).toBeCloseTo(4, 4);
    expect(ok.items[0].portion_cost).toBeCloseTo(10, 4);

    const zero = compute(
      [dish({ portion_mode: "weight", output_qty: 1000, portion_size: 0 })],
      [{ recipe_id: "r1", material_id: "food", qty: 1000, group_type: "food" }],
      [material("food", { unit_cost: 0.04 })]
    );
    expect(zero.items[0].portions).toBeNull();
    expect(zero.items[0].portion_cost).toBeNull();
    expect(zero.items[0].alerts.some((a) => a.code === "estimated_output")).toBe(true);
  });

  test("sub-recipe lines use the child portion cost and a basic prep shows cost per 100", () => {
    const recipes = [
      dish({ id: "sauce", name: "Sauce", kind: "basic_prep", portion_mode: "weight", output_qty: 1000, output_unit: "g", waste_rate_pct: 10 }),
      dish({ id: "dish", name: "Dish", price: 50, servings_per_batch: 2 }),
    ];
    const lines = [
      { recipe_id: "sauce", material_id: "m1", qty: 1000, group_type: "food" },
      { recipe_id: "dish", sub_recipe_id: "sauce", qty: 200, group_type: "food" },
    ];
    const res = compute(recipes, lines, [material("m1", { unit_cost: 0.1 })], { fc_pct: 30 });
    const sauce = res.byId.get("sauce");
    expect(sauce.has_error).toBe(false);
    expect(sauce.waste_cost).toBe(0);
    expect(sauce.batch_cost).toBeCloseTo(100, 4);
    expect(sauce.portion_cost).toBeCloseTo(0.1, 4);
    expect(sauce.cost_per_100).toBeCloseTo(10, 4);
    const main = res.byId.get("dish");
    expect(main.food_cost).toBeCloseTo(20, 4);
    expect(main.portion_cost).toBeCloseTo(10, 4);
  });

  test("self-reference and cycles set a red error alert and do not crash", () => {
    const self = compute(
      [dish({ id: "a", name: "A" })],
      [{ recipe_id: "a", sub_recipe_id: "a", qty: 1, group_type: "food" }],
      []
    );
    expect(self.items[0].has_error).toBe(true);
    expect(self.items[0].has_cycle).toBe(true);
    expect(self.items[0].alerts.some((a) => a.code === "cost_error" && a.severity === "red")).toBe(true);

    const loop = compute(
      [dish({ id: "a", name: "A" }), dish({ id: "b", name: "B", kind: "prep" })],
      [
        { recipe_id: "a", sub_recipe_id: "b", qty: 1, group_type: "food" },
        { recipe_id: "b", sub_recipe_id: "a", qty: 1, group_type: "food" },
      ],
      []
    );
    expect(loop.items.every((i) => i.has_error)).toBe(true);
  });

  test("changing a material price updates the recipe and its dependents", () => {
    const recipes = [
      dish({ id: "base", name: "Base", kind: "prep", servings_per_batch: 1 }),
      dish({ id: "dish", name: "Dish", servings_per_batch: 1 }),
    ];
    const lines = [
      { recipe_id: "base", material_id: "m1", qty: 10, group_type: "food" },
      { recipe_id: "dish", sub_recipe_id: "base", qty: 2, group_type: "food" },
    ];
    const before = compute(recipes, lines, [material("m1", { unit_cost: 1 })]);
    expect(before.byId.get("dish").food_cost).toBeCloseTo(20, 4);
    const after = compute(recipes, lines, [material("m1", { unit_cost: 2 })]);
    expect(after.byId.get("base").batch_cost).toBeCloseTo(20, 4);
    expect(after.byId.get("dish").food_cost).toBeCloseTo(40, 4);
  });

  test("normalizes missing targets to the defaults", () => {
    expect(normalizeTargets({})).toEqual({ fc_pct: 30, tc_pct: 35, pricing_constant: 0.4 });
  });
});
