import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createDb } from "./db.js";
import { AuthError, createIdentity } from "./auth.js";

describe("IdentityModule (users + recovery_key + mcp_tokens atrás de uma única seam)", () => {
  it("cobre registro, conflito 409, login, sessão JWT, rotação/reset de recovery key, preferências e ciclo de vida de mcp_tokens", async () => {
    let nowMs = Date.parse("2026-12-16T10:00:00.000Z");
    const db = await createDb("sqlite::memory:");
    const identity = createIdentity(db, "segredo-super-forte-identity-test-2026", {
      now: () => new Date(nowMs),
    });

    try {
      // Registro + autenticação de sessão
      const reg = await identity.register({
        name: "Emanuell",
        email: "Emanuell@Folio.App",
        password: "SenhaInicial123!",
      });
      assert.equal(reg.user.email, "emanuell@folio.app");
      assert.ok(reg.recoveryKey.startsWith("fl_rec_"));

      const sessionUser = await identity.authenticateSession(reg.token);
      assert.deepEqual(sessionUser, reg.user);
      assert.equal(await identity.authenticateSession("token-invalido"), null);

      // Conflito de e-mail case-insensitive
      await assert.rejects(
        () => identity.register({ name: "Outro", email: "emanuell@folio.app", password: "OutraSenha123!" }),
        (err: unknown) => err instanceof AuthError && err.statusCode === 409
      );

      // Login inválido -> 401
      await assert.rejects(
        () => identity.login("emanuell@folio.app", "errada"),
        (err: unknown) => err instanceof AuthError && err.statusCode === 401
      );

      // Reset de senha via recovery key rotaciona a chave
      const reset = await identity.resetPasswordWithKey({
        email: "emanuell@folio.app",
        recoveryKey: reg.recoveryKey,
        newPassword: "NovaSenha456!",
      });
      assert.notEqual(reset.newRecoveryKey, reg.recoveryKey);

      // Chave antiga não funciona mais
      await assert.rejects(
        () =>
          identity.resetPasswordWithKey({
            email: "emanuell@folio.app",
            recoveryKey: reg.recoveryKey,
            newPassword: "Outra789!",
          }),
        (err: unknown) => err instanceof AuthError && err.statusCode === 401
      );

      const loggedIn = await identity.login("emanuell@folio.app", "NovaSenha456!");
      assert.equal(loggedIn.user.id, reg.user.id);

      // Preferências atômicas
      const updated = await identity.updatePreferences(reg.user.id, {
        name: "Emanuell P.",
        theme: "dark",
      });
      assert.equal(updated.name, "Emanuell P.");
      assert.equal(updated.theme, "dark");

      // Ciclo de vida MCP tokens + lastUsedAt + revogação
      const created = await identity.createMcpToken(reg.user.id, "Grok Bot");
      assert.ok(created.rawToken.startsWith("fl_live_"));
      assert.equal(created.token.lastUsedAt, null);

      nowMs += 60_000;
      const mcpAuth = await identity.authenticateMcpToken(created.rawToken);
      assert.deepEqual(mcpAuth, { userId: reg.user.id });

      const tokensAfterUse = await identity.listMcpTokens(reg.user.id);
      assert.equal(tokensAfterUse.length, 1);
      assert.equal(tokensAfterUse[0].lastUsedAt, "2026-12-16T10:01:00.000Z");

      await identity.deleteMcpToken(reg.user.id, created.token.id);
      assert.equal(await identity.authenticateMcpToken(created.rawToken), null);
    } finally {
      await db.close();
    }
  });
});
