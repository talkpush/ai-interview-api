#!/usr/bin/env node
// Talkpush AI Interview API quickstart (Node.js 18+, built-in fetch, no dependencies).
//
// Builds an AI interview, waits until it is ready, starts one candidate
// interview, mints the single-use conversation token for your page, and reads
// the interview back.
//
// Required environment variables:
//   TALKPUSH_API_KEY    a key from Integrations > API (a test key is free)
//   TALKPUSH_WORKSPACE  your workspace subdomain, the <workspace> in
//                       https://<workspace>.crew.talkpush.com
//
// No account yet? https://crew.talkpush.com/interview-api/signup
// Docs: https://developers.talkpush.com/quickstart.html

import crypto from "node:crypto";

const apiKey = process.env.TALKPUSH_API_KEY;
const workspace = process.env.TALKPUSH_WORKSPACE;
if (!apiKey || !workspace) {
  console.error("Set TALKPUSH_API_KEY and TALKPUSH_WORKSPACE first. Sign up: https://crew.talkpush.com/interview-api/signup");
  process.exit(1);
}
const base = `https://${workspace}.crew.talkpush.com`;

async function api(method, path, body, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (!response.ok) {
    throw new Error(`${method} ${path} answered ${response.status}: ${text}`);
  }
  return data;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Verify a webhook: Talkpush-Signature is "t=<unix seconds>,v1=<hex>", where v1 is
// the HMAC-SHA256 of "<t>.<raw request body>" made with the address's signing secret.
// Call this with the raw body bytes before JSON.parse, and deduplicate on event.id.
export function verifyWebhook(rawBody, signatureHeader, secret, toleranceSeconds = 300) {
  if (!signatureHeader) return false;
  const parts = Object.fromEntries(signatureHeader.split(",").map((p) => p.trim().split("=")));
  if (!parts.t || !parts.v1) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${parts.t}.`).update(rawBody).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(parts.v1);
  if (Math.abs(Date.now() / 1000 - Number(parts.t)) > toleranceSeconds) return false;
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function main() {
  // 1. Build an AI interview. Answers 202 with status "building".
  let ai = await api(
    "POST",
    "/v1/ai-interviews",
    {
      title: "Customer Service Representative",
      role: "Answers customers by phone and chat, handles billing questions and escalates what it cannot solve.",
      skills: [
        { name: "Empathy", weight: 40 },
        { name: "Problem solving", weight: 40 },
      ],
      language: { code: "en", weight: 20 },
    },
    { "Idempotency-Key": "build-cs-rep-1" },
  );
  console.log("AI interview:", ai.id, ai.status);

  // 2. Wait until it is "ready". In production, wait for the ai_interview.ready webhook.
  for (let i = 0; ai.status === "building" && i < 60; i++) {
    await sleep(5000);
    ai = await api("GET", `/v1/ai-interviews/${ai.id}`);
    console.log("AI interview:", ai.id, ai.status);
  }
  if (ai.status !== "ready") {
    throw new Error(`AI interview ${ai.id} is ${ai.status}: ${ai.failure_reason ?? "timed out"}`);
  }

  // 3. Start one interview for a candidate. Answers 201 with status "scheduled".
  const candidateId = process.env.CANDIDATE_EXTERNAL_ID ?? "cand_8841";
  const interview = await api(
    "POST",
    "/v1/interviews",
    {
      ai_interview_id: ai.id,
      candidate: {
        external_id: candidateId,
        name: process.env.CANDIDATE_NAME ?? "Maria Santos",
        email: process.env.CANDIDATE_EMAIL ?? "maria@example.com",
      },
      metadata: { source: "quickstart" },
    },
    { "Idempotency-Key": `${candidateId}-quickstart` },
  );
  console.log("Interview:", interview.id, interview.status);

  // 4. From your server, mint the single-use token for your candidate page (valid 15 minutes).
  const { token, expires_at: expiresAt } = await api("POST", `/v1/interviews/${interview.id}/conversation_token`);
  console.log("Conversation token expires at:", expiresAt, "(token length:", token.length + ")");
  console.log(`Page: import { Conversation } from "${base}/sdk/v1/interview-api.js";`);
  console.log("Page: const session = await Conversation.startSession({ conversationToken });");

  // 5. Read the interview. result is null until status is "completed".
  const current = await api("GET", `/v1/interviews/${interview.id}`);
  console.log("Interview status:", current.status, "result:", current.result);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
