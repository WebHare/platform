// This gets TypeScript to refer to us by our @webhare/... name in auto imports:
declare module "@webhare/router" {
}

import type { WRDAuthPluginAPI } from '@mod-wrd/js/internal/wrdauthplugin';
import type { WebRequest } from './request';
import type { WebResponse } from './response';
import type { ContentPageRequest } from './siterequest';

export interface WebdesignPluginAPIs {
  "platform:wrdauth": WRDAuthPluginAPI;
}

/** Registry for data we sent to the pagebuilder */
export interface PageBuilderDataTypes {
}

export { type HTTPMethod, getOriginURL, expandCookies, type WebRequest, type RPCContext, type RPCAPI, type RPCFilter } from './request';
export {
  createWebResponse, createJSONResponse, createRedirectResponse, HTTPErrorCode, HTTPSuccessCode, RPCError,
  type WebResponse, type HTTPStatusCode, type HTTPRedirectCode, type RPCErrorCodes
} from './response';
export type { WebDesignFunction, SiteRequest, ResponseBuilder, PageBuildRequest, PagePartRequest, RenderRTDOptions, LinkResolverContext, ContentBuilderFunction, PagePluginRequest, PagePluginInit, PagePluginFunction, LinkResolverFunction } from './siterequest';
export { createContentPageRequest } from './siterequest';
export type { PreviewRequest, PreviewRendererFunction } from "./preview";
export type { ConsilioFieldValue, PageTranslation } from './metadata';
export {
  RestRequest,
} from './restrequest';
export type { DefaultRestParams, RestSuccessfulAuthorization, RestFailedAuthorization, RestAuthorizationResult, RestImplementationFunction, RestAuthorizationFunction, RestDefaultErrorMapperFunction, RestResponseType, RestDefaultErrorBody } from './restrequest';
export { getAssetPackIntegrationCode } from "./concepts";
export { SiteResponse, SiteResponseSettings } from "./sitereponse";
export { type WebHareOpenAPIDocument, type OpenAPIServiceInitializationContext } from "./openapi";
export { createEphemeralEndpoint, type EphemeralEndpoint } from "./ephemeralendpoint";

export type WebHareRouter = (request: WebRequest) => Promise<WebResponse>;
export type { ContentPageRequest };
