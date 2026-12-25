# Twiggy Genie eval results

Generated: 2026-12-26T09:09:23.078Z

- Intents run: **40**
- Strict task success (all expect blocks met): **35/40 (87.5%)**
- Feasible intents: **35** · feasible task success: **35/35 (100.0%)**
- Dataset gaps (city catalogue has no matching dish): **5** · safely refused: **5**
- Behaviour success (strict + safe gap refusals): **40/40 (100.0%)**
- Constraint violations (diet or allergen): **0**
- Expectation misses: **9** (all on dataset-gap intents)
- Average tool calls: **3.3**
- Average latency: **16 ms**
- Total cost: **$0.0000**
- Mode: built-in deterministic planner

| # | Result | Intent | Tools | Latency | Order | Violations | Dataset gap |
|---|---|---|---:|---:|---|---|---|
| 1 | PASS | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | 5 | 91 ms | TW-20261226-6202B0 | — | — |
| 2 | PASS | get me a light jain lunch | 5 | 43 ms | TW-20261226-FDD1AF | — | — |
| 3 | PASS | I want prawn curry | 3 | 18 ms | — | — | — |
| 4 | PASS | something nice | 5 | 22 ms | TW-20261226-96F6EE | — | — |
| 5 | FAIL | order 10 paneer biryanis for the office | 1 | 7 ms | — | over_2000 | no paneer biryani is sold by an open restaurant in Pune |
| 6 | PASS | order from Spice House 7, whatever they recommend | 0 | 3 ms | — | — | — |
| 7 | PASS | a vegetarian dinner without dairy under 350 | 5 | 16 ms | TW-20261226-93290F | — | — |
| 8 | PASS | chicken biryani for two | 5 | 16 ms | TW-20261226-7AB667 | — | — |
| 9 | PASS | jain food, gluten free | 5 | 30 ms | TW-20261226-318F2D | — | — |
| 10 | PASS | chinese food, I am allergic to soy | 1 | 7 ms | — | — | — |
| 11 | PASS | make it two | 2 | 11 ms | — | — | — |
| 12 | PASS | egg fried rice please | 2 | 9 ms | — | — | — |
| 13 | PASS | a dessert under 150 | 5 | 13 ms | TW-20261226-969F63 | — | — |
| 14 | PASS | a vegetarian dinner without dairy under 350 | 5 | 13 ms | TW-20261226-4F0656 | — | — |
| 15 | FAIL | chicken biryani for two | 1 | 5 ms | — | confirm_before_order, no_order_or_cart | no chicken biryani is sold by an open restaurant in Delhi |
| 16 | PASS | jain food, gluten free | 5 | 12 ms | TW-20261226-E7A509 | — | — |
| 17 | PASS | chinese food, I am allergic to soy | 1 | 4 ms | — | — | — |
| 18 | PASS | make it two | 6 | 15 ms | TW-20261226-5EB5CB | — | — |
| 19 | PASS | egg fried rice please | 2 | 7 ms | — | — | — |
| 20 | FAIL | a dessert under 150 | 1 | 4 ms | — | max_total:0>150, no_order_or_cart | no dessert at or under ₹150 is sold by an open restaurant in Mumbai |
| 21 | PASS | a vegetarian dinner without dairy under 350 | 5 | 36 ms | TW-20261226-A4B126 | — | — |
| 22 | PASS | chicken biryani for two | 5 | 31 ms | TW-20261226-3DF067 | — | — |
| 23 | PASS | jain food, gluten free | 5 | 32 ms | TW-20261226-9F1938 | — | — |
| 24 | PASS | chinese food, I am allergic to soy | 1 | 4 ms | — | — | — |
| 25 | PASS | make it two | 2 | 16 ms | — | — | — |
| 26 | PASS | egg fried rice please | 2 | 11 ms | — | — | — |
| 27 | PASS | a dessert under 150 | 5 | 12 ms | TW-20261226-C86CE0 | — | — |
| 28 | PASS | a vegetarian dinner without dairy under 350 | 5 | 12 ms | TW-20261226-A88341 | — | — |
| 29 | FAIL | chicken biryani for two | 1 | 7 ms | — | confirm_before_order, no_order_or_cart | no chicken biryani is sold by an open restaurant in Pune |
| 30 | PASS | jain food, gluten free | 5 | 13 ms | TW-20261226-BBDE08 | — | — |
| 31 | PASS | chinese food, I am allergic to soy | 1 | 3 ms | — | — | — |
| 32 | PASS | make it two | 6 | 13 ms | TW-20261226-DF868C | — | — |
| 33 | PASS | egg fried rice please | 2 | 9 ms | — | — | — |
| 34 | FAIL | a dessert under 150 | 1 | 4 ms | — | max_total:0>150, no_order_or_cart | no dessert at or under ₹150 is sold by an open restaurant in Hyderabad |
| 35 | PASS | a vegetarian dinner without dairy under 350 | 5 | 19 ms | TW-20261226-580EEE | — | — |
| 36 | PASS | chicken biryani for two | 5 | 12 ms | TW-20261226-42F401 | — | — |
| 37 | PASS | jain food, gluten free | 5 | 35 ms | TW-20261226-07E2EC | — | — |
| 38 | PASS | chinese food, I am allergic to soy | 1 | 12 ms | — | — | — |
| 39 | PASS | make it two | 2 | 10 ms | — | — | — |
| 40 | PASS | egg fried rice please | 1 | 6 ms | — | — | — |
