const MB = 1024 * 1024

// Same order as docs/specs/001-image-optimization.md: server, concurrency, input, output, bounding box.
export type Config = {
	port: number
	apiToken: string | undefined
	maxConcurrency: number
	queueLimit: number
	maxInputBytes: number
	maxInputPixels: number
	targetBytes: number
	maxOutputBytes: number
	maxWidth: number
	maxHeight: number
}

function integer(env: Record<string, string | undefined>, name: string, fallback: number, min: number): number {
	const raw = env[name]
	if (raw === undefined || raw === '') return fallback
	const value = Number(raw)
	if (!Number.isSafeInteger(value) || value < min) {
		throw new Error(`${name} must be an integer >= ${min}, got "${raw}"`)
	}
	return value
}

// Reads --port=3000 or --port 3000 from the command line. The Dockerfile starts the server with it, so the
// container always listens on 3000 whatever PORT says.
function portFromArgs(argv: string[]): string | undefined {
	const i = argv.findIndex((arg) => arg === '--port' || arg.startsWith('--port='))
	if (i === -1) return undefined
	return argv[i]!.startsWith('--port=') ? argv[i]!.slice('--port='.length) : argv[i + 1]
}

export function loadConfig(env: Record<string, string | undefined> = Bun.env, argv: string[] = Bun.argv.slice(2)): Config {
	const config: Config = {
		// The flag wins over PORT, and PORT wins over the default.
		port: integer({ PORT: portFromArgs(argv) ?? env.PORT }, 'PORT', 3000, 0),
		apiToken: env.API_TOKEN || undefined,
		maxConcurrency: integer(env, 'MAX_CONCURRENCY', 2, 1),
		queueLimit: integer(env, 'QUEUE_LIMIT', 8, 0),
		maxInputBytes: integer(env, 'MAX_INPUT_BYTES', 100 * MB, 1),
		maxInputPixels: integer(env, 'MAX_INPUT_PIXELS', 80_000_000, 1),
		targetBytes: integer(env, 'TARGET_BYTES', 250_000, 1),
		maxOutputBytes: integer(env, 'MAX_OUTPUT_BYTES', 1_000_000, 1),
		maxWidth: integer(env, 'MAX_WIDTH', 1920, 1),
		maxHeight: integer(env, 'MAX_HEIGHT', 1080, 1),
	}

	if (config.maxOutputBytes < config.targetBytes) {
		throw new Error(
			`MAX_OUTPUT_BYTES (${config.maxOutputBytes}) must be at least TARGET_BYTES (${config.targetBytes})`,
		)
	}

	return config
}

export const config = loadConfig()
