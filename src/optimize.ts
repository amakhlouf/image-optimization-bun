import sharp, { type Metadata } from 'sharp'
import { HttpError } from './errors'

// Bounded memory: no cache, one libvips thread per image (the limiter controls how many run at once).
sharp.cache(false)
sharp.concurrency(1)

export type OptimizeSettings = {
	maxWidth: number
	maxHeight: number
	targetBytes: number
	maxOutputBytes: number
	maxInputPixels: number
}

export type OptimizeResult = {
	bytes: Uint8Array
	width: number
	height: number
	quality: number
}

// Tried in order at full size. The last value is the floor used when shrinking.
const QUALITY_LADDER = [80, 75, 70, 65, 60]
const FLOOR_QUALITY = 60
const SHRINK_FACTOR = 0.9
const MIN_WIDTH = 320

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

// Detects the format from the file's first bytes. The file name and the Content-Type header are ignored.
export function detectFormat(bytes: Uint8Array): 'jpeg' | 'png' | 'webp' | undefined {
	if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg'
	if (bytes.length >= 8 && PNG_SIGNATURE.every((b, i) => bytes[i] === b)) return 'png'
	if (bytes.length >= 12 && text(bytes, 0, 4) === 'RIFF' && text(bytes, 8, 12) === 'WEBP') return 'webp'
	return undefined
}

function text(bytes: Uint8Array, start: number, end: number): string {
	return new TextDecoder().decode(bytes.subarray(start, end))
}

// Decoded, upright, resized pixels. Decoding happens once; each quality step encodes from these pixels.
type Pixels = { data: Buffer; width: number; height: number; channels: 3 | 4 }

// Auto-rotates by EXIF orientation, fits inside the box without enlarging, and keeps alpha.
async function decodeAndResize(input: Uint8Array, box: { width: number; height: number }): Promise<Pixels> {
	const { data, info } = await sharp(input, { limitInputPixels: false })
		.rotate()
		.resize({ width: box.width, height: box.height, fit: 'inside', withoutEnlargement: true })
		.raw()
		.toBuffer({ resolveWithObject: true })
	return { data, width: info.width, height: info.height, channels: info.channels === 4 ? 4 : 3 }
}

// A decode failure means the caller sent a corrupt or truncated image, so it is a 400, not a 500.
async function decode(input: Uint8Array, box: { width: number; height: number }): Promise<Pixels> {
	try {
		return await decodeAndResize(input, box)
	} catch {
		throw new HttpError(400, 'could not read image')
	}
}

// Metadata is dropped because the output is a fresh WebP.
async function encode(pixels: Pixels, quality: number): Promise<OptimizeResult> {
	const { data, info } = await sharp(pixels.data, {
		raw: { width: pixels.width, height: pixels.height, channels: pixels.channels },
	})
		.webp({ quality, effort: 5, smartSubsample: true })
		.toBuffer({ resolveWithObject: true })
	return { bytes: new Uint8Array(data), width: info.width, height: info.height, quality }
}

export async function optimizeImage(input: Uint8Array, s: OptimizeSettings): Promise<OptimizeResult> {
	if (!detectFormat(input)) {
		throw new HttpError(400, 'unsupported image: send JPEG, PNG or WebP')
	}

	let meta: Metadata
	try {
		meta = await sharp(input, { limitInputPixels: false }).metadata()
	} catch {
		throw new HttpError(400, 'could not read image')
	}
	if (!meta.width || !meta.height) {
		throw new HttpError(400, 'could not read image dimensions')
	}
	if (meta.width * meta.height > s.maxInputPixels) {
		throw new HttpError(413, `image exceeds ${s.maxInputPixels} pixels`)
	}

	const full = await decode(input, { width: s.maxWidth, height: s.maxHeight })

	// 1. Full size: the highest quality that meets the target.
	let floor: OptimizeResult | undefined
	for (const quality of QUALITY_LADDER) {
		const result = await encode(full, quality)
		if (result.bytes.byteLength <= s.targetBytes) return result
		floor = result
	}

	// 2. Above the target, but still under the hard cap: accept the floor result.
	if (floor && floor.bytes.byteLength <= s.maxOutputBytes) return floor

	// 3. Still too large: shrink the real output size by 10% per step and encode at the floor quality until it fits.
	let scale = 1
	for (;;) {
		scale *= SHRINK_FACTOR
		const box = { width: Math.floor(full.width * scale), height: Math.floor(full.height * scale) }
		if (box.width < MIN_WIDTH) {
			throw new HttpError(422, `image cannot be reduced under ${s.maxOutputBytes} bytes`)
		}
		const result = await encode(await decode(input, box), FLOOR_QUALITY)
		if (result.bytes.byteLength <= s.maxOutputBytes) return result
	}
}
