// Vercel function entry (plain JS on purpose): re-export the esbuild bundle.
// A .ts entry makes @vercel/node compile/trace raw source, which then tries
// to load @workspace/api-zod/src/index.ts at runtime (ERR_MODULE_NOT_FOUND).
// dist/app.mjs has workspace TS inlined by build.mjs during buildCommand.
import app from "../dist/app.mjs";

export default app;
