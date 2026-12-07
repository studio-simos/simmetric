// Simmetric Chat block editor script.
//
// Hand-written, build-free: no imports, no JSX, no bundler. The `wp.*` globals
// are provided by the WordPress host, and `index.asset.php` next to this file
// declares the dependencies (required on WordPress 6.4). The block is dynamic:
// this script only renders a static Placeholder in the editor and never loads
// the widget or makes a cross-origin request to the instance (D-03).
( function ( wp ) {
	var el = wp.element.createElement;
	var __ = wp.i18n.__;
	var blockEditor = wp.blockEditor;
	var components = wp.components;

	function Edit() {
		var configured = !! ( window.SimmetricChatAdmin && window.SimmetricChatAdmin.configured );
		var props = blockEditor.useBlockProps();

		return el(
			'div',
			props,
			el(
				components.Placeholder,
				{
					icon: 'format-chat',
					label: __( 'Simmetric Chat widget', 'simmetric-chat' ),
					instructions: configured
						? __( 'The widget is configured and will appear on the published page.', 'simmetric-chat' )
						: __( 'The widget is not configured yet. Add your instance URL and widget ID in the plugin settings.', 'simmetric-chat' ),
				},
				configured
					? el( 'p', null, __( 'The widget does not load in the editor.', 'simmetric-chat' ) )
					: el(
						'a',
						{ href: 'options-general.php?page=simmetric-chat' },
						__( 'Open settings', 'simmetric-chat' )
					)
			)
		);
	}

	wp.blocks.registerBlockType( 'simmetric-chat/widget', {
		edit: Edit,
		save: function () {
			return null;
		},
	} );
} )( window.wp );
