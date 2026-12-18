import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
	accountId: "6f85781cbcce7fb538d337cdd56faee3",
	worker: {
		name: "demaree-emdash-poc",
		compatibilityDate: "2026-09-17",
		compatibilityFlags: [
			"nodejs_compat",
			"global_fetch_strictly_public",
		],
		entrypoint: "./src/worker.ts",
		observability: {
			enabled: true,
		},
		triggers: [
			triggers.scheduled({
				schedule: "* * * * *",
			}),
		],
		env: {
			EMDASH_SITE_URL: bindings.text("https://demaree.me"),
			// Public standard.site identity; STANDARD_SITE_APP_PASSWORD stays a dashboard secret.
			STANDARD_SITE_HANDLE: bindings.text("demar.ee"),
			STANDARD_SITE_DID: bindings.text("did:plc:6cdbk4mtl5yczhs24xmdy7va"),
			// ID only: the dashboard copy stores no database_name, and strict deploys
			// abort on any difference.
			DB: bindings.d1({
				id: "573cf7d8-e8b7-4621-b802-3b37317e9440",
			}),
			SESSION: bindings.kv({
				id: "e11083a3ed6e4fcca5937af316917fd2",
			}),
			MEDIA: bindings.r2({
				name: "demaree-emdash-poc-media",
			}),
			EMAIL: bindings.sendEmail({
				allowedSenderAddresses: [
					"noreply@demaree.me",
				],
			}),
			ASSETS: bindings.assets(),
		},
	},
});
