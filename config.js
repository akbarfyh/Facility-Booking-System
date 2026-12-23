/* =========================================================
   GameOn configuration
   ---------------------------------------------------------
   Fill in your Supabase project details to share bookings
   across ALL devices (see README → "Shared database setup").
   Leave them empty to run in demo mode (data stays in each
   browser only).

   Supabase Dashboard → Project Settings → API:
     supabaseUrl     = "Project URL"
     supabaseAnonKey = "anon public" key  (or the "publishable" key)

   The anon/publishable key is designed to be public, so it is
   fine to commit it. NEVER put the "service_role" / secret key here.
   ========================================================= */
window.GAMEON_CONFIG = {
  supabaseUrl: '',
  supabaseAnonKey: '',
  refreshSeconds: 8,   // how often each device checks for new bookings
};
