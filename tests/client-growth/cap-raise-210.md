raw: 0
gzip: 0

Raises main's gzip cap (CLIENT_BUDGET) for the 2.10.0 cycle; this PR itself adds no client bytes, so it covers no
growth. Measured with scripts/client-size.mjs, each open client PR merged onto main 41bb4411 on one machine: main
2,387,732 raw / 752,039 gzip, and the open client PRs together add about 13.7 KB raw / 4.3 KB gzip, which takes main
over the old gzip cap of 755,356. The new gzip cap of 764,000 leaves about 1% over that, inside main + CAP_HEADROOM
(764,327). Raw stays 2,427,579, about 26 KB over.
