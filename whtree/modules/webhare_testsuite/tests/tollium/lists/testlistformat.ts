/* Pins the text the list shows and how it sorts for every column type, with three sets of user settings.
   The screen is 'listformat' in mod::webhare_testsuite/screens/tests/lists.xml */

import * as test from "@webhare/test-frontend";
import * as tt from "@mod-webhare_testsuite/js/tolliumtest-wts";

type ShownRow = Record<string, string>;

/** The text shown per column (by column title) for each of the four rows, with the default user settings */
const defaultRows: ShownRow[] = [
  {
    Rowid: "<1>",
    Name: "apple",
    Inline: "plain bold",
    Choice: "Yes",
    Onoff: "On",
    Keyed: "three",
    Keyedinline: "first",
    Email: "zoe@example.net",
    URL: "https://www.webhare.dev/",
    Int: "5",
    Intempty: "5",
    Number: "Two",
    Int64: "9007199254740993",
    Float0: "3",
    Float2: "1234,57",
    Money0: "1234,5",
    Money2: "1234567,90",
    Date: "05-03-2024",
    Dateutc: "06-03-2024",
    Datetime: "05-03-2024 23:30",
    Datetimeutc: "06-03-2024 00:30:15",
    Datetimems: "05-03-2024 09:05:07.089",
    Time: "9:08",
    Timems: "9:08:07.006",
    Blobinfo: "report.pdf (2 kB)",
    Blobname: "report.pdf",
    Blobsize: "2 kB",
    Rtd: "First line …",
    Icons: "tollium:mailclient/mail_closed tollium:mailclient/mail_opened",
  },
  {
    Rowid: "<2>",
    Name: "Zebra",
    Inline: "Zed start",
    Choice: "No",
    Onoff: "Off",
    Keyed: "ten",
    Keyedinline: "second",
    Email: "Adam@example.net",
    URL: "https://example.net/",
    Int: "-17",
    Intempty: "",
    Number: "Ten",
    Int64: "9007199254740992",
    Float0: "-0",
    Float2: "-1,01",
    Money0: "-0,00001",
    Money2: "-1,01",
    Date: "",
    Dateutc: "15-07-2024",
    Datetime: "",
    Datetimeutc: "15-07-2024 00:30:15",
    Datetimems: "",
    Time: "0:00",
    Timems: "23:59:59.999",
    Blobinfo: "big.zip (2 MB)",
    Blobname: "Big.zip",
    Blobsize: "2 MB",
    Rtd: "Only line",
    Icons: "tollium:mailclient/mail_opened",
  },
  {
    Rowid: "<3>",
    Name: "Ärger",
    Inline: "simple",
    Choice: "Maybe",
    Onoff: "On",
    Keyed: "one",
    Keyedinline: "third",
    Email: "",
    URL: "",
    Int: "100",
    Intempty: "-3",
    Number: "One",
    Int64: "-5",
    Float0: "1000000",
    Float2: "0,13",
    Money0: "1000000",
    Money2: "0,99",
    Date: "31-12-1999",
    Dateutc: "01-01-2024",
    Datetime: "31-12-1999 00:00",
    Datetimeutc: "01-01-2024 00:00:00",
    Datetimems: "05-03-2024 09:05:07.000",
    Time: "23:59",
    Timems: "0:00:00.000",
    Blobinfo: "",
    Blobname: "",
    Blobsize: "1 kB",
    Rtd: "",
    Icons: "",
  },
  {
    Rowid: "<4>",
    Name: "éclair",
    Inline: "Plain only",
    Choice: "",
    Onoff: "Off",
    Keyed: "two",
    Keyedinline: "fourth",
    Email: "bob@example.net",
    URL: "http://b.example.net/",
    Int: "5",
    Intempty: "12",
    Number: "Two",
    Int64: "0",
    Float0: "1",
    Float2: "2,00",
    Money0: "0,5",
    Money2: "2,00",
    Date: "01-12-2024",
    Dateutc: "",
    Datetime: "",
    Datetimeutc: "",
    Datetimems: "",
    Time: "12:34",
    Timems: "12:34:56.789",
    Blobinfo: "tiny.txt (1 bytes)",
    Blobname: "alpha.txt",
    Blobsize: "3 MB",
    Rtd: "Another bold line …",
    Icons: "tollium:mailclient/mail_opened tollium:media/soundon",
  },
];

