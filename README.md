# image-optimization-bun

A small internal HTTP service that turns an image into one optimized WebP. It is stateless: send the original, store the response. Nothing is kept, and nothing is written to disk.

- Fits the image inside 1920×1080 (configurable), never enlarges, and applies EXIF rotation.
- Targets about 250 KB by lowering quality step by step. Hard cap of 1 MB.
- Accepts JPEG, PNG and WebP, detected from the file contents.
- Bounds its memory: only a few images are decoded at once, and extra requests wait briefly or get a 503.

It is meant for a private network. It has no TLS, no rate limiting beyond the queue, and only an optional shared token for authentication.

Full behavior and acceptance criteria: [docs/specs/001-image-optimization.md](docs/specs/001-image-optimization.md).

## Run

```sh
bun install
bun src/index.ts          # listens on PORT (default 3000); --port=N wins over PORT
bun test                  # tests generate their images with sharp
bun check                 # type check
```

## Deployment

The same code runs four ways. Only how it is started and how clients reach it differ.

| | Native / dev | Docker image | Docker Compose | Dokploy |
| --- | --- | --- | --- | --- |
| Started with | `bun src/index.ts` | `docker run` | `docker compose up` | An Application built from the `Dockerfile` |
| Port | `PORT` (default 3000) | 3000 inside, fixed | 3000 inside, fixed | 3000 inside, fixed |
| Reached from outside by | `localhost:PORT` | `-p 8080:3000` | `ports:` in `compose.yaml`, or other containers on the same network | A domain, or other apps on a shared network |
| Memory cap | None | `--memory` | `MEM_LIMIT` (default `1g`) | The app's resource settings in the UI |
| Settings come from | `.env` | `-e` flags | `.env` and `compose.yaml` | The app's environment in the UI |

In a container, the image fixes the port at 3000. It starts the server with `--port=3000`, which wins over `PORT`, so `PORT` has no effect there, even with `--env-file .env`. Natively, `PORT` works as described under Configuration.

The image runs as the non-root `bun` user and has a healthcheck on `/health`. The service writes no files, so no volumes are needed.

### Docker image

```sh
docker build -t image-optimization-bun .
docker run -d --name optimizer --memory 1g -p 8080:3000 image-optimization-bun
```

