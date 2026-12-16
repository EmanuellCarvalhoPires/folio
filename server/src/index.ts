import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import { loadConfig, type ServerConfig, type ServerConfigOverrides } from "./config.js";
import { createDb, type DbClient } from "./db.js";
import { createAiEventBus, createIdentity, type IdentityModule } from "./auth.js";
import { createLedger, type Ledger } from "./ledger.js";
import { createPluggyService, type ClockPort, type PluggyHttpClient, type PluggyService } from "./pluggy.js";
import { seedDemoIfEmpty } from "./seed.js";
import { registerApiRoutes } from "./api.js";
import { registerMcpRoute } from "./mcp.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function createApp(
  overrides?: ServerConfigOverrides & { pluggyClient?: PluggyHttpClient; clock?: ClockPort }
): Promise<{
  app: FastifyInstance;
  db: DbClient;
  identity: IdentityModule;
  ledger: Ledger;
  pluggy: PluggyService;
  config: ServerConfig;
}> {
  const config = loadConfig(process.env, overrides);
  const app = Fastify({ logger: false, trustProxy: config.trustProxy });
  const db = await createDb(config.databaseUrl);
  const identity = createIdentity(db, config.jwtSecret, {
    now: overrides?.clock ? () => overrides.clock!.now() : undefined,
  });
  const eventBus = createAiEventBus();
  const ledger = createLedger(db, eventBus, { clock: overrides?.clock });
  const pluggy = createPluggyService({
    db,
    ledger,
    config,
    client: overrides?.pluggyClient,
    clock: overrides?.clock,
  });

  if (config.seedDemo && config.demoPassword) {
    await seedDemoIfEmpty(db, config.demoPassword);
  }

  await app.register(cors, {
    origin: config.corsOrigins,
    credentials: true,
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "Mcp-Session-Id", "Accept"],
    exposedHeaders: ["Mcp-Session-Id"],
  });

  if (config.rateLimitEnabled) {
    await app.register(rateLimit, { global: false });
  }

  app.get("/health", async () => ({
    ok: true,
    service: "folio",
    version: "2.0.0",
    dbDriver: db.driver,
    timestamp: new Date().toISOString(),
  }));

  await registerApiRoutes(app, { ledger, pluggy, identity, config, eventBus });
  await registerMcpRoute(app, { identity, ledger, config });

  // Cron diário de segurança do Open Finance (ADR-0007): verifica a cada hora se há contas >23h sem sync
  let dailySyncTimer: NodeJS.Timeout | null = null;
  if (config.openFinanceDailySyncEnabled) {
    dailySyncTimer = setInterval(() => {
      pluggy.runDailySafetySync().catch(() => undefined);
    }, 60 * 60 * 1000);
    dailySyncTimer.unref();
  }

  // Em produção (Docker / VM Oracle), serve o frontend compilado web/dist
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
    if (dailySyncTimer) clearInterval(dailySyncTimer);
    await db.close();
  });

  return { app, db, identity, ledger, pluggy, config };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  createApp()
    .then(({ app, db, config }) => {
      return app.listen({ port: config.port, host: config.host }).then(() => {
        console.log(
          `[Folio] API + MCP prontos em http://${config.host}:${config.port} (env: ${config.nodeEnv}, db: ${db.driver}, reg: ${config.allowRegistration})`
        );
      });
    })
    .catch((err) => {
      console.error("[Folio] Erro fatal ao iniciar servidor:", (err as Error).message);
      process.exit(1);
    });
}
