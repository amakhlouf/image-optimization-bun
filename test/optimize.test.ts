import { describe, expect, test } from 'bun:test'
import sharp from 'sharp'
import { HttpError } from '../src/errors'
import { detectFormat, optimizeImage, type OptimizeSettings } from '../src/optimize'
import { alphaPng, cmykJpeg, gifBytes, grayAlphaPng, grayPng, noisyJpeg, rotatedPortraitJpeg, smoothJpeg, truncated } from './fixtures'

const settings: OptimizeSettings = {
	maxWidth: 1920,
	maxHeight: 1080,
	targetBytes: 250_000,
	maxOutputBytes: 1_000_000,
	maxInputPixels: 80_000_000,
}

async function error(promise: Promise<unknown>): Promise<HttpError> {
	try {
		await promise
	} catch (err) {
		if (err instanceof HttpError) return err
		throw err
	}
	throw new Error('expected an HttpError')
}

describe('detectFormat', () => {
	test('recognizes JPEG, PNG and WebP by their signatures', async () => {
		expect(detectFormat(new Uint8Array(await noisyJpeg(64, 64)))).toBe('jpeg')
		expect(detectFormat(new Uint8Array(await alphaPng()))).toBe('png')
		expect(detectFormat(new Uint8Array(await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } }).webp().toBuffer()))).toBe('webp')
	})

	test('returns undefined for GIF and text', () => {
		expect(detectFormat(gifBytes())).toBeUndefined()
		expect(detectFormat(new TextEncoder().encode('hello world, not an image'))).toBeUndefined()
	})
})

describe('optimizeImage', () => {
	test('a smooth photo meets the target at a high quality', async () => {
		const result = await optimizeImage(new Uint8Array(await smoothJpeg()), settings)
		expect(result.bytes.byteLength).toBeLessThanOrEqual(settings.targetBytes)
		expect(result.quality).toBe(80)
		expect(result.width).toBe(1620)
		expect(result.height).toBe(1080)
	}, 60_000)

	test('a very busy photo stays under the hard cap, at the floor quality if needed', async () => {
		const result = await optimizeImage(new Uint8Array(await noisyJpeg()), settings)
		expect(result.bytes.byteLength).toBeLessThanOrEqual(settings.maxOutputBytes)
		expect(result.width).toBeLessThanOrEqual(1920)
		expect(result.height).toBeLessThanOrEqual(1080)
		if (result.bytes.byteLength > settings.targetBytes) expect(result.quality).toBe(60)

		const meta = await sharp(result.bytes).metadata()
		expect(meta.format).toBe('webp')
		expect(meta.width).toBe(result.width)
		expect(meta.height).toBe(result.height)
	}, 60_000)

	test('applies EXIF orientation, so a portrait stored rotated comes out landscape', async () => {
		const result = await optimizeImage(new Uint8Array(await rotatedPortraitJpeg()), settings)
		expect(result.width).toBe(1620)
		expect(result.height).toBe(1080)
	})

	test('keeps transparency', async () => {
		const result = await optimizeImage(new Uint8Array(await alphaPng()), settings)
		const meta = await sharp(result.bytes).metadata()
		expect(meta.hasAlpha).toBe(true)
	})

	test('does not enlarge a small image', async () => {
		const small = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#406080' } }).jpeg().toBuffer()
		const result = await optimizeImage(new Uint8Array(small), settings)
		expect(result.width).toBe(300)
		expect(result.height).toBe(200)
	})

	test('shrinks the image when even the floor quality is over the hard cap', async () => {
		const tight = { ...settings, targetBytes: 2_000, maxOutputBytes: 60_000 }
		const result = await optimizeImage(new Uint8Array(await noisyJpeg(2000, 1500)), tight)
		expect(result.bytes.byteLength).toBeLessThanOrEqual(tight.maxOutputBytes)
		expect(result.width).toBeLessThan(1920)
	}, 60_000)

	test('returns 422 when the image cannot fit under the hard cap', async () => {
		const impossible = { ...settings, targetBytes: 100, maxOutputBytes: 100 }
		const err = await error(optimizeImage(new Uint8Array(await noisyJpeg(2000, 1500)), impossible))
		expect(err.status).toBe(422)
	}, 60_000)

	test('rejects GIF with 400', async () => {
		const err = await error(optimizeImage(gifBytes(), settings))
		expect(err.status).toBe(400)
	})

	test('rejects input over the pixel limit with 413', async () => {
		const err = await error(optimizeImage(new Uint8Array(await noisyJpeg(400, 300)), { ...settings, maxInputPixels: 1000 }))
		expect(err.status).toBe(413)
	})

	test('accepts a grayscale PNG', async () => {
		const result = await optimizeImage(new Uint8Array(await grayPng()), settings)
		expect(result.width).toBe(640)
		expect(result.height).toBe(480)
		const meta = await sharp(result.bytes).metadata()
		expect(meta.format).toBe('webp')
		expect(meta.hasAlpha).toBe(false)
	})

	test('accepts a grayscale PNG with alpha and keeps the alpha', async () => {
		const result = await optimizeImage(new Uint8Array(await grayAlphaPng()), settings)
		expect(result.width).toBe(640)
		expect((await sharp(result.bytes).metadata()).hasAlpha).toBe(true)
	})

	test('converts a CMYK JPEG to sRGB and keeps its colors', async () => {
		const result = await optimizeImage(new Uint8Array(await cmykJpeg()), settings)
		expect(result.width).toBe(640)
		const { channels } = await sharp(result.bytes).stats()
		const [red, green, blue] = channels.map((c) => c.mean)
		expect(red!).toBeGreaterThan(150)
		expect(green!).toBeLessThan(90)
		expect(blue!).toBeLessThan(90)
		expect((await sharp(result.bytes).metadata()).hasAlpha).toBe(false)
	})

	test('rejects a truncated JPEG with 400', async () => {
		const err = await error(optimizeImage(new Uint8Array(truncated(await noisyJpeg(1200, 900))), settings))
		expect(err.status).toBe(400)
	})

	test('rejects a truncated PNG with 400', async () => {
		const png = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 60 } } })
			.png()
			.toBuffer()
		const err = await error(optimizeImage(new Uint8Array(truncated(png)), settings))
		expect(err.status).toBe(400)
	})

	test('shrinks from the real output size, not from the MAX_WIDTH box', async () => {
		const input = new Uint8Array(await noisyJpeg(400, 300))
		const full = await optimizeImage(input, { ...settings, targetBytes: 1, maxOutputBytes: 10_000_000 })
		expect(full.width).toBe(400)
		// Just under the full-size result, so one 10% step (81% of the pixels) is enough.
		const capped = await optimizeImage(input, { ...settings, targetBytes: 1, maxOutputBytes: Math.floor(full.bytes.byteLength * 0.95) })
		expect(capped.width).toBe(360)
		expect(capped.height).toBe(270)
	}, 60_000)
})
