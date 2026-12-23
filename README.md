# Blendy

![Blendy, your third-party delivery advisor](assets/blendy-logo.png)

Your third-party delivery advisor, by [Blender Digital](https://www.blenderdigital.co). Free for restaurant owners.

Blendy reads your Uber Eats, DoorDash and Grubhub reports and shows you what's working, what isn't, and what to change, so you keep more of every sale. It covers payout, pricing, campaigns, operations and reviews.

## Try it

- **"Run a delivery checkup."** Attach the reports you downloaded from your delivery apps. You get a one-page report: what you kept from every dollar, where the rest went, and what to change first. One report per app is enough to start, and Blendy tells you which ones.
- **"Show me the sample restaurant."** See a full checkup on made-up numbers first.
- **"Ask Blendy: should my promo go to everyone, or just new customers?"** Quick questions about prices, promos, ads and statements.

## What it will not do

- It doesn't sign in to your delivery apps or ask for your password.
- It doesn't change prices, menus, campaigns or anything else. It tells you what to change and where, and you do it.
- It doesn't show or save your customers' names, emails or phone numbers.

## What it runs, reads and sends

- **Reads:** the report files, screenshots and menus you share in the chat. If you ask it to compare prices and web search is on, it may look up your restaurant's public menu.
- **Runs:** two small scripts, wherever Claude runs code for you. `analyze.mjs` reads report files and `payout.mjs` does the payout math. Both need Node.js, download nothing and make no network requests. You can read them in `skills/delivery-checkup/scripts`.
- **Sends:** nothing. Blendy has no server, no tracking and no account. Blender Digital does not receive your reports or your numbers. What you share in the chat is handled by Claude under Anthropic's own terms.

[Privacy policy](https://www.blenderdigital.co/privacy-policy#blendy)

## Good to know

- "Kept" means after the app's fees, discounts, ads and errors. It is before food, labor and packaging.
- The ranges Blendy compares you with are Blender Digital's working ranges from accounts it manages, unless a platform is named. They are a guide, not a promise.
- Only share reports for restaurants you own, manage or have permission to review.
- Blendy gives general information, not legal, tax or accounting advice.

Questions or a report it can't read: [blenderdigital.co](https://www.blenderdigital.co)

Not made, endorsed or sponsored by Uber Eats, DoorDash or Grubhub.
