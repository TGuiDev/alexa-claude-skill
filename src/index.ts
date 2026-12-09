import express from "express";
import { ExpressAdapter } from "ask-sdk-express-adapter";
import { buildSkill } from "./skill.js";
import { config, serverToolsEnabled } from "./config.js";
import { passphraseEnabled } from "./security.js";

const app = express();
app.set("trust proxy", true);

// Log de acesso: método, caminho, status e tempo (nunca o corpo da requisição).
app.use((req, res, next) => {
  const started = Date.now();
  res.on("finish", () => {
    if (req.path === "/health") return;
    const ip = req.get("cf-connecting-ip") ?? req.ip;
    console.log(`${req.method} ${req.path} ${res.statusCode} ${Date.now() - started}ms ip=${ip}`);
  });
  next();
});
const adapter = new ExpressAdapter(buildSkill(), config.verifySignature, config.verifySignature);

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.post("/alexa", adapter.getRequestHandlers());

const server = app.listen(config.port, () => {
  console.log(`Skill Alexa + Claude ouvindo na porta ${config.port} (modelo ${config.model})`);
  if (!config.verifySignature) console.warn("ATENÇÃO: verificação de assinatura da Alexa DESATIVADA.");
  if (!config.skillId) console.warn("ALEXA_SKILL_ID não definido: qualquer skill pode chamar este endpoint.");

  if (!serverToolsEnabled()) {
    console.log("Ações no servidor desativadas (defina DOKPLOY_URL, DOKPLOY_API_KEY e ALEXA_SKILL_ID).");
    return;
  }
  console.log("Ações no servidor ATIVADAS via Dokploy.");
  if (config.allowedUserIds.length === 0) {
    console.warn("ALLOWED_USER_IDS vazio: qualquer conta Alexa com acesso à skill pode agir no servidor.");
  }
  console.log(
    passphraseEnabled()
      ? "Exclusões ativadas (protegidas por palavra de acesso)."
      : "Exclusões desativadas (ACCESS_PHRASE ausente ou com menos de 8 letras).",
  );
});

// Ao desligar o container, fecha as sessões abertas do Claude Code.
process.on("SIGTERM", async () => {
  if (config.backend === "cli") (await import("./claude-cli.js")).closeAllSessions();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
});
