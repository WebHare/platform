## Validation

### VS Code uses `moduleFileTypes` for YAML schemas
The WebHare VS Code extension now gets its YAML schema mappings from the `moduleFileTypes` in each module's
`moduledefinition.yml`, instead of from a list built into the extension. A module's own file types now get validation
and completion in VS Code without an update to the extension. This requires an updated extension. Older versions of
WebHare keep the mappings for the platform's own file types.
