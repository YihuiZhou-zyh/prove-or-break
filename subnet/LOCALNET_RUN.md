# 本地链实跑记录（Pet Arena / 智宠擂台）

2026-12-13，在本机的本地 subtensor 链（docker 容器 `pob_localnet`，镜像 `ghcr.io/opentensor/subtensor-localnet:devnet-ready`，runtime spec 424）上运行。下面的输出都摘自真实日志：`subnet/logs/`（已 gitignore）。局域网地址统一写成 `<本机局域网 IP>`，钱包路径写成 `$WP`（= `~/.bittensor/wallets-local`）。模拟器版本 **petsim-1.1.0**。

## 1. 环境与命令

链、钱包、子网（netuid 2）和注册沿用之前的部署。这次先停掉旧的神经元进程（自己的 pid 文件），再执行：

```bash
export PATH=$HOME/.local/pobdocker/bin:$PATH
SECOND_VALIDATOR=1 bash subnet/scripts/run_localnet.sh > subnet/logs/run_localnet.out 2>&1
```

脚本复用已有的链、钱包、子网和注册，然后做了这些事：为第二个验证者新建热键 `pob-val/v2` 并注册，给它质押，然后后台启动 3 个矿工和 2 个验证者：

```
miner-m1 pid 63732   neurons/miner.py ... --wallet.hotkey m1 --axon.port 8091 --axon.external_ip <本机局域网 IP> --train.generations 20 --blacklist.force_validator_permit
miner-m2 pid 63736   ... --wallet.hotkey m2 --axon.port 8092 ... --train.generations 5
miner-m3 pid 63741   ... --wallet.hotkey m3 --axon.port 8093 ... --train.generations 1
validator pid 63884     neurons/validator.py --netuid 2 --wallet.name pob-val --wallet.hotkey default --neuron.round_blocks 150
validator-v2 pid 63886  neurons/validator.py --netuid 2 --wallet.name pob-val --wallet.hotkey v2 --neuron.round_blocks 150
```

之后两个验证者都改成 `--neuron.round_blocks 60` 重启过（原因见第 6 节）。现在运行的进程见 `subnet/logs/*.pid`；`subnet/scripts/run_localnet.sh stop` 会全部停掉，并停止链容器。

另外，owner 把子网链上身份的名字改成了 `pet-arena`：

```
btcli subnets set-identity --netuid 2 --subnet-name pet-arena --description "Pet Arena: ..." --wallet.name pob-owner ...
✅ Your extrinsic has been included as 6646-2
✅ Successfully set subnet identity
    subnet_name │ pet-arena
```

## 2. 注册的神经元（结束时，block 7074）

| uid | 角色 | hotkey | 训练预算 | stake (α) | axon |
| --- | --- | --- | --- | --- | --- |
| 0 | 子网 owner | 5Gead…QCm | – | 1684.7 | – |
| 1 | 矿工 m2 | 5CCoe…mT1z | **每轮 5 代** | 753.7 | `<本机局域网 IP>:8092` |
| 2 | 矿工 m3 | 5CVPp…aRLjt | **每轮 1 代** | 222.9 | `<本机局域网 IP>:8093` |
| 3 | 验证者 pob-val/default | 5CUhu…ang93 | – | 2937.0 | – |
| 4 | 矿工 m1 | 5Dkr2…yygLWq7f | **每轮 20 代** | 1307.0 | `<本机局域网 IP>:8091` |
| 5 | 验证者 pob-val/v2（本次新注册） | 5GTRy…nRphjcXk | – | 102.0 | – |

子网参数：`tempo 10, weights_rate_limit 100, weights_version 0, commit_reveal_weights_enabled false, min_allowed_weights 1, max_validators 64`。

## 3. 矿工日志（摘录）

```
19:22:46 pet.miner | commit r6900: genome ac8195e2 skills ['dash', 'brace', 'feint'] -> commitment 71d274a6de40f381… (to 5CUhuVmR)
19:23:21 pet.miner | train: 20 generations in 35.2s -> gen 120, fitness 49.9, ladder target 3 (bracer), sigma 0.600, genome c94172a1
19:25:26 pet.miner | reveal r6900: genome ac8195e2 to 5CUhuVmR
19:25:26 pet.miner | reveal r6900: genome ac8195e2 to 5GTRyNHh
            (m1；m2 同期: "train: 5 generations in 10.0s -> gen 30"，m3: "train: 1 generations in 3.0s -> gen 6")
18:59:51 pet.transport | blacklisted 5GTRyNHhb4Wmkdvr9GD8b2jh4HRVaiz3tGaCvT23nRphjcXk: no validator permit
            (第一轮时 v2 的质押还没生效，矿工按 --blacklist.force_validator_permit 拒绝了它)
```

