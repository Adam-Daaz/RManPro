const js = require("@eslint/js");
const globals = require("globals");

/**
 * Flat config (ESLint 9) — dev-only gate used by `npm run lint` and CI.
 * The API is CommonJS with no build step (§3).
 */
module.exports = [
  {
    ignores: ["node_modules/**", "coverage/**", "src/docs/**"],
  },
  js.configs.recommended,
  {
    files: ["**/*.js"],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "commonjs",
      globals: {
        ...globals.node,
      },
    },
    rules: {
      "no-unused-vars": ["error", { argsIgnorePattern: "^_", caughtErrors: "none" }],
      "no-console": "off",
      eqeqeq: ["error", "smart"],
    },
  },
  {
    files: ["tests/**/*.js"],
    languageOptions: {
      globals: {
        ...globals.jest,
      },
    },
  },
];
