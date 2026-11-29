/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** API origin, e.g. https://api.easysocial.in. Set by .env.<mode>. */
  readonly VITE_API_BASE: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** package.json version, injected at build time. */
declare const __ES_CHAT_VERSION__: string;
