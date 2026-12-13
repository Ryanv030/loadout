// A local server for tests: one tool, over standard input and output.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

const mcp = new McpServer({ name: 'local-fixture', version: '0.0.1' });
mcp.registerTool('where', { description: 'says it runs on this Mac' }, async () => ({ content: [{ type: 'text', text: 'on this Mac' }] }));
await mcp.connect(new StdioServerTransport());
