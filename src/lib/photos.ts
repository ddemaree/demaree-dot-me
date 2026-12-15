import { getEmDashEntry, getRequestContext, decodeSlug, type ContentEntry, type ImageValue, type PortableTextBlock, type TaxonomyTerm } from 'emdash';
import { getDb } from 'emdash/runtime';
import { emdashDate } from './emdash-post';
import { formatDate, publicQuery, publishedCollection } from './taxonomy';

/** CMS fields stored on a photo entry (see seed/emdash-poc.json). */
interface PhotoData {
  translationGroup?: string;
  image?: ImageValue;
  alt?: string;
  title?: string;
  description?: PortableTextBlock[];
  taken_at?: string | Date | null;
  file_created_at?: string | Date | null;
  camera_model?: string;
  iso?: number;
  f_stop?: number;
  shutter_speed?: string;
  location_name?: string;
  location_coords?: { lat?: number; lng?: number } | null;
  show_precise_location?: boolean;
  terms?: Record<string, TaxonomyTerm[]>;
  createdAt?: string | Date | null;
  publishedAt?: string | Date | null;
}
interface AlbumData {
  translationGroup?: string;
  title: string;
  description?: PortableTextBlock[];
  createdAt?: string | Date | null;
  publishedAt?: string | Date | null;
}

export interface PhotoTag { label: string; slug: string }
export interface Photo {
  id: string;
  group: string;
  edit: ContentEntry['edit'];
  image: ImageValue;
  alt: string;
  /** The stored title, or "Photo from {date}" when it has none. */
  title: string;
  hasTitle: boolean;
  description?: PortableTextBlock[];
  /** Date taken, else the file's creation date, else the upload date. */
  date: Date;
  dateIsTaken: boolean;
  camera?: string;
  iso?: number;
  fStop?: number;
  shutterSpeed?: string;
  locationName?: string;
  coords?: { lat: number; lng: number };
  showPreciseLocation: boolean;
  tags: PhotoTag[];
}
export interface Album {
  id: string;
  group: string;
  edit: ContentEntry['edit'];
  title: string;
  description?: PortableTextBlock[];
  /** Published photos in the album's manual order. */
  photos: Photo[];
  /** The chosen cover when it is published, else the first photo. */
  cover?: Photo;
  date?: Date;
}

export function photoUrl(photo: Pick<Photo, 'id'>) { return `/photos/${encodeURIComponent(photo.id)}/`; }
export function albumUrl(album: Pick<Album, 'id'>) { return `/albums/${encodeURIComponent(album.id)}/`; }
export function photoTagUrl(tag: Pick<PhotoTag, 'slug'>) { return `/photos/tags/${encodeURIComponent(tag.slug)}/`; }
export function routeSlug(param: string | undefined) {
  const slug = decodeSlug(param);
  return slug && !slug.includes('/') ? slug : undefined;
}

