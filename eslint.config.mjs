import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // P2 §4 rule 4: BU-scoped data is read and written only through actor-scoped repositories.
  // The Prisma client may be imported by repos, jobs, the run engine, auth and CLI/demo code only.
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: [
      "src/lib/repos/**",
      "src/lib/jobs/**",
      "src/lib/runs/**",
      "src/lib/auth/**",
      "src/lib/demo/**",
      "src/lib/db.ts",
      "src/**/*.test.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "@/lib/db", message: "Use an actor-scoped repository in src/lib/repos (SPEC_PHASE2 §4 rule 4)." },
          ],
          patterns: [
            {
              group: ["@/generated/prisma/*", "**/generated/prisma/*"],
              allowTypeImports: true,
              message: "Only types may be imported from the Prisma client outside src/lib/repos (SPEC_PHASE2 §4 rule 4).",
            },
          ],
        },
      ],
    },
  },
  // DESIGN_SPEC §3 / §10.1: colours come from src/styles/tokens.css only (scripts/check-raw-colors.mjs also covers CSS and class names).
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/**/*.test.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "Literal[value=/#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![0-9a-zA-Z_-])/]",
          message: "Raw hex colour: use a design token (src/styles/tokens.css, DESIGN_SPEC §3).",
        },
        {
          selector: "TemplateElement[value.raw=/#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![0-9a-zA-Z_-])/]",
          message: "Raw hex colour: use a design token (src/styles/tokens.css, DESIGN_SPEC §3).",
        },
      ],
    },
  },
  // Flow health hard rule (CLAUDE.md): the flow engine is pure and clock-injected.
  {
    files: ["src/lib/flows/**/*.ts"],
    ignores: ["src/lib/flows/**/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["node:*", "fs", "path", "child_process", "net", "http", "https"], message: "src/lib/flows is pure: no I/O (CLAUDE.md flow health rules)." },
            { group: ["@/lib/*", "@/generated/*", "next", "next/*", "react", "server-only", "pg-boss", "@prisma/*"], message: "src/lib/flows is pure: no framework, Prisma or app imports (CLAUDE.md flow health rules)." },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        { selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']", message: "src/lib/flows is clock-injected: take `now` from the caller." },
        { selector: "NewExpression[callee.name='Date'][arguments.length=0]", message: "src/lib/flows is clock-injected: take `now` from the caller." },
        {
          selector: "Literal[value=/#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![0-9a-zA-Z_-])/]",
          message: "Raw hex colour: use a design token (src/styles/tokens.css, DESIGN_SPEC §3).",
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
