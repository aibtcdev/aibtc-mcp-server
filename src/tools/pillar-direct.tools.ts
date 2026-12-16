import { McpServer } from "@modelcontextprotocol/server";
import { registerPillarDirectKeyTools } from "./pillar-direct-keys.tools.js";
import { registerPillarDirectOpsTools } from "./pillar-direct-ops.tools.js";
import { registerPillarDirectDcaTools } from "./pillar-direct-dca.tools.js";

export function registerPillarDirectTools(server: McpServer): void {
  registerPillarDirectKeyTools(server);
  registerPillarDirectOpsTools(server);
  registerPillarDirectDcaTools(server);
}
