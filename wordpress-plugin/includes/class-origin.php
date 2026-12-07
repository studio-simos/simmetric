<?php
/**
 * Normalized site origin and its www/apex alternate.
 *
 * @package SimmetricChat
 */

namespace SimmetricChat;

defined( 'ABSPATH' ) || exit;

/**
 * Computes the origin the browser sends as `Referer` for this site.
 *
 * The value must equal `new URL(value).origin` (scheme://host[:port]) exactly:
 * the widget allowlist compares entries verbatim after trim, so any difference
 * (a path, an explicit default port, mixed case) denies every embed. The
 * forwarded headers are display-only: they correct the string shown to an
 * authenticated admin and never feed a redirect, an authentication decision or
 * public markup.
 *
 * Reference examples (also exercised by the manual harness, D-14):
 *
 * | home_url()                    | forwarded proto/host         | origin                        | alternate                   |
 * |-------------------------------|------------------------------|-------------------------------|-----------------------------|
 * | https://example.com/sub/      | —                            | https://example.com           | https://www.example.com     |
 * | https://example.com/          | https / www.example.com:8443 | https://www.example.com:8443  | https://example.com:8443    |
 * | http://localhost:8080/        | —                            | http://localhost:8080         | null                        |
 */
final class Origin {

	/**
	 * Compute the origin, its www/apex alternate and whether a proxy was used.
	 *
	 * @return array{origin: string, alternate: ?string, proxy: bool}
	 */
	public static function compute(): array {
		$parts  = wp_parse_url( home_url( '/' ) );
		$scheme = isset( $parts['scheme'] ) ? strtolower( (string) $parts['scheme'] ) : 'http';
		$host   = isset( $parts['host'] ) ? strtolower( (string) $parts['host'] ) : '';
		$port   = isset( $parts['port'] ) ? (int) $parts['port'] : null;
		$proxy  = false;

		$forwarded_proto = self::forwarded_token( 'HTTP_X_FORWARDED_PROTO' );
		if ( 'http' === $forwarded_proto || 'https' === $forwarded_proto ) {
			$scheme = $forwarded_proto;
			$proxy  = true;
		}

		$forwarded_host = self::forwarded_token( 'HTTP_X_FORWARDED_HOST' );
		if ( '' !== $forwarded_host && preg_match( '/^[a-z0-9.\-]+(:\d{1,5})?$/', $forwarded_host ) ) {
			$forwarded_parts = wp_parse_url( 'http://' . $forwarded_host );
			if ( is_array( $forwarded_parts ) && ! empty( $forwarded_parts['host'] ) ) {
				$host  = strtolower( (string) $forwarded_parts['host'] );
				$port  = isset( $forwarded_parts['port'] ) ? (int) $forwarded_parts['port'] : null;
				$proxy = true;
			}
		}

		return array(
			'origin'    => self::join( $scheme, $host, $port ),
			'alternate' => self::alternate( $host, $scheme, $port ),
			'proxy'     => $proxy,
		);
	}

	/**
	 * Read the first token of a comma-separated forwarded header.
	 *
	 * Only used to correct the string displayed to an authenticated admin. The
	 * input is unslashed and sanitized like any other request value; the caller
	 * still restricts a protocol to http/https and validates the host shape.
	 *
	 * @param string $key Server superglobal key.
	 */
	private static function forwarded_token( string $key ): string {
		if ( ! isset( $_SERVER[ $key ] ) ) {
			return '';
		}

		$value  = sanitize_text_field( wp_unslash( (string) $_SERVER[ $key ] ) );
		$pieces = explode( ',', $value );

		return strtolower( trim( $pieces[0] ) );
	}

	/**
	 * Join a scheme, host and optional port, omitting the default port.
	 *
	 * The default port depends on the scheme: 443 for https, 80 for http. The
	 * path is never part of an origin.
	 *
	 * @param string   $scheme Lowercase scheme.
	 * @param string   $host   Lowercase host.
	 * @param int|null $port   Explicit port, or null.
	 */
	private static function join( string $scheme, string $host, ?int $port ): string {
		$is_default = null !== $port
			&& ( ( 'https' === $scheme && 443 === $port ) || ( 'http' === $scheme && 80 === $port ) );
		$suffix     = ( null !== $port && ! $is_default ) ? ':' . $port : '';

		return $scheme . '://' . $host . $suffix;
	}

	/**
	 * The other www/apex variant, or null when the host has none.
	 *
	 * No variant exists for `localhost`, an IP literal or a host without a dot.
	 * The alternate keeps the same scheme and the same port as the origin.
	 *
	 * @param string   $host   Lowercase host.
	 * @param string   $scheme Lowercase scheme.
	 * @param int|null $port   Explicit port, or null.
	 */
	private static function alternate( string $host, string $scheme, ?int $port ): ?string {
		if ( '' === $host || 'localhost' === $host || false !== filter_var( $host, FILTER_VALIDATE_IP ) || false === strpos( $host, '.' ) ) {
			return null;
		}

		$alternate = ( 0 === strpos( $host, 'www.' ) ) ? substr( $host, 4 ) : 'www.' . $host;

		return self::join( $scheme, $alternate, $port );
	}
}
