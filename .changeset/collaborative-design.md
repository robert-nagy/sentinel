---
'@robert-nagy/sentinel': minor
---

Design the UI/UX with the user before technical planning (issue #55). The new `sentinel-design` skill compares two alternatives in the integrated browser, iterates on a clickable prototype and stops for approval. It then publishes the approved revision to the issue; no design file is committed (ADR-0011). New commands: `sentinel design new`, `design package` and `design restore`, which rebuilds a design from the issue, checks it by hash and reports missing files or changed acceptance criteria. Intake and PRD offer the step, both SDLC skills look for an approved design before the RFC, and the reviewer compares the change with it. The RFC template gains a "UI/UX design" section. `sentinel issue attachments --upload-kinds image,video` supports GitHub uploads through `gh --attach`. Local issue comments no longer split at a `### ` line inside fenced code.
