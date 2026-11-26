import { describe, expect, test } from 'bun:test'
import { noisyJpeg } from './fixtures'

// Runs the real entry point as a child process, on a random port, so signals behave as they do in the container.
async function startServer() {
	const proc = Bun.spawn(['bun', 'src/index.ts'], {
		env: { ...Bun.env, PORT: '0', API_TOKEN: '' },
		stdout: 'pipe',
		stderr: 'inherit',
	})
	const reader = proc.stdout.getReader()
	const decoder = new TextDecoder()
	let seen = ''
	for (;;) {
		const { value, done } = await reader.read()
		if (done) throw new Error(`server exited before listening: ${seen}`)
		seen += decoder.decode(value)
		const match = seen.match(/listening on (http:\/\/\S+?)\/?\s/)
		if (match) return { proc, url: match[1]! }
	}
}

describe('shutdown', () => {
	test('SIGTERM on an idle service exits with code 0 right away', async () => {
		const { proc } = await startServer()
		const started = performance.now()
		proc.kill('SIGTERM')
		expect(await proc.exited).toBe(0)
		expect(performance.now() - started).toBeLessThan(3000)
	})

	test('SIGTERM during a request lets it finish, then exits with code 0', async () => {
		const { proc, url } = await startServer()
		const request = fetch(`${url}/optimize`, { method: 'POST', body: await noisyJpeg(3000, 2000) })
		await Bun.sleep(300) // the request has been received and is being processed
		proc.kill('SIGTERM')
		const res = await request
		expect(res.status).toBe(200)
		expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0)
		expect(await proc.exited).toBe(0)
	}, 60_000)
})
