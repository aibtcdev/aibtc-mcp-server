# Hiro API v3 principal fixtures

Recorded live from `https://api.hiro.so/extended/v3/principals/{principal}/...` on
2026-12-04, for the v1 -> v3 address endpoint migration
(https://docs.hiro.so/en/apis/stacks-blockchain-api/v1-to-v3-migration).

| File | Endpoint | Principal |
| --- | --- | --- |
| `stx-balance.json` | `/balances/stx` (locked, pox-5) | `SP2GMVHJ2RMFHK07DMN1X4HP8CC6JC08WDYMTTN8D` |
| `stx-balance-unlocked.json` | `/balances/stx` (unlocked) | `SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4` |
| `ft-page1.json` / `ft-page2.json` | `/balances/ft?limit=2` first page and the page reached with its `cursor.next` | `SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4` |
| `nonces.json` | `/nonces` | `SP2GMVHJ2RMFHK07DMN1X4HP8CC6JC08WDYMTTN8D` |
| `transactions.json` | `/transactions?limit=2` | `SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4` |
| `transactions-limit4.json` | `/transactions?limit=4` (used for the offset test) | `SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4` |
| `stx-inbound.json` | `/transfers/stx/inbound?limit=2` | `SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4` |

`ft-page1.json` and `ft-page2.json` were recorded with `limit=2` so the pair stays small while
still exercising a real `cursor.next` hop.
