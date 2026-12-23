// The page's one Trusted Types policy (`require-trusted-types-for 'script'` in deploy/page-policy.mjs). It is
// imported first by every entry of the page, before anything that could use it.
//
// Text never becomes HTML or script here: there is no `createHTML` and no `createScript`, so `innerHTML`,
// `srcdoc`, `document.write`, `eval` and their kin throw, whatever text they are given. What a stranger wrote (a
// name, a chat line, a block's label) can only ever be shown as text. A worker may be started from an address of the
// page's own origin alone: the gate, the tab's clock, the street's light (vite writes their addresses as text, which
// passes through here), and the sky's, a blob: the page made (./sky.ts). A browser without Trusted Types has none of this, and the
// policy's other rules still hold.

interface Policies {
  defaultPolicy: unknown;
  createPolicy(name: string, rules: { createScriptURL(url: string): string }): unknown;
}

const types = (globalThis as { trustedTypes?: Policies }).trustedTypes;
if (types && !types.defaultPolicy) {
  types.createPolicy('default', {
    createScriptURL(url) {
      if (new URL(url, location.href).origin === location.origin) return url;
      throw new TypeError(`the page starts no script from ${url}`);
    },
  });
}

export {};
