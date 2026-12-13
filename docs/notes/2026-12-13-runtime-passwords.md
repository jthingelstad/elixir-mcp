# 2026-12-13 — Support generated runtime passwords with punctuation

The prepared database roles accept distinct password-manager values of at least 40 printable ASCII characters without spaces. The six runtime functions get their own password through PGPASSWORD, separate from the URL. The migration runner checks each login directly with the same TLS settings as its own connection. A malformed preparation can be replaced while all traffic switches still require verified logins.
