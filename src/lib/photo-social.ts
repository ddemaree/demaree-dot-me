import { getImage } from 'astro:assets';
import type { ImageValue } from 'emdash';

const SOCIAL_WIDTH = 1200;

/**
 * An Open Graph image for a photo: a resized JPEG of the photo itself, never
 * the stored original. Falls back to the site default (undefined) when the
 * image service cannot produce one.
 */
export async function photoSocialImage(image: ImageValue | undefined, origin: string | URL) {
  const storageKey = typeof image?.meta?.storageKey === 'string' ? image.meta.storageKey : undefined;
  if (!image || !storageKey || !image.width || !image.height) return undefined;
  const width = Math.min(SOCIAL_WIDTH, image.width);
  const height = Math.round(width * image.height / image.width);
  try {
    const result = await getImage({
      src: new URL(`/_emdash/api/media/file/${encodeURIComponent(storageKey)}`, origin).href,
      width,
      height,
      format: 'jpeg',
      quality: 80,
    });
    return { src: result.src, width, height };
  } catch (error) {
    console.error('[photos] Unable to build a social image.', error);
    return undefined;
  }
}
