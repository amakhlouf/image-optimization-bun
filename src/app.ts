import { timingSafeEqual } from 'node:crypto'
import type { Config } from './config'
import { errorToResponse, HttpError } from './errors'
import { health } from './health'
import { log } from './log'
import { Limiter } from './limiter'
import { optimizeImage, type OptimizeSettings } from './optimize'

// How long a queued request waits for a free slot before it gets a 503.
const QUEUE_WAIT_MS = 10_000

type Handler = (req: Request) => Response | Promise<Response>

// Logs one line per request: method, path, status, time. The query string and headers are left out,
// so the token never reaches the log. Errors are turned into responses here, so their status can be logged.
function logged(handler: Handler): Handler {
	return async (req) => {
		const started = performance.now()
		let res: Response
		try {
			res = await handler(req)
		} catch (error) {
			res = errorToResponse(error)
		}
		const path = new URL(req.url).pathname
		log(`${req.method} ${path} ${res.status} ${(performance.now() - started).toFixed(1)}ms`)
		return res
	}
}

function sameText(a: string, b: string): boolean {
	const left = new TextEncoder().encode(a)
	const right = new TextEncoder().encode(b)
	return left.byteLength === right.byteLength && timingSafeEqual(left, right)
}

export function createApp(config: Config) {
	const settings: OptimizeSettings = {
		maxWidth: config.maxWidth,
		maxHeight: config.maxHeight,
		targetBytes: config.targetBytes,
		maxOutputBytes: config.maxOutputBytes,
		maxInputPixels: config.maxInputPixels,
	}
	const limiter = new Limiter(config.maxConcurrency, config.queueLimit, QUEUE_WAIT_MS)

	// Only checked when API_TOKEN is set. /health never calls this.
	function checkAuth(req: Request): void {
		if (!config.apiToken) return
		const expected = `Bearer ${config.apiToken}`
		if (!sameText(req.headers.get('authorization') ?? '', expected)) {
			throw new HttpError(401, 'unauthorized')
		}
	}

	async function optimize(req: Request): Promise<Response> {
		checkAuth(req)

		// Reject early when the caller declares a body that is too large. The check below covers the rest.
		const declared = Number(req.headers.get('content-length') ?? 0)
		if (declared > config.maxInputBytes) {
			throw new HttpError(413, `body exceeds ${config.maxInputBytes} bytes`)
		}

		const input = new Uint8Array(await req.arrayBuffer())
		if (input.byteLength === 0) {
			throw new HttpError(400, 'empty body')
		}
		if (input.byteLength > config.maxInputBytes) {
			throw new HttpError(413, `body exceeds ${config.maxInputBytes} bytes`)
		}

		const result = await limiter.run(() => optimizeImage(input, settings))

		return new Response(result.bytes, {
			headers: {
				'Content-Type': 'image/webp',
				'X-Width': String(result.width),
				'X-Height': String(result.height),
				'X-Quality': String(result.quality),
				'X-Original-Bytes': String(input.byteLength),
			},
		})
	}

	return {
		routes: {
			'/health': { GET: logged(health) },
			'/optimize': { POST: logged(optimize) },
		},
		fetch: logged(() => Response.json({ error: 'not found' }, { status: 404 })),
		error: errorToResponse,
	}
}
