## Breaking changes

### `GetWebdavOpenInfo` is removed from the admin web service
`/wh_services/system/admin/` no longer offers `GetWebdavOpenInfo`. It automatically set up an app password for WebDAV,
and we don't want a route that does that. It was built for WebHare Connect, which was removed in 2022.

`wh dev:mount` in older versions of the `dev` module also used this call and stops working: update the `dev` module. The
new version asks for your username and an app password. You can create one with scope `system:webdav` under 'Create
passwords for apps and devices' in your personal settings.

`GetWebdavOpenInfo` also stored a readable copy of the app password in the registry of the user. The upgrade deletes these
copies. The app passwords themselves, named 'WebHare Connect', keep working. If you don't need them, delete them in your
personal settings.
