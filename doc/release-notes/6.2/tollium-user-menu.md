## Breaking changes

### Dashboard user and 'Log out' elements removed
The elements `#dashboard-user`, `#dashboard-user-name` and `#dashboard-logout` at the bottom left of the start menu have
been removed (see 'User menu top right' below). Frontend tests that use them need to be updated: use
`waitForUserDisplayName()` to get the logged in user's name and `runUserMenuItem("personalsettings")` to open the
personal settings, both from `@mod-tollium/js/testframework`. `runTolliumLogout()` still works.

## Tollium

### User menu top right
The user's name and the 'Log out' link at the bottom left of the start menu have been replaced by an avatar at the
top right of the application tabs, visible in every application. Clicking it opens a menu with the user's name (and
login), 'Personal settings' and 'Log out'. A user without a name or login is shown by their email address.

When the backend is opened as another user, the avatar shows two people instead of one, on a red background. The
'Opened as' text has moved from the application tabs to the top of the menu, so the server name or logo is now shown
there as well.
