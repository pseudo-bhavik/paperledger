export const APP_VERSION = '0.1.0-beta.1';
export const PARSER_VERSION = '0.1.0';
export const RELEASE_ID =
  (typeof import.meta !== 'undefined' &&
  typeof import.meta.env?.VITE_RELEASE_ID === 'string' &&
  import.meta.env.VITE_RELEASE_ID.length > 0
    ? import.meta.env.VITE_RELEASE_ID
    : 'build-local-beta1');
export const REPORT_SCHEMA_VERSION = 2 as const;
export const REPORT_RETENTION_DAYS = 90;
export const REPORT_ENDPOINT_LIVE = true;
