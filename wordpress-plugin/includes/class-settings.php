<?php
/**
 * Settings screen, option validation and accessors for Simmetric Chat.
 *
 * @package SimmetricChat
 */

namespace SimmetricChat;

defined( 'ABSPATH' ) || exit;

/**
 * The two per-site options, their sanitizers and the Settings screen.
 *
 * Validation is split in two: the pure `normalize_*` helpers return `null` for
 * an invalid value and never touch the error stack, while the `sanitize_*`
 * callbacks register `add_settings_error()` and keep the previously saved
 * value. An empty string is a deliberate clear, not an error.
 */
final class Settings {

	private const OPTION_URL    = 'simmetric_chat_instance_url';
	private const OPTION_WIDGET = 'simmetric_chat_widget_id';
	private const GROUP         = 'simmetric_chat_settings';
	private const PAGE_SLUG     = 'simmetric-chat';

	/**
	 * Normalize an instance URL, or `null` when the value is invalid.
	 *
	 * Rules: HTTPS only (plain HTTP is tolerated for localhost/127.0.0.1 so a
	 * local install can be tried without mixed-content warnings), an empty
	 * string clears the option, a subdirectory path is kept, the trailing slash
	 * is stripped, the host is lowercased and a port survives only when given.
	 *
	 * @param mixed $value Raw option value.
	 * @return string|null Normalized URL, '' to clear, or null when invalid.
	 */
	public static function normalize_url( $value ): ?string {
		$value = trim( (string) $value );
		if ( '' === $value ) {
			return '';
		}

		$parts = wp_parse_url( $value );
		if ( ! is_array( $parts ) || empty( $parts['host'] ) ) {
			return null;
		}

		$scheme = isset( $parts['scheme'] ) ? strtolower( (string) $parts['scheme'] ) : '';
		if ( 'https' !== $scheme && 'http' !== $scheme ) {
			return null;
		}

		$host     = strtolower( (string) $parts['host'] );
		$is_local = in_array( $host, array( 'localhost', '127.0.0.1' ), true );
		if ( 'https' !== $scheme && ! $is_local ) {
			return null;
		}

		$path = isset( $parts['path'] ) ? rtrim( (string) $parts['path'], '/' ) : '';
		$port = isset( $parts['port'] ) ? ':' . (int) $parts['port'] : '';

		return $scheme . '://' . $host . $port . $path;
	}

	/**
	 * Normalize a widget ID, or `null` when the value is not a canonical UUID.
	 *
	 * @param mixed $value Raw option value.
	 * @return string|null Lowercased UUID, '' to clear, or null when invalid.
	 */
	public static function normalize_widget_id( $value ): ?string {
		$value = trim( (string) $value );
		if ( '' === $value ) {
			return '';
		}

		if ( ! preg_match( '/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i', $value ) ) {
			return null;
		}

		return strtolower( $value );
	}

	/**
	 * Sanitize callback for the instance URL option.
	 *
	 * @param mixed $value Submitted value.
	 * @return string Saved value on success, previous value on invalid input.
	 */
	public static function sanitize_url( $value ): string {
		$normalized = self::normalize_url( $value );
		if ( null === $normalized ) {
			add_settings_error(
				self::OPTION_URL,
				'simmetric_chat_invalid_url',
				__( 'Enter a valid HTTPS URL, for example https://chat.example.com. HTTP is allowed only for localhost.', 'simmetric-chat' )
			);
			return (string) get_option( self::OPTION_URL, '' );
		}

		return $normalized;
	}

	/**
	 * Sanitize callback for the widget ID option.
	 *
	 * @param mixed $value Submitted value.
	 * @return string Saved value on success, previous value on invalid input.
	 */
	public static function sanitize_widget_id( $value ): string {
		$normalized = self::normalize_widget_id( $value );
		if ( null === $normalized ) {
			add_settings_error(
				self::OPTION_WIDGET,
				'simmetric_chat_invalid_widget_id',
				__( 'Enter the widget ID as a UUID, for example 6f1c2f8e-4a4b-4c1d-9e2f-1a2b3c4d5e6f.', 'simmetric-chat' )
			);
			return (string) get_option( self::OPTION_WIDGET, '' );
		}

		return $normalized;
	}

	/**
	 * The saved instance URL, or '' when unset.
	 */
	public static function instance_url(): string {
		return (string) get_option( self::OPTION_URL, '' );
	}

