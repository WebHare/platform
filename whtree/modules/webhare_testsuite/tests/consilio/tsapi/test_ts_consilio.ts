import { createCatalog, openCatalog, isValidIndexName, isValidIndexSuffix, type BulkUploadError, type Catalog, type SiteContentDocument } from "@webhare/consilio";
import * as test from "@webhare/test-backend";
import { beginWork, commitWork } from "@webhare/whdb";
import { prepConsilioTests, type TestIndexDocType, type TestSuffixedTestType } from "./testhelpers";
import type { PxlDocType } from "@mod-platform/js/logging/pxllog";


async function testBasicAPIs() {
  test.eq(false, isValidIndexName("_abc"));
  test.eq(false, isValidIndexName(".kibana"));
  test.eq(false, isValidIndexName("KIBANA"));
  test.eq(true, isValidIndexName("mydata"));
  test.eq(false, isValidIndexName("mydata-"));
  test.eq(false, isValidIndexName("mydata_"));
  test.eq(true, isValidIndexName("my_data"));
  test.eq(false, isValidIndexName(""));

  test.eq(false, isValidIndexName("2022"));
  test.eq(false, isValidIndexName("2022-05"));

  test.eq(true, isValidIndexSuffix("2022"));
  test.eq(true, isValidIndexSuffix("2022-05"));
  test.eq(false, isValidIndexSuffix(""));
  test.eq(false, isValidIndexSuffix("-abc"));
  test.eq(false, isValidIndexSuffix("_abc"));
  test.eq(false, isValidIndexSuffix("ABC"));
  test.eq(false, isValidIndexSuffix("abc-"));
  test.eq(true, isValidIndexSuffix("abc"));
}

/** The type of `_source` in the hits of a search result */
type TestHitSource<T extends { hits: { hits: Array<{ _source?: unknown }> } }> = NonNullable<T["hits"]["hits"][number]["_source"]>;

