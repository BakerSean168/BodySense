// Offline build alias: never resolve an atlas from a CDN. Host must install a
// verified private asset bundle and expose it through its restricted protocol.
// TODO(宿主接口): bind this package-relative path to profile private assets.
export const VANATOME_ATLAS_RELEASE = "1.4.0" as const;
export const VANATOME_ATLAS_BUILD_ID = "994e6cc8ffbb212e" as const;
export const VANATOME_INITIAL_SYSTEM_ID = "regional-anatomy" as const;
export const VANATOME_ATLAS_CATALOG_URL = "./assets/anatomy/catalog.json";
export function resolveVanatomeCatalogUrl() {
  return VANATOME_ATLAS_CATALOG_URL;
}
