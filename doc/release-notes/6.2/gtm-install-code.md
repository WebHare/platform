## Google Tag Manager

The `<gtm>` siteprofile plugin now uses Google's current Tag Manager install code: an async `gtm.js` script and a
`gtag('js', new Date())` call, instead of the old `(function(w,d,s,l,i){...})` loader. The `<noscript>` iframe at the
top of the body is no longer added, as Google's install code no longer has one. The plugin's `pixel` setting is
therefore ignored.

Sites that relied on the noscript iframe to track visitors without JavaScript need to add it themselves. Your GTM
container doesn't need any changes.
