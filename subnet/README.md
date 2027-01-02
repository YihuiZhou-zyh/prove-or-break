# 智宠擂台 Pet Arena · Bittensor 子网实现

矿工训练一只宠物的大脑（一个 195 维的小神经网络），每轮用 commit-reveal 把大脑交给验证者；验证者用确定性的相扑模拟让所有宠物两两对打（每对 K 个种子，正向和镜像各打一次），再加一小块和参考机器人的校准赛，按胜率打分，滑动平均后把权重写上链。所有人重放同一场比赛会得到同一个 digest，所以验证者之间可以互相核对。

模拟器是 `src/pet/sim.js`（网页游戏用的同一份）的 Python 逐行移植。**本目录核对过的模拟器版本：`petsim-1.1.0`**（`pet/sim.py` 里的 `SIM_VERSION_VERIFIED`；跨语言对拍测试在 sim.js 的 VERSION 变化时会直接失败，提醒重新核对）。

## 目录

| 路径 | 内容 |
| --- | --- |
| `pet/sim.py` | `sim.js` 比赛部分的 Python 移植：物理步进、三个技能、8 个机器人、网络前向、`new_genome`、`genome_hash`、rng、hash、`new_match`/`step`/`run_match`/`verify`/`digest`、`level`；选手类型 net / bot / tape，`mirror` 选项，`rivals`（从 `pet/rivals.json` 读） |
| `pet/rivals.json` | sim.js 内嵌的 8 只预训练宠物的大脑，由 `tools/extract_rivals.js` 导出 |
| `pet/protocol.py` | `ArenaEntry`（round_id, phase, deadline → commitment / genome / skills / salt），承诺 `sha256(genome 规范字节 ‖ hotkey ‖ salt)`，畸形大脑检查 |
| `pet/scoring.py` | 一轮评分：轮次种子、按行为去重、循环赛（正向 + 镜像）、机器人校准、胜率、轮次 digest |
| `pet/trainer.py` | 矿工用的诚实进化策略（1+λ），以及读取游戏导出大脑的 `load_game_export` |
| `pet/transport.py` | 用 SDK 的 `bt.http_auth`（btauth/1 热键签名 HTTP）收发 `ArenaEntry`；请求和响应都签名 |
| `pet/chain.py` | 链访问层（`bt.Subtensor`、`ServeAxon`、`SetWeights`，旧 runtime 时回退到普通 `set_weights`）和离线 `MockChain` |
| `neurons/miner.py` / `neurons/validator.py` | 矿工与验证者进程 |
| `scripts/local_demo.py` | 不连链的完整回合演示：三个不同训练预算的诚实矿工、抄袭者、乱交大脑的作弊者、两个诚实验证者和一个偷懒验证者 |
| `scripts/run_localnet.sh` | 一键在本地 subtensor 链上部署并运行 |
| `scripts/localnet_helper.py` | 只读的链查询小工具（状态、权重、permit） |
| `scripts/deploy_testnet.py` / `scripts/run_testnet.sh` | 在公共测试网上部署子网 / 启停矿工和验证者 |
| `tests/` | pytest：fixture 逐条复现、和 node 上的 sim.js 实时对拍、协议、去重、真实 HTTP 往返 |

## 一轮怎么进行

1. **COMMIT**（前半轮）：验证者向每个登记了 axon 的矿工要承诺。矿工把当前最好的大脑冻结给这一轮，只返回 `sha256(b"petarena-genome-v1" ‖ 技能掩码 1 字节 ‖ 195 个小端 float64 ‖ hotkey ‖ salt)`。
2. **REVEAL**（承诺截止区块之后）：矿工返回 genome、skills、salt；截止前矿工拒绝揭示。轮次和截止区块由矿工按自己看到的区块高度和 `--neuron.round_blocks` 计算，不采信请求里的值。验证者用 metagraph 里的 hotkey（不是响应里的）重算承诺，并拒绝畸形大脑（长度不是 195、非数字、非有限值、绝对值大于 64、技能列表不合法）。
3. **种子**：承诺截止区块的哈希，等它最终确认（finalized）后才读 → `round_seed`（sha256 取 4 字节）。承诺窗口开着时谁都不知道种子，所有验证者算出同一组种子。
4. **去重**：按**行为**比较大脑（在 32 组固定输入上比较网络输出，平均差小于 0.02 视为同一个），所以交换神经元、翻转正负号、加微小噪声都不能把抄来的大脑变成“新”的。最早承诺的 hotkey 拥有它；以后别人再交得 0 分；同一区块同时承诺的平分。
5. **循环赛**：不同的大脑（最多 64 个，超出时由种子抽签，没抽中的保留原来的滑动平均）两两对打，每对 K 个种子（默认 3），每个种子打一次正向、一次 `mirror`（互换起始位置和随机流，双方各打一次两个出发点）。
6. **校准**：每个大脑再和 8 个参考机器人各打正向 + 镜像，占分数的 20%（`--arena.calib_share`）。
7. **分数**：胜率 w = 0.8 × 循环赛胜率 + 0.2 × 机器人胜率，奖励 = (e^(8w) − 1) / (e^8 − 1)，越往上每一分越难拿、也越值钱 → 滑动平均（α = 0.3）→ 归一化后 `set_weights`。
8. **日志**：每个承诺、每对的比分表、每个矿工的胜率、被拒绝或判为重复的原因，以及本轮 digest（所有比赛行 `A|B|seed|mirror|winner|ticks|digest` 的 sha256）。两个诚实验证者拿到同样的揭示，digest 必然相同。

