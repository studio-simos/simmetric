<?php
/**
 * Plugin Name:       Simmetric Chat
 * Description:       Embed the Simmetric Chat assistant widget on a WordPress site.
 * Version:           1.0.0
 * Requires at least: 6.4
 * Requires PHP:      8.1
 * Author:            Simmetric Chat
 * Author URI:        https://simmetric.chat
 * License:           GPL-2.0-or-later
 * License URI:       https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:       simmetric-chat
 * Domain Path:       /languages
 *
 * Copyright (C) 2026 Simone Foschi (Simmetric Chat)
 *
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License, version 2 or later.
 *
 * @package SimmetricChat
 */

namespace SimmetricChat;

defined( 'ABSPATH' ) || exit;

require_once __DIR__ . '/includes/class-settings.php';
require_once __DIR__ . '/includes/class-origin.php';
require_once __DIR__ . '/includes/class-renderer.php';
require_once __DIR__ . '/includes/class-shortcode.php';
require_once __DIR__ . '/includes/class-block.php';
require_once __DIR__ . '/includes/class-admin-notice.php';

// The loader tag needs `data-target="sc-widget"`; add it only to our handle.
add_filter( 'script_loader_tag', array( Renderer::class, 'filter_script_tag' ), 10, 2 );

// Shortcode registration is an `init` concern, never a load-time side effect.
add_action( 'init', array( Shortcode::class, 'register' ) );

// The block is registered from its metadata on `init`, sharing the renderer.
add_action( 'init', array( Block::class, 'register' ) );

// Hand the editor its configuration state; the editor script comes from metadata.
add_action( 'enqueue_block_editor_assets', array( Block::class, 'editor_assets' ) );

// Settings live under Settings → Simmetric Chat (D-02), per site (D-16).
add_action( 'admin_menu', array( Settings::class, 'register_page' ) );
add_action( 'admin_init', array( Settings::class, 'register_settings' ) );

// The admin helper loads only on the settings page and the Plugins screen.
add_action( 'admin_enqueue_scripts', array( Settings::class, 'enqueue_assets' ) );

// Show the setup notice on those two screens only; dismiss is a local AJAX call.
add_action( 'admin_notices', array( Admin_Notice::class, 'maybe_render' ) );
add_action( 'wp_ajax_simmetric_chat_dismiss_notice', array( Admin_Notice::class, 'handle_dismiss' ) );
