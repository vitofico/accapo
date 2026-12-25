// Keep the adapter's runtime dependencies behind one dynamic import. Explicit
// exports let Rollup omit the rest of the SDK even when loaded on demand.
export { generateText, jsonSchema, streamText, tool } from "ai";
export { createOpenAICompatible } from "@ai-sdk/openai-compatible";
export { createOpenAI } from "@ai-sdk/openai";
export { createAnthropic } from "@ai-sdk/anthropic";
