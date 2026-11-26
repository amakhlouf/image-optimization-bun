# 001: Image optimization service

Status: draft, pending review

## Purpose
An internal HTTP service that turns an uploaded image into one optimized WebP image. Callers send the original and store the returned bytes. The service keeps nothing.

The output is a single variant, sized for fast loading on phones and slow networks.

## Non-goals
- Storing images or writing files.
- Producing multiple variants (sizes, formats).
- Public (internet-facing) access. It is meant for a private network.
- AVIF output, batch or CLI processing, and XML or S3 APIs.

## Endpoints

### POST /optimize
Request body: the raw image bytes. `Content-Type` is ignored; the type is detected from the bytes.

Accepted input: JPEG, PNG, WebP, in RGB, grayscale (with or without alpha) or CMYK. All are converted to sRGB for the output.

Success (200):
- Body: WebP image bytes.
- `Content-Type: image/webp`
- `X-Width`, `X-Height`: pixel size of the output.
- `X-Quality`: encoder quality used (0-100).
- `X-Original-Bytes`: size of the input.

Errors (JSON body `{ "error": "<message>" }`):

| Status | When |
|---|---|
| 400 | Body is empty, not a JPEG, PNG or WebP image, or an image that cannot be decoded (corrupt or truncated) |
| 401 | `API_TOKEN` is set and the `Authorization: Bearer` header is missing or wrong; includes `WWW-Authenticate: Bearer` |
| 405 | Wrong method on a known route (not `POST` for `/optimize`, not `GET` for `/health`); includes `Allow` with the accepted method |
| 413 | Body is larger than `MAX_INPUT_BYTES`, or the image has more than `MAX_INPUT_PIXELS` pixels |
| 422 | The image cannot be made to fit within `MAX_OUTPUT_BYTES`, even after shrinking |
| 503 | The service is busy (queue full), or the request waited too long; includes `Retry-After: 1` |
| 500 | Any other failure |

### GET /health
Returns `200 {"status":"ok"}`. Never requires auth.

## Behavior

### Resize
- Rotate the image according to its EXIF orientation, then strip metadata.
- Fit inside `MAX_WIDTH` x `MAX_HEIGHT` (default 1920 x 1080), keeping the aspect ratio.
- Never enlarge: an image smaller than the box keeps its size.

### Encoding (quality ladder)
1. Encode WebP at quality 80. If the result is at most `TARGET_BYTES`, return it.
2. Otherwise try 75, 70, 65, 60, returning the first result that is at most `TARGET_BYTES`.
3. If none is at most `TARGET_BYTES`, return the quality-60 result when it is at most `MAX_OUTPUT_BYTES`.
4. If it is still too large, scale the full-size output dimensions down by 10% per step (90%, 81%, 72.9%, ...) and encode at quality 60 again, until the result fits or the scaled width falls below 320 px. In the latter case, respond 422. The scale applies to the actual output size, not to the `MAX_WIDTH` x `MAX_HEIGHT` box, so every step produces a smaller image.

Transparency (PNG alpha) is kept in the output.

### Request body
- A declared `Content-Length` over `MAX_INPUT_BYTES` is rejected with 413 before the body is read.
- The body is read in chunks, and reading stops as soon as it goes over `MAX_INPUT_BYTES` (413). This holds when there is no `Content-Length` (chunked uploads) and does not depend on the HTTP server's own limit.

### Concurrency
- At most `MAX_CONCURRENCY` images are encoded at once (default 2).
- Up to `QUEUE_LIMIT` further requests wait in a queue (default 8). Beyond that, respond 503.
- A queued request waits at most 10 seconds, then gets 503.
- The request body is read only after the request has a slot. A request that is queued or refused has not been read by the service, so it holds no decoded image and no full copy of the upload. At most `MAX_CONCURRENCY` bodies are in memory at once, which bounds memory to about `MAX_CONCURRENCY` x `MAX_INPUT_BYTES` plus decoding.

