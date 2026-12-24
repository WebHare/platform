import * as test from "@mod-webhare_testsuite/js/wts-backend";
import * as whdb from "@webhare/whdb";
import { createWRDTestSchema, getExtendedWRDSchema, getMetaWritableWRDSchema } from "@mod-webhare_testsuite/js/wrd/testhelpers";
import { ResourceDescriptor } from "@webhare/services";
import { wrdSettingId } from "@webhare/services/src/symbols";
import { fenceEvents } from "@webhare/services/src/backendevents";
import bridge from "@mod-system/js/internal/whmanager/bridge";
import { getPaymentPrivateData, makePaymentProviderValueFromEntitySetting, makePaymentValueFromEntitySetting } from "@webhare/wrd/src/paymentstore";
import type { IsRequired, WRDAttr, WRDAttributeTypeId, WRDTypeBaseSettingsModern } from "@webhare/wrd/src/types";
import { Money, pick, regExpFromWildcards } from "@webhare/std";
import { getDateRangeIndexBounds } from "@webhare/wrd/src/accessors-datetimes";
import { dateToParts } from "@webhare/hscompat/src/datetime";

async function testSettingReuse() {
  function assertHasSettingIds<T extends object>(obj: T[]): asserts obj is Array<T & { [wrdSettingId]: number }> {
  }

  const schema = await getExtendedWRDSchema();

  const goldfish = await ResourceDescriptor.fromResource("mod::system/web/tests/goudvis.png");

  await whdb.beginWork();
  const unit_id = await schema.insert("whuserUnit", { wrdTitle: "Root unit", wrdTag: "" });
  const basePerson = { whuserUnit: unit_id, wrdauthAccountStatus: { status: "active" } } as const;
  const newPerson = await schema.insert("wrdPerson", { ...basePerson, wrdContactEmail: "testWrdTsapi@beta.webhare.net" });
  test.assert(newPerson);

  const orgArray = [
    {
      testInt: 1,
      testImage: new ResourceDescriptor(goldfish.resource, { mediaType: "image/png" }),
    }, {
      testInt: 2,
      testImage: new ResourceDescriptor(goldfish.resource, { mediaType: "image/png" }),
    }, {
      testInt: 3,
      testImage: new ResourceDescriptor(goldfish.resource, { mediaType: "image/png" }),
    }
  ];
  await schema.update("wrdPerson", newPerson, {
    wrdCreated: new Date,
    wrdClosed: null,
    testArray: orgArray
  });
  const writtenArray = await schema.getFields("wrdPerson", newPerson, "testArray");
  assertHasSettingIds(writtenArray);
  test.assert(writtenArray[0][wrdSettingId]);
  test.assert(writtenArray[0].testImage!.dbLoc!.id);

  await schema.update("wrdPerson", newPerson, {
    testArray: [writtenArray[2], writtenArray[1], writtenArray[0]]
  });
  const reorderedArray = await schema.getFields("wrdPerson", newPerson, "testArray");
  assertHasSettingIds(reorderedArray);
  test.eq(writtenArray[0][wrdSettingId], reorderedArray[2][wrdSettingId]);
  test.eq(writtenArray[1][wrdSettingId], reorderedArray[1][wrdSettingId]);
  test.eq(writtenArray[2][wrdSettingId], reorderedArray[0][wrdSettingId]);
  test.eq(writtenArray[0].testImage!.dbLoc!.id, reorderedArray[2].testImage!.dbLoc!.id);
  test.eq(writtenArray[1].testImage!.dbLoc!.id, reorderedArray[1].testImage!.dbLoc!.id);
  test.eq(writtenArray[2].testImage!.dbLoc!.id, reorderedArray[0].testImage!.dbLoc!.id);

  // map and spread to remove the id hint. Should not change ids because of sorting of current settings on ordering
  await schema.update("wrdPerson", newPerson, {
    testArray: reorderedArray.map(elt => ({ ...elt }))
  });

  const rewrittenArray = await schema.getFields("wrdPerson", newPerson, "testArray");
  assertHasSettingIds(rewrittenArray);
  test.eq(reorderedArray.map(e => e[wrdSettingId]), rewrittenArray.map(e => e[wrdSettingId]));
  test.eq(reorderedArray.map(e => e.testImage!.dbLoc!.id), rewrittenArray.map(e => e.testImage!.dbLoc!.id));

  // slice a little to see if all old items are removed correctly
  await schema.update("wrdPerson", newPerson, {
    testArray: [reorderedArray[1]]
  });

  const slicedArray = await schema.getFields("wrdPerson", newPerson, "testArray");
  assertHasSettingIds(slicedArray);
  test.eq([reorderedArray[1][wrdSettingId]], slicedArray.map(e => e[wrdSettingId]));
  test.eq([reorderedArray[1].testImage!.dbLoc!.id], slicedArray.map(e => e.testImage!.dbLoc!.id));

  // When inserting a new element at position 0, the array was written back incorrectly as settingId re-use confused the updater
  const newArray = [{ testInt: 4, testImage: new ResourceDescriptor(goldfish.resource, { mediaType: "image/png" }) }, ...slicedArray];
  await schema.update("wrdPerson", newPerson, {
    testArray: newArray
  });

  const splicedArray = await schema.getFields("wrdPerson", newPerson, "testArray");
  assertHasSettingIds(splicedArray);
  test.eqPartial([{ testInt: 4 }, { testInt: 2 }], splicedArray);

  await schema.update("wrdPerson", newPerson, { testArray: [...splicedArray, ...splicedArray] });
  test.eqPartial([{ testInt: 4 }, { testInt: 2 }, { testInt: 4 }, { testInt: 2 }], (await schema.getFields("wrdPerson", newPerson, "testArray")));

  await whdb.commitWork();

  // STORY: same array update should not trigger change event
  {
    await fenceEvents();
    const eventMasks = regExpFromWildcards(await schema.getEventMasks("wrdPerson"));
    let gotEvent = false;
    const r = bridge.on("event", (evt) => { if (eventMasks.test(evt.name)) gotEvent = true; });
    await whdb.beginWork();
    const data = await schema.getFields("wrdPerson", newPerson, "testArray");
    await schema.update("wrdPerson", newPerson, { testArray: data });
    await whdb.commitWork();
    await fenceEvents();
    bridge.off(r);
    test.assert(!gotEvent, "Should not have gotten an event for a same-value update");
  }
}

