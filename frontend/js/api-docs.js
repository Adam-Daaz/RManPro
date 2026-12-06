"use strict";

// Swagger UI bundles are served by swagger-ui-express on /api/docs (same origin).
if (typeof SwaggerUIBundle === "function") {
  SwaggerUIBundle({
    url: "/api/docs/openapi.yaml",
    dom_id: "#swaggerContainer",
    deepLinking: true,
    presets: [SwaggerUIBundle.presets.apis, window.SwaggerUIStandalonePreset],
    plugins: [SwaggerUIBundle.plugins.DownloadUrl],
    layout: "StandaloneLayout",
    customSiteTitle: "RMan API Documentation",
  });
}

// Endpoint categories overview
const endpoints = {
  auth: ["POST /api/auth/login", "POST /api/auth/refresh", "POST /api/auth/logout"],
  orders: [
    "POST /api/orders",
    "PATCH /api/orders/:id/status",
    "PATCH /api/orders/:id/pay",
    "GET /api/orders/:id/status-history",
  ],
  payments: [
    "POST /api/orders/:id/payments",
    "GET /api/orders/:id/payments",
    "POST /api/orders/:id/refund",
    "GET /api/refunds",
    "PATCH /api/refunds/:id/approve",
  ],
  modifiers: [
    "GET /api/menu/modifier-groups",
    "POST /api/menu/modifier-groups",
    "PATCH /api/menu/modifier-groups/:id",
    "DELETE /api/menu/modifier-groups/:id",
  ],
  inventory: ["GET /api/inventory", "POST /api/inventory/deduct", "GET /api/inventory/alerts"],
  shifts: [
    "GET /api/shifts/current",
    "POST /api/shifts/open",
    "POST /api/shifts/:id/close",
    "GET /api/shifts",
    "GET /api/shifts/:id/orders",
  ],
  dashboard: ["GET /api/dashboard/overview", "GET /api/dashboard/recent-orders"],
};

const container = document.getElementById("endpointList");

function renderEndpoints() {
  let html = "";
  Object.keys(endpoints).forEach((group) => {
    html += `<div class="group"><h3>${group}</h3>`;
    endpoints[group].forEach((endpoint) => {
      html += `<div class="endpoint"><span class="method">/${endpoint.split("/")[1]}</span><span class="path">${endpoint}</span></div>`;
    });
    html += `</div>`;
  });
  container.innerHTML = html;
}

renderEndpoints();

if (window.RManI18n && window.RManI18n.onChange) {
  window.RManI18n.onChange(renderEndpoints);
}
