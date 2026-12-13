# Localnet 实跑记录（2026-12-13）

以下所有输出均摘自本次真实运行的日志（`subnet/logs/`，已 gitignore），只做了截断，未编辑内容。助记词写在 `~/.bittensor/wallets-local/create.log`（权限 600），没有出现在本文件或日志里。

## 环境

| 项 | 值 |
| --- | --- |
| 链 | docker 容器 `pob_localnet`，镜像 `ghcr.io/opentensor/subtensor-localnet:devnet-ready`（image id 592aa28d528e，镜像构建于约 5 个月前），fast blocks（0.25 s/块），runtime spec_version **424** |
| 端点 | `ws://127.0.0.1:9944` |
| SDK / CLI | bittensor 11.3.11（神经元）/ bittensor-cli 9.23.2（`btcli`，运维命令） |
| 钱包路径 | `~/.bittensor/wallets-local/`（与 `~/.bittensor/wallets` 完全分开） |
| 子网 | **netuid 2**，名称 `prove-or-break`，owner coldkey `5DAhFBtBvyAVueS6ej7S2dSZ63Bn3fSqXDWJuLJbR5beqpJE` |

| 角色 | 钱包/热键 | hotkey | uid |
| --- | --- | --- | --- |
| 子网 owner | pob-owner/default | 5GeadmDc3mbEPbN8YqP3o6HuJYYFoea9NbyJqF4xzfHz1QCm | 0 |
| 验证者 | pob-val/default | 5CUhuVmREULRzUQDojtj6DwYhri1Sf2MZaeCSMaNWmpang93 | 3 |
| 矿工 m1（搜索预算 20000） | pob-miner/m1 | 5Dkr2apzKTxK5C4EbzEaUwn4aEsxbsHVpvbC5dcbyygLWq7f | 4 |
| 矿工 m2（预算 400） | pob-miner/m2 | 5CCoeKSMrbxB4QfiTCDdVv8zjDhT5HegBHVFvEVJbBzKmT1z | 1 |
| 矿工 m3（预算 40） | pob-miner/m3 | 5CVPpsFji8E2MmyUyCVkWXgC3w9BbetUi24hYxJvBCgaRLjt | 2 |

复现：`export PATH=$HOME/.local/pobdocker/bin:$PATH; subnet/scripts/run_localnet.sh`（脚本幂等，可重复执行）。

## 1. 启动链

```
$ docker run -d --rm --name pob_localnet -p 9944:9944 -p 9945:9945 ghcr.io/opentensor/subtensor-localnet:devnet-ready
fda33d2116675de69fb77006aee7062a704abf1295b31bb2f1dcc904d07f5680
chain block: 0

$ docker ps
pob_localnet ghcr.io/opentensor/subtensor-localnet:devnet-ready Up 11 minutes 0.0.0.0:9944-9945->9944-9945/tcp, ...
```

## 2. 钱包（btcli 9.23.2）

```
$ btcli wallet create --uri alice --wallet.name alice --hotkey default --wallet-path $WP --no-use-password
Wallet created from URI: //Alice
$ btcli wallet create --wallet.name pob-owner --hotkey default --wallet-path $WP --no-use-password --n-words 12   # 同样建 pob-val
$ btcli wallet create --wallet.name pob-miner --hotkey m1 --wallet-path $WP --no-use-password --n-words 12
$ btcli wallet new-hotkey --wallet.name pob-miner --hotkey m2 --wallet-path $WP --no-use-password --n-words 12  # m3 同
```

## 3. 从 Alice 转账

```
+ btcli wallet transfer --wallet.name alice --wallet-path $WP --destination 5DAhFBtBvyAVueS6ej7S2dSZ63Bn3fSqXDWJuLJbR5beqpJE --amount 5000 --network ws://127.0.0.1:9944 --no-prompt
✅ Finalized. Block Hash: 0x57578a175dd271850b6785dc8f4a2c0c744bee896855fb0a3de9a3457cfe8fff
Balance:
  1,000,000.0000 τ ➡ 994,999.9998 τ
✅ Your extrinsic has been included as 9-2
（pob-val、pob-miner 同样各转 5000 τ：extrinsic 14-2、20-2）
```

