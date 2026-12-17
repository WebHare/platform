/* Types for the `paddock` global that the paddock page injects into every paddock app. Copy this file into the app's
   source (eg. src/paddock-api.d.ts) to use the API from TypeScript. Implemented by mod::platform/js/paddocks/injected.ts */

declare global {
  /** The API of the WebHare paddock the app runs in */
  const paddock: PaddockAPI;
}

export interface PaddockMeta {
  /** The user using the app */
  user: {
    /** The user's unique identifier (UUID) */
    guid: string;
    firstName: string;
    lastName: string;
    email: string;
  };
  /** The paddock the app belongs to */
  paddock: {
    name: string;
    title: string;
  };
  /** The version of the app that is running */
  version: {
    number: number;
    /** Users only get the published version. Developers can also open the draft (`?version=draft`) and archived versions */
    state: "draft" | "published" | "archived";
  };
}

export interface PaddockAPI {
  /** Get the user, paddock and version of the app
   * @throws If the user logged out, or no longer has access to this version
   */
  getMeta(): Promise<PaddockMeta>;
}
