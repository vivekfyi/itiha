---
id: "0002"
title: "Keep portable project summaries alongside the ledger"
status: accepted
domain: architecture
date: "2026-12-31T12:48:00Z"
supersedes: []
superseded_by: []
---

# Portable project summaries

A repository reader may have no shell, server connection or script execution. Derive stable Markdown and JSON from ledger records and keep them in Git. The append-only ledger remains authoritative. Use the same field selection and scrubber for the no-script HTML overview and PNG. An interactive export can carry more data and requires separate review.

Refresh summaries on state writes after initialization or explicit sync. Compare a fresh in-memory replay in CI, avoiding cache and filesystem timestamp differences. Do not create commits unless explicitly requested.

Use distinct lifecycle entries with a shared run ID to preserve append-only history. Verification records do not imply task acceptance.
