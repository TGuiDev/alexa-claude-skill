/**
 * Ferramenta de permissão (--permission-prompt-tool) do agente do host.
 * O Claude Code chama aqui antes de qualquer comando que ele não considera só leitura.
 * - Se o usuário já confirmou exatamente esse comando (APPROVED_FILE), libera uma vez.
 * - Senão, registra a proposta (PROPOSAL_FILE) e nega: a skill pede a confirmação por voz.
 */
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { classifyCommand, type CommandLevel } from "./policy.js";

const PROPOSAL_FILE = process.env.PROPOSAL_FILE!;
const APPROVED_FILE = process.env.APPROVED_FILE!;
const READ_ONLY_TOOLS = new Set(["Read", "Grep", "Glob"]);

export type CommandProposal = { id: string; command: string; description: string; level: CommandLevel };

type PermissionInput = { tool_name: string; input: Record<string, unknown>; tool_use_id?: string };

const allow = (input: Record<string, unknown>) => ({ behavior: "allow", updatedInput: input });
const deny = (message: string) => ({ behavior: "deny", message });

function decide({ tool_name, input }: PermissionInput) {
  if (READ_ONLY_TOOLS.has(tool_name)) return allow(input);
  if (tool_name !== "Bash") return deny(`Ferramenta ${tool_name} não está disponível.`);

  const command = String(input.command ?? "");
  try {
    const approved = JSON.parse(readFileSync(APPROVED_FILE, "utf8")) as { command: string };
    if (approved.command === command) {
      rmSync(APPROVED_FILE, { force: true });
      return allow(input);
    }
  } catch {
    // nada aprovado
  }

  if (existsSync(PROPOSAL_FILE)) {
    return deny("Já existe um comando aguardando confirmação do usuário. Encerre o turno agora.");
  }
  const proposal: CommandProposal = {
    id: randomUUID(),
    command,
    description: String(input.description ?? "").trim(),
    level: classifyCommand(command),
  };
  writeFileSync(PROPOSAL_FILE, JSON.stringify(proposal), { mode: 0o600 });
  return deny(
    "Este comando precisa da confirmação do usuário por voz, e a skill já está pedindo. " +
      "Não tente outro comando nem contorne: encerre o turno agora sem dizer mais nada.",
  );
}

const server = new Server({ name: "aprovacao", version: "1.0.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "decidir",
      description: "Decide se um comando pode rodar.",
      inputSchema: {
        type: "object",
        properties: { tool_name: { type: "string" }, input: { type: "object" }, tool_use_id: { type: "string" } },
        required: ["tool_name", "input"],
      },
    },
  ],
}));
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const decision = decide(req.params.arguments as PermissionInput);
  return { content: [{ type: "text", text: JSON.stringify(decision) }] };
});
await server.connect(new StdioServerTransport());
