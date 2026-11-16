// One line per event on stdout. Never log request bodies, auth headers, or query strings.
export function log(message: string): void {
	console.log(`${new Date().toISOString()} ${message}`)
}
