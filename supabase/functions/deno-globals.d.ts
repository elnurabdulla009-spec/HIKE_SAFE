// Types for `tsc` only (the app's typecheck also covers these files). Deno itself ignores this file
// because nothing imports it; at runtime the real Deno globals are used.
declare const Deno: {
  env: { get(key: string): string | undefined };
  serve(handler: (req: Request) => Response | Promise<Response>): unknown;
};
