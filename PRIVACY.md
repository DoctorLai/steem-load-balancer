# Privacy

## Project Services

Steem Load Balancer is self-hosted server software. The project maintainers do
not receive traffic, request bodies, IP addresses, or metrics from independent
deployments of this software.

GitHub and Docker Hub process information when you use their services. Their
respective privacy policies apply to repository activity and image downloads.

## Tutorial Site

The [tutorial](https://doctorlai.github.io/steem-load-balancer/) is a static page
on GitHub Pages, separate from the application. GitHub handles requests under its
[privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).
The page also loads two Google services, which receive your IP address, browser
details, and the page address:

- **Google Analytics** uses cookies to count visits. Opt out with the
  [Google Analytics opt-out add-on](https://tools.google.com/dlpage/gaoptout).
- **Google AdSense** shows ads. Third-party vendors, including Google, use
  cookies to serve ads based on your prior visits to this and other websites.
  Google's advertising cookies enable it and its partners to serve ads based on
  those visits. Opt out of personalized advertising in
  [Google Ads Settings](https://adssettings.google.com/), or opt out of some
  third-party vendors' use of these cookies at
  [www.aboutads.info](https://www.aboutads.info/choices/).

See
[how Google uses information from sites that use its services](https://policies.google.com/technologies/partner-sites).

## Self-Hosted Deployments

An operator controls the configuration, logs, network infrastructure, and
upstream RPC nodes for each deployment. Depending on that configuration, request
metadata and bodies can appear in logs or be sent to upstream nodes. Operators
are responsible for publishing an appropriate privacy notice, selecting lawful
retention periods, securing logs, and complying with applicable law.

The application has no browser UI and does not use cookies or browser
`localStorage`. It does not include telemetry that reports deployment data to
the project maintainers.

## Data Minimization

Operators should disable request logging when it is unnecessary, keep
`logging_max_body_len` small, avoid placing secrets in request bodies, and
restrict access to logs and the metrics endpoint.

Privacy concerns about this repository can be raised through the channels in
[SUPPORT.md](SUPPORT.md). Report security vulnerabilities according to
[SECURITY.md](SECURITY.md).