---
name: watch-releases-yourself
description: After a push or a tag, watch the GitHub run and report each result without being asked
metadata:
  type: feedback
---

After a push or a tag, watch the GitHub run and report each step that changes: tests, builds, publish, and every retry (the owner, 2026-12-25).

**Why:** the agent watched the 0.7.0 run in the background but told the owner nothing between start and end, so the owner had to ask. It also reported "all tests passed" from the exit code of the wrong command.

**How to apply:** start a watcher that reports each job result, not only the end. Read the conclusion of each job before you say "passed". GitHub often has no free Mac: "not acquired by Runner" is no test failure, so rerun with `--failed`. CI uses the newest LTS Node, so it can fail where the local Node passes.
