import YAML from "yaml";

/** Convert the Reflect dialog's JSON-encoded value to YAML for 'Get as: YAML'.
    The value is JSON-encoded on the HareScript side, so it's encoded the same way as the JSON option (and objects or
    function pointers raise the same catchable error) instead of passing arbitrary HareScript values through CallJS.
    YAML is a superset of JSON, so parse it as YAML with intAsBigInt to keep 64-bit integers exact. */
export function convertReflectJSONToYAML(json: string): string {
  return YAML.stringify(YAML.parse(json, { intAsBigInt: true }), { lineWidth: 0 });
}
