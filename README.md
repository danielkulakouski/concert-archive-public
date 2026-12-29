# Concert Archive

A self-hosted, private video archive designed to move concert recordings out of a phone's photo library without losing the originals or relying on an expensive media-streaming service.

The project combines iOS Shortcuts, Cloudflare Workers AI, private R2 object storage, D1, and a small authenticated web gallery. It stores original video bytes, not recompressed video.

## Features

- Scan videos chronologically, classify a small JPEG preview, and cache the AI result by frame digest.
- Archive only confident concert classifications; retain uncertain items for review.
- Upload directly to private R2 with a short-lived signed URL bound to the exact file size and MD5.
- Verify stored size, checksum and retrievability, then independently verify a full downloaded copy against the original SHA-256.
- Resume scanning from a server-side checkpoint.
- Browse videos by date, search by filename, custom name or artist, and organize recordings into concert folders.
- Stream or download originals through a gallery protected by Cloudflare Access.
- Enforce application-side usage quotas and a 100 GB total reservation ceiling. Storage above Cloudflare's free allowance can still be charged.

## Architecture

```mermaid
flowchart LR
  A[iPhone Shortcuts] -->|JPEG preview + metadata| B[Archive Worker]
  B --> C[Workers AI]
  B --> D[(D1 metadata and quotas)]
  B -->|Short-lived signed PUT| A
  A -->|Original bytes| E[(Private R2)]
  B -->|Short-lived recovery GET| A
  A -->|Full SHA-256 receipt| B
  F[Owner browser] --> G[Cloudflare Access]
  G --> H[Gallery Worker]
  H --> D
  H --> E
```

The upload Worker and gallery Worker are separate. The gallery has no R2 signing credentials or Shortcut token. Both share a D1 database and the same private R2 bucket.

## Getting started

### Prerequisites

- A Cloudflare account with Workers, D1, R2 (Standard storage), Workers AI and Access.
- An iPhone with Shortcuts.
- Node.js 24+ and Python 3 for local tests.

This repository contains the Worker modules, schema migrations and tests. It does **not** include a ready-to-import iPhone shortcut, a live public demo, real media, private deployment records, or credentials. Provision your own Cloudflare resources and configure the Shortcuts locally.

### 1. Provision resources

Create a **private Standard** R2 bucket named `concert-archive` (the default bucket name is used in the signing code; change it consistently in both signing modules if you choose a different name). Do not enable a public bucket URL.

Create a D1 database, then apply every SQL file in `migrations/` in numeric order, once. The schema starts with upload and AI switches disabled; legacy pilot tables are empty on a new installation.

Create two separate module Workers. Upload the respective entrypoint and its sibling ES modules using the Cloudflare deployment tooling or REST API:

| Worker | Entry module | Extra modules |
| --- | --- | --- |
| Archive | `src/index.mjs` | `archive.mjs`, `pilot.mjs`, `uploads.mjs`, `scan.mjs`, `r2-sign.mjs` |
| Gallery | `src/gallery/index.mjs` | `access.mjs`, `organization.mjs`, `ui.mjs` |

Use a supported Cloudflare Workers compatibility date. Bind the same D1 database and private R2 bucket to both as listed below. Use least-privilege deployment credentials and never put secrets in source, shell history, URLs, or logs.

### 2. Configure Worker bindings

**Archive Worker**

| Binding | Type | Meaning |
| --- | --- | --- |
| DB | D1 | Archive metadata database |
| ARCHIVE | R2 | Private bucket |
| AI | Workers AI | Model binding |
| PILOT_HOST | Variable | Exact archive Worker hostname, without scheme or slash |
| PILOT_ENABLED | Variable | Keep as `false`; legacy pilot routes are disabled |
| R2_ACCOUNT_ID | Variable | Your Cloudflare account ID |
| SHORTCUT_TOKEN | Secret | Strong independently generated bearer secret (at least 32 characters) |
| R2_ACCESS_KEY_ID | Secret | The bucket-scoped R2 S3 access key |
| R2_SECRET_ACCESS_KEY | Secret | The matching R2 S3 secret |

The model is `@cf/cloudflare/clef-flash`. Verify availability and pricing before enabling it. Generate the S3 key with permissions restricted to the archive bucket. Never put these keys on the gallery Worker or iPhone.

**Gallery Worker**

| Binding | Type | Meaning |
| --- | --- | --- |
| DB | D1 | Same metadata database |
| ARCHIVE | R2 | Same private bucket |
| GALLERY_HOST | Variable | Exact gallery Worker hostname |
| GALLERY_ENABLED | Variable | `false` until Access is configured and tested |
| ACCESS_TEAM_DOMAIN | Variable | Your Access issuer URL, such as `https://example.cloudflareaccess.com` |
| ACCESS_AUD | Variable | Audience value from the Access application |
| ACCESS_EMAIL | Secret | The exact owner's permitted email |

