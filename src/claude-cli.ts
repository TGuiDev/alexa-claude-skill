/**
 * Backend que usa o Claude Code (CLI) com a assinatura do usuário (CLAUDE_CODE_OAUTH_TOKEN),
 * isolado: sem ferramentas próprias, sem configurações do usuário, só o MCP da skill.
 *
 * Cada conversa da Alexa ganha um processo do Claude Code que fica aberto (stream-json),
 * com o MCP já carregado: só a primeira pergunta paga o custo de abrir o programa.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AskOptions, AskResult, Turn } from "./claude.js";
import { config } from "./config.js";
import type { Proposal } from "./mcp-server.js";
import { BASE_PROMPT, TOOLS_PROMPT } from "./prompts.js";
import { runTool } from "./tools.js";

const MCP_SERVER = fileURLToPath(new URL("./mcp-server.js", import.meta.url));
const IDLE_MS = 5 * 60 * 1000;
const MAX_SESSIONS = 3;
const PROPOSAL_POLL_MS = 100;

export function buildPrompt(history: Turn[], question: string): string {
  if (history.length === 0) return question;
  const lines = history.map((t) => `${t.role === "user" ? "Usuário" : "Você"}: ${t.content}`);
  return `Conversa até agora:\n${lines.join("\n")}\n\nNova mensagem do usuário: ${question}`;
}

type StreamEvent = { type: string; subtype?: string; result?: string; is_error?: boolean };

class CliSession {
  readonly dir = mkdtempSync(join(tmpdir(), "alexa-claude-"));
  readonly proposalFile = join(this.dir, "proposta.json");
  private child: ChildProcessWithoutNullStreams;
  private buffer = "";
  private stderr = "";
  /** Fila de turnos: cada `result` do Claude Code fecha o turno mais antigo. */
  private waiting: Array<{ resolve: (e: StreamEvent) => void; reject: (e: Error) => void }> = [];
  private idleTimer?: NodeJS.Timeout;
  private notes: string[] = [];
  closed = false;
  /** Já recebeu o histórico da conversa (na primeira mensagem). */
  primed = false;

  constructor(readonly key: string, private readonly opts: AskOptions, private readonly onClose: () => void) {
    const args = [
      "-p",
      "--input-format", "stream-json",
      "--output-format", "stream-json",
      "--verbose",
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
            env: { PROPOSAL_FILE: this.proposalFile, MCP_PASSPHRASE_ENABLED: String(opts.passphraseEnabled) },
          },
        },
      };
      args.push("--mcp-config", JSON.stringify(mcp), "--allowedTools", "mcp__servidor");
    }
    // A chave da API teria prioridade sobre o token da assinatura: não repassa.
    const { ANTHROPIC_API_KEY: _ignored, ...env } = process.env;
    this.child = spawn(config.cliPath, args, { cwd: this.dir, env, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdout.on("data", (d) => this.onData(String(d)));
    this.child.stderr.on("data", (d) => (this.stderr = (this.stderr + d).slice(-2000)));
    this.child.on("error", (e) => this.close(e));
    this.child.on("close", (code) => this.close(new Error(`Claude Code encerrou (código ${code}): ${this.stderr.slice(0, 300)}`)));
    this.touch();
  }

  /** Mesmas permissões? Se mudarem (ex.: palavra de acesso ativada), abre outra sessão. */
  matches(opts: AskOptions): boolean {
    return opts.serverTools === this.opts.serverTools && opts.passphraseEnabled === this.opts.passphraseEnabled;
  }

  addNote(note: string): void {
    this.notes.push(note);
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let i: number;
    while ((i = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, i).trim();
      this.buffer = this.buffer.slice(i + 1);
      if (!line) continue;
      let event: StreamEvent;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event.type === "result") this.waiting.shift()?.resolve(event);
    }
  }

  private touch(): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.close(), IDLE_MS);
    this.idleTimer.unref();
  }

  /** Envia uma mensagem e devolve a promessa do fim do turno. */
  send(text: string): Promise<StreamEvent> {
    if (this.closed) return Promise.reject(new Error("Sessão do Claude Code fechada"));
    this.touch();
    const notes = this.notes.splice(0);
    const content = notes.length ? `[Aconteceu desde a última mensagem: ${notes.join(" ")}]\n\n${text}` : text;
    const turn = new Promise<StreamEvent>((resolve, reject) => this.waiting.push({ resolve, reject }));
    this.child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n");
    return turn;
  }

  close(err?: Error): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.idleTimer);
    for (const w of this.waiting.splice(0)) w.reject(err ?? new Error("Sessão do Claude Code fechada"));
    if (this.child.exitCode === null) this.child.kill("SIGTERM");
    void rm(this.dir, { recursive: true, force: true });
    this.onClose();
  }
}

