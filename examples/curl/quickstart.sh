#!/usr/bin/env bash
# Talkpush AI Interview API quickstart (cURL).
#
# Builds an AI interview, waits until it is ready, starts one candidate
# interview, mints the single-use conversation token for your page, and reads
# the interview back.
#
# Required environment variables:
#   TALKPUSH_API_KEY    a key from Integrations > API (a test key is free)
#   TALKPUSH_WORKSPACE  your workspace subdomain, the <workspace> in
#                       https://<workspace>.crew.talkpush.com
# Optional:
#   CANDIDATE_EXTERNAL_ID, CANDIDATE_NAME, CANDIDATE_EMAIL
#
# No account yet? https://crew.talkpush.com/interview-api/signup
# Docs: https://developers.talkpush.com/quickstart.html

set -euo pipefail

: "${TALKPUSH_API_KEY:?Set TALKPUSH_API_KEY to a key from Integrations > API}"
: "${TALKPUSH_WORKSPACE:?Set TALKPUSH_WORKSPACE to your workspace subdomain}"

BASE="https://${TALKPUSH_WORKSPACE}.crew.talkpush.com"
AUTH="Authorization: Bearer ${TALKPUSH_API_KEY}"
CANDIDATE_EXTERNAL_ID="${CANDIDATE_EXTERNAL_ID:-cand_8841}"
CANDIDATE_NAME="${CANDIDATE_NAME:-Maria Santos}"
CANDIDATE_EMAIL="${CANDIDATE_EMAIL:-maria@example.com}"

json_field() {
  # json_field <field>: prints a top-level string field from JSON on stdin.
  python3 -c 'import json,sys; v=json.load(sys.stdin).get(sys.argv[1]); print("" if v is None else v)' "$1"
}

# 1. Build an AI interview. Answers 202 with status "building".
echo "Building the AI interview..."
AI_JSON=$(curl -sS -X POST "${BASE}/v1/ai-interviews" \
  -H "${AUTH}" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: build-cs-rep-1" \
  -d '{
    "title": "Customer Service Representative",
    "role": "Answers customers by phone and chat, handles billing questions and escalates what it cannot solve.",
    "skills": [{"name": "Empathy", "weight": 40}, {"name": "Problem solving", "weight": 40}],
    "language": {"code": "en", "weight": 20}
  }')
echo "${AI_JSON}"
AI_ID=$(printf '%s' "${AI_JSON}" | json_field id)
if [ -z "${AI_ID}" ]; then
  echo "No AI interview id in the response. Check the error above." >&2
  exit 1
fi

# 2. Wait until the AI interview is "ready" (or "failed").
for _ in $(seq 1 60); do
  AI_JSON=$(curl -sS "${BASE}/v1/ai-interviews/${AI_ID}" -H "${AUTH}")
  STATUS=$(printf '%s' "${AI_JSON}" | json_field status)
  echo "AI interview ${AI_ID}: ${STATUS}"
  case "${STATUS}" in
    ready) break ;;
    failed) echo "${AI_JSON}" >&2; exit 1 ;;
  esac
  sleep 5
done
if [ "${STATUS}" != "ready" ]; then
  echo "The AI interview was not ready in time." >&2
  exit 1
fi

# 3. Start one interview for a candidate. Answers 201 with status "scheduled".
echo "Starting the candidate interview..."
IV_JSON=$(curl -sS -X POST "${BASE}/v1/interviews" \
  -H "${AUTH}" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: ${CANDIDATE_EXTERNAL_ID}-quickstart" \
  -d "{
    \"ai_interview_id\": \"${AI_ID}\",
    \"candidate\": {\"external_id\": \"${CANDIDATE_EXTERNAL_ID}\", \"name\": \"${CANDIDATE_NAME}\", \"email\": \"${CANDIDATE_EMAIL}\"},
    \"metadata\": {\"source\": \"quickstart\"}
  }")
echo "${IV_JSON}"
IV_ID=$(printf '%s' "${IV_JSON}" | json_field id)
if [ -z "${IV_ID}" ]; then
  echo "No interview id in the response. Check the error above." >&2
  exit 1
fi

# 4. From your server, mint the single-use token for your candidate page.
#    The token is valid 15 minutes. Never put it in a URL.
echo "Minting the conversation token..."
curl -sS -X POST "${BASE}/v1/interviews/${IV_ID}/conversation_token" -H "${AUTH}"
echo
echo "Give the token to your page and start the call:"
echo "  import { Conversation } from \"${BASE}/sdk/v1/interview-api.js\";"
echo "  const session = await Conversation.startSession({ conversationToken });"

# 5. Read the interview. "result" is null until status is "completed".
#    In production, receive the scored result on your signed webhook instead.
echo "Reading the interview..."
curl -sS "${BASE}/v1/interviews/${IV_ID}" -H "${AUTH}"
echo
