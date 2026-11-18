# packages/modules

One folder per module (for example `packages/modules/hiring`). Each module holds its services, tRPC routers and tests.

A module is a workspace package named `@solarhr/<module>` with the same `package.json`, `tsconfig.json`, `src/index.ts` and Vitest setup as the other packages. Business logic lives in services; routers and UI only call them.

Add a `vitest.config.ts` to each module (copy one from another package and change the project name); the root `vitest.config.ts` picks it up automatically.