Configure a Cloudflare Access self-hosted application for the gallery hostname, allow only the owner's exact identity, and verify the origin independently rejects requests lacking a valid signed JWT. Disable unneeded preview URLs and request logging containing sensitive headers or signed URLs. Test both authorized and unauthorized access before setting `GALLERY_ENABLED=true`.

### 3. Configure the phone and enable a conservative trial

The phone communicates with the archive Worker using the shared bearer secret, stored locally in Shortcuts. Use the URL returned by the server for the direct upload/download; **never forward the bearer token to the signed R2 URL**.

Build a helper shortcut that accepts one original Photos video, retrieves its original name and capture timestamp using ISO 8601 with timezone, generates a JPEG first-frame preview resized to 512 px, and calls the scan API. Keep the original asset untouched. Use the original video bytes for size, MD5, SHA-256, upload and recovery checks, not the JPEG.

| Endpoint | Method | Purpose |
| --- | --- | --- |
| /api/scan/next | GET | Retrieve chronological scan cursor |
| /api/scan/classify | POST | Send raw JPEG body and capture metadata headers |
| /api/uploads/init | POST | Reserve bytes and request a signed PUT URL |
| /api/uploads/status | POST | Verify stored object length/checksums |
| /api/uploads/download | POST | Obtain a signed GET URL and recovery challenge |
| /api/uploads/confirm-recovery | POST | Confirm recovered SHA-256 |
| /api/scan/complete | POST | Complete a scan only after required recovery evidence |
| /api/archive/capacity | GET | Inspect reserved and verified capacity |

Metadata for scan classification: `Content-Type: image/jpeg`, `X-Archive-Recorded-At` (ISO 8601 timestamp with timezone), `X-Archive-Source-Name` (original filename). The response contains `decision`, `sourceKey`, `frameSha256`, and `scanComplete`.

The upload-init JSON body contains `sha256`, `md5`, `size`, `name`, `recordedAt`, and `frameSha256`. Only perform the PUT for `status: upload_ready`, with the supplied content length, content MD5 and `If-None-Match: *` headers. Poll status by SHA-256. For an already-verified object, skip upload and check its recovery receipt.

Download the entire original from the signed recovery URL, hash the exact saved bytes, compare the digest to the original, and POST `sha256`, `recoveredSha256`, `recoveryId` to confirm. Then POST `sourceKey` and `sha256` to complete the scan. Non-concert and uncertain classifications are checkpointed automatically; uncertain items should be reviewed manually. Stop on any unexpected response.

A wrapper shortcut fetches the next cursor, finds Photos videos newer than that timestamp sorted oldest first, repeats the helper one video at a time, and stops on an unfinished item. Use small batches initially. The date cursor has a five-second overlap with deduplication; it is not a guarantee of coverage for older imports, duplicate capture timestamps, or arbitrarily reordered assets. Do not use a scan checkpoint as authorization to delete anything.

When configuration and access checks are complete, enable the trial with an intentional administrative D1 update:

```sql
UPDATE archive_controls
SET uploads_enabled=1, ai_enabled=1,
    ai_daily_neurons=1000,
    upload_daily_requests=3,
    upload_daily_bytes=2000000000
WHERE id=1;
```

Keep the 100 GB cap or reduce it to your desired budget. Test one file end to end and open the recovered video before trusting the workflow.

## Cost and safety

- R2 Standard storage and operation quotas are account-wide. Internet egress is free, but storage above the free tier and excess operations may be billed.
- AI reserves a conservative allowance of 100 neurons per new preview, with an application limit of 10 new previews per day by default (up to 50). Account-wide Workers AI limits are separate.
- Daily upload attempt, byte, authenticated API, gallery and recovery-download limits are enforced server-side. Daily counters reset at midnight UTC. The total reservation cap does not reset.
- Signed URLs expire and are scoped to a content-addressed object; upload requests cannot overwrite an existing object.
- No API grants permission to delete source videos. An automated client recovery receipt is evidence supplied by the client, not a server-computed full-file SHA-256.
- Avoid deleting the only original until you have verified the archive, have an independent recovery plan, and understand your storage provider's terms.

Cloudflare pricing and limits can change. Consult its official [R2 pricing](https://developers.cloudflare.com/r2/pricing/), [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/), and [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) before deployment. Configure an account-level billing alert; the archive's internal caps do not constitute an absolute account-wide spending cap.

## Development

```sh
npm test
npm run test:quotas
```

Tests use synthetic video metadata, local SQLite and mocked Cloudflare bindings. They cover authentication, upload signatures, server-side quota enforcement, gallery range streaming, metadata editing and scan/recovery state transitions. They make no live Cloudflare requests.

## Status

This is an early-stage personal archival project, not a hosted commercial service. The public snapshot omits private operational history and media. Automated upload and recovery should be validated on your own device before large migrations. Contributions and security feedback are welcome.

## License

MIT.
