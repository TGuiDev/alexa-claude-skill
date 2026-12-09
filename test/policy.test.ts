import { describe, expect, it } from "vitest";
import { classifyCommand } from "../src/agent/policy.js";

describe("classifyCommand", () => {
  it.each([
    "rm -rf /tmp/x", "docker rm abc", "docker system prune -af", "reboot", "systemctl reboot",
    "shutdown -h now", "systemctl stop nginx", "kill -9 123", "find /var -name '*.log' -delete",
    "psql -c 'DROP TABLE users'", "dd if=/dev/zero of=/dev/sda", "docker service rm x",
    "curl -X POST http://dokploy:3000/api/application.delete",
  ])("palavra de acesso: %s", (cmd) => expect(classifyCommand(cmd)).toBe("passphrase"));

  it.each([
    "systemctl restart cloudflared", "docker restart sinuca", "apt-get update", "mkdir /tmp/novo",
    "systemctl start nginx", "docker service update --force x",
  ])("só confirmação: %s", (cmd) => expect(classifyCommand(cmd)).toBe("confirm"));
});
