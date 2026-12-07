<?php
/**
 * The single renderer shared by the block and the shortcode.
 *
 * @package SimmetricChat
 */

namespace SimmetricChat;

defined( 'ABSPATH' ) || exit;

/**
 * Emits the canonical embed and enqueues the widget loader.
 *
 * The output matches the "script" branch of the front-end snippet: one
 * `<div id="sc-widget" data-widget-id="…"></div>` plus the loader
 * `{instance}/widget/{id}.js` enqueued in the footer with `defer`. Branding and
 * position attributes are deliberately omitted: the loader treats their absence
 * as "use the widget configuration saved in the instance" (D-05, D-07).
 */
final class Renderer {

	private const HANDLE       = 'simmetric-chat-loader';
	private const CONTAINER_ID = 'sc-widget';

	/**
	 * Request-scoped one-embed guard. Never persisted: a second render in the
	 * same request returns '', so a page cannot carry two `sc-widget` ids.
	 *
	 * @var bool
	 */
	private static bool $embedded = false;

	/**
	 * Render the embed, or '' when the widget is not configured.
	 */
	public static function render(): string {
		if ( self::$embedded ) {
			return '';
		}

		$url = Settings::instance_url();
		$id  = Settings::widget_id();
		if ( '' === $url || '' === $id ) {
			return '';
		}

		self::$embedded = true;

		$src = $url . '/widget/' . rawurlencode( $id ) . '.js';
		wp_enqueue_script(
			self::HANDLE,
			esc_url( $src ),
			array(),
			null,
			array(
				'in_footer' => true,
				'strategy'  => 'defer',
			)
		);

		return sprintf(
			'<div id="%1$s" data-widget-id="%2$s"></div>',
			esc_attr( self::CONTAINER_ID ),
			esc_attr( $id )
		);
	}

	/**
	 * Add `data-target="sc-widget"` to our loader tag only.
	 *
	 * @param string $tag    The generated `<script>` tag.
	 * @param string $handle The script handle being printed.
	 */
	public static function filter_script_tag( string $tag, string $handle ): string {
		if ( self::HANDLE === $handle ) {
			$tag = str_replace(
				'<script ',
				'<script data-target="' . esc_attr( self::CONTAINER_ID ) . '" ',
				$tag
			);
		}

		return $tag;
	}
}
