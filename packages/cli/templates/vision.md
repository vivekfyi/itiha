---
project_key: "{{PROJECT_KEY}}"
name: "{{PROJECT_NAME}}"
owner:
  type: human
goals:
  - Ship reliable, well-documented increments with full provenance
non_goals:
  - Expanding scope mid-task (park unrelated items as new tasks)
constraints:
  - Strict 3-attempt retry cap per task
  - Mandatory secret scrubbing before committing or exporting provenance
---

# Vision & Scope

Describe what **{{PROJECT_NAME}}** is building, target users, and architectural boundaries here. This document is human-owned; agents treat it as read-only context.