- Always set `--memory`. Without it the container has no cap, and a burst of large images can use as much memory as the host has. See [Memory](#memory) for how much to give it.
- Leave out `-p` to keep the service reachable only from other containers on the same Docker network. A plain `docker run` doesn't create a network. To let other containers reach it, create one with `docker network create` and start each container with `--network`.
- Settings are optional. Pass them with `-e`, for example `-e API_TOKEN=secret`, or leave them out to use the defaults.

### Docker Compose

```sh
docker compose up -d --build
docker compose ps         # shows the health status
docker compose logs -f optimizer
```

- It defines no network of its own, so other services in the same compose file reach it at `http://optimizer:3000` over the default network. Services in other compose projects need a shared external network.
- No ports are published. To reach it from the host, add `ports: - "8080:3000"` to the `optimizer` service.
- It passes `API_TOKEN`, `MAX_CONCURRENCY`, `QUEUE_LIMIT` and the input, output and size settings when they are set in `.env` or the shell. If they are unset or empty, the app's defaults apply.
- `MEM_LIMIT` (default `1g`) caps the container's memory. It is read by Compose only. The service itself never reads it.

### Dokploy

Deploy it as an Application built from the `Dockerfile`. In that case `compose.yaml` is not used. These steps come from Dokploy's docs and UI, and haven't been tried on a real Dokploy server.

1. **Environment:** set `API_TOKEN` if you want one. The other settings are optional.
2. **Memory:** set a memory limit of 1 GB in the app's resource settings (Advanced). The `MEM_LIMIT` variable does nothing here, because it is a Compose setting.
3. **Network:** attach one shared network to this app and to the apps that use it (Advanced, then Networks). The other apps reach it at `http://<app name>:3000`, where the app name is the one shown on its General tab.
4. **Domain:** only if callers outside the server need it. Point it at container port 3000. The service has no TLS of its own, so set `API_TOKEN` when it is exposed this way.
5. **Replicas:** the service is stateless, so more than one replica is safe. Each replica needs its own memory cap.

If you deploy `compose.yaml` as a Dokploy Compose project instead, set `MEM_LIMIT` and the other settings in the project's environment, and attach the service to Dokploy's shared network.

## API

### `POST /optimize`

Send the raw image bytes as the body. The `Content-Type` header is ignored.

```sh
curl -s --data-binary @photo.jpg http://localhost:3000/optimize -o photo.webp -D -
```

Accepted input is JPEG, PNG and WebP, in RGB, grayscale (with or without alpha) or CMYK. Everything is converted to sRGB. PNG and WebP transparency is kept, EXIF rotation is applied, and metadata is stripped. Other types, such as GIF, AVIF or HEIC, are rejected with 400.

`200` returns `image/webp` with these headers:

| Header | Meaning |
|---|---|
| `X-Width`, `X-Height` | Output size in pixels |
| `X-Quality` | WebP quality used (60–80) |
| `X-Original-Bytes` | Input size |

Errors return JSON `{ "error": "..." }`:

| Status | Meaning |
|---|---|
| 400 | Empty body, not JPEG, PNG or WebP, or an image that can't be decoded (corrupt or truncated) |
| 401 | `API_TOKEN` is set and the bearer token is missing or wrong. The response has `WWW-Authenticate: Bearer` |
| 405 | Wrong method on a known route. The response has an `Allow` header |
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
| `MAX_CONCURRENCY` | `2` | Images decoded and encoded at once |
| `QUEUE_LIMIT` | `8` | Requests allowed to wait for a slot |
| `MAX_INPUT_BYTES` | `104857600` (100 MB) | Largest accepted body |
| `MAX_INPUT_PIXELS` | `80000000` (80 MP) | Largest accepted image, in pixels |
| `TARGET_BYTES` | `250000` | Preferred output size |
| `MAX_OUTPUT_BYTES` | `1000000` (1 MB) | Hard output cap |
| `MAX_WIDTH` | `1920` | Bounding box width |
| `MAX_HEIGHT` | `1080` | Bounding box height |

An empty value counts as unset, so the default applies. Invalid values stop the process at startup and name the variable.

Docker Compose also reads `MEM_LIMIT` (default `1g`) to cap the container's memory. It is a Compose setting, not an app setting: the service itself never reads it.

## Memory

Decoding a large image is the expensive part, so the service limits how much it takes on at once:

- At most `MAX_CONCURRENCY` images are processed at once. Up to `QUEUE_LIMIT` more wait, for at most 10 seconds. Beyond that, the service answers 503 with `Retry-After`.
- A request reads its body only after it has a slot. A request that is queued or refused hasn't been read by the service, so it holds no decoded image and no full copy of the upload.
- The body is read in chunks and reading stops as soon as it goes over `MAX_INPUT_BYTES`, even when the request has no `Content-Length`.

Measured peaks with the defaults. The large PNG is 80 MP and 85 MB, the largest kind of input the defaults accept:

| Load | Peak memory |
|---|---|
| One 12 MP photo at a time | about 150 MB |
| One large PNG | about 240 MB |
| Two large PNGs at once | about 420 MB |
| A burst of ten large PNGs at once (default queue) | about 560 MB |

The default cap of 1g covers the worst case with room to spare. Ordinary photo traffic needs much less, but 512m is too small for a burst of very large PNGs, and the container is killed when it goes over its cap. If you lower `MEM_LIMIT`, test it with your largest images first, and consider lowering `MAX_INPUT_BYTES` or `MAX_INPUT_PIXELS`.

## How the output size is chosen

1. Encode at quality 80, then 75, 70, 65, 60. Return the first result at or under `TARGET_BYTES`.
2. If none reaches the target, return the quality-60 result when it is at or under `MAX_OUTPUT_BYTES`.
3. Otherwise shrink the output size by 10% at a time, encoding at quality 60, until the result fits or the width drops below 320 px (then 422).

## Shutdown

On SIGTERM or SIGINT the service stops accepting new connections, lets the requests it has already received finish, and exits with code 0. If they haven't finished after 8 seconds, it exits with code 1. This is below Docker's default 10 second stop timeout, so `docker stop` and redeploys don't kill requests in progress.
