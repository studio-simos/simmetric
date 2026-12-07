<?php
/**
 * The `[simmetric_chat]` shortcode.
 *
 * @package SimmetricChat
 */

namespace SimmetricChat;

defined( 'ABSPATH' ) || exit;

/**
 * Registers `[simmetric_chat]` — no attributes, no second renderer.
 */
final class Shortcode {

	/**
	 * Hooked on `init` by the plugin bootstrap.
	 */
	public static function register(): void {
		add_shortcode( 'simmetric_chat', array( Renderer::class, 'render' ) );
	}
}