## 安全性：已处理的攻击和已知限制

`tests/test_hostile_peers.py` 和 `tests/test_protocol.py` 里每一条都有回归测试：

- 一个矿工返回畸形数据（超大整数、非法字符、错误类型、深层嵌套）、极慢地逐字节回复、或返回重定向，都只影响它自己，不会中断整轮。
- 请求方不能用伪造的截止区块提前骗出大脑，也不能用假轮次挤掉真轮次。
- 在 `test` / `finney` 上，验证者不会连接内网地址（`--neuron.axon_host_override` 除外）。
- 停止服务的矿工，滑动平均会逐轮衰减。不同网络、不同子网的状态文件互相独立。
- 矿工的 HTTP 服务限制并发连接数和单个连接的总时长。

还没有解决的：

- 承诺发给各个验证者，没有写到链上。矿工可以给不同验证者交不同的大脑；新加入、没有历史记录的验证者会把旧抄袭当成新大脑。
- 行为去重只提高抄袭成本：噪声足够大的抄袭仍会被当成新大脑，但通常也打得更差。
- 没训练过的宠物仍能拿到少量奖励，这是有意保留的，让新矿工有起步空间。指数奖励曲线把它压到很低：实测 4 只训练过的宠物对 5 / 20 个未训练的热键，后者合计权重从线性奖励的 28% / 67% 降到 2% / 16%；链上注册费每注册一个还会涨 26%。批量注册是否真的亏本，取决于当时的代币价格和注册费。
- 矿工端口直接暴露在公网时，仍需要防火墙或反向代理来抵御大流量攻击。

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

测试 TAO 从 [Taoswap 水龙头](https://taoswap.org/testnet-faucet) 的 “For anyone” 模式领取（需要人工通过验证，每天一次，每次 10 个）。官方的 `btcli wallet faucet` 在公共测试网上不可用。

```bash
PY=.venv/bin/python

# 1. 建钱包：pet-owner/default，pet-val/default 和 v2，pet-miner/m1、m2、m3
.venv/bin/btcli wallet create --help

# 2. 只读检查：余额、实时价格、还缺哪些步骤
$PY subnet/scripts/deploy_testnet.py status

# 3. 创建并启动子网、注册 5 个热键、给两个验证者质押。可重复执行，已完成的步骤会跳过
$PY subnet/scripts/deploy_testnet.py deploy --wait

# 4. 后台运行 3 个矿工和 3 个验证者（其中一个是子网所有者），日志在 subnet/logs/
NETUID=<NETUID> subnet/scripts/run_testnet.sh start     # 也可以 stop / status
```

- **创建子网有全网冷却期**：每 720 个区块（约 2.4 小时）只能创建一个，`--wait` 会等到名额开放。
- **新子网的注册费从约 1 TAO 开始**，每注册一个涨 26%，每 360 个区块减半。`--wait` 会等到价格低于 `--max-burn`（默认 0.5）。
- **所有者必须自己跑一个验证者。** 链会把根验证者的投票权自动分给新子网所有者的热键（`ParentKeys`），约占全部投票权的 99%。所有者不设权重，共识会把所有矿工压成 0 分。
- **第一个周期结束前，每一轮都是空的。** 矿工只回应有验证者许可（permit）的热键，而许可要到子网第一次结算时才发放，最多等 360 个区块（约 72 分钟）。这段时间日志里的 `403 blacklisted` 是正常的。
- **axon 地址会永久公开在链上。** `run_testnet.sh` 默认登记一个不可达的文档地址（`203.0.113.1`），由同一台机器上的验证者改连 `127.0.0.1`，不会暴露你的公网 IP。要让别人的验证者访问你的矿工，用 `EXTERNAL_IP=<公网 IP> BIND_IP=0.0.0.0` 并开放 8091–8093 端口。

注意：所有矿工和验证者必须使用相同的 `--neuron.round_blocks`，所有验证者还必须使用相同的 `--arena.*` 参数（否则 digest 和分数都对不上）；只支持 sr25519 热键；测试网子网若开了权重 commit-reveal，权重要等揭示轮次才在 metagraph 里出现。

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

矿工自己训练时，最好的大脑每个训练周期后存到 `subnet/logs/genome-<网络>-<netuid>-<热键地址>.json`（`--genome.out` 可改），重启后从那里接着练；文件里的 `genome` / `skills` 也能直接给游戏用。
