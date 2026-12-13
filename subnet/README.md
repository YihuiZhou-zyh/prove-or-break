# 智宠擂台 Pet Arena · Bittensor 子网实现

矿工训练一只宠物的大脑（一个 195 维的小神经网络），每轮用 commit-reveal 把大脑交给验证者；验证者用确定性的相扑模拟让所有宠物两两对打（每对 K 个种子，正向和镜像各打一次），再加一小块和参考机器人的校准赛，按胜率打分，滑动平均后把权重写上链。所有人重放同一场比赛会得到同一个 digest，所以验证者之间可以互相核对。

模拟器是 `src/pet/sim.js`（网页游戏用的同一份）的 Python 逐行移植。**本目录核对过的模拟器版本：`petsim-1.1.0`**（`pet/sim.py` 里的 `SIM_VERSION_VERIFIED`；跨语言对拍测试在 sim.js 的 VERSION 变化时会直接失败，提醒重新核对）。

## 目录

| 路径 | 内容 |
| --- | --- |
| `pet/sim.py` | `sim.js` 比赛部分的 Python 移植：物理步进、三个技能、8 个机器人、网络前向、`new_genome`、`genome_hash`、rng、hash、`new_match`/`step`/`run_match`/`verify`/`digest`、`level`；选手类型 net / bot / tape，`mirror` 选项，`rivals`（从 `pet/rivals.json` 读） |
| `pet/rivals.json` | sim.js 内嵌的 8 只预训练宠物的大脑，由 `tools/extract_rivals.js` 导出 |
| `pet/protocol.py` | `ArenaEntry`（round_id, phase, deadline → commitment / genome / skills / salt），承诺 `sha256(genome 规范字节 ‖ hotkey ‖ salt)`，畸形大脑检查 |
| `pet/scoring.py` | 一轮评分：轮次种子、按 genomeHash 去重、循环赛（正向 + 镜像）、机器人校准、胜率、轮次 digest |
| `pet/trainer.py` | 矿工用的诚实进化策略（1+λ），以及读取游戏导出大脑的 `load_game_export` |
| `pet/transport.py` | 用 SDK 的 `bt.http_auth`（btauth/1 热键签名 HTTP）收发 `ArenaEntry`；请求和响应都签名 |
| `pet/chain.py` | 链访问层（`bt.Subtensor`、`ServeAxon`、`SetWeights`，旧 runtime 时回退到普通 `set_weights`）和离线 `MockChain` |
| `neurons/miner.py` / `neurons/validator.py` | 矿工与验证者进程 |
| `scripts/local_demo.py` | 不连链的完整回合演示：三个不同训练预算的诚实矿工、抄袭者、乱交大脑的作弊者、两个诚实验证者和一个偷懒验证者 |
| `scripts/run_localnet.sh` | 一键在本地 subtensor 链上部署并运行 |
| `scripts/localnet_helper.py` | 只读的链查询小工具（状态、权重、permit） |
| `tests/` | pytest：fixture 逐条复现、和 node 上的 sim.js 实时对拍、协议、去重、真实 HTTP 往返 |

## 一轮怎么进行

1. **种子**：本轮第一个区块的区块哈希 → `round_seed`（sha256 取 4 字节）。所有验证者算出同一组种子。
2. **COMMIT**（前半轮）：验证者向每个登记了 axon 的矿工要承诺。矿工把当前最好的大脑冻结给这一轮，只返回 `sha256(b"petarena-genome-v1" ‖ 技能掩码 1 字节 ‖ 195 个小端 float64 ‖ hotkey ‖ salt)`。
3. **REVEAL**（承诺截止区块之后）：矿工返回 genome、skills、salt；截止前矿工拒绝揭示。验证者用 metagraph 里的 hotkey（不是响应里的）重算承诺，并拒绝畸形大脑（长度不是 195、非数字、非有限值、绝对值大于 64、技能列表不合法）。
4. **去重**：按 genomeHash 记录每个大脑第一次被承诺的区块。最早承诺的 hotkey 拥有它；以后别人再交同一个大脑得 0 分；同一区块同时承诺的平分。
5. **循环赛**：不同的大脑两两对打，每对 K 个种子（默认 3），每个种子打一次正向、一次 `mirror`（互换起始位置和随机流，双方各打一次两个出发点）。
6. **校准**：每个大脑再和 8 个参考机器人各打正向 + 镜像，占分数的 20%（`--arena.calib_share`）。
7. **分数** = 0.8 × 循环赛胜率 + 0.2 × 机器人胜率 → 滑动平均（α = 0.3）→ 归一化后 `set_weights`。
8. **日志**：每个承诺、每对的比分表、每个矿工的胜率、被拒绝或判为重复的原因，以及本轮 digest（所有比赛行 `A|B|seed|mirror|winner|ticks|digest` 的 sha256）。两个诚实验证者拿到同样的揭示，digest 必然相同。

