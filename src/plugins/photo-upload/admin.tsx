/** @jsxImportSource react */
/**
 * "Upload photos" admin page. Everything runs in the editor's browser and
 * talks to EmDash's own REST API with the signed-in session:
 *
 * 1. Read camera details, dates, GPS and place names from each file.
 * 2. Upload the original to the media library (R2).
 * 3. Create a photo entry with those fields, its tags and its albums.
 * 4. Publish it when asked to and when it has alt text.
 */
import type { PluginAdminExports } from 'emdash';
import { apiFetch } from 'emdash/plugin-utils';
import * as React from 'react';
import { parseContentDate } from '../../lib/dates.mjs';
import { cameraName, placeName, readPhotoMetadata, type PhotoMetadata } from './exif';

const API = '/_emdash/api';
const ACCEPT = 'image/jpeg,image/heic,image/heif,image/png,image/webp,image/avif,.heic,.heif';
const ID_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

type Status = 'reading' | 'ready' | 'uploading' | 'done' | 'error';
interface Item {
  key: string;
  file: File;
  meta: PhotoMetadata;
  previewUrl?: string;
  title: string;
  alt: string;
  location: string;
  status: Status;
  message?: string;
  entry?: { id: string; slug: string; published: boolean };
}
interface Album { id: string; slug: string; title: string; status: string }
interface Term { slug: string; label: string }

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: 'same-origin' };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { 'Content-Type': 'application/json' };
  }
  const response = await apiFetch(`${API}${path}`, init);
  const payload = (await response.json().catch(() => null)) as { success?: boolean; data?: unknown; error?: { message?: string } } | null;
  if (!response.ok || !payload?.success) {
    throw new Error(payload?.error?.message ?? `${method} ${path} failed (HTTP ${response.status})`);
  }
  return payload.data as T;
}

/** A short random ID for photo and album URLs. */
export function shortId(length = 10) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (byte) => ID_ALPHABET[byte % ID_ALPHABET.length]).join('');
}

/**
 * EXIF times without an offset are wall-clock times. Like the rest of the
 * site's offset-free timestamps, read them in America/New_York.
 */
function instant(value: string | undefined) {
  if (!value) return undefined;
  try {
    return parseContentDate(value).toISOString();
  } catch {
    // A time inside the spring-forward gap: keep it an hour off rather than drop it.
    return new Date(`${value}-05:00`).toISOString();
  }
}

function isHeic(file: File) {
  return /\.(heic|heif)$/i.test(file.name) || /image\/hei[cf]/.test(file.type);
}

/** Pixel size and a small JPEG for the blur placeholder, when the browser can decode the file. */
async function decode(file: File) {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, 64 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const thumbnail = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.7));
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return { ...size, thumbnail };
  } catch {
    return undefined;
  }
}

function describeMeta(meta: PhotoMetadata) {
  const parts = [
    meta.takenAt && new Date(instant(meta.takenAt)!).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
    cameraName(meta),
    meta.fNumber && `ƒ/${meta.fNumber}`,
    meta.exposureTime && `${meta.exposureTime}s`,
    meta.iso && `ISO ${meta.iso}`,
    meta.lat !== undefined && meta.lng !== undefined && 'GPS',
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'No camera details in this file';
}

const styles = {
  page: { display: 'grid', gap: 20, maxWidth: 1100 } as React.CSSProperties,
  drop: { border: '2px dashed currentColor', borderRadius: 10, padding: 28, textAlign: 'center', opacity: 0.85 } as React.CSSProperties,
  options: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 16 } as React.CSSProperties,
  label: { display: 'grid', gap: 6, fontSize: 14 } as React.CSSProperties,
  input: { padding: '8px 10px', borderRadius: 6, border: '1px solid #8886', background: 'transparent', color: 'inherit', font: 'inherit' } as React.CSSProperties,
  row: { display: 'grid', gridTemplateColumns: '120px minmax(0, 1fr)', gap: 16, padding: 12, border: '1px solid #8884', borderRadius: 10 } as React.CSSProperties,
  thumb: { width: 120, height: 120, objectFit: 'cover', borderRadius: 6, background: '#8882', display: 'grid', placeItems: 'center', fontSize: 12 } as React.CSSProperties,
  fields: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 } as React.CSSProperties,
  button: { padding: '10px 18px', borderRadius: 8, border: 0, background: '#2563eb', color: 'white', font: 'inherit', fontWeight: 600, cursor: 'pointer' } as React.CSSProperties,
  muted: { opacity: 0.7, fontSize: 13 } as React.CSSProperties,
};

