#!/usr/bin/env node
// Simula o Claude Code em modo stream-json: uma linha JSON por mensagem do usuário.
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
const mode = process.env.FAKE_CLAUDE_MODE;
const isolated = args.includes("--restricted") && args[args.indexOf("--tools") + 1] === "" && args.includes("--strict-mcp-config");
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
let turns = 0;
createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  const text = msg.message.content;
  turns += 1;
  if (turns === 1) out({ type: "system", subtype: "init", tools: [] });
  if (process.env.ANTHROPIC_API_KEY) return out({ type: "result", is_error: false, result: "ERRO: chave da API vazou" });
  if (mode === "propose" && text.includes("para")) {
    const cfg = JSON.parse(args[args.indexOf("--mcp-config") + 1]);
    writeFileSync(cfg.mcpServers.servidor.env.PROPOSAL_FILE, JSON.stringify({ tool: "gerenciar_app", input: { app: "sinuca", acao: "parar" } }));
    // Demora para encerrar o turno: a skill não deve esperar.
    return setTimeout(() => out({ type: "result", is_error: false, result: "encerrando" }), 3000);
  }
  if (mode === "error") return out({ type: "result", is_error: true, subtype: "error_during_execution", result: "falha" });
  out({ type: "result", is_error: false, result: `eco(${turns}): ${text} | isolado=${isolated} | pid=${process.pid}` });
});
