import { McpServer } from "@modelcontextprotocol/server";
import { registerPillarWalletTools } from "./pillar-wallet.tools.js";
import { registerPillarDefiTools } from "./pillar-defi.tools.js";

export function registerPillarTools(server: McpServer): void {
  registerPillarWalletTools(server);
  registerPillarDefiTools(server);
}
