import UTIF from 'utif2';

export interface DecodedRasterPage {
  page: number;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

/**
 * Decodes a single-page or multi-page TIFF file into RGBA pixel buffers in browser memory.
 */
export function decodeTiffPages(buffer: ArrayBuffer): DecodedRasterPage[] {
  const ifds = UTIF.decode(buffer);
  const pages: DecodedRasterPage[] = [];

  for (let i = 0; i < ifds.length; i++) {
    const ifd = ifds[i]!;
    UTIF.decodeImage(buffer, ifd);
    const rgba8 = UTIF.toRGBA8(ifd);
    pages.push({
      page: i + 1,
      width: ifd.width,
      height: ifd.height,
      rgba: new Uint8ClampedArray(rgba8.buffer.slice(rgba8.byteOffset, rgba8.byteOffset + rgba8.byteLength)),
    });
  }
  return pages;
}

/**
 * Decodes a JPG or PNG File/Blob into RGBA pixel data using createImageBitmap (zero DOM required).
 */
export async function decodeImageFile(file: Blob): Promise<DecodedRasterPage> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    throw new Error('Could not initialize OffscreenCanvas for image decoding.');
  }
  ctx.drawImage(bitmap, 0, 0);
  const imgData = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
  bitmap.close();
  return {
    page: 1,
    width: imgData.width,
    height: imgData.height,
    rgba: imgData.data,
  };
}
