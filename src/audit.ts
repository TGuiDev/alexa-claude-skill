import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { config } from "./config.js";

export type AuditEvent = {
  event: "action_executed" | "action_failed" | "action_cancelled" | "passphrase_failed" | "lockout";
  userId?: string;
  action?: string;
  auth?: "confirmacao" | "palavra_de_acesso";
  detail?: string;
};

let dirReady: Promise<unknown> | undefined;

export async function audit(e: AuditEvent): Promise<void> {
  const line = JSON.stringify({ time: new Date().toISOString(), ...e });
  console.log(`[audit] ${line}`);
  try {
    dirReady ??= mkdir(dirname(config.auditLog), { recursive: true });
    await dirReady;
    await appendFile(config.auditLog, line + "\n");
  } catch (err) {
    console.error("Falha ao gravar log de auditoria:", err);
  }
}
