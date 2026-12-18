import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/dist/**", "spikes/phase-0/**"] },
  {
    files: ["**/*.ts", "**/*.js"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
  },
);
