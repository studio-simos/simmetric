# Simmetric Chat WordPress plugin — local harness

This directory holds local-only tooling for the Simmetric Chat WordPress
plugin. Nothing here ships in the plugin zip, and nothing here runs in the Node
CI (D-14): `php`, `composer`, `wp-cli`, PHPCS and Plugin Check are not
installed on the CI runners.

## Build the review zip

From the `wordpress-plugin` directory:

```bash
node tools/build-zip.mjs
```

The script is zero-dependency (Node builtins only). It walks the plugin root,
excludes `node_modules/`, `.git/`, `tools/`, `dist/`, `.DS_Store`, `*.log` and
`*.zip`, sorts the entries by byte order, fixes the timestamp at 1980-01-01 and
uses deflate level 9, so two builds are byte-identical. Use `--out <path>` to
write elsewhere.

```bash
node tools/build-zip.mjs --out /tmp/simmetric-chat.zip
sha256sum /tmp/simmetric-chat.zip
```

## Plugin Check, category `plugin_repo`

`@wp-playground/cli` is an optional local tool published by the WordPress
project. It is flagged `SUS` only because its publish date is recent: before the
first install, confirm on npmjs.com that the publisher is the WordPress
organization, the repository is `https://github.com/WordPress/wordpress-playground`
and there is no `postinstall` script. It never enters the zip and never runs in
CI.

From the repository root:

```bash
npx @wp-playground/cli php --blueprint=wordpress-plugin/tools/blueprint.json --mount=wordpress-plugin:/wordpress/wp-content/plugins/simmetric-chat --quiet -- /tmp/wp-cli.phar plugin check simmetric-chat --categories=plugin_repo --format=json
```

The blueprint activates `plugin-check` from the WordPress.org plugin directory
and the plugin from the mount. Every `type=ERROR` blocks the submission; record
warnings (including `offloading_files` for the remote loader) with their id.

Docker-based alternative, from the repository root:

```bash
npx @wordpress/env start
npx @wordpress/env run cli wp plugin install plugin-check --activate
npx @wordpress/env run cli wp plugin check simmetric-chat
```

## PHP lint and WordPress Coding Standards

PHPCS and WPCS run locally with Composer (not installed in CI):

```bash
composer --working-dir=wordpress-plugin/tools install
wordpress-plugin/tools/vendor/bin/phpcs --standard=wordpress-plugin/tools/phpcs.xml.dist wordpress-plugin
```

`php -l` works on any PHP 8.1+ host:

```bash
php -l wordpress-plugin/simmetric-chat.php
```

## Manual render checks

After activating the plugin on a WordPress 6.4+/7.1 site, run the four manual
checks listed in the phase validation contract (block and shortcode render, the
origin copy and allowlist link, the dismissible notice, and the multisite
per-site case).
