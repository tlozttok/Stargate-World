# GTL 工业数据导出器

针对本机 Minecraft 1.20.1、Forge 47.4.16、GTCEu 1.4.4 和 GregTech Leisure-2 构建。Windows 下在本目录使用 Python 3.10+ 和 JDK 21。无需另装 Python 包。多方块解析和本地构建脚本改编自同一工作区的 gtl-structure。

## 直接使用现有数据库

在本目录打开 PowerShell。默认查询最近建立索引的快照，可用 --snapshot 指定目录。

```powershell
python verify.py
python lookup.py expatternprovider:fishbig
python lookup.py gtceu:ontokinetic/fishbig --mode recipe
python lookup.py gtceu:iron_plate --mode use --limit 3
python lookup.py fishbig --mode find
```

默认 make 查产出，use 查消耗，find 按 ID 子串查所有表，recipe 展示完整配方及存在的资源包源文件。make 和 use 通过标签展开候选，显示原始条件的部分摘要。NBT、差集、动态产物、催化剂、槽位替代等需回看 recipe。机器列表按配方类型匹配，最多显示 5 项，不保证电压、环境和机器特殊条件满足。

## 重新导出

```powershell
python run.py
python verify.py
```

run.py 调用 build.py，用本机已缓存的 Forge SRG 依赖和现有模组编译 build/gtlindustrial-1.1.0.jar。trial.py 在本目录创建唯一的 trial-*，复制启用的模组、脚本和选定配置，复用本机 libraries、assets 和 natives。仅支持此目录布局与实例版本。启动 Java 时使用离线测试身份，最高 6 GB 堆，仍需图形环境。Minecraft 和模组可能执行各自的联网检查。自动建立 IndustrialTest 新世界，在服务器就绪后导出工业数据，进入测试世界后再采集客户端提示，退出后检查再发布到 ../data/snapshot-*。不修改原实例，不读取原存档。第一次验证使用本地已安装的 78 个模组 JAR 加导出器。

每次运行独立保留测试目录，方便检查 stdout.log。确认发布后可移除对应 trial-*。如 Java 已正常退出而建库中断，可用 python run.py --trial trial-实际名称 接续。现有同名发布目录不会被覆盖。只有产生 manifest.json 并通过审计的快照才可用于分析。

需要特定存档的服务端数据包时，可在该实例的独立副本 mods 中放入此 JAR，在副本游戏目录新建 gtl-industrial/export.flag 空文件，正常进入本地世界。不要设置 industrial.trial。导出结束后标记自动移除。手动模式只写运行时表、三份 GT 配置、错误表与清单。使用 python catalog.py 快照目录 生成索引。run.py 另行保存模组哈希、任务、奇点和部分附加配置。不会在远程客户端读取服务器私有数据。测试模式专用参数仅用于空白测试目录。

## 数据格式

每个 JSONL 文件每行包含 id 与 data。以 recipes 为加载后的主表，按 dataset 与 id 联合识别记录。recipe_sources 是活动资源包中可见的原始配方 JSON，可能已被删除、改写或条件禁用。动态注册的配方可能没有源文件。proxy_recipes 是机器转换出的代理配方，ID 可与普通熔炼重合，不能直接相加当作独立技术数量。