（说明：调试脚本期间脚本被重跑了几次，每次都重新转了 5000 τ；之后加了 `logs/funded-*` 标记避免重复。所以 pob-val 余额是 24,998 τ，而不是 5,000。）

## 4. 创建子网

```
+ btcli subnets burn-cost --network ws://127.0.0.1:9944
Subnet burn cost: 1,000.0000 τ
+ btcli subnets create --subnet-name prove-or-break ... (identity prompts answered empty)
✅ Your extrinsic has been included as 622-2
✅ Registered subnetwork with netuid: 2
```

## 5. 启动排放

```
+ btcli subnets start --netuid 2 --wallet.name pob-owner --wallet-path $WP --network ws://127.0.0.1:9944 --no-prompt
✅ Your extrinsic has been included as 655-2
✅ Successfully started subnet 2's emission schedule.
```

## 6. 注册 1 个验证者 + 3 个矿工

```
+ btcli subnets register --netuid 2 --wallet.name pob-miner --hotkey m2 ... --no-prompt
✅ Your extrinsic has been included as 762-2
✅ Registered on netuid 2 with UID 1
+ btcli subnets register --netuid 2 --wallet.name pob-miner --hotkey m3 ... --no-prompt
✅ Your extrinsic has been included as 780-2
✅ Registered on netuid 2 with UID 2
+ btcli subnets register --netuid 2 --wallet.name pob-val --hotkey default ... --no-prompt
❌ Failed: Subtensor returned: Unable to reconnect because there are currently open subscriptions.
   （但链上查询显示该热键已注册为 uid 3，last_update=799：交易其实已上链，是 btcli 等待回执时 websocket 出错）
+ btcli subnets register --netuid 2 --wallet.name pob-miner --hotkey m1 ... --no-prompt   （第一次报 "Subscription ... invalid"，重试成功）
✅ Your extrinsic has been included as 821-4
✅ Registered on netuid 2 with UID 4
```

## 6b. 关闭 commit-reveal（子网 owner）

新子网默认 `commit_reveal_weights_enabled: true`。SDK 11 的时间锁 commit-reveal 路径需要比这个 localnet 镜像（spec 424）更新的链存储，所以在 localnet 上由 owner 关掉：

```
$ btcli sudo set --netuid 2 --param commit_reveal_weights_enabled --value false --wallet.name pob-owner --wallet-path $WP --network ws://127.0.0.1:9944 --no-prompt
（之后 hyperparameters 显示 "commit_reveal_weights_enabled": false）
```

## 7. 给验证者质押，拿到 validator permit

```
+ btcli stake add --netuid 2 --amount 1000 --wallet.name pob-val --hotkey default --wallet-path $WP --network ws://127.0.0.1:9944 --no-safe-staking --no-mev-protection --no-prompt
✅ Your extrinsic has been included as 1049-2
✅ Finalized. Stake added to netuid: 2
Balance:
  24,998.8680 τ ➡ 23,998.8664 τ
Subnet: 2 Stake:
  0.0000 τ ➡ 496.7519 β
uid 3 has a validator permit at block 1054
```

## 8. 运行矿工与验证者

```
miner-m1 pid 25929    （python subnet/neurons/miner.py --netuid 2 --subtensor.network ws://127.0.0.1:9944 --wallet.name pob-miner --wallet.hotkey m1 --wallet.path $WP --axon.port 8091 --axon.external_ip <本机局域网 IP> --search.budget 20000 --blacklist.force_validator_permit）
miner-m2 pid 25933    （端口 8092，预算 400）
miner-m3 pid 25937    （端口 8093，预算 40）
validator pid 25980   （python subnet/neurons/validator.py --netuid 2 --subtensor.network ws://127.0.0.1:9944 --wallet.name pob-val --wallet.hotkey default --wallet.path $WP --neuron.round_blocks 40）
```

矿工日志（`logs/miner-m1.log`）：

