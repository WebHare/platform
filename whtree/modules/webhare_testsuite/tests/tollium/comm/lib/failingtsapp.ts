/* A TypeScript Tollium application whose onstart function fails, for test-tsapphost.ts */

export function startFailingApp() {
  throw new Error("This application fails to start");
}
