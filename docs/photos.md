# Photos and albums

A Flickr-style photos section: a photostream of every published photo, albums
in a manual order, and photo tags that are separate from blog labels. The
design decisions live in the Linear project "demaree.me photo sharing section"
(data model and storage documents).

## Public routes

| Route | Shows |
| --- | --- |
| `/photos/` | Photostream, newest first by date taken |
| `/photos/{id}/` | One photo: image, title, description, date, camera details, location, albums, tags |
| `/photos/tags/` | Photo tags, with a cover and count |
| `/photos/tags/{slug}/` | Photos with one tag |
| `/albums/` | Albums with at least one published photo, newest photo first |
| `/albums/{id}/` | One album, in its manual order |

Photo pages accept `?in=album:{id}` or `?in=tag:{slug}`, which the grids add,
so Previous/Next step through the set the visitor came from. Without it they
follow the photostream.

`src/lib/photos.ts` owns the photo queries. Like `src/lib/taxonomy.ts`, it
reads published snapshots for every public request, returns 404 for missing
content and 503 for CMS failures. Album membership and order come from
EmDash's published relation links (`album_photos`, `album_cover`). Single
photo and album pages honour EmDash's validated preview context and are then
`noindex`. Album previews show the draft title and description over the
published photo list.

Dates: a photo sorts and displays by `taken_at`, then `file_created_at`, then
the entry's creation (upload) time. Untitled photos show "Photo from {date}".
GPS coordinates are stored but only shown when `show_precise_location` is on.

Open Graph images are the photo itself, resized to 1200px JPEG by the image
endpoint (Cloudflare Images binding in production). Originals are never
linked from pages.

## Schema

`seed/emdash-poc.json` defines `photos`, `albums`, the `album_photos` and
`album_cover` relations, and the `photo_tag` taxonomy. A seed only applies to
a new database, so an existing site gets the photos schema from:

```sh
pnpm schema:photos                                   # dry run, localhost
EMDASH_API_TOKEN=… pnpm schema:photos --target=https://demaree.me          # dry run
EMDASH_API_TOKEN=… pnpm schema:photos --target=https://demaree.me --apply  # create
```

It creates only what is missing and never changes or deletes existing items.
The token needs schema write and taxonomy manage permissions. The collection
`dateField` from the seed is not settable through the API; it only affects
the admin list.
