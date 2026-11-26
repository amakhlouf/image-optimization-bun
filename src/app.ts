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

// The one method each route accepts. Any other method on these paths gets a 405.
const ALLOWED_METHOD = new Map([
	['/health', 'GET'],
	['/optimize', 'POST'],
])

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

// Reads the body in chunks and stops as soon as it goes over `max`, so the limit holds without a Content-Length
// and does not depend on the HTTP server's own limit. The buffer is sized from Content-Length when it is
// plausible, so a normal upload is copied once.
async function readBody(req: Request, max: number): Promise<Uint8Array> {
	const reader = req.body?.getReader()
	if (!reader) return new Uint8Array(0)
	const declared = Number(req.headers.get('content-length'))
	let buffer = new Uint8Array(Number.isSafeInteger(declared) && declared > 0 ? Math.min(declared, max) : 64 * 1024)
	let length = 0
	try {
		for (;;) {
			const { done, value } = await reader.read()
			if (done) break
			if (length + value.byteLength > max) {
				throw new HttpError(413, `body exceeds ${max} bytes`)
			}
			if (length + value.byteLength > buffer.byteLength) {
				const grown = new Uint8Array(Math.min(Math.max(buffer.byteLength * 2, length + value.byteLength), max))
				grown.set(buffer.subarray(0, length))
				buffer = grown
			}
			buffer.set(value, length)
			length += value.byteLength
		}
	} catch (error) {
		await reader.cancel().catch(() => {})
		throw error
	}
	return buffer.subarray(0, length)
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
			throw new HttpError(401, 'unauthorized', { 'WWW-Authenticate': 'Bearer' })
		}
	}

	async function optimize(req: Request): Promise<Response> {
		checkAuth(req)

		// Reject early when the caller declares a body that is too large. readBody covers the rest.
		const declared = Number(req.headers.get('content-length') ?? 0)
		if (declared > config.maxInputBytes) {
			throw new HttpError(413, `body exceeds ${config.maxInputBytes} bytes`)
		}

		// The body is read only once the request has a slot, so queued or refused requests hold no image memory.
		return limiter.run(async () => {
			const input = await readBody(req, config.maxInputBytes)
			if (input.byteLength === 0) {
				throw new HttpError(400, 'empty body')
			}

			const result = await optimizeImage(input, settings)

			return new Response(result.bytes, {
				headers: {
					'Content-Type': 'image/webp',
					'X-Width': String(result.width),
					'X-Height': String(result.height),
					'X-Quality': String(result.quality),
					'X-Original-Bytes': String(input.byteLength),
				},
			})
		})
	}

	return {
		routes: {
			'/health': { GET: logged(health) },
			'/optimize': { POST: logged(optimize) },
		},
		fetch: logged((req) => {
			const allow = ALLOWED_METHOD.get(new URL(req.url).pathname)
			if (allow) throw new HttpError(405, 'method not allowed', { Allow: allow })
			throw new HttpError(404, 'not found')
		}),
		error: errorToResponse,
	}
}
