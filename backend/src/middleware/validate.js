"use strict";

/**
 * Wrap Zod schema validation for Express request body/params/query.
 * Usage: validate(schema, "body") or validate(schema, "params") or validate(schema, "query")
 * The `schema` argument must be a Zod schema (created with z.object(), z.string(), etc.).
 * Returns 400 with zod error details if invalid.
 */
function validate(schema, location = "body") {
  return (req, res, next) => {
    const data = req[location];
    if (!data) {
      return res.status(400).json({
        error: {
          code: "validation_error",
          message: `missing ${location} for validation`,
        },
      });
    }

    const result = schema.safeParse(data);
    if (!result.success) {
      return res.status(400).json({
        error: {
          code: "validation_error",
          message: "invalid input",
          details: result.error.format(),
        },
      });
    }

    // replace req[location] with the parsed/cleaned data
    req[location] = result.data;
    next();
  };
}

module.exports = { validate };