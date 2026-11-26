import { createApp } from './app'
import { config } from './config'
import { log } from './log'

// Below Docker's default 10 second stop timeout, so the process exits by itself instead of being killed.
const SHUTDOWN_GRACE_MS = 8_000

const app = createApp(config)

const server = Bun.serve({
	port: config.port,
	// Stops oversized bodies before they are buffered, even when Content-Length is missing.
	maxRequestBodySize: config.maxInputBytes,
	routes: app.routes,
	fetch: app.fetch,
	error: app.error,
})

console.log(`image optimization listening on ${server.url}`)

// On SIGTERM or SIGINT: stop accepting connections, let requests already received finish, then exit.
let stopping = false
function shutdown(signal: string): void {
	if (stopping) return
	stopping = true
	log(`${signal} received, finishing in-flight requests`)
	setTimeout(() => {
		log('in-flight requests did not finish in time, exiting')
		process.exit(1)
	}, SHUTDOWN_GRACE_MS).unref()
	void server.stop().then(() => process.exit(0))
}
process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))
