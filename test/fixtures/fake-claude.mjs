#!/usr/bin/env node
// Simula o Claude Code: lê o prompt do stdin e responde conforme o modo em FAKE_CLAUDE_MODE.
import { writeFileSync } from "node:fs";
const args = process.argv.slice(2);
let prompt = "";
process.stdin.on("data", (d) => (prompt += d));
process.stdin.on("end", () => {
  const mode = process.env.FAKE_CLAUDE_MODE;
  if (process.env.ANTHROPIC_API_KEY) {
    console.log(JSON.stringify({ type: "result", is_error: false, result: "ERRO: chave da API vazou" }));
    return;
  }
  if (mode === "propose") {
    const i = args.indexOf("--mcp-config");
    const cfg = JSON.parse(args[i + 1]);
    writeFileSync(cfg.mcpServers.servidor.env.PROPOSAL_FILE, JSON.stringify({ tool: "gerenciar_app", input: { app: "sinuca", acao: "parar" } }));
    console.log(JSON.stringify({ type: "result", is_error: false, result: "Vou pedir confirmação." }));
  } else if (mode === "error") {
    console.log(JSON.stringify({ type: "result", is_error: true, subtype: "error_during_execution", result: "falha" }));
  } else {
    const restricted = args.includes("--restricted") && args[args.indexOf("--tools") + 1] === "";
    console.log(JSON.stringify({ type: "result", is_error: false, result: `eco: ${prompt} | isolado=${restricted}` }));
  }
});
