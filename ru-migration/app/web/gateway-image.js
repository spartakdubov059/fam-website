// Leave room for base64 encoding and the gateway request envelope.
export const MAX_GATEWAY_IMAGE_BYTES = 7 * 1024 * 1024 / 4;

export async function prepareGatewayImage(file, { document = globalThis.document,
  createImageBitmapImpl = globalThis.createImageBitmap } = {}) {
  if (!file || file.size <= MAX_GATEWAY_IMAGE_BYTES) return file;
  if (typeof createImageBitmapImpl !== 'function' || typeof document?.createElement !== 'function') {
    const error = new Error('image_compression_unavailable');
    error.code = 'image_compression_unavailable';
    throw error;
  }

  let bitmap;
  try {
    bitmap = await createImageBitmapImpl(file, { imageOrientation: 'from-image' });
    const sourcePixels = bitmap.width * bitmap.height;
    if (!Number.isSafeInteger(sourcePixels) || sourcePixels < 1 || sourcePixels > 20_000_000) {
      const error = new Error('image_dimensions_unsupported');
      error.code = 'image_dimensions_unsupported';
      throw error;
    }
    const fitScale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { alpha: true });
    if (!context) throw new Error('image_canvas_unavailable');

    for (const dimensionScale of [1, 0.85, 0.7, 0.55]) {
      canvas.width = Math.max(1, Math.round(bitmap.width * fitScale * dimensionScale));
      canvas.height = Math.max(1, Math.round(bitmap.height * fitScale * dimensionScale));
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.84, 0.72, 0.6, 0.48]) {
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', quality));
        if (blob && blob.type === 'image/webp' && blob.size > 0 && blob.size <= MAX_GATEWAY_IMAGE_BYTES) return blob;
      }
    }
    const error = new Error('image_compression_limit');
    error.code = 'image_compression_limit';
    throw error;
  } catch (error) {
    if (error?.code) throw error;
    const wrapped = new Error('image_compression_failed');
    wrapped.code = 'image_compression_failed';
    throw wrapped;
  } finally {
    bitmap?.close?.();
  }
}
