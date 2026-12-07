/**
 * Simmetric Chat admin helpers.
 *
 * Hand-written vanilla JS: no build step, no imports, same discipline as the
 * widget loader — delegate on `document`, read DOM values defensively and never
 * interpolate DOM input into HTML. The only network call this file can make is
 * to the site's own `admin-ajax.php`; it never contacts the Simmetric instance.
 */
( function () {
	'use strict';

	var config = window.SimmetricChatAdmin || {};
	var strings = config.strings || {};
	var COPY = strings.Copy || 'Copy';
	var COPIED = strings.Copied || 'Copied';
	var COPY_FAILED = strings.copyFailed || 'Copy failed. Select the origin and copy it manually.';

	function liveRegion() {
		return document.getElementById( 'simmetric-chat-copy-status' );
	}

	function announce( message ) {
		var region = liveRegion();
		if ( region ) {
			region.textContent = message;
		}
	}

	function selectInput( input ) {
		if ( ! input ) {
			return;
		}
		input.focus();
		input.select();
		if ( typeof input.setSelectionRange === 'function' ) {
			try {
				input.setSelectionRange( 0, input.value.length );
			} catch ( error ) {
				/* read-only inputs may refuse selection in some browsers */
			}
		}
	}

	function markCopied( button ) {
		var original = button.getAttribute( 'data-label' ) || COPY;
		button.textContent = COPIED;
		window.setTimeout( function () {
			button.textContent = original;
		}, 2000 );
	}

	function handleCopy( button ) {
		var targetId = button.getAttribute( 'data-copy-target' );
		var input = targetId ? document.getElementById( targetId ) : null;
		var value = input ? input.value : '';

		if ( ! value || ! navigator.clipboard || typeof navigator.clipboard.writeText !== 'function' ) {
			selectInput( input );
			announce( COPY_FAILED );
			return;
		}

		navigator.clipboard.writeText( value ).then(
			function () {
				markCopied( button );
				announce( COPIED );
			},
			function () {
				selectInput( input );
				announce( COPY_FAILED );
			}
		);
	}

	function dismissNotice( notice ) {
		if ( ! config.ajaxUrl || ! config.nonce ) {
			return;
		}

		if ( notice.parentNode ) {
			notice.parentNode.removeChild( notice );
		}

		var body = new URLSearchParams( {
			action: 'simmetric_chat_dismiss_notice',
			nonce: config.nonce,
			state: config.noticeState || '',
		} );

		fetch( config.ajaxUrl, {
			method: 'POST',
			credentials: 'same-origin',
			body: body,
		} ).catch( function () {
			/* the notice is already hidden; a failed write only loses the dismissal */
		} );
	}

	document.addEventListener( 'click', function ( event ) {
		var target = event.target;
		if ( ! target || typeof target.closest !== 'function' ) {
			return;
		}

		var dismiss = target.closest( '.notice-dismiss' );
		if ( dismiss ) {
			var notice = dismiss.closest( '#simmetric-chat-notice' );
			if ( notice ) {
				event.preventDefault();
				dismissNotice( notice );
				return;
			}
		}

		var copyButton = target.closest( '[data-copy-target]' );
		if ( copyButton ) {
			event.preventDefault();
			handleCopy( copyButton );
			return;
		}

		var input = target.closest( 'input[readonly][data-origin-row]' );
		if ( input ) {
			selectInput( input );
		}
	} );
} )();
