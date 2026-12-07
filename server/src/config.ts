import crypto from "node:crypto";

export interface ServerConfig {
  nodeEnv: "development" | "production" | "test";
  isProduction: boolean;
  port: number;
  host: string;
  databaseUrl: string;
  jwtSecret: string;
  allowRegistration: boolean;
  seedDemo: boolean;
  demoPassword: string;
  corsOrigins: string[] | true;
  trustProxy: boolean;
  rateLimitEnabled: boolean;
  rateLimitMaxAuth: number;
  rateLimitMaxMcp: number;
  publicBaseUrl: string;
  pluggyClientId: string;
  pluggyClientSecret: string;
  pluggyWebhookSecret: string;
  openFinanceDailySyncEnabled: boolean;
}

export interface ServerConfigOverrides {
  nodeEnv?: "development" | "production" | "test";
  port?: number;
  host?: string;
  databaseUrl?: string;
  jwtSecret?: string;
  allowRegistration?: boolean;
  seedDemo?: boolean;
  demoPassword?: string;
  corsOrigin?: string;
  trustProxy?: boolean;
  rateLimitEnabled?: boolean;
  rateLimitMaxAuth?: number;
  rateLimitMaxMcp?: number;
  publicBaseUrl?: string;
  pluggyClientId?: string;
  pluggyClientSecret?: string;
  pluggyWebhookSecret?: string;
  openFinanceDailySyncEnabled?: boolean;
}

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === "") return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "yes") return true;
  if (normalized === "false" || normalized === "0" || normalized === "no") return false;
  return fallback;
}

function parseCorsOrigins(raw: string | undefined, isProduction: boolean): string[] | true {
  const val = (raw ?? "").trim();
  if (!val) {
    return isProduction ? [] : true;
  }
  if (val === "*") {
    return true;
  }
  return val
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
  overrides: ServerConfigOverrides = {}
): ServerConfig {
  const rawEnv = (overrides.nodeEnv ?? env.NODE_ENV ?? "development").trim().toLowerCase();
  const nodeEnv: ServerConfig["nodeEnv"] =
    rawEnv === "production" ? "production" : rawEnv === "test" ? "test" : "development";
  const isProduction = nodeEnv === "production";

  const rawJwt = (overrides.jwtSecret ?? env.JWT_SECRET ?? "").trim();
  if (isProduction && rawJwt.length < 32) {
    throw new Error(
      "Configuração inválida: JWT_SECRET é obrigatório em produção e deve ter pelo menos 32 caracteres."
    );
  }
  const jwtSecret = rawJwt.length >= 16 ? rawJwt : crypto.randomBytes(32).toString("hex");

  const allowRegistration =
    overrides.allowRegistration ?? parseBool(env.ALLOW_REGISTRATION, !isProduction);
  const seedDemo = overrides.seedDemo ?? parseBool(env.SEED_DEMO, !isProduction);
  const demoPassword = (overrides.demoPassword ?? env.DEMO_PASSWORD ?? "").trim();
  const databaseUrl = (overrides.databaseUrl ?? env.DATABASE_URL ?? "").trim();
  const port = overrides.port ?? Number(env.PORT || 3001);
  const host = (overrides.host ?? env.HOST ?? "0.0.0.0").trim();
  const trustProxy = overrides.trustProxy ?? parseBool(env.TRUST_PROXY, isProduction);
  const corsOrigins = parseCorsOrigins(overrides.corsOrigin ?? env.CORS_ORIGIN, isProduction);
  const rateLimitEnabled =
    overrides.rateLimitEnabled ?? parseBool(env.RATE_LIMIT_ENABLED, nodeEnv !== "test");
  const rateLimitMaxAuth = overrides.rateLimitMaxAuth ?? Number(env.RATE_LIMIT_MAX_AUTH || 20);
  const rateLimitMaxMcp = overrides.rateLimitMaxMcp ?? Number(env.RATE_LIMIT_MAX_MCP || 120);
  const publicBaseUrl = (overrides.publicBaseUrl ?? env.PUBLIC_BASE_URL ?? "").trim().replace(/\/+$/, "");
  const pluggyClientId = (overrides.pluggyClientId ?? env.PLUGGY_CLIENT_ID ?? "").trim();
  const pluggyClientSecret = (overrides.pluggyClientSecret ?? env.PLUGGY_CLIENT_SECRET ?? "").trim();
  const pluggyWebhookSecret = (overrides.pluggyWebhookSecret ?? env.PLUGGY_WEBHOOK_SECRET ?? "").trim();
  const openFinanceDailySyncEnabled =
    overrides.openFinanceDailySyncEnabled ?? parseBool(env.OPEN_FINANCE_DAILY_SYNC, nodeEnv !== "test");

  return {
    nodeEnv,
    isProduction,
    port,
    host,
    databaseUrl,
    jwtSecret,
    allowRegistration,
    seedDemo,
    demoPassword,
    corsOrigins,
    trustProxy,
    rateLimitEnabled,
    rateLimitMaxAuth,
    rateLimitMaxMcp,
    publicBaseUrl,
    pluggyClientId,
    pluggyClientSecret,
    pluggyWebhookSecret,
    openFinanceDailySyncEnabled,
  };
}