async function testCatalogAPI() {
  const cat = await openCatalog<TestIndexDocType>("webhare_testsuite:testindex");
  test.assert((await cat.listAttachedIndices()).length === 0); //as we just reset everything, there should be no attachments
  await beginWork();
  await cat.attachIndex();
  await commitWork();

  //FIXME We need this wait to fix a race between background consilio update creating the index but not establishing the mapping yet. can create+map be done atomically in OS ?
  await cat.waitReady(Infinity, { forStorage: true, forConfiguration: true });

  //Test bulk error handling (we weren't checking for 'create' errors earlier)
  {
    const bulk = cat.startBulkAction();
    await bulk.index({ title: "Doc 1", invalidField: 1, "@timestamp": new Date().toISOString() });

    const exc = await test.throws(/errors during/, bulk.commit({ refresh: true })) as BulkUploadError;
    test.eqPartial([{ reason: /mapping set to strict/, doc: { title: "Doc 1" } }], exc.errors);
  }

  {
    const bulk = cat.startBulkAction();
    await bulk.index({ title: "Doc 1", "@timestamp": new Date().toISOString() });
    await bulk.index({ _id: "doc_xx", title: "Something else", "@timestamp": new Date().toISOString() });
    await bulk.commit({ refresh: true });
  }

  //Find doc1
  const docs1 = await cat.search({
    body: {
      fields: [],
      _source: false,
      query: { match: { "title": "Doc 1" } }
    }
  });

  // console.dir(docs1, { depth: 10 });
  test.eqPartial({
    hits: {
      hits: [
        {
          _index: /^c_.*$/,
          _id: /^.*$/,
        }
      ]
    }
  }, docs1);

  test.assert(!("_source" in docs1.hits.hits[0]), "we didn't ask for _source so we shouldn't see it");
  await test.throws(/Suffix must NOT be specified/, cat.delete("doc_xx", { refresh: true, suffix: "any" }));

  await test.transitionsToTrue({
    test: async () => (await cat.search({ body: { query: { match: { "title": "Something else" } } } })).hits.hits.length === 0,
    run: () => cat.delete("doc_xx", { refresh: true })
  });

  const docs2 = await cat.search({
    body: {
      fields: [],
      _source: ["title"],
      query: { match: { "title": "Doc 1" } }
    }
  });

  test.eqPartial({
    hits: {
      total: { value: 1 },
      hits: [
        {
          _index: /^c_.*$/,
          _id: docs1.hits.hits[0]._id,
          _source: { title: "Doc 1" }
        }
      ]
    }
  }, docs2);

  //Test the type of the hits' _source: the catalog's document type, narrowed to the fields selected in _source
  test.typeAssert<test.Equals<{ title?: string }, TestHitSource<typeof docs2>>>();
  {
    const matchOnly = await cat.search({ body: { query: { match: { "title": "Doc 1" } } } });
    test.typeAssert<test.Equals<{ "@timestamp"?: string; title?: string }, TestHitSource<typeof matchOnly>>>();
    test.eq("Doc 1", matchOnly.hits.hits[0]._source?.title);

    const sourceTrue = await cat.search({ body: { _source: true } });
    test.typeAssert<test.Equals<{ "@timestamp"?: string; title?: string }, TestHitSource<typeof sourceTrue>>>();
    test.eq(["Doc 1"], sourceTrue.hits.hits.map(hit => hit._source?.title));

    const noBody = await cat.search({});
    test.typeAssert<test.Equals<{ "@timestamp"?: string; title?: string }, TestHitSource<typeof noBody>>>();
    test.eq(["Doc 1"], noBody.hits.hits.map(hit => hit._source?.title));

    //An explicit type replaces the catalog's document type for the hits (other fields are untyped). The request isn't checked against it
    const explicitType = await cat.search<{ title: string; extra: number }>({ body: { _source: ["title", "extra"] } });
    test.typeAssert<test.Equals<{ title?: string; extra?: number } & Record<string, any>, TestHitSource<typeof explicitType>>>();
    test.eq([{ title: "Doc 1" }], explicitType.hits.hits.map(hit => hit._source));

    //Paths into a field select that field
    const dottedSource = await cat.search({ body: { _source: ["title.keyword"] } });
    test.typeAssert<test.Equals<{ title?: string }, TestHitSource<typeof dottedSource>>>();
    test.eq(1, dottedSource.hits.hits.length); //title.keyword is a subfield in the mapping, it's not in _source, so _source is {} here

    //A field list that isn't a literal can't be checked, and gives the whole document
    const fieldList: string[] = ["title"];
    const nonLiteral = await cat.search({ body: { _source: fieldList } });
    test.typeAssert<test.Equals<{ "@timestamp"?: string; title?: string }, TestHitSource<typeof nonLiteral>>>();
    test.eq([{ title: "Doc 1" }], nonLiteral.hits.hits.map(hit => hit._source));

    //_id isn't part of _source, but can be queried
    const byId = await cat.search({ body: { query: { match: { _id: docs1.hits.hits[0]._id } } } });
    test.eq(["Doc 1"], byId.hits.hits.map(hit => hit._source?.title));

    test.eq(["Doc 1"], await searchTitles(cat));

    //Without a document type, any field can be selected, and fields are untyped
    const untypedCat = await openCatalog("webhare_testsuite:testindex");
    const untyped = await untypedCat.search({ body: { _source: ["title"], query: { match: { "title": "Doc 1" } } } });
    test.typeAssert<test.Equals<{ title?: any }, TestHitSource<typeof untyped>>>();
    test.eq("DOC 1", untyped.hits.hits[0]._source?.title.toUpperCase());
  }

  //Test we can't incorrectly update it
  {
    const bulk = cat.startBulkAction();
    await bulk.index({ title: "Doc 1", invalidField: 1, "@timestamp": new Date().toISOString(), _id: docs1.hits.hits[0]._id });

    const exc = await test.throws(/errors during/, bulk.commit({ refresh: true })) as BulkUploadError;
    test.eqPartial([{ reason: /mapping set to strict/, doc: { title: "Doc 1" }, _id: docs1.hits.hits[0]._id }], exc.errors);
  }
}

