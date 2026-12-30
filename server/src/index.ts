import "./config.js";
import express, { type ErrorRequestHandler } from "express";
import cors from "cors";
import helmet from "helmet";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { openDb, getDbPath } from "./db.js";
import { createRouter } from "./routes.js";
import { runDueSchedules } from "./schedule.js";
import { runDailyBackup, backupConfig } from "./backup.js";
import { seedAdminFromEnv } from "./seed.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 4000;

if (process.env.ALLOW_OPEN_REGISTRATION === "true") {
  console.warn(
    "SECURITY WARNING: ALLOW_OPEN_REGISTRATION is enabled. Anyone can create accounts and households. Use only in trusted development environments; disable in production."
  );
}

const db = openDb();
seedAdminFromEnv(db);
const userCount = (
  db.prepare("SELECT COUNT(*) AS c FROM users").get() as { c: number }
).c;
if (
  userCount === 0 &&
  !process.env.ADMIN_USERNAME &&
  !process.env.ADMIN_EMAIL
) {
  console.warn(
    "No users in the database. Set ADMIN_USERNAME and ADMIN_PASSWORD (and restart) to create the first admin, or set ALLOW_OPEN_REGISTRATION=true for development only."
  );
}
const app = express();

/**
 * Behind a reverse proxy (Nginx Proxy Manager, SWAG, Caddy, Traefik...), set
 * TRUST_PROXY to the number of proxies in front of the app (usually 1) so rate
 * limits see each visitor's real IP instead of the proxy's. Leave it unset when
 * browsers connect straight to this server, or anyone could fake their IP.
 */
const trustProxyRaw = process.env.TRUST_PROXY?.trim();
if (trustProxyRaw) {
  if (/^\d+$/.test(trustProxyRaw)) {
    app.set("trust proxy", Number(trustProxyRaw));
  } else if (trustProxyRaw === "true") {
    console.warn(
      "TRUST_PROXY=true trusts every hop; set it to the number of proxies (e.g. 1) instead."
    );
    app.set("trust proxy", 1);
  } else {
    // Subnets / named ranges, e.g. "loopback, 172.16.0.0/12".
    app.set(
      "trust proxy",
      trustProxyRaw.split(",").map((v) => v.trim())
    );
  }
}

const corsOriginRaw = process.env.CORS_ORIGIN;
const corsOrigin: boolean | string | string[] =
  corsOriginRaw === undefined || corsOriginRaw === ""
    ? false
    : corsOriginRaw.includes(",")
      ? corsOriginRaw.split(",").map((s) => s.trim())
      : corsOriginRaw;

app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        "default-src": ["'self'"],
        "script-src": ["'self'"],
        "style-src": ["'self'"],
        "img-src": ["'self'", "data:"],
        "font-src": ["'self'"],
        "connect-src": ["'self'"],
        "object-src": ["'none'"],
        "frame-ancestors": ["'none'"],
        "form-action": ["'self'"],
        // Helmet adds upgrade-insecure-requests by default, which makes
        // browsers fetch the app's own scripts over https:// and leaves a blank
        // page when it's opened by plain http:// on a home network. With TLS in
        // front, every request is already https, so it isn't needed.
        "upgrade-insecure-requests": null,
      },
    },
  })
);
app.use(
  cors({
    origin: corsOrigin,
    credentials: true,
  })
);
app.use(express.json({ limit: "256kb" }));
app.use(createRouter(db));

const staticDir = path.join(__dirname, "..", "public");
if (fs.existsSync(staticDir)) {
  app.use(express.static(staticDir));
  app.get("/{*path}", (req, res, next) => {
    if (req.path.startsWith("/api")) {
      next();
      return;
    }
    res.sendFile(path.join(staticDir, "index.html"));
  });
}
const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  console.error("Unhandled server error:", err);
  if (res.headersSent) return;
  res.status(500).json({ error: "Internal server error" });
};
app.use(errorHandler);

app.listen(PORT, (err) => {
  if (err) throw err;
  console.log(`Envelope budget API listening on port ${PORT}`);
  console.log(`Database: ${getDbPath()}`);
  if (corsOrigin === false) {
    console.log(
      "CORS: disabled (same-origin only). Set CORS_ORIGIN to allow other browser origins."
    );
  }
});

/** Run monthly schedules on an interval (server local date). */
const SCHEDULE_TICK_MS = 60_000;
setInterval(() => {
  try {
    runDueSchedules(db);
  } catch (e) {
    console.error("Scheduled transactions:", e);
  }
  runDailyBackup(db).catch((e) => console.error("Backup failed:", e));
}, SCHEDULE_TICK_MS);
const bc = backupConfig();
if (bc) {
  console.log(`Daily backups: ${bc.dir} (keeping ${bc.keep})`);
}
setTimeout(() => {
  try {
    runDueSchedules(db);
  } catch (e) {
    console.error("Scheduled transactions (startup):", e);
  }
}, 10_000);