矿工在每轮 commit 之后训练下一周期，所以一轮交上去的是上一个训练周期的结果。最好的大脑每个周期后写入 `subnet/logs/genome-m*.json`。

## 4. 验证者日志（一整轮，r6960）

```
19:28:01 pet.validator | round r6960: block hash 0x54f979a3e9ac8b50… -> seed 1848013738
19:28:01 pet.validator |   6 neurons, 3 with a served axon (queried), my uid 3, permit True
19:28:01 pet.validator |   commit uid 1: 2fd71604f52c25ec… (block 6961)
19:28:01 pet.validator |   commit uid 2: 989b97d8c2616bc5… (block 6961)
19:28:01 pet.validator |   commit uid 4: 3df8084d1cd4ffe3… (block 6961)
19:28:01 pet.validator |   waiting for commit deadline block 6990 (now 6961)
19:30:41 pet.validator |   arena: 3 distinct genomes, 66 matches (K=3, normal+mirrored, calibration share 20%) in 2.0s
19:30:41 pet.validator |   pairing 7580afde vs c41eff12: 0-6
19:30:41 pet.validator |   pairing 7580afde vs c94172a1: 6-0
19:30:41 pet.validator |   pairing c41eff12 vs c94172a1: 6-0
19:30:41 pet.validator |   uid 1 genome c41eff12: arena 12/12, bots 7/16 -> win rate 0.888, score 0.888
19:30:41 pet.validator |   uid 2 genome 7580afde: arena 6/12, bots 1/16 -> win rate 0.413, score 0.413
19:30:41 pet.validator |   uid 4 genome c94172a1: arena 0/12, bots 1/16 -> win rate 0.013, score 0.013
19:30:41 pet.validator |   round digest ab689aa4881a8d0f533c31fb5974479af63ee09b8b99e8fe48f8fb3cf9aaddf0 (sim petsim-1.1.0)
19:30:41 pet.validator |   round scores {1: 0.8875, 2: 0.4125, 4: 0.0125}
19:30:41 pet.validator |   moving avg   {1: 0.5583, 2: 0.3134, 4: 0.2239}
19:30:41 pet.validator |   weights: rate limit 100 blocks, 39 to go
```

下一轮的权重提交：

```
19:37:09 pet.validator |   set_weights (plaintext path, version_key 110): {1: 0.5608, 2: 0.3069, 4: 0.308}
19:37:09 pet.chain | SetWeights intent unsupported by this runtime (storage function SubtensorModule.SubnetEpochConsensus not found); using legacy set_weights extrinsic
19:38:16 pet.validator |   set_weights OK #2 at block 7051: {'success': True, 'block_hash': '0x4f8be40c…', 'extrinsic_id': '7053-0003'}
```

### 每轮胜率（验证者 uid 3）

| 轮次 | uid 4 = m1（20 代/轮） | uid 1 = m2（5 代/轮） | uid 2 = m3（1 代/轮） | 本轮 digest |
| --- | --- | --- | --- | --- |
| r6600 | **0.825** | 0.400 | 0.013 | 4bd0ed73… |
| r6780 | 0.358 | **0.796** | 0.133 | 84ae416e… |
| r6840 | 0.354 | **0.650** | 0.333 | c42bd0b0… |
| r6900 | 0.342 | 0.408 | **0.600** | 11f1fe4f… |
| r6960 | 0.013 | **0.888** | 0.413 | ab689aa4… |
| r7020 | 0.504 | **0.567** | 0.292 | ae67260b… |

（r6720 这一轮验证者重启后加入得太晚，按设计跳过了。）

## 5. 链上结果

### set_weights 次数

| 验证者 | 成功上链的 set_weights（区块） |
| --- | --- |
| uid 3 | 6676、6812、6931、7051（4 次） |
| uid 5（v2） | 6812、6931、7051（3 次） |

6812 那一次两个验证者的日志写的都是 `set_weights failed: ChainError: Connection lost while waiting for a subscription response ... The transaction may already be on chain`，但链上 `last_update` = 6812，权重行也和日志里的滑动平均一致，说明它其实已经上链。

### 两个验证者的轮次 digest

| 轮次 | uid 3 | uid 5（v2） |
| --- | --- | --- |
| r6600 | 4bd0ed73… | e3b0c442…（空：被拉黑，见第 3 节） |
| r6780 | 84ae416efa80ae8d… | 84ae416efa80ae8d… ✔ |
| r6840 | c42bd0b0298098fd… | c42bd0b0298098fd… ✔ |
| r6900 | 11f1fe4f2a692c35… | 11f1fe4f2a692c35… ✔ |
| r6960 | ab689aa4881a8d0f… | ab689aa4881a8d0f… ✔ |
| r7020 | ae67260b707e0710… | ae67260b707e0710… ✔ |

