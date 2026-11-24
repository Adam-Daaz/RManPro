"use strict";

const express = require("express");

const { authorizeRoles } = require("../middleware/auth");
const { validate } = require("../middleware/validate");
const s = require("../schemas/admin");
const { listMenu } = require("../controllers/menu");
const c = require("../controllers/menu-admin");

// المصادقة تُطبَّق في app.js على كل /api. يُركَّب على /api/menu.
const router = express.Router();
const managers = authorizeRoles("manager", "admin");
const quick = authorizeRoles("chef", "cashier", "manager", "admin"); // إيقاف صنف نفد بسرعة

router.get("/", listMenu); // ما يعرضه الـ POS

router.get("/categories", managers, c.listCategories);
router.post("/categories", managers, validate(s.categoryCreateSchema), c.createCategory);
router.patch("/categories/reorder", managers, validate(s.categoryReorderSchema), c.reorderCategories); // قبل "/:id"
router.patch("/categories/:id", managers, validate(s.categoryUpdateSchema), c.updateCategory);
router.delete("/categories/:id", managers, c.deleteCategory);

router.get("/items", managers, c.listItems);
router.post("/items", managers, validate(s.itemCreateSchema), c.createItem);
router.patch("/items/:id/toggle", quick, validate(s.itemToggleSchema), c.toggleItem);
router.get("/items/:id/recipe", managers, c.getRecipe);
router.put("/items/:id/recipe", managers, validate(s.recipeSchema), c.setRecipe);
router.patch("/items/:id", managers, validate(s.itemUpdateSchema), c.updateItem);
router.delete("/items/:id", managers, c.deleteItem);

module.exports = router;
