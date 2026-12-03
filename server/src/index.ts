import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import fastifyStatic from "@fastify/static";
import { createDb, type DbClient } from "./db.js";
import { seedDemoIfEmpty } from "./seed.js";
import { registerApiRoutes } from "./api.js";
import { registerMcpRoute } from "./mcp.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function createApp(options?: { databaseUrl?: string; seedDemo?: boolean }): Promise<{ app: FastifyInstance; db: DbClient }> {
  const app = Fastify({ logger: false });
  const db = await createDb(options?.databaseUrl);

  const shouldSeed = options?.seedDemo ?? process.env.SEED_DEMO !== "false";
  if (shouldSeed) {
    await seedDemoIfEmpty(db);
  }

  const corsOrigin = process.env.CORS_ORIGIN || "*";
  await app.register(cors, {
    origin: corsOrigin === "*" ? true : corsOrigin.split(",").map((s) => s.trim()),
    credentials: true,
  });

  app.get("/health", async () => ({
    ok: true,
    service: "folio",
    version: "2.0.0",
    dbDriver: db.driver,
    timestamp: new Date().toISOString(),
  }));

  await registerApiRoutes(app, db);
  await registerMcpRoute(app, db);

  // Em produção (Docker / Grok Builder), serve o frontend compilado web/dist
  const webDist = path.resolve(__dirname, "../../web/dist");
  if (fs.existsSync(webDist)) {
    await app.register(fastifyStatic, { root: webDist, prefix: "/" });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/") || req.url.startsWith("/mcp")) {
        return reply.code(404).send({ error: "Rota não encontrada." });
      }
      return reply.sendFile("index.html");
    });
  }

  app.addHook("onClose", async () => {
    await db.close();
  });

  return { app, db };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 3001);
  const host = process.env.HOST || "0.0.0.0";
  createApp().then(({ app, db }) => {
    app.listen({ port, host }).then(() => {
      console.log(`[Folio] API + MCP prontos em http://${host}:${port} (db: ${db.driver})`);
    });
  });
}
