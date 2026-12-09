/**
 * Sessão do Claude Code no host, com terminal (Bash) e aprovação por voz.
 * Um processo aberto por conversa da Alexa (stream-json).
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BASE_PROMPT } from "../prompts.js";
import type { CommandProposal } from "./approval-mcp.js";

const APPROVAL_MCP = fileURLToPath(new URL("./approval-mcp.js", import.meta.url));
const POLL_MS = 100;

export const agentConfig = {
  claudePath: process.env.AGENT_CLAUDE_PATH || "/root/.local/bin/claude",
  model: process.env.AGENT_MODEL || "haiku",
  cwd: process.env.AGENT_CWD || "/home/servidor",
  memoryDir: process.env.AGENT_MEMORY_DIR || "/root/.claude/projects/-home-servidor/memory",
  turnTimeoutMs: Number(process.env.AGENT_TURN_TIMEOUT_MS) || 120_000,
  idleMs: Number(process.env.AGENT_IDLE_MS) || 5 * 60_000,
  maxSessions: Number(process.env.AGENT_MAX_SESSIONS) || 3,
};

export type AgentAnswer =
  | { type: "answer"; text: string }
  | { type: "action"; id: string; level: CommandProposal["level"]; command: string; description: string };

/** Memórias do servidor (as mesmas que eu uso aqui), como contexto do prompt. */
export function loadMemories(dir = agentConfig.memoryDir): string {
  try {
    const files = readdirSync(dir).filter((f) => f.endsWith(".md") && f !== "MEMORY.md").sort();
    const parts = files.map((f) => readFileSync(join(dir, f), "utf8").replace(/^---[\s\S]*?---\n/, "").trim());
    return parts.length ? `\n\nO que você já sabe sobre este servidor (memórias):\n\n${parts.join("\n\n")}` : "";
  } catch {
    return "";
  }
}

const AGENT_PROMPT = `

Você está rodando diretamente no servidor caseiro do usuário (Debian, como root) e pode usar o terminal (Bash) para responder e agir.
Comandos só de leitura rodam direto. Qualquer comando que mude algo passa por uma confirmação por voz que a skill faz sozinha:
quando um comando for negado aguardando confirmação, encerre o turno imediatamente, sem comentar e sem tentar alternativas.
Quando o usuário confirmar, você receberá uma mensagem dizendo isso: rode exatamente o mesmo comando.
No campo description do Bash, escreva em português, em poucas palavras, o que o comando faz (ex.: "reiniciar o túnel do Cloudflare").
Nunca leia em voz alta senhas, chaves ou tokens. Prefira comandos não interativos e com saída curta.
Resuma resultados em poucas frases faladas, arredondando números.`;

type StreamEvent = { type: string; subtype?: string; result?: string; is_error?: boolean };

export class AgentSession {
  readonly dir = mkdtempSync(join(tmpdir(), "alexa-agent-"));
  readonly proposalFile = join(this.dir, "proposta.json");
  readonly approvedFile = join(this.dir, "aprovado.json");
  private child: ChildProcessWithoutNullStreams;
  private buffer = "";
  private stderr = "";
  private waiting: Array<{ resolve: (e: StreamEvent) => void; reject: (e: Error) => void }> = [];
  private idleTimer?: NodeJS.Timeout;
  private notes: string[] = [];
  pending?: CommandProposal;
  closed = false;
  primed = false;

  constructor(readonly key: string, private readonly onClose: () => void) {
    const mcp = {
      mcpServers: {
        aprovacao: {
          command: process.execPath,
          args: [APPROVAL_MCP],
          env: { PROPOSAL_FILE: this.proposalFile, APPROVED_FILE: this.approvedFile },
        },
      },
    };
    const args = [
      "-p",
      "--input-format", "stream-json",
      "--output-format", "stream-json",
      "--verbose",
      "--model", agentConfig.model,
      "--restricted",
      "--tools", "Bash,Read,Grep,Glob",
      "--add-dir", "/",
      "--strict-mcp-config",
      "--mcp-config", JSON.stringify(mcp),
      "--permission-prompt-tool", "mcp__aprovacao__decidir",
      // Sem as configurações/plugins do usuário (nenhuma regra "allow" vale aqui) e sem modo automático.
      "--setting-sources", "project",
      "--permission-mode", "manual",
      "--no-session-persistence",
      "--append-system-prompt", BASE_PROMPT + AGENT_PROMPT + loadMemories(),
    ];
    const { ANTHROPIC_API_KEY: _ignored, ...env } = process.env;
    this.child = spawn(agentConfig.claudePath, args, { cwd: agentConfig.cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdout.on("data", (d) => this.onData(String(d)));
    this.child.stderr.on("data", (d) => (this.stderr = (this.stderr + d).slice(-2000)));
    this.child.on("error", (e) => this.close(e));
    this.child.on("close", (code) => this.close(new Error(`Claude Code encerrou (código ${code}): ${this.stderr.slice(0, 300)}`)));
    this.touch();
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let i: number;
    while ((i = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, i).trim();
      this.buffer = this.buffer.slice(i + 1);
      if (!line) continue;
      try {
        const event = JSON.parse(line) as StreamEvent;
        if (event.type === "result") this.waiting.shift()?.resolve(event);
      } catch {
        // linha que não é JSON
      }
    }
  }

  private touch(): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.close(), agentConfig.idleMs);
    this.idleTimer.unref();
  }

