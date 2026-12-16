import { McpServer } from "@modelcontextprotocol/server";
import { registerAtStakeLegionReadTools } from "./at-stake-legion-read.tools.js";
import { registerAtStakeLegionWriteTools } from "./at-stake-legion-write.tools.js";

export function registerAtStakeLegionTools(server: McpServer): void {
  registerAtStakeLegionReadTools(server);
  registerAtStakeLegionWriteTools(server);
}
