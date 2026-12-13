# Prove-or-Break 破壁 · Bittensor 子网实现

矿工收到一个玩具金库合约任务（4 类模板 × 变体）和不变量，返回一串可重放的调用序列；验证者确定性重放、打分（严重度 × 效率，同一任务的所有攻破者均分），答案用 commit-reveal 防抄袭，权重写上链。

## 目录

| 路径 | 内容 |
| --- | --- |
| `pob/engine.py` | `src/engine.js` 任务侧的逐行 Python 移植：4 个模板与变体、`make_task`、`replay`（回滚语义一致，闪电贷未还整串回滚）、`score_of`、`SOLUTIONS`、mulberry32 `rng`、迭代加深 `search` |
| `pob/tasks.py` | `task_for(epoch_seed, index)`：用本轮首个区块的区块哈希做随机信标，所有验证者推出同一组题 |
| `pob/protocol.py` | `BreakTask`（task_key, variant, task_id, phase, deadline → commitment / calls / salt）与承诺 `sha256(json([task_id, calls, hotkey, salt]))` |
| `pob/transport.py` | 用 SDK 的 `bt.http_auth`（btauth/1 热键签名 HTTP）收发 `BreakTask`；请求和响应都签名 |
| `pob/chain.py` | 链访问层（`bt.Subtensor`、`ServeAxon`、`SetWeights`）和离线 `MockChain` |
| `pob/scoring.py` | 验证者评分：验 commit → 重放 → 均分 → 滑动平均 |
| `neurons/miner.py` / `neurons/validator.py` | 矿工与验证者进程 |
| `scripts/local_demo.py` | 不连链的完整回合演示（诚实矿工、两种抄袭者、刷分者） |
| `scripts/run_localnet.sh` | 一键在本地 subtensor 链上部署并运行 |
| `tests/` | pytest，含与 JS 引擎的逐条对拍 |

## 关于 SDK 版本（重要）

本目录基于 **bittensor 11.3.11**。这个版本**已经删除了 `bt.Synapse` / `bt.Axon` / `bt.Dendrite`**，SDK 文档原话是 btauth/1 是 "the identity layer that replaced the v10 Axon/Dendrite stack"。因此：

- `BreakTask` 是普通 dataclass，放在 btauth/1 签名的 HTTP POST `/break` 的 body 里，而不是 `bt.Synapse` 子类；
- 矿工自己起 HTTP 服务（标准库 `ThreadingHTTPServer`），用 `bt.ServeAxon` 把 `ip:port` 写上链；验证者从 metagraph 读 axon，用 `bt.http_auth.sign` 签名请求，用 `bt.http_auth.verify` 校验矿工签名的响应；
- 设权重用 `bt.SetWeights`：它会读子网参数，自动裁剪/归一化，预检注册和 `weights_rate_limit`，子网开了 commit-reveal 时自动走 drand 时间锁提交（链上到期自动揭示）。

**两个 `btcli`**：venv 里同时装了 `bittensor`（自带新 CLI）和 `bittensor-cli` 9.23.2，两者都注册了 `btcli` 命令，目前 `.venv/bin/btcli` 指向 **bittensor-cli 9.23.2**（`btcli --version` 输出 `BTCLI version: 9.23.2`）。下面所有命令都按这个版本的 `--help` 核对过。

**系统代理**：如果本机设了系统 SOCKS/HTTP 代理（例如 Clash 的 127.0.0.1:7897），SDK 的 websocket 会尝试走 SOCKS 并报 `connecting through a SOCKS proxy requires python-socks`。直连即可：在命令前加 `NO_PROXY='*'`。

## 先跑起来（不需要链、不需要钱）

```bash
cd prove-or-break   # 仓库根目录
.venv/bin/python -m pytest subnet/tests -q          # 含 JS 对拍，需要 node
.venv/bin/python subnet/scripts/local_demo.py        # 10 轮完整评分，打印表格
```

离线进程级联调（真实 HTTP + 真实 btauth 签名，用公开的开发密钥 //Alice 等，只在内存里）：见 `tests/test_roundtrip_http.py`，或用 `--mock --mock.metagraph <json> --mock.uri //Bob` 启动神经元。

## 一、本地链（localnet）部署（已实跑，见 `LOCALNET_RUN.md`）

需要 docker。一条命令完成全部步骤，可重复执行（已有的链、钱包、子网、注册会被复用）：

```bash
cd prove-or-break   # 仓库根目录
export PATH=$HOME/.local/pobdocker/bin:$PATH     # 本机 docker 客户端所在位置
subnet/scripts/run_localnet.sh                   # 部署并在后台运行
subnet/scripts/run_localnet.sh stop              # 停掉神经元和链容器（链状态随容器删除）
```

脚本做的事（每条 btcli 命令都会打印出来）：

