# Sitter sites (free pet sitting website per sitter)

## Intent
A sitter runs their own pet sitting business on a Porchlight page. Free to join. Porchlight earns a fee added on top of each card payment.

## Decided with Pete (2026-12-28)
- Added alongside the current marketplace, which is unchanged.
- Client pays the sitter's price + 10%.
- Each sitter has their own Stripe account. Direct charges; Stripe handles pricing; card processing comes out of the sitter's share.
- Pages live at porchlightpetcare.com/<name>. Built in test mode.

## Approaches
1. One shared system, a page per sitter (chosen): one fix reaches everyone.
2. A copy of the site per sitter: more freedom, every copy to maintain.
3. A booking button for existing sites: no help to sitters without one.

## Builder's calls
- Request flow: client asks for a date and time, sitter accepts, client pays by link. No availability calendar yet.
- No emails yet: the sitter copies the payment link to the client.
- No door or alarm codes are collected.
- Separate tables and a separate edge function, so marketplace bookings and payments are not touched.
- New sites can be created only by staff until signups are opened (needs independent-business terms first).

## Non-goals
Custom domains, calendars, tips, refunds in-app, monthly plans.
