import * as test from "@mod-webhare_testsuite/js/wts-backend";
import { loadlib, type HSVMObject } from "@webhare/harescript";
import { runInWork } from "@webhare/whdb";
import { whfsType } from "@webhare/whfs";
import { throwError } from "@webhare/std";
import { createArchive } from "@webhare/zip";
import { openMCPServer, type MCPServerConnection, type MCPToolOutput } from "@webhare/mcp";
import { createTestUser } from "@webhare/auth/src/testusers";
import { wrd, type AnySchemaType } from "@webhare/wrd";
import { getPrimaryUserSchemaTag } from "@webhare/auth/src/support";
import { createPaddock, deletePaddock, listPaddocks, type PaddockSchemaType } from "@mod-platform/js/paddocks/paddocks";
import { getPaddockPreviewURL } from "@mod-platform/js/paddocks/page";
import { getPaddockUploadURL, type checkDraftTool, type createUploadURLTool, type describeDataModelTool, type getPaddockTool, type getPreviewURLTool, type importEntitiesTool, type listFilesTool, type listPaddocksTool, type readFileTool } from "@mod-platform/js/paddocks/mcp-tools";

/* Tests the paddock MCP server (platform:paddocks) as the developer and publisher of a paddock, who are backend users */

let paddockId = 0;
let asDeveloper: MCPServerConnection, asPublisher: MCPServerConnection, asNobody: MCPServerConnection;
let developerId = 0;

async function setup() {
  await runInWork(async () => {
    for (const paddock of await listPaddocks())
      if (paddock.name.startsWith("wts-"))
        await deletePaddock(paddock.name);
  });
  paddockId = (await runInWork(() => createPaddock("wts-mcp", { title: "MCP test" }))).id;

  //Test users in the primary user schema, which the MCP server uses. They close themselves after a while
  const developer = await createTestUser();
  const publisher = await createTestUser();
  const nobody = await createTestUser();
  developerId = developer.wrdId;

  //Test users can't grant rights to others, so they grant the paddock right to themselves
  const hsWRDSchema = await loadlib("mod::wrd/lib/api.whlib").openWRDSchema(await getPrimaryUserSchemaTag());
  const rightsApi = await loadlib("mod::wrd/lib/auth.whlib").GetWRDAuthUserAPI(hsWRDSchema);
  await runInWork(async () => {
    for (const [userId, right] of [[developer.wrdId, "platform:paddockdeveloper"], [publisher.wrdId, "platform:paddockpublisher"]] as const) {
      const user = await rightsApi.GetUser(userId) as HSVMObject;
      await user.UpdateGrant("grant", right, paddockId, user, { allowselfassignment: true });
    }
  });

  asDeveloper = await openMCPServer("platform:paddocks", { user: developer.wrdId });
  asPublisher = await openMCPServer("platform:paddocks", { user: publisher.wrdId });
  asNobody = await openMCPServer("platform:paddocks", { user: nobody.wrdId });
}

