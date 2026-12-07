<?php
/**
 * Uninstall routine for Simmetric Chat.
 *
 * Removes the two per-site options. There is no remote call, no query and no
 * require of the plugin: WordPress includes this file directly on uninstall
 * with ABSPATH already defined.
 *
 * @package SimmetricChat
 */

defined( 'ABSPATH' ) || exit;
defined( 'WP_UNINSTALL_PLUGIN' ) || exit;

delete_option( 'simmetric_chat_instance_url' );
delete_option( 'simmetric_chat_widget_id' );
