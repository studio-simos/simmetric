<?php
defined( 'ABSPATH' ) || exit;

/**
 * Editor script dependencies and version.
 *
 * Hand-written because the plugin ships no build step: on WordPress 6.4 a
 * `block.json` `editorScript: "file:./index.js"` without an adjacent
 * `index.asset.php` registers the block without its dependencies.
 *
 * @package SimmetricChat
 */

return array(
	'dependencies' => array( 'wp-blocks', 'wp-block-editor', 'wp-components', 'wp-i18n', 'wp-element' ),
	'version'      => '1.0.0',
);
