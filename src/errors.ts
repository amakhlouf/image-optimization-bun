import { log } from './log'

// An error with an HTTP status. Its message is safe to show to the caller.
export class HttpError extends Error {
	constructor(
		readonly status: number,
		message: string,
		readonly headers: Record<string, string> = {},
	) {
		super(message)
	}
}

// Turns any thrown value into a JSON response. Unknown errors are logged and hidden from the caller.
export function errorToResponse(error: unknown): Response {
	if (error instanceof HttpError) {
		return Response.json({ error: error.message }, { status: error.status, headers: error.headers })
	}
	log(`unhandled error: ${error instanceof Error ? error.message : String(error)}`)
	return Response.json({ error: 'internal error' }, { status: 500 })
}
