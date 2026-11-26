# image-optimization-bun

A small internal HTTP service that turns an image into one optimized WebP. It is stateless: send the original, store the response.

- Fits the image inside 1920×1080 (configurable), never enlarges, and applies EXIF rotation.
- Targets about 250 KB by lowering quality step by step. Hard cap of 1 MB.
- Accepts JPEG, PNG and WebP, detected from the file contents.

Full behavior and acceptance criteria: [docs/specs/001-image-optimization.md](docs/specs/001-image-optimization.md).

## Run

```sh
bun install
bun src/index.ts          # listens on PORT (default 3000); --port=N wins over PORT
bun test                  # tests generate their images with sharp
bun check                 # type check
```

With Docker:

```sh
docker compose up --build
```

The compose file publishes no ports and attaches to an internal network. Other containers reach it at `http://optimizer:3000`.

## API

### `POST /optimize`

Send the raw image bytes as the body. The `Content-Type` header is ignored.

```sh
curl -s --data-binary @photo.jpg http://localhost:3000/optimize -o photo.webp -D -
```

`200` returns `image/webp` with these headers:

| Header | Meaning |
|---|---|
| `X-Width`, `X-Height` | Output size in pixels |
| `X-Quality` | WebP quality used (60–80) |
| `X-Original-Bytes` | Input size |

Errors return JSON `{ "error": "..." }`:

| Status | Meaning |
|---|---|
| 400 | Empty body, or not JPEG, PNG or WebP |
| 401 | `API_TOKEN` is set and the bearer token is missing or wrong |
| 413 | Body or image is over the input limits |
| 422 | Image cannot be reduced under the hard cap |
| 503 | Busy; retry after the `Retry-After` seconds |
| 500 | Unexpected failure |

### `GET /health`

Returns `200 {"status":"ok"}`. Never requires a token.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Listening port. A `--port=N` flag wins over it. In Docker the image passes `--port=3000`, so `PORT` has no effect there. |
| `API_TOKEN` | unset | Require `Authorization: Bearer <token>` on `/optimize` |
| `MAX_CONCURRENCY` | `2` | Images encoded at once |
| `QUEUE_LIMIT` | `8` | Requests allowed to wait for a slot |
| `MAX_INPUT_BYTES` | `104857600` (100 MB) | Largest accepted body |
| `MAX_INPUT_PIXELS` | `80000000` | Largest accepted image, in pixels |
| `TARGET_BYTES` | `250000` | Preferred output size |
| `MAX_OUTPUT_BYTES` | `1000000` (1 MB) | Hard output cap |
| `MAX_WIDTH` | `1920` | Bounding box width |
| `MAX_HEIGHT` | `1080` | Bounding box height |

Invalid values stop the process at startup and name the variable.

Docker Compose also reads `MEM_LIMIT` (default `1g`) to cap the container's memory. It is a Compose setting, not an app setting: the service itself never reads it. 1g covers a burst of 80 MP PNGs (peak about 820 MB with the default queue); ordinary JPEG traffic needs well under 512m.

## How the output size is chosen

1. Encode at quality 80, then 75, 70, 65, 60. Return the first result at or under `TARGET_BYTES`.
2. If none reaches the target, return the quality-60 result when it is under `MAX_OUTPUT_BYTES`.
3. Otherwise shrink the bounding box by 10% at a time, encoding at quality 60, until the result fits or the width drops below 320 px (then 422).