- items、blocks、fluids 和对应的 *_tags 记录注册项、材料前缀、回收成分、燃烧时间、流体属性及标签成员。材料量用 manifest.materialUnit 换算。燃烧时间按默认栈的熔炉燃料接口读取。
- materials 记录化学组成、冶炼温度、矿物副产物、电线与管道材料基础属性。成品尺寸倍率和特殊方块行为仍需单独建模。
- machines、recipe_types、structures 记录定义、槽位上限、静态类型、多方块结构。grid 按 z、y、x 访问，size 按 x、y、z。格子索引 slots，再按 common/limited 索引共享 rules。结合 axes、centerOffset、repetitions、global 和 layer 解释。候选方块列表不能代替运行时谓词。
- ore_veins、bedrock_fluids、bedrock_ores 使用 GT 完整编解码器导出资源定义。当前基岩矿石注册表为空。矿脉定义不包含某个种子的实际坐标或剩余储量。
- GT 配方保留 inputs、outputs、tickInputs、tickOutputs、chanceLogic、conditions、nbt、duration 和各能力的 value。时间单位为 tick，流体一般为 mB，eu 是每 tick 能量。保留 actualAmount、count、configuration、chance、maxChance、tierChanceBoost 等原值。chance 为 0 的输入常表示不消耗。不可统一将概率分母设为 10000。读取大数时使用任意精度整数。发电路线按 tickOutputs.eu 查询，本版本的 fuel 标志不足以识别发电。
- 其他配方记录接口公开的 ingredients、result、special、序列化器、类名和可得的尺寸与时间。特殊合成可能只提供占位结果或部分原料。reviewOther 是特殊标志、空输入或空结果的并集，不能作为全部特殊逻辑的清单。
- manifest.json 是版本与计数清单，errors.json 记录序列化失败。audit.json 记录 JSONL 哈希、专用查表映射、动态逻辑和关联警告。verify.py 在只读模式核验文件与 SQLite，并针对当前整合包做回归测试。升级整合包后如鱼大耗时、用电或材料变化，需先核对原始快照再调整版本测试。

## SQLite

records 保存全部 JSONL 内容。recipes 是配方摘要。ports 每行一个槽位，amount 用十进制文本避免溢出，spec 为未展开条件。refs 和 links 提供正向候选，tags 映射标签，machines 提供机器关联和来源。下列查询可以直接运行。

```sql
SELECT DISTINCT recipe FROM links
WHERE side='outputs' AND ref='expatternprovider:fishbig';

SELECT DISTINCT recipe,amount FROM ports
WHERE side='tickOutputs' AND cap='eu';

SELECT type,machine,source FROM machines WHERE source='controller_lookup';
```

## 当前已知边界

- 本机实际通关物品为 expatternprovider:fishbig。运行时既有 gtceu:ontokinetic/fishbig，也有 Avaritia 极限合成。彩蛋 gtlcore:fishbig_tm 单列。是否允许工作台路线由模拟器策略决定。
- 递归逆向锻炉和时空扭曲器的控制器另查专用类型。catalog.py 仅在 GTLAdditions 文件哈希与本次检查一致时补充这两条映射，原始机器定义保持不变。
- forge:small_springs/red_alloy 没有可解析成员，影响 gtceu:assembler/ulv_power_transformer。保留原条件，不自动替换材料。
- 灌装机、成型机、扫描仪声明了自定义配方逻辑。运行时表无法穷举任意 NBT 输入、机器代码生成的过程、全部交互掉落或控制器对超频和并行的改写。数据库用于模拟器建模，不保证每条配方可在当前世界直接执行。

## 1.1 版双语资料和锻造台

运行 python run.py 可在隔离副本生成数据。导出器使用 FTB Library 的 SNBT 解析器，需保留该模组。使用本地单人世界才能采集客户端提示。导出时仅在读取提示的线程内设置组合键查询状态，恢复原语言后结束。手动模式采集完成后，需要把对应的 config/ftbquests/quests 放在测试目录下，用 run.py --trial 测试目录 完成整理。请勿在自己的存档测试。该版本的反射字段仅匹配 1.20.1 Forge SRG。

- item_text_zh_cn、item_text_en_us 存原始物品名、普通和高级提示，及 Shift、Ctrl、Shift+Ctrl、Alt 中变化的行组。提示来自默认栈，内容可能只有模组署名。无自定义 NBT、实时多方块与特殊按键状态的穷举。
- localized 按 item/、block/、fluid/ 加注册名区分命名空间，含翻译键及中英文名。lang_*.json 是采集的客户端语言表。任务翻译另见 quests/lang。
- quest_files 保留原始结构，quest_book 汇总译文、物品、前置与正文跳转，quest_chapters 存章节顺序。缺译的英文键使用中文回退。原始 SNBT 优先用于核对复杂奖励和任务条件。
- smithing 表按 slot 0、1、2 记录 template、base、addition。盔甲纹饰的预览物保留在 records 内，排除出固定产出索引。
- python -X utf8 lookup.py gtceu:create_computation --mode info 可查看双语提示和关联任务。用 --mode quest 搜标题、正文或任务 ID。python -X utf8 reference.py 快照目录 可重新生成任务书与 CSV。