	/**
	 * The saved widget ID, or '' when unset.
	 */
	public static function widget_id(): string {
		return (string) get_option( self::OPTION_WIDGET, '' );
	}

	/**
	 * True only when both options are present and valid.
	 */
	public static function is_configured(): bool {
		$url = self::normalize_url( self::instance_url() );
		$id  = self::normalize_widget_id( self::widget_id() );

		return null !== $url && '' !== $url && null !== $id && '' !== $id;
	}

	/**
	 * Register the Settings → Simmetric Chat page (D-02).
	 */
	public static function register_page(): void {
		add_options_page(
			__( 'Simmetric Chat', 'simmetric-chat' ),
			__( 'Simmetric Chat', 'simmetric-chat' ),
			'manage_options',
			self::PAGE_SLUG,
			array( self::class, 'render_page' )
		);
	}

	/**
	 * Register both options with their sanitize callbacks.
	 */
	public static function register_settings(): void {
		register_setting(
			self::GROUP,
			self::OPTION_URL,
			array(
				'type'              => 'string',
				'sanitize_callback' => array( self::class, 'sanitize_url' ),
				'default'           => '',
			)
		);

		register_setting(
			self::GROUP,
			self::OPTION_WIDGET,
			array(
				'type'              => 'string',
				'sanitize_callback' => array( self::class, 'sanitize_widget_id' ),
				'default'           => '',
			)
		);
	}

	/**
	 * Render the Settings screen.
	 */
	public static function render_page(): void {
		if ( ! current_user_can( 'manage_options' ) ) {
			return;
		}

		$url         = self::instance_url();
		$widget_id   = self::widget_id();
		$url_help    = 'simmetric-chat-instance-url-help';
		$widget_help = 'simmetric-chat-widget-id-help';
		?>
		<div class="wrap">
			<h1 class="wp-heading-inline"><?php echo esc_html( get_admin_page_title() ); ?></h1>
			<?php settings_errors(); ?>
			<p>
				<?php
				echo esc_html__(
					'Connect this site to your Simmetric Chat instance. The widget appears only on the pages that contain the block or the shortcode.',
					'simmetric-chat'
				);
				?>
			</p>
			<p><code>[simmetric_chat]</code></p>
			<?php if ( '' === $url || '' === $widget_id ) : ?>
				<p class="description">
					<?php esc_html_e( 'No widget configured yet. Add your instance URL and widget ID below.', 'simmetric-chat' ); ?>
				</p>
			<?php endif; ?>
			<form method="post" action="options.php">
				<?php settings_fields( self::GROUP ); ?>
				<table class="form-table" role="presentation">
					<tr>
						<th scope="row">
							<label for="simmetric-chat-instance-url"><?php esc_html_e( 'Instance URL', 'simmetric-chat' ); ?></label>
						</th>
						<td>
							<input
								id="simmetric-chat-instance-url"
								name="<?php echo esc_attr( self::OPTION_URL ); ?>"
								type="url"
								class="regular-text code"
								value="<?php echo esc_attr( $url ); ?>"
								placeholder="https://chat.example.com"
								required
								aria-describedby="<?php echo esc_attr( $url_help ); ?>"
							/>
							<p id="<?php echo esc_attr( $url_help ); ?>" class="description">
								<?php esc_html_e( 'HTTPS URL of your Simmetric Chat instance. HTTP is allowed only for localhost.', 'simmetric-chat' ); ?>
							</p>
						</td>
					</tr>
					<tr>
						<th scope="row">
							<label for="simmetric-chat-widget-id"><?php esc_html_e( 'Widget ID', 'simmetric-chat' ); ?></label>
						</th>
						<td>
							<input
								id="simmetric-chat-widget-id"
								name="<?php echo esc_attr( self::OPTION_WIDGET ); ?>"
								type="text"
								class="regular-text code"
								value="<?php echo esc_attr( $widget_id ); ?>"
								placeholder="6f1c2f8e-4a4b-4c1d-9e2f-1a2b3c4d5e6f"
								spellcheck="false"
								autocomplete="off"
								aria-describedby="<?php echo esc_attr( $widget_help ); ?>"
							/>
							<p id="<?php echo esc_attr( $widget_help ); ?>" class="description">
								<?php esc_html_e( 'The widget UUID from your Simmetric Chat dashboard.', 'simmetric-chat' ); ?>
							</p>
						</td>
					</tr>
				</table>
				<?php submit_button(); ?>
			</form>
		</div>
		<?php
	}
}
