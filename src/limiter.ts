import { HttpError } from './errors'

type Waiter = { grant: () => void; timer: ReturnType<typeof setTimeout> }

function busy(): HttpError {
	return new HttpError(503, 'service busy, retry shortly', { 'Retry-After': '1' })
}

// Runs at most `maxConcurrent` tasks at once. Up to `queueLimit` more wait in line,
// and a waiting task gives up after `maxWaitMs` with a 503.
export class Limiter {
	private active = 0
	private queue: Waiter[] = []

	constructor(
		private readonly maxConcurrent: number,
		private readonly queueLimit: number,
		private readonly maxWaitMs: number,
	) {}

	async run<T>(task: () => Promise<T>): Promise<T> {
		await this.acquire()
		try {
			return await task()
		} finally {
			this.release()
		}
	}

	private acquire(): Promise<void> {
		if (this.active < this.maxConcurrent) {
			this.active++
			return Promise.resolve()
		}
		if (this.queue.length >= this.queueLimit) {
			return Promise.reject(busy())
		}
		return new Promise<void>((resolve, reject) => {
			const waiter: Waiter = {
				grant: resolve,
				timer: setTimeout(() => {
					this.queue = this.queue.filter((w) => w !== waiter)
					reject(busy())
				}, this.maxWaitMs),
			}
			this.queue.push(waiter)
		})
	}

	private release(): void {
		const next = this.queue.shift()
		if (next) {
			// The slot passes straight to the next waiter, so `active` stays the same.
			clearTimeout(next.timer)
			next.grant()
		} else {
			this.active--
		}
	}
}
