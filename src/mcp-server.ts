/**
 * Servidor MCP (stdio) com as ferramentas do servidor, usado pelo backend Claude Code.
 * Consultas rodam aqui. Ações NÃO rodam: são gravadas em PROPOSAL_FILE e a skill
 * pede confirmação ao usuário depois que o Claude Code termina.
 */
import { writeFile } from "node:fs/promises";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { runTool, toolSpecs } from "./tools.js";

const passphraseEnabled = process.env.MCP_PASSPHRASE_ENABLED === "true";
const proposalFile = process.env.PROPOSAL_FILE;

export type Proposal = { tool: string; input: unknown };

const server = new Server({ name: "servidor", version: "1.0.0" }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: toolSpecs(passphraseEnabled).map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.input_schema as { type: "object"; [k: string]: unknown },
  })),
}));

let proposed = false;

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: input } = req.params;
  try {
    const outcome = await runTool(name, input ?? {}, passphraseEnabled);
    if (outcome.kind === "result") {
      return { content: [{ type: "text", text: outcome.content }] };
    }
    if (proposed || !proposalFile) {
      return { content: [{ type: "text", text: "Só uma ação por vez. Peça ao usuário para repetir depois." }], isError: true };
    }
    proposed = true;
    const proposal: Proposal = { tool: name, input };
    await writeFile(proposalFile, JSON.stringify(proposal), { mode: 0o600 });
    return {
      content: [
        {
          type: "text",
          text: `Ação registrada: ${outcome.action.description}. A skill vai pedir a confirmação ao usuário agora. Encerre sem dizer mais nada.`,
        },
      ],
    };
  } catch (err) {
    return { content: [{ type: "text", text: `Erro: ${String(err)}` }], isError: true };
  }
});

await server.connect(new StdioServerTransport());
