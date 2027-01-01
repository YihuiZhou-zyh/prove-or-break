# 合约管理面板

给智宠擂台合约网络用的管理页面。用管理员的钱包登录，在一个地方查看和管理全部合约。
纯静态页面，没有后端，不保存也不索要任何密钥。

**权限只由链上的 `PetAccessManager` 决定。** 页面把按钮变灰只是方便，不是保护。

## 启动

需要 Node 22.13 以上和 Foundry。

```sh
cd contracts/admin
npm ci
npm run abi          # 从 Solidity 重新生成 ABI、角色表和受限函数清单；合约有改动就要重跑
npm run addresses -- --log deploy.log --rpc https://test.chain.opentensor.ai \
  --broadcast ../broadcast/Deploy.s.sol/945/run-latest.json
npm start            # 构建并在 http://127.0.0.1:4173 打开，只监听本机
```

- `deploy.log` 是 `forge script script/Deploy.s.sol ...` 的输出（`| tee deploy.log`）。没有 broadcast 文件时用 `--block <部署区块>`。
- `npm run addresses` 会先到链上核对：每个地址都有代码，每个模块的 `authority()` 都是这份 `PetAccessManager`。不符就不写文件。
- 本地 anvil：`npm run addresses -- --rpc http://127.0.0.1:<端口> ...`，再用 `node scripts/build.mjs --local` 构建。`addresses.31337.json` 不进 git，页面也只在本机网址上才会去读它。

## 测试

```sh
npm test             # 逻辑测试，不需要链
npm run e2e          # 自己起 anvil、真部署、真页面、无头 Chrome 和测试钱包；用完自己关
node test/e2e/shots.mjs <目录>     # 各页面截图，并检查横向溢出和页面报错
```

Chrome 不在默认位置时设 `CHROME=<路径>`。

## 发布

把 `dist/` 整个目录放到静态托管上。**响应头必须由服务器发出**，`frame-ancestors` 写在网页里无效。
构建会生成 `dist/vercel.json`，里面是全部响应头，用 Vercel 发布 `dist/` 时直接生效。别的托管照抄 `scripts/headers.mjs`：

- `Content-Security-Policy`：只允许本站脚本和样式，只能连本站和 RPC，不许被嵌入，开启 Trusted Types；
- `X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer` 等。

建议用单独的域名，不要和游戏页面同源。谁能改这个网站，谁就能骗管理员签名，所以托管账号要和管理员钱包一样保护。

## 每次写操作经过什么

1. 表单按合约写死的上下限检查（上下限从链上常量读取）。
2. 核对页的内容从**将要签名的 calldata 解码**得来，不是照抄表单：合约和完整地址、函数、每个参数、现值和新值、所需角色、立即执行还是排队。
3. 发送前模拟。要排队的操作另外预演一次“等待期已过”的执行（只覆盖那条排队记录，用 `eth_call` 的 state override）。
4. 签名前重新核对账户、链和全部链上状态；有变化就退回核对页。
5. 等回执；失败时重放，给出中文原因。

带延时的操作由**同一个账户**排队和执行，直接调用目标合约，不走 `AccessManager.execute`：事件里能看到真正的操作人，`GasTank.withdraw` 也才能打到操作人账户。

## 面板里没有的受限函数

| 函数 | 原因 |
| --- | --- |
| `IntentVerifier.verify*`、`DelegationRegistry.setSessionBySig` / `spend`、`AccountPolicy.consume`、`GasTank.reimburse`、`ActionLedger.record` | 只给网关合约调用 |
| `PetAccessManager.setRoleGuardian` | 合约里写死，永远失败 |
| `PetAccessManager.updateAuthority` | 让模块脱离这份权限表，面板随即停用写操作。属于迁移，应该用脚本做。出现在队列里时会解码并标红，可以取消 |

`test/actions.test.js` 会核对这张清单：合约新增受限函数而面板没有，测试就失败。

## 已知限制

- 事件从部署区块扫起，每段 900 个区块（公共 RPC 拒绝 1000 个以上），已稳定的部分缓存在 localStorage。部署很久后，第一次打开要等一会儿。
- 黑名单原因只存哈希。自己写的原因代码，页面只能显示哈希。
- 只支持浏览器注入的钱包（EIP-6963 和 `window.ethereum`），没有 WalletConnect。多签要用能注入钱包的客户端。
