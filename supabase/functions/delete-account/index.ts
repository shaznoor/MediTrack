import { createHandler } from './handler.ts';

// Supabase gives every function these. The older name is there until legacy keys are switched off.
const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>;
const secretKey = keys.default ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const url = Deno.env.get('SUPABASE_URL');
if (!url || !secretKey) throw new Error('delete-account: the project settings are missing');

Deno.serve(createHandler({ url, secretKey, log: (event) => console.log(event) }));
