## Breaking changes

### `wh publisher:findwidgets` removed
Use `wh whfs find-instances --count '<mask>' --kind widget` to count uses of widgets, the default output (or `--ids`)
instead of `--showuse`, and `--republish` to republish them. Unlike `findwidgets`, it skips objects in the recycle bin
and in the versions and drafts storage unless you add `--all`, and it only republishes the files directly in a found
folder, not its subfolders.

## Other new `wh` commands
- `wh whfs find-instances <type>` finds the files and folders using a WHFS type: objects of that type, objects with
  instance data of that type and objects embedding it (eg. a widget inside rich text). The type can also be a mask
  (eg. `'mymodule:*'`), optionally limited with `--kind file|folder|widget|instance`. `--where` filters on the instance
  data (`$`) and the object (`obj`) with a JavaScript expression, eg.
  `wh whfs find-instances platform:filetypes.form --where '$.maxsignups > 0'`, and `--count` shows per type how many
  objects use it. `--republish` schedules the found objects for republishing, and for widgets also the objects
  referring to them. See `wh whfs find-instances --help` for all options.