/** Type checks on Catalog.search() requests. Only type checked, never run. Returns the results whose types are checked, so they count as used */
async function checkSearchRequestTypes(cat: Catalog<TestIndexDocType>, pxl: Catalog<PxlDocType>, site: Catalog<SiteContentDocument & { pageheading: string }>, withUserId: boolean) {
  //Unknown fields are rejected in _source and in match queries, also inside bool clauses and post_filter
  // @ts-expect-error -- 'titel' is not a field of TestIndexDocType
  await cat.search({ body: { _source: ["titel"] } });
  // @ts-expect-error -- 'titel' is not a field of TestIndexDocType
  await cat.search({ body: { _source: ["titel.keyword"] } });
  // @ts-expect-error -- 'titel' is not a field of TestIndexDocType
  await cat.search({ body: { query: { match: { "titel": "Doc 1" } } } });
  // @ts-expect-error -- 'titel' is not a field of TestIndexDocType
  await cat.search({ body: { query: { bool: { must: [{ bool: { should: [{ match: { "titel": "Doc 1" } }] } }] } } } });
  // @ts-expect-error -- 'titel' is not a field of TestIndexDocType
  await cat.search({ body: { query: { bool: { filter: { match: { "titel": "Doc 1" } } } } } });
  // @ts-expect-error -- 'titel' is not a field of TestIndexDocType
  await cat.search({ body: { query: { bool: { must_not: [{ match: { "titel": "Doc 1" } }] } } } });
  // @ts-expect-error -- 'titel' is not a field of TestIndexDocType
  await cat.search({ body: { post_filter: { match: { "titel": "Doc 1" } } } });
  await cat.search({ body: { query: { match: { "title.keyword": "Doc 1" } } } });

  await cat.search({ body: { post_filter: { match: { "title": "Doc 1" } } } });

  //An empty field list gives the whole document
  const noFields = await cat.search({ body: { _source: [] } });
  test.typeAssert<test.Equals<{ "@timestamp"?: string; title?: string }, TestHitSource<typeof noFields>>>();

  //Document types with template literal keys: a path selects the field it starts with
  const pxlHits = await pxl.search({ body: { _source: ["event", "mod_platform.formmeta_id", "user_agent.os"], query: { match: { "mod_platform.formmeta_id": "x" } } } });
  test.typeAssert<test.Equals<Partial<Pick<PxlDocType, "event" | "mod_platform" | "user_agent">>, TestHitSource<typeof pxlHits>>>();

  //Field lists built with a conditional spread aren't literals: they give the whole document
  const conditional = await pxl.search({ body: { _source: ["event", ...(withUserId ? ["userid"] : [])] } });
  test.typeAssert<test.Equals<Partial<Omit<PxlDocType, "_id">>, TestHitSource<typeof conditional>>>();

  //The fields Consilio adds to site content can be combined with a module's own fields
  const siteHits = await site.search({ body: { _source: ["body", "pageheading"], query: { match: { groupid: "123" } } } });
  test.typeAssert<test.Equals<{ body?: string; pageheading?: string }, TestHitSource<typeof siteHits>>>();

  return [noFields, pxlHits, conditional, siteHits];
}

/** Type checks on the search() overload for an explicit type, and on catalogs whose document type is a union. Only type checked, never run */
async function checkSearchTypeVariants(cat: Catalog<TestIndexDocType>, multi: Catalog<MultiDocType>) {
  //An explicit type only types the hits: the request isn't checked against it. (The '@ts-expect-error's in checkSearchRequestTypes
  //verify that a request with an error doesn't fall through to this overload when no type is specified)
  const explicitType = await cat.search<{ other: string }>({ body: { _source: ["title"] } });
  test.typeAssert<test.Equals<{ other?: string } & Record<string, any>, TestHitSource<typeof explicitType>>>();

  //With _source: false, the hits have no _source
  const noSource = await cat.search({ body: { _source: false } });
  test.typeAssert<test.Equals<undefined, (typeof noSource)["hits"]["hits"][number]["_source"]>>();

  //A union of document types: fields of all members can be selected and queried
  // @ts-expect-error -- 'z' is not a field of any member
  await multi.search({ body: { _source: ["z"] } });
  await multi.search({ body: { query: { match: { y: 1 } } } });
  const multiAll = await multi.search({});
  const multiSource = multiAll.hits.hits[0]._source;
  if (multiSource?.kind === "a")
    test.typeAssert<test.Equals<string | undefined, typeof multiSource.x>>();
  //A field that only some members have can be read without narrowing
  const multiX = await multi.search({ body: { _source: ["x"] } });
  test.typeAssert<test.Equals<string | undefined, TestHitSource<typeof multiX>["x"]>>();

  return [explicitType, noSource, multiX];
}

/** A document type that is a union */
type MultiDocType = { kind: "a"; x: string } | { kind: "b"; y: number };

