=== Simmetric Chat ===
Contributors: simmetric
Tags: chat, chatbot, widget, ai, assistant
Requires at least: 6.4
Tested up to: 7.1
Requires PHP: 8.1
Stable tag: 1.0.0
License: GPLv2 or later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

Embed the Simmetric Chat assistant widget on your WordPress site.

== Description ==

Simmetric Chat adds your self-hosted Simmetric Chat assistant widget to a WordPress site. The plugin is a thin, stateless embedder: it does not contain the widget or the server, does not make server-side calls, and stores no credentials.

Use the Settings → Simmetric Chat screen to save your instance URL and the widget ID. Then insert the "Simmetric Chat" block or the [simmetric_chat] shortcode on the pages where the widget should appear.

Features:

* A dynamic Gutenberg block and a shortcode that share one renderer and produce the same markup.
* The widget loads only on pages that contain the block or the shortcode.
* The plugin calculates this site's origin (including the www/apex variant and reverse-proxy headers) so you can paste it into the widget's allowed origins.
* A dismissible notice when the widget is not configured yet.
* No tracking, no update checker, and no calls to the instance from the server.

== Installation ==

1. Upload the `simmetric-chat` folder to `/wp-content/plugins/`, or install the zip through Plugins → Add New → Upload Plugin.
2. Activate the plugin through the Plugins screen.
3. Open Settings → Simmetric Chat and enter your instance URL and widget ID.
4. Copy the shown site origin and add it to the widget's allowed origins in your Simmetric Chat instance.
5. Insert the Simmetric Chat block or the `[simmetric_chat]` shortcode on a page.

== Frequently Asked Questions ==

= Where do I find the widget ID? =

Open your Simmetric Chat instance, edit the widget, and copy its ID. The plugin settings screen links directly to the widget's allowed origins once both fields are saved.

= Does the plugin send data to Simmetric? =

No. The plugin only stores your instance URL and widget ID in the WordPress options. The widget loader is requested by the visitor's browser from your instance; nothing is sent from the WordPress server.

= Can I show the widget on every page? =

The widget is embedded per page by the block or the shortcode. There is no site-wide toggle.

= Does it work on multisite? =

Yes. Settings are stored per site, so each site in the network has its own instance URL and widget ID.

== Changelog ==

= 1.0.0 =

* Initial release.

== Upgrade Notice ==

= 1.0.0 =

Initial release.
