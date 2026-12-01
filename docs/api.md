# Quiz Studio HTTP API

The [application API](final-product-spec.md#3-application-api) specifies authentication, authoring, publication, joining, submission and results. The [explanation API](final-product-spec.md#42-browser--application) specifies commands, statuses, errors, polling and retries. Shared wire validators live in [shared/contracts.ts](../shared/contracts.ts).

Start a browser session with `GET /api/auth/session`. Send the returned `csrfToken` in `X-CSRF-Token` on writes, including login and logout. The login response rotates the token and session cookie. Results and explanations are read from the owning student's saved submission. The frontend submits only answer identifiers.

The Mac launcher serves API and frontend at the same origin. The demo quiz's code is `QUIZDEMO`. Its published key stays on the server until an authorized student reads their own graded result.

## Model adapter configuration

The implementation additionally supports `AI_ADAPTER=chat-completions-v1`. With this adapter, configure the full endpoint URL. It sends the system instructions and schema as the system message, the canonical input JSON as the user message, and asks for one JSON object. It validates the returned message content and maps prompt/completion token counts to input/output usage. `json-gateway-v1` uses the gateway envelope defined in the specification.

The application stores fixture and live results under separate versions, checks ownership before reuse, and rejects any feedback whose missed/extra options disagree with the saved selections. See the [adapter](../server/src/modules/explanations/adapter.ts) and [validation rules](../server/src/modules/explanations/contracts.ts).
