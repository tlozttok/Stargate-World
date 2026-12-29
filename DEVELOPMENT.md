# 星门计划 · 跨电脑开发

在新电脑用有权访问私有仓库的账号登录 GitHub。准备 Git、Python 3.11+（含 SQLite JSON 支持）和 Node.js 22+。本次实测 Python 3.13.5、Node.js 26.15.1。World、数据处理和分析器测试只用标准库。预留约 1 GB 工作空间。

```powershell
git clone https://github.com/tlozttok/Stargate-World.git
cd Stargate-World
python -X utf8 dev/setup.py
git switch -c dev/next
```

已经克隆的电脑在干净的 main 分支执行 git pull --ff-only 后运行初始化。每天开发前先检查 git status，提交并推送分支后，另一台电脑再 fetch 和切换到该分支。私人存档、临时导出及生成物不随 Git 同步。

初始化校验 dev 内的原始快照，解压到 data/snapshot-12110347055781877730，重建并验证 industrial.sqlite，在临时目录生成 World 子集并与提交版比较，构建两份离线分析页面，运行分析器和 World 测试。成功标志为 Development checkout verified. 已有数据库默认复用。首次解压不覆盖现有目录。上游快照有一条已知标签警告 forge:small_springs/red_alloy，保留待查。

## 接手入口

- [进度与玩法](星门计划-World/docs/开发工作书/00-开发工作台/进度与两条工作路线.md)及[专机扫描进度](星门计划-World/docs/开发工作书/00-开发工作台/专机扫描进度.md)。先读对应上级总纲，按需查主题。
- [模拟与界面](星门计划-World/README.md)。进入星门计划-World 后运行 npm test 或 node server.js。正式开局、发电产业和特殊机器仍有未实现的设计。
- [导出器](exporter/README.md)含 Python、Forge Java 源码与构建脚本。[分析器](analyzer/README.md)的生成页面位于 analyzer 目录。
- 当前开发基线只选 World 使用的快照。包含配方、标签、物品简介、任务书、结构、配置和模组哈希。早期快照、旧市场游戏、个人存档、游戏实例、模组和登录文件未随仓库分发。

## 在仓库根目录重新处理数据

```powershell
python -X utf8 exporter/verify.py data/snapshot-12110347055781877730
python -X utf8 exporter/lookup.py gtceu:iron_plate
python -X utf8 analyzer/build.py --snapshot data/snapshot-12110347055781877730
node analyzer/test.js
```

修改 World 选取范围后显式执行下列命令，再检查 diff 并一同提交脚本与子集。此命令更新运行数据。

```powershell
python -X utf8 星门计划-World/scripts/export-world-data.py
git diff --stat
```

## 仅在重新采集或核查模组代码时

另备匹配的 Minecraft 1.20.1、Forge 47.4.16、GregTech Leisure-2 实例及 JDK 21。现有 Windows 工具按仓库目录与 .minecraft 同级查找游戏，实例位于 .minecraft/versions/GregTech Leisure-2，另需 libraries 与 assets。对照快照 mods.sha256.json 核验版本。见导出器说明。不要把 .minecraft、trial 目录、启动参数或账号数据提交到仓库。新增快照前复核敏感信息并同步调整版本、校验值和 World 数据来源。
