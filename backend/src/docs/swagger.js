"use strict";

/**
 * Swagger UI على /api/docs من ../docs/openapi.yaml (§13).
 * المواصفة تُخدَم كما هي ويقرأها المتصفح، فلا حاجة لمحلّل YAML في الخادم.
 */
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const swaggerUi = require("swagger-ui-express");
const config = require("../config");

const specPath = path.join(__dirname, "openapi.yaml");
const router = express.Router();

router.get("/openapi.yaml", (req, res) => {
  // The spec's info.version follows the app version from package.json.
  const spec = fs
    .readFileSync(specPath, "utf8")
    .replace(/^(\s*version:\s*).*$/m, `$1${config.version}`);
  res.type("application/yaml").send(spec);
});

router.use(swaggerUi.serve);
router.get(
  "/",
  swaggerUi.setup(undefined, {
    customSiteTitle: "RMan API",
    // Keep the phone viewport from panning sideways on wide endpoint blocks.
    customCss:
      "html,body{max-width:100%;overflow-x:hidden}" +
      "@supports (overflow-x:clip){html,body{overflow-x:clip}}" +
      ".swagger-ui .wrapper{max-width:100%;padding:0 10px}" +
      ".swagger-ui .opblock-body pre,.swagger-ui table{max-width:100%;overflow-x:auto}",
    swaggerOptions: {
      url: "/api/docs/openapi.yaml",
      displayRequestDuration: true,
      persistAuthorization: true,
    },
  })
);

module.exports = router;
