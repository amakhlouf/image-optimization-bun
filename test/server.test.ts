import { afterAll, describe, expect, test } from 'bun:test'
import { createApp } from '../src/app'
import { loadConfig, type Config } from '../src/config'
import { gifBytes, noisyJpeg, rotatedPortraitJpeg, truncated } from './fixtures'

// Starts the real routes on a random port for each configuration.
const servers: Array<{ stop: (force?: boolean) => void }> = []
function start(overrides: Record<string, string>) {
	const config: Config = loadConfig({ ...overrides })
	const app = createApp(config)
	const server = Bun.serve({
		port: 0,
		maxRequestBodySize: config.maxInputBytes,
		routes: app.routes,
		fetch: app.fetch,
		error: app.error,
	})
	servers.push(server)
	return { url: server.url.toString().replace(/\/$/, ''), config }
}

afterAll(() => {
	for (const s of servers) s.stop(true)
})

describe('server', () => {
	const { url } = start({})

	test('GET /health returns ok without a token', async () => {
		const res = await fetch(`${url}/health`)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ status: 'ok' })
	})

	test('POST /optimize returns WebP with size headers', async () => {
		const res = await fetch(`${url}/optimize`, { method: 'POST', body: await rotatedPortraitJpeg() })
		expect(res.status).toBe(200)
		expect(res.headers.get('content-type')).toBe('image/webp')
		expect(Number(res.headers.get('x-width'))).toBeGreaterThan(Number(res.headers.get('x-height')))
		expect(Number(res.headers.get('x-height'))).toBe(1080)
		expect(Number(res.headers.get('x-quality'))).toBeGreaterThanOrEqual(60)
		expect(Number(res.headers.get('x-original-bytes'))).toBeGreaterThan(0)
		const body = new Uint8Array(await res.arrayBuffer())
		expect(body[8]).toBe('W'.charCodeAt(0))
	})

	test('empty body returns 400', async () => {
		const res = await fetch(`${url}/optimize`, { method: 'POST', body: new Uint8Array(0) })
		expect(res.status).toBe(400)
		expect(((await res.json()) as { error: string }).error).toBe('empty body')
	})

	test('GIF returns 400', async () => {
		const res = await fetch(`${url}/optimize`, { method: 'POST', body: gifBytes() })
		expect(res.status).toBe(400)
	})

	test('unknown route returns 404 JSON', async () => {
		const res = await fetch(`${url}/nope`)
		expect(res.status).toBe(404)
	})

	test('wrong method on /optimize returns 405 with Allow: POST', async () => {
		const res = await fetch(`${url}/optimize`)
		expect(res.status).toBe(405)
		expect(res.headers.get('allow')).toBe('POST')
	})

	test('wrong method on /health returns 405 with Allow: GET', async () => {
		const res = await fetch(`${url}/health`, { method: 'POST' })
		expect(res.status).toBe(405)
		expect(res.headers.get('allow')).toBe('GET')
	})

	test('a truncated image returns 400', async () => {
		const res = await fetch(`${url}/optimize`, { method: 'POST', body: truncated(await noisyJpeg(1200, 900)) })
		expect(res.status).toBe(400)
	})
})

describe('server with API_TOKEN', () => {
	const { url } = start({ API_TOKEN: 'secret-token' })

	test('optimize without the token returns 401 and is not decoded', async () => {
		const res = await fetch(`${url}/optimize`, { method: 'POST', body: new Uint8Array([1, 2, 3]) })
		expect(res.status).toBe(401)
		expect(res.headers.get('www-authenticate')).toBe('Bearer')
	})

	test('optimize with a wrong token returns 401', async () => {
		const res = await fetch(`${url}/optimize`, {
			method: 'POST',
			headers: { Authorization: 'Bearer nope' },
			body: await rotatedPortraitJpeg(),
		})
		expect(res.status).toBe(401)
	})

	test('optimize with the right token succeeds', async () => {
		const res = await fetch(`${url}/optimize`, {
			method: 'POST',
			headers: { Authorization: 'Bearer secret-token' },
			body: await rotatedPortraitJpeg(),
		})
		expect(res.status).toBe(200)
	})

	test('health stays open', async () => {
		expect((await fetch(`${url}/health`)).status).toBe(200)
	})
})

describe('server limits', () => {
	test('body over MAX_INPUT_BYTES returns 413', async () => {
		const { url } = start({ MAX_INPUT_BYTES: '1000' })
		const res = await fetch(`${url}/optimize`, { method: 'POST', body: await noisyJpeg(400, 300) })
		expect(res.status).toBe(413)
	})

	test('overload returns 503 with Retry-After when the queue is full', async () => {
		const { url } = start({ MAX_CONCURRENCY: '1', QUEUE_LIMIT: '0' })
		const body = await noisyJpeg()
		const results = await Promise.all(
			Array.from({ length: 6 }, () => fetch(`${url}/optimize`, { method: 'POST', body })),
		)
		const busy = results.filter((r) => r.status === 503)
		expect(busy.length).toBeGreaterThan(0)
		expect(busy[0]?.headers.get('retry-after')).toBe('1')
		await Promise.all(results.map((r) => r.arrayBuffer()))
	}, 60_000)
})

