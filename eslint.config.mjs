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
