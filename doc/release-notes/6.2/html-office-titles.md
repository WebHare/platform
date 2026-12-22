## Breaking changes

### HTML and Office files no longer get a title from their contents
When you created an HTML or Office (`.docx`, `.xlsx`, `.pptx`) file in the WHFS from HareScript without a title, eg. by
uploading it in the Publisher, WebHare took the title from the HTML `<title>` or the Office document properties. It no
longer does this: the title of such a file stays empty. Existing files keep their titles, and PDF files still get a
title from their metadata.

If your code calls `CreateFile` without a `name` and relied on the title in the file to generate one, it now fails with
`Missing cell 'name' for new object and no title was set`. Pass a `name` or `title` yourself.

Features that skip files without a title no longer show a newly uploaded HTML file until you give it a title, eg. the
mail templates found through `sources` in a siteprofile's `mailTemplates`, or a site's navigation.
