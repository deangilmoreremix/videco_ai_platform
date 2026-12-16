# Videco API (for Zapier and scripts)

Read your leads and videos from other tools with an API key.

## Get a key
1. Open **Settings → API Key** and click **Generate API key**. (Lite plans can't create keys.)
2. Copy the key straight away. Videco stores only a fingerprint of it, so it can't show the key again.
3. **Regenerate** replaces the key, and **Revoke** turns it off. In both cases the old key stops working at once.

Keys look like `api_<64 characters>_videco.io`. Treat a key like a password: anyone who has it can read your leads.

## Send the key
Use any one of these:
- `Authorization: Bearer <key>` (recommended)
- `x-api-key: <key>`
- `"api_key": "<key>"` in a JSON body (the format the original Videco API used)

A missing, wrong or revoked key gets `401 {"error": "..."}`.

## Endpoints
Base URL: your site, e.g. `https://yoursite.netlify.app`. Every endpoint accepts `GET` (query parameters) or `POST` (JSON body).

| Endpoint | Returns |
|---|---|
| `/api/v1/auth/login` | `{"ok": true, "user_id": "..."}`; use it to test a key |
| `/api/v1/leads` | Your leads, newest first: `id, video_id, name, email, phone, message, data, created_at` |
| `/api/v1/videos` | Your videos, newest first: `id, name, campaign_name, url, status, media_status, type, created_at` |

The list endpoints take three options:
- `since`: an ISO date/time; only rows created after it are returned.
- `limit`: 1–100, default 50.
- `page`: 0-based page number, for when there are more than `limit` rows.

A full page comes back with the header `X-Has-More: true`. Keep requesting `page=1`, `page=2`, … until a page has fewer than `limit` rows (`X-Has-More: false`). A request without `page` returns only the newest `limit` rows.

```bash
curl -H "Authorization: Bearer $VIDECO_API_KEY" \
  "https://yoursite.netlify.app/api/v1/leads?limit=10"
```

## Zapier
- **Authentication:** an API Key field, tested with `GET /api/v1/auth/login` and sent as `Authorization: Bearer {{api_key}}`.
- **Trigger "New lead":** polling `GET /api/v1/leads?limit=100`. Each lead has a stable `id`, so Zapier skips leads it has already seen.
- **Limit:** each poll sees only the newest 100 leads. Zapier doesn't page through results for live Zaps (its trigger pagination only applies to dynamic dropdowns), so if more than 100 leads arrive between two polls, the oldest of them never reach Zapier. They're still in Videco. To export everything, use `page` from a script, as above.

## Revoking a key in an emergency
Use **Settings → API Key → Revoke**. If Settings isn't available, revoke a user's key in the Supabase SQL Editor:

```sql
update public.apikey set revoked_at = now()
where user_id = '<user id>' and revoked_at is null;
```
