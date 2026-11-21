"use strict";

/**
 * Swagger UI على /api/docs من ../docs/openapi.yaml (§13).
 * المواصفة تُخدَم كما هي ويقرأها المتصفح، فلا حاجة لمحلّل YAML في الخادم.
 */
const path = require("node:path");
const express = require("express");
const swaggerUi = require("swagger-ui-express");

const specPath = path.join(__dirname, "openapi.yaml");
const router = express.Router();

router.get("/openapi.yaml", (req, res) => {
  res.type("application/yaml").sendFile(specPath);
});

router.use(swaggerUi.serve);
router.get(
  "/",
  swaggerUi.setup(undefined, {
    customSiteTitle: "RMan API",
    swaggerOptions: {
      url: "/api/docs/openapi.yaml",
      displayRequestDuration: true,
      persistAuthorization: true,
    },
  })
);

module.exports = router;
