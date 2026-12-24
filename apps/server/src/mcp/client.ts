import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { z } from 'zod';
import { commerceError } from '@twiggy/contracts/commerce';

// One connection per actor. Keep tool failures distinct from transport/protocol exceptions.
export async function connectMcp(endpoint: URL, token: string, mode: 'auto' | 'legacy' = 'auto') {
  const client = new Client({ name: 'twiggy-client', version: '0.1.0' }, {
    versionNegotiation: { mode },
  });
  try {
    await client.connect(new StreamableHTTPClientTransport(endpoint, {
      requestInit: { headers: { Authorization: 'Bearer ' + token } },
    }));
    const { tools } = await client.listTools();
    return {
      tools, server: client.getServerVersion(), capabilities: client.getServerCapabilities(),
      async call(name: string, args: Record<string, unknown> = {}) {
        const start = performance.now();
        const result = await client.callTool({ name, arguments: args });
        const durationMs = performance.now() - start;
        const text = result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n');
        if (result.isError) {
          let detail: unknown = result.structuredContent;
          if (!detail) {
            try { detail = JSON.parse(text); } catch { /* SDK argument errors use plain text. */ }
          }
          const parsed = commerceError.safeParse(detail);
          const error = parsed.success ? parsed.data : { code: 'TOOL_ERROR', message: text };
          return { name, durationMs, text, error, data: undefined };
        }
        if (!result.structuredContent) throw new Error('Missing structured output for ' + name);
        return { name, durationMs, text, data: z.record(z.string(), z.unknown()).parse(result.structuredContent), error: undefined };
      },
      close: () => client.close(),
    };
  } catch (error) {
    await client.close();
    throw error;
  }
}
