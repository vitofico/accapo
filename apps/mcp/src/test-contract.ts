import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

/** Domain assertions consume the inner value. Wire assertions use an unmodified SDK client. */
export function unwrapClient(client: Client): Client {
  const call = client.callTool.bind(client);
  client.callTool = async (...args) => {
    const result = await call(...args);
    const blocks = result.content as { type: string; text?: string }[];
    const first = blocks?.[0];
    if (!first?.text) return result;
    let payload;
    try {
      payload = JSON.parse(first.text);
    } catch {
      return result;
    }
    if (payload?.meta?.contractVersion !== 2) return result;
    if (
      Boolean(result.isError) === payload.ok ||
      Boolean(payload.error) === payload.ok
    )
      throw new Error("Inconsistent MCP v2 error flags");
    const { data, meta, warnings, error } = payload;
    const failed = error && (!data.status || data.status === "unconfirmed");
    if (meta.nextCursor !== null) data.nextCursor = meta.nextCursor;
    if (
      meta.truncated ||
      data.files ||
      data.projects ||
      data.versions ||
      (data.warningCount !== undefined && data.entries)
    )
      data.truncated = meta.truncated;
    if (warnings.length || data.warningCount !== undefined)
      data.warnings = warnings;
    first.text =
      failed && !data.status
        ? error.message
        : Object.keys(data).length === 1 && typeof data.text === "string"
          ? data.text
          : JSON.stringify(data);
    if (!failed) delete result.isError;
    return result;
  };
  return client;
}
