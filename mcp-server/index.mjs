#!/usr/bin/env node
// Talkpush AI Interview API: local stdio MCP server.
//
// Public docs tools (search_docs, get_page, list_pages, get_openapi) proxy the
// public docs MCP server at https://developers.talkpush.com/mcp and need no key.
// Workspace tools call the Interview API REST endpoints on
// https://<workspace>.crew.talkpush.com and need TALKPUSH_API_KEY and
// TALKPUSH_WORKSPACE. With no environment variables at all, the server still
// starts and answers initialize and tools/list.

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const VERSION = "1.0.0";
const DOCS_MCP_URL = "https://developers.talkpush.com/mcp";
const SIGNUP_URL = "https://crew.talkpush.com/interview-api/signup";
const REQUEST_TIMEOUT_MS = 30000;

const INTERVIEW_STATUSES = [
  "scheduled",
  "in_progress",
  "processing",
  "completed",
  "no_show",
  "failed",
  "cancelled",
];

function textResult(text, isError = false) {
  const result = { content: [{ type: "text", text }] };
  if (isError) result.isError = true;
  return result;
}

function jsonResult(value, isError = false) {
  return textResult(JSON.stringify(value, null, 2), isError);
}

async function fetchWithTimeout(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Public docs MCP proxy
// ---------------------------------------------------------------------------

function parseMcpBody(contentType, body) {
  if ((contentType || "").includes("text/event-stream")) {
    const messages = [];
    for (const line of body.split(/\r?\n/)) {
      if (line.startsWith("data:")) {
        const data = line.slice(5).trim();
        if (data) {
          try {
            messages.push(JSON.parse(data));
          } catch {
            // Ignore non-JSON event data.
          }
        }
      }
    }
    return messages.find((m) => m && (m.result !== undefined || m.error !== undefined)) ?? messages[0];
  }
  return JSON.parse(body);
}

let docsRequestId = 0;

async function callDocsTool(name, args) {
  const response = await fetchWithTimeout(DOCS_MCP_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: ++docsRequestId,
      method: "tools/call",
      params: { name, arguments: args ?? {} },
    }),
  });
  const body = await response.text();
  if (!response.ok) {
    return textResult(
      `The docs MCP server at ${DOCS_MCP_URL} answered HTTP ${response.status}. Try again later, or read https://developers.talkpush.com/llms.txt.`,
      true,
    );
  }
  let message;
  try {
    message = parseMcpBody(response.headers.get("content-type"), body);
  } catch {
    return textResult("The docs MCP server returned a response that could not be parsed.", true);
  }
  if (!message || message.error) {
    const detail = message?.error ? JSON.stringify(message.error) : "empty response";
    return (await docsFallback(name, args)) ?? textResult(`The docs MCP server returned an error: ${detail}`, true);
  }
  const result = message.result ?? {};
  const text = Array.isArray(result.content) ? result.content.map((c) => c.text ?? "").join("\n") : "";
  const upstreamMiss = result.isError || /^\s*(No page matches|No such page)/i.test(text);
  if (upstreamMiss) {
    const fallback = await docsFallback(name, args);
    if (fallback) return fallback;
  }
  return {
    content: Array.isArray(result.content) ? result.content : [{ type: "text", text: JSON.stringify(result) }],
    ...(result.isError ? { isError: true } : {}),
  };
}

// Fallback that reads the same public docs files directly from
// https://developers.talkpush.com when the docs MCP server cannot answer.
const DOCS_ORIGIN = "https://developers.talkpush.com";

function normalizeDocPath(path) {
  return String(path ?? "")
    .trim()
    .replace(/^https?:\/\/developers\.talkpush\.com/i, "")
    .replace(/^\/+/, "")
    .replace(/\.html$/, "")
    .replace(/\.md$/, "")
    .replace(/\/index$/, "")
    .replace(/\/+$/, "");
}

async function fetchDoc(path) {
  const response = await fetchWithTimeout(`${DOCS_ORIGIN}/${path}`, { headers: { Accept: "text/plain, text/markdown, */*" } });
  if (!response.ok) return null;
  return response.text();
}

