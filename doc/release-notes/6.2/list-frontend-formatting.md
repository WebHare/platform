## Tollium

### Lists format and sort their values in the browser
A Tollium list used to format every cell on the server, and to send a sort key with it. Now the server sends the value
itself for integer, float, money, date, datetime, time, icon and icons columns and for file sizes, and the browser
formats it with the user's settings and sorts the rows on it. Lists show and sort these values as before, with two
exceptions:

- A cell with styled text (inline items with bold parts, links, etc.) is now sorted on its text. It used to be sorted on
  a key that put a cell starting with a styled part before all other cells.
- A date beyond the year 275760, other than `MAX_DATETIME`, is shown as an empty cell.

Code that looks at the data a list sends to the browser sees these values instead of formatted texts. This is mainly
relevant for tests that check the instructions grabbed from the test controller (`GrabInstructions`), or that call the
list's `Web_RenderRows`: eg. a time column now holds `780000` instead of `"0:13"`, and most columns no longer have a
sort cell.
