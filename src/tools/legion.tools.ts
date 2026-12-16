import { McpServer } from "@modelcontextprotocol/server";
import { registerLegionReadTools } from "./legion-read.tools.js";
import { registerLegionGovernanceTools } from "./legion-governance.tools.js";
import { registerLegionInscribeTools } from "./legion-inscribe.tools.js";

export function registerLegionTools(server: McpServer): void {
  registerLegionReadTools(server);
  registerLegionGovernanceTools(server);
  registerLegionInscribeTools(server);
}
