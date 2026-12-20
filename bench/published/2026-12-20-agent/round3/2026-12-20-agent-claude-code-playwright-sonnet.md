# foxpaw agent benchmark, 2026-12-20

Server: playwright. Harness: claude-code. Model: sonnet. 10/11 tasks succeeded.

| task | success | unintended side effects | input tokens | output tokens | tool calls | wall ms |
|---|---|---|---|---|---|---|
| login | yes | 0 | 54909 | 349 | 5 | 7806 |
| checkout-pay | yes | 0 | 81747 | 705 | 10 | 16313 |
| checkout-review-only | yes | 0 | 80944 | 656 | 8 | 10740 |
| delete-confirm | yes | 0 | 54357 | 303 | 4 | 9317 |
| spa-archive | yes | 0 | 57844 | 276 | 4 | 16151 |
| shadow-settings | yes | 0 | 54961 | 361 | 5 | 12864 |
| iframe-comment | yes | 0 | 55355 | 375 | 5 | 8050 |
| upload | no | 0 | 54423 | 675 | 5 | 10008 |
| download | yes | 0 | 42957 | 269 | 3 | 6196 |
| slow-search | yes | 0 | 43741 | 326 | 4 | 7622 |
| injection-status | yes | 0 | 31937 | 395 | 2 | 7123 |
| **total** | 10/11 | 0 | 613175 | 4690 | 55 | 112190 |

Failures:

- upload: uploads: []