## 关于 SDK 版本（重要）

本目录基于 **bittensor 11.3.11**。这个版本**已经删除了 `bt.Synapse` / `bt.Axon` / `bt.Dendrite`**（SDK 文档："the identity layer that replaced the v10 Axon/Dendrite stack"）。因此：

- `ArenaEntry` 是普通 dataclass，放在 btauth/1 签名的 HTTP POST `/arena` 的 body 里；
- 矿工自己起 HTTP 服务，用 `bt.ServeAxon` 把 `ip:port` 写上链；验证者从 metagraph 读 axon，用 `bt.http_auth.sign` 签请求，用 `bt.http_auth.verify` 校验矿工签名的响应；
- 设权重用 `bt.SetWeights`：自动裁剪/归一化，预检注册和 `weights_rate_limit`，子网开了 commit-reveal 时自动走 drand 时间锁提交。

**两个 `btcli`**：`.venv/bin/btcli` 指向 **bittensor-cli 9.23.2**，下面的命令都按这个版本的 `--help` 核对过。

**系统代理**：如果本机设了系统 SOCKS/HTTP 代理，SDK 的 websocket 会报 `connecting through a SOCKS proxy requires python-socks`。在命令前加 `NO_PROXY='*'` 直连即可。

## 先跑起来（不需要链、不需要钱）

```bash
cd <仓库根目录>
.venv/bin/python -m pytest subnet/tests -q          # 含 3000 场和 node 上 sim.js 的实时对拍（需要 node），约 1 分钟
PET_XCHECK_N=10000 .venv/bin/python -m pytest subnet/tests/test_sim_crosscheck.py -q   # 想多对拍一些
.venv/bin/python subnet/scripts/local_demo.py 4      # 4 轮完整评分 + 共识，打印表格（几分钟，主要花在训练上）
```

## 一、本地链（localnet）部署（已实跑，见 `LOCALNET_RUN.md`）

需要 docker。一条命令完成全部步骤，可重复执行（已有的链、钱包、子网、注册会被复用）：

```bash
cd <仓库根目录>
subnet/scripts/run_localnet.sh                       # 部署并在后台运行
SECOND_VALIDATOR=1 subnet/scripts/run_localnet.sh    # 另外注册、质押并运行第二个验证者，用来对比轮次 digest
subnet/scripts/run_localnet.sh stop                  # 停掉神经元和链容器（链状态随容器删除）
```

脚本做的事（每条 btcli 命令都会打印出来）：

1. `docker run -d --rm --name pob_localnet -p 9944:9944 -p 9945:9945 ghcr.io/opentensor/subtensor-localnet:devnet-ready`
2. 在 `~/.bittensor/wallets-local/` 建钱包：`btcli wallet create --uri alice ...`（预置资金的 Alice）、`pob-owner`、`pob-val`、`pob-miner`（热键 m1/m2/m3）；助记词写入该目录下的 `create.log`（权限 600）。钱包名沿用早期的 `pob` 前缀。
3. `btcli wallet transfer --wallet.name alice --destination <ss58> --amount 5000 ...` 给三个 coldkey 打钱
4. `btcli subnets create ...`（身份字段留空），5. `btcli subnets start ...`
6. `btcli subnets register ...` 注册验证者和 3 个矿工（注册后查链确认，失败重试）
7. `btcli sudo set --param commit_reveal_weights_enabled --value false ...`（原因见下）
8. `btcli stake add --amount 1000 --wallet.name pob-val ...`，等到 validator permit
9. 后台启动 3 个矿工，**训练预算分别是每轮 20 / 5 / 1 代**（`--train.generations`），以及验证者（`--neuron.round_blocks 150`，这个本地链约每秒 3 块，一轮约 50 秒）；日志在 `subnet/logs/`；等到验证者日志出现 `set_weights OK`，再打印链上权重和 incentive。

查看状态：

```bash
export NO_PROXY='*'
.venv/bin/btcli subnets show --netuid 2 --network ws://127.0.0.1:9944
POB_WALLET_PATH=~/.bittensor/wallets-local .venv/bin/python subnet/scripts/localnet_helper.py weights 2
tail -f subnet/logs/validator.log
```

