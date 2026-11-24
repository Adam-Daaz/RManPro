"use strict";

module.exports = {
  ...require("./auth-login"),
  ...require("./modifier-group-create"),
  ...require("./modifier-option-create"),
  ...require("./order-create"),
  ...require("./order-status"),
  ...require("./payment-create"),
  ...require("./refund-create"),
  ...require("./shift"),
  ...require("./inventory"),
  ...require("./discount"),
  ...require("./split"),
  ...require("./print"),
  ...require("./admin"),
};
