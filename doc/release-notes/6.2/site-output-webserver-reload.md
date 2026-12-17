## WHFS

- `Site.setOutput` (`@webhare/whfs`) now reloads the webserver configuration when a site's output webserver or folder
  changes. Before, a new output location set through the API, or with `wh site update --field webRoot`, only took
  effect after the next unrelated webserver reconfiguration. No action is needed; code that called `applyConfiguration`
  for the `webserver` subsystem after `setOutput` can drop that call.
