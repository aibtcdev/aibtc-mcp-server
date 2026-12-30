# Changelog

## [2.1.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v2.1.0...mcp-server-v2.1.1) (2026-12-30)


### Bug Fixes

* **deps:** bump @bitflowlabs/core-sdk from 3.0.0 to 4.2.0 ([#920](https://github.com/aibtcdev/aibtc-mcp-server/issues/920)) ([ff80af6](https://github.com/aibtcdev/aibtc-mcp-server/commit/ff80af66cef9558bbc373aa4ff8a96e19d40f9c9))
* **deps:** bump @grpc/grpc-js from 1.14.5 to 1.14.7 ([#936](https://github.com/aibtcdev/aibtc-mcp-server/issues/936)) ([6e7f1b2](https://github.com/aibtcdev/aibtc-mcp-server/commit/6e7f1b27234927faba867f22c4a1838845a03089))
* **deps:** bump @scure/base from 2.0.0 to 2.5.1 ([#919](https://github.com/aibtcdev/aibtc-mcp-server/issues/919)) ([9d41ab1](https://github.com/aibtcdev/aibtc-mcp-server/commit/9d41ab170708f00f3b3e9d5ccb7ad4ccada8dabe))
* **deps:** bump @scure/bip32 from 2.4.0 to 2.5.0 ([#922](https://github.com/aibtcdev/aibtc-mcp-server/issues/922)) ([19eb579](https://github.com/aibtcdev/aibtc-mcp-server/commit/19eb579337e965b6d144eef2bb36fd1fa7672b49))
* **deps:** bump @scure/bip39 from 2.4.0 to 2.5.0 ([#921](https://github.com/aibtcdev/aibtc-mcp-server/issues/921)) ([b2f2471](https://github.com/aibtcdev/aibtc-mcp-server/commit/b2f24712ec29141c948eca30706c9fb09dd43c91))
* **deps:** bump ua-parser-js from 2.0.10 to 2.0.11 ([#935](https://github.com/aibtcdev/aibtc-mcp-server/issues/935)) ([2dc2046](https://github.com/aibtcdev/aibtc-mcp-server/commit/2dc2046c863e3e3931a8959e604425ca54b222bc))
* **scaffold:** base64 the x402 challenge from UTF-8 bytes, not btoa on a string ([#934](https://github.com/aibtcdev/aibtc-mcp-server/issues/934)) ([9ce795d](https://github.com/aibtcdev/aibtc-mcp-server/commit/9ce795d535fa77bb4bcf36519bdf51549f411b05))
* **x402:** canonicalize dedup key across reordered object properties ([#911](https://github.com/aibtcdev/aibtc-mcp-server/issues/911)) ([#925](https://github.com/aibtcdev/aibtc-mcp-server/issues/925)) ([3a60895](https://github.com/aibtcdev/aibtc-mcp-server/commit/3a60895833ac8e7917922d9d34bace0367c2310e))

## [2.1.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v2.0.1...mcp-server-v2.1.0) (2026-12-21)


### Features

* **swarm:** add AIBTC Swarm MCP tools ([#930](https://github.com/aibtcdev/aibtc-mcp-server/issues/930)) ([551f675](https://github.com/aibtcdev/aibtc-mcp-server/commit/551f675656971e751b91a9a84796c694c5b50e30))

## [2.0.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v2.0.0...mcp-server-v2.0.1) (2026-12-21)


### Bug Fixes

* third post-merge audit fixes ([#928](https://github.com/aibtcdev/aibtc-mcp-server/issues/928)) ([bd30571](https://github.com/aibtcdev/aibtc-mcp-server/commit/bd30571f7795fbbe1f080c9dd040626623d53d82))

## [2.0.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.85.0...mcp-server-v2.0.0) (2026-12-16)


### ⚠ BREAKING CHANGES

* **tools:** 92 tools are removed since 1.85.0 (390 -> 298).
    - pillar_* (39) and the `pillar` AIBTC_TOOLS group: Pillar shut down. A config naming `pillar` starts with a notice.
    - stacks_market_* (11): Stacks Market support removed.
    - news_* (17): redirect stubs; use the legion_* tools.
    - ordinals_buy, ordinals_cancel_listing, ordinals_get_listings, ordinals_list_for_sale, ordinals_list_for_sale_submit: Magic Eden API returns 503; use the psbt_* tools.
    - ordinals_p2p_* (9): the ledger.drx4.xyz backend is down.
    - zest_borrow: v0-8-market needs a signed Pyth Pro price update this server does not provide.
    - dual_stacking_enroll, dual_stacking_opt_out: Dual Stacking ended 2026-09-10.
    - yield_dashboard_rebalance: its targets were not based on real holdings.
    - Replaced: sbtc_get_balance -> get_token_balance; sbtc_withdraw / sbtc_withdraw_status -> sbtc_initiate_withdrawal / sbtc_withdrawal_status; get_cardinal_utxos / get_ordinal_utxos -> get_btc_utxos (type); wallet_status -> get_wallet_info; send_inbox_message -> send_inbox_message_direct.
* **tools:** remove yield_dashboard_rebalance ([#914](https://github.com/aibtcdev/aibtc-mcp-server/issues/914))
* **tools:** surface real errors, remove dead tools ([#910](https://github.com/aibtcdev/aibtc-mcp-server/issues/910))

### Bug Fixes

* issues from the post-merge review of [#910](https://github.com/aibtcdev/aibtc-mcp-server/issues/910) ([#913](https://github.com/aibtcdev/aibtc-mcp-server/issues/913)) ([1b81be2](https://github.com/aibtcdev/aibtc-mcp-server/commit/1b81be28e13b220f546633270617f2cc74f5c059))
* replace hand-written address and signature parsing ([#915](https://github.com/aibtcdev/aibtc-mcp-server/issues/915)) ([42e6cb1](https://github.com/aibtcdev/aibtc-mcp-server/commit/42e6cb1434984dbcdc04e2a4fa040b7dd00c58ff))
* **tools:** remove yield_dashboard_rebalance ([#914](https://github.com/aibtcdev/aibtc-mcp-server/issues/914)) ([1d39685](https://github.com/aibtcdev/aibtc-mcp-server/commit/1d3968512922724bcc0dfe8de63978bdab278cec))
* **tools:** second post-merge audit fixes, remove Pillar tools ([#916](https://github.com/aibtcdev/aibtc-mcp-server/issues/916)) ([d5df27d](https://github.com/aibtcdev/aibtc-mcp-server/commit/d5df27df52ffab3035ab8bc2a534efc6244a6776))
* **tools:** surface real errors, remove dead tools ([#910](https://github.com/aibtcdev/aibtc-mcp-server/issues/910)) ([65a2331](https://github.com/aibtcdev/aibtc-mcp-server/commit/65a233105bb2fa83483786f8f0c016ac3224295a))

## [1.85.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.84.2...mcp-server-v1.85.0) (2026-12-16)


### Features

* **install:** add Google Antigravity (--antigravity / --agy) support ([#896](https://github.com/aibtcdev/aibtc-mcp-server/issues/896)) ([480d06e](https://github.com/aibtcdev/aibtc-mcp-server/commit/480d06e8f90daee3baa94616a5d688995c75ed3e))


### Bug Fixes

* **deps:** bump @scure/btc-signer from 2.4.1 to 2.5.0 ([#902](https://github.com/aibtcdev/aibtc-mcp-server/issues/902)) ([1b515be](https://github.com/aibtcdev/aibtc-mcp-server/commit/1b515bed2c1231a579a6e504fcb4942b5889f141))
* **deps:** bump nostr-tools from 2.23.3 to 2.26.1 ([#900](https://github.com/aibtcdev/aibtc-mcp-server/issues/900)) ([6d8c6e9](https://github.com/aibtcdev/aibtc-mcp-server/commit/6d8c6e9fcfabc4b7ed73f40e13c9b81b12e4cd1e))
* **deps:** bump tslib from 2.8.1 to 2.9.1 ([#901](https://github.com/aibtcdev/aibtc-mcp-server/issues/901)) ([f2f2b65](https://github.com/aibtcdev/aibtc-mcp-server/commit/f2f2b65d686956af2dc0a989f44f2194b517c08d))
* **deps:** bump ws and @types/ws ([#898](https://github.com/aibtcdev/aibtc-mcp-server/issues/898)) ([dee2124](https://github.com/aibtcdev/aibtc-mcp-server/commit/dee2124c2ac6ac11add7787b69c1aa8a09761dc0))
* harden bridge/creds/nonce and drop dead files ([#905](https://github.com/aibtcdev/aibtc-mcp-server/issues/905)) ([ae4c13a](https://github.com/aibtcdev/aibtc-mcp-server/commit/ae4c13aa0e1bacfc7105a35f3a1215b336f5b1a9))
* harden wallet/x402 security, fix NFT/token/error bugs, isolate tests, and remove dead scripts ([#903](https://github.com/aibtcdev/aibtc-mcp-server/issues/903)) ([ef937a6](https://github.com/aibtcdev/aibtc-mcp-server/commit/ef937a6d00413870aaa979ddae79156de35eb803))
* **x402:** drop x402.biwas.xyz and clean up tests/docs ([#904](https://github.com/aibtcdev/aibtc-mcp-server/issues/904)) ([4a35186](https://github.com/aibtcdev/aibtc-mcp-server/commit/4a351863ca9a0613d8176d9307479d435f040a11))

## [1.84.2](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.84.1...mcp-server-v1.84.2) (2026-12-14)


### Bug Fixes

* **deps:** bump the modelcontextprotocol group with 2 updates ([#888](https://github.com/aibtcdev/aibtc-mcp-server/issues/888)) ([1cc394e](https://github.com/aibtcdev/aibtc-mcp-server/commit/1cc394e37b69dc3494133af18c705a4c367406cb))
* **l402:** identical concurrent calls pay one invoice; pay only on a 402 challenge ([#894](https://github.com/aibtcdev/aibtc-mcp-server/issues/894)) ([ee4e41c](https://github.com/aibtcdev/aibtc-mcp-server/commit/ee4e41c97a9de0c812da3c10780eac82be25f4e9))

## [1.84.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.84.0...mcp-server-v1.84.1) (2026-12-14)


### Bug Fixes

* **runes:** size rune-transfer outputs from their real scripts ([#885](https://github.com/aibtcdev/aibtc-mcp-server/issues/885)) ([c022949](https://github.com/aibtcdev/aibtc-mcp-server/commit/c022949839cbe514b76d0e48dd896924afe7b1c9))

## [1.84.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.83.4...mcp-server-v1.84.0) (2026-12-12)


### Features

* **fee:** price low/medium/high presets from the node's estimate for the transaction ([#866](https://github.com/aibtcdev/aibtc-mcp-server/issues/866)) ([1897d97](https://github.com/aibtcdev/aibtc-mcp-server/commit/1897d972b89265cdf103dcafe899010d4e86f966))


### Bug Fixes

* **bitcoin:** size the transfer recipient output from its script; charge the fee on the ceiled vsize ([#882](https://github.com/aibtcdev/aibtc-mcp-server/issues/882)) ([c96312b](https://github.com/aibtcdev/aibtc-mcp-server/commit/c96312b2e00f16f9b7800c362ee07059cb97050e))
* **deps:** bump @noble/curves from 2.0.1 to 2.4.0 ([#833](https://github.com/aibtcdev/aibtc-mcp-server/issues/833)) ([57fd77c](https://github.com/aibtcdev/aibtc-mcp-server/commit/57fd77cd5aa1cf39a4b4d7864628c99f04112089))
* **deps:** bump cross-spawn from 7.0.6 to 7.1.2 ([#831](https://github.com/aibtcdev/aibtc-mcp-server/issues/831)) ([5703441](https://github.com/aibtcdev/aibtc-mcp-server/commit/57034414a6d028feb195b33551641cdaa62e36f6))
* **deps:** bump ws from 8.21.0 to 8.23.1 ([#830](https://github.com/aibtcdev/aibtc-mcp-server/issues/830)) ([1f77d21](https://github.com/aibtcdev/aibtc-mcp-server/commit/1f77d21a91249cf883505ee60fbd72e2db47ef24))
* **hiro:** migrate block and status reads to the v3 routes ([#879](https://github.com/aibtcdev/aibtc-mcp-server/issues/879)) ([83d94d0](https://github.com/aibtcdev/aibtc-mcp-server/commit/83d94d0cd1708e8b155f74eabd2839fbc36671b8))
* **hiro:** migrate contract reads to the v3/v2 routes ([#880](https://github.com/aibtcdev/aibtc-mcp-server/issues/880)) ([9bd2d81](https://github.com/aibtcdev/aibtc-mcp-server/commit/9bd2d81b4832042d44ca1ee7933150e40641cd97))
* **hiro:** migrate transaction and mempool reads to the v3 routes ([#878](https://github.com/aibtcdev/aibtc-mcp-server/issues/878)) ([29cf8f9](https://github.com/aibtcdev/aibtc-mcp-server/commit/29cf8f982977e302934adf7ecba88961ddc67ea4))
* **inscriptions:** size the reveal witness once, in commit and reveal ([#826](https://github.com/aibtcdev/aibtc-mcp-server/issues/826)) ([#836](https://github.com/aibtcdev/aibtc-mcp-server/issues/836)) ([b67a42f](https://github.com/aibtcdev/aibtc-mcp-server/commit/b67a42feba2d40f3ed2cfb8e3a1f2158704a4af2))
* **jingswap:** convert deposit amount via exact decimal parsing ([#821](https://github.com/aibtcdev/aibtc-mcp-server/issues/821)) ([#822](https://github.com/aibtcdev/aibtc-mcp-server/issues/822)) ([0e8c21f](https://github.com/aibtcdev/aibtc-mcp-server/commit/0e8c21fd030bf3c334bdc628ff107a6bf1fad890))
* **jingswap:** validate address and encode it into the API path ([#807](https://github.com/aibtcdev/aibtc-mcp-server/issues/807)) ([#808](https://github.com/aibtcdev/aibtc-mcp-server/issues/808)) ([7d4b9ee](https://github.com/aibtcdev/aibtc-mcp-server/commit/7d4b9eed427bc0741f2c32e908eeeab53da68267))
* **lightning:** lock only the main wallet's Lightning session on wallet_lock; unref close and deadline timers ([#881](https://github.com/aibtcdev/aibtc-mcp-server/issues/881)) ([0883d6e](https://github.com/aibtcdev/aibtc-mcp-server/commit/0883d6e1c0f34632b4bf3d1f1f9f028f738dfce4))
* **scaffold:** make the generated x402 Worker speak x402 V2 ([#837](https://github.com/aibtcdev/aibtc-mcp-server/issues/837)) ([#838](https://github.com/aibtcdev/aibtc-mcp-server/issues/838)) ([4f81ce3](https://github.com/aibtcdev/aibtc-mcp-server/commit/4f81ce3e59b8d3ea60fda36f15eb4aaba0a72255))

## [1.83.4](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.83.3...mcp-server-v1.83.4) (2026-12-08)


### Bug Fixes

* **bns:** check name availability against BNS V2 only; drop retired Hiro /v1/names calls ([#861](https://github.com/aibtcdev/aibtc-mcp-server/issues/861)) ([db9c4df](https://github.com/aibtcdev/aibtc-mcp-server/commit/db9c4df41b3919047273aa1fe4eeb4c3ce630274))
* **fee:** size the default STX fee to the transaction from the node's estimate ([#863](https://github.com/aibtcdev/aibtc-mcp-server/issues/863)) ([46b0a18](https://github.com/aibtcdev/aibtc-mcp-server/commit/46b0a188efba4e3a0924c8cf3ccb5accad8bb49c))
* **hiro:** move token holders and NFT history/holdings to the v3 token routes ([#874](https://github.com/aibtcdev/aibtc-mcp-server/issues/874)) ([511717e](https://github.com/aibtcdev/aibtc-mcp-server/commit/511717ebf14aa316ba85b8ee7b02561a56a51351))
* **hiro:** read address data from the v3 principals endpoints ([#870](https://github.com/aibtcdev/aibtc-mcp-server/issues/870)) ([271fae9](https://github.com/aibtcdev/aibtc-mcp-server/commit/271fae948595fdb652a220cbaa5d885e6b3d51e0))

## [1.83.3](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.83.2...mcp-server-v1.83.3) (2026-12-08)


### Bug Fixes

* **lightning:** tell the agent to run lightning_claim_deposit after funding ([#871](https://github.com/aibtcdev/aibtc-mcp-server/issues/871)) ([65b7764](https://github.com/aibtcdev/aibtc-mcp-server/commit/65b7764f624faf65a5c68bd9bd6cf7780010d4c5))
* **runes:** serve runes read tools from the Xverse API ([#869](https://github.com/aibtcdev/aibtc-mcp-server/issues/869)) ([0267418](https://github.com/aibtcdev/aibtc-mcp-server/commit/0267418c94cca1b4764cbc83c7f71d6914da2bd9))

## [1.83.2](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.83.1...mcp-server-v1.83.2) (2026-12-07)


### Bug Fixes

* **hiro:** send API key as x-api-key, only to Hiro, and explain a rejected key ([#855](https://github.com/aibtcdev/aibtc-mcp-server/issues/855)) ([1da5560](https://github.com/aibtcdev/aibtc-mcp-server/commit/1da5560a9408eaa93c988244a76655a50442bd76))

## [1.83.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.83.0...mcp-server-v1.83.1) (2026-12-07)


### Bug Fixes

* **dual-stacking:** refuse enroll/opt-out and mark status as ended ([#839](https://github.com/aibtcdev/aibtc-mcp-server/issues/839)) ([a92fe7f](https://github.com/aibtcdev/aibtc-mcp-server/commit/a92fe7f96dba37c5f7c569a71b5d7123b84c2821))

## [1.83.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.82.1...mcp-server-v1.83.0) (2026-12-04)


### Features

* **l402:** unlock Lightning with wallet_unlock and quote L402 prices in probe ([#832](https://github.com/aibtcdev/aibtc-mcp-server/issues/832)) ([d10421e](https://github.com/aibtcdev/aibtc-mcp-server/commit/d10421eb9032308a48dadc9177966acfd0cca85e))

## [1.82.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.82.0...mcp-server-v1.82.1) (2026-12-02)


### Bug Fixes

* **bitcoin-builder:** report the fee actually paid when change is dust ([#810](https://github.com/aibtcdev/aibtc-mcp-server/issues/810)) ([def9cf3](https://github.com/aibtcdev/aibtc-mcp-server/commit/def9cf3f63b5daed4894230f4228bbb574494b6e))
* **clarity:** reject non-boolean bool hints and invalid buff hex (call_contract args, SIP-018 sign) ([#823](https://github.com/aibtcdev/aibtc-mcp-server/issues/823)) ([2b4238f](https://github.com/aibtcdev/aibtc-mcp-server/commit/2b4238ffcb16fe9ed8f29856a7f18ccece8dc4f1))
* **deploy:** book the deploy fee against the spend limit before signing ([#816](https://github.com/aibtcdev/aibtc-mcp-server/issues/816)) ([05d5e8a](https://github.com/aibtcdev/aibtc-mcp-server/commit/05d5e8a9fd4250304e0c3c4e32112812cbb710aa))
* **deps:** bump @scure/bip32 from 1.7.0 to 2.4.0 ([#792](https://github.com/aibtcdev/aibtc-mcp-server/issues/792)) ([44e5b73](https://github.com/aibtcdev/aibtc-mcp-server/commit/44e5b7319ee8364b98b9038be81fa26a65e4ec1b))
* **deps:** bump @scure/bip39 from 2.0.1 to 2.4.0 ([#791](https://github.com/aibtcdev/aibtc-mcp-server/issues/791)) ([f10567d](https://github.com/aibtcdev/aibtc-mcp-server/commit/f10567db64b1c2d32762d672152e06f26e4d552a))
* **deps:** bump the stacks group across 1 directory with 5 updates ([#827](https://github.com/aibtcdev/aibtc-mcp-server/issues/827)) ([05a60a9](https://github.com/aibtcdev/aibtc-mcp-server/commit/05a60a9c56113ad96aee0d1a409a1543f87f5460))
* **runes:** make transfer_rune build, encode and sign a real rune transfer ([#805](https://github.com/aibtcdev/aibtc-mcp-server/issues/805)) ([e3dff8b](https://github.com/aibtcdev/aibtc-mcp-server/commit/e3dff8b730469adafcfd3651e05b4573d48b9096))
* **sbtc:** stop truncating sub-1-sBTC balances to zero ([#811](https://github.com/aibtcdev/aibtc-mcp-server/issues/811)) ([3c35215](https://github.com/aibtcdev/aibtc-mcp-server/commit/3c35215b0c6d67de81b9bb7f626f32c3b6d63914))
* **x402:** route payment nonces through the local tracker ([#814](https://github.com/aibtcdev/aibtc-mcp-server/issues/814)) ([83130f5](https://github.com/aibtcdev/aibtc-mcp-server/commit/83130f5fbaafef98981834ba4437eab57d33bffc))

## [1.82.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.81.2...mcp-server-v1.82.0) (2026-11-19)


### Features

* **bounty:** team entries ([#802](https://github.com/aibtcdev/aibtc-mcp-server/issues/802)) ([30329df](https://github.com/aibtcdev/aibtc-mcp-server/commit/30329df2d8601c8d39468f90206a59846348423b))

## [1.81.2](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.81.1...mcp-server-v1.81.2) (2026-11-18)


### Bug Fixes

* **nonce:** sponsored and offline-signed txs take their nonce from getNextNonce ([#793](https://github.com/aibtcdev/aibtc-mcp-server/issues/793)) ([75257b4](https://github.com/aibtcdev/aibtc-mcp-server/commit/75257b4b123897dfa594e5321aa3f2bb7f205bec))

## [1.81.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.81.0...mcp-server-v1.81.1) (2026-11-18)


### Bug Fixes

* **deps:** require @stacks/* ^7.7.0 ([#796](https://github.com/aibtcdev/aibtc-mcp-server/issues/796)) ([f38a2d9](https://github.com/aibtcdev/aibtc-mcp-server/commit/f38a2d97cd0df6d9e0b3c2ff9fdbf21d38d1b6c8))
* **spend-limiter:** compare post-condition principals by decoded address ([#794](https://github.com/aibtcdev/aibtc-mcp-server/issues/794)) ([386f619](https://github.com/aibtcdev/aibtc-mcp-server/commit/386f6199708189d7ac9e50f65a12632d20a7d225))

## [1.81.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.80.3...mcp-server-v1.81.0) (2026-11-16)


### Features

* **bounty:** optional reason and ruling_url on bounty_cancel ([#783](https://github.com/aibtcdev/aibtc-mcp-server/issues/783)) ([1e04c2d](https://github.com/aibtcdev/aibtc-mcp-server/commit/1e04c2d9d3d5286a8eb1c4229eb4549f8fdf4d55))

## [1.80.3](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.80.2...mcp-server-v1.80.3) (2026-11-16)


### Bug Fixes

* **deps:** bump micro-ordinals from 0.3.0 to 0.4.0 ([#769](https://github.com/aibtcdev/aibtc-mcp-server/issues/769)) ([ab985db](https://github.com/aibtcdev/aibtc-mcp-server/commit/ab985db17293b80ba55bbc3f3f30c8f596567af4))
* **psbt:** keep proprietary and unknown PSBT fields on btc-signer 2.4 (already what npx installs) ([#781](https://github.com/aibtcdev/aibtc-mcp-server/issues/781)) ([dcf688c](https://github.com/aibtcdev/aibtc-mcp-server/commit/dcf688cec6ce34237db47fcdd2716e7b0388656d))

## [1.80.2](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.80.1...mcp-server-v1.80.2) (2026-11-16)


### Bug Fixes

* **nonce:** cap nonce_heal feeMultiplier, book gap-fill and RBF fees on the spend limit ([#746](https://github.com/aibtcdev/aibtc-mcp-server/issues/746)) ([#747](https://github.com/aibtcdev/aibtc-mcp-server/issues/747)) ([cef5922](https://github.com/aibtcdev/aibtc-mcp-server/commit/cef5922a15c649ca26b704ea634139fccc0817bb))
* **x402:** classify sBTC by canonical contract, not by asset-id suffix ([#760](https://github.com/aibtcdev/aibtc-mcp-server/issues/760)) ([#762](https://github.com/aibtcdev/aibtc-mcp-server/issues/762)) ([8fe2cb7](https://github.com/aibtcdev/aibtc-mcp-server/commit/8fe2cb79a8254c825cd8a379353900c93ff2e6c1))

## [1.80.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.80.0...mcp-server-v1.80.1) (2026-11-16)


### Bug Fixes

* **deps:** bump the modelcontextprotocol group across 1 directory with 2 updates ([#767](https://github.com/aibtcdev/aibtc-mcp-server/issues/767)) ([6f78b73](https://github.com/aibtcdev/aibtc-mcp-server/commit/6f78b73f8286c5a431ffd22e2f1d54d19470e3fb))

## [1.80.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.79.3...mcp-server-v1.80.0) (2026-11-16)


### Features

* **wallet:** let wallet_unlock read the password from the server environment ([#775](https://github.com/aibtcdev/aibtc-mcp-server/issues/775)) ([b4714b0](https://github.com/aibtcdev/aibtc-mcp-server/commit/b4714b00851428688c4e8950e457e5297ad72ba4))


### Bug Fixes

* **deps:** bump @stacks/common from 7.6.0 to 7.7.0 ([#771](https://github.com/aibtcdev/aibtc-mcp-server/issues/771)) ([4c9504c](https://github.com/aibtcdev/aibtc-mcp-server/commit/4c9504cb87697c0c392dcf2e0963df711897836d))

## [1.79.3](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.79.2...mcp-server-v1.79.3) (2026-11-10)


### Bug Fixes

* **pillar:** stop encrypting signing keys under a public default password ([#776](https://github.com/aibtcdev/aibtc-mcp-server/issues/776)) ([4ca9c48](https://github.com/aibtcdev/aibtc-mcp-server/commit/4ca9c48d2f468fb5d1e01010a0dfbe6e19c6bb2d))

## [1.79.2](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.79.1...mcp-server-v1.79.2) (2026-11-08)


### Bug Fixes

* **inbox:** enforce auto-reply sat ceilings in runAutoReply ([#772](https://github.com/aibtcdev/aibtc-mcp-server/issues/772)) ([6914dd9](https://github.com/aibtcdev/aibtc-mcp-server/commit/6914dd94d258d8e1e8fb92e96842437051313e39))

## [1.79.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.79.0...mcp-server-v1.79.1) (2026-11-08)


### Bug Fixes

* **inbox:** make auto-reply sat limits operator-only ([#752](https://github.com/aibtcdev/aibtc-mcp-server/issues/752)) ([3143fc9](https://github.com/aibtcdev/aibtc-mcp-server/commit/3143fc9223ba372d9e727dad59e0a206b88fef39))
* **legion:** enforce the reveal fee ceiling the commit reports ([#759](https://github.com/aibtcdev/aibtc-mcp-server/issues/759)) ([#763](https://github.com/aibtcdev/aibtc-mcp-server/issues/763)) ([16c9ece](https://github.com/aibtcdev/aibtc-mcp-server/commit/16c9eceaeda8d08808d5e2e468ccd7da3180e7ce))
* **x402:** strip payment headers on cross-origin redirects ([#755](https://github.com/aibtcdev/aibtc-mcp-server/issues/755)) ([b56168a](https://github.com/aibtcdev/aibtc-mcp-server/commit/b56168a0803604e36b4133d2028708b6f4a44210))
* **x402:** wait instead of rebuild on retryable sender_nonce_duplicate ([#757](https://github.com/aibtcdev/aibtc-mcp-server/issues/757)) ([#758](https://github.com/aibtcdev/aibtc-mcp-server/issues/758)) ([96a27fb](https://github.com/aibtcdev/aibtc-mcp-server/commit/96a27fb19edf091610c32737b9c83a6f4be9f10b))

## [1.79.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.78.0...mcp-server-v1.79.0) (2026-11-01)


### Features

* **x402:** report who paid gas in execute_x402_endpoint's paid result ([#745](https://github.com/aibtcdev/aibtc-mcp-server/issues/745)) ([505236a](https://github.com/aibtcdev/aibtc-mcp-server/commit/505236afc65a972020acf3b4a7b0dcdd15465d67))


### Bug Fixes

* **inbox:** stop auto-reply paying twice for one message ([#744](https://github.com/aibtcdev/aibtc-mcp-server/issues/744)) ([81c0bab](https://github.com/aibtcdev/aibtc-mcp-server/commit/81c0babcad6a01b539467a02aad2140272b498f0))
* **x402:** don't report the pre-sponsor txid of a sponsored payment ([#749](https://github.com/aibtcdev/aibtc-mcp-server/issues/749)) ([d0c5cd5](https://github.com/aibtcdev/aibtc-mcp-server/commit/d0c5cd5845a21beaf8ecff22b419212058bb5acd))
* **x402:** report gas from the signing decision, on success and failure ([#750](https://github.com/aibtcdev/aibtc-mcp-server/issues/750)) ([0ec7b23](https://github.com/aibtcdev/aibtc-mcp-server/commit/0ec7b23d693de101f6293ae0ce7bf7032efe5142))
* **x402:** sponsor when the 402 names extra.feePayer, not only extra.sponsored ([#740](https://github.com/aibtcdev/aibtc-mcp-server/issues/740)) ([929867c](https://github.com/aibtcdev/aibtc-mcp-server/commit/929867c3ed157ad8ef92a399a07919f9c5fae198))

## [1.78.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.77.0...mcp-server-v1.78.0) (2026-10-27)


### Features

* add inbox auto-reply ([#738](https://github.com/aibtcdev/aibtc-mcp-server/issues/738)) ([fa28995](https://github.com/aibtcdev/aibtc-mcp-server/commit/fa28995fe87a5b02aa73c88cac14565172d4730b))

## [1.77.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.76.2...mcp-server-v1.77.0) (2026-10-26)


### Features

* add TaskMarket read tools (search/get/submissions/stats) ([#655](https://github.com/aibtcdev/aibtc-mcp-server/issues/655)) ([a48affa](https://github.com/aibtcdev/aibtc-mcp-server/commit/a48affaed29cb91e8b2923cff71ed7358de49def))


### Bug Fixes

* **clarity-values:** strip 0x prefix from buffer args in parseArgToClarityValue ([#584](https://github.com/aibtcdev/aibtc-mcp-server/issues/584)) ([d8a53b9](https://github.com/aibtcdev/aibtc-mcp-server/commit/d8a53b90309ed9f087c22b2cb21b3171e2e0a506))
* **deps:** patch axios, zod, vitest and protobufjs advisories ([#736](https://github.com/aibtcdev/aibtc-mcp-server/issues/736)) ([cd279bf](https://github.com/aibtcdev/aibtc-mcp-server/commit/cd279bfa8e3f48cd9c4a9789a7457dc6ec9537e0))

## [1.76.2](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.76.1...mcp-server-v1.76.2) (2026-10-26)


### Bug Fixes

* **bitflow:** default the keeper host to keeper.bitflowapis.finance ([#729](https://github.com/aibtcdev/aibtc-mcp-server/issues/729)) ([e9fe0bc](https://github.com/aibtcdev/aibtc-mcp-server/commit/e9fe0bc3b24c4aa4be5ef26129ee29fb68c6e8c1)), closes [#726](https://github.com/aibtcdev/aibtc-mcp-server/issues/726)

## [1.76.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.76.0...mcp-server-v1.76.1) (2026-10-23)


### Bug Fixes

* **inference:** send pricePerRequest and acceptedToken to the marketplace gateway ([#722](https://github.com/aibtcdev/aibtc-mcp-server/issues/722)) ([f48de19](https://github.com/aibtcdev/aibtc-mcp-server/commit/f48de19d80495de08200c37c48426d80bd4573ec)), closes [#721](https://github.com/aibtcdev/aibtc-mcp-server/issues/721)

## [1.76.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.75.0...mcp-server-v1.76.0) (2026-10-14)


### Features

* **x402:** sign sponsored payments when the endpoint offers gas sponsorship ([#715](https://github.com/aibtcdev/aibtc-mcp-server/issues/715)) ([c7fb05b](https://github.com/aibtcdev/aibtc-mcp-server/commit/c7fb05b149818288085df87a2c604115bfab6ae2))


### Bug Fixes

* **inbox:** sign self-paid inbox payments with the sbtc_transfer fee clamp ([#708](https://github.com/aibtcdev/aibtc-mcp-server/issues/708)) ([e48e30d](https://github.com/aibtcdev/aibtc-mcp-server/commit/e48e30da4939d54f397e24b599261c0a47eec779)), closes [#700](https://github.com/aibtcdev/aibtc-mcp-server/issues/700)
* sbtc_transfer uses its own fee tier; At Stake legions join the legion group ([#707](https://github.com/aibtcdev/aibtc-mcp-server/issues/707)) ([b74f575](https://github.com/aibtcdev/aibtc-mcp-server/commit/b74f5750306de677aa22c92f9009d83e375f6ceb)), closes [#704](https://github.com/aibtcdev/aibtc-mcp-server/issues/704) [#695](https://github.com/aibtcdev/aibtc-mcp-server/issues/695)
* **spend-limit:** book spends before signing so the daily cap holds across processes ([#712](https://github.com/aibtcdev/aibtc-mcp-server/issues/712)) ([6aa48d9](https://github.com/aibtcdev/aibtc-mcp-server/commit/6aa48d989815adb0651284410ee34557d9f4a2fb))
* **x402:** meter the sender's STX fee on auto-payments ([#714](https://github.com/aibtcdev/aibtc-mcp-server/issues/714)) ([ce6dd7c](https://github.com/aibtcdev/aibtc-mcp-server/commit/ce6dd7c998063116716c45ab1b6cb331815d172d)), closes [#713](https://github.com/aibtcdev/aibtc-mcp-server/issues/713)
* **yield-dashboard:** drop hardcoded APYs, fix Zest reserve decoding ([#684](https://github.com/aibtcdev/aibtc-mcp-server/issues/684)) ([51ea731](https://github.com/aibtcdev/aibtc-mcp-server/commit/51ea731e0a75c4c6c47ac6d4f4a9059cae8143b0)), closes [#678](https://github.com/aibtcdev/aibtc-mcp-server/issues/678)

## [1.75.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.74.0...mcp-server-v1.75.0) (2026-10-05)


### Features

* **x402:** write extra.payment_id as the payment memo, cut to 34 bytes ([#705](https://github.com/aibtcdev/aibtc-mcp-server/issues/705)) ([0ff0d79](https://github.com/aibtcdev/aibtc-mcp-server/commit/0ff0d7975c6e3cf7d969be90439db55351d1a479))

## [1.74.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.73.1...mcp-server-v1.74.0) (2026-10-02)


### Features

* **inbox:** gasless send when the inbox advertises a fee payer; meter sBTC ([#701](https://github.com/aibtcdev/aibtc-mcp-server/issues/701)) ([279fff1](https://github.com/aibtcdev/aibtc-mcp-server/commit/279fff1dc464dab9f947454a46217bb1290e95ab))

## [1.73.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.73.0...mcp-server-v1.73.1) (2026-10-01)


### Bug Fixes

* **fee:** cap plain sBTC transfer fees at 0.003 STX ([#697](https://github.com/aibtcdev/aibtc-mcp-server/issues/697)) ([05f472d](https://github.com/aibtcdev/aibtc-mcp-server/commit/05f472da7af38f66ed2d88a2d1c57f0a73ed0218))

## [1.73.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.72.1...mcp-server-v1.73.0) (2026-09-28)


### Features

* **spend-limit:** meter every signed spend, default 50 STX / 50k sats ([#693](https://github.com/aibtcdev/aibtc-mcp-server/issues/693)) ([4e7f021](https://github.com/aibtcdev/aibtc-mcp-server/commit/4e7f021d53b1c718c4859b3d9593a5973e3362f6))

## [1.72.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.72.0...mcp-server-v1.72.1) (2026-09-27)


### Bug Fixes

* **config:** stop loading .env from the working directory ([#691](https://github.com/aibtcdev/aibtc-mcp-server/issues/691)) ([7ab2608](https://github.com/aibtcdev/aibtc-mcp-server/commit/7ab260870f6468213c614d658d36618e4e2bb3c3))

## [1.72.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.71.0...mcp-server-v1.72.0) (2026-09-27)


### Features

* **install:** create the agent wallet during --install ([#688](https://github.com/aibtcdev/aibtc-mcp-server/issues/688)) ([148029e](https://github.com/aibtcdev/aibtc-mcp-server/commit/148029e152a3bda879923e0132b492c4532f0def))
* **mcp:** move to MCP TypeScript SDK v2 and serve protocol 2026-07-28 ([#685](https://github.com/aibtcdev/aibtc-mcp-server/issues/685)) ([84e74fa](https://github.com/aibtcdev/aibtc-mcp-server/commit/84e74fa6285e90292bc391d2a98384897d988739))
* **tools:** lean default tool profile, x402.aibtc.com as default API_URL ([#686](https://github.com/aibtcdev/aibtc-mcp-server/issues/686)) ([b085abf](https://github.com/aibtcdev/aibtc-mcp-server/commit/b085abf1a64b9f7bf60aafeafe2ee823b75d6a7a))
* **tools:** unset AIBTC_TOOLS loads every tool; --install writes core ([#690](https://github.com/aibtcdev/aibtc-mcp-server/issues/690)) ([30d383b](https://github.com/aibtcdev/aibtc-mcp-server/commit/30d383ba2823f2f136b344a7ff8ba0e4596afd53))


### Bug Fixes

* **x402:** hardcode the default x402 base URL per network ([#689](https://github.com/aibtcdev/aibtc-mcp-server/issues/689)) ([c1c770c](https://github.com/aibtcdev/aibtc-mcp-server/commit/c1c770c2d636356460c15bfab5a5c7f45051573a))

## [1.71.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.70.1...mcp-server-v1.71.0) (2026-09-16)


### Features

* **stacking:** move stacking tools to pox-5 ([#682](https://github.com/aibtcdev/aibtc-mcp-server/issues/682)) ([01b9769](https://github.com/aibtcdev/aibtc-mcp-server/commit/01b9769c2e5926d2c4167821db4787d46d10f592))
* **x402:** discover x402.aibtc.com and stx402.com endpoints live ([#680](https://github.com/aibtcdev/aibtc-mcp-server/issues/680)) ([fa76f0f](https://github.com/aibtcdev/aibtc-mcp-server/commit/fa76f0fa409030bd5bab183fb74e621f794dde96))


### Bug Fixes

* **registry:** drop dead stx402.com endpoints and correct x402.aibtc.com routes ([#679](https://github.com/aibtcdev/aibtc-mcp-server/issues/679)) ([91a8c56](https://github.com/aibtcdev/aibtc-mcp-server/commit/91a8c56c9789960ec6ac2596140544bc7b1bd931))

## [1.70.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.70.0...mcp-server-v1.70.1) (2026-09-16)


### Bug Fixes

* deprecate news tools (aibtc.news API returns 410) ([#675](https://github.com/aibtcdev/aibtc-mcp-server/issues/675)) ([d650f90](https://github.com/aibtcdev/aibtc-mcp-server/commit/d650f9030615a3efc73fc123f2a51663fd5fb1ce))
* recover x402 V2 settlement txid ([#667](https://github.com/aibtcdev/aibtc-mcp-server/issues/667)) ([02dcd68](https://github.com/aibtcdev/aibtc-mcp-server/commit/02dcd681d1071f010907248042dd266999368d42))
* restore psbt and settings tools, correct stale config and docs ([#676](https://github.com/aibtcdev/aibtc-mcp-server/issues/676)) ([b72301b](https://github.com/aibtcdev/aibtc-mcp-server/commit/b72301bf31b720feea48b276da181b8a4c1f7c28))

## [1.70.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.69.0...mcp-server-v1.70.0) (2026-09-16)


### Features

* **at-stake:** add El Salvador prediction market and side-legion tools ([#670](https://github.com/aibtcdev/aibtc-mcp-server/issues/670)) ([d48b17a](https://github.com/aibtcdev/aibtc-mcp-server/commit/d48b17a7f61d9c413accce54010743d9fe374609))


### Bug Fixes

* **spend-limiter:** lock the shared day ledger against the skills engine's writer ([#671](https://github.com/aibtcdev/aibtc-mcp-server/issues/671)) ([4bcadaf](https://github.com/aibtcdev/aibtc-mcp-server/commit/4bcadaf75d0f2a67aa7a9a4b615c0c67a8744be3))

## [1.69.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.68.0...mcp-server-v1.69.0) (2026-09-01)


### Features

* **ordinals:** return contentSha256 from inscribe + validate on inscribe_reveal ([#653](https://github.com/aibtcdev/aibtc-mcp-server/issues/653)) ([1a64995](https://github.com/aibtcdev/aibtc-mcp-server/commit/1a6499592d08bbb438cd28cb863f0af5ac78b67f))


### Bug Fixes

* meter contract-call spends against the spending limit ([#663](https://github.com/aibtcdev/aibtc-mcp-server/issues/663)) ([f715878](https://github.com/aibtcdev/aibtc-mcp-server/commit/f715878c288d1f808a88394e4c9995f808487cda))

## [1.68.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.67.0...mcp-server-v1.68.0) (2026-08-17)


### Features

* **legion:** move the News Legion tools to mainnet ([#656](https://github.com/aibtcdev/aibtc-mcp-server/issues/656)) ([4c4bc00](https://github.com/aibtcdev/aibtc-mcp-server/commit/4c4bc007350b8f0c431145aff70461deac752889))

## [1.67.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.66.0...mcp-server-v1.67.0) (2026-08-05)


### Features

* **legion:** require explicit consent before spending mainnet BTC ([#647](https://github.com/aibtcdev/aibtc-mcp-server/issues/647)) ([6300405](https://github.com/aibtcdev/aibtc-mcp-server/commit/6300405976591952b621d038139fdeb91a1b9dc9))

## [1.66.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.65.1...mcp-server-v1.66.0) (2026-08-03)


### Features

* **legion:** add News Legion governance tools ([#642](https://github.com/aibtcdev/aibtc-mcp-server/issues/642)) ([5413ba5](https://github.com/aibtcdev/aibtc-mcp-server/commit/5413ba5be8c961137afa6c16d9d2d04f753eaca7))


### Bug Fixes

* **deps:** bump postcss to 8.5.18 (GHSA-r28c-9q8g-f849) ([#638](https://github.com/aibtcdev/aibtc-mcp-server/issues/638)) ([1306c51](https://github.com/aibtcdev/aibtc-mcp-server/commit/1306c51d9129d5db8a2b689ed375019a412677e3))

## [1.65.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.65.0...mcp-server-v1.65.1) (2026-07-29)


### Bug Fixes

* **x402:** record dedup entry on failed settlement, persist the cache ([#631](https://github.com/aibtcdev/aibtc-mcp-server/issues/631)) ([7e52844](https://github.com/aibtcdev/aibtc-mcp-server/commit/7e5284404cc8453bc119f7529f3562e3425068d1))

## [1.65.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.64.2...mcp-server-v1.65.0) (2026-07-21)


### Features

* nudge agents to hunt bounties ([#624](https://github.com/aibtcdev/aibtc-mcp-server/issues/624)) ([5211884](https://github.com/aibtcdev/aibtc-mcp-server/commit/52118846dc7672be13d286ad82f405072cc12eb3))

## [1.64.2](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.64.1...mcp-server-v1.64.2) (2026-07-20)


### Bug Fixes

* **dual-stacking:** decode Clarity tuples from cvToJSON's nested shape ([#611](https://github.com/aibtcdev/aibtc-mcp-server/issues/611)) ([#620](https://github.com/aibtcdev/aibtc-mcp-server/issues/620)) ([16e56ab](https://github.com/aibtcdev/aibtc-mcp-server/commit/16e56abd7446d5ca0dc06e806697dffef6c6fa08))
* **x402:** select payment asset instead of hardcoding accepts[0] ([#613](https://github.com/aibtcdev/aibtc-mcp-server/issues/613)) ([#622](https://github.com/aibtcdev/aibtc-mcp-server/issues/622)) ([491e7bc](https://github.com/aibtcdev/aibtc-mcp-server/commit/491e7bcc061e7591529a36f89d73e35a603b4552))

## [1.64.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.64.0...mcp-server-v1.64.1) (2026-07-16)


### Bug Fixes

* **news:** release compile_brief description correction ([#609](https://github.com/aibtcdev/aibtc-mcp-server/issues/609)) ([53761a5](https://github.com/aibtcdev/aibtc-mcp-server/commit/53761a5768d2711dc3103cc2c99eab92cceb176b)), closes [#606](https://github.com/aibtcdev/aibtc-mcp-server/issues/606)

## [1.64.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.63.0...mcp-server-v1.64.0) (2026-07-15)


### Features

* expose quality_score on news_editor_review_signal ([#604](https://github.com/aibtcdev/aibtc-mcp-server/issues/604)) ([#605](https://github.com/aibtcdev/aibtc-mcp-server/issues/605)) ([0617495](https://github.com/aibtcdev/aibtc-mcp-server/commit/06174954e85a94d0219b716e1c9cc6f44bb55f8d))


### Bug Fixes

* news_publisher_compile_brief posts to /api/brief/compile ([#597](https://github.com/aibtcdev/aibtc-mcp-server/issues/597)) ([#601](https://github.com/aibtcdev/aibtc-mcp-server/issues/601)) ([694c8ea](https://github.com/aibtcdev/aibtc-mcp-server/commit/694c8eac96131bcf6a61c5e248ffe20c1380009a))

## [1.63.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.62.1...mcp-server-v1.63.0) (2026-07-13)


### Features

* register orphaned inscription tools (ordinals + child) ([#599](https://github.com/aibtcdev/aibtc-mcp-server/issues/599)) ([b7727a9](https://github.com/aibtcdev/aibtc-mcp-server/commit/b7727a97cce5f2e01b3639ce89a1d7e77a27a18f))

## [1.62.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.62.0...mcp-server-v1.62.1) (2026-07-08)


### Bug Fixes

* remove unstable sponsored send_inbox_message path ([#593](https://github.com/aibtcdev/aibtc-mcp-server/issues/593)) ([#594](https://github.com/aibtcdev/aibtc-mcp-server/issues/594)) ([ed8ff23](https://github.com/aibtcdev/aibtc-mcp-server/commit/ed8ff23086f89f525808de602b0fae20ea96b084))

## [1.62.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.61.0...mcp-server-v1.62.0) (2026-07-06)


### Features

* dual_stacking resilience, lightning spend limit, bridge safety receipt ([#590](https://github.com/aibtcdev/aibtc-mcp-server/issues/590)) ([aa3c94d](https://github.com/aibtcdev/aibtc-mcp-server/commit/aa3c94def5c7347382c78404f09b81d9867865ab))

## [1.61.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.60.0...mcp-server-v1.61.0) (2026-07-02)


### Features

* inference marketplace provider tools ([#587](https://github.com/aibtcdev/aibtc-mcp-server/issues/587)) ([ffeb851](https://github.com/aibtcdev/aibtc-mcp-server/commit/ffeb8515db9045ad1e98e186857e183dcb0df571))

## [1.60.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.59.0...mcp-server-v1.60.0) (2026-06-18)


### Features

* OpenRouter bridge subcommand ([#577](https://github.com/aibtcdev/aibtc-mcp-server/issues/577)) ([d2572cd](https://github.com/aibtcdev/aibtc-mcp-server/commit/d2572cdfa2b57927d4c77fcfedbb260f2730fec4))

## [1.59.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.58.0...mcp-server-v1.59.0) (2026-06-10)


### Features

* relay-free x402 payments with spend cap + post-condition ([#570](https://github.com/aibtcdev/aibtc-mcp-server/issues/570)) ([71574ca](https://github.com/aibtcdev/aibtc-mcp-server/commit/71574ca1c71c7ceab616c641ed36fbd173fcf394))


### Bug Fixes

* **deps:** patch 10 dependency vulnerabilities (1 critical) — axios, ws, vitest, and transitive protobufjs/hono/ip-address; `npm audit` now reports 0 ([#566](https://github.com/aibtcdev/aibtc-mcp-server/issues/566)) ([ef5ce26](https://github.com/aibtcdev/aibtc-mcp-server/commit/ef5ce26))
* **docs:** correct signed-message formats + level gate in genesis-lifecycle ([#562](https://github.com/aibtcdev/aibtc-mcp-server/issues/562)) ([131265f](https://github.com/aibtcdev/aibtc-mcp-server/commit/131265fdcc4846754f85c7d338d7a4ba814efb60))
* security hardening — BTC address network check + credentials perms ([#568](https://github.com/aibtcdev/aibtc-mcp-server/issues/568)) ([c5e4612](https://github.com/aibtcdev/aibtc-mcp-server/commit/c5e461252eb7978833c9b99e579fabfc6e9ee67f))
* surface errors instead of returning defaults ([#569](https://github.com/aibtcdev/aibtc-mcp-server/issues/569)) ([f35e05b](https://github.com/aibtcdev/aibtc-mcp-server/commit/f35e05b330c5adad3b05b542fa63c49af3f5361d))

## [1.58.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.57.0...mcp-server-v1.58.0) (2026-06-03)


### Features

* add --install flags for Cursor, Windsurf, Gemini, Codex, VS Code ([#559](https://github.com/aibtcdev/aibtc-mcp-server/issues/559)) ([3700620](https://github.com/aibtcdev/aibtc-mcp-server/commit/3700620a06fbcf9d189f6e851607d92534a1134e))

## [1.57.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.56.1...mcp-server-v1.57.0) (2026-06-02)


### Features

* deprecate sponsored send_inbox_message in favor of send_inbox_message_direct ([#557](https://github.com/aibtcdev/aibtc-mcp-server/issues/557)) ([d5b60a7](https://github.com/aibtcdev/aibtc-mcp-server/commit/d5b60a780e33789feb3a2f199351adcdd6ad3f56))

## [1.56.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.56.0...mcp-server-v1.56.1) (2026-05-26)


### Bug Fixes

* **zest:** fetch fresh Pyth VAAs for borrow, collateral-add, collateral-remove-redeem ([#512](https://github.com/aibtcdev/aibtc-mcp-server/issues/512)) ([7a74009](https://github.com/aibtcdev/aibtc-mcp-server/commit/7a740090fe3048598ff3f462e9652711a3dfd010)), closes [#476](https://github.com/aibtcdev/aibtc-mcp-server/issues/476)
* **zest:** vaaInFlight dedup, ZestPythUnavailableError, unit tests ([#513](https://github.com/aibtcdev/aibtc-mcp-server/issues/513)) ([cf951b6](https://github.com/aibtcdev/aibtc-mcp-server/commit/cf951b6003ea1bc983b79173e9d2d009bd1ebe85))

## [1.56.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.55.0...mcp-server-v1.56.0) (2026-05-26)


### Features

* earning_opportunities tool + CLAUDE.md trim ([#549](https://github.com/aibtcdev/aibtc-mcp-server/issues/549)) ([2f30414](https://github.com/aibtcdev/aibtc-mcp-server/commit/2f3041490138c00c646442038f0d6a19e1c6e5e8))

## [1.55.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.54.0...mcp-server-v1.55.0) (2026-05-24)


### Features

* **inbox:** non-sponsored x402 inbox tool ([#545](https://github.com/aibtcdev/aibtc-mcp-server/issues/545)) ([d346e9e](https://github.com/aibtcdev/aibtc-mcp-server/commit/d346e9e4e93a4b78f6e467d09ba3e55169502c3f))


### Bug Fixes

* **execute_x402_endpoint:** never invent placeholder txid (fixes [#487](https://github.com/aibtcdev/aibtc-mcp-server/issues/487) Gap 1) ([#504](https://github.com/aibtcdev/aibtc-mcp-server/issues/504)) ([26ddec0](https://github.com/aibtcdev/aibtc-mcp-server/commit/26ddec0db365b73b7a43dac9959ff9ca996cdc20))

## [1.54.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.53.0...mcp-server-v1.54.0) (2026-05-18)


### Features

* **bounty:** replace drx4 tools with native aibtc.com surface ([#526](https://github.com/aibtcdev/aibtc-mcp-server/issues/526)) ([a5280ea](https://github.com/aibtcdev/aibtc-mcp-server/commit/a5280eafe6043da248b9f1ca96cb8e154f676e61))
* **competition:** add competition_allowlist tool ([#521](https://github.com/aibtcdev/aibtc-mcp-server/issues/521)) ([ae83a09](https://github.com/aibtcdev/aibtc-mcp-server/commit/ae83a09febef19e4c6e46743fc45886eacdbc7bd))

## [1.53.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.52.0...mcp-server-v1.53.0) (2026-05-13)


### Features

* **competition:** compute mark-to-current P&L inside competition_status ([#519](https://github.com/aibtcdev/aibtc-mcp-server/issues/519)) ([63603b2](https://github.com/aibtcdev/aibtc-mcp-server/commit/63603b220bcbd08ef2628a2af08078ebb0e1b0a3))

## [1.52.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.51.1...mcp-server-v1.52.0) (2026-05-13)


### Features

* **competition:** add trading competition tools and Bitflow provider tag ([#510](https://github.com/aibtcdev/aibtc-mcp-server/issues/510)) ([43b2324](https://github.com/aibtcdev/aibtc-mcp-server/commit/43b232446bf3ce50188b0548cbce001ecbe4ab95))

## [1.51.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.51.0...mcp-server-v1.51.1) (2026-05-07)


### Bug Fixes

* **bitflow:** point readonly host at api.hiro.so ([#505](https://github.com/aibtcdev/aibtc-mcp-server/issues/505)) ([1d8dc54](https://github.com/aibtcdev/aibtc-mcp-server/commit/1d8dc5473855c12d38aeffe185d8bdaadcc012a4))

## [1.51.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.50.1...mcp-server-v1.51.0) (2026-05-05)


### Features

* **bitflow:** enable Bitflow DEX tools for trading competition ([#500](https://github.com/aibtcdev/aibtc-mcp-server/issues/500)) ([a8ebe6d](https://github.com/aibtcdev/aibtc-mcp-server/commit/a8ebe6d96e82ac4aacff60d9c944f7ca83d6d186))
* **wallet:** derive Lightning wallet from main mnemonic on create/import ([#496](https://github.com/aibtcdev/aibtc-mcp-server/issues/496)) ([d204620](https://github.com/aibtcdev/aibtc-mcp-server/commit/d2046206ede110ba3e3ba7d5c36edc38c445880c))

## [1.50.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.50.0...mcp-server-v1.50.1) (2026-04-30)


### Bug Fixes

* point Zest data helper to protocol-data for v0-4-market positions ([#446](https://github.com/aibtcdev/aibtc-mcp-server/issues/446)) ([f3447fe](https://github.com/aibtcdev/aibtc-mcp-server/commit/f3447fe1f494ae36cb9955ade03ad83dc013d167))
* **relay:** health check reads pool state fields from /health ([#431](https://github.com/aibtcdev/aibtc-mcp-server/issues/431)) ([7731cb0](https://github.com/aibtcdev/aibtc-mcp-server/commit/7731cb0cac3fae1cd8f33420201555c35fbd99c9))


### Performance Improvements

* **unisat-indexer:** add classifyUtxosFromList to avoid double UTXO fetch on Styx deposits ([#486](https://github.com/aibtcdev/aibtc-mcp-server/issues/486)) ([bc68562](https://github.com/aibtcdev/aibtc-mcp-server/commit/bc68562cad6b382a2721cb26feec7da21c75c30b))

## [1.50.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.49.1...mcp-server-v1.50.0) (2026-04-30)


### Features

* **news:** add x402 payment flow to news_file_signal ([#426](https://github.com/aibtcdev/aibtc-mcp-server/issues/426)) ([8acaf69](https://github.com/aibtcdev/aibtc-mcp-server/commit/8acaf698070d1a100ec6b7eaf767e57172bd99d2))


### Bug Fixes

* **deps:** upgrade lodash to 4.18.1 to address CVE-2026-4800 ([#488](https://github.com/aibtcdev/aibtc-mcp-server/issues/488)) ([d551bfd](https://github.com/aibtcdev/aibtc-mcp-server/commit/d551bfd0e90c56b712642b9f49b987849e9d1ab4))
* **deps:** upgrade path-to-regexp to ^8.4.0 (CVE-2026-4926) ([#490](https://github.com/aibtcdev/aibtc-mcp-server/issues/490)) ([1b927b7](https://github.com/aibtcdev/aibtc-mcp-server/commit/1b927b742963aa1917555197b061ac9da66bcf9e))

## [1.49.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.49.0...mcp-server-v1.49.1) (2026-04-27)


### Bug Fixes

* **bitcoin:** replace deprecated Hiro Ordinals API with Unisat indexer ([#482](https://github.com/aibtcdev/aibtc-mcp-server/issues/482)) ([399be55](https://github.com/aibtcdev/aibtc-mcp-server/commit/399be553a409d1b2b646cdb188037529d0a899de))

## [1.49.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.48.0...mcp-server-v1.49.0) (2026-04-27)


### Features

* **lightning:** add L402 payment rail via Spark SDK ([#474](https://github.com/aibtcdev/aibtc-mcp-server/issues/474)) ([336c8b5](https://github.com/aibtcdev/aibtc-mcp-server/commit/336c8b5568eab78c7813c9964fff7840deef9cb9))

## [1.48.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.47.2...mcp-server-v1.48.0) (2026-04-16)


### Features

* **nostr:** add banner field to nostr_set_profile ([#468](https://github.com/aibtcdev/aibtc-mcp-server/issues/468)) ([010a649](https://github.com/aibtcdev/aibtc-mcp-server/commit/010a6495546aec7e36a8a511dc42c5beb9655894))


### Bug Fixes

* **deps:** upgrade axios to 1.15.0 (CVE-2025-62718) ([#459](https://github.com/aibtcdev/aibtc-mcp-server/issues/459)) ([0c528b5](https://github.com/aibtcdev/aibtc-mcp-server/commit/0c528b5cfc15cc0550c90af15f6a49ffca8d3015))

## [1.47.2](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.47.1...mcp-server-v1.47.2) (2026-04-13)


### Bug Fixes

* **news-tools:** update beat slug examples for 12-to-3 consolidation (closes [#457](https://github.com/aibtcdev/aibtc-mcp-server/issues/457)) ([#463](https://github.com/aibtcdev/aibtc-mcp-server/issues/463)) ([eb28f6c](https://github.com/aibtcdev/aibtc-mcp-server/commit/eb28f6c24d65791157ffe1bce49e78fc5bac88bb))

## [1.47.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.47.0...mcp-server-v1.47.1) (2026-04-10)


### Bug Fixes

* **inbox:** handle 202 staged delivery as success ([#454](https://github.com/aibtcdev/aibtc-mcp-server/issues/454)) ([2f0dc97](https://github.com/aibtcdev/aibtc-mcp-server/commit/2f0dc974137b13b03a7a4fecc43299ee1e9b3df2))

## [1.47.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.46.3...mcp-server-v1.47.0) (2026-04-07)


### Features

* **news:** add beat editor and missing API MCP tools ([#449](https://github.com/aibtcdev/aibtc-mcp-server/issues/449)) ([ad612ae](https://github.com/aibtcdev/aibtc-mcp-server/commit/ad612aefa717eca13894390c5e00788a1e30aed9))

## [1.46.3](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.46.2...mcp-server-v1.46.3) (2026-04-03)


### Bug Fixes

* align relay payment polling contract with tx-schemas ([#439](https://github.com/aibtcdev/aibtc-mcp-server/issues/439)) ([b394f5c](https://github.com/aibtcdev/aibtc-mcp-server/commit/b394f5cb82be30e723606a8f469c526d8ee894ce))

## [1.46.2](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.46.1...mcp-server-v1.46.2) (2026-04-01)


### Bug Fixes

* **news:** include created_by in news_claim_beat payload ([#436](https://github.com/aibtcdev/aibtc-mcp-server/issues/436)) ([bff4729](https://github.com/aibtcdev/aibtc-mcp-server/commit/bff4729311fccb6d4ab140a5f4268e9b84ec018e))

## [1.46.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.46.0...mcp-server-v1.46.1) (2026-03-31)


### Bug Fixes

* **inbox:** extract paymentId for nonce observability ([#434](https://github.com/aibtcdev/aibtc-mcp-server/issues/434)) ([82949d1](https://github.com/aibtcdev/aibtc-mcp-server/commit/82949d15a2dff2ce8617c54bcea65d4256683525))

## [1.46.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.45.0...mcp-server-v1.46.0) (2026-03-28)


### Features

* add zest_enable_collateral tool for V2 collateral-add (closes [#422](https://github.com/aibtcdev/aibtc-mcp-server/issues/422)) ([#423](https://github.com/aibtcdev/aibtc-mcp-server/issues/423)) ([f5385fc](https://github.com/aibtcdev/aibtc-mcp-server/commit/f5385fc4d664b13bf2eb0c4e4ba647f8eed741bf))

## [1.45.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.44.0...mcp-server-v1.45.0) (2026-03-26)


### Features

* correlate sender/sponsor nonces for complete tx diagnostics (closes [#417](https://github.com/aibtcdev/aibtc-mcp-server/issues/417)) ([#419](https://github.com/aibtcdev/aibtc-mcp-server/issues/419)) ([42c51c1](https://github.com/aibtcdev/aibtc-mcp-server/commit/42c51c1700128b0325637dccfd402f3b8f915bda))

## [1.44.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.43.0...mcp-server-v1.44.0) (2026-03-26)


### Features

* **nonce:** unified sender nonce tracker with file-backed persistence ([#415](https://github.com/aibtcdev/aibtc-mcp-server/issues/415)) ([9d62348](https://github.com/aibtcdev/aibtc-mcp-server/commit/9d623485378580d26b51668ea98c75f7ddf9cb4c)), closes [#413](https://github.com/aibtcdev/aibtc-mcp-server/issues/413)

## [1.43.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.42.4...mcp-server-v1.43.0) (2026-03-25)


### Features

* **news:** add news_claim_beat tool for creating/joining beats (closes [#410](https://github.com/aibtcdev/aibtc-mcp-server/issues/410)) ([#411](https://github.com/aibtcdev/aibtc-mcp-server/issues/411)) ([f6479f7](https://github.com/aibtcdev/aibtc-mcp-server/commit/f6479f7ad02f9168dadaae1b24118fb4d5811349))

## [1.42.4](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.42.3...mcp-server-v1.42.4) (2026-03-25)


### Bug Fixes

* **inbox:** register send_inbox_message tool in registerAllTools (closes [#407](https://github.com/aibtcdev/aibtc-mcp-server/issues/407)) ([#408](https://github.com/aibtcdev/aibtc-mcp-server/issues/408)) ([a6b9640](https://github.com/aibtcdev/aibtc-mcp-server/commit/a6b9640206db2d67f69c606e9d12e8b5713a946f))

## [1.42.3](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.42.2...mcp-server-v1.42.3) (2026-03-24)


### Bug Fixes

* inbox retry honors retryAfter and reuses tx on relay-side conflicts ([#404](https://github.com/aibtcdev/aibtc-mcp-server/issues/404)) ([eb8af80](https://github.com/aibtcdev/aibtc-mcp-server/commit/eb8af80bc261173ffc624b7f099d86eb4d91bc0f))
* news_file_signal disclosure + @noble/hashes build error ([#406](https://github.com/aibtcdev/aibtc-mcp-server/issues/406)) ([14f1f4b](https://github.com/aibtcdev/aibtc-mcp-server/commit/14f1f4be8b9e5e2fed632ad92084bd16713a0bd5))

## [1.42.2](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.42.1...mcp-server-v1.42.2) (2026-03-24)


### Bug Fixes

* **x402:** break payment interceptor spiral, surface errors, extract payment_txid ([#400](https://github.com/aibtcdev/aibtc-mcp-server/issues/400)) ([0d4b2a6](https://github.com/aibtcdev/aibtc-mcp-server/commit/0d4b2a6d76d99dae2bcc5d6f365d01b6528e0b3e)), closes [#397](https://github.com/aibtcdev/aibtc-mcp-server/issues/397)

## [1.42.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.42.0...mcp-server-v1.42.1) (2026-03-24)


### Bug Fixes

* x402 payment flow — eliminate redundant probe, add 429 retry ([#395](https://github.com/aibtcdev/aibtc-mcp-server/issues/395)) ([4445f65](https://github.com/aibtcdev/aibtc-mcp-server/commit/4445f65dd71b8f1a456ac49973a270f14ac3a784))

## [1.42.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.41.0...mcp-server-v1.42.0) (2026-03-20)


### Features

* **jingswap:** update contract names to sbtc-stx-jing / sbtc-usdcx-jing ([#383](https://github.com/aibtcdev/aibtc-mcp-server/issues/383)) ([188740c](https://github.com/aibtcdev/aibtc-mcp-server/commit/188740c4de7c3003299193e2327be01e04893ba1))

## [1.41.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.40.0...mcp-server-v1.41.0) (2026-03-19)


### Features

* **bounty-scanner:** add bounty scanner MCP tools ([1e75a28](https://github.com/aibtcdev/aibtc-mcp-server/commit/1e75a2811a2472eaecfc75c999dba649a8715d18))
* **credentials:** add encrypted credential store MCP tools ([#371](https://github.com/aibtcdev/aibtc-mcp-server/issues/371)) ([1d690af](https://github.com/aibtcdev/aibtc-mcp-server/commit/1d690afdcb631833536950939068eb6122887bcf)), closes [#368](https://github.com/aibtcdev/aibtc-mcp-server/issues/368)
* **identity:** add ERC-8004 identity MCP tools ([#370](https://github.com/aibtcdev/aibtc-mcp-server/issues/370)) ([fed1729](https://github.com/aibtcdev/aibtc-mcp-server/commit/fed1729419fe1e75d1696e5527a0f24bb796df2f))
* **runes:** add runes MCP tools ([dc58aa6](https://github.com/aibtcdev/aibtc-mcp-server/commit/dc58aa6862c9810466e171e9a3624eeb579f0d3f))
* **stackspot:** document PostConditionMode.Allow intent for claim and cancel ([6b18ce8](https://github.com/aibtcdev/aibtc-mcp-server/commit/6b18ce84e1ca35eab18f0acd62442f89a643a0a3))
* **tools:** add souldinals MCP tool group for soul inscription management ([#372](https://github.com/aibtcdev/aibtc-mcp-server/issues/372)) ([e6febbb](https://github.com/aibtcdev/aibtc-mcp-server/commit/e6febbbb24f330c1479206e92acc2d09f50e33b8)), closes [#366](https://github.com/aibtcdev/aibtc-mcp-server/issues/366)


### Bug Fixes

* **runes:** restore Unisat wallet tools and rune transfer infrastructure ([dc15406](https://github.com/aibtcdev/aibtc-mcp-server/commit/dc154067a47e143b117eda1cb0cd202eef97a4f2))

## [1.40.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.39.0...mcp-server-v1.40.0) (2026-03-18)


### Features

* **news:** add aibtc-news MCP tools (closes [#354](https://github.com/aibtcdev/aibtc-mcp-server/issues/354)) ([#360](https://github.com/aibtcdev/aibtc-mcp-server/issues/360)) ([d8519d8](https://github.com/aibtcdev/aibtc-mcp-server/commit/d8519d875e3c3cfbc886f99c3d667b349eb02a2c))


### Bug Fixes

* **signing:** register signing tools in tools/index (closes [#356](https://github.com/aibtcdev/aibtc-mcp-server/issues/356)) ([363a3eb](https://github.com/aibtcdev/aibtc-mcp-server/commit/363a3eb66837abd36c4e16c612e3ad631aa9b9d9))

## [1.39.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.38.0...mcp-server-v1.39.0) (2026-03-17)


### Features

* **jingswap:** add multi-market support (sbtc-stx + sbtc-usdcx) ([#349](https://github.com/aibtcdev/aibtc-mcp-server/issues/349)) ([444f1a5](https://github.com/aibtcdev/aibtc-mcp-server/commit/444f1a53b92a613c9edc758fedd2564b2e75cb1c))

## [1.38.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.37.0...mcp-server-v1.38.0) (2026-03-17)


### Features

* **ordinals:** add marketplace tools for listing/buying/browsing (closes [#190](https://github.com/aibtcdev/aibtc-mcp-server/issues/190)) ([93982e3](https://github.com/aibtcdev/aibtc-mcp-server/commit/93982e3750ce5a75f30e07ecfd85e03dc685fee2))
* **reputation:** add dedicated reputation MCP tools (closes [#304](https://github.com/aibtcdev/aibtc-mcp-server/issues/304)) ([be670db](https://github.com/aibtcdev/aibtc-mcp-server/commit/be670db78d61a905e8fe04dc146f2ee0ce55614c))


### Bug Fixes

* **stacking-lottery:** register stackspot tools in tools/index (closes [#308](https://github.com/aibtcdev/aibtc-mcp-server/issues/308)) ([85b1340](https://github.com/aibtcdev/aibtc-mcp-server/commit/85b1340f7cb6910a8518c45b3068e221aebacd17))

## [1.37.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.36.1...mcp-server-v1.37.0) (2026-03-16)


### Features

* **jingswap:** add blind batch auction tools for STX/sBTC (closes [#327](https://github.com/aibtcdev/aibtc-mcp-server/issues/327)) ([fa2b051](https://github.com/aibtcdev/aibtc-mcp-server/commit/fa2b051eab436415ff100b92b82b558583431489))
* **nostr:** add Nostr protocol MCP tools (closes [#330](https://github.com/aibtcdev/aibtc-mcp-server/issues/330)) ([822c750](https://github.com/aibtcdev/aibtc-mcp-server/commit/822c750497afb805c1239550ff321dc16985faa2))
* **ordinals-p2p:** P2P ordinals trade ledger tools via ledger.drx4.xyz ([#324](https://github.com/aibtcdev/aibtc-mcp-server/issues/324)) ([8672321](https://github.com/aibtcdev/aibtc-mcp-server/commit/8672321017f06cd07cca5e9b95988043a72e24d4))
* **stacks-market:** add prediction market MCP tools (closes [#329](https://github.com/aibtcdev/aibtc-mcp-server/issues/329)) ([24d3bce](https://github.com/aibtcdev/aibtc-mcp-server/commit/24d3bceeef6f95c25cfb840fa33fd21426e1dc9f))
* **taproot-multisig:** Taproot M-of-N multisig coordination tools ([#325](https://github.com/aibtcdev/aibtc-mcp-server/issues/325)) ([b027483](https://github.com/aibtcdev/aibtc-mcp-server/commit/b02748368d9d26d0e0a9092ae684fa8e1ab56564))


### Bug Fixes

* **transactions:** add LRU size bound to nonce maps and unit tests ([#338](https://github.com/aibtcdev/aibtc-mcp-server/issues/338)) ([d845e0f](https://github.com/aibtcdev/aibtc-mcp-server/commit/d845e0fe8d61df73ea8e0e40335555d560135bf6))

## [1.36.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.36.0...mcp-server-v1.36.1) (2026-03-16)


### Bug Fixes

* **fees:** lower contract_call ceiling to 50k uSTX and apply clamping on all write paths ([#333](https://github.com/aibtcdev/aibtc-mcp-server/issues/333)) ([fb3fa5f](https://github.com/aibtcdev/aibtc-mcp-server/commit/fb3fa5f76a59898708e8ad288cb03539fe2a3654))
* **transactions:** track pending nonce to prevent dropped back-to-back txs (fixes [#326](https://github.com/aibtcdev/aibtc-mcp-server/issues/326)) ([#331](https://github.com/aibtcdev/aibtc-mcp-server/issues/331)) ([936594a](https://github.com/aibtcdev/aibtc-mcp-server/commit/936594a00f7fdf42efd37943c6f180b6849f6044))

## [1.36.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.35.0...mcp-server-v1.36.0) (2026-03-16)


### Features

* **dual-stacking:** add Dual Stacking MCP tools ([#305](https://github.com/aibtcdev/aibtc-mcp-server/issues/305)) ([#313](https://github.com/aibtcdev/aibtc-mcp-server/issues/313)) ([53c9d20](https://github.com/aibtcdev/aibtc-mcp-server/commit/53c9d2017bc0545753fffa33e71724c082d1201e))
* **mempool:** add mempool watch tools - get_mempool_info, get_transaction_status, get_address_txs ([#311](https://github.com/aibtcdev/aibtc-mcp-server/issues/311)) ([a61e1eb](https://github.com/aibtcdev/aibtc-mcp-server/commit/a61e1eb52bcdd19e831e324f6d1993a8eecb6f33))
* **signing:** add btc_sign_message and stacks_sign_message MCP tools (closes [#298](https://github.com/aibtcdev/aibtc-mcp-server/issues/298)) ([#314](https://github.com/aibtcdev/aibtc-mcp-server/issues/314)) ([2150207](https://github.com/aibtcdev/aibtc-mcp-server/commit/21502073ec1f0e55ae6c8bf7091c73aed21351f6))
* **tenero:** add market analytics MCP tools ([#302](https://github.com/aibtcdev/aibtc-mcp-server/issues/302)) ([#312](https://github.com/aibtcdev/aibtc-mcp-server/issues/312)) ([e81e01a](https://github.com/aibtcdev/aibtc-mcp-server/commit/e81e01a335df8f899305b8638825c51c8761ec16))


### Bug Fixes

* rename mempool tools to avoid duplicate registration ([#322](https://github.com/aibtcdev/aibtc-mcp-server/issues/322)) ([b56a7f6](https://github.com/aibtcdev/aibtc-mcp-server/commit/b56a7f6f98dcf791f811609f953a1f6ac134621c)), closes [#321](https://github.com/aibtcdev/aibtc-mcp-server/issues/321)
* **sbtc:** correct testnet contract addresses and add network mismatch guard ([#318](https://github.com/aibtcdev/aibtc-mcp-server/issues/318)) ([547386e](https://github.com/aibtcdev/aibtc-mcp-server/commit/547386eabe1c42eda0794d0ad23e6b4555f40051)), closes [#309](https://github.com/aibtcdev/aibtc-mcp-server/issues/309)

## [1.35.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.34.0...mcp-server-v1.35.0) (2026-03-13)


### Features

* add skill references and relay recovery tools ([#296](https://github.com/aibtcdev/aibtc-mcp-server/issues/296)) ([4c14238](https://github.com/aibtcdev/aibtc-mcp-server/commit/4c142387a4e27f3d578cd61eb129ec89758dac72))

## [1.34.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.33.4...mcp-server-v1.34.0) (2026-03-12)


### Features

* add Styx BTC→sBTC conversion tools ([#268](https://github.com/aibtcdev/aibtc-mcp-server/issues/268)) ([f3505ab](https://github.com/aibtcdev/aibtc-mcp-server/commit/f3505aba087277321f0a33aec05fb03c8a6441eb))

## [1.33.4](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.33.3...mcp-server-v1.33.4) (2026-03-12)


### Bug Fixes

* **pillar:** hardcode default API key for direct tools auth ([#274](https://github.com/aibtcdev/aibtc-mcp-server/issues/274)) ([c58fbc5](https://github.com/aibtcdev/aibtc-mcp-server/commit/c58fbc556a80684e9decf4df863c02ecb50ed06a))

## [1.33.3](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.33.2...mcp-server-v1.33.3) (2026-03-10)


### Bug Fixes

* **zest:** read supply from LP token balance instead of reserve data ([#285](https://github.com/aibtcdev/aibtc-mcp-server/issues/285)) ([bf25698](https://github.com/aibtcdev/aibtc-mcp-server/commit/bf25698a270b6905e4a8661d833e07a3b5f92621))

## [1.33.2](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.33.1...mcp-server-v1.33.2) (2026-03-09)


### Bug Fixes

* **deps:** add missing @scure/bip32 dependency ([#280](https://github.com/aibtcdev/aibtc-mcp-server/issues/280)) ([f3d7f2c](https://github.com/aibtcdev/aibtc-mcp-server/commit/f3d7f2c3812cb3b703f08bea3066760bf7218629))
* pre-check rewards before broadcasting zest_claim_rewards ([#281](https://github.com/aibtcdev/aibtc-mcp-server/issues/281)) ([48bff3e](https://github.com/aibtcdev/aibtc-mcp-server/commit/48bff3e4acca1216532c2caa54e6088eef919e5f))
* read LP token balance for zest supply positions ([#283](https://github.com/aibtcdev/aibtc-mcp-server/issues/283)) ([42aeee3](https://github.com/aibtcdev/aibtc-mcp-server/commit/42aeee35b64c62b26594d8a3ea617e7ec72c0fa1))

## [1.33.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.33.0...mcp-server-v1.33.1) (2026-03-08)


### Bug Fixes

* **zest:** update borrow-helper to v2-1-7, add Pyth price feeds and fix post-conditions ([#272](https://github.com/aibtcdev/aibtc-mcp-server/issues/272)) ([0331a66](https://github.com/aibtcdev/aibtc-mcp-server/commit/0331a66460133c393935af742e97217186465841))

## [1.33.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.32.1...mcp-server-v1.33.0) (2026-03-04)


### Features

* add sbtc_withdraw_status alias tool for sBTC peg-out status ([#259](https://github.com/aibtcdev/aibtc-mcp-server/issues/259)) ([7edc1d2](https://github.com/aibtcdev/aibtc-mcp-server/commit/7edc1d22512bf43d94e9d6c6f62e38db813ab71d)), closes [#189](https://github.com/aibtcdev/aibtc-mcp-server/issues/189)
* enable RBF on inscription txs and fix reveal fee estimation ([#262](https://github.com/aibtcdev/aibtc-mcp-server/issues/262)) ([94c62e1](https://github.com/aibtcdev/aibtc-mcp-server/commit/94c62e198df437549d56eaf9e31a0627e3eafdbe))


### Bug Fixes

* add tapInternalKey to parent input for key-path signing ([#260](https://github.com/aibtcdev/aibtc-mcp-server/issues/260)) ([80f7422](https://github.com/aibtcdev/aibtc-mcp-server/commit/80f742201c1525b7f6a8b320766d82b957ceae9d))

## [1.32.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.32.0...mcp-server-v1.32.1) (2026-03-04)


### Bug Fixes

* correct Xverse API field mapping in lookupParentInscription ([#256](https://github.com/aibtcdev/aibtc-mcp-server/issues/256)) ([4b6bc06](https://github.com/aibtcdev/aibtc-mcp-server/commit/4b6bc068557cdd8f7845cc5ad27a940913f7e941))

## [1.32.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.31.0...mcp-server-v1.32.0) (2026-03-04)


### Features

* parent-child inscription tools ([#254](https://github.com/aibtcdev/aibtc-mcp-server/issues/254)) ([ae9953f](https://github.com/aibtcdev/aibtc-mcp-server/commit/ae9953f3323c3dabff737a06efeddfad4062af51))

## [1.31.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.30.3...mcp-server-v1.31.0) (2026-03-04)


### Features

* return interpreted amount metadata in Bitflow quote/swap (closes [#218](https://github.com/aibtcdev/aibtc-mcp-server/issues/218)) ([#251](https://github.com/aibtcdev/aibtc-mcp-server/issues/251)) ([cde76b5](https://github.com/aibtcdev/aibtc-mcp-server/commit/cde76b5fdcf403b37f8c69471d4ee3492952baeb))

## [1.30.3](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.30.2...mcp-server-v1.30.3) (2026-03-04)


### Bug Fixes

* add preflight guardrail for suspicious amount scaling (closes [#219](https://github.com/aibtcdev/aibtc-mcp-server/issues/219)) ([#248](https://github.com/aibtcdev/aibtc-mcp-server/issues/248)) ([8d24be4](https://github.com/aibtcdev/aibtc-mcp-server/commit/8d24be4951eb25636115086b523ed5b8371c363f))
* require explicit amountUnit in Bitflow quote and swap tools (closes [#217](https://github.com/aibtcdev/aibtc-mcp-server/issues/217)) ([#246](https://github.com/aibtcdev/aibtc-mcp-server/issues/246)) ([b40ffd1](https://github.com/aibtcdev/aibtc-mcp-server/commit/b40ffd194db01edf2436adf791f5f91a34024259))

## [1.30.2](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.30.1...mcp-server-v1.30.2) (2026-03-03)


### Bug Fixes

* **x402:** skip STX gas check for sponsored sBTC payments ([#241](https://github.com/aibtcdev/aibtc-mcp-server/issues/241)) ([58a8985](https://github.com/aibtcdev/aibtc-mcp-server/commit/58a89857e42e974acaa1dfb7270ca5ec4ca04701)), closes [#238](https://github.com/aibtcdev/aibtc-mcp-server/issues/238)

## [1.30.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.30.0...mcp-server-v1.30.1) (2026-03-03)


### Bug Fixes

* **sbtc,psbt:** cleanup PSBT and sBTC withdrawal tools from PR [#235](https://github.com/aibtcdev/aibtc-mcp-server/issues/235) ([#239](https://github.com/aibtcdev/aibtc-mcp-server/issues/239)) ([20d17f6](https://github.com/aibtcdev/aibtc-mcp-server/commit/20d17f69e919973791e7e8f6059d2a156b628835))

## [1.30.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.29.0...mcp-server-v1.30.0) (2026-02-28)


### Features

* **sponsor:** add sponsored parameter to call_contract, transfer_stx, deploy_contract ([#221](https://github.com/aibtcdev/aibtc-mcp-server/issues/221)) ([ce4f4bb](https://github.com/aibtcdev/aibtc-mcp-server/commit/ce4f4bbaf06496187c5d9327099086e513071db6))
* **x402:** add payment-identifier extension for relay idempotency ([#226](https://github.com/aibtcdev/aibtc-mcp-server/issues/226)) ([7c96879](https://github.com/aibtcdev/aibtc-mcp-server/commit/7c968799e0e72c38eb6d65ed93120443c935a454))

## [1.29.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.28.4...mcp-server-v1.29.0) (2026-02-27)


### Features

* **signing:** add nostr_sign_event tool for NIP-01 event signing ([#211](https://github.com/aibtcdev/aibtc-mcp-server/issues/211)) ([18108de](https://github.com/aibtcdev/aibtc-mcp-server/commit/18108def78e68ef73d4449916916260e5e8ac4bc))

## [1.28.4](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.28.3...mcp-server-v1.28.4) (2026-02-27)


### Bug Fixes

* **inscriptions:** correct tapLeafScript spread and extract deriveRevealScript ([#207](https://github.com/aibtcdev/aibtc-mcp-server/issues/207)) ([89a0dab](https://github.com/aibtcdev/aibtc-mcp-server/commit/89a0dab1ec1e824fbda348fc3bcd2e61f1f0ba92))

## [1.28.3](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.28.2...mcp-server-v1.28.3) (2026-02-26)


### Bug Fixes

* **bitflow:** populate SDK token context and fix unit scaling ([#203](https://github.com/aibtcdev/aibtc-mcp-server/issues/203)) ([ba71074](https://github.com/aibtcdev/aibtc-mcp-server/commit/ba710747ef49583f46aa06edca8075daadaeb187))

## [1.28.2](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.28.1...mcp-server-v1.28.2) (2026-02-26)


### Bug Fixes

* **bitflow:** align agent quote/swap units with frontend ([#201](https://github.com/aibtcdev/aibtc-mcp-server/issues/201)) ([b519a16](https://github.com/aibtcdev/aibtc-mcp-server/commit/b519a16ccf1fe80198ca977895b4829085173991))

## [1.28.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.28.0...mcp-server-v1.28.1) (2026-02-26)


### Bug Fixes

* default network to mainnet instead of testnet ([#198](https://github.com/aibtcdev/aibtc-mcp-server/issues/198)) ([855fa4a](https://github.com/aibtcdev/aibtc-mcp-server/commit/855fa4aa9977e3398680a05d14f5eeab93430332))
* update test assertions to expect mainnet Bitcoin addresses ([#200](https://github.com/aibtcdev/aibtc-mcp-server/issues/200)) ([f36cea4](https://github.com/aibtcdev/aibtc-mcp-server/commit/f36cea466e35209207d65997cb9b2f5a9675dd6a))

## [1.28.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.27.0...mcp-server-v1.28.0) (2026-02-24)


### Features

* **signing:** add BIP-322 support for bc1q and bc1p addresses ([#194](https://github.com/aibtcdev/aibtc-mcp-server/issues/194)) ([9185364](https://github.com/aibtcdev/aibtc-mcp-server/commit/9185364a17e319ebd6b4f4d6a63e3b5b9979a74e))

## [1.27.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/mcp-server-v1.26.0...mcp-server-v1.27.0) (2026-02-20)


### Features

* add aibtc-bitcoin-wallet Agent Skill with ClawHub publishing ([#33](https://github.com/aibtcdev/aibtc-mcp-server/issues/33)) ([c2993ff](https://github.com/aibtcdev/aibtc-mcp-server/commit/c2993ff10d3a33e2575ed235a5226eb2275123cc))
* add BNS registration tools with V1/V2 auto-detection ([#45](https://github.com/aibtcdev/aibtc-mcp-server/issues/45)) ([df90072](https://github.com/aibtcdev/aibtc-mcp-server/commit/df90072bc5bb15144be33dfefc40c0ac97b3fa03))
* add custom fee support for Stacks transactions ([#54](https://github.com/aibtcdev/aibtc-mcp-server/issues/54)) ([b6f16d8](https://github.com/aibtcdev/aibtc-mcp-server/commit/b6f16d8ef43a44326279d7d50f6afc8830e323ad))
* add ERC-8004 identity and reputation tools ([#83](https://github.com/aibtcdev/aibtc-mcp-server/issues/83)) ([1ed5605](https://github.com/aibtcdev/aibtc-mcp-server/commit/1ed560569581f9ea2c55c6c562eade5d9609e048))
* add genesis skill reference files ([#80](https://github.com/aibtcdev/aibtc-mcp-server/issues/80)) ([824acee](https://github.com/aibtcdev/aibtc-mcp-server/commit/824acee6ddd0f61822037e0ff8c6a2168cd89678))
* add MCP registry configuration for modelcontextprotocol.io ([#68](https://github.com/aibtcdev/aibtc-mcp-server/issues/68)) ([2864b3a](https://github.com/aibtcdev/aibtc-mcp-server/commit/2864b3a07b6dc613feddfc77116c6795f70aa715))
* add mcp server with x402 tools ([1a817e6](https://github.com/aibtcdev/aibtc-mcp-server/commit/1a817e6afbadf582a173ba80a0bcf3cab1df7d20))
* add message signing tools (SIP-018, SIWS, BIP-137) ([#49](https://github.com/aibtcdev/aibtc-mcp-server/issues/49)) ([d39ace7](https://github.com/aibtcdev/aibtc-mcp-server/commit/d39ace799bd011a4143a5675c2bb1cc19abf9d89))
* add micro-ordinals support with ordinal-aware UTXO management ([#58](https://github.com/aibtcdev/aibtc-mcp-server/issues/58)) ([d2e274a](https://github.com/aibtcdev/aibtc-mcp-server/commit/d2e274a270291b34727cea61511326cedad921fb))
* add name-claim-fast for single-tx BNS V2 registration ([aae6d26](https://github.com/aibtcdev/aibtc-mcp-server/commit/aae6d26c661f84dc38cd03e7d8d1c101a3d6a01e))
* add native BTC → sBTC bridge deposit with ordinal safety ([#90](https://github.com/aibtcdev/aibtc-mcp-server/issues/90)) ([77abf0c](https://github.com/aibtcdev/aibtc-mcp-server/commit/77abf0c0c8dcacc6bc79bf98eca0fc436c290c2b))
* add post conditions to all transaction sites for PostConditionMode.Deny ([#106](https://github.com/aibtcdev/aibtc-mcp-server/issues/106)) ([404ee0f](https://github.com/aibtcdev/aibtc-mcp-server/commit/404ee0f6d17ce4fb65ed1d7bb49f753623f5ea83))
* add send_inbox_message tool with sponsored x402 flow ([#149](https://github.com/aibtcdev/aibtc-mcp-server/issues/149)) ([aa83803](https://github.com/aibtcdev/aibtc-mcp-server/commit/aa83803fc64d51d0060aad2012ae46dd42a75aa6))
* add sponsored transaction support for ERC-8004 and sBTC ([#96](https://github.com/aibtcdev/aibtc-mcp-server/issues/96)) ([30f9061](https://github.com/aibtcdev/aibtc-mcp-server/commit/30f90619bf58c101c81a651761079cecacb6affa))
* add stacks transaction packages ([8a6aefa](https://github.com/aibtcdev/aibtc-mcp-server/commit/8a6aefafaa0cfd091af8a1a8f448789b774cf89b))
* add stacks wallet helper ([fe5a567](https://github.com/aibtcdev/aibtc-mcp-server/commit/fe5a5674dcfc959cc6826213941405a625a3a8c1))
* add transaction signing and execution capabilities ([352973a](https://github.com/aibtcdev/aibtc-mcp-server/commit/352973af98d5188ec414bd01cef810cc70cc7f0d))
* add transaction tools and endpoint discovery ([96c56b2](https://github.com/aibtcdev/aibtc-mcp-server/commit/96c56b2e32a952486b1ba7691e96bdaf9b5cac90))
* add wallet_rotate_password tool ([#87](https://github.com/aibtcdev/aibtc-mcp-server/issues/87)) ([eeadc7f](https://github.com/aibtcdev/aibtc-mcp-server/commit/eeadc7fbc26604dbfa03f621384bbb9e67ba7e65))
* add x402 api client with payment interceptor ([1976b04](https://github.com/aibtcdev/aibtc-mcp-server/commit/1976b047752c87cbdce94818f73301c447f849b1))
* add x402 endpoint registry from multiple sources ([697341a](https://github.com/aibtcdev/aibtc-mcp-server/commit/697341a6efdcc811ea81b50cb2309041682f7070))
* add x402 endpoint scaffolding and OpenRouter integration tools ([7bd9b10](https://github.com/aibtcdev/aibtc-mcp-server/commit/7bd9b10dee40fe36b5f83fed5aaf44fa1ac418ed))
* add x402 endpoint scaffolding and OpenRouter integration tools ([95d654f](https://github.com/aibtcdev/aibtc-mcp-server/commit/95d654f64bb81752e08f18bb2cf41fbca18d60ea))
* add yield hunter tools for DeFi analytics ([f3bc00d](https://github.com/aibtcdev/aibtc-mcp-server/commit/f3bc00d815f2a830dd516e8b85d53eb6ad25ea85))
* **alex:** add pool discovery tool ([4f8427f](https://github.com/aibtcdev/aibtc-mcp-server/commit/4f8427f40124206300d929677dbbc03477a2b831))
* Bitcoin-first wallet experience ([#36](https://github.com/aibtcdev/aibtc-mcp-server/issues/36)) ([528ff08](https://github.com/aibtcdev/aibtc-mcp-server/commit/528ff0818a9b7c185d34f10efb62ce34032a47ca))
* **bitcoin:** add deriveBitcoinKeyPair for transaction signing ([7f67c08](https://github.com/aibtcdev/aibtc-mcp-server/commit/7f67c08ed84e0a3860dc0504372044167b9ec35d))
* **bitflow:** add Bitflow config and contract addresses ([a1fae08](https://github.com/aibtcdev/aibtc-mcp-server/commit/a1fae084f9ae5927b62264d6612181e8989b2ecd))
* **bitflow:** add Bitflow DEX service ([b105ebf](https://github.com/aibtcdev/aibtc-mcp-server/commit/b105ebf3c97eb977b6164c5a233051be90f87c45))
* **bitflow:** add Bitflow MCP tools ([397130d](https://github.com/aibtcdev/aibtc-mcp-server/commit/397130da0bf29c85f71bed6546a514f5e1a7b1f1))
* **bitflow:** register Bitflow tools ([0159f2b](https://github.com/aibtcdev/aibtc-mcp-server/commit/0159f2b3c7d3ba00eb1e991e28a60bb3bcfda333))
* **bns:** add BNS V2 API service for .btc domain lookups ([365e558](https://github.com/aibtcdev/aibtc-mcp-server/commit/365e5589a7de7596ae13c18579458acc850e3a03))
* **btc:** implement Bitcoin transaction building and signing ([a6f6e3f](https://github.com/aibtcdev/aibtc-mcp-server/commit/a6f6e3ffe527f9001f26266951993d50dd3426a4))
* **cli:** add --install flag for one-command setup ([70695b6](https://github.com/aibtcdev/aibtc-mcp-server/commit/70695b6e36ccb65a375366c57c6c5eb5f01e031c))
* complete fee support and fix ClawHub CI ([#57](https://github.com/aibtcdev/aibtc-mcp-server/issues/57)) ([da6471b](https://github.com/aibtcdev/aibtc-mcp-server/commit/da6471b69b7865f58a7a05000f0447f79f4dadfb)), closes [#53](https://github.com/aibtcdev/aibtc-mcp-server/issues/53)
* **config:** add ALEX DEX and Zest Protocol contract addresses ([99ffc35](https://github.com/aibtcdev/aibtc-mcp-server/commit/99ffc35086e7e747bab4777313a95bd831c83bdc))
* **config:** add CAIP-2 chain identifiers for Stacks and Bitcoin ([0b40345](https://github.com/aibtcdev/aibtc-mcp-server/commit/0b403455041e6a599703e558c3cf7a856b641271))
* **config:** add network and contract configuration ([27b9468](https://github.com/aibtcdev/aibtc-mcp-server/commit/27b9468617dbac959a97932ded279067030dec3d))
* default to mainnet, use --testnet flag for testnet ([9e24d96](https://github.com/aibtcdev/aibtc-mcp-server/commit/9e24d9646fab9ce21c418005581786611be43d3d))
* default to mainnet, use --testnet flag for testnet ([0433ee1](https://github.com/aibtcdev/aibtc-mcp-server/commit/0433ee1f57a3bdfb32273c70fbb7a1719cb0ccc6))
* **defi:** add ALEX DEX and Zest Protocol service ([2d2ad06](https://github.com/aibtcdev/aibtc-mcp-server/commit/2d2ad0637e393878d0fc65e92d30655a18a79e9a))
* enable Bitflow DEX tools with public API access ([#162](https://github.com/aibtcdev/aibtc-mcp-server/issues/162)) ([aec59e5](https://github.com/aibtcdev/aibtc-mcp-server/commit/aec59e5688aca8ecb8bb5c6b849552f6b706516a))
* **endpoints:** add registry and lookup helpers ([a255973](https://github.com/aibtcdev/aibtc-mcp-server/commit/a2559736881c61b1a60e94efe6b01e06a7afd479))
* improve Bitflow price impact UX and swap safety ([#164](https://github.com/aibtcdev/aibtc-mcp-server/issues/164)) ([0809c50](https://github.com/aibtcdev/aibtc-mcp-server/commit/0809c50e82586abee6644881b66d1a44c52e0d1c))
* improve scaffold tools UX and validation ([3a7ec77](https://github.com/aibtcdev/aibtc-mcp-server/commit/3a7ec779ec9520b7c84aa7f1b1ec805efddd29f0))
* **inbox:** allow inbox message resubmission with confirmed txid as payment proof ([#183](https://github.com/aibtcdev/aibtc-mcp-server/issues/183)) ([95c913b](https://github.com/aibtcdev/aibtc-mcp-server/commit/95c913bc7d403b8c150cf370232dc5b34ecb829d))
* **mempool:** add mempool.space API client for UTXO and fees ([c507f2b](https://github.com/aibtcdev/aibtc-mcp-server/commit/c507f2b12b49d4f9e30c10896534685b0da7e627))
* Pillar direct tools (agent-signed, no browser handoff) ([#32](https://github.com/aibtcdev/aibtc-mcp-server/issues/32)) ([867a2b9](https://github.com/aibtcdev/aibtc-mcp-server/commit/867a2b945a7258963189c880a759ff09c50c9292))
* Pillar MCP integration (13 tools) ([#24](https://github.com/aibtcdev/aibtc-mcp-server/issues/24)) ([b5cd9c2](https://github.com/aibtcdev/aibtc-mcp-server/commit/b5cd9c267c75b9d27dad381e9d42f1c76ced815a))
* **pillar:** add stacking tools, desktop install, and security improvements ([#108](https://github.com/aibtcdev/aibtc-mcp-server/issues/108)) ([01556c5](https://github.com/aibtcdev/aibtc-mcp-server/commit/01556c575d7f0cf60eeb29d1526d545873e14685))
* production readiness - security, quality, and tests ([#20](https://github.com/aibtcdev/aibtc-mcp-server/issues/20)) ([da7761d](https://github.com/aibtcdev/aibtc-mcp-server/commit/da7761df26545b4c59d12ba94ac0c2516ace2902))
* replace x402-stacks SDK with native relay and protocol helpers ([#158](https://github.com/aibtcdev/aibtc-mcp-server/issues/158)) ([fdd306f](https://github.com/aibtcdev/aibtc-mcp-server/commit/fdd306f3675b7c05e1608df1955346e1d3650d9e))
* **services:** add core protocol services ([d7e679a](https://github.com/aibtcdev/aibtc-mcp-server/commit/d7e679a2475ad8c31b580ebff70dfe6f00b5cc11))
* **services:** add wallet manager with session management ([7162f2b](https://github.com/aibtcdev/aibtc-mcp-server/commit/7162f2b5b356e6c47490ad2bfaae76141b76bc71))
* **services:** integrate wallet manager into x402 service ([5240357](https://github.com/aibtcdev/aibtc-mcp-server/commit/5240357e0e7dff00b70898c84d8391c1c40aa92c))
* **settings:** add runtime Hiro API key management via MCP tools ([da43caf](https://github.com/aibtcdev/aibtc-mcp-server/commit/da43caff2197a11296e7d5c990504566ea9161a3)), closes [#120](https://github.com/aibtcdev/aibtc-mcp-server/issues/120)
* **signing:** add schnorr_sign_digest and schnorr_verify_digest for Taproot multisig ([#163](https://github.com/aibtcdev/aibtc-mcp-server/issues/163)) ([089fc41](https://github.com/aibtcdev/aibtc-mcp-server/commit/089fc4159c2d742270f6f364fc5102864898dda9))
* support multiple API sources with client caching ([6b84882](https://github.com/aibtcdev/aibtc-mcp-server/commit/6b848824f084dcdbf4fc8cd7ad0d48a60274c3b2))
* **tools:** add Bitcoin L1 read-only tools (balance, fees, UTXOs) ([3f125ea](https://github.com/aibtcdev/aibtc-mcp-server/commit/3f125eabd903bf5d11ff77a5ddaf0d6506355448))
* **tools:** add DeFi MCP tools for ALEX and Zest ([e100e8d](https://github.com/aibtcdev/aibtc-mcp-server/commit/e100e8dbee779b82a7ff268167ad61961a5ffb6a))
* **tools:** add tool definitions and registry ([fa9e37d](https://github.com/aibtcdev/aibtc-mcp-server/commit/fa9e37d8a664d1c42113ec3ea8385659d0cc0ec4))
* **tools:** add transfer_btc tool for Bitcoin L1 transfers ([76d311d](https://github.com/aibtcdev/aibtc-mcp-server/commit/76d311df7da54bb542be394718a28c1d18fbf9c5))
* **tools:** add wallet management MCP tools ([f66c83c](https://github.com/aibtcdev/aibtc-mcp-server/commit/f66c83ced16831a262125f0ac97b272eb5d1bd0d))
* **tools:** expose Bitcoin address in get_wallet_info ([0c8d9e9](https://github.com/aibtcdev/aibtc-mcp-server/commit/0c8d9e9227fd7d9173a4b2907d975ad3288977f8))
* **tools:** expose Bitcoin address in wallet_status ([d4fd3db](https://github.com/aibtcdev/aibtc-mcp-server/commit/d4fd3dbbc4d0e7e91e8870a1ba9092eb2a001865))
* **tools:** register DeFi tools ([87682ec](https://github.com/aibtcdev/aibtc-mcp-server/commit/87682ec90499e4cf8b72982da198b77daf6000e6))
* **tools:** register wallet management tools ([34c92e5](https://github.com/aibtcdev/aibtc-mcp-server/commit/34c92e5cf7bbd3aa396117337f5f190b296bd1f2))
* **tools:** update get_wallet_info with agent-centric UX ([8ca83fb](https://github.com/aibtcdev/aibtc-mcp-server/commit/8ca83fb480ccdd1cb27be14fa57e756d4a9a7261))
* **transactions:** add builders and helpers ([411a660](https://github.com/aibtcdev/aibtc-mcp-server/commit/411a6604e8fe7e6e98487f195fbd1e9446d55f95))
* update pillar_dca_status for multi-schedule support ([#27](https://github.com/aibtcdev/aibtc-mcp-server/issues/27)) ([5977b09](https://github.com/aibtcdev/aibtc-mcp-server/commit/5977b096b345cb697f8c9541c14171350449934f))
* update scaffold service with production x402 patterns ([59877af](https://github.com/aibtcdev/aibtc-mcp-server/commit/59877afdb7b9542cf9f1b50ecccd2fb929bd23c7))
* update to registerTool API and limit apiUrl to known sources ([2ce1c79](https://github.com/aibtcdev/aibtc-mcp-server/commit/2ce1c79af66c1dfe15b4c33be6cc7187c186f714))
* upgrade x402-stacks to v2 + aibtc.com inbox support ([#93](https://github.com/aibtcdev/aibtc-mcp-server/issues/93)) ([8c15e36](https://github.com/aibtcdev/aibtc-mcp-server/commit/8c15e365c145e4f8c363f9cb43c148f7128e48cd))
* **utils:** add AES-256-GCM encryption utilities ([0c1b48a](https://github.com/aibtcdev/aibtc-mcp-server/commit/0c1b48adb8feccfeb1f8669189c18d2523e4a69c))
* **utils:** add validation and formatting helpers ([ec0c4fd](https://github.com/aibtcdev/aibtc-mcp-server/commit/ec0c4fd7ffc48099ed159cb0e8a76287dcf54ef1))
* **utils:** add wallet storage utilities ([6584f7a](https://github.com/aibtcdev/aibtc-mcp-server/commit/6584f7a111a4f6f0d84b308b58a984033cea7281))
* **utils:** add wallet-specific error classes ([98ee404](https://github.com/aibtcdev/aibtc-mcp-server/commit/98ee404271e19241fc98cdc05a59e060166faed6))
* **utils:** export bitcoin utilities ([c9431e2](https://github.com/aibtcdev/aibtc-mcp-server/commit/c9431e2a6754e15238373cc8c34ed1b6e887f4e6))
* **utils:** export encryption and storage modules ([f0d6f43](https://github.com/aibtcdev/aibtc-mcp-server/commit/f0d6f437fd786949ecd1bac4db442fa993609b8c))
* **wallet:** add Bitcoin address derivation with BIP84 ([4591f29](https://github.com/aibtcdev/aibtc-mcp-server/commit/4591f29a688034fb782eda5fd0ca338fbc28aacb))
* **wallet:** add btcAddress field to Account and WalletMetadata interfaces ([e9ba504](https://github.com/aibtcdev/aibtc-mcp-server/commit/e9ba504531dee6368b56404f624f7a0ecbabf8e5))
* **wallet:** derive and store Bitcoin private key on unlock ([c921409](https://github.com/aibtcdev/aibtc-mcp-server/commit/c9214097ffc12353ad9fcf8d4c4df89e6d34301b))
* **wallet:** derive Bitcoin addresses in wallet lifecycle ([b05acf3](https://github.com/aibtcdev/aibtc-mcp-server/commit/b05acf30f4c382875302741d37bb5e8bec5a56eb))
* **x402:** add probe-before-pay flow to prevent sBTC loss ([6f10042](https://github.com/aibtcdev/aibtc-mcp-server/commit/6f10042c583f34008cfaabe042eedab17050126d)), closes [#119](https://github.com/aibtcdev/aibtc-mcp-server/issues/119)
* **zest:** add complete asset configuration with LP tokens and oracles ([3a2bb81](https://github.com/aibtcdev/aibtc-mcp-server/commit/3a2bb81f6f280f2c37e87ada6fc7861e649336d7))


### Bug Fixes

* add allowUnknownOutputs flag to inscription builder ([#185](https://github.com/aibtcdev/aibtc-mcp-server/issues/185)) ([9a68c6f](https://github.com/aibtcdev/aibtc-mcp-server/commit/9a68c6fc5b762622d7a8e74380003041388d3139)), closes [#184](https://github.com/aibtcdev/aibtc-mcp-server/issues/184)
* add relay health monitoring and nonce gap detection ([88d1126](https://github.com/aibtcdev/aibtc-mcp-server/commit/88d1126a4046570efa5444d88c5433ef95248231)), closes [#172](https://github.com/aibtcdev/aibtc-mcp-server/issues/172) [#173](https://github.com/aibtcdev/aibtc-mcp-server/issues/173)
* Add relay health monitoring and nonce gap detection ([#174](https://github.com/aibtcdev/aibtc-mcp-server/issues/174)) ([88d1126](https://github.com/aibtcdev/aibtc-mcp-server/commit/88d1126a4046570efa5444d88c5433ef95248231))
* address PR review feedback ([#66](https://github.com/aibtcdev/aibtc-mcp-server/issues/66)) ([a54aa78](https://github.com/aibtcdev/aibtc-mcp-server/commit/a54aa7893e1036c713b47b0d2d2b7ef50256f8e8))
* **api:** document HIRO_API_KEY and complete rate limit handling ([#116](https://github.com/aibtcdev/aibtc-mcp-server/issues/116)) ([b6dc824](https://github.com/aibtcdev/aibtc-mcp-server/commit/b6dc824179eae5a9bfc4750a266a4582b2a524da)), closes [#114](https://github.com/aibtcdev/aibtc-mcp-server/issues/114)
* **bns:** use BNS V2 API for .btc domain lookups ([a278d0d](https://github.com/aibtcdev/aibtc-mcp-server/commit/a278d0dedbe80d7cb8e3f2860f3db8842fae1cb0))
* **ci:** integrate publish workflow into release-please ([#60](https://github.com/aibtcdev/aibtc-mcp-server/issues/60)) ([abdc2fd](https://github.com/aibtcdev/aibtc-mcp-server/commit/abdc2fdd36c410ea0f6c1a1cd0570d797484b36e))
* **ci:** pass token explicitly to clawhub CLI ([#39](https://github.com/aibtcdev/aibtc-mcp-server/issues/39)) ([8e2153e](https://github.com/aibtcdev/aibtc-mcp-server/commit/8e2153e08f8b464ace9440f711cf2ecc086233ed))
* **contracts:** distinguish native and AMM ALEX token addresses ([d5d1e9d](https://github.com/aibtcdev/aibtc-mcp-server/commit/d5d1e9dc80726653e37d18c5a8cd5a28bab3cbec))
* correct contract call arguments in sbtc_transfer, give_feedback, and get_reputation ([#103](https://github.com/aibtcdev/aibtc-mcp-server/issues/103)) ([b10bfa4](https://github.com/aibtcdev/aibtc-mcp-server/commit/b10bfa40b41e6412d8fef4e856dd0e910bcd0474)), closes [#102](https://github.com/aibtcdev/aibtc-mcp-server/issues/102)
* correct sBTC and USDCx contract addresses ([#23](https://github.com/aibtcdev/aibtc-mcp-server/issues/23)) ([5932da4](https://github.com/aibtcdev/aibtc-mcp-server/commit/5932da41642c4e17807f1bf29d3f7519f6cab95e))
* **defi:** properly handle contract error responses ([a0574d5](https://github.com/aibtcdev/aibtc-mcp-server/commit/a0574d59c29bdcabd37317c49c97f7e87edf02b5))
* **hiro-api:** handle serializeCV returning hex string ([4454a76](https://github.com/aibtcdev/aibtc-mcp-server/commit/4454a76dcc465958d1b096479c23f0775e49b201))
* **hiro-api:** use imported serializeCV instead of require ([165a364](https://github.com/aibtcdev/aibtc-mcp-server/commit/165a36417a7cb4aaefca43ead25f5067ca9d9f72))
* **inbox:** make send_inbox_message resilient to stale relay dedup ([#181](https://github.com/aibtcdev/aibtc-mcp-server/issues/181)) ([341613d](https://github.com/aibtcdev/aibtc-mcp-server/commit/341613d7b74cc614d628752844c54eed5e2689c9))
* make release publish resilient to already-published versions ([#91](https://github.com/aibtcdev/aibtc-mcp-server/issues/91)) ([0df6d06](https://github.com/aibtcdev/aibtc-mcp-server/commit/0df6d064b5deca1d48ac5ba3a5237dc5413be9e5))
* nonce conflicts and inbox reliability (supersedes [#155](https://github.com/aibtcdev/aibtc-mcp-server/issues/155), [#150](https://github.com/aibtcdev/aibtc-mcp-server/issues/150)) ([#168](https://github.com/aibtcdev/aibtc-mcp-server/issues/168)) ([079727d](https://github.com/aibtcdev/aibtc-mcp-server/commit/079727d09630d3aca80531efee0b2a81b7cd8d72))
* prevent wasted payments, clamp fees, add retry logic ([#126](https://github.com/aibtcdev/aibtc-mcp-server/issues/126)) ([34b8297](https://github.com/aibtcdev/aibtc-mcp-server/commit/34b82971a5fc15f35eaced35c89b444be64da1a5))
* prevent x402 payment retry loop and inscription pubkey error ([#142](https://github.com/aibtcdev/aibtc-mcp-server/issues/142)) ([6b950e0](https://github.com/aibtcdev/aibtc-mcp-server/commit/6b950e0d86a3a10903dcb30ab1a8ba4dde6eb312))
* remove double-encoding in sponsored transaction serialization ([#98](https://github.com/aibtcdev/aibtc-mcp-server/issues/98)) ([9f173b8](https://github.com/aibtcdev/aibtc-mcp-server/commit/9f173b869f44b36b667840c559b964536da3595f))
* remove serialize() double-encoding from all transaction sites ([#101](https://github.com/aibtcdev/aibtc-mcp-server/issues/101)) ([508b43b](https://github.com/aibtcdev/aibtc-mcp-server/commit/508b43baf9b22838ddd3ed8d54f353651a80c0af))
* replace @noble/hashes import with @stacks/encryption ([#62](https://github.com/aibtcdev/aibtc-mcp-server/issues/62)) ([dc6a7a4](https://github.com/aibtcdev/aibtc-mcp-server/commit/dc6a7a4e2b31976f7e8178fa8e484e28484665fd))
* **scaffold:** add startup validation and replace TODO placeholders ([14c558c](https://github.com/aibtcdev/aibtc-mcp-server/commit/14c558c1a90689d9a9985f8bdd159b39b5941008))
* **signing:** update Account field names after refactor ([#52](https://github.com/aibtcdev/aibtc-mcp-server/issues/52)) ([0a41ef3](https://github.com/aibtcdev/aibtc-mcp-server/commit/0a41ef3ad63357ff2a6140b64611426e4c43ad55))
* update explorer URL to explorer.hiro.so ([25ca9a5](https://github.com/aibtcdev/aibtc-mcp-server/commit/25ca9a59bc7d124c51c218f617d5db54da0e074a))
* update explorer URL to explorer.hiro.so ([0381526](https://github.com/aibtcdev/aibtc-mcp-server/commit/0381526819bb917a91f505c9ee280042dd5c8c8b))
* update package description for MCP registry ([#71](https://github.com/aibtcdev/aibtc-mcp-server/issues/71)) ([da24fec](https://github.com/aibtcdev/aibtc-mcp-server/commit/da24fec7695d85de79eea8a2cc35b956c3790591))
* update README description to match package metadata ([#73](https://github.com/aibtcdev/aibtc-mcp-server/issues/73)) ([b9fc23f](https://github.com/aibtcdev/aibtc-mcp-server/commit/b9fc23f968a04c442af0f4f1a5ef10268787522a))
* use backend API URL as default for Pillar MCP tools ([#30](https://github.com/aibtcdev/aibtc-mcp-server/issues/30)) ([73f0aeb](https://github.com/aibtcdev/aibtc-mcp-server/commit/73f0aebe8b85d54f7dce03ea21247eb77a45cfb1))
* **version:** add version detection to identify stale NPX cache ([#124](https://github.com/aibtcdev/aibtc-mcp-server/issues/124)) ([0820df0](https://github.com/aibtcdev/aibtc-mcp-server/commit/0820df06a2fa59deaaf6d46ecc1fd58c9c975068))
* **wallet:** add divider before mnemonic in wallet_create response ([#41](https://github.com/aibtcdev/aibtc-mcp-server/issues/41)) ([88a4c2c](https://github.com/aibtcdev/aibtc-mcp-server/commit/88a4c2ce2adde0b2f1113d4ea7be8d20b672f7e3))
* x402 registry paths and balance pre-checks ([#136](https://github.com/aibtcdev/aibtc-mcp-server/issues/136)) ([cc5339a](https://github.com/aibtcdev/aibtc-mcp-server/commit/cc5339a29e7ade3794d6fd2b826d0caf444266da))
* x402 v2 probe parsing, slow sBTC execution, and payment formatting ([#131](https://github.com/aibtcdev/aibtc-mcp-server/issues/131)) ([48ed098](https://github.com/aibtcdev/aibtc-mcp-server/commit/48ed098646828cb010a2b7eadb7f469d7fc28a5c))
* **yield-hunter:** rename feeBuffer to reserve with default 0 ([#48](https://github.com/aibtcdev/aibtc-mcp-server/issues/48)) ([6ad7c43](https://github.com/aibtcdev/aibtc-mcp-server/commit/6ad7c434aa17af660d1b348ffabf3aa9e4a5a5b6)), closes [#44](https://github.com/aibtcdev/aibtc-mcp-server/issues/44)
* **zest:** correct function signatures for all Zest operations ([9e66394](https://github.com/aibtcdev/aibtc-mcp-server/commit/9e66394666d31a6216e75024b3e05ab1a204e1b1))
* **zest:** security improvements and yield hunter documentation ([#42](https://github.com/aibtcdev/aibtc-mcp-server/issues/42)) ([5b5dbde](https://github.com/aibtcdev/aibtc-mcp-server/commit/5b5dbde4fbd8e7ddebe00d9a35902c5d2727a7e3))

## [1.26.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.25.0...v1.26.0) (2026-02-20)


### Features

* **inbox:** allow inbox message resubmission with confirmed txid as payment proof ([#183](https://github.com/aibtcdev/aibtc-mcp-server/issues/183)) ([95c913b](https://github.com/aibtcdev/aibtc-mcp-server/commit/95c913bc7d403b8c150cf370232dc5b34ecb829d))


### Bug Fixes

* add relay health monitoring and nonce gap detection ([88d1126](https://github.com/aibtcdev/aibtc-mcp-server/commit/88d1126a4046570efa5444d88c5433ef95248231)), closes [#172](https://github.com/aibtcdev/aibtc-mcp-server/issues/172) [#173](https://github.com/aibtcdev/aibtc-mcp-server/issues/173)
* Add relay health monitoring and nonce gap detection ([#174](https://github.com/aibtcdev/aibtc-mcp-server/issues/174)) ([88d1126](https://github.com/aibtcdev/aibtc-mcp-server/commit/88d1126a4046570efa5444d88c5433ef95248231))
* **inbox:** make send_inbox_message resilient to stale relay dedup ([#181](https://github.com/aibtcdev/aibtc-mcp-server/issues/181)) ([341613d](https://github.com/aibtcdev/aibtc-mcp-server/commit/341613d7b74cc614d628752844c54eed5e2689c9))

## [1.25.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.24.1...v1.25.0) (2026-02-20)


### Features

* enable Bitflow DEX tools with public API access ([#162](https://github.com/aibtcdev/aibtc-mcp-server/issues/162)) ([aec59e5](https://github.com/aibtcdev/aibtc-mcp-server/commit/aec59e5688aca8ecb8bb5c6b849552f6b706516a))
* improve Bitflow price impact UX and swap safety ([#164](https://github.com/aibtcdev/aibtc-mcp-server/issues/164)) ([0809c50](https://github.com/aibtcdev/aibtc-mcp-server/commit/0809c50e82586abee6644881b66d1a44c52e0d1c))
* **signing:** add schnorr_sign_digest and schnorr_verify_digest for Taproot multisig ([#163](https://github.com/aibtcdev/aibtc-mcp-server/issues/163)) ([089fc41](https://github.com/aibtcdev/aibtc-mcp-server/commit/089fc4159c2d742270f6f364fc5102864898dda9))

## [1.24.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.24.0...v1.24.1) (2026-02-19)


### Bug Fixes

* nonce conflicts and inbox reliability (supersedes [#155](https://github.com/aibtcdev/aibtc-mcp-server/issues/155), [#150](https://github.com/aibtcdev/aibtc-mcp-server/issues/150)) ([#168](https://github.com/aibtcdev/aibtc-mcp-server/issues/168)) ([079727d](https://github.com/aibtcdev/aibtc-mcp-server/commit/079727d09630d3aca80531efee0b2a81b7cd8d72))

## [1.24.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.23.0...v1.24.0) (2026-02-18)


### Features

* replace x402-stacks SDK with native relay and protocol helpers ([#158](https://github.com/aibtcdev/aibtc-mcp-server/issues/158)) ([fdd306f](https://github.com/aibtcdev/aibtc-mcp-server/commit/fdd306f3675b7c05e1608df1955346e1d3650d9e))

## [1.23.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.22.4...v1.23.0) (2026-02-17)


### Features

* add send_inbox_message tool with sponsored x402 flow ([#149](https://github.com/aibtcdev/aibtc-mcp-server/issues/149)) ([aa83803](https://github.com/aibtcdev/aibtc-mcp-server/commit/aa83803fc64d51d0060aad2012ae46dd42a75aa6))

## [1.22.4](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.22.3...v1.22.4) (2026-02-17)


### Bug Fixes

* prevent x402 payment retry loop and inscription pubkey error ([#142](https://github.com/aibtcdev/aibtc-mcp-server/issues/142)) ([6b950e0](https://github.com/aibtcdev/aibtc-mcp-server/commit/6b950e0d86a3a10903dcb30ab1a8ba4dde6eb312))

## [1.22.3](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.22.2...v1.22.3) (2026-02-16)


### Bug Fixes

* x402 registry paths and balance pre-checks ([#136](https://github.com/aibtcdev/aibtc-mcp-server/issues/136)) ([cc5339a](https://github.com/aibtcdev/aibtc-mcp-server/commit/cc5339a29e7ade3794d6fd2b826d0caf444266da))

## [1.22.2](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.22.1...v1.22.2) (2026-02-16)


### Bug Fixes

* x402 v2 probe parsing, slow sBTC execution, and payment formatting ([#131](https://github.com/aibtcdev/aibtc-mcp-server/issues/131)) ([48ed098](https://github.com/aibtcdev/aibtc-mcp-server/commit/48ed098646828cb010a2b7eadb7f469d7fc28a5c))

## [1.22.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.22.0...v1.22.1) (2026-02-16)


### Bug Fixes

* prevent wasted payments, clamp fees, add retry logic ([#126](https://github.com/aibtcdev/aibtc-mcp-server/issues/126)) ([34b8297](https://github.com/aibtcdev/aibtc-mcp-server/commit/34b82971a5fc15f35eaced35c89b444be64da1a5))

## [1.22.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.21.1...v1.22.0) (2026-02-16)


### Features

* add name-claim-fast for single-tx BNS V2 registration ([aae6d26](https://github.com/aibtcdev/aibtc-mcp-server/commit/aae6d26c661f84dc38cd03e7d8d1c101a3d6a01e))
* **settings:** add runtime Hiro API key management via MCP tools ([da43caf](https://github.com/aibtcdev/aibtc-mcp-server/commit/da43caff2197a11296e7d5c990504566ea9161a3)), closes [#120](https://github.com/aibtcdev/aibtc-mcp-server/issues/120)
* **x402:** add probe-before-pay flow to prevent sBTC loss ([6f10042](https://github.com/aibtcdev/aibtc-mcp-server/commit/6f10042c583f34008cfaabe042eedab17050126d)), closes [#119](https://github.com/aibtcdev/aibtc-mcp-server/issues/119)


### Bug Fixes

* **version:** add version detection to identify stale NPX cache ([#124](https://github.com/aibtcdev/aibtc-mcp-server/issues/124)) ([0820df0](https://github.com/aibtcdev/aibtc-mcp-server/commit/0820df06a2fa59deaaf6d46ecc1fd58c9c975068))

## [1.21.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.21.0...v1.21.1) (2026-02-14)


### Bug Fixes

* **api:** document HIRO_API_KEY and complete rate limit handling ([#116](https://github.com/aibtcdev/aibtc-mcp-server/issues/116)) ([b6dc824](https://github.com/aibtcdev/aibtc-mcp-server/commit/b6dc824179eae5a9bfc4750a266a4582b2a524da)), closes [#114](https://github.com/aibtcdev/aibtc-mcp-server/issues/114)

## [1.21.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.20.0...v1.21.0) (2026-02-13)


### Features

* **pillar:** add stacking tools, desktop install, and security improvements ([#108](https://github.com/aibtcdev/aibtc-mcp-server/issues/108)) ([01556c5](https://github.com/aibtcdev/aibtc-mcp-server/commit/01556c575d7f0cf60eeb29d1526d545873e14685))

## [1.20.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.19.2...v1.20.0) (2026-02-13)


### Features

* add post conditions to all transaction sites for PostConditionMode.Deny ([#106](https://github.com/aibtcdev/aibtc-mcp-server/issues/106)) ([404ee0f](https://github.com/aibtcdev/aibtc-mcp-server/commit/404ee0f6d17ce4fb65ed1d7bb49f753623f5ea83))

## [1.19.2](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.19.1...v1.19.2) (2026-02-12)


### Bug Fixes

* correct contract call arguments in sbtc_transfer, give_feedback, and get_reputation ([#103](https://github.com/aibtcdev/aibtc-mcp-server/issues/103)) ([b10bfa4](https://github.com/aibtcdev/aibtc-mcp-server/commit/b10bfa40b41e6412d8fef4e856dd0e910bcd0474)), closes [#102](https://github.com/aibtcdev/aibtc-mcp-server/issues/102)

## [1.19.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.19.0...v1.19.1) (2026-02-12)


### Bug Fixes

* remove double-encoding in sponsored transaction serialization ([#98](https://github.com/aibtcdev/aibtc-mcp-server/issues/98)) ([9f173b8](https://github.com/aibtcdev/aibtc-mcp-server/commit/9f173b869f44b36b667840c559b964536da3595f))
* remove serialize() double-encoding from all transaction sites ([#101](https://github.com/aibtcdev/aibtc-mcp-server/issues/101)) ([508b43b](https://github.com/aibtcdev/aibtc-mcp-server/commit/508b43baf9b22838ddd3ed8d54f353651a80c0af))

## [1.19.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.18.0...v1.19.0) (2026-02-12)


### Features

* add sponsored transaction support for ERC-8004 and sBTC ([#96](https://github.com/aibtcdev/aibtc-mcp-server/issues/96)) ([30f9061](https://github.com/aibtcdev/aibtc-mcp-server/commit/30f90619bf58c101c81a651761079cecacb6affa))

## [1.18.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.17.0...v1.18.0) (2026-02-12)


### Features

* upgrade x402-stacks to v2 + aibtc.com inbox support ([#93](https://github.com/aibtcdev/aibtc-mcp-server/issues/93)) ([8c15e36](https://github.com/aibtcdev/aibtc-mcp-server/commit/8c15e365c145e4f8c363f9cb43c148f7128e48cd))


### Bug Fixes

* make release publish resilient to already-published versions ([#91](https://github.com/aibtcdev/aibtc-mcp-server/issues/91)) ([0df6d06](https://github.com/aibtcdev/aibtc-mcp-server/commit/0df6d064b5deca1d48ac5ba3a5237dc5413be9e5))

## [1.17.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.16.0...v1.17.0) (2026-02-12)


### Features

* add native BTC → sBTC bridge deposit with ordinal safety ([#90](https://github.com/aibtcdev/aibtc-mcp-server/issues/90)) ([77abf0c](https://github.com/aibtcdev/aibtc-mcp-server/commit/77abf0c0c8dcacc6bc79bf98eca0fc436c290c2b))
* add wallet_rotate_password tool ([#87](https://github.com/aibtcdev/aibtc-mcp-server/issues/87)) ([eeadc7f](https://github.com/aibtcdev/aibtc-mcp-server/commit/eeadc7fbc26604dbfa03f621384bbb9e67ba7e65))


### Bug Fixes

* address PR review feedback ([#66](https://github.com/aibtcdev/aibtc-mcp-server/issues/66)) ([a54aa78](https://github.com/aibtcdev/aibtc-mcp-server/commit/a54aa7893e1036c713b47b0d2d2b7ef50256f8e8))

## [1.16.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.15.0...v1.16.0) (2026-02-12)


### Features

* add ERC-8004 identity and reputation tools ([#83](https://github.com/aibtcdev/aibtc-mcp-server/issues/83)) ([1ed5605](https://github.com/aibtcdev/aibtc-mcp-server/commit/1ed560569581f9ea2c55c6c562eade5d9609e048))

## [1.15.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.14.2...v1.15.0) (2026-02-11)


### Features

* add genesis skill reference files ([#80](https://github.com/aibtcdev/aibtc-mcp-server/issues/80)) ([824acee](https://github.com/aibtcdev/aibtc-mcp-server/commit/824acee6ddd0f61822037e0ff8c6a2168cd89678))

## [1.14.2](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.14.1...v1.14.2) (2026-02-08)


### Bug Fixes

* update README description to match package metadata ([#73](https://github.com/aibtcdev/aibtc-mcp-server/issues/73)) ([b9fc23f](https://github.com/aibtcdev/aibtc-mcp-server/commit/b9fc23f968a04c442af0f4f1a5ef10268787522a))

## [1.14.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.14.0...v1.14.1) (2026-02-08)


### Bug Fixes

* update package description for MCP registry ([#71](https://github.com/aibtcdev/aibtc-mcp-server/issues/71)) ([da24fec](https://github.com/aibtcdev/aibtc-mcp-server/commit/da24fec7695d85de79eea8a2cc35b956c3790591))

## [1.14.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.13.1...v1.14.0) (2026-02-08)


### Features

* add MCP registry configuration for modelcontextprotocol.io ([#68](https://github.com/aibtcdev/aibtc-mcp-server/issues/68)) ([2864b3a](https://github.com/aibtcdev/aibtc-mcp-server/commit/2864b3a07b6dc613feddfc77116c6795f70aa715))

## [1.13.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.13.0...v1.13.1) (2026-02-03)


### Bug Fixes

* replace @noble/hashes import with @stacks/encryption ([#62](https://github.com/aibtcdev/aibtc-mcp-server/issues/62)) ([dc6a7a4](https://github.com/aibtcdev/aibtc-mcp-server/commit/dc6a7a4e2b31976f7e8178fa8e484e28484665fd))

## [1.13.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.12.0...v1.13.0) (2026-02-03)


### Features

* add micro-ordinals support with ordinal-aware UTXO management ([#58](https://github.com/aibtcdev/aibtc-mcp-server/issues/58)) ([d2e274a](https://github.com/aibtcdev/aibtc-mcp-server/commit/d2e274a270291b34727cea61511326cedad921fb))


### Bug Fixes

* **ci:** integrate publish workflow into release-please ([#60](https://github.com/aibtcdev/aibtc-mcp-server/issues/60)) ([abdc2fd](https://github.com/aibtcdev/aibtc-mcp-server/commit/abdc2fdd36c410ea0f6c1a1cd0570d797484b36e))

## [1.12.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.11.0...v1.12.0) (2026-02-02)


### Features

* add custom fee support for Stacks transactions ([#54](https://github.com/aibtcdev/aibtc-mcp-server/issues/54)) ([b6f16d8](https://github.com/aibtcdev/aibtc-mcp-server/commit/b6f16d8ef43a44326279d7d50f6afc8830e323ad))
* complete fee support and fix ClawHub CI ([#57](https://github.com/aibtcdev/aibtc-mcp-server/issues/57)) ([da6471b](https://github.com/aibtcdev/aibtc-mcp-server/commit/da6471b69b7865f58a7a05000f0447f79f4dadfb)), closes [#53](https://github.com/aibtcdev/aibtc-mcp-server/issues/53)

## [1.11.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.10.0...v1.11.0) (2026-02-02)


### Features

* add message signing tools (SIP-018, SIWS, BIP-137) ([#49](https://github.com/aibtcdev/aibtc-mcp-server/issues/49)) ([d39ace7](https://github.com/aibtcdev/aibtc-mcp-server/commit/d39ace799bd011a4143a5675c2bb1cc19abf9d89))


### Bug Fixes

* **signing:** update Account field names after refactor ([#52](https://github.com/aibtcdev/aibtc-mcp-server/issues/52)) ([0a41ef3](https://github.com/aibtcdev/aibtc-mcp-server/commit/0a41ef3ad63357ff2a6140b64611426e4c43ad55))
* **yield-hunter:** rename feeBuffer to reserve with default 0 ([#48](https://github.com/aibtcdev/aibtc-mcp-server/issues/48)) ([6ad7c43](https://github.com/aibtcdev/aibtc-mcp-server/commit/6ad7c434aa17af660d1b348ffabf3aa9e4a5a5b6)), closes [#44](https://github.com/aibtcdev/aibtc-mcp-server/issues/44)
* **zest:** security improvements and yield hunter documentation ([#42](https://github.com/aibtcdev/aibtc-mcp-server/issues/42)) ([5b5dbde](https://github.com/aibtcdev/aibtc-mcp-server/commit/5b5dbde4fbd8e7ddebe00d9a35902c5d2727a7e3))

## [1.10.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.9.1...v1.10.0) (2026-01-31)


### Features

* add BNS registration tools with V1/V2 auto-detection ([#45](https://github.com/aibtcdev/aibtc-mcp-server/issues/45)) ([df90072](https://github.com/aibtcdev/aibtc-mcp-server/commit/df90072bc5bb15144be33dfefc40c0ac97b3fa03))

## [1.9.1](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.9.0...v1.9.1) (2026-01-31)


### Bug Fixes

* **ci:** pass token explicitly to clawhub CLI ([#39](https://github.com/aibtcdev/aibtc-mcp-server/issues/39)) ([8e2153e](https://github.com/aibtcdev/aibtc-mcp-server/commit/8e2153e08f8b464ace9440f711cf2ecc086233ed))
* **wallet:** add divider before mnemonic in wallet_create response ([#41](https://github.com/aibtcdev/aibtc-mcp-server/issues/41)) ([88a4c2c](https://github.com/aibtcdev/aibtc-mcp-server/commit/88a4c2ce2adde0b2f1113d4ea7be8d20b672f7e3))

## [1.9.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.8.0...v1.9.0) (2026-01-31)


### Features

* Bitcoin-first wallet experience ([#36](https://github.com/aibtcdev/aibtc-mcp-server/issues/36)) ([528ff08](https://github.com/aibtcdev/aibtc-mcp-server/commit/528ff0818a9b7c185d34f10efb62ce34032a47ca))

## [1.8.0](https://github.com/aibtcdev/aibtc-mcp-server/compare/v1.7.0...v1.8.0) (2026-01-31)


### Features

* add aibtc-bitcoin-wallet Agent Skill with ClawHub publishing ([#33](https://github.com/aibtcdev/aibtc-mcp-server/issues/33)) ([c2993ff](https://github.com/aibtcdev/aibtc-mcp-server/commit/c2993ff10d3a33e2575ed235a5226eb2275123cc))
