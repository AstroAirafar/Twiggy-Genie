import { randomBytes } from 'node:crypto';
import { connectMcp } from './client.ts';

export type ToolClient = Awaited<ReturnType<typeof connectMcp>>;

// Scope a loopback credential to one application and one authenticated request.
export function localAccess() {
  const grants = new Map<string, string>();
  return {
    resolve(header?: string) { return header ? grants.get(header) : undefined; },
    async use<T>(port: number, owner: string, run: (client: ToolClient) => Promise<T>) {
      const token = 'local.' + randomBytes(32).toString('base64url');
      const header = 'Bearer ' + token;
      grants.set(header, owner);
      let client: ToolClient | undefined;
      try {
        client = await connectMcp(new URL('http://127.0.0.1:' + port + '/mcp'), token);
        return await run(client);
      } finally {
        grants.delete(header);
        await client?.close();
      }
    },
  };
}
export type Access = ReturnType<typeof localAccess>;
