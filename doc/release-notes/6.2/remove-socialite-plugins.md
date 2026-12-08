## Breaking changes

### Socialite `analytics`, `googleanalytics`, `gtm` and `seotab` siteprofile plugins removed
The deprecated `analytics`, `googleanalytics`, `gtm` and `seotab` plugins in the `http://www.webhare.net/xmlns/socialite`
namespace have been removed. A siteprofile that still uses one of them reports an "Unrecognized or unsupported node"
error, and the rest of the siteprofile still applies: sites keep publishing, but without what the plugin did. Search
your siteprofiles for these nodes before upgrading. Code that looks one of them up with
`GetPlugin("http://www.webhare.net/xmlns/socialite", ...)` no longer finds it.

- `<socialite:gtm>`: remove the `socialite` namespace and use the built-in `<gtm>` plugin, which takes the same
  settings. Look it up with `GetPlugin("http://www.webhare.net/xmlns/publisher/siteprofile", "gtm")`.
- `<socialite:analytics type="tagmanager" code="GTM-XXXX" />`: replace it with `<gtm account="GTM-XXXX" />`, and
  replace `DatalayerPush` calls on the old plugin with calls on the `gtm` plugin.
- `<socialite:googleanalytics>`, and `<socialite:analytics>` with type `analytics` or `universal`: these added Google
  Universal Analytics, which Google no longer processes. Remove the node and use `<googleanalytics4>` or `<gtm>` if the
  site still needs analytics.
- `<socialite:seotab>`: use `<baseproperties seotab="true" />` instead. This shows the built-in SEO settings (no-index,
  no-follow, no-archive and, for files, a canonical URL) on the properties' "Advanced" tab, which needs the
  `publisher:advanced` right, and are stored in the `platform:web.config` type.

The `http://www.webhare.net/xmlns/socialite/seotab` type that stored the old SEO tab's settings has been removed as
well. Code that reads or writes it, or a siteprofile that refers to it (eg. with `<extendproperties>`), must switch to
`platform:web.config`. The settings entered in the old tab are not migrated, but they are not deleted either: the type
is now an orphan. To copy its `noindex`, `nofollow`, `noarchive` and `canonical` values to `platform:web.config`, open
it with `OpenWHFSType("http://www.webhare.net/xmlns/socialite/seotab", [ openorphans := TRUE ])` and read the values
with `[ orphans := TRUE ]` passed to `GetInstanceData` or `Enrich`.

The `opengraph` plugin in the socialite namespace is not affected.