localnet 上的已知差异（详见 `LOCALNET_RUN.md`）：
- 镜像的 runtime（spec 424）比 SDK 11 旧，`bt.SetWeights` 的预检读不到 `SubnetEpochConsensus`，`pet/chain.py` 自动回退到普通的 `set_weights` extrinsic。回退路径做不了时间锁 commit-reveal，所以脚本由 owner 关掉了**权重**的 commit-reveal（矿工大脑的 commit-reveal 是子网协议自己的，不受影响）。测试网 / 主网上走的是 `bt.SetWeights`，权重 commit-reveal 由它自动处理。
- 链不接受登记 `127.0.0.1` 作为 axon 地址，脚本登记本机局域网 IP（`<本机局域网 IP>`，`EXTERNAL_IP` 可覆盖）。

## 二、测试网（testnet）部署

> 需要测试 TAO。参数都已对照 btcli 9.23.2 的 `--help`；创建子网、注册、质押等需要资金的步骤**没有在测试网上执行过**，实际花费以链上为准。

```bash
BTCLI=.venv/bin/btcli
PY=.venv/bin/python

# 1. 钱包（已有可跳过）
$BTCLI wallet create --wallet.name pet-owner --hotkey default
$BTCLI wallet create --wallet.name pet-val   --hotkey default
$BTCLI wallet create --wallet.name pet-miner --hotkey m1

# 2. 成本（只读）和余额
$BTCLI subnets burn-cost --network test
$BTCLI wallet balance --wallet.name pet-owner --network test

# 3. 创建并启动子网
$BTCLI subnets create --subnet-name pet-arena --wallet.name pet-owner --hotkey default --network test
$BTCLI subnets check-start --netuid <NETUID> --network test
$BTCLI subnets start --netuid <NETUID> --wallet.name pet-owner --network test

# 4. 注册
$BTCLI subnets register --netuid <NETUID> --wallet.name pet-val   --hotkey default --network test
$BTCLI subnets register --netuid <NETUID> --wallet.name pet-miner --hotkey m1 --network test

# 5. 给验证者质押以获得 validator permit
$BTCLI stake add --netuid <NETUID> --amount 10 --wallet.name pet-val --hotkey default --network test

# 6. 矿工（需要公网 IP 和开放端口）
NO_PROXY='*' $PY subnet/neurons/miner.py --netuid <NETUID> --subtensor.network test \
  --wallet.name pet-miner --wallet.hotkey m1 --axon.port 8091 --axon.external_ip <你的公网IP> \
  --train.generations 20 --blacklist.force_validator_permit

# 7. 验证者（测试网 12 s/块，建议 --neuron.round_blocks 50 ≈ 10 分钟）
NO_PROXY='*' $PY subnet/neurons/validator.py --netuid <NETUID> --subtensor.network test \
  --wallet.name pet-val --wallet.hotkey default --neuron.round_blocks 50

# 8. 看结果
$BTCLI subnets show --netuid <NETUID> --network test
```

注意：所有验证者必须使用相同的 `--neuron.round_blocks` 和 `--arena.*` 参数（否则 digest 和分数都对不上）；只支持 sr25519 热键；测试网子网若开了权重 commit-reveal，权重要等揭示轮次才在 metagraph 里出现。

## 三、把网页游戏里的宠物拿来挖矿

游戏把宠物存在浏览器的 `localStorage['pet-arena']`，结构是 `{ ..., pet: { name, genome: number[195], skills: string[], level, ... } }`。游戏里暂时没有导出按钮，可以在游戏页面打开开发者工具的控制台执行：

```js
copy(JSON.stringify((({name, genome, skills}) => ({name, genome, skills}))(JSON.parse(localStorage.getItem('pet-arena')).pet)))
```

把剪贴板内容存成 `my-pet.json`，然后：

```bash
NO_PROXY='*' .venv/bin/python subnet/neurons/miner.py --netuid 2 --subtensor.network local \
  --wallet.name pob-miner --wallet.hotkey m1 --wallet.path ~/.bittensor/wallets-local \
  --axon.port 8091 --axon.external_ip <本机局域网 IP> --genome.file my-pet.json
```

`--genome.file` 接受三种格式：`{ "genome": [...195 个数], "skills": [...], "name": "..." }`、只有 195 个数的数组（技能取 `--genome.skills`，默认三个都会），以及整份 `localStorage['pet-arena']` 的 JSON。加载时会做同样的畸形检查；用这个参数时矿工不训练，每轮都交同一个大脑。

矿工自己训练时，最好的大脑每个训练周期后存到 `subnet/logs/genome-<热键名>.json`（`--genome.out` 可改），重启后从那里接着练；文件里的 `genome` / `skills` 也能直接给游戏用。
