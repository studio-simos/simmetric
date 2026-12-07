<?php
/**
 * The dynamic `simmetric-chat/widget` block.
 *
 * @package SimmetricChat
 */

namespace SimmetricChat;

defined( 'ABSPATH' ) || exit;

/**
 * Registers the block and hands the editor its configuration state.
 *
 * The block and the shortcode share exactly one renderer: `render_callback` is
 * the same `array( Renderer::class, 'render' )` callable the shortcode
 * registers, so both entry points emit byte-identical markup (WP-03, D-03).
 */
final class Block {

	/**
	 * Hooked on `init` by the plugin bootstrap.
	 *
	 * `register_block_type` reads the metadata from `block/block.json` (WordPress
	 * 6.3+) and adds the `render_callback` on top; no second renderer exists.
	 */
	public static function register(): void {
		register_block_type(
			dirname( __DIR__ ) . '/block/block.json',
			array( 'render_callback' => array( Renderer::class, 'render' ) )
		);
	}

	/**
	 * Hooked on `enqueue_block_editor_assets`.
	 *
	 * The editor script is already registered from the block metadata, so this
	 * only localizes the configuration state into the placeholder and registers
	 * the JavaScript translations. Nothing is enqueued here beyond that.
	 */
	public static function editor_assets(): void {
		wp_localize_script(
			'simmetric-chat-widget-editor-script',
			'SimmetricChatAdmin',
			array( 'configured' => Settings::is_configured() )
		);

		wp_set_script_translations(
			'simmetric-chat-widget-editor-script',
			'simmetric-chat',
			dirname( __DIR__ ) . '/languages'
		);
	}
}