### Shutdown
- On SIGTERM or SIGINT the service stops accepting new connections and lets the requests it already received finish, then exits with code 0.
- If they have not finished after 8 seconds, it exits with code 1. This is below Docker's default 10 second stop timeout, so the container exits by itself instead of being killed.

## Configuration (environment variables)

| Name | Default | Meaning |
|---|---|---|
| PORT | 3000 | Listening port. A `--port=N` (or `--port N`) command-line flag wins over it. The Docker image starts the server with `--port=3000`, so the container always listens on 3000 |
| API_TOKEN | unset | If set, `/optimize` requires `Authorization: Bearer <token>` |
| MAX_CONCURRENCY | 2 | Images encoded at once |
| QUEUE_LIMIT | 8 | Requests allowed to wait |
| MAX_INPUT_BYTES | 104857600 (100 MB) | Largest accepted request body |
| MAX_INPUT_PIXELS | 80000000 (80 MP) | Largest accepted decoded image |
| TARGET_BYTES | 250000 (~250 KB) | Preferred output size |
| MAX_OUTPUT_BYTES | 1000000 (1 MB) | Hard output size cap |
| MAX_WIDTH | 1920 | Output bounding box width |
| MAX_HEIGHT | 1080 | Output bounding box height |

An empty value counts as unset, so the default applies. Invalid values (non-numeric, zero or negative where positive is required, `MAX_OUTPUT_BYTES` below `TARGET_BYTES`) stop the service at startup with a clear message.

## Acceptance criteria
- AC-1: A JPEG within the box returns 200 with `image/webp`, the same width and height as the input (scaled to fit), and an `X-Quality` header.
- AC-2: A landscape image larger than the box returns 200 with width at most `MAX_WIDTH` and height at most `MAX_HEIGHT`.
- AC-3: A portrait phone photo with EXIF orientation 6 comes out upright (width and height swapped relative to the raw pixels).
- AC-4: A PNG with transparency returns WebP that still has an alpha channel.
- AC-5: A photo that would exceed `TARGET_BYTES` at quality 80 is encoded at a lower quality, and its output is at most `MAX_OUTPUT_BYTES`.
- AC-6: An input that is a GIF, or plain text, returns 400.
- AC-7: A body over `MAX_INPUT_BYTES` returns 413 without being decoded, whether or not it declares a `Content-Length`.
- AC-8: With `API_TOKEN` set, a request without the right token returns 401 with `WWW-Authenticate: Bearer` and is not decoded. `/health` still returns 200.
- AC-9: With `MAX_CONCURRENCY=1` and `QUEUE_LIMIT=0`, a second simultaneous request returns 503 with `Retry-After`.
- AC-10: `GET /health` returns 200 `{"status":"ok"}`.
- AC-11: Invalid configuration makes the process exit with a message naming the bad variable.
- AC-12: A grayscale PNG, a grayscale PNG with alpha, and a CMYK JPEG each return 200 with an sRGB WebP. The grayscale-with-alpha output keeps its alpha channel, and the CMYK output keeps the input's colors.
- AC-13: A JPEG or PNG with a valid header but a truncated body returns 400.
- AC-14: A small image that is still over `MAX_OUTPUT_BYTES` at quality 60 is shrunk from its own size in 10% steps, not from the `MAX_WIDTH` box.
- AC-15: `GET /optimize` and `POST /health` return 405 with `Allow: POST` and `Allow: GET`. An unknown path still returns 404.
- AC-16: `--port=N` and `--port N` set the listening port and win over `PORT`. An invalid value (non-numeric, negative) stops the service at startup and names `PORT`.
- AC-17: SIGTERM while a request is being processed: the request still gets its full response, and the process then exits with code 0.
- AC-18: SIGTERM on an idle service exits with code 0 right away.
- AC-19: A request refused with 503 because the queue is full has not had its body read.
- AC-20: A chunked body (no `Content-Length`) over `MAX_INPUT_BYTES` returns 413 and the service stops reading it at the limit. A chunked body within the limit is processed normally.

## Open items
- Target sizes (`TARGET_BYTES`, quality floor 60) are starting values to tune against real images.
