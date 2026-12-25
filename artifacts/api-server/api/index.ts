// Vercel function entry: import the esbuild bundle (dist/app.mjs, built by
// `pnpm run build` via build.mjs) instead of raw TypeScript source.
// Workspace packages (@workspace/api-zod, @workspace/db) export .ts files,
// which Node cannot load at runtime (ERR_MODULE_NOT_FOUND); esbuild bundles
// them into dist/app.mjs.
// @ts-ignore - dist/app.mjs is generated at build time, no type declarations
import app from "../dist/app.mjs";

export default app;