describe('request body is read after a slot is granted', () => {
	test('a request refused with 503 never has its body read', async () => {
		const app = createApp(loadConfig({ MAX_CONCURRENCY: '1', QUEUE_LIMIT: '0' }))
		const post = app.routes['/optimize'].POST
		const url = 'http://localhost/optimize'

		// The first request takes the only slot.
		const first = post(new Request(url, { method: 'POST', body: await noisyJpeg(3000, 2000) }))

		let pulled = false
		// highWaterMark 0: the stream is pulled only when something reads it, never to pre-fill a buffer.
		const body = new ReadableStream<Uint8Array>(
			{
				pull(controller) {
					pulled = true
					controller.enqueue(new Uint8Array([1, 2, 3]))
					controller.close()
				},
			},
			{ highWaterMark: 0 },
		)
		const second = await post(new Request(url, { method: 'POST', body, duplex: 'half' } as RequestInit))

		expect(second.status).toBe(503)
		expect(second.headers.get('retry-after')).toBe('1')
		expect(pulled).toBe(false)
		expect((await first).status).toBe(200)
	}, 60_000)
})

describe('request body size without Content-Length', () => {
	const url = 'http://localhost/optimize'

	// A stream body has no Content-Length. highWaterMark 0 makes it hand out chunks only when they are read.
	function chunkedBody(chunks: Uint8Array[]) {
		let pulled = 0
		const body = new ReadableStream<Uint8Array>(
			{
				pull(controller) {
					const chunk = chunks[pulled++]
					if (chunk) controller.enqueue(chunk)
					else controller.close()
				},
			},
			{ highWaterMark: 0 },
		)
		return { body, pulled: () => pulled }
	}

	test('a chunked body over MAX_INPUT_BYTES returns 413 and stops being read at the limit', async () => {
		const app = createApp(loadConfig({ MAX_INPUT_BYTES: '5000' }))
		const { body, pulled } = chunkedBody(Array.from({ length: 100 }, () => new Uint8Array(1000)))
		const res = await app.routes['/optimize'].POST(new Request(url, { method: 'POST', body, duplex: 'half' } as RequestInit))
		expect(res.status).toBe(413)
		expect(pulled()).toBeLessThanOrEqual(7)
	})

	test('a chunked body within the limit is processed', async () => {
		const app = createApp(loadConfig({}))
		const image = new Uint8Array(await rotatedPortraitJpeg())
		const chunks: Uint8Array[] = []
		for (let i = 0; i < image.length; i += 4096) chunks.push(image.subarray(i, i + 4096))
		const { body } = chunkedBody(chunks)
		const res = await app.routes['/optimize'].POST(new Request(url, { method: 'POST', body, duplex: 'half' } as RequestInit))
		expect(res.status).toBe(200)
		expect(res.headers.get('x-original-bytes')).toBe(String(image.length))
	})
})

describe('configuration', () => {
	test('invalid number names the variable', () => {
		expect(() => loadConfig({ PORT: 'abc' })).toThrow('PORT')
	})

	test('MAX_OUTPUT_BYTES below TARGET_BYTES is rejected', () => {
		expect(() => loadConfig({ TARGET_BYTES: '500000', MAX_OUTPUT_BYTES: '400000' })).toThrow('MAX_OUTPUT_BYTES')
	})

	test('an empty value counts as unset', () => {
		const c = loadConfig({ MAX_WIDTH: '', MAX_INPUT_BYTES: '', API_TOKEN: '' })
		expect(c.maxWidth).toBe(1920)
		expect(c.maxInputBytes).toBe(104_857_600)
		expect(c.apiToken).toBeUndefined()
	})

	test('--port wins over PORT, in both forms', () => {
		expect(loadConfig({ PORT: '5000' }, ['--port=3000']).port).toBe(3000)
		expect(loadConfig({ PORT: '5000' }, ['--port', '3000']).port).toBe(3000)
		expect(loadConfig({ PORT: '5000' }, []).port).toBe(5000)
	})

	test('an invalid --port names PORT', () => {
		expect(() => loadConfig({}, ['--port=-1'])).toThrow('PORT')
		expect(() => loadConfig({}, ['--port=abc'])).toThrow('PORT')
	})

	test('defaults match the spec', () => {
		const c = loadConfig({})
		expect(c.maxWidth).toBe(1920)
		expect(c.maxHeight).toBe(1080)
		expect(c.maxInputBytes).toBe(104_857_600)
		expect(c.targetBytes).toBe(250_000)
		expect(c.maxOutputBytes).toBe(1_000_000)
		expect(c.maxConcurrency).toBe(2)
		expect(c.queueLimit).toBe(8)
		expect(c.apiToken).toBeUndefined()
	})
})
