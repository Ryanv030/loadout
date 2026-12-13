// A real local tool for checking the full path from an agent to Loadout.
// It needs no account, file access or network connection.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

const server = new McpServer({ name: 'loadout-clock', version: '1.0.0' });
server.registerTool('current_time', {
  description: 'Get the current date and time in UTC.',
  annotations: { readOnlyHint: true, openWorldHint: false },
}, async () => ({ content: [{ type: 'text', text: new Date().toISOString() }] }));
await server.connect(new StdioServerTransport());
