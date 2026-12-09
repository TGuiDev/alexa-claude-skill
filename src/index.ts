import express from "express";
import { ExpressAdapter } from "ask-sdk-express-adapter";
import { buildSkill } from "./skill.js";
import { config } from "./config.js";

const app = express();
const adapter = new ExpressAdapter(buildSkill(), config.verifySignature, config.verifySignature);

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.post("/alexa", adapter.getRequestHandlers());

app.listen(config.port, () => {
  console.log(`Skill Alexa + Claude ouvindo na porta ${config.port} (modelo ${config.model})`);
  if (!config.verifySignature) {
    console.warn("ATENÇÃO: verificação de assinatura da Alexa DESATIVADA.");
  }
  if (!config.skillId) {
    console.warn("ALEXA_SKILL_ID não definido: qualquer skill pode chamar este endpoint.");
  }
});