const sessions = new Map<string, CliSession>();

function getSession(key: string, opts: AskOptions): CliSession {
  const existing = sessions.get(key);
  if (existing && !existing.closed && existing.matches(opts)) return existing;
  existing?.close();
  while (sessions.size >= MAX_SESSIONS) sessions.values().next().value?.close();
  const session: CliSession = new CliSession(key, opts, () => {
    if (sessions.get(key) === session) sessions.delete(key);
  });
  sessions.set(key, session);
  return session;
}

/** Abre a sessão já na abertura da skill, para a primeira pergunta não esperar o programa iniciar. */
export function warmUp(key: string, opts: AskOptions): void {
  const session = getSession(key, opts);
  if (session.primed) return;
  session.primed = true;
  session.send("A conversa começou. Responda apenas: pronto.").catch(() => undefined);
}

/** Informa à sessão o que aconteceu fora dela (ação executada, cancelada...). */
export function noteForSession(key: string, note: string): void {
  sessions.get(key)?.addNote(note);
}

export function closeSession(key: string): void {
  sessions.get(key)?.close();
}

export function closeAllSessions(): void {
  for (const s of [...sessions.values()]) s.close();
}

async function readProposal(file: string): Promise<Proposal | undefined> {
  try {
    const proposal = JSON.parse(await readFile(file, "utf8")) as Proposal;
    await rm(file, { force: true });
    return proposal;
  } catch {
    return undefined;
  }
}

export async function askClaudeCli(history: Turn[], question: string, opts: AskOptions): Promise<AskResult> {
  const key = opts.sessionId ?? "sem-sessao";
  const session = getSession(key, opts);
  const prompt = session.primed ? question : buildPrompt(history, question);
  session.primed = true;

  await rm(session.proposalFile, { force: true });
  const turn = session.send(prompt);

  // Quando o modelo propõe uma ação, não espera ele terminar o turno: a skill já pede confirmação.
  let poll: NodeJS.Timeout | undefined;
  const proposed = new Promise<Proposal>((resolve) => {
    poll = setInterval(async () => {
      const p = await readProposal(session.proposalFile);
      if (p) resolve(p);
    }, PROPOSAL_POLL_MS);
  });
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      session.close();
      reject(new Error("Claude Code demorou demais"));
    }, config.cliTimeoutMs);
  });

  try {
    const first = await Promise.race([
      turn.then((event) => ({ kind: "result" as const, event })),
      proposed.then((proposal) => ({ kind: "proposal" as const, proposal })),
      timeout,
    ]);

    const proposal = first.kind === "proposal" ? first.proposal : await readProposal(session.proposalFile);
    if (proposal) {
      // Recria a ação aqui, no processo da skill, a partir do nome e dos argumentos.
      const outcome = await runTool(proposal.tool, proposal.input, opts.passphraseEnabled);
      if (outcome.kind === "action") return { type: "action", action: outcome.action };
    }
    if (first.kind !== "result") {
      return { type: "answer", text: "Não consegui preparar essa ação. Pode repetir?" };
    }
    const { event } = first;
    if (event.is_error) throw new Error(`Claude Code: ${event.subtype ?? "erro"} ${event.result ?? ""}`.trim());
    return { type: "answer", text: event.result?.trim() || "Desculpe, não consegui pensar em uma resposta." };
  } finally {
    clearInterval(poll);
    clearTimeout(timer);
  }
}
