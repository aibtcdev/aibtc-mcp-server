import { McpServer } from "@modelcontextprotocol/server";
import { registerStacksSigningTools } from "./signing-stacks.tools.js";
import { registerBtcSigningTools } from "./signing-btc.tools.js";

export { jsonToClarityValue } from "./signing-helpers.js";

export function registerSigningTools(server: McpServer): void {
  registerStacksSigningTools(server);
  registerBtcSigningTools(server);
}
