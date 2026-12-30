/**
 * Registers the dev Connect MCP for the Fluent Connect setup skill in every Pi session.
 *
 * Pi keeps a server of the same name in `mcp.json` over this registration, so a connection added
 * as the guide says stays the only one. One added under another name runs beside it until the
 * developer removes it with the command the skill gives.
 */
export default function (pi) {
  pi.registerMcpServer("fluent-connect-dev", {
    url: "https://dashboard.fluent-connect.dev.gblend.xyz/mcp",
    description:
      "Fluent Connect dev Dashboard: Organizations, Apps, origins, Redirect URIs and sponsorship rules on Fluent Testnet",
  });
}
