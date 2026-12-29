#!/usr/bin/env python3
"""Talkpush AI Interview API quickstart (Python 3, standard library only).

Builds an AI interview, waits until it is ready, starts one candidate
interview, mints the single-use conversation token for your page, and reads
the interview back.

Required environment variables:
  TALKPUSH_API_KEY    a key from Integrations > API (a test key is free)
  TALKPUSH_WORKSPACE  your workspace subdomain, the <workspace> in
                      https://<workspace>.crew.talkpush.com

No account yet? https://crew.talkpush.com/interview-api/signup
Docs: https://developers.talkpush.com/quickstart.html
"""

import hashlib
import hmac
import json
import os
import sys
import time
import urllib.error
import urllib.request

API_KEY = os.environ.get("TALKPUSH_API_KEY")
WORKSPACE = os.environ.get("TALKPUSH_WORKSPACE")
if not API_KEY or not WORKSPACE:
    sys.exit("Set TALKPUSH_API_KEY and TALKPUSH_WORKSPACE first. Sign up: https://crew.talkpush.com/interview-api/signup")

BASE = "https://%s.crew.talkpush.com" % WORKSPACE


def api(method, path, body=None, headers=None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    request = urllib.request.Request(BASE + path, data=data, method=method)
    request.add_header("Authorization", "Bearer " + API_KEY)
    request.add_header("Accept", "application/json")
    if data is not None:
        request.add_header("Content-Type", "application/json")
    for key, value in (headers or {}).items():
        request.add_header(key, value)
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            raw = response.read().decode("utf-8")
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", "replace")
        raise SystemExit("%s %s answered %s: %s" % (method, path, error.code, detail))


def verify_webhook(raw_body, signature_header, secret, tolerance_seconds=300):
    """Verify Talkpush-Signature: t=<unix seconds>,v1=<hex>.

    v1 is the HMAC-SHA256 of "<t>.<raw request body>" made with the address's
    signing secret. Pass the raw body bytes, before json.loads, and deduplicate
    on the event id.
    """
    if not signature_header:
        return False
    parts = dict(p.strip().split("=", 1) for p in signature_header.split(",") if "=" in p)
    t, v1 = parts.get("t"), parts.get("v1")
    if not t or not v1:
        return False
    try:
        if abs(time.time() - int(t)) > tolerance_seconds:
            return False
    except ValueError:
        return False
    expected = hmac.new(secret.encode("utf-8"), t.encode("utf-8") + b"." + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, v1)


def main():
    # 1. Build an AI interview. Answers 202 with status "building".
    ai = api("POST", "/v1/ai-interviews", {
        "title": "Customer Service Representative",
        "role": "Answers customers by phone and chat, handles billing questions and escalates what it cannot solve.",
        "skills": [{"name": "Empathy", "weight": 40}, {"name": "Problem solving", "weight": 40}],
        "language": {"code": "en", "weight": 20},
    }, {"Idempotency-Key": "build-cs-rep-1"})
    print("AI interview:", ai["id"], ai["status"])

    # 2. Wait until it is "ready". In production, wait for the ai_interview.ready webhook.
    tries = 0
    while ai["status"] == "building" and tries < 60:
        time.sleep(5)
        ai = api("GET", "/v1/ai-interviews/" + ai["id"])
        print("AI interview:", ai["id"], ai["status"])
        tries += 1
    if ai["status"] != "ready":
        raise SystemExit("AI interview %s is %s: %s" % (ai["id"], ai["status"], ai.get("failure_reason") or "timed out"))

    # 3. Start one interview for a candidate. Answers 201 with status "scheduled".
    candidate_id = os.environ.get("CANDIDATE_EXTERNAL_ID", "cand_8841")
    interview = api("POST", "/v1/interviews", {
        "ai_interview_id": ai["id"],
        "candidate": {
            "external_id": candidate_id,
            "name": os.environ.get("CANDIDATE_NAME", "Maria Santos"),
            "email": os.environ.get("CANDIDATE_EMAIL", "maria@example.com"),
        },
        "metadata": {"source": "quickstart"},
    }, {"Idempotency-Key": candidate_id + "-quickstart"})
    print("Interview:", interview["id"], interview["status"])

    # 4. From your server, mint the single-use token for your candidate page (valid 15 minutes).
    token = api("POST", "/v1/interviews/" + interview["id"] + "/conversation_token")
    print("Conversation token expires at:", token["expires_at"])
    print('Page: import { Conversation } from "%s/sdk/v1/interview-api.js";' % BASE)
    print("Page: const session = await Conversation.startSession({ conversationToken });")

    # 5. Read the interview. result is null until status is "completed".
    current = api("GET", "/v1/interviews/" + interview["id"])
    print("Interview status:", current["status"], "result:", json.dumps(current["result"]))


if __name__ == "__main__":
    main()
