# Talkpush AI Interview API

[![talkpush/ai-interview-api MCP server](https://glama.ai/mcp/servers/talkpush/ai-interview-api/badges/score.svg)](https://glama.ai/mcp/servers/talkpush/ai-interview-api)
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-talkpush-ai-interview-api-3c31e67e/badge.svg)](https://www.tensorblock.co/mcp/servers/github-talkpush-ai-interview-api-3c31e67e)


Talkpush AI Interview API: run voice AI screening interviews over a simple REST API or MCP server, at a fixed price per completed interview.

This repository has quickstart examples in cURL, Node.js and Python, plus a local stdio MCP server that AI agents can run to read the Talkpush developer docs and to build, start and read AI screening interviews in a Talkpush workspace.

- AI interview API overview and pricing: https://developers.talkpush.com/ai-interview-api.html
- Quickstart guide: https://developers.talkpush.com/quickstart.html
- Create a free account ($10 credit, free test keys): https://crew.talkpush.com/interview-api/signup
- OpenAPI 3.1 spec: https://developers.talkpush.com/openapi.json
- MCP server docs: https://developers.talkpush.com/mcp-server.html
- Glama connector listing: https://glama.ai/mcp/connectors/com.talkpush.developers/ai-interview
- Glama MCP server listing: https://glama.ai/mcp/servers/talkpush/ai-interview-api

## What the AI interview API does

- Builds an AI interview from a job title, a role description, 1 to 6 skills with weights, and a language.
- Starts one interview per candidate from your server, with your own candidate id.
- Runs a browser voice interview on your page with the page SDK.
- Returns skill levels with quotes from the candidate, an optional CEFR language level, the transcript and a signed recording link.
- Sends the scored result to your endpoint as a signed `interview.completed` webhook.

TalkScore scores English and Spanish from the candidate's audio, using pronunciation and fluency, and maps the result to CEFR levels.

The API lives on your own workspace host, `https://<workspace>.crew.talkpush.com`. Authenticate with `Authorization: Bearer crw_pk_...`. A test key starts free test interviews.

## Pricing

Pay a fixed price per completed interview from prepaid credit. Every new workspace starts with $10 credit and free test keys.

| Tier | Target length | Price per completed interview |
| --- | --- | --- |
| Test | Test key, sandbox | Free |
| Quick | About up to 5 min | $0.30 |
| Standard | About 6 to 10 min | $0.50 |
| Extended | About 11 to 20 min | $1.00 |
| Deep | About 21 to 45 min | $1.99 |
| Language level | Add-on to any tier, CEFR level scored from the audio | +$0.30 |

USD. Above 50,000 interviews a year, 20% off. No-shows, abandoned interviews and calls that fail on our side are free. Durations are indicative; the fee is a fixed amount per completed interview. Full detail: https://developers.talkpush.com/pricing.html

## REST API endpoints

| Method | Path | What it does |
| --- | --- | --- |
| `POST` | `/v1/ai-interviews` | Build an AI interview from a role in one call. Answers `202` with status `building`. |
| `GET` | `/v1/ai-interviews` | List the published AI interviews. |
| `GET` | `/v1/ai-interviews/{id}` | Get one AI interview (`building`, `ready` or `failed`). |
| `POST` | `/v1/interviews` | Start one candidate's interview. Answers `201` with status `scheduled`. |
| `GET` | `/v1/interviews` | List interviews, newest first. Filters: `external_id`, `status`, `ai_interview_id`, `limit`, `cursor`. |
| `GET` | `/v1/interviews/{id}` | Get one interview and its result. |
| `POST` | `/v1/interviews/{id}/cancel` | Cancel an interview that has not started. |
| `POST` | `/v1/interviews/{id}/conversation_token` | Mint the single-use token the page SDK redeems for one call. |
| `GET` | `/v1/media/{token}` | Read a recording from a result's signed link. |

`POST` calls accept an optional `Idempotency-Key` header, so a retry never creates a second build or interview.

Webhook events: `interview.completed`, `interview.language_scored`, `interview.no_show`, `interview.failed`, `ai_interview.ready`, `ai_interview.failed`. Every webhook carries `Talkpush-Signature: t=<unix seconds>,v1=<hex>`, where `v1` is the HMAC-SHA256 of `"{t}.{raw request body}"` made with the address's signing secret.

## REST quickstart

Set your key and workspace:

```sh
export TALKPUSH_API_KEY="crw_pk_..."
export TALKPUSH_WORKSPACE="your-workspace"
```

### 1. Build an AI interview

```sh
curl https://$TALKPUSH_WORKSPACE.crew.talkpush.com/v1/ai-interviews \
  -H "Authorization: Bearer $TALKPUSH_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: build-cs-rep-1" \
  -d '{"title":"Customer Service Representative",
       "role":"Answers customers by phone and chat, handles billing questions and escalates what it cannot solve.",
       "skills":[{"name":"Empathy","weight":40},{"name":"Problem solving","weight":40}],
       "language":{"code":"en","weight":20}}'
```

The call answers `202` with status `building`. Wait for the `ai_interview.ready` webhook, or poll `GET /v1/ai-interviews/{id}` until status is `ready`.

### 2. Start an interview for a candidate

```sh
curl https://$TALKPUSH_WORKSPACE.crew.talkpush.com/v1/interviews \
  -H "Authorization: Bearer $TALKPUSH_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: cand_8841-job_2291" \
  -d '{"ai_interview_id":"iag-0123456789abcdef",
       "candidate":{"external_id":"cand_8841","name":"Maria Santos","email":"maria@example.com"},
       "metadata":{"ats_job_id":"job_2291"}}'
```

### 3. Mint the conversation token and start the call

```sh
curl -X POST https://$TALKPUSH_WORKSPACE.crew.talkpush.com/v1/interviews/iva-0123456789abcdef/conversation_token \
  -H "Authorization: Bearer $TALKPUSH_API_KEY"
```

The token is single-use and valid 15 minutes. Hand it to your page from your server, and never put it in a URL:

```js
import { Conversation } from "https://<workspace>.crew.talkpush.com/sdk/v1/interview-api.js";
const session = await Conversation.startSession({ conversationToken });
```

### 4. Receive the result

`interview.completed` is sent when the interview is scored. Verify the signature, store the result, and deduplicate on the event id. You can also poll `GET /v1/interviews/{id}`; `result` is `null` until status is `completed`.

## Examples

| Path | Language | What it does |
| --- | --- | --- |
| [`examples/curl/quickstart.sh`](examples/curl/quickstart.sh) | Bash and cURL | Builds an AI interview, waits until it is ready, starts a candidate interview, mints the conversation token and reads the interview. |
| [`examples/node/quickstart.mjs`](examples/node/quickstart.mjs) | Node.js 18+ (built-in `fetch`) | Same flow, plus `verifyWebhook` for `Talkpush-Signature`. |
| [`examples/python/quickstart.py`](examples/python/quickstart.py) | Python 3 (standard library) | Same flow, plus `verify_webhook` for `Talkpush-Signature`. |

```sh
./examples/curl/quickstart.sh
node examples/node/quickstart.mjs
python3 examples/python/quickstart.py
```

Each example reads `TALKPUSH_API_KEY` and `TALKPUSH_WORKSPACE`. Use a test key to run them for free.

## MCP server

### Remote MCP servers

- Public docs MCP server, no account or key: `https://developers.talkpush.com/mcp` (Streamable HTTP). Tools: `search_docs`, `get_page`, `list_pages`, `get_openapi`.
- Workspace MCP server, with workspace MCP credentials: `https://<workspace>.crew.talkpush.com/mcp`. Tools include `build_api_ai_interview`, `start_api_interview` and `get_api_interview`.

Example client configuration for the public docs server:

```json
{
  "mcpServers": {
    "talkpush-docs": {
      "url": "https://developers.talkpush.com/mcp"
    }
  }
}
```

### Local stdio MCP server (this repository)

[`mcp-server/index.mjs`](mcp-server/index.mjs) is a stdio MCP server. It starts with no environment variables, so the docs tools always work. The workspace tools call the Interview API REST endpoints and need `TALKPUSH_API_KEY` and `TALKPUSH_WORKSPACE`; without them they return a message explaining how to set them.

```sh
git clone https://github.com/talkpush/ai-interview-api.git
cd ai-interview-api
npm install
node mcp-server/index.mjs
```

Claude Desktop configuration:

```json
{
  "mcpServers": {
    "talkpush-ai-interview": {
      "command": "node",
      "args": ["/absolute/path/to/ai-interview-api/mcp-server/index.mjs"],
      "env": {
        "TALKPUSH_API_KEY": "crw_pk_...",
        "TALKPUSH_WORKSPACE": "your-workspace"
      }
    }
  }
}
```

Docker:

```sh
docker build -t talkpush-ai-interview-mcp .
docker run -i --rm -e TALKPUSH_API_KEY -e TALKPUSH_WORKSPACE talkpush-ai-interview-mcp
```

| Tool | Needs a key | What it does |
| --- | --- | --- |
| `search_docs` | No | Search the developer docs. Input: `query`, optional `limit`. |
| `get_page` | No | Get one docs page as Markdown. Input: `path`. |
| `list_pages` | No | List every docs page with its URL. |
| `get_openapi` | No | Get the OpenAPI 3.1 spec as YAML. |
| `list_ai_interviews` | Yes | List the published AI interviews. |
| `create_ai_interview` | Yes | Build an AI interview. Input: `role`, `skills`, `language`, optional `title`, `idempotency_key`. |
| `get_ai_interview` | Yes | Get one AI interview and its build status. |
| `list_interviews` | Yes | List candidate interviews, with filters. |
| `create_interview` | Yes | Start one candidate's interview. Input: `ai_interview_id`, `candidate`, optional `metadata`, `idempotency_key`. |
| `get_interview` | Yes | Get one interview and its scored result. |
| `cancel_interview` | Yes | Cancel an interview that has not started. |
| `create_conversation_token` | Yes | Mint the single-use token for the page SDK. |

## License

MIT. See [LICENSE](LICENSE).
