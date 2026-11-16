import { createApp } from './app'
import { config } from './config'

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
