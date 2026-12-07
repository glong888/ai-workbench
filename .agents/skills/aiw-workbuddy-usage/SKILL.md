---
name: aiw-workbuddy-usage
description: Sync this machine's WorkBuddy token/credit usage into the paired AI Workbench instance, on demand or from a WorkBuddy automation.
---

# AI Workbench WorkBuddy usage sync

Run the paired local connector once, then report its receipt:

```bash
npm run workbuddy-connector -- sync
```

The connector reads only WorkBuddy usage events (`model-usage`, `credit-usage`, `context-usage`) under `~/.workbuddy/projects`, aggregates them by day and model, and uploads the aggregate to the paired Workbench. It never uploads prompts, replies, code, files, cookies, or credentials.

Rules:

- `{"status":"stored"}` means Workbench accepted a new snapshot; `{"status":"ignored"}` means the snapshot did not replace the displayed sample (sampled earlier than the stored one or identical event).
- If the connector reports a missing/invalid pairing, tell the user to open `/ai/workbuddy-connector` in Workbench and run `setup` with a fresh upload key. Never ask for the key in chat and never paste it into a normal command line.
- If the command is unavailable or fails with a network error, report that and stop. Do not substitute `curl`, browser automation, SQL on `workbuddy.db`, or hand-counted token estimates.
- Preview only mode: `npm run workbuddy-connector -- sync --dry-run` prints the aggregate locally without uploading. `npm run workbuddy-connector -- status` checks local coverage.