function UploadPage() {
  const [items, setItems] = React.useState<Item[]>([]);
  const [albums, setAlbums] = React.useState<Album[]>([]);
  const [terms, setTerms] = React.useState<Term[]>([]);
  const [imageFieldId, setImageFieldId] = React.useState<string>();
  const [albumChoice, setAlbumChoice] = React.useState('');
  const [newAlbumTitle, setNewAlbumTitle] = React.useState('');
  const [tags, setTags] = React.useState('');
  const [publish, setPublish] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string>();
  const inputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    Promise.all([
      api<{ item: { fields: { id: string; slug: string }[] } }>('GET', '/schema/collections/photos?includeFields=true'),
      api<{ items: (Album & { data: { title?: string } })[] }>('GET', '/content/albums?limit=100'),
      api<{ terms: Term[] }>('GET', '/taxonomies/photo_tag/terms'),
    ]).then(([schema, albumList, termList]) => {
      setImageFieldId(schema.item.fields.find((field) => field.slug === 'image')?.id);
      setAlbums(albumList.items.map((album) => ({ id: album.id, slug: album.slug, status: album.status, title: album.data?.title || album.slug })));
      setTerms(termList.terms);
    }).catch((reason: Error) => setError(`Could not load albums and tags: ${reason.message}`));
  }, []);

  React.useEffect(() => () => items.forEach((item) => item.previewUrl && URL.revokeObjectURL(item.previewUrl)), []);

  const update = (key: string, patch: Partial<Item>) =>
    setItems((current) => current.map((item) => (item.key === key ? { ...item, ...patch } : item)));

  async function addFiles(files: FileList | File[]) {
    const added: Item[] = Array.from(files).filter((file) => file.type.startsWith('image/') || isHeic(file)).map((file) => ({
      key: shortId(16), file, meta: {}, title: '', alt: '', location: '', status: 'reading',
      // Browsers other than Safari cannot draw HEIC; those rows show no preview.
      previewUrl: isHeic(file) ? undefined : URL.createObjectURL(file),
    }));
    setItems((current) => [...current, ...added]);
    for (const item of added) {
      const meta = await readPhotoMetadata(item.file);
      update(item.key, { meta, status: 'ready', title: meta.title ?? '', alt: meta.description ?? '', location: placeName(meta) ?? '' });
    }
  }

  async function ensureAlbum(): Promise<Album | undefined> {
    if (albumChoice === 'new') {
      const title = newAlbumTitle.trim();
      if (!title) throw new Error('Give the new album a title.');
      const created = await api<{ item: { id: string; slug: string; status: string } }>('POST', '/content/albums', {
        slug: shortId(), status: 'draft', data: { title },
      });
      const album = { id: created.item.id, slug: created.item.slug, title, status: 'draft' };
      setAlbums((current) => [album, ...current]);
      setAlbumChoice(album.id);
      return album;
    }
    return albums.find((album) => album.id === albumChoice);
  }

  async function ensureTags(): Promise<string[]> {
    const wanted = tags.split(',').map((tag) => tag.trim()).filter(Boolean);
    const slugs: string[] = [];
    for (const label of wanted) {
      const slug = label.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
      if (!slug) continue;
      if (!terms.some((term) => term.slug === slug)) {
        await api('POST', '/taxonomies/photo_tag/terms', { slug, label });
        setTerms((current) => [...current, { slug, label }]);
      }
      slugs.push(slug);
    }
    return slugs;
  }

  async function uploadOne(item: Item, album: Album | undefined, tagSlugs: string[]) {
    update(item.key, { status: 'uploading', message: undefined });
    const decoded = await decode(item.file);
    const width = decoded?.width ?? item.meta.width;
    const height = decoded?.height ?? item.meta.height;
    const form = new FormData();
    const type = item.file.type || (isHeic(item.file) ? 'image/heic' : '');
    form.set('file', new File([item.file], item.file.name, { type, lastModified: item.file.lastModified }));
    if (imageFieldId) form.set('fieldId', imageFieldId);
    if (width && height) {
      form.set('width', String(width));
      form.set('height', String(height));
    }
    if (decoded?.thumbnail) form.set('thumbnail', new File([decoded.thumbnail], 'thumbnail.jpg', { type: 'image/jpeg' }));
    const alt = item.alt.trim();
    if (alt) form.set('alt', alt);
    const { item: media } = await api<{ item: { id: string; storageKey: string; width?: number; height?: number; mimeType: string; filename: string } }>('POST', '/media', form);

    const meta = item.meta;
    const data: Record<string, unknown> = {
      image: { provider: 'local', id: media.id, alt, width: media.width ?? width, height: media.height ?? height,
        mimeType: media.mimeType, filename: media.filename, meta: { storageKey: media.storageKey } },
      alt: alt || undefined,
      title: item.title.trim() || undefined,
      taken_at: instant(meta.takenAt),
      // EXIF creation date, else the file's last-modified (export) time.
      file_created_at: instant(meta.createdAt) ?? (item.file.lastModified ? new Date(item.file.lastModified).toISOString() : undefined),
      camera_model: cameraName(meta),
      iso: meta.iso,
      f_stop: meta.fNumber,
      shutter_speed: meta.exposureTime,
      location_name: item.location.trim() || undefined,
      location_coords: meta.lat !== undefined && meta.lng !== undefined ? { lat: meta.lat, lng: meta.lng } : undefined,
      show_precise_location: false,
    };
    for (const key of Object.keys(data)) if (data[key] === undefined) delete data[key];
    const slug = shortId();
    const saved = await api<{ item: { id: string; slug: string } }>('POST', '/content/photos', {
      slug, status: 'draft', data,
      ...(tagSlugs.length ? { taxonomies: { photo_tag: tagSlugs } } : {}),
      ...(album ? { references: { albums: [album.id] } } : {}),
    });
    let published = false;
    if (publish && alt) {
      await api('POST', `/content/photos/${saved.item.id}/publish`, {});
      published = true;
    }
    update(item.key, {
      status: 'done',
      entry: { id: saved.item.id, slug: saved.item.slug, published },
      message: published ? 'Published' : publish ? 'Saved as a draft: add alt text, then publish' : 'Saved as a draft',
    });
  }

  async function uploadAll() {
    setBusy(true);
    setError(undefined);
    try {
      const album = await ensureAlbum();
      const tagSlugs = await ensureTags();
      for (const item of items.filter((entry) => entry.status === 'ready' || entry.status === 'error')) {
        try {
          await uploadOne(item, album, tagSlugs);
        } catch (reason) {
          update(item.key, { status: 'error', message: (reason as Error).message });
        }
      }
      if (album && publish && album.status !== 'published') {
        await api('POST', `/content/albums/${album.id}/publish`, {});
        setAlbums((current) => current.map((entry) => (entry.id === album.id ? { ...entry, status: 'published' } : entry)));
      }
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const pending = items.filter((item) => item.status === 'ready' || item.status === 'error').length;
  const missingAlt = items.filter((item) => (item.status === 'ready' || item.status === 'error') && !item.alt.trim()).length;
  const selectedAlbum = albums.find((album) => album.id === albumChoice);

  return (
    <div style={styles.page}>
      <div>
        <h1 style={{ margin: 0 }}>Upload photos</h1>
        <p style={styles.muted}>Pick or drop several JPEG or HEIC files. Camera details, dates, GPS and any place names Lightroom wrote are read from each file.</p>
      </div>
      {error && <p role="alert" style={{ color: '#dc2626' }}>{error}</p>}
      <div
        style={styles.drop}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => { event.preventDefault(); void addFiles(event.dataTransfer.files); }}
      >
        <p style={{ marginTop: 0 }}>Drop photos here, or</p>
        <button type="button" style={styles.button} onClick={() => inputRef.current?.click()} disabled={busy}>Choose photos…</button>
        <input ref={inputRef} type="file" accept={ACCEPT} multiple hidden onChange={(event) => { if (event.target.files) void addFiles(event.target.files); event.target.value = ''; }} />
      </div>

      {items.length > 0 && (
        <>
          <div style={styles.options}>
            <label style={styles.label}>
              Add to album
              <select style={styles.input} value={albumChoice} onChange={(event) => setAlbumChoice(event.target.value)} disabled={busy}>
                <option value="">No album</option>
                <option value="new">New album…</option>
                {albums.map((album) => <option key={album.id} value={album.id}>{album.title}{album.status !== 'published' ? ' (draft)' : ''}</option>)}
              </select>
            </label>
            {albumChoice === 'new' && (
              <label style={styles.label}>
                New album title
                <input style={styles.input} value={newAlbumTitle} onChange={(event) => setNewAlbumTitle(event.target.value)} disabled={busy} />
              </label>
            )}
            <label style={styles.label}>
              Tags for these photos (comma-separated)
              <input style={styles.input} value={tags} onChange={(event) => setTags(event.target.value)} list="photo-tag-options" placeholder={terms.slice(0, 3).map((term) => term.label).join(', ')} disabled={busy} />
              <datalist id="photo-tag-options">{terms.map((term) => <option key={term.slug} value={term.label} />)}</datalist>
            </label>
            <label style={{ ...styles.label, alignContent: 'end', gridAutoFlow: 'column', justifyContent: 'start', alignItems: 'center' }}>
              <input type="checkbox" checked={publish} onChange={(event) => setPublish(event.target.checked)} disabled={busy} />
              Publish photos that have alt text{albumChoice ? ', and the album' : ''}
            </label>
          </div>

          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 12 }}>
            {items.map((item) => (
              <li key={item.key} style={styles.row}>
                {item.previewUrl
                  ? <img src={item.previewUrl} alt="" style={styles.thumb} />
                  : <div style={styles.thumb}>{isHeic(item.file) ? 'HEIC' : 'No preview'}</div>}
                <div style={{ display: 'grid', gap: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                    <strong style={{ overflowWrap: 'anywhere' }}>{item.file.name}</strong>
                    <span style={styles.muted}>
                      {item.status === 'reading' && 'Reading…'}
                      {item.status === 'uploading' && 'Uploading…'}
                      {item.status === 'done' && item.entry && (
                        <>{item.message} · <a href={`/_emdash/admin/content/photos/${item.entry.id}`}>Edit</a>{item.entry.published && <> · <a href={`/photos/${item.entry.slug}/`} target="_blank" rel="noreferrer">View</a></>}</>
                      )}
                      {item.status === 'error' && <span style={{ color: '#dc2626' }}>{item.message}</span>}
                      {item.status === 'ready' && (
                        <button type="button" style={{ ...styles.input, cursor: 'pointer', padding: '2px 8px' }} onClick={() => setItems((current) => current.filter((entry) => entry.key !== item.key))} disabled={busy}>Remove</button>
                      )}
                    </span>
                  </div>
                  <span style={styles.muted}>{describeMeta(item.meta)}</span>
                  <div style={styles.fields}>
                    <label style={styles.label}>
                      Title (optional)
                      <input style={styles.input} value={item.title} onChange={(event) => update(item.key, { title: event.target.value })} disabled={busy || item.status === 'done'} />
                    </label>
                    <label style={styles.label}>
                      Location
                      <input style={styles.input} value={item.location} placeholder="City, State, Country" onChange={(event) => update(item.key, { location: event.target.value })} disabled={busy || item.status === 'done'} />
                    </label>
                  </div>
                  <label style={styles.label}>
                    Alt text (needed before publishing)
                    <textarea style={{ ...styles.input, minHeight: 56 }} value={item.alt} onChange={(event) => update(item.key, { alt: event.target.value })} disabled={busy || item.status === 'done'} />
                  </label>
                </div>
              </li>
            ))}
          </ul>

          <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
            <button type="button" style={{ ...styles.button, opacity: busy || !pending ? 0.5 : 1 }} onClick={() => void uploadAll()} disabled={busy || !pending || items.some((item) => item.status === 'reading')}>
              {busy ? 'Uploading…' : `Upload ${pending} photo${pending === 1 ? '' : 's'}`}
            </button>
            {publish && missingAlt > 0 && <span style={styles.muted}>{missingAlt} without alt text will be saved as drafts.</span>}
            {selectedAlbum && <a href={`/albums/${selectedAlbum.slug}/`} target="_blank" rel="noreferrer">View album</a>}
          </div>
        </>
      )}
    </div>
  );
}

export const pages: PluginAdminExports['pages'] = {
  '/upload': UploadPage,
};
