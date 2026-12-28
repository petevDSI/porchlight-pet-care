# Sitter Sites Implementation Plan

**Spec:** ../specs/2026-12-28-sitter-sites-design.md

**Constraints:** fee_pct 10; test Stripe keys only unless STRIPE_SITES_LIVE=yes; no changes to existing tables or functions.

**Review focus:** reserved or duplicate page names; one sitter reading or changing another's data; client changing the price; unpublished pages; payment event that does not match the request amount or account.

1. Database: supabase/migrations/20261228_sitter_sites.sql, tests in supabase/tests/sites_test.sql (run_sites_tests.sh).
2. Payments: supabase/functions/porchlight-sites (lib.ts pure + tests, index.ts).
3. Public page: site.html, assets/site.js, vercel.json rewrite.
4. Sitter dashboard: my-site.html, assets/my-site.js.
5. Browser check of both pages against a stubbed backend; README.
