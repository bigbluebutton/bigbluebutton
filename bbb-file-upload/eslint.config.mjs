import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "max-len": ["error", { code: 136, ignoreComments: false }],
      "max-statements-per-line": ["error", { max: 1 }],
      "one-var": ["error", "never"],
    },
  },
);
