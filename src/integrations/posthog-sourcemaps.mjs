// @ts-check
import { spawnSync } from 'node:child_process';
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { cwd, env } from 'node:process';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';

const RELEASE_NAME = 'demaree-dot-me';
const REQUIRED = ['HOG_PERSONAL_API_KEY', 'HOG_PROJECT_ID'];

/**
 * Uploads browser source maps to PostHog Error Tracking and links them to a
 * release named after this repository and versioned by commit.
 *
 * The integration is inert unless the hog CLI credentials are present, so
 * builds without them emit no source maps. Maps never ship: they are deleted
 * after the upload, including when the upload fails.
 *
 * @returns {import('astro').AstroIntegration}
 */
export default function posthogSourcemaps() {
  // Real environment variables win over dotenv files, as they do in Vite.
  const cliEnv = { ...loadEnv('production', cwd(), 'HOG_'), ...env };
  const enabled = REQUIRED.every((name) => cliEnv[name]);

  return {
    name: 'posthog-sourcemaps',
    hooks: {
      'astro:config:setup': ({ command, updateConfig }) => {
        if (!enabled || command !== 'build') return;
        // Client bundles only: the Worker bundle is not reported to PostHog.
        updateConfig({
          vite: { environments: { client: { build: { sourcemap: 'hidden' } } } },
        });
      },
      'astro:build:done': ({ dir, logger }) => {
        if (!enabled) {
          logger.info(`Skipping source map upload: ${REQUIRED.join(' and ')} are not both set.`);
          return;
        }

        const directory = fileURLToPath(dir);
        const args = ['exec', 'hog', 'error-tracking', 'process', directory, '--kind', 'js'];
        args.push('--release-name', RELEASE_NAME, '--delete-after');
        // Workers Builds exposes the commit here; elsewhere the CLI reads it from Git.
        if (env.WORKERS_CI_COMMIT_SHA) args.push('--release-version', env.WORKERS_CI_COMMIT_SHA);

        const result = spawnSync('pnpm', args, { env: cliEnv, stdio: 'inherit' });
        if (result.status !== 0) {
          // A PostHog outage should not block a deploy, but it must be visible.
          logger.error(
            `Source map upload failed (${result.error?.message ?? `exit code ${result.status}`}). ` +
              'Errors from this build will show minified stack traces in PostHog.',
          );
        }

        const leftover = removeSourceMaps(directory);
        if (leftover > 0) logger.warn(`Removed ${leftover} source maps that were not uploaded.`);
      },
    },
  };
}

/**
 * @param {string} directory
 * @returns {number} the number of files removed
 */
function removeSourceMaps(directory) {
  let removed = 0;
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.map')) continue;
    rmSync(join(entry.parentPath, entry.name));
    removed += 1;
  }
  return removed;
}
