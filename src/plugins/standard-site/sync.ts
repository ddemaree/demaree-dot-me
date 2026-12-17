/**
 * Keeps site.standard.document records in step with published posts.
 *
 * Record identities come from `src/lib/standard-site.mjs`, the same helper the
 * backfill script and the page verification links use, so a record written
 * here and one written by `pnpm standard:publish` are the same record.
 */
import {
  DOCUMENT_NSID,
  PUBLISH_CUTOFF,
  documentRecord,
  documentRkey,
  postPath,
  publicationUri,
} from '../../lib/standard-site.mjs';

export const PDS_HOST = 'bsky.social';
const COLLECTION = 'posts';
const CUTOFF_MS = Date.parse(PUBLISH_CUTOFF);

/** The parts of the plugin context this module uses. */
export interface SyncContext {
  fetch(url: string, init?: RequestInit): Promise<Response>;
  kv: {
    get<T>(key: string): Promise<T | null>;
    set(key: string, value: unknown): Promise<void>;
    delete(key: string): Promise<boolean>;
  };
  log: {
    info(message: string, data?: unknown): void;
    warn(message: string, data?: unknown): void;
    error(message: string, data?: unknown): void;
  };
  credentials: { handle?: string; appPassword?: string; expectedDid?: string };
}

interface Session {
  accessJwt: string;
  did: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/** Remembers which record a post was written to, so renames and deletions can find it. */
function trackingKey(contentId: string) {
  return `state:rkey:${contentId}`;
}

async function xrpc(ctx: SyncContext, method: string, body: unknown, accessJwt?: string) {
  const response = await ctx.fetch(`https://${PDS_HOST}/xrpc/${method}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(accessJwt ? { Authorization: `Bearer ${accessJwt}` } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`${method} failed (${response.status}): ${detail.slice(0, 300)}`);
  }
  return response;
}

/** Log in, or return undefined when the Worker has no credentials. */
async function createSession(ctx: SyncContext): Promise<Session | undefined> {
  const { handle, appPassword, expectedDid } = ctx.credentials;
  if (!handle || !appPassword) {
    ctx.log.info('standard.site sync skipped: STANDARD_SITE_HANDLE and STANDARD_SITE_APP_PASSWORD are not both set.');
    return undefined;
  }
  const response = await xrpc(ctx, 'com.atproto.server.createSession', {
    identifier: handle,
    password: appPassword,
  });
  const session: unknown = await response.json();
  const accessJwt = isRecord(session) ? text(session.accessJwt) : undefined;
  const did = isRecord(session) ? text(session.did) : undefined;
  if (!accessJwt || !did) throw new Error('createSession returned no access token or DID.');
  if (expectedDid && expectedDid !== did) {
    // Page verification links are built from STANDARD_SITE_DID, so a mismatch breaks verification.
    ctx.log.warn(`Logged in as ${did}, but STANDARD_SITE_DID is ${expectedDid}. Post verification links point at the wrong account.`);
  }
  return { accessJwt, did };
}

async function deleteDocument(ctx: SyncContext, session: Session, rkey: string) {
  await xrpc(
    ctx,
    'com.atproto.repo.deleteRecord',
    { repo: session.did, collection: DOCUMENT_NSID, rkey },
    session.accessJwt,
  );
}

/** Write or overwrite the document record for a post that has just been published. */
export async function syncPublishedPost(ctx: SyncContext, collection: string, content: Record<string, unknown>) {
  if (collection !== COLLECTION || content.status !== 'published') return;

  const id = text(content.id);
  const slug = text(content.slug);
  const data = isRecord(content.data) ? content.data : {};
  const title = text(data.title);
  const publishedAt = text(content.publishedAt);
  if (!id || !slug || !title || !publishedAt) {
    ctx.log.warn('standard.site sync skipped: the post is missing its id, slug, title, or publication date.', { id, slug });
    return;
  }

  const publishedMs = Date.parse(publishedAt);
  if (Number.isNaN(publishedMs)) {
    ctx.log.warn(`standard.site sync skipped: unreadable publication date for ${slug}.`, { publishedAt });
    return;
  }
  if (publishedMs < CUTOFF_MS) return;

  const rkey = documentRkey(slug);
  const session = await createSession(ctx);
  if (!session) return;

  // A changed slug moves the post to a new record; remove the one left behind.
  const previousRkey = await ctx.kv.get<string>(trackingKey(id));
  if (previousRkey && previousRkey !== rkey) await deleteDocument(ctx, session, previousRkey);

  await xrpc(
    ctx,
    'com.atproto.repo.putRecord',
    {
      repo: session.did,
      collection: DOCUMENT_NSID,
      rkey,
      record: documentRecord({
        site: publicationUri(session.did),
        title,
        description: text(data.description) ?? '',
        path: postPath(slug),
        publishedAt: new Date(publishedMs).toISOString(),
      }),
    },
    session.accessJwt,
  );
  await ctx.kv.set(trackingKey(id), rkey);
  ctx.log.info(`Published standard.site document for ${slug}.`);
}

/** Remove the document record for a post that has just been unpublished. */
export async function removeUnpublishedPost(ctx: SyncContext, collection: string, content: Record<string, unknown>) {
  if (collection !== COLLECTION) return;
  const id = text(content.id);
  const slug = text(content.slug);
  const tracked = id ? await ctx.kv.get<string>(trackingKey(id)) : null;
  // Posts published by the backfill script are not tracked, so fall back to the slug.
  const rkey = tracked ?? (slug ? documentRkey(slug) : undefined);
  if (!rkey) return;

  const session = await createSession(ctx);
  if (!session) return;
  await deleteDocument(ctx, session, rkey);
  if (id) await ctx.kv.delete(trackingKey(id));
  ctx.log.info(`Removed standard.site document ${rkey}.`);
}

/** Remove the document record for a post that has just been trashed or deleted. */
export async function removeDeletedPost(ctx: SyncContext, collection: string, id: string) {
  if (collection !== COLLECTION) return;
  // The delete event carries no slug, so only posts this plugin has written can be found.
  const rkey = await ctx.kv.get<string>(trackingKey(id));
  if (!rkey) return;

  const session = await createSession(ctx);
  if (!session) return;
  await deleteDocument(ctx, session, rkey);
  await ctx.kv.delete(trackingKey(id));
  ctx.log.info(`Removed standard.site document ${rkey}.`);
}
