# Hiro v3 API fixtures

Recorded from the public Stacks API on 2026-12-04 (UTC) while migrating
`src/services/hiro-api.ts` off the retiring `/extended/v1/address/...`
endpoints to `/extended/v3/principals/...`
(guide: https://docs.hiro.so/en/apis/stacks-blockchain-api/v1-to-v3-migration).

Responses were captured verbatim with `curl` against `https://api.hiro.so`;
nothing was hand-edited. They are used by
`tests/services/hiro-api-v3.test.ts`.

| File | Address | Request |
| --- | --- | --- |
| `stx-balance.json` | `SP3K8BC0PPEVCV7NZ6QSRWPQ2JE9E5B6N3PA0KBR9` | `/extended/v3/principals/{p}/balances/stx` (no lock, pending mempool delta) |
| `stx-balance-locked.json` | `SP1D8113G9CXE9V9V4H1YDGG7D3V7ZRRNN5RK8ZBP` | `/extended/v3/principals/{p}/balances/stx` (PoX-5 locked STX) |
| `ft-balances-page1.json` | `SP3K8BC0PPEVCV7NZ6QSRWPQ2JE9E5B6N3PA0KBR9` | `/extended/v3/principals/{p}/balances/ft?limit=50` (page 1 of 2, 56 tokens total) |
| `ft-balances-page2.json` | same | same endpoint with `cursor` = page 1's `cursor.next` (page 2 of 2) |
| `nft-balances.json` | same | `/extended/v3/principals/{p}/balances/nft?limit=50` |
| `nonces.json` | `SP1D8113G9CXE9V9V4H1YDGG7D3V7ZRRNN5RK8ZBP` | `/extended/v3/principals/{p}/nonces` |
| `account-transactions.json` | same | `/extended/v3/principals/{p}/transactions?limit=2` |
| `stx-inbound.json` | same | `/extended/v3/principals/{p}/transfers/stx/inbound?limit=2` |

`limit=50` matches `HIRO_V3_PAGE_LIMIT`, the page size the client uses when
walking a cursor list, so the two FT fixtures are exactly the pages the client
would request for that address.
