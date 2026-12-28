## Breaking changes

### HareScript data nested deeper than 1024 levels can't be marshalled
Sending or storing HareScript values (eg. through IPC links, jobs, events and remoting) now fails with an error if the
value is nested deeper than 1024 levels. Every array and every record counts as a level, so in a tree of records with a
record array of children each node takes two levels. Split up such data, or encode it as JSON or a flat list.
