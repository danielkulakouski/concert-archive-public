# Concert Archive

A self-hosted, private video archive designed to move selected recordings out of a phone's photo library without losing the originals or relying on an expensive media-streaming service. Concert recordings are the default use case; the visual matching criteria can be customized.

The project combines iOS Shortcuts, Cloudflare Workers AI, private R2 object storage, D1, and a small authenticated web gallery. It stores original video bytes, not recompressed video.

[![Concert Archive demo showing the private video gallery](docs/gallery-preview.jpg)](https://youtu.be/saMdzrwqvZo)

[Watch on YouTube](https://youtu.be/saMdzrwqvZo) · [Download the 41-second demo](https://raw.githubusercontent.com/danielkulakouski/concert-archive-public/main/docs/gallery-demo.mp4)

See how to free up iCloud space, verify archived originals and change the AI prompt to match other recordings. The demo uses sample data and a simulated Shortcut run.

## Features

- Scan videos chronologically, classify a small JPEG preview, and cache the AI result by frame digest.
- Archive only confident matches to configurable visual criteria; retain uncertain items for review.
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

This repository contains Worker modules, schema migrations, tests, and two signed, credential-free iPhone Shortcut templates. It does **not** include a live public demo, real media, private deployment records, or credentials. Provision your own Cloudflare resources and configure the Shortcuts locally.

### 1. Provision resources

Create a **private Standard** R2 bucket named `concert-archive` (the default bucket name is used in the signing code; change it consistently in both signing modules if you choose a different name). Do not enable a public bucket URL.

Create a D1 database, then apply every SQL file in `migrations/` in numeric order, once. The schema starts with upload and AI switches disabled; legacy pilot tables are empty on a new installation.

Create two separate module Workers. Upload the respective entrypoint and its sibling ES modules using the Cloudflare deployment tooling or REST API:

| Worker | Entry module | Extra modules |
| --- | --- | --- |
| Archive | `src/index.mjs` | `archive.mjs`, `classification-config.mjs`, `pilot.mjs`, `uploads.mjs`, `scan.mjs`, `r2-sign.mjs` |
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
| ARCHIVE_MATCH_LABEL | Optional variable | Short human-readable label (default: concert) |
| ARCHIVE_MATCH_INSTRUCTIONS | Optional variable | Visual yes/no question (default: concert criterion; max 1,000 characters) |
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

Import these two signed templates in order (open the GitHub file, download its raw bytes, then open it in Files on the iPhone):

1. [Archive One Video (Fixed).shortcut](shortcuts/Archive%20One%20Video%20(Fixed).shortcut) — processes one Photos video, creates a preview, uploads a match and verifies recovery.
2. [Archive Videos (Fixed).shortcut](shortcuts/Archive%20Videos%20(Fixed).shortcut) — retrieves the scan cursor, finds videos chronologically and runs the helper.

In **both** imported shortcuts, replace the first Text action with your Archive Worker base URL (no trailing slash) and the second Text action with `Bearer YOUR_OWN_SHORTCUT_TOKEN`. Keep the `Bearer ` prefix. Never share or commit the configured shortcuts.

The helper reads the video directly from Photos. It does not save a temporary copy in Files. The custom Date Taken format is already set to `yyyy-MM-dd'T'HH:mm:ssXXX`.

**Photos deletion is off by default.** Leave the third Text action (`DELETE_AFTER_VERIFICATION`) at `OFF` for testing. Verify a downloaded copy and keep an independent backup. To opt in, check that **Delete Photos** targets only `OriginalPhoto`. If the input appears blank, select that variable manually. Then set the third Text action to `ON`. Deletion syncs across iCloud Photos devices. The helper never empties Recently Deleted.

Previously archived matches can go through a fresh download and hash comparison. Each recovery request counts toward the daily limit, even for a previously verified file. Gallery playback uses a separate counter. A `DONE` result alone does not prove that Photos deleted anything.

In the batch shortcut, reselect the imported helper in the **Run Shortcut** action and confirm its input is **Repeat Item**. The template uses a one-video limit for a safe first run. Increase it gradually once verified. If iOS blocks a larger batch from being passed to a shortcut, enable large-data sharing under the Shortcuts advanced settings only after inspecting both workflows.

The helper accepts one original Photos video, retrieves its original name and capture timestamp using ISO 8601 with timezone, generates a JPEG first-frame preview resized to 512 px, and calls the scan API. Keep the original asset untouched. Use the original video bytes for size, MD5, SHA-256, upload and recovery checks, not the JPEG. The distributed binaries are previously signed, sanitized templates; they have not been re-signed with real credentials.

| Endpoint | Method | Purpose |
| --- | --- | --- |
| /api/scan/checkpoint | POST | Acknowledge a completed batch item via X-Archive-Recorded-At |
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

Download the entire original from the signed recovery URL, hash the downloaded bytes, compare the digest to the original, and POST `sha256`, `recoveredSha256`, `recoveryId` to confirm. Then POST `sourceKey` and `sha256` to complete the scan. Non-concert and uncertain classifications are recorded automatically. Only the batch wrapper advances the cursor and uncertain items should be reviewed manually. Stop on any unexpected response.

Apply migration 0013 and update the batch Shortcut together. The old wrapper cannot advance the new cursor. The new wrapper captures Date Taken before running the helper, then sends it after DONE. Manual tests cannot advance the batch. Existing installations start from the beginning unless a known safe batch position is seeded. Keep automatic deletion off while testing. Increase the one-item trial limit after testing to get past the padded search window.

Apply migration 0016 before deploying the retry-enabled archive Worker. On batch start, the server can offer one pending clip behind the normal five-second overlap. It sets the precise retry point one second before the clip and starts Find Photos 36 hours earlier without rewinding the saved checkpoint. Previously unoffered interrupted uploads take priority among new gaps. Each gap has a six-hour interval between offers. Missing clips stay pending. This retries whole files on later runs and does not resume partial transfers. Photos must still return the original, and the normal upload and verification rules apply.

Apply migration 0014 before deploying the gallery. For uncached tiles near the viewport, the browser reads video ranges and saves a private JPEG (up to 24 KiB) to D1 through an authenticated same-origin POST. These requests count toward gallery traffic. Later listings embed cached previews directly without fetching video ranges. The archive storage cap covers media in R2, not D1 thumbnails. Unsupported codecs may show only a play button. The preview script hash in the gallery security policy must match the inline script exactly.

A wrapper shortcut fetches the next cursor, finds Photos videos newer than that timestamp sorted oldest first, repeats the helper one video at a time, and stops on an unfinished item. Use small batches initially. The search starts 36 hours before the five-second cursor overlap with deduplication; it is not a guarantee of coverage for older imports, duplicate capture timestamps, or arbitrarily reordered assets. Do not use a scan checkpoint as authorization to delete anything.

When configuration and access checks are complete, optionally apply the following D1 profile to enable processing. This sets 1,000 new previews, 10 upload attempts and 5 GB of attempted uploads per UTC day:

```sql
UPDATE archive_controls
SET uploads_enabled=1, ai_enabled=1,
    ai_daily_neurons=5000, preview_estimate=5,
    upload_daily_requests=10,
    upload_daily_bytes=5000000000
WHERE id=1;
```

Keep the 100 GB cap or reduce it to your desired budget. Test one file end to end and open the recovered video before trusting the workflow.

## Customize what gets archived

The AI receives **one still preview frame** and a yes/no visual question. The default asks whether there is clear evidence of a live music concert or festival performance. It does not examine the full video, listen to the audio, or reliably identify a particular person.

Change `MATCH_INSTRUCTIONS` and `MATCH_LABEL` in [`src/classification-config.mjs`](src/classification-config.mjs), or set the optional plain-text Archive Worker variables `ARCHIVE_MATCH_INSTRUCTIONS` and `ARCHIVE_MATCH_LABEL` in Cloudflare without editing the source. For example, to archive instrument-practice recordings:

```text
ARCHIVE_MATCH_LABEL=instrument practice
ARCHIVE_MATCH_INSTRUCTIONS=Is a person clearly playing a musical instrument, with visible hands making contact with the instrument in a plausible playing posture? Answer no for unattended instruments, people merely holding instruments, concerts viewed on a screen, or ambiguous scenes. Require clear visual evidence.
```

The label is metadata, not an extra AI instruction; the question determines what the classifier looks for. Scores at or above 0.95 count as a match, at or below 0.05 count as a non-match, and everything between is uncertain. These are conservative model-score cutoffs, not a guarantee of accuracy. Try representative positive and negative examples before processing a large library.

No changes to the phone shortcuts are needed for a different visual criterion. For backward compatibility, the API and database still use the decision names `concert` (match) and `non_concert` (non-match). Responses include `targetLabel` and `modelRevision`. The gallery retains concert-oriented names; folders, tags and names work for any archived recording.

The model, question, label, context and thresholds are hashed into a classifier revision. Modifying them starts a fresh scan checkpoint and does not reuse older classifications or upload evidence from another criterion. Previously stored videos remain in the archive, and full-video SHA-256 deduplication prevents another copy of identical verified media. Daily request/AI limits, upload quotas and storage capacity still apply across all revisions. Apply migration 0011 before deploying the new code; the new revision scheme also starts a fresh scan on installations upgraded from the earlier release.

## Cost and safety

- R2 Standard storage and operation quotas are account-wide. Internet egress is free, but storage above the free tier and excess operations may be billed.
- Apply migrations through 0019 once in order before deploying the updated archive Worker. Pause archive writes during migration. Existing counters carry over.
- The archive allows 5,000 authenticated API requests and 30 recovery download requests per UTC day. A recovery downloads the archived original to verify its SHA-256 before optional deletion.
- The daily preview cap equals the AI budget divided by preview_estimate, rounded down. Migration 0019 retains the previous estimate of 20. The optional profile uses 5 for Clef Flash. These are local estimates, independent of actual Cloudflare billing. Check account usage when changing models or frame sizes.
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

### Diagnosing a stalled Photos read

Apply migration 0017 to enable private diagnostics. The last 64 preview-ready and upload-init observations reference existing scan records. No extra filenames, photos, or credentials are stored. The next batch response includes a retryHint when the same pending item has at least two preview observations in the last 24 hours without a matching initialization since those previews. An ambiguous capture time and frame match cannot reliably identify the source. Treat the hint as a lead only. It never authorizes deletion or advances progress.

If Photos stops the helper after classification, check the capture time, then test the file name, file size and both hash actions separately on the phone. A preview can succeed before the full file is available. Keep the original until recovery is verified.

### Continuing after a Photos read failure

Apply migration 0018 after 0017 before upgrading the Worker. Run one batch at a time. If a batch stops after a concert preview but before upload initialization, restart the batch. On the next batch start the Worker temporarily holds the final unmatched preview for 24 hours. Cancellation or a lost response at the same step can also cause a hold. Errors before classification cannot be identified this way.

A held source remains pending. For compatibility with installed Shortcuts the response uses the existing skip branch (`scanOutcome=uncertain`) with `decision=concert`, `deferred=true`, `storedOutcome=pending` and `scanComplete=false`. Acknowledging that hold alone never advances the completed cursor. Later completed videos can advance normally. The next-batch response reports the active deferred count. Once eligible, a held clip can be retried during a later batch through normal scanning or gap retries. No background job reads the phone. A hold neither proves a Photos failure nor permits deleting anything.

### Concert time zone

Set the archive Worker's optional `ARCHIVE_TIME_ZONE` variable to an IANA zone such as `America/Vancouver` to group new uploads by local show date even when traveling. The init request may supply `captureTimeZone` for a specific venue. Without either setting the phone's timestamp offset determines the date. The current shortcut does not send GPS or a venue zone. Use the gallery date override for other locations or shows crossing local midnight. Scan checkpoints and original timestamps remain unchanged.

### Reconcile Videos

Set the first two Text actions to the same Worker base URL and complete Bearer authorization value as Archive Videos. Select the installed single-video helper in Run Shortcut if it has a different name. Run separately from regular batches. The shortcut inventories all videos accessible to Shortcuts without a date filter. Names and capture times go to the authenticated Worker in one request (up to 25,000 videos or 4 MiB). No inventory is saved. The Worker checks existing scan keys using the stored preview digests. Identical metadata can hide replacements, so this is a coverage check, never proof of file identity.

Cancel at the summary for an inventory only. Continuing runs the usual helper including its deletion setting on up to 250 selected clips in library order. Selection prioritizes unmatched items over eligible pending items. Run again to rebuild the plan after an interruption or a partial pass. The main checkpoint is preserved. A new pass closes the previous read window. For very dense days the regular 250-item search may repeat the padded window, so use reconciliation to check beyond it.