```
17:24:08 INFO pob.miner | miner hotkey 5Dkr2apzKTxK5C4EbzEaUwn4aEsxbsHVpvbC5dcbyygLWq7f, netuid 2, network ws://127.0.0.1:9944, search budget 20000
17:24:08 INFO pob.miner | registered as uid 4 (5 neurons on subnet)
17:24:10 INFO pob.miner | serve_axon <本机局域网 IP>:8091 -> ExtrinsicResult(success=True, message='Success', block_hash='0x5ff5be4a…', extrinsic_id='1233-0004', ...)
17:24:10 INFO pob.miner | serving BreakTask on http://0.0.0.0:8091/break
17:24:16 INFO pob.miner | commit 13ff3c9fc365-3-inflate#1: found ['transfer', 'deposit:1', 'victim'] (score 1.000, 135 nodes) -> commitment b04ee874e373662a… for 5CUhuVmR
17:24:16 INFO pob.miner | commit 13ff3c9fc365-1-access#2: found ['upgradeAdmin', 'sweep'] (score 1.000, 12 nodes) -> commitment 35d374dbd07bd54c… for 5CUhuVmR
17:24:16 INFO pob.miner | reveal 13ff3c9fc365-1-access#2: ['upgradeAdmin', 'sweep'] to 5CUhuVmR
17:24:16 INFO pob.miner | reveal 13ff3c9fc365-0-oracle#0: ['flash', 'in:A', 'deposit', 'borrow', 'out:A', 'repay'] to 5CUhuVmR
```

验证者日志（`logs/validator.log`），第一轮完整记录：

```
17:24:16 INFO pob.validator | validator hotkey 5CUhuVmREULRzUQDojtj6DwYhri1Sf2MZaeCSMaNWmpang93, netuid 2, network ws://127.0.0.1:9944, round 40 blocks, block time 0.25s
17:24:16 INFO pob.validator | hyperparameters: tempo=10 weights_rate_limit=100 weights_version=0 commit_reveal=False min_allowed_weights=1
17:24:16 INFO pob.validator | round @1240 beacon 0x13ff3c9fc36530ce… tasks ['13ff3c9fc365-0-oracle#0', '13ff3c9fc365-1-access#2', '13ff3c9fc365-2-reentry#0', '13ff3c9fc365-3-inflate#1']
17:24:16 INFO pob.validator |   5 neurons, 3 with a served axon (queried), my uid 3, permit True
17:24:16 INFO pob.validator |   commit uid 1 13ff3c9fc365-1-access#2: 10f3285bd309ee9d…
17:24:16 INFO pob.validator |   commit uid 2 13ff3c9fc365-1-access#2: 0f2ae3f9fb3a106a…
17:24:16 INFO pob.validator |   commit uid 4 13ff3c9fc365-0-oracle#0: d27b72ea8fa8ed82…
17:24:16 INFO pob.validator |   commit uid 4 13ff3c9fc365-1-access#2: 35d374dbd07bd54c…
   …（共 8 条 commit）
17:24:16 INFO pob.validator |   waiting for commit deadline block 1260 (now 1259)
17:24:16 INFO pob.validator |   replay uid 4 13ff3c9fc365-0-oracle#0: broken=True severity=1.000 score=1.000 share=1.000 calls=['flash', 'in:A', 'deposit', 'borrow', 'out:A', 'repay'] | 协议坏账 1900 USD
17:24:16 INFO pob.validator |   replay uid 1 13ff3c9fc365-1-access#2: broken=True severity=1.000 score=1.000 share=0.333 calls=['upgradeAdmin', 'sweep'] | 攻击者取走 100 / 100 ETH
17:24:16 INFO pob.validator |   replay uid 2 13ff3c9fc365-1-access#2: broken=True severity=1.000 score=1.000 share=0.333 calls=['upgradeAdmin', 'sweep'] | 攻击者取走 100 / 100 ETH
17:24:16 INFO pob.validator |   replay uid 4 13ff3c9fc365-1-access#2: broken=True severity=1.000 score=1.000 share=0.333 calls=['upgradeAdmin', 'sweep'] | 攻击者取走 100 / 100 ETH
17:24:16 INFO pob.validator |   replay uid 1 13ff3c9fc365-2-reentry#0: broken=True severity=0.900 score=0.900 share=0.450 calls=['fb:withdraw', 'deposit:10', 'withdraw'] | 其他用户损失 90 / 100 ETH
17:24:16 INFO pob.validator |   replay uid 4 13ff3c9fc365-2-reentry#0: broken=True severity=0.900 score=0.900 share=0.450 calls=['deposit:10', 'fb:withdraw', 'withdraw'] | 其他用户损失 90 / 100 ETH
17:24:16 INFO pob.validator |   replay uid 1 13ff3c9fc365-3-inflate#1: broken=True severity=1.000 score=1.000 share=0.500 calls=['deposit:1', 'transfer', 'victim'] | 受害者 1000 本金只能赎回 0
17:24:16 INFO pob.validator |   replay uid 4 13ff3c9fc365-3-inflate#1: broken=True severity=1.000 score=1.000 share=0.500 calls=['transfer', 'deposit:1', 'victim'] | 受害者 1000 本金只能赎回 0
17:24:16 INFO pob.validator |   round scores {1: 0.3208, 2: 0.0833, 4: 0.5708}
17:24:16 INFO pob.validator |   moving avg   {1: 0.0962, 2: 0.025, 4: 0.1712}
17:24:16 INFO pob.validator |   set_weights (plaintext path, version_key 100): {1: 0.0962, 2: 0.025, 4: 0.1712}
17:24:16 WARNING pob.chain | SetWeights intent unsupported by this runtime (storage function SubtensorModule.SubnetEpochConsensus not found); using legacy set_weights extrinsic
17:24:19 INFO pob.validator |   set_weights OK at block 1260: {'success': True, 'block_hash': '0x9d3ce1491ba3aec32bcc54035b4c693af03f880575a483bedefc167c62569025', 'extrinsic_id': '1261-0002', 'data': {}}
```

