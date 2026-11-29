# 1. Keep the v0 public contract through the Vite rebuild

Date: 2026-11-29 · Status: accepted

## Context

Customer sites embed `https://cdn.easysocial.in/es.chat.min.js?t=TOKEN` (or `cdn.msgmaker.in`, or `es.chat.js`) and
some may restyle the widget through its `.es-*` classes. We can't update those pages.

## Decision

The rebuild keeps the four file names at the CDN root, `?t=` and `?token=`, the `.es-*` class names and DOM shape, and
the visual design. Shadow DOM isolation is deferred because it would break customer CSS overrides.

## Consequences

- `tests/dist/contract.test.ts` and `compare.html` guard the contract.
- Changes that break it (Shadow DOM, renamed classes, new file names) need a versioned path such as `/v2/es.chat.min.js`
  and a new snippet in the app, not an in-place deploy.