v2 拿到 permit 之后，每一轮两个验证者独立重放 66 场比赛，得到的 digest 完全一致。

### 结束时的权重和激励（`localnet_helper.py weights 2`，block 7073）

```
weights row of uid 3: [(1, 65535), (2, 35861), (4, 35989)]
weights row of uid 5: [(1, 65535), (2, 37122), (4, 32289)]
uid 1: incentive=0.4774 consensus=0.4770 emission=1.957272
uid 2: incentive=0.2612 consensus=0.2610 emission=1.071026
uid 3: dividends=0.9696 emission=3.975422 last_update=7053
uid 4: incentive=0.2614 consensus=0.2620 emission=1.071725
uid 5: dividends=0.0304 emission=0.124601 last_update=7053
```

| 矿工 | 训练预算 | 链上 incentive |
| --- | --- | --- |
| m2（uid 1） | 每轮 5 代 | **0.477** |
| m1（uid 4） | 每轮 20 代 | 0.261 |
| m3（uid 2） | 每轮 1 代 | 0.261 |

两个验证者的 dividends（0.970 / 0.030）大致跟质押比例走（2937 α / 102 α）。

**这次的结果里，算力最大的 m1 并没有赢。** m1 的训练器很快把机器人阶梯爬到了 `bear`（第 6 级），但它在和其他宠物的对战里经常输（r6960 是 0/12）。m2 的大脑在宠物对战里更强。这个子网的分数 80% 来自宠物之间的对战，所以“练得多”不一定等于“分高”。离线实验里（`scripts/local_demo.py` 和训练器的调试运行）预算和胜率大致单调，但会被个别种子打破。这是训练器的问题，不是评分路径的问题：可以给矿工训练加入更多宠物对手，或者用循环赛里的对手做 hall of fame。

## 6. 遇到的问题（如实记录）

1. **本地链在主机负载下分叉、变慢。** 主机负载很高（load average ≈ 30，主要是别的程序）。链节点日志出现 `TrieDB iteration error: Database missing expected key` 的 panic，`best` 在两个分叉之间来回跳，`finalized` 一度停在 #6681，出块从约 3 块/秒掉到约 0.13 块/秒。验证者原来每 0.125 秒查一次区块高度，现在改成每 1.5 秒查一次，之后链恢复（finalized 继续前进）。因为出块慢，轮次从 150 块改成 60 块（`run_localnet.sh` 的默认值也改了）。
2. **第二个验证者的质押“消失”过一次。** 第一次给 v2 的质押 btcli 报了 websocket 错误（`Unable to reconnect because there are currently open subscriptions`）。手动重试后状态显示 99.75 α 并有 permit，但不久后又变回 0，coldkey 余额也回到原值，应该是落在了被丢弃的分叉上。中间一次重试报 `Transaction has a bad signature`，一次报节点 trap。链恢复后再试，结果是 `✅ Finalized. Stake added`，之后一直稳定。
3. **验证者 v2 崩溃过一次。** 主循环的 `chain.block()` 遇到 `RpcConnectionError: no response during the WebSocket handshake`（节点过载），异常没有被捕获。现在主循环和等区块的地方都会重试，两个验证者都已换成新代码重启。
4. **重启后第一次 set_weights 被链拒绝**（`A per-key rate limit blocked this extrinsic`）：进程重启后不知道上一次权重是 6812 上链的，下一轮自动成功了。
5. **权重 commit-reveal 是关着的**（`commit_reveal_weights_enabled false`）。原因：这个镜像的 runtime（spec 424）比 SDK 11 旧，`bt.SetWeights` 的预检读不到 `SubnetEpochConsensus`，`pet/chain.py` 回退到普通的 `set_weights` extrinsic，而回退路径做不了时间锁 commit-reveal，所以之前由 owner 用 `btcli sudo set --param commit_reveal_weights_enabled --value false` 关掉了。注意：这只影响**权重**；矿工大脑本身的 commit-reveal 是子网协议的一部分，照常运行。在测试网 / 主网上走的是 `bt.SetWeights`，权重 commit-reveal 由 SDK 自动处理（这一点没有在测试网上实跑）。
6. owner 改子网身份时，btcli 的交互默认值保留了旧的子网 URL，链上身份里还留着那一项（名字和描述已经换掉）。

## 7. 没做 / 没验证的

- 没在测试网上跑（只做过只读查询）。
- 抄袭者和作弊者没有在本地链上跑，只在 `scripts/local_demo.py`（离线）和 pytest 里验证过。
- 两个验证者在同一台机器上、读同一个节点；不同节点看到不同分叉时，同一轮可能拿到不同的区块哈希，digest 就会不同。这种情况这次没有遇到。