async function testPaymentTypes() {
  type MySchema = {
    testPaymentProvider: {
      data: IsRequired<WRDAttr<typeof WRDAttributeTypeId.PaymentProvider>>;
    } & WRDTypeBaseSettingsModern;
    testPayment: {
      payment: IsRequired<WRDAttr<typeof WRDAttributeTypeId.Payment>>;
    } & WRDTypeBaseSettingsModern;
  };

  await whdb.beginWork();
  const wrdschema = await getMetaWritableWRDSchema<MySchema>();
  const wrdProviderType = await wrdschema.createType("testPaymentProvider", { metaType: "domain" });
  await wrdProviderType.createAttribute("data", { attributeType: "paymentProvider", isRequired: true });
  const wrdPaymentType = await wrdschema.createType("testPayment", { metaType: "domain" });
  await wrdPaymentType.createAttribute("payment", { attributeType: "payment", isRequired: true, domain: wrdProviderType.tag });
  await whdb.commitWork();

  const paymentProvider = makePaymentProviderValueFromEntitySetting({ type: "X", x: "1" });

  await whdb.beginWork();
  const paymentProviderId = await wrdschema.insert("testPaymentProvider", { data: paymentProvider });
  const providerFields = await wrdschema.getFields("testPaymentProvider", paymentProviderId, ["data"]);
  test.eq(paymentProvider.__paymentData, providerFields.data.__paymentData);

  // export and import the exported version, see if the data is still the same
  const providerFieldsExport = await wrdschema.getFields("testPaymentProvider", paymentProviderId, ["data"], { export: true });
  await wrdschema.update("testPaymentProvider", paymentProviderId, { data: providerFieldsExport.data });
  const providerFields2 = await wrdschema.getFields("testPaymentProvider", paymentProviderId, ["data"]);
  test.eq(paymentProvider.__paymentData, providerFields2.data.__paymentData);

  await whdb.commitWork();

  const paymentData = {
    a: new Money("13.44"),
    d: new Date(Date.parse("2024-06-05T12:34:56Z")),
    h: "h",
    m: {
      paymeta: "paymeta"
    },
    o: "o",
    p: "p",
    s: "approved",
    u: "u",
  };
  const payment = makePaymentValueFromEntitySetting([{ setting: paymentProviderId, data: paymentData }]);

  await whdb.beginWork();
  const paymentId = await wrdschema.insert("testPayment", {
    payment,
  });
  const paymentFields = await wrdschema.getFields("testPayment", paymentId, ["payment"]);
  test.eq(payment[getPaymentPrivateData](), paymentFields.payment[getPaymentPrivateData]());

  // export and import the exported version, see if the data is still the same
  const paymentFieldsExport = await wrdschema.getFields("testPayment", paymentId, ["payment"], { export: true });
  await wrdschema.update("testPayment", paymentId, { payment: paymentFieldsExport.payment });
  const paymentFields2 = await wrdschema.getFields("testPayment", paymentId, ["payment"]);
  test.eq(payment[getPaymentPrivateData](), paymentFields2.payment[getPaymentPrivateData]());

  await whdb.commitWork();

  ////////////////////////////////////////////////////////////////
  // STORY: sync compares payment providers and payments by their export: the exported form is unchanged, other data is a change
  await whdb.beginWork();
  const syncProvider = (data: typeof paymentProvider | typeof providerFieldsExport.data) => wrdschema.modify("testPaymentProvider").sync("wrdTag", [{ wrdTag: "SYNCPROVIDER", data }]);
  const syncedProviderId = (await syncProvider(paymentProvider)).created[0];
  test.assert(syncedProviderId);
  test.eq({ updated: [], matched: [syncedProviderId] }, pick(await syncProvider(providerFieldsExport.data), ["updated", "matched"]));
  test.eq({ updated: [syncedProviderId], matched: [] }, pick(await syncProvider(makePaymentProviderValueFromEntitySetting({ type: "X", x: "2" })), ["updated", "matched"]));

  const syncPayment = (value: typeof payment | typeof paymentFieldsExport.payment) => wrdschema.modify("testPayment").sync("wrdTag", [{ wrdTag: "SYNCPAYMENT", payment: value }]);
  const syncedPaymentId = (await syncPayment(payment)).created[0];
  test.assert(syncedPaymentId);
  test.eq({ updated: [], matched: [syncedPaymentId] }, pick(await syncPayment(paymentFieldsExport.payment), ["updated", "matched"]));
  const changedPayment = makePaymentValueFromEntitySetting([{ setting: paymentProviderId, data: { ...paymentData, a: new Money("13.45") } }]);
  test.eq({ updated: [syncedPaymentId], matched: [] }, pick(await syncPayment(changedPayment), ["updated", "matched"]));
  await whdb.rollbackWork();
}


