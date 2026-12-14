## Breaking changes

### WHFS API returns children in pages
`GET /whfs/object?children=true` in the WebHare API now returns at most 1000 children per request. If a folder has more
children, the response contains a `nextToken`: pass it as the `nextToken` parameter (together with `children=true`) to
get the next page. Use `pageSize` to request smaller pages. This works like `nextToken` in the WRD query API. Clients
that list folders with more than 1000 children need to follow `nextToken` to see all of them. A page may hold fewer
children than `pageSize`, so keep going until a response has no `nextToken`.