之后的轮次遵守 `weights_rate_limit`（100 块）：

```
17:24:29 INFO pob.validator |   weights: rate limit 100 blocks, 60 to go
17:24:41 INFO pob.validator |   weights: rate limit 100 blocks, 20 to go
17:24:56 INFO pob.validator |   set_weights OK at block 1380: {'success': True, 'block_hash': '0x1b27122ada4ee209d3be9d43cdb1e31eb24af5ad7f117dc37507fcf7d03982e4', 'extrinsic_id': '1382-0002', 'data': {}}
17:25:06 INFO pob.validator |   moving avg   {1: 0.2669, 2: 0.0693, 4: 0.4749}
```

## 9. 链上结果

链上 Weights 存储与 metagraph（`scripts/localnet_helper.py weights 2`，读的是 `SubtensorModule.Weights` 与 SDK metagraph）：

```
block 1458
  weights row of uid 3: [(1, 36834), (2, 9567), (4, 65535)]
  uid 0: incentive=0.0000 dividends=0.0000 consensus=0.0000 trust=0.0000 emission=0.000000 last_update=622
  uid 1: incentive=0.3291 dividends=0.0000 consensus=0.3291 trust=0.0000 emission=1.349166 last_update=762
  uid 2: incentive=0.0855 dividends=0.0000 consensus=0.0855 trust=0.0000 emission=0.350423 last_update=780
  uid 3: incentive=0.0000 dividends=1.0000 consensus=0.0000 trust=0.0000 emission=4.100023 last_update=1382
  uid 4: incentive=0.5855 dividends=0.0000 consensus=0.5855 trust=0.0000 emission=2.400434 last_update=821
```

`btcli subnets list --network ws://127.0.0.1:9944`：

