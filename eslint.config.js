import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/dist/**", "spikes/phase-0/**"] },
  {
    files: ["**/*.ts", "**/*.js"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
  },
  {
    files: [
      "apps/**/*.mjs",
      "tests/browser/providers-check.mjs",
      "tests/browser/playground-check.mjs",
      "tests/browser/https-fixture.mjs",
      "examples/quickstart/index.mjs",
    ],
    extends: [js.configs.recommended],
    languageOptions: {
      globals: Object.fromEntries(
        [
          "Buffer",
          "console",
          "crypto",
          "structuredClone",
          "fetch",
          "process",
          "setTimeout",
          "URL",
          "URLSearchParams",
          "window",
        ].map((name) => [name, "readonly"]),
      ),
    },
  },
  {
    files: ["apps/providers/manual.mjs"],
    languageOptions: {
      globals: {
        document: "readonly",
        location: "readonly",
        Option: "readonly",
        FormData: "readonly",
      },
    },
  },
);
