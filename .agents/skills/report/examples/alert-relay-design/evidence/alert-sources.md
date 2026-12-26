# Alert sources today

Collected 2026-11-12 from the crontab, the compose file and the router's admin page.

| Source                         | How it alerts now          | Format            | Volume (last 30 days)                  |
| ------------------------------ | -------------------------- | ----------------- | -------------------------------------- |
| nightly backup (restic)        | email from cron on failure | cron's raw output | 3                                      |
| disk health (smartd)           | email                      | smartd template   | 0                                      |
| UPS (nut)                      | email on power events      | one line          | 6 (monthly self-test, 2 short outages) |
| router                         | push from the vendor app   | vendor app        | 11                                     |
| container updates (watchtower) | email per update           | HTML              | 41                                     |

The one failure that went unnoticed: the backup of 2026-11-03, in a mailbox with 40 container-update emails.
