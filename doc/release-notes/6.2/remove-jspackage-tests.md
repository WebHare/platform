## Breaking changes

### `wh testcontainer --jspackage` and `wh devkit:testjspackage` removed
You can no longer run the tests of a plain npm package (one that isn't a WebHare module) with
`wh testcontainer --jspackage` or `wh devkit:testjspackage`. CI configurations that include
`https://build.webhare.dev/ci/gitlab-test-jspackage.yaml` will fail, whatever WebHare version they test against, as
the CI scripts on build.webhare.dev follow the main branch. Turn the package into a module, or add its tests to a
module that uses it, and test that module with `wh testcontainer -m <module>`.
