import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer } from "../src/mcp/server.js";

export interface McpHarness {
  client: Client;
  /** Calls a tool and returns the parsed JSON payload, or throws on isError. */
  call(name: string, args?: Record<string, unknown>): Promise<any>;
  /** Calls a tool expecting failure, returning the error text. */
  callExpectingError(name: string, args?: Record<string, unknown>): Promise<string>;
  close(): Promise<void>;
}

function textOf(result: any): string {
  return (result.content ?? []).map((c: any) => c.text ?? "").join("");
}

/**
 * Drives the real server object over an in-memory transport.
 *
 * The same code path a spawned client exercises — registration, schema
 * validation, dispatch — without a subprocess, so tests stay fast and the
 * server's stdout discipline is never a variable. The compiled binary is
 * verified separately over actual stdio.
 */
export async function connectMcp(): Promise<McpHarness> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "teste", version: "0.0.0" });

  await Promise.all([buildServer().connect(serverTransport), client.connect(clientTransport)]);

  return {
    client,
    async call(name, args = {}) {
      const result: any = await client.callTool({ name, arguments: args });
      if (result.isError) throw new Error(`ferramenta devolveu erro: ${textOf(result)}`);
      return JSON.parse(textOf(result));
    },
    async callExpectingError(name, args = {}) {
      const result: any = await client.callTool({ name, arguments: args });
      if (!result.isError) throw new Error(`esperava erro, veio: ${textOf(result)}`);
      return textOf(result);
    },
    close: () => client.close(),
  };
}