async function testDateRangeFilters() {
  /* Filters with both a lower and an upper bound on a date(time) attribute look up the range in the index on the stored
     text '<days>[,<msecs>]', which only sorts right between day counts with the same number of digits */
  const schema = await getExtendedWRDSchema();

  // The bounds for the index: the first day and the day after the last one. 2027-01-19 is day 740000
  test.eq(740000, dateToParts(new Date("2027-01-19T00:00:00Z")).days);
  test.eq({ first: "739999", limit: "740001" }, getDateRangeIndexBounds(new Date("2027-01-18T23:00:00Z"), new Date("2027-01-19T23:00:00Z")));
  test.eq({ first: "739999", limit: "740000" }, getDateRangeIndexBounds(Temporal.Instant.from("2027-01-18T00:00:00Z"), Temporal.Instant.from("2027-01-18T23:59:59.999Z")));
  test.eq({ first: "739999", limit: "740001" }, getDateRangeIndexBounds(Temporal.PlainDate.from("2027-01-18"), Temporal.PlainDate.from("2027-01-19")));
  test.eq(null, getDateRangeIndexBounds(new Date("2027-01-19T00:00:00Z"), new Date("2027-01-18T00:00:00Z")), "Empty range");
  test.eq(null, getDateRangeIndexBounds(new Date("0200-01-01T00:00:00Z"), new Date("2027-01-18T00:00:00Z")), "Lower bound has 5 digits");
  test.eq(null, getDateRangeIndexBounds(new Date("2027-01-18T00:00:00Z"), new Date("9999-12-31T00:00:00Z")), "Upper bound has 7 digits");
  const earliestDate = Temporal.PlainDate.from("-271821-04-19"); // midnight UTC on this date is not a valid Instant
  test.eq(null, getDateRangeIndexBounds(earliestDate, Temporal.PlainDate.from("2027-01-18")), "Lower bound is the earliest PlainDate");

  await whdb.beginWork();
  const unit = await schema.insert("whuserUnit", { wrdTitle: "Date range unit", wrdTag: "" });
  // Values around the changes of the last digits of the day count, and day counts with 5 and 7 digits. null: no value
  const values = [null, "0200-06-01", "2026-10-09", "2026-10-10", "2026-10-11", "2027-01-17", "2027-01-18", "2027-01-19", "2027-01-20", "9999-12-31"];
  const persons = new Map<number, { testDate: Temporal.PlainDate | null; testDatetime: Temporal.Instant | null }>;
  for (const [idx, value] of values.entries()) {
    const fields = {
      testDate: value ? Temporal.PlainDate.from(value) : null,
      testDatetime: value ? Temporal.Instant.from(`${value}T12:00:00Z`) : null
    };
    persons.set(await schema.insert("wrdPerson", { whuserUnit: unit, wrdauthAccountStatus: { status: "active" }, wrdContactEmail: `daterange${idx}@beta.webhare.net`, ...fields }), fields);
  }

  const ranges = [
    ["2026-10-10", "2026-10-11"], //739899 - 739900: the last 2 digits change
    ["2027-01-18", "2027-01-19"], //739999 - 740000: the last 4 digits change
    ["2027-01-19", "2027-01-19"], //one day
    ["2026-01-01", "2027-12-31"],
    ["2027-01-20", "2027-01-17"], //empty: lower bound above the upper bound
    ["0200-01-01", "2027-01-18"], //5 digits - 6 digits, can't use the index
    ["2027-01-18", "9999-12-31"], //6 digits - 7 digits, can't use the index
    ["2030-01-01", "2030-12-31"], //no matches
  ];
  const personIds = [...persons.keys()];
  const sorted = (ids: number[]) => ids.toSorted((a, b) => a - b);

  for (const [from, until] of ranges) {
    // Dates
    const fromDate = Temporal.PlainDate.from(from), untilDate = Temporal.PlainDate.from(until);
    const inDateRange = (lower: ">=" | ">", upper: "<=" | "<") => sorted(personIds.filter(id => {
      const value = persons.get(id)!.testDate;
      const cmpLower = value ? Temporal.PlainDate.compare(value, fromDate) : -1, cmpUpper = value ? Temporal.PlainDate.compare(value, untilDate) : 1;
      return value && (lower === ">=" ? cmpLower >= 0 : cmpLower > 0) && (upper === "<=" ? cmpUpper <= 0 : cmpUpper < 0);
    }));
    for (const lower of [">=", ">"] as const)
      for (const upper of ["<=", "<"] as const) {
        test.eq(inDateRange(lower, upper), sorted(await schema.query("wrdPerson").where("wrdId", "in", personIds).where("testDate", lower, fromDate).where("testDate", upper, untilDate).select("wrdId").execute()), `testDate ${lower} ${from} ${upper} ${until}`);
        // The order of the filters doesn't matter
        test.eq(inDateRange(lower, upper), sorted(await schema.query("wrdPerson").where("testDate", upper, untilDate).where("wrdId", "in", personIds).where("testDate", lower, fromDate).select("wrdId").execute()), `testDate ${upper} ${until} ${lower} ${from}`);
      }

    // Datetimes: all values are at 12:00, so bounds at 12:00 test the exact comparison within a day
    for (const time of ["00:00:00Z", "12:00:00Z", "12:00:00.001Z"]) {
      const fromInstant = Temporal.Instant.from(`${from}T${time}`), untilInstant = Temporal.Instant.from(`${until}T${time}`);
      const inRange = (lower: ">=" | ">", upper: "<=" | "<") => sorted(personIds.filter(id => {
        const value = persons.get(id)!.testDatetime;
        const cmpLower = value ? Temporal.Instant.compare(value, fromInstant) : -1, cmpUpper = value ? Temporal.Instant.compare(value, untilInstant) : 1;
        return value && (lower === ">=" ? cmpLower >= 0 : cmpLower > 0) && (upper === "<=" ? cmpUpper <= 0 : cmpUpper < 0);
      }));
      for (const lower of [">=", ">"] as const)
        for (const upper of ["<=", "<"] as const) {
          test.eq(inRange(lower, upper), sorted(await schema.query("wrdPerson").where("wrdId", "in", personIds).where("testDatetime", lower, fromInstant).where("testDatetime", upper, untilInstant).select("wrdId").execute()), `testDatetime ${lower} ${from}T${time} ${upper} ${until}T${time}`);
          // Date objects work too
          test.eq(inRange(lower, upper), sorted(await schema.query("wrdPerson").where("wrdId", "in", personIds).where("testDatetime", upper, new Date(untilInstant.epochMilliseconds)).where("testDatetime", lower, new Date(fromInstant.epochMilliseconds)).select("wrdId").execute()), `testDatetime with Date ${lower} ${from}T${time} ${upper} ${until}T${time}`);
        }
    }
  }

  // A single bound doesn't use the index, and still matches day counts with another number of digits
  const expectFrom = sorted(personIds.filter(id => persons.get(id)!.testDate && Temporal.PlainDate.compare(persons.get(id)!.testDate!, Temporal.PlainDate.from("2027-01-19")) >= 0));
  test.eq(3, expectFrom.length);
  test.eq(expectFrom, sorted(await schema.query("wrdPerson").where("wrdId", "in", personIds).where("testDate", ">=", Temporal.PlainDate.from("2027-01-19")).select("wrdId").execute()));
  test.eq(expectFrom, sorted(await schema.query("wrdPerson").where("wrdId", "in", personIds).where("testDatetime", ">=", Temporal.Instant.from("2027-01-19T00:00:00Z")).select("wrdId").execute()));

  // Two lower bounds and an upper bound: any pair of them may be used for the index
  test.eq(sorted(personIds.filter(id => ["2027-01-18", "2027-01-19"].includes(persons.get(id)!.testDate?.toString() ?? ""))),
    sorted(await schema.query("wrdPerson").where("wrdId", "in", personIds).where("testDate", ">=", Temporal.PlainDate.from("0200-01-01")).where("testDate", ">", Temporal.PlainDate.from("2027-01-17")).where("testDate", "<=", Temporal.PlainDate.from("2027-01-19")).select("wrdId").execute()));

  // The earliest PlainDate works as an open lower bound
  test.eq(sorted(personIds.filter(id => persons.get(id)!.testDate && Temporal.PlainDate.compare(persons.get(id)!.testDate!, "2027-01-18") <= 0)),
    sorted(await schema.query("wrdPerson").where("wrdId", "in", personIds).where("testDate", ">=", earliestDate).where("testDate", "<=", Temporal.PlainDate.from("2027-01-18")).select("wrdId").execute()));

  ////////////////////////////////////////////////////////////////
  // STORY: Filter values of the wrong type are refused, also when no entity has a value on that day
  const wrongDate = /Invalid value in filter on attribute '.*testDate', expected Temporal.PlainDate or null/;
  const wrongDatetime = /Invalid value in filter on attribute '.*testDatetime', expected Temporal.Instant or Date or null/;
  const emptyDay = Temporal.PlainDate.from("2027-01-21"), emptyDayAsDate = new Date("2027-01-21T00:00:00Z");
  // any: TypeScript would refuse these values
  for (const value of [emptyDayAsDate, Temporal.Instant.from("2027-01-21T00:00:00Z"), new Date(NaN), undefined] as any[]) {
    await test.throws(wrongDate, schema.query("wrdPerson").where("testDate", "=", value).select("wrdId").execute());
    await test.throws(wrongDate, schema.query("wrdPerson").where("testDate", "in", [emptyDay, value]).select("wrdId").execute());
    await test.throws(wrongDate, schema.query("wrdPerson").where("testDate", ">=", value).where("testDate", "<=", value).select("wrdId").execute());
  }
  for (const value of [emptyDay, new Date(NaN), undefined] as any[]) {
    await test.throws(wrongDatetime, schema.query("wrdPerson").where("testDatetime", "=", value).select("wrdId").execute());
    await test.throws(wrongDatetime, schema.query("wrdPerson").where("testDatetime", "in", [emptyDayAsDate, value]).select("wrdId").execute());
    await test.throws(wrongDatetime, schema.query("wrdPerson").where("testDatetime", ">=", value).where("testDatetime", "<=", value).select("wrdId").execute());
  }
  // undefined is a valid value for the optional properties of find(), so TypeScript doesn't catch this one
  await test.throws(wrongDate, schema.find("wrdPerson", { testDate: undefined }));
  await test.throws(wrongDatetime, schema.find("wrdPerson", { testDatetime: undefined }));

  await whdb.rollbackWork();
}

test.runTests([
  async () => { await createWRDTestSchema(); }, //test.runTests doesn't like tests returning values
  testSettingReuse,
  testPaymentTypes,
  testDateRangeFilters,
]);
