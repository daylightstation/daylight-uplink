# Daylight Uplink

Daylight Uplink is the planned optional paid service for [Daylight Station](https://github.com/daylightstation/daylight-station): managed OAuth connections, encrypted secrets, data-mount backup, and one account for paid APIs. Your station stays at home, and everything Uplink does can also be done by self-hosting with your own accounts and keys.

**Status:** in development. This repo currently holds only the landing page at <https://uplink.daylightstation.dev>. Pricing on the page is a placeholder.

## Landing page

Static HTML, no scripts, no third-party requests.

- Edit `src/`, then run `node build.mjs`. It copies `src/` to `site/` and inlines the Tabler icons at the `<!--icon:name-->` markers.
- Preview: `cd site && python3 -m http.server 8765`
- Deploy: push to `main`. AWS Amplify runs `node build.mjs` and serves `site/` (see `amplify.yml`). `site/` is build output and is not committed.

## Credits

- Icons: [Tabler Icons](https://tabler.io/icons) (MIT)
- Font: Roboto Condensed (SIL Open Font License)

## License

MIT, see [LICENSE](LICENSE).
