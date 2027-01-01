/// <reference types="vite/client" />
interface ImportMetaEnv {
  /** Where the home server is, for the iPhone app; empty in a browser. */
  readonly VITE_HOME_URL?: string
}
