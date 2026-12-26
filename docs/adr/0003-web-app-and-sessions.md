# ADR 0003: A read-only web app, with sessions separate from API keys

- **Status:** accepted
- **Date:** 2026-12-21, written after the code

## Context

The requirements deferred a UI (FR-L08), because tenants are backend systems and the API covers
the whole journey. But the people at a tenant also need to see what happened to their messages,
and reading raw JSON from `GET /batches/:id` doesn't work for that.

A UI means a second kind of caller: a person in a browser, not a system holding a secret.

## Options

1. **No UI.** Tenants build their own views on top of the API.
2. **A UI that uses the API key.** One credential, but the key would sit in a browser, where any
   script on the page could read it, and it can submit batches.
3. **A UI with its own users and sessions**, read-only.

## Decision

**Option 3.**

- `apps/web` is a Vite + React app that only **reads**: batches, messages with their attempts,
  and API keys (masked).
- People sign in with email and password. They get a session cookie that page scripts can't read
  (`HttpOnly`) and other sites can't send (`SameSite=Strict`). It's stored hashed in `sessions`
  and expires after 7 days.
- **API keys and sessions don't replace each other.** An API key can't open the web app's routes,
  and a session can't submit a batch. Tests check both directions.
- The operator creates users, like tenants. Users don't sign themselves up (FR-L07).
- Passwords are hashed with scrypt, which is deliberately slow and salted. A wrong password and an
  unknown email get the same answer, in the same time.

## Consequences

- **Good:** an API key never reaches a browser, and a stolen session can only read.
- **Good:** the web app reuses the same tenant filtering, so tenant isolation is tested on its
  routes too.
- **Bad:** a second authentication system to secure and maintain: passwords, sessions, expiry,
  cookies.
- **Bad:** scope grew beyond the V1 requirements. FR-L08 is half done: tracking is built,
  submitting isn't.

## When to revisit

- Tenants want to submit from the UI: decide whether a session may write, and what protects it
  (CSRF, rate limits).
- Tenants want their own sign-in (SSO): replace passwords rather than add to them.