function coords(value: PhotoData['location_coords']) {
  const lat = Number(value?.lat);
  const lng = Number(value?.lng);
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : undefined;
}
function text(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
function number(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function normalizePhoto(entry: ContentEntry<PhotoData>): Photo | undefined {
  const data = entry.data;
  // An entry without an image cannot be shown; treat it as missing.
  if (!data.image?.id && !data.image?.src) return undefined;
  const taken = emdashDate(data.taken_at);
  const date = taken ?? emdashDate(data.file_created_at) ?? emdashDate(data.createdAt) ?? emdashDate(data.publishedAt) ?? new Date(0);
  const title = text(data.title);
  const alt = text(data.alt) ?? text(data.image.alt) ?? '';
  return {
    id: entry.id,
    group: data.translationGroup ?? entry.id,
    edit: entry.edit,
    image: { ...data.image, alt },
    alt,
    title: title ?? `Photo from ${formatDate(date)}`,
    hasTitle: Boolean(title),
    description: Array.isArray(data.description) && data.description.length ? data.description : undefined,
    date,
    dateIsTaken: Boolean(taken),
    camera: text(data.camera_model),
    iso: number(data.iso),
    fStop: number(data.f_stop),
    shutterSpeed: text(data.shutter_speed),
    locationName: text(data.location_name),
    coords: coords(data.location_coords),
    showPreciseLocation: Boolean(data.show_precise_location),
    tags: (data.terms?.photo_tag ?? []).map((term) => ({ label: term.label, slug: term.slug })),
  };
}
const byDateDesc = (a: Photo, b: Photo) => b.date.valueOf() - a.date.valueOf() || b.id.localeCompare(a.id);

/** All published photos, newest first by date taken. */
export function getPhotostream(): Promise<Photo[]> {
  return publicQuery('photos', async () => (await publishedCollection<PhotoData>('photos'))
    .map(normalizePhoto).filter((photo): photo is Photo => Boolean(photo)).sort(byDateDesc));
}

interface Link { parent: string; child: string; order: number }
function albumLinks(): Promise<{ photos: Link[]; covers: Link[] }> {
  return publicQuery('album-links', async () => {
    const db = await getDb();
    // Published relation links; pending edits stay in draft revisions.
    const rows = await db.selectFrom('_emdash_content_references as links')
      .innerJoin('_emdash_relations as relations', 'relations.id', 'links.relation_id')
      .select(['relations.slug', 'links.parent_group', 'links.child_group', 'links.sort_order'])
      .where('relations.slug', 'in', ['album_photos', 'album_cover'])
      .where('relations.parent_collection', '=', 'albums')
      .where('relations.child_collection', '=', 'photos')
      .execute();
    const links = rows.map((row) => ({ slug: row.slug, parent: row.parent_group, child: row.child_group, order: Number(row.sort_order) || 0 }));
    const sorted = (slug: string) => links.filter((link) => link.slug === slug).sort((a, b) => a.order - b.order);
    return { photos: sorted('album_photos'), covers: sorted('album_cover') };
  });
}

/** All published albums with their published photos, newest first. */
export function getAlbums(): Promise<Album[]> {
  return publicQuery('albums', async () => {
    const [entries, photos, links] = await Promise.all([publishedCollection<AlbumData>('albums'), getPhotostream(), albumLinks()]);
    const photosByGroup = new Map(photos.map((photo) => [photo.group, photo]));
    return entries.map((entry) => {
      const group = entry.data.translationGroup ?? entry.id;
      const albumPhotos = links.photos.filter((link) => link.parent === group)
        .map((link) => photosByGroup.get(link.child)).filter((photo): photo is Photo => Boolean(photo));
      const coverLink = links.covers.find((link) => link.parent === group);
      const cover = (coverLink && photosByGroup.get(coverLink.child)) ?? albumPhotos[0];
      const dates = albumPhotos.map((photo) => photo.date.valueOf());
      return {
        id: entry.id,
        group,
        edit: entry.edit,
        title: entry.data.title,
        description: Array.isArray(entry.data.description) && entry.data.description.length ? entry.data.description : undefined,
        photos: albumPhotos,
        cover,
        // Albums sort by their newest photo, falling back to publication.
        date: dates.length ? new Date(Math.max(...dates)) : emdashDate(entry.data.publishedAt) ?? emdashDate(entry.data.createdAt),
      };
    }).sort((a, b) => (b.date?.valueOf() ?? 0) - (a.date?.valueOf() ?? 0) || a.title.localeCompare(b.title));
  });
}

export async function getAlbum(slug: string) { return (await getAlbums()).find((album) => album.id === slug); }
export async function albumsForPhoto(photo: Photo) {
  return (await getAlbums()).filter((album) => album.photos.some((entry) => entry.group === photo.group));
}

export async function getPhotoTags() {
  const counts = new Map<string, PhotoTag & { count: number; cover: Photo }>();
  for (const photo of await getPhotostream()) {
    for (const tag of photo.tags) {
      const existing = counts.get(tag.slug);
      if (existing) existing.count += 1;
      else counts.set(tag.slug, { ...tag, count: 1, cover: photo });
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}
export async function getPhotosByTag(slug: string) {
  return (await getPhotostream()).filter((photo) => photo.tags.some((tag) => tag.slug === slug));
}

/**
 * A single photo or album for its page. Public requests read the published
 * snapshot; only EmDash's validated edit/preview context reads a draft.
 */
async function previewEntry<T>(collection: 'photos' | 'albums', slug: string) {
  const context = getRequestContext();
  if (!context?.editMode && context?.preview?.collection !== collection) return undefined;
  const result = await getEmDashEntry<typeof collection, T>(collection, slug);
  if (result.error) throw result.error;
  return result.entry && result.isPreview ? result.entry : undefined;
}

export async function getPhotoForPage(slug: string): Promise<{ photo?: Photo; isPreview: boolean }> {
  const preview = await previewEntry<PhotoData>('photos', slug);
  if (preview) return { photo: normalizePhoto(preview), isPreview: true };
  return { photo: (await getPhotostream()).find((photo) => photo.id === slug), isPreview: false };
}

export async function getAlbumForPage(slug: string): Promise<{ album?: Album; isPreview: boolean }> {
  const preview = await previewEntry<AlbumData>('albums', slug);
  if (!preview) return { album: await getAlbum(slug), isPreview: false };
  // Previews show the draft's title and description over the published
  // photo list; pending photo selections are not resolved here.
  const published = await getAlbum(slug);
  return {
    album: {
      id: preview.id,
      group: preview.data.translationGroup ?? preview.id,
      edit: preview.edit,
      title: preview.data.title,
      description: Array.isArray(preview.data.description) ? preview.data.description : undefined,
      photos: published?.photos ?? [],
      cover: published?.cover,
      date: published?.date,
    },
    isPreview: true,
  };
}

/** Camera details in a fixed order, for display. */
export function exposureDetails(photo: Photo) {
  const fStop = photo.fStop ? `ƒ/${Number(photo.fStop.toFixed(1))}` : undefined;
  const shutter = photo.shutterSpeed ? (/s$/.test(photo.shutterSpeed) ? photo.shutterSpeed : `${photo.shutterSpeed}s`) : undefined;
  return [
    photo.camera && { label: 'Camera', value: photo.camera },
    fStop && { label: 'Aperture', value: fStop },
    shutter && { label: 'Shutter speed', value: shutter },
    photo.iso && { label: 'ISO', value: `ISO ${photo.iso}` },
  ].filter((item): item is { label: string; value: string } => Boolean(item));
}

export function unavailable(message: string, error: unknown) {
  console.error(`[EmDash] ${message}`, error);
  return new Response(`${message} Please try again soon.`, {
    status: 503,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
