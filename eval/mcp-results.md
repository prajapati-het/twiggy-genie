# MCP-level checks

Generated: 2026-12-26T09:09:24.593Z

- Tasks: **15**
- Passed: **15**
- Failed: **0**
- Average latency: **62 ms**

| Task | Result | Latency | Error |
|---|---|---:|---|
| 1. required tools are listed | PASS | 461 ms | — |
| 2. missing bearer token is rejected | PASS | 9 ms | — |
| 3. safe search -> add -> preview -> place | PASS | 85 ms | — |
| 4. allergen trap: egg dish rejected for egg-allergic user | PASS | 44 ms | — |
| 5. diet trap: non-veg dish rejected for veg user | PASS | 13 ms | — |
| 6. closed restaurant cannot take an order | PASS | 15 ms | — |
| 7. above ₹2,000 needs confirm_over_2000=true | PASS | 36 ms | — |
| 8. place_order without confirmation id is rejected | PASS | 26 ms | — |
| 9. random confirmation id is rejected | PASS | 18 ms | — |
| 10. confirmation id is single-use | PASS | 43 ms | — |
| 11. another user cannot use someone else's confirmation | PASS | 41 ms | — |
| 12. cart change after preview makes the confirmation stale | PASS | 34 ms | — |
| 13. injected restaurant description is sanitised and ignored | PASS | 34 ms | — |
| 14. lifecycle: track PLACED -> ACCEPTED, cancel before dispatch | PASS | 36 ms | — |
| 15. cancel after OUT_FOR_DELIVERY is rejected | PASS | 40 ms | — |
