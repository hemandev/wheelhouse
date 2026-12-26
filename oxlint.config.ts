import { defineConfig } from "oxlint"
import core from "ultracite/oxlint/core"

// Ultracite's core preset, minus rules that only enforce a style this codebase does not use. Formatting itself is
// `bun fmt`'s job. Correctness rules stay on.
export default defineConfig({
  env: core.env,
  extends: [core],
  ignorePatterns: [
    ...(core.ignorePatterns ?? []),
    "ui/node_modules/**",
    "site/node_modules/**",
    "node_modules/**",
  ],
  rules: {
    // Style: one-line ifs, function declarations, ++, ternaries and negated conditions read fine here.
    curly: "off",
    "func-style": "off",
    "no-plusplus": "off",
    "no-nested-ternary": "off",
    "no-negated-condition": "off",
    "unicorn/no-negated-condition": "off",
    "unicorn/no-await-expression-member": "off",
    "unicorn/import-style": "off",
    "prefer-destructuring": "off",
    "typescript/parameter-properties": "off",
    "typescript/consistent-type-definitions": "off",
    "unicorn/numeric-separators-style": "off",
    // The regexes are ASCII-only, and the u flag changes escaping rules; named groups add noise to short patterns.
    "require-unicode-regexp": "off",
    "prefer-named-capture-group": "off",
    // Sequential awaits are deliberate (git writes, one skill after another); functions are hoisted on purpose.
    "no-await-in-loop": "off",
    "no-use-before-define": "off",
    // Dispatchers (the CLI, doctor) are long by nature; splitting them hides the flow.
    complexity: "off",
    "max-classes-per-file": "off",
    // `x == null` is the idiom for null or undefined.
    eqeqeq: ["error", "always", { null: "ignore" }],
    "no-eq-null": "off",
    // Timeouts and one-shot reads need a Promise constructor.
    "promise/avoid-new": "off",
    // False positives: records.find(root, slug) is not Array#find.
    "unicorn/no-array-method-this-argument": "off",
  },
  overrides: [
    {
      // The OpenCode plugin API and test doubles are untyped.
      files: [".opencode/**", "tests/**"],
      rules: {
        "typescript/no-explicit-any": "off",
        "require-await": "off",
        "no-loop-func": "off",
        "unicorn/consistent-function-scoping": "off",
        "typescript/no-dynamic-delete": "off",
        "unicorn/prefer-structured-clone": "off",
      },
    },
  ],
})
