# VehicleMap 3D

把 Sable 物理结构以**真实方块模型**投射到 BlueMap 的 NeoForge 服务端模组 + BlueMap 前端扩展。

[下载已编译的 jar](https://github.com/sheyangong-lab/vehiclemap-3d/releases/latest) · [源码](https://github.com/sheyangong-lab/vehiclemap-3d) · [MIT License](LICENSE)

## 效果预览

| 飞艇 3D 视角 | 飞艇俯视 |
| --- | --- |
| ![飞艇 3D 视角](docs/screenshots/airship-perspective.png) | ![飞艇俯视](docs/screenshots/airship-top.png) |

| 飞机俯视 | 飞机 3D 视角 |
| --- | --- |
| ![飞机俯视](docs/screenshots/aircraft-top.png) | ![飞机 3D 视角](docs/screenshots/aircraft-perspective.png) |

## 项目说明

BlueMap 只能显示地图上的静态方块，Sable 的物理结构（飞艇、飞机、车辆以及由轴承带动的螺旋桨、
转盘等）不会自动出现在地图上。VehicleMap 3D 由两部分组成：

- **服务端模组**：读取已加载 Sable sub-level 与 `KinematicContraption` 的方块、姿态、速度和
  角速度，导出为 `live.json`。
- **BlueMap 前端脚本**：按方块模型与贴图把物理结构渲染成 Three.js 模型，提供指南针 / 速度
  信息 / POI、平滑运动预测、玩家追踪列表与相机跟随。

整个流程不需要客户端安装模组：服务端生成 JSON，浏览器直接从 BlueMap 页面加载模型与贴图。

## 功能特性

- **物理结构识别与分组**：基于 Sable 连接链与手动合并组识别物理结构，整组不同方块 ID 材料数
  ≥4（即超过 3 种）才会显示。相连的物理体合并为一组，但组内每个物理体保留独立模型。
- **真实方块模型与材质**：解析 blockstate → 父模型链、variants/multipart、`neoforge:composite`、
  `neoforge:obj` + MTL，生成每方块模型 JSON 与贴图目录；前端按当前 palette 懒加载模型和贴图，
  支持面 UV、元素旋转、blockstate 旋转、面剔除、UV lock、tintindex、MapColor 染色、alpha 镂空
  以及 runtime atlas。Aeronautics 螺旋桨的静态叶片 partial 会合并进对应方块模型。
- **独立 contraption 附件**：除 Sable sub-level 外，还导出合格结构所在 plot 中已注册的
  `KinematicContraption`（例如 Create 轴承/陀螺仪轴承装配出的螺旋桨、转盘）。附件有独立
  `modelHash/palette/blocks`、位置姿态、速度与角速度，跟随父组和地图维度显示，不影响组统计、
  指南针环、POI 或玩家列表项。
- **指南针与信息显示**：远距离显示感叹号 POI；拉近后隐藏 POI，并在俯视、2.5D、3D 所有视角显示
  绿色指南针环与信息标签（名称、速度、朝向、材料种数、方块数、连接体数）。指南针环包含双外环、
  细内环、5° 刻度、15°/45°/90° 加粗刻度、N/E/S/W 与 30° 数字标度；箭头按模型局部 `-Z`
  作为前向。
- **平滑运动预测**：前端约每 320ms 轮询 `live.json`，估计服务器时钟偏移，用 `velocity` 与
  世界系 `angularVelocity` 外推，再做指数平滑，减少 0.5 秒导出间隔带来的卡顿。位移或角度突变
  时直接吸附。
- **玩家追踪列表**：每个合格组注入一条伪玩家项（`… · 物理结构`），点击行开始跟随。俯视/2.5D
  以结构中心为环绕目标，3D 沿当前视线保持轨道距离；保留用户旋转与缩放，拖拽、Esc、切视角、
  切地图或结构消失时停止跟随。
- **低开销运行**：每 10 tick（0.5s）单线程异步原子写出 `live.json`，每 200 tick（10s）重扫方块，
  只输出已加载/强加载的物理结构。

## 环境要求

- Minecraft 1.21.1 + NeoForge 21.1.x
- [BlueMap 5.7](https://bluemap.bluecolored.de/)（依赖其 webapp 内部 API：`window.bluemap`、
  `window.BlueMap.Three` 等）
- [Sable](https://modrinth.com/mod/sable) 2.0.6
- 可选：Create / Create Aeronautics 及其它模组，用于导出对应的方块模型与材质
- 构建：Java 21+、Python 3、`unzip`、Eclipse ECJ 3.36.0 jar
- 测试：Node.js 18+

> BlueMap 内部 webapp API 变化可能导致前端失效；升级 BlueMap 后需要回归测试。

## 下载与安装

已编译的 jar 可从 [Releases](https://github.com/sheyangong-lab/vehiclemap-3d/releases/latest) 下载，
仓库内也保留了当前版本：[`dist/VehicleMap-1.0.0-3d.jar`](dist/VehicleMap-1.0.0-3d.jar)。

以下路径按你的服务端目录调整；也支持启动服务端时用 `-Dvehiclemap.modelOutput=/path/to/live.json`
覆盖 `live.json` 输出位置。

1. **安装模组**：把 jar 复制为服务端 `mods/VehicleMap-1.0.0.jar`。
2. **生成或准备材质资源**（首次部署，或客户端/模组/方块更新后）：

   ```bash
   MC_SERVER_DIR=/path/to/minecraft/server python3 tools/build_materials.py
   # 或显式指定：
   python3 tools/build_materials.py \
     --client /path/to/bluemap/minecraft-client-1.21.1.jar \
     --mods /path/to/server/mods \
     --out build/materials
   ```

3. **部署到 BlueMap web 根目录**（通常是 `bluemap/web/`）：

   ```bash
   WEB=/path/to/server/bluemap/web
   mkdir -p "$WEB/vehiclemap/models" "$WEB/vehiclemap/tex"
   cp build/materials/materials.json "$WEB/vehiclemap/materials.json"
   cp -a build/materials/models/. "$WEB/vehiclemap/models/"
   cp -a build/materials/tex/. "$WEB/vehiclemap/tex/"
   cp web/vehiclemap-3d.js "$WEB/js/vehiclemap-3d.js"
   for m in "$WEB"/maps/*; do
     mkdir -p "$m/assets/playerheads"
     cp web/vehiclemap-structure.png "$m/assets/playerheads/vehiclemap-structure.png"
   done
   ```

4. **加载前端脚本**：在 BlueMap 配置中把 `js/vehiclemap-3d.js` 加入 `scripts`
   （配置文件可能是 `config/bluemap/webapp.conf` 和/或 `bluemap/web/settings.json`，按你的
   BlueMap 安装方式而定）。BlueMap 对静态脚本使用 24 小时缓存，修改前端后请同时更新查询参数
   版本号，例如 `js/vehiclemap-3d.js?v=20261225-attach2`，并提升 `web/vehiclemap-3d.js` 里的
   `BUILD_VERSION`。
5. **重启服务端**：启动后服务端按 tick 导出 `live.json`（默认相对服务端工作目录写入
   `bluemap/web/vehiclemap/live.json`）。材质、模型与前端 JS 是静态资源，后续更新可热替换
   （JS 仍需更新版本参数）。

## 构建

```bash
cp local.env.example local.env
# 编辑 local.env，至少设置 MC_SERVER_DIR 和 ECJ_JAR
./build.sh
```

输出：`build/libs/VehicleMap-1.0.0-3d.jar`（包含 `META-INF/neoforge.mods.toml`）。

`build.sh` 默认从 `MC_SERVER_DIR` 推断以下路径，也可在 `local.env` 中覆盖：

- `LIBS_DIR=$MC_SERVER_DIR/libraries`
- `MODS_DIR=$MC_SERVER_DIR/mods`
- `BLUEMAP_JAR=$MODS_DIR/bluemap-5.7-neoforge.jar`
- `SABLE_JAR=$MODS_DIR/sable-neoforge-1.21.1-2.0.6.jar`
- `ECJ_JAR`：ECJ 3.36.0 jar，可从
  [Maven Central](https://repo1.maven.org/maven2/org/eclipse/jdt/ecj/3.36.0/ecj-3.36.0.jar) 获取

脚本会从 BlueMap 与 Sable jar 中解出内嵌的 `jarjar` 依赖（`bluenbt`、`flow-math`、
`sable-companion-common`）。模组版本不同时请修改 `build.sh` 中对应路径或环境变量。

## 生成方块模型与材质

`tools/build_materials.py` 读取 BlueMap 客户端 jar 与全部启用的模组 jar（递归 jarjar），解析
blockstate → 父模型链、elements / OBJ / composite、面 UV、rotation、UV lock、cullface、
tintindex、MTL 贴图引用，输出到 `build/materials/`：

- `materials.json`：v3 清单，记录方块数、贴图数和 `vehiclemap/models/`、`vehiclemap/tex/` 基础路径
- `models/<namespace>/<path>.json`：每个方块的模型数据
- `tex/<namespace>/<path>.png`：被引用的 Minecraft 与模组贴图

可选环境变量：`BLUEMAP_CLIENT_JAR`、`MODS_DIR`、`VEHICLEMAP_MATERIALS_OUT`。
脚本只读取 jar 并写入输出目录，不修改模组，也不删除已有文件。

## 数据文件

服务端默认写出 `bluemap/web/vehiclemap/live.json`：

- `time`：服务端时间戳（毫秒，用于前端估计时钟偏移与运动外推）
- `bodies[]`：每个 Sable sub-level 物理体
  - `uuid`、`groupId`、`name?`、`dimension`
  - `origin`、`position`、`originOffset`、`rotation`（xyzw）、`scale`
  - `velocity`、`angularVelocity`、`speed`
  - `blockCount`、`bodyMaterialCount`、`materialCount`、`connectedCount`
  - `modelHash`、`palette[]`、`blocks[]`
- `attachments[]`：独立 `KinematicContraption` 附件
  - `uuid`（实体 UUID，非实体实现为 `contraption-<hex>`）、`groupId`、`parentId`、
    `kind: "contraption"`、`dimension`
  - 与 body 相同的姿态/速度字段及 `modelHash/palette/blocks`
- `palette[]` 项：`name`、`color`、`opaque`、`props`（该 BlockState 的完整属性键值）
- `blocks[]`：按相对坐标编码的 palette 索引序列

`VehicleMarkerUpdater` 每组只给 leader 生成 `<leaderUuid>-info` 感叹号 POI。

## 项目结构

- `src/` — 服务端 Java 源码（模型导出、BlueMap 标记、检测/追踪、命令、配置等）
- `resources/META-INF/` — NeoForge 模组元数据
- `build.sh` — ECJ 编译与打包脚本
- `tools/build_materials.py` — 方块模型、材质与贴图生成脚本
- `web/vehiclemap-3d.js` — BlueMap 前端脚本
- `web/vehiclemap-structure.png` — 玩家追踪列表图标
- `tests/vehiclemap_web_test.js` — Node mock 测试
- `docs/screenshots/` — 效果预览截图
- `dist/` — 已编译的发布 jar
- `.github/workflows/release.yml` — 推送版本 tag 时自动创建 GitHub Release 并上传 jar

## 测试

```bash
node --check web/vehiclemap-3d.js
node tests/vehiclemap_web_test.js
```

mock 测试共 **103 项断言**，覆盖平滑外推连续性、POI/指南针远近切换与三视角显示、局部 -Z
前向、角速度外推、连接体分组、玩家列表注入、点击拦截、跟随/平移/Esc/切图、v3 模型清单与
PNG/atlas 加载、variants/multipart、元素旋转、OBJ/composite、Aeronautics propeller partial、
附件单独渲染/显隐/清理等。测试读取 `build/materials/`，首次运行前先生成材质文件；可通过
`VEHICLEMAP_MATERIALS` 指定其他材质目录。

## 已知限制

- 依赖 BlueMap 5.7 webapp 内部对象和 controls monkey-patch，BlueMap 升级需回归测试。
- 静态方块模型覆盖 blockstate/父模型链/elements、`neoforge:composite`、`neoforge:obj` + MTL
  及 Aeronautics propeller 静态叶片 partial；依赖 BlockEntityRenderer 的动态模型无法完全烘焙，
  部分方块（箱子、床、垃圾桶、流体等）回退为 `f` 贴图整方块或 MapColor 白块。Create 流体管道
  只显示静态核心件；无匹配 multipart 状态按 Minecraft 规则留空。
- 动态 copycat 方块（贴图由方块实体决定）未生成 per-block 模型，回退整方块 MapColor。
- 半透明贴图按 alpha ≥ 0.5 镂空处理，不做半透明混合排序。
- 客户端 jar/模组更新后需要重新运行 `tools/build_materials.py` 并部署新产物；静态资源
  JSON/PNG 请求使用 `cache: 'no-cache'`，前端 JS 需要更新版本参数以绕过 BlueMap 的 24 小时缓存。
- 独立 contraption 附件仅导出挂在合格组所在 plot 上、Sable 已注册的 `KinematicContraption`；
  未装配、不在合格组内或普通 Create 结构不会显示。附件方块仍受上述静态模型限制。
- 服务端按 tick 采样姿态并差分角速度，极高转速（超过半圈/tick）存在别名误差。
- 未加载/未强加载的物理结构不会显示。
- 指南针以模型局部 `-Z` 为前向、标签 0° 为世界北（世界 `-Z`）；不遵循该约定的模型会表现为
  指针反向，需要按局部 -Z 约定建模或后续增加逐结构校正。
- `live.json` 与玩家列表图标由 BlueMap 静态托管且无鉴权，权限与地图同级。

## 许可

[MIT License](LICENSE) © 2026 syg