/** What the "nl" settings show differently: Dutch, Europe/Amsterdam, 1.234,5 and dates as 'N B Y' */
const nlRows: ShownRow[] = [
  {
    Money0: "1.234,5",
    Money2: "1.234.567,90",
    Date: "5 mrt 2024",
    Dateutc: "6 mrt 2024",
    Datetime: "5 mrt 2024 23:30",
    Datetimeutc: "6 mrt 2024 00:30:15",
    Datetimems: "5 mrt 2024 09:05:07.089",
  },
  {
    Dateutc: "15 jul 2024",
    Datetimeutc: "15 jul 2024 00:30:15",
  },
  {
    Money0: "1.000.000",
    Date: "31 dec 1999",
    Dateutc: "1 jan 2024",
    Datetime: "31 dec 1999 00:00",
    Datetimeutc: "1 jan 2024 00:00:00",
    Datetimems: "5 mrt 2024 09:05:07.000",
  },
  {
    Date: "1 dec 2024",
  },
];

/** What the "us" settings show differently: English, America/New_York, 1,234.5, dates as 'M/D/Y' and a 12 hour clock */
const usRows: ShownRow[] = [
  {
    Float2: "1234.57",
    Money0: "1,234.5",
    Money2: "1,234,567.90",
    Date: "03/05/2024",
    Dateutc: "03/05/2024",
    Datetime: "03/05/2024 11:30 pm",
    Datetimeutc: "03/05/2024 6:30:15 pm",
    Datetimems: "03/05/2024 9:05:07.089 am",
  },
  {
    Float2: "-1.01",
    Money0: "-0.00001",
    Money2: "-1.01",
    Dateutc: "07/14/2024",
    Datetimeutc: "07/14/2024 6:30:15 pm",
  },
  {
    Float2: "0.13",
    Money0: "1,000,000",
    Money2: "0.99",
    Date: "12/31/1999",
    Dateutc: "12/31/2023",
    Datetime: "12/31/1999 12:00 am",
    Datetimeutc: "12/31/2023 6:00:00 pm",
    Datetimems: "03/05/2024 9:05:07.000 am",
  },
  {
    Float2: "2.00",
    Money0: "0.5",
    Money2: "2.00",
    Date: "12/01/2024",
  },
];

/** The row numbers in the order shown after sorting ascending on a column. Rows that sort equal keep their original order */
const sortOrders: Record<string, string> = {
  Rowid: "1234",
  Name: "1342",
  Inline: "1432",
  Choice: "4321",
  Onoff: "2413",
  Keyed: "3412",
  Keyedinline: "3241",
  Email: "3241",
  URL: "3421",
  Int: "2143",
  Intempty: "3214",
  Number: "3142",
  Int64: "3421",
  Float0: "2413",
  Float2: "2341",
  Money0: "2413",
  Money2: "2341",
  Date: "2314",
  Dateutc: "4312",
  Datetime: "4312",
  Datetimeutc: "4312",
  Datetimems: "2314",
  Time: "2143",
  Timems: "3142",
  Blobinfo: "1234",
  Blobname: "1234",
  Blobsize: "1234",
  Rtd: "1234",
  Icons: "3241",
};

/** Get the text (or the icons) shown in every column, per row in the order shown */
function getShownRows(): ShownRow[] {
  const headers = test.qSA(tt.comp("list").node, ".listheader > span").map(node => node.textContent ?? "").filter(title => title);
  const rows = test.qSA(tt.comp("list").node, ".listrow").map(row => [...row.children].filter(node => node.matches("span")));
  return rows.filter(cells => cells.length).map(cells => {
    return Object.fromEntries(headers.map((title, idx) => {
      const icons = test.qSA(cells[idx], "img, canvas").map(icon => icon.dataset.toddimg?.split("|")[0]);
      return [title, icons.length ? icons.join(" ") : (cells[idx].textContent ?? "").replaceAll("\u00A0", " ")];
    }));
  });
}

/** Get the row numbers in the order shown */
function getShownOrder(): string {
  return getShownRows().map(row => row.Rowid.replace(/[<>]/g, "")).join("");
}

async function testSettings(params: string, expectRows: ShownRow[]) {
  await tt.loadWTSTestScreen("tests/lists.listformat" + params);
  await test.waitForUI();

  ////////////////////////////////////////////////////////////////
  // STORY: Every column shows its value formatted for the user
  test.eq(expectRows, getShownRows());

  ////////////////////////////////////////////////////////////////
  // STORY: Sorting on a column orders by the value, not by the text shown. A second click reverses the order
  for (const [column, order] of Object.entries(sortOrders)) {
    test.click(tt.comp("list").list.getHeader(new RegExp(`^${column}$`)));
    test.eq(order, getShownOrder(), `Sorting ascending on '${column}'`);
    test.click(tt.comp("list").list.getHeader(new RegExp(`^${column}$`)));
    test.eq([...order].reverse().join(""), getShownOrder(), `Sorting descending on '${column}'`);
  }
}

test.runTests([
  "Default user settings", () => testSettings("", defaultRows),

  "Dutch user settings", () => testSettings(",nl", defaultRows.map((row, idx) => ({ ...row, ...nlRows[idx] }))),

  "US user settings", () => testSettings(",us", defaultRows.map((row, idx) => ({ ...row, ...usRows[idx] }))),
]);
