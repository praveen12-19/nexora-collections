// Ambient type declarations for Supabase Edge Functions in VS Code / Antigravity IDE

declare module "https://*" {
  export const serve: (handler: (req: Request) => Response | Promise<Response>) => void;
  export const crypto: {
    subtle: SubtleCrypto;
  };
  export const createClient: any;
  const content: any;
  export default content;
}

declare namespace Deno {
  export const env: {
    get(key: string): string | undefined;
    set(key: string, value: string): void;
    delete(key: string): void;
    toObject(): Record<string, string>;
  };
}
