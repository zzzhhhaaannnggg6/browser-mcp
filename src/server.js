#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { openContext, search, fetchDoc, checkSession, listWiki } from './feishu.js';

let context;
async function ctx() {
  if (!context) context = await openContext({ headless: true });
  return context;
}

const server = new McpServer({
  name: 'feishu-tool',
  version: '0.1.0',
});

server.registerTool(
  'feishu_search',
  {
    description:
      "Search across the logged-in user's Feishu org (knowledge bases, drive, etc). Returns matching documents with titles, URLs, and snippets.",
    inputSchema: {
      query: z.string().describe('Search keywords'),
      limit: z.number().int().positive().max(50).optional().describe('Max results (default 20)'),
    },
  },
  async ({ query, limit }) => {
    try {
      const r = await search(await ctx(), query, { limit: limit ?? 20 });
      return { content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] };
    } catch (err) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `search failed: ${err.message}\nIf session expired: cd ~/Projects/feishu-tool && npm run login`,
          },
        ],
      };
    }
  }
);

server.registerTool(
  'feishu_fetch',
  {
    description:
      'Fetch a single Feishu document by URL and return its content as Markdown. Supports docx, wiki, and best-effort for other types.',
    inputSchema: {
      url: z.string().url().describe('Full Feishu document URL'),
    },
  },
  async ({ url }) => {
    try {
      const r = await fetchDoc(await ctx(), url);
      return {
        content: [
          {
            type: 'text',
            text: `# ${r.title || '(untitled)'}\n\n_type_: ${r.type}\n_url_: ${r.url}\n\n---\n\n${r.markdown}`,
          },
        ],
      };
    } catch (err) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `fetch failed: ${err.message}\nIf session expired: cd ~/Projects/feishu-tool && npm run login`,
          },
        ],
      };
    }
  }
);

server.registerTool(
  'feishu_list_wiki',
  {
    description:
      'List all documents in a Feishu wiki space (knowledge base). Given any URL inside the space, returns a flat tree of {title, url, level, hasChildren} for every node. Use this when the user wants to summarize or browse an entire knowledge base. Pair with feishu_fetch to read selected docs.',
    inputSchema: {
      url: z.string().url().describe('Any URL inside the target wiki space (a wiki page URL works)'),
    },
  },
  async ({ url }) => {
    try {
      const r = await listWiki(await ctx(), url);
      return { content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] };
    } catch (err) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `list_wiki failed: ${err.message}\nIf session expired: cd ~/Projects/feishu-tool && npm run login`,
          },
        ],
      };
    }
  }
);

server.registerTool(
  'feishu_status',
  {
    description:
      'Check whether the saved Feishu session is still valid. Use this when other tools start returning errors.',
    inputSchema: {},
  },
  async () => {
    try {
      const r = await checkSession(await ctx());
      return { content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: 'text', text: `status failed: ${err.message}` }],
      };
    }
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);

async function shutdown() {
  if (context) await context.close().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