1. `docker run -d --rm --name pob_localnet -p 9944:9944 -p 9945:9945 ghcr.io/opentensor/subtensor-localnet:devnet-ready`（fast blocks，0.25 s/块）
2. 在 `~/.bittensor/wallets-local/` 建钱包：`btcli wallet create --uri alice ...`（预置 100 万 τ 的 Alice）、`pob-owner`、`pob-val`、`pob-miner`（热键 m1/m2/m3）；助记词写入该目录下的 `create.log`
3. `btcli wallet transfer --wallet.name alice --destination <ss58> --amount 5000 ...` 给三个 coldkey 打钱
4. `btcli subnets create --subnet-name prove-or-break ... --no-mev-protection`（身份字段留空）
5. `btcli subnets start --netuid N ...`
6. `btcli subnets register --netuid N ...` 注册验证者和 3 个矿工（注册后查链确认，失败重试）
7. `btcli sudo set --netuid N --param commit_reveal_weights_enabled --value false ...`（原因见下）
8. `btcli stake add --netuid N --amount 1000 --wallet.name pob-val ... --no-safe-staking --no-mev-protection`，等到 validator permit
9. 后台启动 3 个矿工（搜索预算 20000 / 400 / 40）和验证者，日志在 `subnet/logs/`；等到验证者日志出现 `set_weights OK`，再打印链上权重和 incentive

查看状态：

```bash
export NO_PROXY='*'
.venv/bin/btcli subnets show --netuid 2 --network ws://127.0.0.1:9944
POB_NETWORK=ws://127.0.0.1:9944 .venv/bin/python subnet/scripts/localnet_helper.py weights 2
tail -f subnet/logs/validator.log
```

localnet 上的已知差异（详见 `LOCALNET_RUN.md`）：
- 镜像的 runtime（spec 424）比 SDK 11 旧，`bt.SetWeights` 的预检会读不到 `SubnetEpochConsensus`，于是 `pob/chain.py` 自动回退到普通的 `set_weights` extrinsic。这条回退路径做不了时间锁 commit-reveal，所以脚本由 owner 关掉 commit-reveal。在新一些的链（测试网 / 主网）上走的是 `bt.SetWeights`，commit-reveal 由它自动处理。
- 链不接受登记 `127.0.0.1` 作为 axon 地址，脚本改为登记本机局域网 IP（`EXTERNAL_IP` 可覆盖）。
- 验证者 `--neuron.round_blocks 40`（fast blocks 下约 10 秒一轮）。

## 二、测试网（testnet）部署

> 需要测试 TAO。以下命令的参数都已对照已安装 btcli 9.23.2 的 `--help`；创建子网、注册、质押等需要资金的步骤**没有实际执行过**，实际花费以链上为准。

```bash
BTCLI=.venv/bin/btcli
PY=.venv/bin/python

# 1. 钱包（已有钱包可跳过；也可以用 regen-coldkey --mnemonic 导入）
$BTCLI wallet create --wallet.name pob-owner --hotkey default
$BTCLI wallet create --wallet.name pob-val   --hotkey default
$BTCLI wallet create --wallet.name pob-miner --hotkey m1
$BTCLI wallet new-hotkey --wallet.name pob-miner --hotkey m2

# 2. 查创建子网的成本（只读）和余额
$BTCLI subnets burn-cost --network test
$BTCLI wallet balance --wallet.name pob-owner --network test

# 3. 创建子网，记下返回的 netuid；然后启动排放（注册后要等链规定的延迟，check-start 可查）
$BTCLI subnets create --subnet-name prove-or-break --wallet.name pob-owner --hotkey default --network test
$BTCLI subnets check-start --netuid <NETUID> --network test
$BTCLI subnets start --netuid <NETUID> --wallet.name pob-owner --network test

# 4. 注册验证者和矿工热键（会烧一点 TAO，费用见 subnets show / register 的提示）
$BTCLI subnets register --netuid <NETUID> --wallet.name pob-val   --hotkey default --network test
$BTCLI subnets register --netuid <NETUID> --wallet.name pob-miner --hotkey m1 --network test
$BTCLI subnets register --netuid <NETUID> --wallet.name pob-miner --hotkey m2 --network test

# 5. 给验证者质押以获得 validator permit（permit 在下一次 epoch 计算后生效）
$BTCLI stake add --netuid <NETUID> --amount 10 --wallet.name pob-val --hotkey default --network test

# 6. 运行矿工（需要公网 IP 和开放端口；--axon.external_ip 会通过 serve_axon 写上链）
NO_PROXY='*' $PY subnet/neurons/miner.py --netuid <NETUID> --subtensor.network test \
  --wallet.name pob-miner --wallet.hotkey m1 --axon.port 8091 --axon.external_ip <你的公网IP> \
  --search.budget 20000 --blacklist.force_validator_permit

# 7. 运行验证者（round_blocks 默认 20 块 ≈ 4 分钟）
NO_PROXY='*' $PY subnet/neurons/validator.py --netuid <NETUID> --subtensor.network test \
  --wallet.name pob-val --wallet.hotkey default

# 8. 查看结果
$BTCLI subnets show --netuid <NETUID> --network test
$BTCLI subnets hyperparameters --netuid <NETUID> --network test
```

taostats 测试网：`https://test.taostats.io/`，进入对应 netuid 看神经元、权重和激励。（这一地址是常用入口，未在本环境中核实。）

注意：
- 测试网新子网在 `subnets start` 之前没有排放；validator permit 需要质押并等一个 tempo。
- 如果子网开了 commit-reveal（测试网 netuid 1 实测 `commit_reveal_weights_enabled: True`），权重提交后要等揭示轮次才在 metagraph 中出现。
- 所有验证者必须使用相同的 `--neuron.round_blocks`。
- 只支持标准 sr25519 热键（btauth 校验时按 sr25519 处理）。