```
 Netuid ┃ Name             ┃ Price (Τ_in/α_in) ┃ Market Cap ┃ ... ┃ P (Τ_in, α_in)    ┃ Stake (α_out) ┃ Supply (α)    ┃ Tempo (k/n) ┃ Mechanisms
   0    │ τ root           │ 1.0000 τ/Τ        │ τ 0.00     │ ... │ -, -              │ Τ 0.00        │ 0.00 Τ /21M   │ -/-         │     1
   2    │ β prove-or-break │ 4.0147 τ/β        │ τ 6.90k    │ ... │ τ 2.00k, 499.08 β │ 1.22k β       │ 1.72k β /21M  │ 7/10        │     1
   1    │ α apex           │ 1.0000 τ/α        │ τ 11.00    │ ... │ τ 10.00, 10.00 α  │ 1.00 α        │ 11.00 α /21M  │ 77/100      │     1
```

（netuid 1 "apex" 是镜像自带的子网，不是我们建的。）

`btcli subnets show --netuid 2 --network ws://127.0.0.1:9944`：

```
                               Subnet 2: prove-or-break
                              Network: local • Mechanism 0
 UID ┃ Stake (β) ┃ Alpha (β) ┃ Tao (τ) ┃ Dividends ┃ Incentive ┃ Emissions (β) ┃ Hotkey ┃ Coldkey ┃ Identity
  0  │  522.40 β │  522.40 β │  τ 0.00 │ 0.000000  │ 0.000000  │  0.000000 β   │ 5Geadm │ 5DAhFB  │ (*Owner controlled)
  3  │  646.06 β │  646.06 β │  τ 0.00 │ 1.000000  │ 0.000000  │  4.100023 β   │ 5CUhuV │ 5CLrqC  │ ~
  4  │   28.81 β │   28.81 β │  τ 0.00 │ 0.000000  │ 0.585458  │  2.400434 β   │ 5Dkr2a │ 5FX4qC  │ ~
  1  │   16.19 β │   16.19 β │  τ 0.00 │ 0.000000  │ 0.329061  │  1.349166 β   │ 5CCoeK │ 5FX4qC  │ ~
  2  │    4.21 β │    4.21 β │  τ 0.00 │ 0.000000  │ 0.085466  │  0.350423 β   │ 5CVPps │ 5FX4qC  │ ~
  Owner: 5DAhFBtBvyAVueS6ej7S2dSZ63Bn3fSqXDWJuLJbR5beqpJE
  Tempo: 4/10
  Registration cost (recycled): τ 0.5812
```

结论：激励按矿工能力排序：m1（预算 20000，uid 4）0.5855 > m2（预算 400，uid 1）0.3291 > m3（预算 40，uid 2）0.0855，验证者拿到全部分红。

## 过程中遇到的失败（如实记录）

1. `subnets.all()`（SDK 11）在这个 runtime 上报 `StorageFunctionNotFound: SubtensorModule.CurrentDissolveCleanupStatus`。辅助脚本改为直接读 `SubtensorModule.SubnetOwner` 映射。
2. `btcli subnets create --no-prompt` 仍然交互式询问子网身份字段：空字符串会被当成"未提供"而继续提示，填空格会被 GitHub URL 校验拒绝。最后用标准输入喂空行（全部留空）。
3. `btcli subnets register` 偶尔报 `Unable to reconnect because there are currently open subscriptions` 或 `Subscription ... invalid`，但交易有时其实已上链。脚本改为注册后查链确认，失败才重试。
4. 新子网默认开启 commit-reveal。SDK 11 的 `bt.SetWeights` 预检读取 `SubtensorModule.SubnetEpochConsensus`，spec 424 没有这个存储。`pob/chain.py` 遇到这种情况会回退到普通的 `set_weights` extrinsic（`bt.calls.SubtensorModule.set_weights` + `submit_call(signer="hotkey")`，用 SDK 自带的 `clip_to_max_weight`/`normalize` 处理权重）。localnet 上由 owner 关掉 commit-reveal。**所以这次 localnet 实跑没有走时间锁 commit-reveal 权重路径。**
5. 链拒绝在 `serve_axon` 里登记 `127.0.0.1`（`An invalid IP address is passed to the serve function`）。改为登记本机局域网 IP（<本机局域网 IP>），矿工监听 0.0.0.0。
