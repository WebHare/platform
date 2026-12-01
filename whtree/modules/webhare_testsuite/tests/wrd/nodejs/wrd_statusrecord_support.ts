/* Called from test_wrd_statusrecord_xlang.whscr, to read and write the status record of a person from TypeScript */
import * as whdb from "@webhare/whdb";
import { wrd, type WRDSchemaLike } from "@webhare/wrd";
import { testSchemaTag, type CustomExtensions } from "@mod-webhare_testsuite/js/wrd/testhelpers";
import type { Combine } from "@webhare/wrd/src/types";

type TestSchemaType = Combine<[WRDSchemaLike["wrd:testschema"], CustomExtensions]>;

export async function readStatusRecord({ personId }: { personId: number }) {
  const schema = wrd<TestSchemaType>(testSchemaTag);
  return await schema.getFields("wrdPerson", personId, "testStatusrecord");
}

export async function writeStatusRecord({ personId, value }: { personId: number; value: { status: "ok"; message: string } }): Promise<void> {
  const schema = wrd<TestSchemaType>(testSchemaTag);
  await whdb.beginWork();
  await schema.update("wrdPerson", personId, { testStatusrecord: value });
  await whdb.commitWork();
}