async function testServer() {
  const tools = (await asDeveloper.listTools()).map(tool => tool.name);
  for (const tool of ["list_paddocks", "get_paddock", "describe_data_model", "import_entities", "create_draft", "discard_draft", "list_files", "read_file", "write_file", "delete_files", "create_upload_url", "check_draft", "get_preview_url", "publish_draft", "get_skill"])
    test.assert(tools.includes(tool), `Tool '${tool}' should be offered`);
  test.eqPartial({ annotations: { destructiveHint: true } }, (await asDeveloper.listTools()).find(tool => tool.name === "publish_draft"));
  test.eq(/load the paddock-workflow and paddock-sandbox skills/, asDeveloper.instructions);

  ////////////////////////////////////////////////////////////////
  // STORY: The skills are offered, with the API's type declarations
  test.eq(["paddock-api", "paddock-build", "paddock-sandbox", "paddock-workflow"], (await asDeveloper.listSkills()).map(skill => skill.frontmatter.name).filter(name => name.startsWith("paddock-")).sort());
  const skill = await asDeveloper.callTool("get_skill", { name: "paddock-workflow" });
  test.eq(undefined, skill.isError);
  test.eq(/# Working on a paddock/, skill.content[0].text);
  const types = await asDeveloper.readResource("skill://platform/paddock-api/paddock-api.d.ts");
  test.eqPartial([{ text: /getMeta\(\): Promise<PaddockMeta>/ }], types);
}

async function testDeveloping() {
  ////////////////////////////////////////////////////////////////
  // STORY: Only paddocks you may develop are listed, and others can't be opened
  const listed = await asDeveloper.callTool<MCPToolOutput<typeof listPaddocksTool>>("list_paddocks");
  test.eqPartial([{ name: "wts-mcp", title: "MCP test", right: "developer", draft: null, published: null, pageURLs: [] }], listed.structuredContent?.paddocks.filter(_ => _.name.startsWith("wts-")));
  test.eq([], (await asNobody.callTool<MCPToolOutput<typeof listPaddocksTool>>("list_paddocks")).structuredContent?.paddocks.filter(_ => _.name.startsWith("wts-")));
  const denied = await asNobody.callTool("get_paddock", { paddock: "wts-mcp" });
  test.eq(true, denied.isError);
  test.eq(/No such paddock 'wts-mcp'/, denied.content[0].text);

  ////////////////////////////////////////////////////////////////
  // STORY: Create the draft and write, read and delete files
  test.eqPartial({ structuredContent: { draft: 1, files: 0 } }, await asDeveloper.callTool("create_draft", { paddock: "wts-mcp" }));
  test.eqPartial({ isError: true, content: [{ text: /already has a draft/ }] }, await asDeveloper.callTool("create_draft", { paddock: "wts-mcp" }));

  test.eq(undefined, (await asDeveloper.callTool("write_file", { paddock: "wts-mcp", path: "index.html", content: `<!DOCTYPE html><html><head><script type="module" src="./app.js"></script></head></html>` })).isError);
  test.eq(undefined, (await asDeveloper.callTool("write_file", { paddock: "wts-mcp", path: "app.js", content: `console.log("hi");` })).isError);
  test.eq(undefined, (await asDeveloper.callTool("write_file", { paddock: "wts-mcp", path: "img/dot.png", content: Buffer.from("not really a png").toString("base64"), encoding: "base64" })).isError);
  test.eqPartial({ isError: true, content: [{ text: /not allowed in a paddock/ }] }, await asDeveloper.callTool("write_file", { paddock: "wts-mcp", path: "run.php", content: "<?php" }));
  test.eqPartial({ isError: true, content: [{ text: /must have required property 'content'/ }] }, await asDeveloper.callTool("write_file", { paddock: "wts-mcp", path: "index.html" }), "Missing arguments are refused");

  const files = await asDeveloper.callTool<MCPToolOutput<typeof listFilesTool>>("list_files", { paddock: "wts-mcp" });
  test.eq(["app.js", "img/dot.png", "index.html"], files.structuredContent?.files.map(_ => _.path));

  const text = await asDeveloper.callTool<MCPToolOutput<typeof readFileTool>>("read_file", { paddock: "wts-mcp", path: "app.js" });
  test.eqPartial({ path: "app.js", size: 18, content: `console.log("hi");` }, text.structuredContent);
  const binary = await asDeveloper.callTool<MCPToolOutput<typeof readFileTool>>("read_file", { paddock: "wts-mcp", path: "img/dot.png" });
  test.eqPartial({ path: "img/dot.png", size: 16, binary: true }, binary.structuredContent);
  test.eqPartial({ isError: true, content: [{ text: /doesn't exist/ }] }, await asDeveloper.callTool("read_file", { paddock: "wts-mcp", path: "nosuchfile.js" }));

  test.eqPartial({ structuredContent: { deleted: 1, missing: ["nosuchfile.png"] } }, await asDeveloper.callTool("delete_files", { paddock: "wts-mcp", paths: ["img/dot.png", "nosuchfile.png"] }));

  ////////////////////////////////////////////////////////////////
  // STORY: check_draft reports problems, and get_paddock the limits and versions
  test.eqPartial({ ok: true, issues: [] }, (await asDeveloper.callTool<MCPToolOutput<typeof checkDraftTool>>("check_draft", { paddock: "wts-mcp" })).structuredContent);
  await asDeveloper.callTool("write_file", { paddock: "wts-mcp", path: "about.html", content: `<script src="https://cdn.example.net/x.js"></script>` });
  test.eqPartial({ ok: false, issues: [{ severity: "error", path: "about.html" }] }, (await asDeveloper.callTool<MCPToolOutput<typeof checkDraftTool>>("check_draft", { paddock: "wts-mcp" })).structuredContent);
  await asDeveloper.callTool("delete_files", { paddock: "wts-mcp", paths: ["about.html"] });

  const details = await asDeveloper.callTool<MCPToolOutput<typeof getPaddockTool>>("get_paddock", { paddock: "wts-mcp" });
  test.eqPartial({ right: "developer", limits: { maxFiles: 2000 }, versions: [{ number: 1, state: "draft" }] }, details.structuredContent);
  test.assert(details.structuredContent?.limits.allowedExtensions.includes(".woff2"));
}

async function testPreviewURL() {
  ////////////////////////////////////////////////////////////////
  // STORY: Without a paddock page there's no preview URL
  const none = await asDeveloper.callTool<MCPToolOutput<typeof getPreviewURLTool>>("get_preview_url", { paddock: "wts-mcp" });
  test.eqPartial({ draft: 1, previewURL: getPaddockPreviewURL("wts-mcp", "draft"), pageURLs: [] }, none.structuredContent);
  test.eq(/\/\.wh\/paddock\/preview\/wts-mcp\/\?version=draft$/, none.structuredContent?.previewURL);

  ////////////////////////////////////////////////////////////////
  // STORY: The URLs of the paddock pages showing the paddock, with ?version=draft
  const tmp = await test.getTestSiteJSTemp();
  const page = await runInWork(async () => {
    const created = await tmp.createFile("paddock-mcp", { type: "platform:filetypes.paddock", publish: true });
    await whfsType("platform:filetypes.paddock").set(created.id, { paddock: "wts-mcp" });
    return created;
  });
  await test.waitForPublishCompletion(tmp.id);
  await page.refresh();
  const pageURL = page.link ?? throwError("No URL for the paddock page");
  const urls = await asDeveloper.callTool<MCPToolOutput<typeof getPreviewURLTool>>("get_preview_url", { paddock: "wts-mcp" });
  test.eq([pageURL + "?version=draft"], urls.structuredContent?.pageURLs);
}

async function testUploadURL() {
  const created = await asDeveloper.callTool<MCPToolOutput<typeof createUploadURLTool>>("create_upload_url", { paddock: "wts-mcp", mode: "replace" });
  test.eqPartial({ method: "PUT", contentType: "application/zip", example: /curl/ }, created.structuredContent);
  const url = created.structuredContent?.url ?? throwError("No upload URL");

  ////////////////////////////////////////////////////////////////
  // STORY: PUTting a ZIP replaces the draft and returns the check results
  const zip = await new Response(createArchive({
    async build(controller) {
      await controller.addFile("dist/index.html", `<!DOCTYPE html><html><body>uploaded</body></html>`, new Date);
      await controller.addFile("dist/assets/app.js", `console.log("uploaded");`, new Date);
    }
  })).arrayBuffer();
  const response = await fetch(url, { method: "PUT", headers: { "Content-Type": "application/zip" }, body: zip });
  test.eq(200, response.status);
  test.eqPartial({ imported: 2, files: ["index.html", "assets/app.js"], check: { ok: true } }, await response.json());
  test.eq(["assets/app.js", "index.html"], (await asDeveloper.callTool<MCPToolOutput<typeof listFilesTool>>("list_files", { paddock: "wts-mcp" })).structuredContent?.files.map(_ => _.path));

  ////////////////////////////////////////////////////////////////
  // STORY: Other methods, bad data, tampered and expired URLs are refused
  test.eq(405, (await fetch(url)).status);
  test.eq(400, (await fetch(url, { method: "PUT", body: "not a zip" })).status);
  test.eq(404, (await fetch(url + "x", { method: "PUT", body: zip })).status);
  const expired = getPaddockUploadURL(paddockId, developerId, "merge", Temporal.Now.instant().subtract({ seconds: 1 }));
  test.eq(410, (await fetch(expired, { method: "PUT", body: zip })).status);

  test.eqPartial({ isError: true, content: [{ text: /No such paddock/ }] }, await asNobody.callTool("create_upload_url", { paddock: "wts-mcp", mode: "merge" }));
}

async function testPublishing() {
  ////////////////////////////////////////////////////////////////
  // STORY: Only publishers publish
  test.eqPartial({ isError: true, content: [{ text: /publisher right/ }] }, await asDeveloper.callTool("publish_draft", { paddock: "wts-mcp" }));
  test.eqPartial({ structuredContent: { published: 1 } }, await asPublisher.callTool("publish_draft", { paddock: "wts-mcp", note: "First version" }));
  test.eqPartial({ versions: [{ number: 1, state: "published", note: "First version" }] }, (await asPublisher.callTool<MCPToolOutput<typeof getPaddockTool>>("get_paddock", { paddock: "wts-mcp" })).structuredContent);

  ////////////////////////////////////////////////////////////////
  // STORY: A new draft can be discarded again
  test.eqPartial({ structuredContent: { draft: 2, files: 2 } }, await asDeveloper.callTool("create_draft", { paddock: "wts-mcp" }));
  test.eq(undefined, (await asDeveloper.callTool("discard_draft", { paddock: "wts-mcp" })).isError);
  test.eqPartial({ isError: true, content: [{ text: /no draft/ }] }, await asDeveloper.callTool("get_preview_url", { paddock: "wts-mcp" }));
}

async function testData() {
  await runInWork(async () => {
    const schema = wrd<PaddockSchemaType>("platform:paddock.wts-mcp", { writeMetadata: true });
    await (await schema.createType("utmLink", { metaType: "object" })).createAttribute("baseUrl", { attributeType: "string" });
  });

  ////////////////////////////////////////////////////////////////
  // STORY: Developers see the paddock's data model, without its configuration or WRD's built-in types
  const model = await asDeveloper.callTool<MCPToolOutput<typeof describeDataModelTool>>("describe_data_model", { paddock: "wts-mcp" });
  test.eq(["utmLink"], Object.keys(model.structuredContent?.types ?? {}));
  test.eqPartial({ isError: true }, await asNobody.callTool("describe_data_model", { paddock: "wts-mcp" }));

  ////////////////////////////////////////////////////////////////
  // STORY: Developers import existing data, keeping its guids and creation dates
  const legacyGuid = crypto.randomUUID();
  const imported = await asDeveloper.callTool<MCPToolOutput<typeof importEntitiesTool>>("import_entities", {
    paddock: "wts-mcp", type: "utmLink", entities: [
      { wrdGuid: legacyGuid, baseUrl: "https://www.example.net/", wrdCreated: "2026-08-01T10:00:00Z" },
      { baseUrl: "https://www.example.org/" }
    ]
  });
  test.eqPartial({ imported: 2, wrdGuids: [legacyGuid] }, { ...imported.structuredContent, wrdGuids: imported.structuredContent?.wrdGuids.slice(0, 1) });
  const rows = await wrd<AnySchemaType>("platform:paddock.wts-mcp").query("utmLink").select(["wrdGuid", "wrdCreated"]).where("wrdGuid", "=", legacyGuid).execute();
  test.eq("2026-08-01T10:00:00Z", rows[0].wrdCreated?.toString());

  ////////////////////////////////////////////////////////////////
  // STORY: An import is all or nothing, and only into the app's own types
  test.eqPartial({ isError: true, content: [{ text: /Nothing was imported/ }] }, await asDeveloper.callTool("import_entities", { paddock: "wts-mcp", type: "utmLink", entities: [{ baseUrl: "ok" }, { noSuchField: "x" }] }));
  test.eq(2, (await wrd<AnySchemaType>("platform:paddock.wts-mcp").query("utmLink").select("wrdId").execute()).length);
  test.eqPartial({ isError: true, content: [{ text: /No such type 'paddockVersions'/ }] }, await asDeveloper.callTool("import_entities", { paddock: "wts-mcp", type: "paddockVersions", entities: [{}] }));
  test.eqPartial({ isError: true, content: [{ text: /'wrdId' can't be imported/ }] }, await asDeveloper.callTool("import_entities", { paddock: "wts-mcp", type: "utmLink", entities: [{ wrdId: 1 }] }));
}

test.runTests([
  setup,
  testServer,
  testDeveloping,
  testPreviewURL,
  testUploadURL,
  testPublishing,
  testData,
]);
