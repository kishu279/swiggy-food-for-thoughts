import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/coverage/**",
      "**/generated/**",
      "api/**",
    ],
  },
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
    },
  },
  {
    files: ["apps/**/*.ts", "apps/**/*.tsx", "packages/**/*.ts"],
    ignores: [
      "apps/api/src/config.ts",
      "apps/api/prisma.config.ts",
      "apps/api/test/**",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            'MemberExpression[object.name="process"][property.name="env"]',
          message:
            "process.env is only allowed in apps/api/src/config.ts and apps/api/prisma.config.ts.",
        },
        {
          selector:
            'CallExpression[callee.object.name="console"][callee.property.name="log"]',
          message: "Use pino logger instead of console.log outside scripts/.",
        },
      ],
    },
  },
  {
    files: [
      "apps/api/src/domain/**/*.ts",
      "apps/api/src/sim/**/*.ts",
      "apps/api/src/rng.ts",
      "packages/shared/src/**/*.ts",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            'MemberExpression[object.name="process"][property.name="env"]',
          message:
            "process.env is only allowed in apps/api/src/config.ts and apps/api/prisma.config.ts.",
        },
        {
          selector:
            'CallExpression[callee.object.name="console"][callee.property.name="log"]',
          message: "Use pino logger instead of console.log outside scripts/.",
        },
        {
          selector:
            'CallExpression[callee.object.name="Date"][callee.property.name="now"]',
          message:
            "Use injected Clock instead of Date.now() in domain/shared code.",
        },
        {
          selector: 'NewExpression[callee.name="Date"][arguments.length=0]',
          message:
            "Use injected Clock instead of argument-less new Date() in domain/shared code.",
        },
        {
          selector:
            'CallExpression[callee.object.name="Math"][callee.property.name="random"]',
          message:
            "Use injected seeded RNG instead of Math.random() in domain/shared code.",
        },
      ],
    },
  },
  {
    files: ["apps/web/**/*.ts", "apps/web/**/*.tsx"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            'MemberExpression[object.name="process"][property.name="env"]',
          message:
            "process.env is only allowed in apps/api/src/config.ts and apps/api/prisma.config.ts.",
        },
        {
          selector:
            'CallExpression[callee.object.name="console"][callee.property.name="log"]',
          message: "Use pino logger instead of console.log outside scripts/.",
        },
        {
          selector: 'JSXAttribute[name.name="dangerouslySetInnerHTML"]',
          message:
            "dangerouslySetInnerHTML is forbidden in apps/web to prevent XSS.",
        },
      ],
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["*apps/api*", "**/api/**", "../api/**", "../../api/**"],
              message: "apps/web cannot import from apps/api.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["packages/shared/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["node:*"],
              message:
                "packages/shared must stay browser-safe and cannot import node:* built-ins.",
            },
          ],
        },
      ],
    },
  },
  {
    files: [
      "scripts/simulate.ts",
      "scripts/calibrate.ts",
      "scripts/impact.ts",
      "scripts/impact-core.ts",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            'MemberExpression[object.name="process"][property.name="env"]',
          message:
            "P8 scripts must read env only via scripts/sim-env.ts (process.env forbidden here).",
        },
      ],
    },
  },
);
