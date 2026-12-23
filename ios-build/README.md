# 快乐童年 · iOS 安装包（.ipa）

## 先说清楚一件事

`.ipa` **没法在这台 Windows 电脑上直接生成**，不是缺工具、也不是没配置，而是苹果的双重硬限制：

1. iOS 的可执行文件必须用 **Apple 自家的 clang + iOS SDK** 编译，这套工具链只随 Xcode 发布，**只跑在 macOS 上**；
2. 装到设备上的包必须有**代码签名**，签名私钥由苹果签发，普通开发者账号的证书也只能在 Mac 上导入钥匙串。

所以正确的做法是：**工程在这里做好，编译那一步丢给 macOS 跑**。本目录就是「做好了的工程」，编译只需 5 分钟，且**不需要你买 Mac** —— GitHub 免费提供 macOS 机器。

---

## 这个工程是什么

原生壳（Capacitor + WKWebView），网页资源**打进 App 包内部**，不联网、不起服务器：

| 项 | 值 |
|---|---|
| Bundle ID | `com.happychildhood.app` |
| 显示名称 | 快乐童年 |
| 版本 | 1.90.0（build 190） |
| 最低系统 | iOS 13.0 |
| 设备 | iPhone + iPad 通用 |
| 包内资源 | 约 14 MB（含字体、背景音乐、图标） |
| 数据位置 | 设备本地 `localStorage`，与电脑、云端完全无关 |
| 联网需求 | 无（`capacitor://` 本地 scheme，零网络请求） |

关键文件：

```
ios-build/
├── capacitor.config.json          原生壳配置
├── package.json                   Capacitor 6.2.0
├── sync-web.sh                    把 dist/ 同步进 www/（CI 与本地共用）
├── build-ipa-mac.sh               Mac 上一键出 ipa
├── www/                           同步产物（git 忽略）
└── ios/App/App.xcodeproj          Xcode 工程（已生成，含图标与启动屏）
```

---

## 路线 A：不用 Mac（推荐，全程网页操作）

1. 建一个 GitHub 仓库（private 也行，免费），把本项目**除 `.gitignore` 里列出的目录外**推上去：

   ```bash
   git init -b main
   git add .
   git commit -m "快乐童年 v1.90.0 + iOS 工程"
   git remote add origin https://github.com/<你的用户名>/happy-childhood.git
   git push -u origin main
   ```

2. 打开仓库 → **Actions** 标签 → 左侧「构建 iOS 安装包」→ 右侧 **Run workflow** → 绿色按钮。
3. 等 8–12 分钟（首次要装 CocoaPods，约 10 分钟）。
4. 点开这次运行记录，页面底部 **Artifacts** 里下载 `HappyChildhood-ipa`，解压得到
   `HappyChildhood-1.90.0-unsigned.ipa`。

> 免费额度：私有仓库每月 2000 分钟，一次构建约 10 分钟，够跑 200 次。

---

## 路线 B：有 Mac（或借一台）

装了 Xcode + CocoaPods 的 Mac 上：

```bash
brew install cocoapods          # 只需一次
cd ios-build
bash build-ipa-mac.sh 1.90.0
```

产物在 `ios-build/output/HappyChildhood-1.90.0-unsigned.ipa`。

（想直接装到插着的 iPhone/iPad，也可以 `npx cap open ios` 用 Xcode 选真机运行。）

---

## 把 ipa 装到 iPad（在 Windows 上做）

签名工具做的是「用你的 Apple ID 生成开发证书 + 给 ipa 签名 + 通过 USB 安装」，这一步 Windows 完全可以做。

1. 装 **Sideloadly**（sideloadly.io），以及 **Apple Devices**（微软商店，提供 USB 驱动）。
   你电脑上已经有 `Apple Mobile Device USB Device`，说明驱动大概率已就绪。
2. iPad 用数据线连电脑，iPad 上点「信任此电脑」。
3. 打开 Sideloadly：IPA 选刚下载的 `HappyChildhood-1.90.0-unsigned.ipa`，
   Apple ID 填你的（免费账号即可），点 **Start**。
4. 首次会要你输入 Apple ID 密码和**双重认证验证码**，然后自动签名安装。
5. iPad 上：**设置 → 通用 → VPN与设备管理 → 开发者App → 信任**，再打开 App。

**免费账号的两个限制（绕不过去）：**

- 签名 **7 天过期**，过期后 App 打不开，需重新走 Sideloadly 签一次（数据不丢，重签覆盖安装即可）。
- 想让它在后台自动续签，用 **AltStore**（电脑上跑 AltServer，同一 Wi-Fi 下自动刷新）；想一年不用管，就是 $99/年的开发者账号。

**装不上时的常见原因：**

| 报错 | 原因与处理 |
|---|---|
| `The bundle ID is not available` | 这个 ID 被别人注册了，Sideloadly 里勾选「Change bundle ID」（改成 `com.你的名字.happychildhood`） |
| `Unable to install ... device is locked` | iPad 锁屏了，解锁后重来 |
| `AMFI: code signature invalid` | 用了签名前的 ipa，确认选的是 `-unsigned.ipa` 并让 Sideloadly 完成签名 |
| 连不上设备 | 缺 Apple Devices / iTunes 驱动，或换一条支持数据传输的线 |

---

## 两条路怎么选

| | 现在这个 PWA（已装好） | 本工程的 .ipa |
|---|---|---|
| 依赖电脑 | 首次装证书时需要 | 每次重签时需要 |
| 有效期 | 永久（除非长期不用被系统清理） | 7 天（免费账号） |
| 数据风险 | iOS 可能在长期闲置后清理网站数据 | 更稳，但仍随 App 一起被删 |
| 独立图标 / 全屏 | 有 | 有 |
| 代价 | 已就绪，0 成本 | 需要 GitHub 或 Mac + 每 7 天重签 |

**建议**：日常用已装好的 PWA；想要「真 App」的体验再走 .ipa。两者数据互不相通（各自存本机），别混着用同一个孩子的档案。