  addNote(note: string): void {
    this.notes.push(note);
  }

  private send(text: string): Promise<StreamEvent> {
    if (this.closed) return Promise.reject(new Error("Sessão fechada"));
    this.touch();
    const notes = this.notes.splice(0);
    const content = notes.length ? `[Aconteceu desde a última mensagem: ${notes.join(" ")}]\n\n${text}` : text;
    const turn = new Promise<StreamEvent>((resolve, reject) => this.waiting.push({ resolve, reject }));
    this.child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n");
    return turn;
  }

  private async readProposal(): Promise<CommandProposal | undefined> {
    try {
      return JSON.parse(await readFile(this.proposalFile, "utf8")) as CommandProposal;
    } catch {
      return undefined;
    }
  }

  /** Envia e espera o fim do turno ou uma proposta de comando (o que vier primeiro). */
  async turn(text: string): Promise<AgentAnswer> {
    await rm(this.proposalFile, { force: true });
    const turn = this.send(text);
    let poll: NodeJS.Timeout | undefined;
    let timer: NodeJS.Timeout | undefined;
    const proposed = new Promise<CommandProposal>((resolve) => {
      poll = setInterval(async () => {
        const p = await this.readProposal();
        if (p) resolve(p);
      }, POLL_MS);
    });
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        this.close();
        reject(new Error("Claude Code demorou demais"));
      }, agentConfig.turnTimeoutMs);
    });
    try {
      const first = await Promise.race([
        turn.then((event) => ({ kind: "result" as const, event })),
        proposed.then((proposal) => ({ kind: "proposal" as const, proposal })),
        timeout,
      ]);
      const proposal = first.kind === "proposal" ? first.proposal : await this.readProposal();
      if (proposal) {
        this.pending = proposal;
        return { type: "action", id: proposal.id, level: proposal.level, command: proposal.command, description: proposal.description };
      }
      if (first.kind !== "result") throw new Error("estado inesperado");
      if (first.event.is_error) throw new Error(`Claude Code: ${first.event.subtype ?? "erro"} ${first.event.result ?? ""}`.trim());
      return { type: "answer", text: first.event.result?.trim() || "Desculpe, não consegui pensar em uma resposta." };
    } finally {
      clearInterval(poll);
      clearTimeout(timer);
    }
  }

  ask(question: string, history: Array<{ role: string; content: string }>): Promise<AgentAnswer> {
    let prompt = question;
    if (!this.primed && history.length) {
      const lines = history.map((t) => `${t.role === "user" ? "Usuário" : "Você"}: ${t.content}`);
      prompt = `Conversa até agora:\n${lines.join("\n")}\n\nNova mensagem do usuário: ${question}`;
    }
    this.primed = true;
    return this.turn(prompt);
  }

  warmUp(): void {
    if (this.primed) return;
    this.primed = true;
    this.send("A conversa começou. Responda apenas: pronto.").catch(() => undefined);
  }

  /** O usuário confirmou (a skill já validou "sim" ou a palavra de acesso). */
  async confirm(id: string): Promise<AgentAnswer> {
    const p = this.pending;
    if (!p || p.id !== id) throw new Error("Nenhum comando pendente com esse id");
    this.pending = undefined;
    await writeFile(this.approvedFile, JSON.stringify({ command: p.command }), { mode: 0o600 });
    return this.turn(`O usuário confirmou por voz. Rode agora exatamente este comando e diga o resultado: ${p.command}`);
  }

  cancel(id: string): void {
    if (this.pending?.id !== id) return;
    this.addNote(`o usuário cancelou o comando "${this.pending.command}"; não rode.`);
    this.pending = undefined;
    void rm(this.approvedFile, { force: true });
  }

  close(err?: Error): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.idleTimer);
    for (const w of this.waiting.splice(0)) w.reject(err ?? new Error("Sessão fechada"));
    if (this.child.exitCode === null) this.child.kill("SIGTERM");
    void rm(this.dir, { recursive: true, force: true });
    this.onClose();
  }
}

const sessions = new Map<string, AgentSession>();

export function getSession(key: string): AgentSession {
  const existing = sessions.get(key);
  if (existing && !existing.closed) return existing;
  while (sessions.size >= agentConfig.maxSessions) sessions.values().next().value?.close();
  const s: AgentSession = new AgentSession(key, () => {
    if (sessions.get(key) === s) sessions.delete(key);
  });
  sessions.set(key, s);
  return s;
}

export const findSession = (key: string) => sessions.get(key);
export const closeAll = () => [...sessions.values()].forEach((s) => s.close());
