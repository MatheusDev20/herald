# C4 — System context

Task 8 of the [roadmap](../getting-started.md). Herald, the people and systems that use it, and the
systems it depends on.

```mermaid
flowchart TB
  tenantSystem["<b>Tenant's backend system</b><br/>[Software system]<br/>Submits batches and tracks them"]
  tenantPerson["<b>Tenant user</b><br/>[Person]<br/>Checks what happened to messages"]
  operator["<b>Herald operator</b><br/>[Person]<br/>Creates tenants and users"]

  herald["<b>Herald</b><br/>[Software system]<br/>Accepts batches of notifications, delivers them<br/>in the background, retries, and reports outcomes"]

  provider["<b>Provider</b><br/>[External system]<br/>Sends the message on a channel.<br/>The fake channel in V1"]
  recipient["<b>Recipient</b><br/>[Person]<br/>Receives the notification"]

  tenantSystem -- "Submits batches, reads status<br/>[JSON/HTTPS, API key]" --> herald
  tenantPerson -- "Views batches and messages<br/>[Browser, session cookie]" --> herald
  operator -- "Creates tenants and users<br/>[JSON/HTTPS, admin key]" --> herald
  herald -- "Sends each message, with its ID<br/>[Channel adapter]" --> provider
  provider -- "Delivers" --> recipient

  classDef system fill:#1168bd,stroke:#0b4884,color:#fff
  classDef external fill:#999,stroke:#6b6b6b,color:#fff
  classDef person fill:#08427b,stroke:#052e56,color:#fff
  class herald system
  class provider external
  class tenantSystem external
  class tenantPerson,operator,recipient person
```

**Boundaries worth noticing:**

- Herald never talks to recipients. Only the provider does, so Herald only knows what the provider
  reports.
- Herald passes the message ID to the provider on every attempt, so a provider that drops repeats
  can turn at-least-once into exactly-once
  ([Q2](../characteristics.md#q2-which-is-worse-a-duplicate-send-or-a-missed-one-what-makes-two-requests-the-same)).
