# 免 gas 合约网络

用户只签名，不需要持有 TAO：中继把签名交易送上链，gas tank 报销中继，用户用 pbUSD 付费或使用每日免费次数。

- [DESIGN.md](DESIGN.md)：合约分工、角色、安全规则
- [ABI.md](ABI.md)：接口、签名格式、错误
- [admin/README.md](admin/README.md)：管理面板

**只部署在测试网，没有经过第三方审计，不能直接用于主网。**

## 测试

需要 Foundry 1.11 和 Node 22.13 以上。

```
cd contracts && npm ci && forge test
cd relayer && npm ci && npm test      # 会自己启动一条本机 anvil
cd ../admin && npm ci && npm test
```

## 部署到测试网

公共节点每分钟只接受约一百次请求，返回的区块又缺 `mixHash` 字段，forge 会因此不停重试，直到被限流。
所以要先启动本地转发程序，让 forge 走它：

```
node script/rpc-proxy.mjs
forge script script/Deploy.s.sol --rpc-url http://127.0.0.1:9459 --broadcast --slow --legacy --with-gas-price 10gwei
```

环境变量见 `script/Deploy.s.sol` 开头。中途断开时加 `--resume` 继续。部署期间不要用部署账户发别的交易。

## 运行中继

```
cd relayer
CHAIN_ID=945 RPC_URL=https://test.chain.opentensor.ai GATEWAY_ADDRESS=0x8C82035ABf3e2DAE99D611a65E630cE7Cf6aFf1A \
RELAYER_KEY_FILE=/path/to/relayer.key CORS_ORIGINS=https://your-site.example npm start
```

密钥文件权限必须是 0600；这个地址要有 RELAYER 角色和少量 TAO。公共节点只够试用，正式运行要用自己的节点。
汇率超过 24 小时不更新，付费操作就会停止，要由汇率角色每天更新。

## 测试网部署（chain 945，区块 8791011 起，2027-01-02）

54 笔交易全部成功，用了 19,967,096 gas（0.1997 TAO）。14 份合约的链上代码与本仓库的编译结果逐字节一致（不可变参数除外）。

| 合约 | 地址 |
| --- | --- |
| `PetAccessManager` | `0x4175F4c4bb176806BF2D58d7647f3b06304CA5cc` |
| `MockUSD` | `0x0a70c74E0f49fAfe580D22772C15fBb149264367` |
| `PbUSD` | `0x3c15297b9F4b77B238C4d7fF69f7e8a70A03aD61` |
| `ReservePool` | `0xf679b07A55b418Aa8766b4D52834aA3c06F2E08f` |
| `Treasury` | `0xC3890E5E5d5D60797a328C86Aa0548ebF6F121E8` |
| `IntentVerifier` | `0x51196465600cD4cca478C3F9647BD6EdF284810E` |
| `DelegationRegistry` | `0x986daCaE734499187AcA9296cb5740979D7bd2c8` |
| `AccountPolicy` | `0x32F65a1Ee94e0D0392F0a68885951C7AF7456873` |
| `FeeOracle` | `0x21aBeF80CBcf173d65dF58e1f061162b83E68247` |
| `GasTank` | `0xCD09779FD9D2dEB6Bf7EE11CEB8cE2CFbCBa93bF` |
| `ActionLedger` | `0x21bd9D0833Ec785c30f6A11232C93C8B2A89eB6e` |
| `ResultOracle` | `0x273A5820A34FCA902503d20170783f6d1aDfC6E2` |
| `PrizePool` | `0x273Eb24105D831682aEBb3D69128FF6786304483` |
| `PetGateway` | `0x8C82035ABf3e2DAE99D611a65E630cE7Cf6aFf1A` |

敏感操作的延时和比赛结果的挑战期都设为 10 分钟，方便测试。比赛结果需要 3 个验证者中的 2 个签名。

### 链上结果

用户钱包里始终是 0 TAO，交易都由真实的中继服务提交：

| 操作 | 实际 gas | 报销 gas | 用户付 pbUSD | 交易 |
| --- | --- | --- | --- | --- |
| 免费动作（系统里的第一笔） | 200,584 | 183,243 | 0 | `0x2240813ba1e176ac10ce130471dca3927d86cf383235a458ccf397f2642e6724` |
| 付费动作，首次授权 | 250,032 | 250,280 | 0.79894 | `0xf625b8c6e78b90823316d68c7a6db96cb84785f085b908b18893a4f5337b2269` |
| 授权会话密钥（免费） | 205,285 | 205,265 | 0 | `0xe1aca1a6d6b5121529a0156760ea787c55b9bd0504879c3eb4840eecd2a98579` |
| 会话密钥发起的付费动作 | 206,480 | 206,728 | 0.695578 | `0x6cacc49632708c8e01c84a2852e90bcea811bd9637eb372f8eb0310cac3ec810` |
| 转账 | 179,727 | 180,085 | 0.646167 | `0x5be6f4fa5b91adfaa004c096afffb45aefba6885fde57b877e8a1b3280f8c70e` |
| 赎回 | 248,081 | 248,390 | 0.959683 | `0x76143ab5ea54013ec16294e73749b90a339dcc76aa57b3702674d8936af9ea1e` |
| VIP 3 级的付费动作（全免） | 228,330 | 228,183 | 0 | `0x387363b5498df67052b06182be9bcaf56ccfebbffd536af623b62b0768857009` |

第一笔比报销多花约 1.7 万 gas，只会发生一次。付费操作合计收到 3.12 pbUSD，gas 成本约 2.66 pbUSD（按 300 pbUSD/TAO）。

下面这些攻击和越权操作都被合约拒绝：

- 重放用过的签名、给旧签名换新 nonce、伪造转账签名、使用为主网签的签名
- 陌生人冒充中继、直接调用 gas tank、管理员增发 pbUSD、定价账户操作黑名单
- 单个验证者提交结果、同一签名算两次、用错误金额领奖、重复领奖
- 黑名单用户转账、延时未到就改价、守护者解除暂停

中继在上链前就拦下了：会话密钥做未授权的动作、黑名单用户做动作。合约对这两项的检查由 `forge test` 覆盖。

另外确认了：改价和解除暂停在延时后生效；网关暂停时，用户仍能赎回；储备始终等于 pbUSD 流通量。
