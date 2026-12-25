import express, { type Express, type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import path from "path";
import fs from "fs";
import { pinoHttp } from "pino-http";
import { type IncomingMessage, type ServerResponse } from "http";
import router from "./routes/index.js";
import { logger } from "./lib/logger.js";

const app: Express = express();

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req: IncomingMessage) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res: ServerResponse) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);

// CORS: allow production domains and any Vercel preview (*.vercel.app), plus local dev.
const corsOrigin = (
  origin: string | undefined,
  callback: (err: Error | null, allow?: boolean) => void,
) => {
  if (!origin) return callback(null, true);
  try {
    const { hostname, protocol } = new URL(origin);
    const allowed =
      hostname === "thefashionxpress.com" ||
      hostname === "www.thefashionxpress.com" ||
      hostname.endsWith(".vercel.app") ||
      hostname === "localhost" ||
      hostname === "127.0.0.1";
    if (allowed && (protocol === "https:" || hostname === "localhost" || hostname === "127.0.0.1")) {
      return callback(null, true);
    }
  } catch { /* reject below */ }
  return callback(new Error(`CORS: origin not allowed: ${origin}`));
};
app.use(cors({ origin: corsOrigin, credentials: true }));
app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ extended: true, limit: "50mb" }));

// Serve uploaded files statically if they exist
const uploadsPath = path.join(process.cwd(), "public", "uploads");
if (fs.existsSync(uploadsPath)) {
  app.use("/uploads", express.static(uploadsPath));
}

// Safely determine current directory without relying solely on import.meta.dirname
const currentDir = typeof import.meta.dirname !== "undefined"
  ? import.meta.dirname
  : typeof __dirname !== "undefined"
  ? __dirname
  : process.cwd();

const publicPath = path.resolve(currentDir, "../../fashion-xpress/dist/public");
if (fs.existsSync(publicPath)) {
  app.use(express.static(publicPath, { redirect: false }));
}

// API Routes
app.use("/api", router);

// Root route handler for API-only deployments (e.g. Vercel)
app.get("/", (_req: Request, res: Response) => {
  res.json({
    name: "The Fashion Xpress API Server",
    status: "active",
    version: "1.0.0",
    message: "Server is running smoothly. Access endpoints under /api (e.g. /api/health)",
  });
});

// SPA fallback for client-side routing when frontend bundle is colocated
app.use((req: Request, res: Response, next: NextFunction) => {
  if (req.method !== "GET") {
    next();
    return;
  }
  if (req.path.startsWith("/api") || req.path.startsWith("/uploads")) {
    next();
    return;
  }

  const candidatePaths = [
    path.join(publicPath, "index.html"),
    path.resolve(process.cwd(), "artifacts/fashion-xpress/dist/public/index.html"),
    path.resolve(process.cwd(), "fashion-xpress/dist/public/index.html"),
    path.resolve(process.cwd(), "dist/public/index.html"),
    path.resolve(currentDir, "../fashion-xpress/dist/public/index.html"),
  ];

  const targetFile = candidatePaths.find((p) => fs.existsSync(p));

  if (!targetFile) {
    res.json({
      name: "The Fashion Xpress API Server",
      status: "active",
      path: req.path,
      endpoints: "/api",
    });
    return;
  }

  try {
    const htmlContent = fs.readFileSync(targetFile, "utf-8");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.status(200).send(htmlContent);
  } catch (err: any) {
    logger.error({ err, targetFile }, "Error reading SPA index.html");
    res.status(500).send("Error serving application");
  }
});

export default app;
