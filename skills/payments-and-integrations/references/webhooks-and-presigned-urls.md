# Payments, Webhooks & Presigned Storage Reference

## Webhook Signature & Idempotency Flow
1. Preserve the raw request buffer on the webhook route (`rawBody: true` in NestJS or `express.raw({ type: 'application/json' })`).
2. Verify signature before parsing/acting (`stripe.webhooks.constructEvent(rawBody, sig, secret)`).
3. Record `providerEventId` in a unique database column inside the same transaction as the credit/order update.
4. If inserting `providerEventId` hits a unique constraint violation, acknowledge `200 OK` without re-applying side effects.

## Presigned S3 / MinIO Uploads
- Validate `contentType` and `maxSizeBytes` server-side before generating the presigned PUT URL.
- Store only the generated object key (`tenants/{tenantId}/uploads/{uuid}`) rather than trusting user-supplied paths.

## Resilient Axios Calls
- Set `timeout` (e.g., `10_000` ms) on every client instance.
- Retry only idempotent requests or explicit safe endpoints on network errors / `429` / `5xx` with jittered exponential backoff.
- Log external request IDs (`x-request-id`) for support debugging while redacting `Authorization` headers and API keys.
