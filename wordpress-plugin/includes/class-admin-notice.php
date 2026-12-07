<?php
/**
 * The "widget not configured" admin notice and its dismiss handler.
 *
 * @package SimmetricChat
 */

namespace SimmetricChat;

defined( 'ABSPATH' ) || exit;

/**
 * Shows the setup notice on the plugin settings page and the Plugins screen.
 *
 * The notice is dismissible per user and per site: the stored value is the
 * `state_token()` it was dismissed for, written through `update_user_option()`
 * with `$global = false` (multisite per-site, D-16). When the configuration
 * changes the token changes and the notice reappears. Dismissing posts to the
 * site's own `admin-ajax.php`; nothing here contacts the Simmetric instance
 * (WP-04).
 */
final class Admin_Notice {

	private const OPTION = 'simmetric_chat_notice_state';

	/**
	 * A hash of the configuration state that the dismissal is pinned to.
	 *
	 * URL, widget ID and the complete/incomplete flag all feed the token, so a
	 * complete → incomplete transition (or any edit) makes it differ from the
	 * stored value and the notice returns (D-12).
	 */
	public static function state_token(): string {
		$url        = Settings::instance_url();
		$id         = Settings::widget_id();
		$configured = Settings::is_configured();

		return md5( $url . '|' . $id . '|' . ( $configured ? 'complete' : 'incomplete' ) );
	}

	/**
	 * Render the notice on the two allowed screens, or nothing.
	 *
	 * Hooked on `admin_notices`. `$hook_suffix` is `plugins.php` on the
	 * Plugins screen and `settings_page_simmetric-chat` on our page.
	 */
	public static function maybe_render(): void {
		global $hook_suffix;

		if ( ! current_user_can( 'manage_options' ) ) {
			return;
		}

		if ( Settings::is_configured() ) {
			// D-12: reaching a complete configuration clears this user's
			// dismissal, so the notice returns if the fields are emptied again.
			// The token alone cannot express that transition — the
			// incomplete-with-empty-fields token is the same before and after.
			if ( false !== get_user_option( self::OPTION ) ) {
				delete_user_option( get_current_user_id(), self::OPTION, false );
			}
			return;
		}

		$screen = is_string( $hook_suffix ) ? $hook_suffix : '';
		if ( 'settings_page_simmetric-chat' !== $screen && 'plugins.php' !== $screen ) {
			return;
		}

		$token = self::state_token();
		if ( 'plugins.php' === $screen && get_user_option( self::OPTION ) === $token ) {
			return;
		}

		$settings_url = admin_url( 'options-general.php?page=simmetric-chat' );
		$message      = '<p><strong>' . esc_html__( 'Simmetric Chat widget is not configured', 'simmetric-chat' ) . '</strong></p>'
			. '<p>' . esc_html__( 'Add your instance URL and widget ID in the plugin settings to embed the chat widget.', 'simmetric-chat' ) . ' '
			. '<a href="' . esc_url( $settings_url ) . '">' . esc_html__( 'Open settings', 'simmetric-chat' ) . '</a></p>';

		wp_admin_notice(
			$message,
			array(
				'type'           => 'warning',
				'dismissible'    => true,
				'id'             => 'simmetric-chat-notice',
				'paragraph_wrap' => false,
			)
		);
	}

	/**
	 * Persist a dismissal for the current user, per site.
	 *
	 * Hooked on `wp_ajax_simmetric_chat_dismiss_notice`. The nonce is checked
	 * before the capability; the token is validated as a 32-character md5.
	 */
	public static function handle_dismiss(): void {
		check_ajax_referer( 'simmetric_chat_dismiss_notice', 'nonce' );

		if ( ! current_user_can( 'manage_options' ) ) {
			wp_send_json_error( null, 403 );
		}

		$state = isset( $_POST['state'] ) ? sanitize_text_field( wp_unslash( (string) $_POST['state'] ) ) : '';
		if ( ! preg_match( '/^[a-f0-9]{32}$/', $state ) ) {
			wp_send_json_error( null, 403 );
		}

		update_user_option( get_current_user_id(), 'simmetric_chat_notice_state', $state, false );

		wp_send_json_success();
	}
}
