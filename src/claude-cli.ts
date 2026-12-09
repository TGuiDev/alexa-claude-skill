/**
 * Backend que usa o Claude Code (CLI) com a assinatura do usuário (CLAUDE_CODE_OAUTH_TOKEN),
 * isolado: sem ferramentas próprias, sem configurações do usuário, só o MCP da skill.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AskOptions, AskResult, Turn } from "./claude.js";
import { config } from "./config.js";
import type { Proposal } from "./mcp-server.js";
import { BASE_PROMPT, TOOLS_PROMPT } from "./prompts.js";
import { runTool } from "./tools.js";

const MCP_SERVER = fileURLToPath(new URL("./mcp-server.js", import.meta.url));

export function buildPrompt(history: Turn[], question: string): string {
  if (history.length === 0) return question;
  const lines = history.map((t) => `${t.role === "user" ? "Usuário" : "Você"}: ${t.content}`);
  return `Conversa até agora:\n${lines.join("\n")}\n\nNova mensagem do usuário: ${question}`;
}

type CliResult = { result?: string; is_error?: boolean; subtype?: string };

function run(args: string[], input: string, env: NodeJS.ProcessEnv, cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(config.cliPath, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), config.cliTimeoutMs);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (signal) return reject(new Error(`Claude Code interrompido (${signal})`));
      if (code !== 0 && !out.trim()) return reject(new Error(`Claude Code saiu com código ${code}: ${err.slice(0, 300)}`));
      resolve(out);
    });
    child.stdin.end(input);
  });
}

export async function askClaudeCli(history: Turn[], question: string, opts: AskOptions): Promise<AskResult> {
  const dir = await mkdtemp(join(tmpdir(), "alexa-claude-"));
  const proposalFile = join(dir, "proposta.json");
  try {
    const args = [
      "-p",
      "--output-format", "json",
      "--model", config.cliModel,
      "--tools", "",
      "--restricted",
      "--no-session-persistence",
      "--strict-mcp-config",
      "--system-prompt", BASE_PROMPT + (opts.serverTools ? TOOLS_PROMPT : ""),
    ];
    if (opts.serverTools) {
      const mcp = {
        mcpServers: {
          servidor: {
            command: process.execPath,
            args: [MCP_SERVER],
            env: { PROPOSAL_FILE: proposalFile, MCP_PASSPHRASE_ENABLED: String(opts.passphraseEnabled) },
          },
        },
      };
      args.push("--mcp-config", JSON.stringify(mcp), "--allowedTools", "mcp__servidor");
    }

    // A chave da API teria prioridade sobre o token da assinatura: não repassa.
    const { ANTHROPIC_API_KEY: _ignored, ...env } = process.env;
    const raw = await run(args, buildPrompt(history, question), env, dir);

    const proposal = await readFile(proposalFile, "utf8").then((t) => JSON.parse(t) as Proposal).catch(() => undefined);
    if (proposal) {
      // Recria a ação aqui, no processo da skill, a partir do nome e dos argumentos.
      const outcome = await runTool(proposal.tool, proposal.input, opts.passphraseEnabled);
      if (outcome.kind === "action") return { type: "action", action: outcome.action };
    }

    let parsed: CliResult;
    try {
      parsed = JSON.parse(raw.trim().split("\n").pop() ?? "{}");
    } catch {
      throw new Error(`Resposta inesperada do Claude Code: ${raw.slice(0, 200)}`);
    }
    if (parsed.is_error) throw new Error(`Claude Code: ${parsed.subtype ?? "erro"} ${parsed.result ?? ""}`.trim());
    return { type: "answer", text: parsed.result?.trim() || "Desculpe, não consegui pensar em uma resposta." };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
