# Security policy

## Reporting a vulnerability

Please report security issues **privately** through GitHub's Security tab for this repository
("Report a vulnerability" / private security advisory) rather than opening a public issue. Include:

- a description of the issue and its impact;
- steps to reproduce or a proof of concept;
- the affected commit or version, and how you are running ReelGate.

Please do not include real passkeys, active share links, setup codes, encryption keys, or personal
data from a live deployment. This is a small volunteer project with no bug bounty; reports are
handled on a best-effort basis.

## Scope

In scope: vulnerabilities in ReelGate's own code or deployment configuration, such as
authentication/authorization bypasses, share-link or session exposure, path traversal, XSS/CSRF,
injection, SSRF beyond the intended media proxy behavior, unsafe media handling, or secrets
leakage.

Out of scope: issues that exist only because yt-dlp/YouTube/Instagram/Facebook extraction relies on
unofficial access; rate limiting or blocking by YouTube/Instagram/Facebook; Cloudflare or other
third-party infrastructure issues; reports requiring a compromised server, browser, or passkey; or
social engineering against family members.

Please use only deployments you own or have explicit permission to test, and avoid disrupting
others' service or exceeding reasonable request volumes.