/** A generic helper can't have its field names checked against an unknown document type, but can pass its type parameter explicitly */
async function searchTitles<DocType extends { title: string }>(cat: Catalog<DocType>) {
  const result = await cat.search<DocType>({ body: { _source: ["title"], query: { match: { title: "Doc 1" } } } });
  return result.hits.hits.map(hit => hit._source?.title);
}

void checkSearchRequestTypes;
void checkSearchTypeVariants;

async function testSuffixes() {
  await beginWork();
  const cat = await createCatalog<TestSuffixedTestType>("consilio:testfw_testindex_suffixed",
    {
      fieldGroups: ["webhare_testsuite:nosuchfieldyet"],
      managed: false,
      suffixed: true,
      priority: 9
    });

  const index1id = await cat.attachIndex();
  const attached = await cat.listAttachedIndices();
  test.eqPartial([{ id: index1id, searchPriority: 100, indexName: /c_..*/ }], attached, "test for properly structured builtin indexname");

  test.eq([], await cat.listSuffixes());

  await commitWork();
  await cat.waitReady(Infinity);

  await test.throws(/Invalid suffix/, () => cat.applyConfiguration({ suffixes: ["-badname"] }));

  // TestUnmanagedActions
  await cat.applyConfiguration({ suffixes: ["sfx1", "sfx2"] });
  test.eqPartial([{ suffix: "sfx1" }, { suffix: "sfx2" }], await cat.listSuffixes());

  await cat.deleteSuffix("sfx1");
  test.eqPartial([{ suffix: "sfx2" }], await cat.listSuffixes());

  // insert into sfx2 and sfx3, the latter gets auto-created
  {
    const inserter = cat.startBulkAction();
    await test.throws(/Invalid suffix/, () => inserter.index({ _id: "doc0", no: { such: { field: { yet: 0 } } } }, { suffix: "-invalid" }));
    await inserter.index({ _id: "doc1", no: { such: { field: { yet: 1 } } } }, { suffix: "sfx2" });
    await inserter.index({ _id: "doc2", no: { such: { field: { yet: 2 } } } }, { suffix: "sfx2" });
    await inserter.index({ _id: "doc3", no: { such: { field: { yet: 3 } } }, nosuchfieldyet_extra: "StringVeld" }, { suffix: "sfx3" });
    await inserter.commit({ refresh: true });
  }

  test.eqPartial([{ suffix: "sfx2" }, { suffix: "sfx3" }], await cat.listSuffixes());

  //Search for the docs. Should automatically cover the suffixes
  const sfx2docs = await cat.search({});
  const sfx2docs_hits = sfx2docs.hits.hits.sort((a, b) => a._id.localeCompare(b._id));
  test.eqPartial([
    {
      _index: attached[0].indexName + "-sfx2",
      _id: "doc1",
      _source: { no: { such: { field: { yet: 1 } } } }
    },
    {
      _index: attached[0].indexName + "-sfx2",
      _id: "doc2",
      _source: { no: { such: { field: { yet: 2 } } } }
    },
    {
      _index: attached[0].indexName + "-sfx3",
      _id: "doc3",
      _source: { no: { such: { field: { yet: 3 } } } }
    }
  ], sfx2docs_hits);

  await test.throws(/Suffix must be specified for/, cat.delete("doc3", { refresh: true }));

  await test.transitionsToTrue({
    test: async () => !(await cat.search({})).hits.hits.some(h => h._id === "doc3"),
    run: () => cat.delete("doc3", { refresh: true, suffix: "sfx3" })
  });

  //Verify the mapping on index -sfx3
  const clientinfo = await cat.getRawClient();
  const mapping = await clientinfo.client.indices.getMapping({ index: clientinfo.indexName + "-sfx3" });
  const myMapping = mapping.body[`${clientinfo.indexName}-sfx3`].mappings;
  test.eq("keyword", myMapping.properties?.nosuchfieldyet_extra.type);

  /* A falsy index passes the "don't specify the index" check, so it must not replace the catalog's index either:
     the search would then run over every index, including the testindex catalog that testCatalogAPI filled */
  for (const index of [undefined, ""]) {
    const hits = (await cat.search({ index })).hits.hits.map(hit => hit._id).sort();
    test.eq(["doc1", "doc2"], hits, `search with index ${JSON.stringify(index)} must stay in the catalog`);
  }
}

test.runTests([
  testBasicAPIs,
  prepConsilioTests,
  testCatalogAPI,
  testSuffixes
]);
