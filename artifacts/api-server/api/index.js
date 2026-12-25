// Vercel function entry (plain JS on purpose).
// Root/health are answered here BEFORE loading the Express bundle, so `/`
// can never 500 FUNCTION_INVOCATION_FAILED even if bundle/DB init fails.
// (Dark preview: /api/products worked but / crashed at function level,
//  while app.ts already had a root handler that never got reached.)
// Other routes lazily import the esbuild bundle (workspace TS inlined).
let appPromise;
function loadApp() {
  if (!appPromise) appPromise = import("../dist/app.mjs").then((m) => m.default);
  return appPromise;
}
const health = {
  name: "The Fashion Xpress API Server",
  status: "active",
  version: "1.0.0",
  message: "Server is running smoothly. Access endpoints under /api (e.g. /api/healthz)",
};
export default async function handler(req, res) {
  const pathname = new URL(req.url || "/", "http://localhost").pathname;
  if (pathname === "/" || pathname === "/api" || pathname === "/api/" ||
      pathname === "/api/health" || pathname === "/api/healthz") {
    res.statusCode = 200;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(pathname.includes("health") ? { status: "ok" } : health));
    return;
  }
  try {
    const app = await loadApp();
    return app(req, res);
  } catch (err) {
    console.error("API bundle failed to load", err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: "API failed to start" }));
    }
  }
}
