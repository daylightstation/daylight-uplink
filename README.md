# Daylight Uplink

Daylight Uplink is the planned optional paid service for [Daylight Station](https://github.com/daylightstation/daylight-station): managed OAuth connections, encrypted secrets, data-mount backup, and one account for paid APIs. Your station stays at home, and everything Uplink does can also be done by self-hosting with your own accounts and keys.

**Status:** in development. This repo currently holds only the landing page at <https://uplink.daylightstation.dev>. Pricing on the page is a placeholder.

## Landing page

Static HTML with no third-party requests. One small inline script improves the waitlist form, which also works without it.

- Edit `src/`, then run `node build.mjs`. It copies `src/` to `site/` and inlines the Tabler icons at the `<!--icon:name-->` markers.
- Preview: `cd site && python3 -m http.server 8765`
- Deploy: push to `main`. AWS Amplify runs `node build.mjs` and serves `site/` (see `amplify.yml`). `site/` is build output and is not committed.

## Waitlist and unsubscribe API

`api/index.mjs` is a single AWS Lambda reached through the site's own `/api/*` path (a rewrite in the hosting settings, so the page never names the function). It has no database: the list is an Amazon SES contact list, and every emailed link is signed.

- `POST /api/waitlist` emails a confirmation link (double opt-in). Nobody is added until they click it.
- `GET /api/confirm` adds the contact to the waitlist topic, with the form answers as attributes.
- `GET`/`POST /api/unsubscribe` stops all updates. The GET shows a button, so mail scanners that open links cannot unsubscribe anyone.

Deploy with `deploy/run.sh`. It reads every resource name and key from Infisical (set `INFISICAL_PROJECT_ID` in the environment or in a gitignored `.env`) and assumes a deploy role, so nothing that names an AWS resource lives in this repo. `deploy/deploy.mjs` lists the settings it needs.

## Credits

- Icons: [Tabler Icons](https://tabler.io/icons) (MIT)
- Font: Roboto Condensed (SIL Open Font License)

## License

MIT, see [LICENSE](LICENSE).
