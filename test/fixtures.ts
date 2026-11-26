import sharp from 'sharp'

// Test images are generated here, so no binary files live in the repo.

// Gaussian noise compresses poorly, so it produces large files like busy real photos do.
export function noisyJpeg(width = 4000, height = 3000): Promise<Buffer> {
	return sharp({
		create: { width, height, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 60 } },
	})
		.jpeg({ quality: 95 })
		.toBuffer()
}

// Low noise: a stand-in for an ordinary photo, which should meet the target at a high quality.
export function smoothJpeg(width = 3000, height = 2000): Promise<Buffer> {
	return sharp({
		create: { width, height, channels: 3, background: '#6080a0', noise: { type: 'gaussian', mean: 128, sigma: 8 } },
	})
		.jpeg({ quality: 95 })
		.toBuffer()
}

export function alphaPng(): Promise<Buffer> {
	return sharp({
		create: { width: 800, height: 600, channels: 4, background: { r: 200, g: 30, b: 30, alpha: 0.4 } },
	})
		.png()
		.toBuffer()
}

// A 1200x1800 image stored with EXIF orientation 6 (rotate 90 degrees clockwise when shown).
export function rotatedPortraitJpeg(): Promise<Buffer> {
	return sharp({
		create: { width: 1200, height: 1800, channels: 3, background: '#2060a0' },
	})
		.withMetadata({ orientation: 6 })
		.jpeg({ quality: 90 })
		.toBuffer()
}

export function gifBytes(): Uint8Array {
	return new TextEncoder().encode('GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;')
}

// Single-channel PNG.
export function grayPng(): Promise<Buffer> {
	return sharp({ create: { width: 640, height: 480, channels: 3, background: '#808080' } })
		.toColourspace('b-w')
		.png()
		.toBuffer()
}

// Grayscale with an alpha channel (2 channels per pixel).
export function grayAlphaPng(): Promise<Buffer> {
	return sharp({ create: { width: 640, height: 480, channels: 4, background: { r: 128, g: 128, b: 128, alpha: 0.5 } } })
		.toColourspace('b-w')
		.png()
		.toBuffer()
}

// A solid red CMYK JPEG (4 channels per pixel).
export function cmykJpeg(): Promise<Buffer> {
	return sharp({ create: { width: 640, height: 480, channels: 3, background: '#d02020' } })
		.toColourspace('cmyk')
		.jpeg()
		.toBuffer()
}

// A valid header followed by a body cut short, so metadata reads but the full decode fails.
export function truncated(image: Buffer): Buffer {
	return image.subarray(0, Math.floor(image.length / 2))
}
