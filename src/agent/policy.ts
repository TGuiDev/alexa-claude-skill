/**
 * Classifica comandos que o Claude Code quer rodar e que ele mesmo não considera só leitura.
 * "confirm": pede "sim" por voz · "passphrase": pede a palavra de acesso.
 */
export type CommandLevel = "confirm" | "passphrase";

const DESTRUCTIVE: RegExp[] = [
  /\brm\b/, /\brmdir\b/, /\bshred\b/, /\bunlink\b/, /\btruncate\b/,
  /\bdd\b/, /\bmkfs/, /\bfdisk\b/, /\bparted\b/, /\bwipefs\b/, /\bsgdisk\b/,
  /\breboot\b/, /\bshutdown\b/, /\bpoweroff\b/, /\bhalt\b/,
  /\bsystemctl\s+(\S+\s+)*(reboot|poweroff|halt|stop|disable|mask|kill)\b/,
  /\bkill(all)?\b/, /\bpkill\b/,
  /\bdocker\b.*\b(rm|rmi|prune|kill|stop)\b/,
  /\bdocker\s+(service|stack|network|volume|secret|config|node)\s+(rm|remove|prune)\b/,
  /\bfind\b.*\s-(delete|exec)\b/,
  /\bgit\s+(reset\s+--hard|clean|push\s+.*--force|push\s+-f)\b/,
  /\b(userdel|groupdel|passwd|chpasswd)\b/,
  /\b(iptables|nft|ufw)\b.*\b(-F|flush|disable|delete|reset)\b/,
  /\bcrontab\s+-r\b/,
  /\bch(mod|own)\s+(-\w*R|--recursive)/,
  /\bmv\b.*\s\/dev\/null\b/,
  />\s*\/dev\/(sd|nvme|hd|mmcblk)/,
  /\bapt(-get)?\s+(remove|purge|autoremove)\b/,
  /\bDROP\s+(TABLE|DATABASE)\b/i, /\bTRUNCATE\s+TABLE\b/i, /\bDELETE\s+FROM\b/i,
  /\/api\/[\w.]*(delete|remove|clean)/i,
];

export function classifyCommand(command: string): CommandLevel {
  return DESTRUCTIVE.some((re) => re.test(command)) ? "passphrase" : "confirm";
}
