// Answers without a token, so Docker or a load balancer can probe it.
export function health(): Response {
	return Response.json({ status: 'ok' })
}
