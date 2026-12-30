import { createOwnerTaskIntakeHandler } from "./handler.mjs";

const handle = createOwnerTaskIntakeHandler({
  env: {
    SUPABASE_URL: Deno.env.get("SUPABASE_URL") || "",
    SUPABASE_PUBLISHABLE_KEY: Deno.env.get("SUPABASE_PUBLISHABLE_KEY") || "",
    SUPABASE_ANON_KEY: Deno.env.get("SUPABASE_ANON_KEY") || "",
  },
});

Deno.serve(handle);