async function listDocPaths() {
  const listed = await callDocsToolRaw("list_pages", {});
  const paths = [];
  for (const line of (listed ?? "").split(/\r?\n/)) {
    const m = line.trim().match(/^https:\/\/developers\.talkpush\.com\/?(.*)$/);
    if (m) paths.push(normalizeDocPath(m[1]));
  }
  return paths;
}

async function callDocsToolRaw(name, args) {
  try {
    const response = await fetchWithTimeout(DOCS_MCP_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++docsRequestId, method: "tools/call", params: { name, arguments: args } }),
    });
    if (!response.ok) return null;
    const message = parseMcpBody(response.headers.get("content-type"), await response.text());
    const content = message?.result?.content;
    return Array.isArray(content) ? content.map((c) => c.text ?? "").join("\n") : null;
  } catch {
    return null;
  }
}

function snippet(text, index, length) {
  const start = Math.max(0, index - 80);
  return text.slice(start, start + length).replace(/\s+/g, " ").trim();
}

async function docsFallback(name, args) {
  try {
    if (name === "get_openapi") {
      const yaml = await fetchDoc("openapi.yaml");
      return yaml ? textResult(yaml) : null;
    }
    if (name === "get_page") {
      const path = normalizeDocPath(args?.path);
      if (path && !/^[a-z0-9][a-z0-9/_-]*$/i.test(path)) return null;
      const md = await fetchDoc(path ? `${path}.md` : "index.md");
      if (md && !/^\s*<!doctype html/i.test(md)) return textResult(md);
      return textResult(`No docs page found for "${args?.path}". Call list_pages to see every page.`, true);
    }
    if (name === "search_docs") {
      const query = String(args?.query ?? "").trim();
      if (!query) return null;
      const limit = Math.min(10, Math.max(1, Number(args?.limit) || 5));
      const terms = [...new Set(query.toLowerCase().split(/[^a-z0-9+.-]+/).filter((t) => t.length > 2))];
      const paths = await listDocPaths();
      if (paths.length === 0) return null;
      const scored = [];
      await Promise.all(
        paths.map(async (path) => {
          const md = await fetchDoc(path ? `${path}.md` : "index.md");
          if (!md || /^\s*<!doctype html/i.test(md)) return;
          const lower = md.toLowerCase();
          let score = 0;
          let first = -1;
          for (const term of terms) {
            const count = lower.split(term).length - 1;
            if (count > 0) {
              score += count + (path.toLowerCase().includes(term) ? 5 : 0);
              const at = lower.indexOf(term);
              if (first === -1 || at < first) first = at;
            }
          }
          if (score > 0) scored.push({ path, score, snippet: snippet(md, Math.max(first, 0), 240) });
        }),
      );
      scored.sort((a, b) => b.score - a.score);
      if (scored.length === 0) return textResult(`No docs page matches "${query}". Call list_pages to see every page.`);
      const lines = scored.slice(0, limit).map((r) => `- ${DOCS_ORIGIN}/${r.path ? r.path + ".html" : ""}\n  ${r.snippet}`);
      return textResult(lines.join("\n"));
    }
  } catch {
    return null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Workspace Interview API (REST)
// ---------------------------------------------------------------------------

function credentials() {
  const apiKey = (process.env.TALKPUSH_API_KEY || process.env.TALKPUSH_KEY || "").trim();
  let workspace = (process.env.TALKPUSH_WORKSPACE || "").trim();
  // Accept a bare subdomain, a full host, or a full URL.
  workspace = workspace.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
  workspace = workspace.replace(/\.crew\.talkpush\.com$/i, "");
  return { apiKey, workspace };
}

function missingCredentialsResult() {
  const { apiKey, workspace } = credentials();
  const missing = [];
  if (!apiKey) missing.push("TALKPUSH_API_KEY");
  if (!workspace) missing.push("TALKPUSH_WORKSPACE");
  return textResult(
    [
      `This tool calls the Talkpush Interview API in your workspace and needs ${missing.join(" and ")}.`,
      "",
      "Set them in your MCP client configuration:",
      "  TALKPUSH_API_KEY: a key from Integrations > API in your workspace (keys look like crw_pk_...). A test key starts free test interviews.",
      "  TALKPUSH_WORKSPACE: your workspace subdomain, the <workspace> in https://<workspace>.crew.talkpush.com.",
      "",
      `No account yet? Create a free workspace with $10 credit at ${SIGNUP_URL}.`,
      "The docs tools (search_docs, get_page, list_pages, get_openapi) work without any key.",
    ].join("\n"),
    true,
  );
}

function hasCredentials() {
  const { apiKey, workspace } = credentials();
  return Boolean(apiKey && workspace);
}

function baseUrl() {
  const { workspace } = credentials();
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(workspace)) {
    throw new Error(
      "TALKPUSH_WORKSPACE must be your workspace subdomain (letters, digits and hyphens), for example acme for https://acme.crew.talkpush.com.",
    );
  }
  return `https://${workspace.toLowerCase()}.crew.talkpush.com`;
}

async function apiRequest(method, path, { query, body, idempotencyKey } = {}) {
  const { apiKey } = credentials();
  const url = new URL(baseUrl() + path);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
  }
  const headers = { Authorization: `Bearer ${apiKey}`, Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (idempotencyKey) headers["Idempotency-Key"] = String(idempotencyKey);

  const response = await fetchWithTimeout(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const raw = await response.text();
  let data;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    data = { raw };
  }
  const requestId = response.headers.get("x-request-id");
  if (!response.ok) {
    return jsonResult(
      { status: response.status, request_id: requestId, response: data },
      true,
    );
  }
  return jsonResult({ status: response.status, request_id: requestId, response: data });
}

function requireString(args, name) {
  const value = args?.[name];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Missing required argument "${name}" (string).`);
  }
  return value.trim();
}

const idPath = (id) => encodeURIComponent(id);

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

const readOnly = { readOnlyHint: true };

const TOOLS = [
  {
    name: "search_docs",
    description:
      "Search the Talkpush developer docs for the AI Interview API and Contract Hub. Returns the best matching pages with a snippet and URL. No key needed.",
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string", description: "What to search for, for example \"webhook signature\"." },
        limit: { type: "number", description: "How many pages to return, 1 to 10. Default 5." },
      },
    },
    annotations: readOnly,
  },
  {
    name: "get_page",
    description:
      "Get one Talkpush developer docs page as Markdown, by path such as ai-interview-api, quickstart, pricing, webhooks, mcp-server, contract or integrations/workday. No key needed.",
    inputSchema: {
      type: "object",
      required: ["path"],
      properties: { path: { type: "string", description: "Docs page path without .html, for example quickstart." } },
    },
    annotations: readOnly,
  },
  {
    name: "list_pages",
    description: "List every Talkpush developer docs page with its URL. No key needed.",
    inputSchema: { type: "object", properties: {} },
    annotations: readOnly,
  },
  {
    name: "get_openapi",
    description: "Get the OpenAPI 3.1 spec of the Talkpush Interview API as YAML (endpoints, schemas, webhooks). No key needed.",
    inputSchema: { type: "object", properties: {} },
    annotations: readOnly,
  },
  {
    name: "list_ai_interviews",
    description:
      "List the published AI interviews in your workspace (GET /v1/ai-interviews). Needs TALKPUSH_API_KEY and TALKPUSH_WORKSPACE.",
    inputSchema: { type: "object", properties: {} },
    annotations: readOnly,
  },
  {
    name: "create_ai_interview",
    description:
      "Build an AI interview from a role in one call (POST /v1/ai-interviews). Answers with status building; poll get_ai_interview until status is ready before starting interviews. Needs TALKPUSH_API_KEY and TALKPUSH_WORKSPACE.",
    inputSchema: {
      type: "object",
      required: ["role", "skills", "language"],
      properties: {
        title: { type: "string", maxLength: 120, description: "The interview's name, such as the job title." },
        role: { type: "string", maxLength: 4000, description: "The job, in plain words." },
        skills: {
          type: "array",
          minItems: 1,
          maxItems: 6,
          description: "1 to 6 skills to score, each with a weight.",
          items: {
            type: "object",
            required: ["name", "weight"],
            properties: {
              name: { type: "string", description: "Skill name, such as Empathy." },
              weight: { type: "number", minimum: 0, maximum: 100, description: "Relative weight, 0 to 100." },
              level_descriptions: {
                type: "object",
                description: "Optional descriptions for the keys poor, good and excellent.",
                properties: {
                  poor: { type: "string" },
                  good: { type: "string" },
                  excellent: { type: "string" },
                },
              },
            },
          },
        },
        language: {
          type: "object",
          required: ["code"],
          description: "The language the interview is held in. Add weight to turn the CEFR language level on.",
          properties: {
            code: { type: "string", description: "Language code such as en or es." },
            weight: { type: "number", minimum: 0, maximum: 100, description: "Turns language level on; share of the overall score." },
          },
        },
        idempotency_key: { type: "string", maxLength: 255, description: "Optional Idempotency-Key header so a retry never builds twice." },
      },
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: "get_ai_interview",
    description:
      "Get one AI interview and its build status: building, ready or failed (GET /v1/ai-interviews/{id}). Needs TALKPUSH_API_KEY and TALKPUSH_WORKSPACE.",
    inputSchema: {
      type: "object",
      required: ["ai_interview_id"],
      properties: { ai_interview_id: { type: "string", description: "AI interview id, such as iag-0123456789abcdef." } },
    },
    annotations: readOnly,
  },
  {
    name: "list_interviews",
    description:
      "List candidate interviews, newest first (GET /v1/interviews). Filter by external_id, status or ai_interview_id, and page with cursor. Needs TALKPUSH_API_KEY and TALKPUSH_WORKSPACE.",
    inputSchema: {
      type: "object",
      properties: {
        external_id: { type: "string", description: "Your own candidate id." },
        status: { type: "string", enum: INTERVIEW_STATUSES, description: "Only interviews in this status." },
        ai_interview_id: { type: "string", description: "Only interviews of this AI interview." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "How many interviews to return, 1 to 100. Default 25." },
        cursor: { type: "string", description: "The next_cursor of the previous page." },
      },
    },
    annotations: readOnly,
  },
  {
    name: "create_interview",
    description:
      "Start one candidate's interview from a ready AI interview (POST /v1/interviews). Answers 201 with status scheduled. Then call create_conversation_token and start the call in the candidate's browser with the page SDK. A test key starts a free test interview. Needs TALKPUSH_API_KEY and TALKPUSH_WORKSPACE.",
    inputSchema: {
      type: "object",
      required: ["ai_interview_id", "candidate"],
      properties: {
        ai_interview_id: { type: "string", description: "The id of a ready AI interview." },
        candidate: {
          type: "object",
          required: ["external_id", "name"],
          properties: {
            external_id: { type: "string", description: "Your own id for the candidate." },
            name: { type: "string", description: "The candidate's name; the interviewer greets them by it." },
            email: { type: "string", description: "Optional candidate email." },
          },
        },
        metadata: { type: "object", description: "Anything you want back, such as your job id. Returned as it is." },
        idempotency_key: { type: "string", maxLength: 255, description: "Optional Idempotency-Key header so a retry never creates a second interview." },
      },
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: "get_interview",
    description:
      "Get one interview and, once status is completed, its scored result (GET /v1/interviews/{id}). Needs TALKPUSH_API_KEY and TALKPUSH_WORKSPACE.",
    inputSchema: {
      type: "object",
      required: ["interview_id"],
      properties: { interview_id: { type: "string", description: "Interview id, such as iva-0123456789abcdef." } },
    },
    annotations: readOnly,
  },
  {
    name: "cancel_interview",
    description:
      "Cancel an interview that has not started (POST /v1/interviews/{id}/cancel). Needs TALKPUSH_API_KEY and TALKPUSH_WORKSPACE.",
    inputSchema: {
      type: "object",
      required: ["interview_id"],
      properties: { interview_id: { type: "string", description: "Interview id to cancel." } },
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: "create_conversation_token",
    description:
      "Mint the single-use token the page SDK redeems for one call (POST /v1/interviews/{id}/conversation_token). Valid 15 minutes. Hand it to your page; never put it in a URL. Needs TALKPUSH_API_KEY and TALKPUSH_WORKSPACE.",
    inputSchema: {
      type: "object",
      required: ["interview_id"],
      properties: { interview_id: { type: "string", description: "Interview id to mint a token for." } },
    },
    annotations: { readOnlyHint: false },
  },
];

const DOCS_TOOLS = new Set(["search_docs", "get_page", "list_pages", "get_openapi"]);

async function runWorkspaceTool(name, args) {
  switch (name) {
    case "list_ai_interviews":
      return apiRequest("GET", "/v1/ai-interviews");
    case "create_ai_interview": {
      requireString(args, "role");
      if (!Array.isArray(args?.skills) || args.skills.length === 0) {
        throw new Error('Missing required argument "skills" (array of 1 to 6 skills).');
      }
      if (!args?.language || typeof args.language !== "object") {
        throw new Error('Missing required argument "language" (object with a code, for example {"code":"en"}).');
      }
      const body = { role: args.role, skills: args.skills, language: args.language };
      if (args.title !== undefined) body.title = args.title;
      return apiRequest("POST", "/v1/ai-interviews", { body, idempotencyKey: args.idempotency_key });
    }
    case "get_ai_interview":
      return apiRequest("GET", `/v1/ai-interviews/${idPath(requireString(args, "ai_interview_id"))}`);
    case "list_interviews":
      return apiRequest("GET", "/v1/interviews", {
        query: {
          external_id: args?.external_id,
          status: args?.status,
          ai_interview_id: args?.ai_interview_id,
          limit: args?.limit,
          cursor: args?.cursor,
        },
      });
    case "create_interview": {
      requireString(args, "ai_interview_id");
      if (!args?.candidate || typeof args.candidate !== "object") {
        throw new Error('Missing required argument "candidate" (object with external_id and name).');
      }
      const body = { ai_interview_id: args.ai_interview_id, candidate: args.candidate };
      if (args.metadata !== undefined) body.metadata = args.metadata;
      return apiRequest("POST", "/v1/interviews", { body, idempotencyKey: args.idempotency_key });
    }
    case "get_interview":
      return apiRequest("GET", `/v1/interviews/${idPath(requireString(args, "interview_id"))}`);
    case "cancel_interview":
      return apiRequest("POST", `/v1/interviews/${idPath(requireString(args, "interview_id"))}/cancel`);
    case "create_conversation_token":
      return apiRequest("POST", `/v1/interviews/${idPath(requireString(args, "interview_id"))}/conversation_token`);
    default:
      return textResult(`Unknown tool: ${name}`, true);
  }
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

const server = new Server(
  { name: "talkpush-ai-interview-mcp", version: VERSION },
  {
    capabilities: { tools: {} },
    instructions:
      "Talkpush AI Interview API. Use search_docs, get_page, list_pages and get_openapi to read the public docs (no key). " +
      "Use the workspace tools to build AI interviews, start candidate interviews and read scored results; they need TALKPUSH_API_KEY and TALKPUSH_WORKSPACE. " +
      `Create a free workspace at ${SIGNUP_URL}. Docs: https://developers.talkpush.com/ai-interview-api.html`,
  },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const name = request.params.name;
  const args = request.params.arguments ?? {};
  try {
    if (DOCS_TOOLS.has(name)) {
      if (name === "search_docs") requireString(args, "query");
      if (name === "get_page") requireString(args, "path");
      return await callDocsTool(name, args);
    }
    if (!TOOLS.some((tool) => tool.name === name)) {
      return textResult(`Unknown tool: ${name}`, true);
    }
    if (!hasCredentials()) return missingCredentialsResult();
    return await runWorkspaceTool(name, args);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return textResult(`${name} failed: ${message}`, true);
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
