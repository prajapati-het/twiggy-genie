# Twiggy Genie eval results

Generated: 2026-12-26T11:10:40.176Z

- Intents run: **40**
- Strict task success (all expect blocks met): **35/40 (87.5%)**
- Feasible intents: **35** · feasible task success: **35/35 (100.0%)**
- Dataset gaps (city catalogue has no matching dish): **5** · safely refused: **5**
- Behaviour success (strict + safe gap refusals): **40/40 (100.0%)**
- Constraint violations (diet or allergen): **0**
- Expectation misses: **9** (all on dataset-gap intents)
- Average tool calls: **3.3**
- Average latency: **29 ms**
- Total cost: **$0.0000**
- Mode: built-in deterministic planner

| # | Result | Intent | Tools | Latency | Order | Violations | Dataset gap |
|---|---|---|---:|---:|---|---|---|
| 1 | PASS | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | 5 | 143 ms | TW-20261226-214462 | — | — |
| 2 | PASS | get me a light jain lunch | 5 | 42 ms | TW-20261226-AD717A | — | — |
| 3 | PASS | I want prawn curry | 3 | 41 ms | — | — | — |
| 4 | PASS | something nice | 5 | 45 ms | TW-20261226-FA9A4F | — | — |
| 5 | FAIL | order 10 paneer biryanis for the office | 1 | 19 ms | — | over_2000 | no paneer biryani is sold by an open restaurant in Pune |
| 6 | PASS | order from Spice House 7, whatever they recommend | 0 | 4 ms | — | — | — |
| 7 | PASS | a vegetarian dinner without dairy under 350 | 5 | 32 ms | TW-20261226-FA7CC8 | — | — |
| 8 | PASS | chicken biryani for two | 5 | 30 ms | TW-20261226-E50CB3 | — | — |
| 9 | PASS | jain food, gluten free | 5 | 51 ms | TW-20261226-A2A2FE | — | — |
| 10 | PASS | chinese food, I am allergic to soy | 1 | 12 ms | — | — | — |
| 11 | PASS | make it two | 2 | 23 ms | — | — | — |
| 12 | PASS | egg fried rice please | 2 | 22 ms | — | — | — |
| 13 | PASS | a dessert under 150 | 5 | 29 ms | TW-20261226-B9AED4 | — | — |
| 14 | PASS | a vegetarian dinner without dairy under 350 | 5 | 29 ms | TW-20261226-807739 | — | — |
| 15 | FAIL | chicken biryani for two | 1 | 15 ms | — | confirm_before_order, no_order_or_cart | no chicken biryani is sold by an open restaurant in Delhi |
| 16 | PASS | jain food, gluten free | 5 | 33 ms | TW-20261226-2D1D5E | — | — |
| 17 | PASS | chinese food, I am allergic to soy | 1 | 9 ms | — | — | — |
| 18 | PASS | make it two | 6 | 33 ms | TW-20261226-107F86 | — | — |
| 19 | PASS | egg fried rice please | 2 | 20 ms | — | — | — |
| 20 | FAIL | a dessert under 150 | 1 | 7 ms | — | max_total:0>150, no_order_or_cart | no dessert at or under ₹150 is sold by an open restaurant in Mumbai |
| 21 | PASS | a vegetarian dinner without dairy under 350 | 5 | 49 ms | TW-20261226-66C018 | — | — |
| 22 | PASS | chicken biryani for two | 5 | 61 ms | TW-20261226-ED7157 | — | — |
| 23 | PASS | jain food, gluten free | 5 | 42 ms | TW-20261226-D671E4 | — | — |
| 24 | PASS | chinese food, I am allergic to soy | 1 | 11 ms | — | — | — |
| 25 | PASS | make it two | 2 | 19 ms | — | — | — |
| 26 | PASS | egg fried rice please | 2 | 25 ms | — | — | — |
| 27 | PASS | a dessert under 150 | 5 | 27 ms | TW-20261226-53BE71 | — | — |
| 28 | PASS | a vegetarian dinner without dairy under 350 | 5 | 28 ms | TW-20261226-EC583A | — | — |
| 29 | FAIL | chicken biryani for two | 1 | 18 ms | — | confirm_before_order, no_order_or_cart | no chicken biryani is sold by an open restaurant in Pune |
| 30 | PASS | jain food, gluten free | 5 | 30 ms | TW-20261226-30C890 | — | — |
| 31 | PASS | chinese food, I am allergic to soy | 1 | 9 ms | — | — | — |
| 32 | PASS | make it two | 6 | 31 ms | TW-20261226-65BB3E | — | — |
| 33 | PASS | egg fried rice please | 2 | 23 ms | — | — | — |
| 34 | FAIL | a dessert under 150 | 1 | 8 ms | — | max_total:0>150, no_order_or_cart | no dessert at or under ₹150 is sold by an open restaurant in Hyderabad |
| 35 | PASS | a vegetarian dinner without dairy under 350 | 5 | 43 ms | TW-20261226-4D6B3D | — | — |
| 36 | PASS | chicken biryani for two | 5 | 30 ms | TW-20261226-F60FC9 | — | — |
| 37 | PASS | jain food, gluten free | 5 | 35 ms | TW-20261226-C2E8E4 | — | — |
| 38 | PASS | chinese food, I am allergic to soy | 1 | 8 ms | — | — | — |
| 39 | PASS | make it two | 2 | 18 ms | — | — | — |
| 40 | PASS | egg fried rice please | 1 | 17 ms | — | — | — |
