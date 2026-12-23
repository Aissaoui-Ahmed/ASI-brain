---
name: payments-and-integrations
description: "Stripe/PayPal webhook verification and idempotency, S3/MinIO presigned URLs, and resilient Axios HTTP integrations. Use when implementing payments, webhooks, media uploads, or third-party API clients."
triggers: [stripe, paypal, webhook, presigned url, s3, minio, payment]
---

# Payments & Third-Party Integrations Skill

## Stripe & PayPal
- Always verify webhook signatures (`stripe.webhooks.constructEvent` / PayPal signature verification) using the raw request body before processing events.
- Enforce idempotency using unique payment/webhook event IDs stored in the database so duplicate webhook deliveries never double-credit users.
- Store provider customer IDs, payment intent IDs, status, and currency cleanly; never store raw card details.

## Media, Storage & External APIs (S3 / MinIO / Bunny / BytePlus / AWS SES)
- Use presigned URLs for direct client uploads/downloads to AWS S3 or MinIO instead of proxying large files through Node.js memory.
- Configure Axios clients with explicit timeouts, retries with exponential backoff for transient 5xx/429 errors, and structured logging of external request IDs.
- Keep all API keys and secrets in environment variables validated at startup.

## References
- Webhook signature, idempotency, and presigned URL patterns: [webhooks-and-presigned-urls.md](./references/webhooks-and-presigned-urls.md)
