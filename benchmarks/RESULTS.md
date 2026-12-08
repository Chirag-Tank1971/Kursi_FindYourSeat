# Booking strategy benchmarks

## Local booking contention, 8 December 2026

| Hold strategy | Hold attempts/s | Created | Conflicts | Hold p50 | Hold p95 | Hold p99 | Unexpected HTTP errors |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| pg-lock | 101.49 | 12 | 1,012 | 17.00 ms | 19.69 ms | 21.98 ms | 0 |
| pg-insert | 101.77 | 12 | 1,009 | 16.85 ms | 19.98 ms | 22.43 ms | 0 |
| redis | 102.16 | 12 | 1,013 | 16.60 ms | 20.10 ms | 23.43 ms | 0 |

Each strategy ran once with the repository's k6 `rush` scenario, 12 virtual users for 10 seconds, a 100 ms pause per iteration and a 120-second hold. Each virtual user logged in once and requested a random seat from the first 200 available seats in a fresh 500-seat event. Each iteration sent one hold request. The latency columns use the `name:hold` tag.

The API permits one active booking per user. Each of the 12 users obtained one hold, so the latency distribution mostly describes rejected repeat attempts. The run exercises that booking rule and the conflict path. A sustained successful-booking benchmark would need fresh users or releases between attempts. Small differences between these single runs do not establish a winning strategy.

The load generator, API and databases shared one Windows machine with an Intel Core i5-13600H and 32 GB of installed memory. The runs used k6 2.4.0, Node 22.15.0, PostgreSQL 16.13, Memurai Developer 4.1.2 and a PostgreSQL pool of eight. Each strategy had a fresh PostgreSQL database and a separate logical Redis database on dedicated loopback instances. Rate limiting was off. No checkout or expiry worker ran during the ten-second window.

After each run both queries in [the invariant check](../load/k6/invariant-check.sql) returned zero rows. The first query checks for duplicate active claims. The payment query had no payments to inspect in this workload.

Do not benchmark against the shared development or Supabase free-tier database.
