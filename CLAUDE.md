Default to using Bun instead of Node.js.

- Use `bun <file>` instead of `node <file>` or `ts-node <file>`
- Use `bun test` instead of `jest` or `vitest`
- Use `bun check` instead of `tsc --noEmit`
- Use `bun install` instead of `npm install` or `yarn install` or `pnpm install`
- Use `bun run <script>` instead of `npm run <script>`
- Bun automatically loads .env, so don't use dotenv.

## APIs

- Use `Bun.serve()` for HTTP. Don't use `express`.
- Prefer `Bun.file` over `node:fs` readFile/writeFile.

## Project rules

- The API contract lives in `docs/specs/001-image-optimization.md`. Change the spec first when behavior changes, then the code and tests.
- Keep the service stateless: no storage, database, or disk writes.
- Keep the code generic. Do not add project-specific names or logic.
- Tests generate their images with sharp (`test/fixtures.ts`). Do not commit binary fixtures.
- Run `bun test` and `bun check` before reporting a change as done.
