import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import simpleImportSort from "eslint-plugin-simple-import-sort";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "dist",
      "dist-*",
      "hosting",
      "hosting-*",
      "test-results",
      "playwright-report",
      "lib",
      "storybook-static",
      "node_modules",
      "reference",
      "tests/browser/vendor",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.browser } },
    plugins: { "simple-import-sort": simpleImportSort },
    rules: {
      // DECORUM order: packages → project paths → relative → styles, one blank line between groups.
      "simple-import-sort/imports": [
        "error",
        { groups: [["^node:", "^@?\\w"], ["^(src|stories)/"], ["^\\."], ["^\\u0000.*\\.s?css$", "\\.s?css$"]] },
      ],
      "simple-import-sort/exports": "error",
      "@typescript-eslint/consistent-type-imports": "error",
      "no-console": ["warn", { allow: ["error", "info", "warn"] }],
    },
  },
  {
    files: ["scripts/**", "*.config.*", ".storybook/**"],
    languageOptions: { globals: { ...globals.node } },
    rules: { "no-console": "off" },
  },
  prettier,
);
